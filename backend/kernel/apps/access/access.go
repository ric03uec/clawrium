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
	"mime"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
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
	DB                    *pgxpool.Pool
	InstallationKey       []byte
	// SecureCookies is enabled only by the HTTPS deployment. It is deliberately
	// configuration, not a request-header inference: a client-controlled
	// Forwarded/X-Forwarded-Proto header must never weaken this boundary.
	SecureCookies         bool
	Now                   func() time.Time
	bootstrapBeforeCommit func() error
	bootstrapAfterCommit  func() error
	consumeAfterCommit    func() error
	mu                    sync.Mutex
	failures              map[string]failure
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

func New(db *pgxpool.Pool, installationKey []byte) *Service {
	return &Service{DB: db, InstallationKey: installationKey, Now: time.Now, failures: make(map[string]failure)}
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
CREATE INDEX IF NOT EXISTS admin_sessions_expires_at_idx ON admin_sessions(expires_at);
CREATE TABLE IF NOT EXISTS admin_initial_delivery (
 id boolean PRIMARY KEY DEFAULT true CHECK (id),
 ciphertext bytea NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);`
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
// is consumed only at initial creation; otherwise an encrypted, one-time
// database delivery is created for the local clawrium-admin command to reveal.
// Keeping it in the same transaction as the account prevents a crash from
// publishing a delivery without an account (or an account without delivery).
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
	if _, err = tx.Exec(ctx, "INSERT INTO admin_account(id, username, password_hash) VALUES(true, $1, $2)", AdminUsername, string(hash)); err != nil {
		return err
	}
	if generated {
		ciphertext, err := encryptInitialPassword(password, s.InstallationKey)
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "INSERT INTO admin_initial_delivery(id, ciphertext) VALUES(true, $1)", ciphertext); err != nil {
			return err
		}
	}
	if s.bootstrapBeforeCommit != nil {
		if err := s.bootstrapBeforeCommit(); err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	if s.bootstrapAfterCommit != nil {
		return s.bootstrapAfterCommit()
	}
	return nil
}

func encryptInitialPassword(password string, key []byte) ([]byte, error) {
	if len(key) != 32 {
		return nil, errors.New("installation key is invalid")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	ciphertext := gcm.Seal(nil, nonce, []byte(password), nil)
	return append(nonce, ciphertext...), nil
}

// ConsumeInitialPassword consumes the encrypted delivery before attempting
// terminal output. Terminal I/O and a database commit cannot be atomic: this
// deliberately favors at-most-once exposure, so an output or ambiguous-commit
// failure is not retried. The local operator must reset the password instead.
// Change/reset share the account lock and therefore serialize with consumption.
// It is callable only from the local container maintenance command, never over
// HTTP.
func (s *Service) ConsumeInitialPassword(ctx context.Context, out io.Writer) error {
	if len(s.InstallationKey) != 32 {
		return errors.New("installation key is invalid")
	}
	conn, err := s.DB.Acquire(ctx)
	if err != nil {
		return err
	}
	defer conn.Release()
	// A session advisory lock spans the committed delete and terminal write.
	// Change/reset acquire its transaction-scoped counterpart, so neither can
	// complete in the middle of a delivery attempt.
	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock(1097)"); err != nil {
		return err
	}
	defer conn.Exec(context.Background(), "SELECT pg_advisory_unlock(1097)")
	tx, err := conn.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "SELECT 1 FROM admin_account WHERE id=true FOR UPDATE"); err != nil {
		return err
	}
	var b []byte
	if err := tx.QueryRow(ctx, "SELECT ciphertext FROM admin_initial_delivery WHERE id=true FOR UPDATE").Scan(&b); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return errors.New("no unread initial password is available")
		}
		return err
	}
	block, err := aes.NewCipher(s.InstallationKey)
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
	if _, err := tx.Exec(ctx, "DELETE FROM admin_initial_delivery WHERE id=true"); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("consume initial password: commit delivery state: %w", err)
	}
	if s.consumeAfterCommit != nil {
		return s.consumeAfterCommit()
	}
	if _, err = fmt.Fprintln(out, strings.TrimSpace(string(plain))); err != nil {
		return fmt.Errorf("initial password delivery was consumed but terminal output failed; reset the admin password locally: %w", err)
	}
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
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(1097)"); err != nil {
		return err
	}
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
	if _, err = tx.Exec(ctx, "DELETE FROM admin_initial_delivery WHERE id=true"); err != nil {
		return err
	}
	return tx.Commit(ctx)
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
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(1097)"); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, "SELECT 1 FROM admin_account WHERE id=true FOR UPDATE"); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, "UPDATE admin_account SET password_hash=$1 WHERE id=true", string(hash)); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, "DELETE FROM admin_sessions"); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, "DELETE FROM admin_initial_delivery WHERE id=true"); err != nil {
		return err
	}
	return tx.Commit(ctx)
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
	// Authentication responses must never be replayed from an intermediary or
	// browser history after a sign-out or session revocation.
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func decode(r *http.Request, value any) error {
	defer r.Body.Close()
	contentType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || contentType != "application/json" {
		return errors.New("expected application/json")
	}
	return json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(value)
}

// Browser state changes must be same-site. CLI clients do not send
// Fetch-Metadata and remain supported; browsers do, so reject cross-site
// requests before cookies or request bodies are acted on.
func sameSiteStateChange(r *http.Request) bool {
	site := r.Header.Get("Sec-Fetch-Site")
	return site == "" || site == "same-origin" || site == "same-site" || site == "none"
}

func browserRequest(r *http.Request) bool {
	// Application documents redirect regardless of a client-provided Accept
	// header. API paths remain JSON-only for clawctl and other machine clients.
	return r.Method == http.MethodGet && !strings.HasPrefix(r.URL.Path, "/api/")
}

func unauthorized(w http.ResponseWriter, r *http.Request, message string) {
	if browserRequest(r) {
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, "/sign-in", http.StatusFound)
		return
	}
	writeJSON(w, http.StatusUnauthorized, map[string]string{"error": message})
}

func (s *Service) Handler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/auth/sign-in" && r.Method == http.MethodPost {
			if !sameSiteStateChange(r) {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "cross-site request rejected"})
				return
			}
			s.signIn(w, r)
			return
		}
		if r.URL.Path == "/healthz" || r.URL.Path == "/sign-in" || r.URL.Path == "/sign-in/" || strings.HasPrefix(r.URL.Path, "/_next/") || r.URL.Path == "/favicon.ico" {
			next.ServeHTTP(w, r)
			return
		}
		tokenCookie, err := r.Cookie("clawrium_session")
		if err != nil || tokenCookie.Value == "" {
			unauthorized(w, r, "authentication required")
			return
		}
		ok, err := s.session(r.Context(), tokenCookie.Value)
		if err != nil || !ok {
			unauthorized(w, r, "session is invalid or expired")
			return
		}
		if r.URL.Path == "/api/auth/logout" && r.Method == http.MethodPost {
			if !sameSiteStateChange(r) {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "cross-site request rejected"})
				return
			}
			if err := s.revoke(r.Context(), tokenCookie.Value); err != nil {
				writeJSON(w, 503, map[string]string{"error": "sign-out is temporarily unavailable"})
				return
			}
			http.SetCookie(w, &http.Cookie{Name: "clawrium_session", MaxAge: -1, Path: "/", HttpOnly: true, Secure: s.SecureCookies, SameSite: http.SameSiteStrictMode})
			writeJSON(w, http.StatusOK, map[string]string{"status": "signed out"})
			return
		}
		if r.URL.Path == "/api/auth/session" && r.Method == http.MethodGet {
			// This deliberately has no identity payload: the CLI only needs an
			// authoritative server-side answer about the opaque cookie it holds.
			writeJSON(w, http.StatusOK, map[string]string{"status": "signed in"})
			return
		}
		if r.URL.Path == "/api/auth/password" && r.Method == http.MethodPost {
			if !sameSiteStateChange(r) {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "cross-site request rejected"})
				return
			}
			s.changePassword(w, r, tokenCookie.Value)
			return
		}
		token := tokenCookie.Value
		next.ServeHTTP(w, r.WithContext(WithSession(r.Context(), Session{
			ID: fmt.Sprintf("%x", tokenHash(token)),
			Alive: func(ctx context.Context) bool {
				ok, err := s.session(ctx, token)
				return err == nil && ok
			},
		})))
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
	http.SetCookie(w, &http.Cookie{Name: "clawrium_session", Value: token, Path: "/", HttpOnly: true, Secure: s.SecureCookies, SameSite: http.SameSiteStrictMode, MaxAge: int(SessionLifetime.Seconds())})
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
