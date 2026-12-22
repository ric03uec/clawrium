// Package sandboxes owns the persistent, host-independent sandbox catalogue.
package sandboxes

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/ssh"
)

const defaultMaxInstallCount = 3

var identifierPart = regexp.MustCompile(`[^a-z0-9]+`)

type Sandbox struct {
	Name            string            `json:"name"`
	Identifier      string            `json:"identifier"`
	Description     string            `json:"description"`
	Labels          map[string]string `json:"labels"`
	MaxInstallCount int               `json:"max_install_count"`
	User            string            `json:"user"`
	KeyFingerprint  string            `json:"key_fingerprint"`
	Hosts           []Host            `json:"hosts"`
}
type Host struct {
	Name  string `json:"name"`
	State string `json:"state"`
}
type createRequest struct {
	Name            string            `json:"name"`
	Description     string            `json:"description"`
	Labels          map[string]string `json:"labels"`
	MaxInstallCount *int              `json:"max_install_count"`
}
type settingRequest struct {
	DefaultMaxInstallCount *int `json:"default_max_install_count"`
}

type Service struct {
	DB  *pgxpool.Pool
	key []byte
}

func New(db *pgxpool.Pool, installationKey []byte) (*Service, error) {
	if len(installationKey) != 32 {
		return nil, errors.New("sandbox encryption key is invalid")
	}
	return &Service{DB: db, key: append([]byte(nil), installationKey...)}, nil
}

func Migration() string {
	return `
CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value text NOT NULL);
INSERT INTO settings(key,value) VALUES ('default_max_install_count','3') ON CONFLICT (key) DO NOTHING;
CREATE TABLE IF NOT EXISTS sandboxes (
 name text PRIMARY KEY,
 identifier text NOT NULL UNIQUE,
 description text NOT NULL DEFAULT '',
 labels jsonb NOT NULL DEFAULT '{}'::jsonb,
 max_install_count integer NOT NULL CHECK (max_install_count >= 1),
 user_name text NOT NULL UNIQUE,
 key_fingerprint text NOT NULL,
 private_key_ciphertext bytea NOT NULL,
 public_key text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sandbox_hosts (
 sandbox_name text NOT NULL REFERENCES sandboxes(name) ON DELETE CASCADE,
 host_name text NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
 state text NOT NULL CHECK (state IN ('configured','installing','installed','failed')),
 PRIMARY KEY(sandbox_name,host_name)
);
CREATE TABLE IF NOT EXISTS sandbox_logs (id bigserial PRIMARY KEY, sandbox_name text NOT NULL REFERENCES sandboxes(name) ON DELETE CASCADE, host_name text REFERENCES hosts(id) ON DELETE CASCADE, created_at timestamptz NOT NULL DEFAULT now(), line text NOT NULL);
`
}

func validCount(n int) error {
	if n < 1 {
		return errors.New("max install count must be a whole number of 1 or more")
	}
	return nil
}
func identifier(name string) (string, error) {
	n := strings.TrimSpace(strings.ToLower(name))
	n = identifierPart.ReplaceAllString(n, "-")
	n = strings.Trim(n, "-")
	if n == "" || len(n) > 63 {
		return "", errors.New("sandbox name must produce an identifier of 1 to 63 lowercase letters, numbers, or hyphens")
	}
	return n, nil
}

// linuxUser projects a public identifier into Ubuntu useradd's 32-character
// namespace. The hash suffix makes long shared prefixes unambiguous.
func linuxUser(id string) string {
	user := "claw-" + id
	if len(user) <= 32 {
		return user
	}
	sum := sha256.Sum256([]byte(id))
	return "claw-" + id[:20] + "-" + hex.EncodeToString(sum[:])[:6]
}
func validName(name string) error {
	if strings.TrimSpace(name) == "" || len(name) > 120 {
		return errors.New("sandbox name is required and must be at most 120 characters")
	}
	return nil
}
func validLabels(labels map[string]string) error {
	for k, v := range labels {
		if strings.TrimSpace(k) == "" || strings.TrimSpace(v) == "" {
			return errors.New("sandbox labels must have non-empty keys and values")
		}
	}
	return nil
}
func encrypt(key, plaintext []byte) ([]byte, error) {
	b, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	g, err := cipher.NewGCM(b)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, g.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		return nil, err
	}
	return g.Seal(nonce, nonce, plaintext, nil), nil
}
func decrypt(key, ciphertext []byte) ([]byte, error) {
	b, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	g, err := cipher.NewGCM(b)
	if err != nil {
		return nil, err
	}
	if len(ciphertext) < g.NonceSize() {
		return nil, errors.New("sandbox ciphertext is invalid")
	}
	return g.Open(nil, ciphertext[:g.NonceSize()], ciphertext[g.NonceSize():], nil)
}

func (s *Service) defaultCount(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}) (int, error) {
	var v string
	if err := q.QueryRow(ctx, "SELECT value FROM settings WHERE key='default_max_install_count'").Scan(&v); err != nil {
		return 0, err
	}
	var n int
	if _, err := fmt.Sscan(v, &n); err != nil {
		return 0, err
	}
	return n, validCount(n)
}
func fingerprint(pub ssh.PublicKey) string {
	sum := sha256.Sum256(pub.Marshal())
	return "SHA256:" + base64.RawStdEncoding.EncodeToString(sum[:])
}

func (s *Service) Create(ctx context.Context, req createRequest) (*Sandbox, error) {
	if err := validName(req.Name); err != nil {
		return nil, err
	}
	if err := validLabels(req.Labels); err != nil {
		return nil, err
	}
	id, err := identifier(req.Name)
	if err != nil {
		return nil, err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	n := 0
	if req.MaxInstallCount != nil {
		n = *req.MaxInstallCount
	} else if n, err = s.defaultCount(ctx, tx); err != nil {
		return nil, err
	}
	if err = validCount(n); err != nil {
		return nil, err
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, fmt.Errorf("generate sandbox SSH key: %w", err)
	}
	sshPub, err := ssh.NewPublicKey(pub)
	if err != nil {
		return nil, err
	}
	private := []byte(base64.StdEncoding.EncodeToString(priv))
	ciphertext, err := encrypt(s.key, private)
	if err != nil {
		return nil, err
	}
	labels := req.Labels
	if labels == nil {
		labels = map[string]string{}
	}
	data, err := json.Marshal(labels)
	if err != nil {
		return nil, err
	}
	user := linuxUser(id)
	keyFP := fingerprint(sshPub)
	public := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(sshPub)))
	_, err = tx.Exec(ctx, "INSERT INTO sandboxes(name,identifier,description,labels,max_install_count,user_name,key_fingerprint,private_key_ciphertext,public_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)", strings.TrimSpace(req.Name), id, req.Description, data, n, user, keyFP, ciphertext, public)
	if err != nil {
		if strings.Contains(err.Error(), "duplicate key") {
			return nil, errors.New("sandbox name or derived identifier already exists")
		}
		return nil, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &Sandbox{Name: strings.TrimSpace(req.Name), Identifier: id, Description: req.Description, Labels: labels, MaxInstallCount: n, User: user, KeyFingerprint: keyFP, Hosts: []Host{}}, nil
}
func scan(row pgx.Row) (*Sandbox, error) {
	var x Sandbox
	var labels []byte
	if err := row.Scan(&x.Name, &x.Identifier, &x.Description, &labels, &x.MaxInstallCount, &x.User, &x.KeyFingerprint); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(labels, &x.Labels); err != nil {
		return nil, err
	}
	x.Hosts = []Host{}
	return &x, nil
}
func (s *Service) Get(ctx context.Context, ref string) (*Sandbox, error) {
	x, err := scan(s.DB.QueryRow(ctx, "SELECT name,identifier,description,labels,max_install_count,user_name,key_fingerprint FROM sandboxes WHERE name=$1 OR identifier=$1", ref))
	if err != nil {
		return nil, err
	}
	rows, err := s.DB.Query(ctx, "SELECT host_name,state FROM sandbox_hosts WHERE sandbox_name=$1 ORDER BY host_name", x.Name)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var h Host
		if err := rows.Scan(&h.Name, &h.State); err != nil {
			return nil, err
		}
		x.Hosts = append(x.Hosts, h)
	}
	return x, rows.Err()
}
func (s *Service) List(ctx context.Context) ([]Sandbox, error) {
	rows, err := s.DB.Query(ctx, `SELECT s.name,s.identifier,s.description,s.labels,s.max_install_count,s.user_name,s.key_fingerprint,COALESCE((SELECT jsonb_agg(jsonb_build_object('name',h.host_name,'state',h.state) ORDER BY h.host_name) FROM sandbox_hosts h WHERE h.sandbox_name=s.name),'[]'::jsonb) FROM sandboxes s ORDER BY s.name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Sandbox{}
	for rows.Next() {
		var x Sandbox
		var labels, hosts []byte
		if err := rows.Scan(&x.Name, &x.Identifier, &x.Description, &labels, &x.MaxInstallCount, &x.User, &x.KeyFingerprint, &hosts); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(labels, &x.Labels); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(hosts, &x.Hosts); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}
func write(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
func (s *Service) Handler(w http.ResponseWriter, r *http.Request) {
	p := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/sandboxes"), "/")
	switch {
	case p == "" && r.Method == http.MethodGet:
		x, e := s.List(r.Context())
		if e != nil {
			write(w, 500, map[string]string{"error": "read sandboxes"})
			return
		}
		write(w, 200, map[string]any{"sandboxes": x})
	case p == "" && r.Method == http.MethodPost:
		var q createRequest
		if json.NewDecoder(r.Body).Decode(&q) != nil {
			write(w, 400, map[string]string{"error": "invalid sandbox request"})
			return
		}
		x, e := s.Create(r.Context(), q)
		if e != nil {
			write(w, 400, map[string]string{"error": e.Error()})
			return
		}
		write(w, 201, map[string]any{"sandbox": x})
	case p != "" && r.Method == http.MethodGet:
		x, e := s.Get(r.Context(), p)
		if errors.Is(e, pgx.ErrNoRows) {
			write(w, 404, map[string]string{"error": "sandbox not found"})
			return
		}
		if e != nil {
			write(w, 500, map[string]string{"error": "read sandbox"})
			return
		}
		write(w, 200, map[string]any{"sandbox": x})
	default:
		write(w, 405, map[string]string{"error": "method not allowed"})
	}
}
func (s *Service) SettingsHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		n, e := s.defaultCount(r.Context(), s.DB)
		if e != nil {
			write(w, 500, map[string]string{"error": "read settings"})
			return
		}
		write(w, 200, map[string]int{"default_max_install_count": n})
		return
	}
	if r.Method == http.MethodPut {
		var q settingRequest
		if json.NewDecoder(r.Body).Decode(&q) != nil || q.DefaultMaxInstallCount == nil {
			write(w, 400, map[string]string{"error": "default max install count is required"})
			return
		}
		if e := validCount(*q.DefaultMaxInstallCount); e != nil {
			write(w, 400, map[string]string{"error": e.Error()})
			return
		}
		_, e := s.DB.Exec(r.Context(), "UPDATE settings SET value=$1 WHERE key='default_max_install_count'", fmt.Sprint(*q.DefaultMaxInstallCount))
		if e != nil {
			write(w, 500, map[string]string{"error": "save settings"})
			return
		}
		write(w, 200, map[string]int{"default_max_install_count": *q.DefaultMaxInstallCount})
		return
	}
	write(w, 405, map[string]string{"error": "method not allowed"})
}

// PublicKeyForInstallation is deliberately internal-to-kernel key custody: it
// returns only a public key for later host installation workflows.
func (s *Service) PublicKeyForInstallation(ctx context.Context, ref string) (string, error) {
	var key string
	err := s.DB.QueryRow(ctx, "SELECT public_key FROM sandboxes WHERE name=$1 OR identifier=$1", ref).Scan(&key)
	return key, err
}
func SortedLabels(labels map[string]string) []string {
	out := make([]string, 0, len(labels))
	for k, v := range labels {
		out = append(out, k+"="+v)
	}
	sort.Strings(out)
	return out
}
func FingerprintForPublicKey(key string) (string, error) {
	p, _, _, _, err := ssh.ParseAuthorizedKey([]byte(key))
	if err != nil {
		return "", err
	}
	return fingerprint(p), nil
}
func PrivateKeyCiphertextHex(ciphertext []byte) string { return hex.EncodeToString(ciphertext) }
