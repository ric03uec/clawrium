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
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"maps"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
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
	CreatedAt       string            `json:"created_at"`
	KeyGeneratedAt  string            `json:"key_generated_at"`
	KeyReplacedAt   string            `json:"key_replaced_at,omitempty"`
	Hosts           []Host            `json:"hosts"`
	Agents          []Agent           `json:"agents"`
}

// Agent is an agent defined in the sandbox, as the sandbox's detail lists it.
type Agent struct {
	Name            string `json:"name"`
	Identifier      string `json:"identifier"`
	Type            string `json:"type"`
	Version         string `json:"version"`
	State           string `json:"state"`
	StateReason     string `json:"state_reason"`
	DefaultProvider string `json:"default_provider"`
	Warning         string `json:"warning,omitempty"`
	Providers       []struct {
		Name    string `json:"name"`
		Removed bool   `json:"removed,omitempty"`
	} `json:"providers"`
}
type Host struct {
	DisplayName string `json:"display_name"`
	Address     string `json:"address"`
	Name        string `json:"name"`
	State       string `json:"state"`
	Reason      string `json:"reason,omitempty"`
	Warning     string `json:"warning,omitempty"`
	InstalledAt string `json:"installed_at,omitempty"`
	// The key last applied to this host.
	KeyFingerprint string `json:"key_fingerprint,omitempty"`
}
type Operation struct {
	SandboxIdentifier string         `json:"sandbox_identifier"`
	ID                string         `json:"id"`
	Sandbox           string         `json:"sandbox"`
	Host              string         `json:"host"`
	Type              string         `json:"type"`
	Status            string         `json:"status"`
	Reason            string         `json:"reason,omitempty"`
	StartedAt         string         `json:"started_at,omitempty"`
	FinishedAt        string         `json:"finished_at,omitempty"`
	Warning           string         `json:"warning,omitempty"`
	Lines             []string       `json:"lines"`
	Entries           operations.Log `json:"entries"`
}
type createRequest struct {
	Name            string            `json:"name"`
	Description     string            `json:"description"`
	Labels          map[string]string `json:"labels"`
	MaxInstallCount *int              `json:"max_install_count"`
}
type editRequest struct {
	Name            *string            `json:"name"`
	Description     *string            `json:"description"`
	Labels          *map[string]string `json:"labels"`
	MaxInstallCount *int               `json:"max_install_count"`
	ReplaceKeys     bool               `json:"replace_keys"`
}
type settingRequest struct {
	DefaultMaxInstallCount *int `json:"default_max_install_count"`
}

type Service struct {
	DB    *pgxpool.Pool
	key   []byte
	hosts *operations.Service
	// OpenCredential reads a stored provider credential for delivery to a host.
	OpenCredential func(provider string, sealed []byte) ([]byte, error)
	terminals      terminals
	// What this deployment runs with, reported beside the settings. GUIPort is
	// the published port, zero when the deployment does not say.
	OperationLimit, GUIPort int
}

func New(db *pgxpool.Pool, installationKey []byte, hosts ...*operations.Service) (*Service, error) {
	if len(installationKey) != 32 {
		return nil, errors.New("sandbox encryption key is invalid")
	}
	s := &Service{DB: db, key: append([]byte(nil), installationKey...)}
	if len(hosts) != 0 {
		s.hosts = hosts[0]
	}
	// Remote work cannot safely be assumed to have completed after a kernel
	// death.  Preserve the pair so retry can verify an idempotent replay, but
	// never leave an operator-facing Installing state behind.
	// Whatever was running was cut short with the server.
	if _, err := db.Exec(context.Background(), `UPDATE activity SET status='interrupted',reason='workflow interrupted by kernel restart' WHERE kind='sandbox' AND status='running'`); err != nil {
		return nil, err
	}
	if _, err := db.Exec(context.Background(), `WITH interrupted AS (UPDATE sandbox_operations SET status='failed',reason='workflow interrupted by kernel restart',finished_at=now() WHERE status='running' RETURNING sandbox_name,host_name) UPDATE sandbox_hosts h SET state='failed',reason='workflow interrupted by kernel restart' FROM interrupted i WHERE h.sandbox_name=i.sandbox_name AND h.host_name=i.host_name`); err != nil {
		return nil, err
	}
	// Delete reservations are controller-local. A shutdown can interrupt after
	// reservation but before any remote operation starts; release it so the
	// operator can inspect and retry rather than strand the sandbox forever.
	if _, err := db.Exec(context.Background(), `UPDATE sandboxes SET deleting=false WHERE deleting=true`); err != nil {
		return nil, err
	}
	return s, nil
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

// InstallMigration keeps sandbox work separate from host operations while
// retaining the explicit FK which lets either detail page show the same log.
func InstallMigration() string {
	return `
ALTER TABLE sandbox_hosts ADD COLUMN IF NOT EXISTS reason text NOT NULL DEFAULT '';
ALTER TABLE sandbox_hosts ADD COLUMN IF NOT EXISTS installed_at timestamptz;
CREATE TABLE IF NOT EXISTS sandbox_operations (
 id text PRIMARY KEY, sandbox_name text NOT NULL REFERENCES sandboxes(name) ON UPDATE CASCADE ON DELETE CASCADE,
 host_name text NOT NULL REFERENCES hosts(id) ON DELETE CASCADE, operation_type text NOT NULL CHECK(operation_type='install'),
 status text NOT NULL CHECK(status IN ('running','succeeded','failed')), reason text NOT NULL DEFAULT '',
 started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS sandbox_operations_pair_idx ON sandbox_operations(sandbox_name,host_name,started_at);
CREATE TABLE IF NOT EXISTS sandbox_operation_logs (operation_id text NOT NULL REFERENCES sandbox_operations(id) ON DELETE CASCADE, sequence bigserial PRIMARY KEY, line text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
`
}

func SyncMigration() string {
	return `
ALTER TABLE sandbox_operations DROP CONSTRAINT IF EXISTS sandbox_operations_operation_type_check;
ALTER TABLE sandbox_operations ADD CONSTRAINT sandbox_operations_operation_type_check CHECK(operation_type IN ('install','sync'));
ALTER TABLE sandbox_operations ADD COLUMN IF NOT EXISTS key_fingerprint text;
-- A remote write can outlive the kernel that started it. Keep every possible
-- credential for just this pair until one operation confirms the remote state.
ALTER TABLE sandbox_operations ADD COLUMN IF NOT EXISTS key_pending boolean NOT NULL DEFAULT false;
CREATE OR REPLACE VIEW sandbox_host_key_refs AS
 SELECT sandbox_name,host_name,key_fingerprint FROM sandbox_hosts
 UNION
 SELECT o.sandbox_name,o.host_name,o.key_fingerprint FROM sandbox_operations o
 JOIN sandbox_hosts h USING (sandbox_name,host_name)
 WHERE o.key_pending AND o.key_fingerprint IS NOT NULL;
`
}

// UninstallMigration adds the reverse, root-owned lifecycle operation.  It is
// deliberately a new migration: installations made by older kernels retain
// their complete history and can still be removed safely.
func UninstallMigration() string {
	return `ALTER TABLE sandbox_operations DROP CONSTRAINT IF EXISTS sandbox_operations_operation_type_check;
ALTER TABLE sandbox_operations ADD CONSTRAINT sandbox_operations_operation_type_check CHECK(operation_type IN ('install','sync','uninstall'));
ALTER TABLE sandboxes ADD COLUMN IF NOT EXISTS deleting boolean NOT NULL DEFAULT false;`
}

// EditMigration is deliberately separate from the create migration. Existing
// installations have recorded migration 11 and must receive this upgrade.
func EditMigration() string {
	return `
CREATE TABLE IF NOT EXISTS sandbox_retired_keys (sandbox_identifier text NOT NULL REFERENCES sandboxes(identifier) ON DELETE CASCADE, private_key_ciphertext bytea NOT NULL, public_key text NOT NULL, key_fingerprint text NOT NULL, retired_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE sandboxes ADD COLUMN IF NOT EXISTS key_replaced_at timestamptz;
ALTER TABLE sandbox_hosts ADD COLUMN IF NOT EXISTS key_fingerprint text;
UPDATE sandbox_hosts h SET key_fingerprint=s.key_fingerprint FROM sandboxes s WHERE h.sandbox_name=s.name AND h.key_fingerprint IS NULL;
ALTER TABLE sandbox_hosts ALTER COLUMN key_fingerprint SET NOT NULL;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sandbox_hosts_sandbox_name_fkey' AND confupdtype <> 'c') THEN
   ALTER TABLE sandbox_hosts DROP CONSTRAINT sandbox_hosts_sandbox_name_fkey;
   ALTER TABLE sandbox_hosts ADD CONSTRAINT sandbox_hosts_sandbox_name_fkey FOREIGN KEY (sandbox_name) REFERENCES sandboxes(name) ON DELETE CASCADE ON UPDATE CASCADE;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sandbox_logs_sandbox_name_fkey' AND confupdtype <> 'c') THEN
   ALTER TABLE sandbox_logs DROP CONSTRAINT sandbox_logs_sandbox_name_fkey;
   ALTER TABLE sandbox_logs ADD CONSTRAINT sandbox_logs_sandbox_name_fkey FOREIGN KEY (sandbox_name) REFERENCES sandboxes(name) ON DELETE CASCADE ON UPDATE CASCADE;
 END IF;
END $$;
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

// lockNamespace serializes changes to both spellings in the shared public
// namespace. PostgreSQL unique constraints cover each column independently;
// this closes the cross-column create/rename race without exposing a mutable
// alias.
func lockNamespace(ctx context.Context, tx pgx.Tx, values ...string) error {
	seen := map[string]bool{}
	keys := make([]string, 0, len(values))
	for _, value := range values {
		if !seen[value] {
			seen[value] = true
			keys = append(keys, value)
		}
	}
	sort.Strings(keys)
	for _, value := range keys {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", value); err != nil {
			return err
		}
	}
	return nil
}

func namespaceConflict(ctx context.Context, tx pgx.Tx, first, second, selfID string) (bool, error) {
	var exists bool
	err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM sandboxes WHERE (name=$1 OR identifier=$1 OR name=$2 OR identifier=$2) AND identifier<>$3)", first, second, selfID).Scan(&exists)
	return exists, err
}

// sandboxRecord is the activity record of something done to a sandbox, whose
// identifier is the reference that stays when it is renamed.
func sandboxRecord(identifier, name, action string) activity.Record {
	return activity.Record{Kind: activity.Sandbox, Object: identifier, Name: name, Action: action}
}

// operationRecord is that of an operation on one host, which is running.
func operationRecord(identifier, name, action, operation, host, hostName string) activity.Record {
	r := sandboxRecord(identifier, name, action)
	r.Status, r.OperationID, r.HostID, r.HostName = activity.Running, operation, host, hostName
	return r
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
	name := strings.TrimSpace(req.Name)
	if err = lockNamespace(ctx, tx, name, id); err != nil {
		return nil, err
	}
	if conflict, lockErr := namespaceConflict(ctx, tx, name, id, ""); lockErr != nil {
		return nil, lockErr
	} else if conflict {
		return nil, errors.New("sandbox name or derived identifier already exists")
	}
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
	var createdAt time.Time
	err = tx.QueryRow(ctx, "INSERT INTO sandboxes(name,identifier,description,labels,max_install_count,user_name,key_fingerprint,private_key_ciphertext,public_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING created_at", name, id, req.Description, data, n, user, keyFP, ciphertext, public).Scan(&createdAt)
	if err != nil {
		if strings.Contains(err.Error(), "duplicate key") {
			return nil, errors.New("sandbox name or derived identifier already exists")
		}
		return nil, err
	}
	if err = activity.Write(ctx, tx, sandboxRecord(id, name, activity.Create)); err != nil {
		return nil, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &Sandbox{Name: name, Identifier: id, Description: req.Description, Labels: labels, MaxInstallCount: n, User: user, KeyFingerprint: keyFP, CreatedAt: createdAt.UTC().Format(time.RFC3339Nano), KeyGeneratedAt: createdAt.UTC().Format(time.RFC3339Nano), Hosts: []Host{}, Agents: []Agent{}}, nil
}

// Edit changes the catalogue record only. A rename deliberately retains the
// immutable identifier and Linux user; the database cascades its references
// to installed-host and log records in the same transaction.
func (s *Service) Edit(ctx context.Context, ref string, req editRequest) (*Sandbox, error) {
	if req.Name == nil && req.Description == nil && req.Labels == nil && req.MaxInstallCount == nil && !req.ReplaceKeys {
		return nil, errors.New("sandbox edit requires at least one change")
	}
	if req.Name != nil && validName(*req.Name) != nil {
		return nil, validName(*req.Name)
	}
	if req.Labels != nil && validLabels(*req.Labels) != nil {
		return nil, validLabels(*req.Labels)
	}
	if req.MaxInstallCount != nil && validCount(*req.MaxInstallCount) != nil {
		return nil, validCount(*req.MaxInstallCount)
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	var name, id, description, user, oldFP string
	var deleting bool
	var labelsBytes, oldCipher []byte
	var max int
	var oldPublic string
	if err = tx.QueryRow(ctx, "SELECT name,identifier,description,labels,max_install_count,user_name,key_fingerprint,private_key_ciphertext,public_key,deleting FROM sandboxes WHERE name=$1 OR identifier=$1 FOR UPDATE", ref).Scan(&name, &id, &description, &labelsBytes, &max, &user, &oldFP, &oldCipher, &oldPublic, &deleting); err != nil {
		return nil, err
	}
	if deleting {
		return nil, errors.New("sandbox deletion is already running")
	}
	persistedName, before, beforeMax := name, description, max
	if req.Name != nil {
		if err = lockNamespace(ctx, tx, persistedName, id, strings.TrimSpace(*req.Name)); err != nil {
			return nil, err
		}
	}
	var labels map[string]string
	if err = json.Unmarshal(labelsBytes, &labels); err != nil {
		return nil, err
	}
	if req.MaxInstallCount != nil {
		var hosts int
		if err = tx.QueryRow(ctx, "SELECT count(*) FROM sandbox_hosts WHERE sandbox_name=$1", persistedName).Scan(&hosts); err != nil {
			return nil, err
		}
		if *req.MaxInstallCount < hosts {
			return nil, fmt.Errorf("max install count cannot be below the %d hosts this sandbox is on", hosts)
		}
		max = *req.MaxInstallCount
	}
	var changes []string
	if req.Name != nil {
		clashes, lockErr := namespaceConflict(ctx, tx, strings.TrimSpace(*req.Name), id, id)
		if lockErr != nil {
			return nil, lockErr
		}
		if clashes {
			return nil, errors.New("sandbox name already exists or conflicts with an identifier")
		}
		name = strings.TrimSpace(*req.Name)
	}
	if name != persistedName {
		changes = append(changes, "Renamed from "+persistedName)
	}
	if req.Description != nil {
		description = *req.Description
	}
	if description != before {
		changes = append(changes, "Description changed")
	}
	if req.Labels != nil {
		if !maps.Equal(labels, *req.Labels) {
			changes = append(changes, "Labels changed")
		}
		labels = *req.Labels
	}
	if max != beforeMax {
		changes = append(changes, "Max install count changed")
	}
	labelsJSON, err := json.Marshal(labels)
	if err != nil {
		return nil, err
	}
	newFP, newCipher, newPublic := oldFP, oldCipher, oldPublic
	rotated := false
	if req.ReplaceKeys {
		var running bool
		if err = tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM sandbox_operations WHERE sandbox_name=$1 AND status='running')", persistedName).Scan(&running); err != nil {
			return nil, err
		}
		if running {
			return nil, errors.New("sandbox synchronization is already running")
		}
		pub, priv, keyErr := ed25519.GenerateKey(rand.Reader)
		if keyErr != nil {
			return nil, fmt.Errorf("generate sandbox SSH key: %w", keyErr)
		}
		sshPub, keyErr := ssh.NewPublicKey(pub)
		if keyErr != nil {
			return nil, keyErr
		}
		newCipher, keyErr = encrypt(s.key, []byte(base64.StdEncoding.EncodeToString(priv)))
		if keyErr != nil {
			return nil, keyErr
		}
		newFP, newPublic, rotated = fingerprint(sshPub), strings.TrimSpace(string(ssh.MarshalAuthorizedKey(sshPub))), true
		var usingOld int
		if err = tx.QueryRow(ctx, "SELECT count(*) FROM sandbox_host_key_refs WHERE sandbox_name=$1 AND key_fingerprint=$2", persistedName, oldFP).Scan(&usingOld); err != nil {
			return nil, err
		}
		if usingOld > 0 {
			if _, err = tx.Exec(ctx, "INSERT INTO sandbox_retired_keys(sandbox_identifier,private_key_ciphertext,public_key,key_fingerprint) VALUES($1,$2,$3,$4)", id, oldCipher, oldPublic, oldFP); err != nil {
				return nil, err
			}
			if _, err = tx.Exec(ctx, "UPDATE sandbox_hosts SET state='configured' WHERE sandbox_name=$1 AND key_fingerprint=$2 AND state='installed'", persistedName, oldFP); err != nil {
				return nil, err
			}
		}
		if _, err = tx.Exec(ctx, retireUnreferencedKeys, id); err != nil {
			return nil, err
		}
	}
	if rotated {
		_, err = tx.Exec(ctx, "UPDATE sandboxes SET name=$1,description=$2,labels=$3,max_install_count=$4,key_fingerprint=$5,private_key_ciphertext=$6,public_key=$7,key_replaced_at=now() WHERE identifier=$8", name, description, labelsJSON, max, newFP, newCipher, newPublic, id)
	} else {
		_, err = tx.Exec(ctx, "UPDATE sandboxes SET name=$1,description=$2,labels=$3,max_install_count=$4 WHERE identifier=$5", name, description, labelsJSON, max, id)
	}
	if err != nil {
		if strings.Contains(err.Error(), "duplicate key") {
			return nil, errors.New("sandbox name already exists")
		}
		return nil, err
	}
	if rotated {
		changes = append(changes, "SSH key replaced")
	}
	if len(changes) > 0 {
		record := sandboxRecord(id, name, activity.Edit)
		record.Summary = activity.Changes(changes)
		if err = activity.Write(ctx, tx, record); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

const retireUnreferencedKeys = `DELETE FROM sandbox_retired_keys r
WHERE r.sandbox_identifier=(SELECT identifier FROM sandboxes WHERE name=$1 OR identifier=$1)
AND NOT EXISTS (SELECT 1 FROM sandbox_host_key_refs h
                JOIN sandboxes s ON s.name=h.sandbox_name
                WHERE s.identifier=r.sandbox_identifier AND h.key_fingerprint=r.key_fingerprint)`

// RetireUnusedKeys is called by the host sync lifecycle once all configured
// hosts use the current key. It never exposes private key material.
func (s *Service) RetireUnusedKeys(ctx context.Context, ref string) error {
	_, err := s.DB.Exec(ctx, retireUnreferencedKeys, ref)
	return err
}

// Both operator views read a consistent, public projection of the catalogue
// and its host associations. The database supplies the original creation time
// for older records whose key has never been replaced.
const sandboxProjection = `SELECT s.name, s.identifier, s.description, s.labels,
 s.max_install_count, s.user_name, s.key_fingerprint, s.created_at, s.key_replaced_at,
 COALESCE((
   SELECT jsonb_agg(jsonb_build_object(
     'name', h.host_name, 'display_name', coalesce(nullif(machine.name,''), h.host_name),
     'address', machine.address, 'state', h.state, 'reason', h.reason, 'warning', h.warning,
     'installed_at', h.installed_at, 'key_fingerprint', h.key_fingerprint
   ) ORDER BY h.host_name)
   FROM sandbox_hosts h JOIN hosts machine ON machine.id=h.host_name
   WHERE h.sandbox_name=s.name
 ), '[]'::jsonb),
 COALESCE((
   SELECT jsonb_agg(jsonb_build_object(
     'name', r.name, 'identifier', r.identifier, 'type', r.type, 'version', r.version,
     'state', r.state, 'state_reason', r.state_reason, 'default_provider', r.default_provider,
     'providers', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', x.provider_name, 'removed', x.removed_type IS NOT NULL) ORDER BY x.position)
       FROM agent_providers x WHERE x.agent_identifier=r.identifier), '[]'::jsonb)
   ) ORDER BY r.name)
   FROM agent_records r WHERE r.sandbox_identifier=s.identifier
 ), '[]'::jsonb)
 FROM sandboxes s`

func scanSandbox(row pgx.CollectableRow) (Sandbox, error) {
	var x Sandbox
	var labels, hosts, agents []byte
	var createdAt time.Time
	var replacedAt *time.Time
	if err := row.Scan(&x.Name, &x.Identifier, &x.Description, &labels, &x.MaxInstallCount, &x.User, &x.KeyFingerprint, &createdAt, &replacedAt, &hosts, &agents); err != nil {
		return x, err
	}
	if err := json.Unmarshal(labels, &x.Labels); err != nil {
		return x, err
	}
	if err := json.Unmarshal(hosts, &x.Hosts); err != nil {
		return x, err
	}
	if err := json.Unmarshal(agents, &x.Agents); err != nil {
		return x, err
	}
	for i := range x.Agents {
		for _, host := range x.Hosts {
			if warning := operations.AgentWarning(host.Warning, x.Agents[i].Name); warning != "" {
				x.Agents[i].Warning = warning
				break
			}
		}
	}
	x.CreatedAt = createdAt.UTC().Format(time.RFC3339Nano)
	x.KeyGeneratedAt = x.CreatedAt
	if replacedAt != nil {
		x.KeyReplacedAt = replacedAt.UTC().Format(time.RFC3339Nano)
		x.KeyGeneratedAt = x.KeyReplacedAt
	}
	return x, nil
}

func (s *Service) Get(ctx context.Context, ref string) (*Sandbox, error) {
	rows, err := s.DB.Query(ctx, sandboxProjection+" WHERE s.name=$1 OR s.identifier=$1", ref)
	if err != nil {
		return nil, err
	}
	x, err := pgx.CollectExactlyOneRow(rows, scanSandbox)
	if err != nil {
		return nil, err
	}
	return &x, nil
}
func (s *Service) List(ctx context.Context) ([]Sandbox, error) {
	rows, err := s.DB.Query(ctx, sandboxProjection+" ORDER BY s.created_at,s.name")
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanSandbox)
}
func write(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
func (s *Service) Handler(w http.ResponseWriter, r *http.Request) {
	p := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/sandboxes"), "/")
	parts := strings.Split(p, "/")
	if len(parts) == 2 && parts[0] != "" && (parts[1] == "install" || parts[1] == "sync" || parts[1] == "uninstall") && r.Method == http.MethodPost {
		var in struct {
			Host string `json:"host"`
		}
		if json.NewDecoder(r.Body).Decode(&in) != nil || in.Host == "" {
			write(w, 400, map[string]string{"error": "host is required"})
			return
		}
		var o *Operation
		var e error
		if parts[1] == "sync" {
			o, e = s.Sync(r.Context(), parts[0], in.Host)
		} else if parts[1] == "uninstall" {
			o, e = s.Uninstall(r.Context(), parts[0], in.Host)
		} else {
			o, e = s.Install(r.Context(), parts[0], in.Host)
		}
		if e != nil {
			status := http.StatusUnprocessableEntity
			if errors.Is(e, pgx.ErrNoRows) || e.Error() == "sandbox not found" || e.Error() == "host not found" {
				status = 404
			}
			if strings.Contains(e.Error(), "already") || strings.Contains(e.Error(), "max install") || strings.Contains(e.Error(), "running") {
				status = 409
			}
			write(w, status, map[string]string{"error": e.Error()})
			return
		}
		write(w, http.StatusAccepted, map[string]any{"operation": o})
		return
	}
	if len(parts) == 2 && parts[0] != "" && parts[1] == "terminal" && r.Method == http.MethodGet {
		s.Terminal(w, r, parts[0])
		return
	}
	if len(parts) == 2 && parts[0] != "" && parts[1] == "logs" && r.Method == http.MethodGet {
		x, e := s.InstallationLogs(r.Context(), parts[0], r.URL.Query().Get("host"))
		if e != nil {
			write(w, 500, map[string]string{"error": "read sandbox logs"})
			return
		}
		write(w, 200, map[string]any{"operations": x})
		return
	}
	if len(parts) != 1 {
		write(w, 404, map[string]string{"error": "not found"})
		return
	}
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
	case p != "" && r.Method == http.MethodPut:
		var raw map[string]json.RawMessage
		if json.NewDecoder(r.Body).Decode(&raw) != nil {
			write(w, 400, map[string]string{"error": "invalid sandbox edit request"})
			return
		}
		if maximum, ok := raw["max_install_count"]; ok && string(maximum) == "null" {
			write(w, 400, map[string]string{"error": "max install count cannot be removed"})
			return
		}
		var q editRequest
		body, _ := json.Marshal(raw)
		if json.Unmarshal(body, &q) != nil {
			write(w, 400, map[string]string{"error": "invalid sandbox edit request"})
			return
		}
		x, e := s.Edit(r.Context(), p, q)
		if errors.Is(e, pgx.ErrNoRows) {
			write(w, 404, map[string]string{"error": "sandbox not found"})
			return
		}
		if e != nil {
			write(w, 400, map[string]string{"error": e.Error()})
			return
		}
		write(w, 200, map[string]any{"sandbox": x})
	case p != "" && r.Method == http.MethodDelete:
		var q struct {
			ConfirmName string   `json:"confirm_name"`
			Hosts       []string `json:"hosts"`
			Agents      []string `json:"agents"`
		}
		if json.NewDecoder(r.Body).Decode(&q) != nil {
			write(w, 400, map[string]string{"error": "invalid sandbox delete confirmation"})
			return
		}
		sort.Strings(q.Hosts)
		name, e := s.Delete(r.Context(), p, q.ConfirmName, q.Hosts, q.Agents)
		if e != nil {
			status := http.StatusUnprocessableEntity
			if e.Error() == "sandbox not found" {
				status = 404
			}
			if strings.Contains(e.Error(), "inventory changed") {
				status = 409
			}
			write(w, status, map[string]string{"error": e.Error()})
			return
		}
		write(w, 200, map[string]any{"deleted": true, "name": name})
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
		write(w, 200, map[string]int{"default_max_install_count": n, "operation_limit": s.OperationLimit, "gui_port": s.GUIPort})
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
