// Package access owns the kernel's single, local administrator boundary.
package access

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"
)

const (
	AdminUsername   = "admin"
	SessionLifetime = 12 * time.Hour
	passwordCost    = bcrypt.DefaultCost
)

var ErrInvalidCredentials = errors.New("invalid username or password")
var ErrInvalidSession = errors.New("invalid session")
var ErrPasswordTooShort = errors.New("password must be at least 12 characters")
var ErrPasswordTooLong = errors.New("password is too long")

type Service struct {
	DB                  *pgxpool.Pool
	InitialPasswordPath string
	InstallationKey     []byte
	Now                 func() time.Time
	mu                  sync.Mutex
	failures            map[string]failure
}

type failure struct {
	count int
	until time.Time
}
type credentialRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}
type passwordRequest struct {
	CurrentPassword string `json:"current_password"`
	NewPassword     string `json:"new_password"`
}

func New(db *pgxpool.Pool, initialPasswordPath string, installationKey []byte) *Service {
	return &Service{DB: db, InitialPasswordPath: initialPasswordPath, InstallationKey: installationKey, Now: time.Now, failures: make(map[string]failure)}
}

// Migration returns the schema owned by this app. The check constraint makes
// the database itself reject any account other than the immutable admin user.
func Migration() string {
	return `CREATE TABLE IF NOT EXISTS admin_account (
 id boolean PRIMARY KEY DEFAULT true CHECK (id),
 username text NOT NULL UNIQUE CHECK (username = 'admin'),
 password_hash text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS admin_sessions (
 token_hash bytea PRIMARY KEY,
 expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_sessions_expires_at_idx ON admin_sessions(expires_at);`
}

func validPassword(password string) error {
	if len(password) < 12 {
		return ErrPasswordTooShort
	}
	if len(password) > 72 {
		return ErrPasswordTooLong
	}
	return nil
}

func randomToken(bytes int) (string, error) {
	b := make([]byte, bytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func tokenHash(token string) []byte { sum := sha256.Sum256([]byte(token)); return sum[:] }

// Bootstrap ensures the sole account exists. An explicitly supplied password
// is consumed only at initial creation; otherwise a one-time local file is
// created for clawrium-admin to reveal and delete.
func (s *Service) Bootstrap(ctx context.Context, suppliedPassword string) error {
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(1096)"); err != nil {
		return err
	}
	var count int
	if err := tx.QueryRow(ctx, "SELECT count(*) FROM admin_account").Scan(&count); err != nil {
		return err
	}
	if count == 1 {
		return tx.Commit(ctx)
	}
	if count != 0 {
		return errors.New("invalid admin account state")
	}
	password := suppliedPassword
	generated := false
	if password == "" {
		var err error
		password, err = randomToken(24)
		if err != nil {
			return fmt.Errorf("generate initial admin password: %w", err)
		}
		generated = true
	}
	if err := validPassword(password); err != nil {
		return err
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), passwordCost)
	if err != nil {
		return fmt.Errorf("hash admin password: %w", err)
	}
	if generated {
		if err := writeInitialPassword(s.InitialPasswordPath, password, s.InstallationKey); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(ctx, "INSERT INTO admin_account(id, username, password_hash) VALUES(true, $1, $2)", AdminUsername, string(hash)); err != nil {
		if generated {
			_ = os.Remove(s.InitialPasswordPath)
		}
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		if generated {
			_ = os.Remove(s.InitialPasswordPath)
		}
		return err
	}
	return nil
}

func writeInitialPassword(path, password string, key []byte) error {
	if len(key) != 32 {
		return errors.New("installation key is invalid")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return err
	}
	ciphertext := gcm.Seal(nil, nonce, []byte(password), nil)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return fmt.Errorf("write initial password file: %w", err)
	}
	if _, err := f.Write(append(nonce, ciphertext...)); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// ConsumeInitialPassword prints the generated secret once and securely removes
// its only persistent copy. It is intentionally callable only from the local
// container maintenance command, never over HTTP.
func ConsumeInitialPassword(path string, key []byte, out io.Writer) error {
	if len(key) != 32 {
		return errors.New("installation key is invalid")
	}
	claim := path + ".claim"
	if err := os.Rename(path, claim); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return errors.New("no unread initial password is available")
		}
		return fmt.Errorf("claim initial password delivery: %w", err)
	}
	restore := true
	defer func() {
		if restore {
			_ = os.Rename(claim, path)
		}
	}()
	info, err := os.Lstat(claim)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		return errors.New("initial password file is unsafe")
	}
	b, err := os.ReadFile(claim)
	if err != nil {
		return err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}
	if len(b) < gcm.NonceSize() {
		return errors.New("initial password delivery is invalid")
	}
	plain, err := gcm.Open(nil, b[:gcm.NonceSize()], b[gcm.NonceSize():], nil)
	if err != nil {
		return errors.New("initial password delivery is invalid")
	}
	if _, err = fmt.Fprintln(out, strings.TrimSpace(string(plain))); err != nil {
		return err
	}
	if err := os.Remove(claim); err != nil {
		return err
	}
	restore = false
	return nil
}

func (s *Service) issueSession(ctx context.Context) (string, error) {
	token, err := randomToken(32)
	if err != nil {
		return "", err
	}
	_, err = s.DB.Exec(ctx, "DELETE FROM admin_sessions WHERE expires_at <= $1", s.Now())
	if err != nil {
		return "", err
	}
	_, err = s.DB.Exec(ctx, "INSERT INTO admin_sessions(token_hash, expires_at) VALUES($1, $2)", tokenHash(token), s.Now().Add(SessionLifetime))
	return token, err
}

func (s *Service) Authenticate(ctx context.Context, username, password string) (string, error) {
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)
	var hash string
	err = tx.QueryRow(ctx, "SELECT password_hash FROM admin_account WHERE username = $1 FOR UPDATE", username).Scan(&hash)
	if err != nil || bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) != nil {
		return "", ErrInvalidCredentials
	}
	token, err := randomToken(32)
	if err != nil {
		return "", err
	}
	if _, err = tx.Exec(ctx, "DELETE FROM admin_sessions WHERE expires_at <= $1", s.Now()); err != nil {
		return "", err
	}
	if _, err = tx.Exec(ctx, "INSERT INTO admin_sessions(token_hash, expires_at) VALUES($1, $2)", tokenHash(token), s.Now().Add(SessionLifetime)); err != nil {
		return "", err
	}
	if err = tx.Commit(ctx); err != nil {
		return "", err
	}
	return token, nil
}

func (s *Service) session(ctx context.Context, token string) (bool, error) {
	var exists bool
	err := s.DB.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM admin_sessions WHERE token_hash=$1 AND expires_at > $2)", tokenHash(token), s.Now()).Scan(&exists)
	return exists, err
}

func (s *Service) ChangePassword(ctx context.Context, token, current, next string) error {
	if err := validPassword(next); err != nil {
		return err
	}
	newHash, err := bcrypt.GenerateFromPassword([]byte(next), passwordCost)
	if err != nil {
		return err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var hash string
	if err := tx.QueryRow(ctx, "SELECT password_hash FROM admin_account WHERE id=true FOR UPDATE").Scan(&hash); err != nil {
		return err
	}
	var active bool
	if err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM admin_sessions WHERE token_hash=$1 AND expires_at > $2)", tokenHash(token), s.Now()).Scan(&active); err != nil {
		return err
	}
	if !active {
		return ErrInvalidSession
	}
	if bcrypt.CompareHashAndPassword([]byte(hash), []byte(current)) != nil {
		return ErrInvalidCredentials
	}
	if _, err = tx.Exec(ctx, "UPDATE admin_account SET password_hash=$1 WHERE id=true", string(newHash)); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, "DELETE FROM admin_sessions WHERE token_hash <> $1", tokenHash(token)); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	return s.clearPendingDelivery()
}

func (s *Service) ResetPassword(ctx context.Context, next string) error {
	if err := validPassword(next); err != nil {
		return err
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(next), passwordCost)
	if err != nil {
		return err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT 1 FROM admin_account WHERE id=true FOR UPDATE"); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, "UPDATE admin_account SET password_hash=$1 WHERE id=true", string(hash)); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, "DELETE FROM admin_sessions"); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	return s.clearPendingDelivery()
}

func (s *Service) clearPendingDelivery() error {
	if s.InitialPasswordPath == "" {
		return nil
	}
	err := os.Remove(s.InitialPasswordPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func (s *Service) revoke(ctx context.Context, token string) error {
	_, err := s.DB.Exec(ctx, "DELETE FROM admin_sessions WHERE token_hash=$1", tokenHash(token))
	return err
}
func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		return host
	}
	return r.RemoteAddr
}
func (s *Service) blocked(ip string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.failures[ip].until.After(s.Now())
}
func (s *Service) failed(ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f := s.failures[ip]
	f.count++
	if f.count >= 5 {
		f.until = s.Now().Add(time.Minute)
		f.count = 0
	}
	s.failures[ip] = f
}
func (s *Service) succeeded(ip string) { s.mu.Lock(); defer s.mu.Unlock(); delete(s.failures, ip) }
func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func decode(r *http.Request, value any) error {
	defer r.Body.Close()
	return json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(value)
}

func (s *Service) Handler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/auth/sign-in" && r.Method == http.MethodPost {
			s.signIn(w, r)
			return
		}
		if r.URL.Path == "/healthz" {
			next.ServeHTTP(w, r)
			return
		}
		tokenCookie, err := r.Cookie("clawrium_session")
		if err != nil || tokenCookie.Value == "" {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
			return
		}
		ok, err := s.session(r.Context(), tokenCookie.Value)
		if err != nil || !ok {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "session is invalid or expired"})
			return
		}
		if r.URL.Path == "/api/auth/logout" && r.Method == http.MethodPost {
			if err := s.revoke(r.Context(), tokenCookie.Value); err != nil {
				writeJSON(w, 503, map[string]string{"error": "sign-out is temporarily unavailable"})
				return
			}
			http.SetCookie(w, &http.Cookie{Name: "clawrium_session", MaxAge: -1, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode})
			writeJSON(w, http.StatusOK, map[string]string{"status": "signed out"})
			return
		}
		if r.URL.Path == "/api/auth/password" && r.Method == http.MethodPost {
			s.changePassword(w, r, tokenCookie.Value)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Service) signIn(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if s.blocked(ip) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "too many failed sign-in attempts; try again later"})
		return
	}
	var request credentialRequest
	if err := decode(r, &request); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid sign-in request"})
		return
	}
	token, err := s.Authenticate(r.Context(), request.Username, request.Password)
	if err != nil {
		s.failed(ip)
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid username or password"})
		return
	}
	s.succeeded(ip)
	http.SetCookie(w, &http.Cookie{Name: "clawrium_session", Value: token, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: int(SessionLifetime.Seconds())})
	writeJSON(w, http.StatusOK, map[string]string{"status": "signed in"})
}
func (s *Service) changePassword(w http.ResponseWriter, r *http.Request, token string) {
	var request passwordRequest
	if err := decode(r, &request); err != nil {
		writeJSON(w, 400, map[string]string{"error": "invalid password change request"})
		return
	}
	if err := s.ChangePassword(r.Context(), token, request.CurrentPassword, request.NewPassword); err != nil {
		if errors.Is(err, ErrInvalidCredentials) {
			writeJSON(w, 401, map[string]string{"error": "current password is incorrect"})
		} else if errors.Is(err, ErrPasswordTooShort) || errors.Is(err, ErrPasswordTooLong) {
			writeJSON(w, 400, map[string]string{"error": err.Error()})
		} else {
			writeJSON(w, 503, map[string]string{"error": "password change is temporarily unavailable"})
		}
		return
	}
	writeJSON(w, 200, map[string]string{"status": "password changed"})
}
