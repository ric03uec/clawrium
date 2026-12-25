// Package operations owns the kernel's fixed host workflows.  It deliberately
// exposes no command runner: a host operation selects a shipped playbook.
package operations

import (
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
)

//go:embed playbooks/ubuntu-x86_64-initialize.yml
var ubuntuInitialize string

//go:embed playbooks/ubuntu-x86_64-status.yml
var ubuntuStatus string

const (
	Initialize    = "initialize"
	Reinitialize  = "reinitialize"
	Delete        = "delete"
	Check         = "check"
	Rename        = "rename"
	EditLabels    = "edit-labels"
	ChangeAddress = "change-address"
	Update        = "update"
)

func Migration() string {
	return `CREATE TABLE IF NOT EXISTS hosts (id text PRIMARY KEY, platform text NOT NULL CHECK(platform='ubuntu/x86_64'), created_at timestamptz NOT NULL DEFAULT now()); CREATE TABLE IF NOT EXISTS host_operations (id text PRIMARY KEY, host_id text NOT NULL REFERENCES hosts(id) ON DELETE CASCADE, operation_type text NOT NULL CHECK(operation_type='initialize'), status text NOT NULL CHECK(status IN ('waiting','running','succeeded','failed','interrupted')), started_at timestamptz, finished_at timestamptz, duration_ms bigint NOT NULL DEFAULT 0, actual_state jsonb NOT NULL DEFAULT '{}'::jsonb, sequence bigserial NOT NULL); CREATE TABLE IF NOT EXISTS host_operation_logs (operation_id text NOT NULL REFERENCES host_operations(id) ON DELETE CASCADE, sequence bigserial PRIMARY KEY, line text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()); CREATE INDEX IF NOT EXISTS host_operations_host_sequence ON host_operations(host_id, sequence);`
}
func ConnectionMigration() string {
	return `ALTER TABLE hosts ADD COLUMN IF NOT EXISTS ssh_user text; ALTER TABLE hosts ADD COLUMN IF NOT EXISTS ssh_identity_path text; ALTER TABLE hosts ADD COLUMN IF NOT EXISTS ssh_known_hosts_path text; ALTER TABLE hosts ADD COLUMN IF NOT EXISTS ssh_port integer;`
}
func EnrollmentMigration() string {
	return `ALTER TABLE hosts ADD COLUMN IF NOT EXISTS address text NOT NULL DEFAULT ''; ALTER TABLE hosts ADD COLUMN IF NOT EXISTS labels jsonb NOT NULL DEFAULT '{}'::jsonb; ALTER TABLE hosts ADD COLUMN IF NOT EXISTS actual_state text NOT NULL DEFAULT 'ready'; ALTER TABLE hosts ADD COLUMN IF NOT EXISTS machine_identity text NOT NULL DEFAULT ''; CREATE TABLE IF NOT EXISTS host_enrollments (id text PRIMARY KEY, host_id text NOT NULL UNIQUE, address text NOT NULL, ssh_user text NOT NULL, labels jsonb NOT NULL DEFAULT '{}'::jsonb, identity_path text NOT NULL, public_key text NOT NULL, machine_identity text, platform text, verified_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());`
}
func StatusMigration() string {
	return `ALTER TABLE hosts ADD COLUMN IF NOT EXISTS readiness text NOT NULL DEFAULT 'unknown'; ALTER TABLE hosts ADD COLUMN IF NOT EXISTS observation jsonb NOT NULL DEFAULT '{}'::jsonb; ALTER TABLE hosts ADD COLUMN IF NOT EXISTS last_known_observation jsonb NOT NULL DEFAULT '{}'::jsonb; ALTER TABLE hosts ADD COLUMN IF NOT EXISTS last_checked_at timestamptz; ALTER TABLE hosts ADD COLUMN IF NOT EXISTS last_observed_at timestamptz;`
}

// UpdateMigration deliberately changes only metadata and the operation type
// constraint. Host IDs remain the foreign-key target for all historic rows.
func UpdateMigration() string {
	return `ALTER TABLE hosts ADD COLUMN IF NOT EXISTS name text; UPDATE hosts SET name=id WHERE name IS NULL OR name=''; ALTER TABLE hosts ALTER COLUMN name SET NOT NULL; CREATE UNIQUE INDEX IF NOT EXISTS hosts_name_unique ON hosts(name); ALTER TABLE host_operations DROP CONSTRAINT IF EXISTS host_operations_operation_type_check; ALTER TABLE host_operations ADD CONSTRAINT host_operations_operation_type_check CHECK(operation_type IN ('initialize','reinitialize','rotate-key'));`
}
func DeleteMigration() string {
	return `ALTER TABLE host_operations DROP CONSTRAINT IF EXISTS host_operations_operation_type_check; ALTER TABLE host_operations ADD CONSTRAINT host_operations_operation_type_check CHECK(operation_type IN ('initialize','reinitialize','rotate-key','delete'));`
}
func SynchronousActionMigration() string {
	return `ALTER TABLE host_operations DROP CONSTRAINT IF EXISTS host_operations_operation_type_check; ALTER TABLE host_operations ADD CONSTRAINT host_operations_operation_type_check CHECK(operation_type IN ('initialize','reinitialize','rotate-key','delete','check','rename','edit-labels','change-address','update'));`
}

// TimesMigration adds when a host was last saved. Hosts that already exist take
// their creation and update times from what was recorded for them; status checks
// do not count as updates. It also drops ":22" from saved addresses, where a
// default cannot be told apart from a typed one.
func TimesMigration() string {
	return `ALTER TABLE hosts ADD COLUMN IF NOT EXISTS updated_at timestamptz; UPDATE hosts h SET created_at=LEAST(h.created_at,(SELECT min(o.started_at) FROM host_operations o WHERE o.host_id=h.id)), updated_at=GREATEST(h.created_at,(SELECT max(COALESCE(o.finished_at,o.started_at)) FROM host_operations o WHERE o.host_id=h.id AND o.operation_type<>'check')) WHERE h.updated_at IS NULL; ALTER TABLE hosts ALTER COLUMN updated_at SET DEFAULT now(), ALTER COLUMN updated_at SET NOT NULL; ALTER TABLE host_enrollments ADD COLUMN IF NOT EXISTS updated_at timestamptz; UPDATE host_enrollments SET updated_at=GREATEST(created_at,verified_at) WHERE updated_at IS NULL; ALTER TABLE host_enrollments ALTER COLUMN updated_at SET DEFAULT now(), ALTER COLUMN updated_at SET NOT NULL; UPDATE hosts SET address=regexp_replace(regexp_replace(address,'^\[(.*)\]:22$','\1'),'^([^:]+):22$','\1') WHERE address LIKE '%:22'; UPDATE host_enrollments SET address=regexp_replace(regexp_replace(address,'^\[(.*)\]:22$','\1'),'^([^:]+):22$','\1') WHERE address LIKE '%:22';`
}

// timestamp is the precision PostgreSQL keeps, so a time reads back unchanged.
func timestamp() time.Time { return time.Now().UTC().Truncate(time.Microsecond) }

type Operation struct {
	ID          string            `json:"id"`
	Type        string            `json:"type"`
	Status      string            `json:"status"`
	StartedAt   time.Time         `json:"started_at"`
	FinishedAt  *time.Time        `json:"finished_at,omitempty"`
	DurationMS  int64             `json:"duration_ms"`
	ActualState map[string]string `json:"actual_state,omitempty"`
	Lines       []string          `json:"lines"`
	Entries     Log               `json:"entries"`
}
type Host struct {
	ID             string            `json:"id"`
	Name           string            `json:"name"`
	Kind           string            `json:"kind"`
	Address        string            `json:"address"`
	Labels         map[string]string `json:"labels"`
	CreatedAt      time.Time         `json:"created_at"`
	UpdatedAt      time.Time         `json:"updated_at"`
	DesiredState   string            `json:"desired_state"`
	Actual         string            `json:"actual_state"`
	Readiness      string            `json:"readiness"`
	LastCheckedAt  *time.Time        `json:"last_checked_at,omitempty"`
	LastObservedAt *time.Time        `json:"last_observed_at,omitempty"`
	ObservationAge int64             `json:"observation_age_seconds"`
	Observation    *Observation      `json:"observation,omitempty"`
	LastKnown      *Observation      `json:"last_known_observation,omitempty"`
	Platform       string            `json:"platform"`
	// EnrollmentID is present only while the host is saved but not set up, and
	// Setup, its script, only on that host's own description.
	EnrollmentID string `json:"enrollment_id,omitempty"`
	Setup        string `json:"setup,omitempty"`
	// OperationRunning is set in the host list, which omits operations.
	OperationRunning bool `json:"operation_running,omitempty"`
	// Account and SSHKeyFingerprint are safe operator projections.  The
	// controller-only paths and key material below must never cross HTTP.
	Account           string           `json:"account,omitempty"`
	SSHKeyFingerprint string           `json:"ssh_key_fingerprint,omitempty"`
	User              string           `json:"-"`
	IdentityPath      string           `json:"-"`
	KnownHostsPath    string           `json:"-"`
	Port              int              `json:"-"`
	MachineIdentity   string           `json:"machine_identity,omitempty"`
	Operations        []*Operation     `json:"operations"`
	Sandboxes         []SandboxInstall `json:"sandboxes,omitempty"`
	statusMu          *statusGate
}

// SandboxInstall is a read-only projection maintained by the sandbox
// workflow. Keeping it on the host detail lets an operator see every sandbox
// state without giving the host workflow access to sandbox credentials.
type SandboxInstall struct {
	Name        string `json:"name"`
	Identifier  string `json:"identifier"`
	State       string `json:"state"`
	Reason      string `json:"reason,omitempty"`
	Warning     string `json:"warning,omitempty"`
	InstalledAt string `json:"installed_at,omitempty"`
	// Agents are those defined in the sandbox now.
	Agents []SandboxAgent `json:"agents"`
}

type SandboxAgent struct {
	Name       string `json:"name"`
	Identifier string `json:"identifier"`
	Type       string `json:"type"`
	Version    string `json:"version"`
}

// setIdentityProjection records the only identity details the host HTTP
// surface may disclose. A controller-managed key is recognized by its
// generated host-specific comment; foreign or malformed public keys are not
// represented as managed identities.
func (h *Host) setIdentityProjection(publicKey string) {
	h.Account = h.User
	h.SSHKeyFingerprint = managedKeyFingerprint(publicKey, h.ID)
}

// setIdentityProjectionFromPath runs only when the durable identity changes
// or is loaded. Passive host reads use the cached projection and do not touch
// the filesystem or invoke OpenSSH.
func (h *Host) setIdentityProjectionFromPath() {
	if h.IdentityPath == "" {
		h.setIdentityProjection("")
		return
	}
	publicKey, err := os.ReadFile(h.IdentityPath + ".pub")
	if err != nil {
		h.setIdentityProjection("")
		return
	}
	h.setIdentityProjection(string(publicKey))
}

func managedKeyFingerprint(publicKey, hostID string) string {
	key, err := managedPublicKey(publicKey, "clawrium-host-"+hostID)
	if err != nil {
		return ""
	}
	fields := strings.Fields(key)
	if len(fields) != 3 {
		return ""
	}
	blob, err := base64.StdEncoding.DecodeString(fields[1])
	if err != nil || len(blob) == 0 {
		return ""
	}
	sum := sha256.Sum256(blob)
	return "SHA256:" + base64.RawStdEncoding.EncodeToString(sum[:])
}

type PlatformObservation struct {
	OS           string `json:"os"`
	Architecture string `json:"architecture"`
	Version      string `json:"version,omitempty"`
}
type CPUObservation struct {
	LogicalCores int `json:"logical_cores"`
}
type MemoryObservation struct {
	TotalBytes int64 `json:"total_bytes"`
}
type DiskObservation struct {
	Path       string `json:"path"`
	TotalBytes int64  `json:"total_bytes"`
	FreeBytes  int64  `json:"free_bytes"`
}
type Observation struct {
	Reachable    bool                 `json:"reachable"`
	Reason       string               `json:"reason,omitempty"`
	Platform     *PlatformObservation `json:"platform,omitempty"`
	CPU          *CPUObservation      `json:"cpu,omitempty"`
	Memory       *MemoryObservation   `json:"memory,omitempty"`
	Disk         *DiskObservation     `json:"disk,omitempty"`
	ManagedState string               `json:"managed_state,omitempty"`
	Missing      []string             `json:"missing,omitempty"`
}
type enrollment struct {
	progress                                                                      func(string)
	mu                                                                            sync.Mutex
	ID, HostID, Address, User, IdentityPath, PublicKey, MachineIdentity, Platform string
	Labels                                                                        map[string]string
	CreatedAt, UpdatedAt                                                          time.Time
}
type connection struct {
	User           string `json:"user"`
	IdentityPath   string `json:"identity_path"`
	KnownHostsPath string `json:"known_hosts_path"`
	Port           int    `json:"port"`
}

func configuredConnection(id string) (connection, error) {
	var all map[string]connection
	if err := json.Unmarshal([]byte(os.Getenv("CLAWRIUM_HOST_CONNECTIONS")), &all); err != nil {
		return connection{}, fmt.Errorf("host connection configuration is invalid")
	}
	c, ok := all[id]
	if !ok || c.User == "" || !strings.HasPrefix(c.IdentityPath, "/") || !strings.HasPrefix(c.KnownHostsPath, "/") || c.Port < 1 || c.Port > 65535 {
		return connection{}, fmt.Errorf("host connection configuration is unavailable")
	}
	return c, nil
}

// Runner is the only execution seam. Production uses PlaybookRunner; tests
// inject a deterministic runner and never exercise a fabricated success path.
type Runner interface {
	Run(context.Context, Host, func(string)) (map[string]string, error)
}

type PlaybookRunner struct{ Binary string }
type StatusRunner interface {
	Check(context.Context, Host) (*Observation, error)
}

// statusGate serializes status work with host operations. Unlike sync.Mutex,
// checks can stop waiting when their HTTP deadline expires; operations always
// retain ordinary serialization.
type statusGate struct{ token chan struct{} }

func newStatusGate() *statusGate {
	g := &statusGate{token: make(chan struct{}, 1)}
	g.token <- struct{}{}
	return g
}
func (g *statusGate) Lock()   { <-g.token }
func (g *statusGate) Unlock() { g.token <- struct{}{} }
func (g *statusGate) LockContext(ctx context.Context) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-g.token:
		return nil
	}
}

// statusCheckTimeout bounds the synchronous HTTP status refresh, including
// its pinned SSH probe and the fixed status playbook. The client keeps a small
// transport allowance beyond this deadline.
const statusCheckTimeout = 25 * time.Second

type StatusPlaybookRunner struct{ Binary string }

var safeTarget = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$`)
var safeUser = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,30}$`)

func (r PlaybookRunner) Run(ctx context.Context, host Host, output func(string)) (map[string]string, error) {
	if host.Platform != "ubuntu/x86_64" || !safeTarget.MatchString(host.ID) {
		return nil, fmt.Errorf("unsupported host")
	}
	dir, err := os.MkdirTemp("", "clawrium-initialize-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	playbook := filepath.Join(dir, "initialize.yml")
	if err := os.WriteFile(playbook, []byte(ubuntuInitialize), 0600); err != nil {
		return nil, err
	}
	binary := r.Binary
	if binary == "" {
		binary = "ansible-playbook"
	}
	// The inventory argument is data, never a shell fragment. The caller cannot
	// select a command, playbook, extra vars, or Ansible option.
	if host.User == "" || host.IdentityPath == "" || host.KnownHostsPath == "" {
		return nil, fmt.Errorf("host connection is not enrolled")
	}
	port := host.Port
	if port < 1 || port > 65535 {
		return nil, fmt.Errorf("invalid host connection configuration")
	}
	target := host.Address
	if target == "" {
		target = host.ID
	}
	sshTarget := HostOf(target)
	if host.MachineIdentity != "" {
		output(stepPrefix + stepIdentity)
		identity, err := exec.CommandContext(ctx, "ssh", "-i", host.IdentityPath, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile="+host.KnownHostsPath, "-p", fmt.Sprint(port), host.User+"@"+sshTarget, "cat /etc/machine-id").Output()
		if err != nil || strings.TrimSpace(string(identity)) != host.MachineIdentity {
			output(failedPrefix + reasonIdentity)
			return nil, fmt.Errorf("host identity changed or could not be verified")
		}
	}
	args := []string{"-i", sshTarget + ",", "-u", host.User, "--private-key", host.IdentityPath, "--extra-vars", fmt.Sprintf("ansible_port=%d", port), "--ssh-common-args=-o UserKnownHostsFile=" + host.KnownHostsPath + " -o StrictHostKeyChecking=yes"}
	args = append(args, playbook)
	if err := RunPlaybook(exec.CommandContext(ctx, binary, args...), output); err != nil {
		output("remote platform or health check failed")
		return nil, fmt.Errorf("initialize playbook failed")
	}
	output("remote health observation succeeded")
	return map[string]string{"initialized": "true", "platform": host.Platform, "health": "observed", "configuration": "initialized"}, nil
}

// Check runs a second, status-only shipped playbook. It writes only a typed
// result into a controller-owned temporary directory; diagnostics stay private.
func (r StatusPlaybookRunner) Check(ctx context.Context, host Host) (*Observation, error) {
	report := progressFrom(ctx)
	if host.Platform != "ubuntu/x86_64" || host.User == "" || host.IdentityPath == "" || host.KnownHostsPath == "" || host.Port < 1 || host.Port > 65535 {
		report(stepPrefix + stepDetails)
		report(failedPrefix + reasonNotEnrolled)
		return &Observation{Reachable: false, Reason: "host connection is not enrolled"}, nil
	}
	target := HostOf(host.Address)
	if host.MachineIdentity != "" {
		report(stepPrefix + stepIdentity)
		identity, err := exec.CommandContext(ctx, "ssh", "-i", host.IdentityPath, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile="+host.KnownHostsPath, "-p", fmt.Sprint(host.Port), host.User+"@"+target, "cat /etc/machine-id").Output()
		// A stopped or otherwise unreachable target must remain distinguishable
		// from a reachable machine whose pinned identity no longer matches.
		// Treating both as an identity change prevented the status surface from
		// retaining the correct last-known observation during a restart.
		if err != nil {
			report(failedPrefix + reasonUnreachable)
			return &Observation{Reachable: false, Reason: "host unreachable or status playbook failed"}, nil
		}
		if strings.TrimSpace(string(identity)) != host.MachineIdentity {
			report(failedPrefix + reasonIdentity)
			return &Observation{Reachable: false, Reason: "host identity changed or could not be verified"}, nil
		}
	}
	dir, err := os.MkdirTemp("", "clawrium-status-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	if err := os.Chmod(dir, 0700); err != nil {
		return nil, err
	}
	playbook := filepath.Join(dir, "status.yml")
	if err := os.WriteFile(playbook, []byte(ubuntuStatus), 0600); err != nil {
		return nil, err
	}
	result := filepath.Join(dir, "observation.json")
	binary := r.Binary
	if binary == "" {
		binary = "ansible-playbook"
	}
	args := []string{"-i", target + ",", "-u", host.User, "--private-key", host.IdentityPath, "--extra-vars", fmt.Sprintf("ansible_port=%d status_result_path=%s", host.Port, result), "--ssh-common-args=-o UserKnownHostsFile=" + host.KnownHostsPath + " -o StrictHostKeyChecking=yes", playbook}
	if err := RunPlaybook(exec.CommandContext(ctx, binary, args...), report); err != nil {
		return &Observation{Reachable: false, Reason: "host unreachable or status playbook failed"}, nil
	}
	raw, err := os.ReadFile(result)
	if err != nil {
		report(failedPrefix + reasonNoObservation)
		return &Observation{Reachable: false, Reason: "status playbook returned no observation"}, nil
	}
	o := &Observation{}
	if err := json.Unmarshal(raw, o); err != nil || !o.Reachable || o.Platform == nil || o.CPU == nil || o.Memory == nil || o.Disk == nil || o.Platform.OS != "ubuntu" || o.Platform.Architecture != "x86_64" || o.CPU.LogicalCores < 1 || o.Memory.TotalBytes < 1 || o.Disk.TotalBytes < 1 {
		report(failedPrefix + reasonNoObservation)
		return &Observation{Reachable: false, Reason: "status playbook returned an invalid observation"}, nil
	}
	if o.ManagedState == "missing" {
		o.Missing = []string{"clawrium host state"}
		o.Reason = "Clawrium host state is missing"
	}
	return o, nil
}

var safeProgressEvents = map[string]struct{}{
	"connecting to enrolled host":                                       {},
	"remote workflow started":                                           {},
	"remote platform observed: ubuntu/x86_64":                           {},
	"remote health observation succeeded":                               {},
	"remote platform or health check failed":                            {},
	"host identity changed; refusing to operate":                        {},
	"unable to start fixed remote workflow":                             {},
	"prior managed key cannot verify the pinned host identity":          {},
	"authorizing next managed ssh key":                                  {},
	"new managed key was not authorized":                                {},
	"new managed key cannot reach the pinned host":                      {},
	"unverified next managed key was retired":                           {},
	"unverified next managed key may remain authorized":                 {},
	"new managed key verified":                                          {},
	"new managed key verified but durable activation failed":            {},
	"retiring prior managed ssh key":                                    {},
	"new managed key works; prior managed key retirement is incomplete": {},
	"new managed key cannot reach the pinned host after retirement":     {},
	"prior managed key still works; retirement is incomplete":           {},
	"prior managed key outcome could not be determined":                 {},
	"new managed key works; prior managed key retired":                  {},
	"retiring stale pending managed ssh key":                            {},
	"stale pending managed key could not be retired":                    {},
	"retiring durable predecessor managed ssh key":                      {},
	"durable predecessor managed key could not be retired":              {},
}

// safeProgress is an allowlist, not a secret detector. Public history must
// never depend on identifying every sensitive token that a subprocess could
// print; only the shipped workflow's fixed progress vocabulary is retained.
func safeProgress(line string) string {
	if _, ok := safeProgressEvents[line]; ok {
		return line
	}
	return "unrecognized workflow progress withheld"
}

type Service struct {
	mu                   sync.RWMutex
	hosts                map[string]*Host
	enrollments          map[string]*enrollment
	limit, running, next int
	wake                 chan struct{}
	runner               Runner
	runners              map[string]Runner
	keyRotator           KeyRotationRunner
	deleter              HostDeleteRunner
	sandboxCleanup       func(context.Context, string) error
	checker              StatusRunner
	verify               func(*enrollment, string, string, string) (string, string, error)
	db                   *pgxpool.Pool
	keyDir               string
	pendingMoves         map[string]moveCandidate
	validations          map[string][]*Operation
	waiters              map[string]chan struct{}
}

type moveCandidate struct {
	Address, Platform, MachineIdentity, Token string
	HostKeys                                  []byte
}

// purgeCommittedError means the durable row is already gone. Callers must
// remove the in-memory projection even if a later best-effort local artifact
// cleanup reported an error, otherwise a stale host can be operated on.
type purgeCommittedError struct{ err error }

func (e *purgeCommittedError) Error() string { return e.err.Error() }

func New(limit int) *Service {
	if limit < 1 {
		limit = 2
	}
	return NewWithRunner(limit, PlaybookRunner{})
}
func NewWithRunner(limit int, runner Runner) *Service {
	if limit < 1 {
		limit = 2
	}
	return &Service{hosts: map[string]*Host{}, enrollments: map[string]*enrollment{}, limit: limit, wake: make(chan struct{}, 1), runner: runner, runners: map[string]Runner{Initialize: runner, Reinitialize: runner}, checker: StatusPlaybookRunner{}, verify: verifyEnrollment, keyDir: os.Getenv("CLAWRIUM_HOST_KEY_DIR"), pendingMoves: map[string]moveCandidate{}, deleter: SSHHostDeleteRunner{}, waiters: map[string]chan struct{}{}}
}

// SetRunner is the narrow workflow registration seam used by a separately
// owned operation implementation. It cannot bypass queueing or persistence.
func (s *Service) SetRunner(operationType string, runner Runner) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if runner != nil {
		s.runners[operationType] = runner
	}
}
func (s *Service) SetKeyRotationRunner(runner KeyRotationRunner) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.keyRotator = runner
}
func (s *Service) SetDeleteRunner(runner HostDeleteRunner) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.deleter = runner
}

// SetSandboxCleanup permits the sandbox owner to run its durable uninstall
// workflow before host retirement without giving this package sandbox keys.
func (s *Service) SetSandboxCleanup(cleanup func(context.Context, string) error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sandboxCleanup = cleanup
}
func NewPersistent(limit int, runner Runner, db *pgxpool.Pool) (*Service, error) {
	s := NewWithRunner(limit, runner)
	s.db = db
	if s.keyDir == "" {
		s.keyDir = "/var/lib/clawrium/hosts"
	}
	if err := cleanupRetiredArtifacts(s.keyDir, func(id string) (bool, error) {
		var exists bool
		err := db.QueryRow(context.Background(), `SELECT EXISTS(SELECT 1 FROM host_operations WHERE id=$1 AND operation_type='delete')`, id).Scan(&exists)
		return exists, err
	}); err != nil {
		return nil, fmt.Errorf("cleanup retired host artifacts: %w", err)
	}
	// Recovery may schedule durable waiting work below, so production rotation
	// must be registered before that scheduler can observe an operation.
	s.keyRotator = SSHKeyRotationRunner{KeyDir: s.keyDir}
	rows, err := db.Query(context.Background(), `SELECT id,COALESCE(name,id), platform,COALESCE(ssh_user,''),COALESCE(ssh_identity_path,''),COALESCE(ssh_known_hosts_path,''),COALESCE(ssh_port,0),COALESCE(address,''),labels,actual_state,machine_identity,readiness,observation,last_known_observation,last_checked_at,last_observed_at,created_at,updated_at FROM hosts`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		h := &Host{}
		var labels, observation, lastKnown []byte
		if err := rows.Scan(&h.ID, &h.Name, &h.Platform, &h.User, &h.IdentityPath, &h.KnownHostsPath, &h.Port, &h.Address, &labels, &h.Actual, &h.MachineIdentity, &h.Readiness, &observation, &lastKnown, &h.LastCheckedAt, &h.LastObservedAt, &h.CreatedAt, &h.UpdatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(labels, &h.Labels)
		h.setIdentityProjectionFromPath()
		h.statusMu = newStatusGate()
		var decodeErr error
		if h.Observation, decodeErr = decodeObservation(observation); decodeErr != nil {
			return nil, fmt.Errorf("decode persisted observation: %w", decodeErr)
		}
		if h.LastKnown, decodeErr = decodeObservation(lastKnown); decodeErr != nil {
			return nil, fmt.Errorf("decode persisted last known observation: %w", decodeErr)
		}
		h.Kind, h.DesiredState = "host", "ready"
		s.hosts[h.ID] = h
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	pending, err := db.Query(context.Background(), `SELECT id,host_id,address,ssh_user,labels,identity_path,public_key,COALESCE(machine_identity,''),COALESCE(platform,''),created_at,updated_at FROM host_enrollments`)
	if err != nil {
		return nil, err
	}
	for pending.Next() {
		e := &enrollment{}
		var labels []byte
		if err := pending.Scan(&e.ID, &e.HostID, &e.Address, &e.User, &labels, &e.IdentityPath, &e.PublicKey, &e.MachineIdentity, &e.Platform, &e.CreatedAt, &e.UpdatedAt); err != nil {
			pending.Close()
			return nil, err
		}
		_ = json.Unmarshal(labels, &e.Labels)
		s.enrollments[e.ID] = e
	}
	pending.Close()
	if err := s.loadValidations(context.Background()); err != nil {
		return nil, err
	}
	if _, err = db.Exec(context.Background(), `UPDATE host_operation_logs l SET result='failed',detail='interrupted by kernel restart' FROM host_operations o WHERE o.id=l.operation_id AND o.status='running' AND l.result='running'`); err != nil {
		return nil, err
	}
	_, err = db.Exec(context.Background(), `WITH recovered AS (
		UPDATE host_operations
		SET status='interrupted', finished_at=now(), duration_ms=EXTRACT(EPOCH FROM(now()-started_at))*1000
		WHERE status='running'
		RETURNING id
	) INSERT INTO host_operation_logs(operation_id,line)
	SELECT id,'workflow interrupted by kernel restart' FROM recovered`)
	if err != nil {
		return nil, err
	}
	// A queued operation is resumed, so its record stays running.
	if _, err = db.Exec(context.Background(), `UPDATE activity a SET status='interrupted',reason='workflow interrupted by kernel restart'
		WHERE a.kind='host' AND a.status='running' AND NOT EXISTS (SELECT 1 FROM host_operations o WHERE o.id=a.operation_id AND o.status='waiting')`); err != nil {
		return nil, err
	}
	for _, h := range s.hosts {
		r, e := db.Query(context.Background(), `SELECT id, operation_type,status,COALESCE(started_at,'epoch'),finished_at,duration_ms,actual_state FROM host_operations WHERE host_id=$1 ORDER BY sequence`, h.ID)
		if e != nil {
			return nil, e
		}
		for r.Next() {
			o := &Operation{}
			var state []byte
			if e := r.Scan(&o.ID, &o.Type, &o.Status, &o.StartedAt, &o.FinishedAt, &o.DurationMS, &state); e != nil {
				r.Close()
				return nil, e
			}
			if len(state) != 0 && json.Unmarshal(state, &o.ActualState) != nil {
				r.Close()
				return nil, fmt.Errorf("decode persisted operation state")
			}
			h.Operations = append(h.Operations, o)
			logs, le := db.Query(context.Background(), `SELECT line,result,detail,created_at FROM host_operation_logs WHERE operation_id=$1 ORDER BY sequence`, o.ID)
			if le != nil {
				r.Close()
				return nil, le
			}
			for logs.Next() {
				var entry LogEntry
				if le = logs.Scan(&entry.Text, &entry.Result, &entry.Detail, &entry.At); le != nil {
					logs.Close()
					r.Close()
					return nil, le
				}
				o.add(entry)
			}
			logs.Close()
		}
		r.Close()
		if recoverTerminalObservation(h) {
			observation, _ := json.Marshal(h.Observation)
			lastKnown, _ := json.Marshal(h.LastKnown)
			if err := s.persist(`UPDATE hosts SET actual_state=$2,readiness=$3,observation=$4,last_known_observation=$5,last_observed_at=$6 WHERE id=$1`, h.ID, h.Actual, h.Readiness, observation, lastKnown, h.LastObservedAt); err != nil {
				return nil, err
			}
		}
	}
	// Recovery has loaded every host and its ordered operations. Schedule only
	// now, so persisted waiting work can resume without a new client request.
	go s.scheduler()
	return s, nil
}
func decodeObservation(raw []byte) (*Observation, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" || trimmed == "{}" {
		return nil, nil
	}
	var observation *Observation
	if err := json.Unmarshal(raw, &observation); err != nil {
		return nil, err
	}
	return observation, nil
}

// recoverTerminalObservation upgrades v6 rows using only durable terminal
// operation evidence. A host with no successful terminal record stays unknown.
func recoverTerminalObservation(h *Host) bool {
	if h.Observation != nil || h.LastKnown != nil || h.Readiness != "unknown" {
		return false
	}
	changed := false
	for _, o := range h.Operations {
		if o.Status != "succeeded" || o.FinishedAt == nil || o.ActualState["health"] != "observed" || o.ActualState["platform"] != "ubuntu/x86_64" {
			continue
		}
		observed := &Observation{Reachable: true, Platform: &PlatformObservation{OS: "ubuntu", Architecture: "x86_64"}, ManagedState: "present"}
		h.LastKnown, h.LastObservedAt = observed, o.FinishedAt
		changed = true
	}
	if !changed {
		return false
	}
	latest := h.Operations[len(h.Operations)-1]
	if latest.Status == "succeeded" && latest.ActualState["health"] == "observed" {
		h.Actual, h.Readiness, h.Observation = "ready", "ready", cloneObservation(h.LastKnown)
	} else {
		h.Actual, h.Readiness, h.Observation = "failed", "unknown", nil
	}
	return true
}
func (s *Service) persist(sql string, args ...any) error {
	if s.db != nil {
		if _, err := s.db.Exec(context.Background(), sql, args...); err != nil {
			return err
		}
	}
	return nil
}

// inTx runs work in a transaction, when there is a database.
func (s *Service) inTx(work func(pgx.Tx) error) error {
	if s.db == nil {
		return nil
	}
	return activity.In(context.Background(), s.db, work)
}

// recorded makes one change and its activity record together.
func (s *Service) recorded(record activity.Record, sql string, args ...any) error {
	return s.inTx(func(tx pgx.Tx) error {
		if _, err := tx.Exec(context.Background(), sql, args...); err != nil {
			return err
		}
		return activity.Write(context.Background(), tx, record)
	})
}

// hostRecord is the activity record of something done to a host, whose ID is
// the reference that stays when it is renamed.
func hostRecord(id, name, action string) activity.Record {
	return activity.Record{Kind: activity.Host, Object: id, Name: name, Action: action}
}

func operationRecord(h *Host, o *Operation) activity.Record {
	r := hostRecord(h.ID, h.Name, o.Type)
	r.Status, r.OperationID = activity.Running, o.ID
	return r
}

// failureReason is why an operation failed, from the same words its log holds.
func failureReason(o *Operation) string {
	if o.Status != "failed" && o.Status != "interrupted" {
		return ""
	}
	if reason := o.ActualState["failure_reason"]; reason != "" {
		return reason
	}
	for i := len(o.Entries) - 1; i >= 0; i-- {
		if entry := o.Entries[i]; entry.Result == StepFailed {
			if entry.Detail != "" {
				return entry.Detail
			}
			return "failed at: " + entry.Text
		}
	}
	for i := len(o.Entries) - 1; i >= 0; i-- {
		if !closingLine.MatchString(o.Entries[i].Text) {
			return o.Entries[i].Text
		}
	}
	return "see the operation's log"
}

// beginSynchronousActionLocked publishes a running record only after the
// caller has entered the host gate.  Its lines are fixed UI-facing summaries,
// never values supplied by an operator or a remote machine.
func (s *Service) beginSynchronousActionLocked(h *Host, action string) (*Operation, error) {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	now := time.Now().UTC().Truncate(time.Microsecond)
	o := &Operation{ID: fmt.Sprintf("op-%s", hex.EncodeToString(b)), Type: action, Status: "running", StartedAt: now}
	o.say("host " + action + " started")
	if s.db != nil {
		tx, err := s.db.Begin(context.Background())
		if err != nil {
			return nil, err
		}
		defer tx.Rollback(context.Background())
		if _, err = tx.Exec(context.Background(), `INSERT INTO host_operations(id,host_id,operation_type,status,started_at) VALUES($1,$2,$3,$4,$5)`, o.ID, h.ID, o.Type, o.Status, o.StartedAt); err != nil {
			return nil, err
		}
		if _, err = tx.Exec(context.Background(), `INSERT INTO host_operation_logs(operation_id,line) VALUES($1,$2)`, o.ID, o.Lines[0]); err != nil {
			return nil, err
		}
		// Changes to a host are recorded as changes, once they are accepted.
		if action == Check {
			if err = activity.Write(context.Background(), tx, operationRecord(h, o)); err != nil {
				return nil, err
			}
		}
		if err = tx.Commit(context.Background()); err != nil {
			return nil, err
		}
	}
	h.Operations = append(h.Operations, o)
	return o, nil
}

func synchronousTerminalLines(action, status string) []string {
	if status == "succeeded" {
		return []string{"host " + action + " succeeded", "workflow " + action + " succeeded"}
	}
	if status == "interrupted" {
		return []string{"host " + action + " interrupted", "workflow " + action + " interrupted"}
	}
	return []string{"host " + action + " failed", "workflow " + action + " failed"}
}

func (s *Service) persistSynchronousTerminal(o *Operation, h *Host, includeHost bool, updateHost func(pgx.Tx) error) error {
	if s.db == nil {
		return nil
	}
	tx, err := s.db.Begin(context.Background())
	if err != nil {
		return err
	}
	defer tx.Rollback(context.Background())
	if _, err = tx.Exec(context.Background(), `UPDATE host_operations SET status=$2,finished_at=$3,duration_ms=$4 WHERE id=$1`, o.ID, o.Status, o.FinishedAt, o.DurationMS); err != nil {
		return err
	}
	if _, err = tx.Exec(context.Background(), settleLog, o.ID, settled(o.Status), ""); err != nil {
		return err
	}
	for _, line := range synchronousTerminalLines(o.Type, o.Status) {
		if _, err = tx.Exec(context.Background(), `INSERT INTO host_operation_logs(operation_id,line) VALUES($1,$2)`, o.ID, line); err != nil {
			return err
		}
	}
	// Last, because the activity lock is held until the commit.
	if includeHost && updateHost != nil {
		if err = updateHost(tx); err != nil {
			return err
		}
	}
	if err = activity.Finish(context.Background(), tx, o.ID, o.Status, failureReason(o)); err != nil {
		return err
	}
	return tx.Commit(context.Background())
}

// settled is how a step still running ends when its operation does.
func settled(status string) string {
	if status == "succeeded" {
		return StepSucceeded
	}
	return StepFailed
}

func stagedSynchronousTerminal(o *Operation, status string) *Operation {
	staged := clone(o)
	now := time.Now().UTC().Truncate(time.Microsecond)
	staged.Status, staged.FinishedAt = status, &now
	staged.DurationMS = now.Sub(staged.StartedAt).Milliseconds()
	staged.Entries.Settle(settled(status), "")
	for _, line := range synchronousTerminalLines(staged.Type, status) {
		staged.say(line)
	}
	return staged
}

func publishSynchronousTerminal(o, staged *Operation) {
	o.Status, o.FinishedAt, o.DurationMS = staged.Status, staged.FinishedAt, staged.DurationMS
	o.Lines = append([]string{}, staged.Lines...)
	o.Entries = slices.Clone(staged.Entries)
}

// commitSynchronousTerminal makes the in-memory pointer follow the durable
// transaction, never lead it. A storage rejection intentionally leaves the
// running record intact so startup recovery can interrupt it truthfully.
func commitSynchronousTerminal(o, staged *Operation, persist func() error) error {
	if err := persist(); err != nil {
		return err
	}
	publishSynchronousTerminal(o, staged)
	return nil
}

func (s *Service) failSynchronousAction(id string, o *Operation, status string, cause ...error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if o.Status != "running" || s.hosts[id] == nil {
		return nil
	}
	staged := stagedSynchronousTerminal(o, status)
	if err := commitSynchronousTerminal(o, staged, func() error {
		return s.persistSynchronousTerminal(staged, nil, true, func(tx pgx.Tx) error {
			// The cause is the kernel's own message about the request.
			if len(cause) == 0 || cause[0] == nil {
				return nil
			}
			return activity.Finish(context.Background(), tx, o.ID, status, cause[0].Error())
		})
	}); err != nil {
		return err
	}
	s.signal()
	go s.scheduler()
	return nil
}
func (s *Service) persistTerminal(o *Operation, now time.Time, state []byte, lines []string, h *Host) error {
	if s.db == nil {
		return nil
	}
	tx, err := s.db.Begin(context.Background())
	if err != nil {
		return err
	}
	defer tx.Rollback(context.Background())
	if _, err = tx.Exec(context.Background(), `UPDATE host_operations SET status=$2,finished_at=$3,duration_ms=$4,actual_state=$5 WHERE id=$1`, o.ID, o.Status, now, o.DurationMS, state); err != nil {
		return err
	}
	observation, _ := json.Marshal(h.Observation)
	lastKnown, _ := json.Marshal(h.LastKnown)
	if _, err = tx.Exec(context.Background(), `UPDATE hosts SET actual_state=$2,readiness=$3,observation=$4,last_known_observation=$5,last_observed_at=$6,updated_at=$7,last_checked_at=$8 WHERE id=$1`, h.ID, h.Actual, h.Readiness, observation, lastKnown, h.LastObservedAt, h.UpdatedAt, h.LastCheckedAt); err != nil {
		return err
	}
	for _, line := range lines {
		if _, err = tx.Exec(context.Background(), `INSERT INTO host_operation_logs(operation_id,line) VALUES($1,$2)`, o.ID, line); err != nil {
			return err
		}
	}
	if err = activity.Finish(context.Background(), tx, o.ID, o.Status, failureReason(o)); err != nil {
		return err
	}
	return tx.Commit(context.Background())
}
func (s *Service) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}
func (s *Service) enrollmentDir() string {
	if s.keyDir != "" {
		return s.keyDir
	}
	return filepath.Join(os.TempDir(), "clawrium-host-keys")
}

// Validate checks a saved host because someone asked for that.
func (s *Service) Validate(id string) (*Host, error) {
	h, _, err := s.validate(id, true)
	return h, err
}

// validate also returns the ID of the attempt that reached the host.
func (s *Service) validate(id string, asked bool) (_ *Host, attempted string, _ error) {
	s.mu.RLock()
	e := s.enrollments[id]
	s.mu.RUnlock()
	if e == nil {
		return nil, "", fmt.Errorf("enrollment not found")
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	host, port, err := endpoint(e.Address)
	if err != nil {
		return nil, "", err
	}
	known := e.IdentityPath + ".known_hosts"
	s.mu.Lock()
	attempt, err := s.validationLocked(e.HostID)
	if err == nil && asked {
		err = s.inTx(func(tx pgx.Tx) error {
			r := hostRecord(e.HostID, e.HostID, Validation)
			r.Status, r.OperationID = activity.Running, attempt.ID
			return activity.Write(context.Background(), tx, r)
		})
	}
	s.mu.Unlock()
	if err != nil {
		return nil, "", err
	}
	name, outcome := e.HostID, error(nil)
	// Deferred before the lock below, so that it runs after that is released.
	defer func() { s.finishValidation(name, attempt, outcome) }()
	e.progress = func(step string) {
		s.mu.Lock()
		defer s.mu.Unlock()
		attempt.Entries = slices.Clone(attempt.Entries)
		attempt.Entries.Settle(StepSucceeded, "")
		attempt.add(NewEntry(step, StepRunning, ""))
	}
	platform, machine, err := s.verify(e, host, port, known)
	if err != nil {
		outcome = err
		return nil, attempt.ID, err
	}
	if e.MachineIdentity != "" && e.MachineIdentity != machine {
		outcome = fmt.Errorf("machine identity changed at this address; refusing to operate")
		return nil, attempt.ID, outcome
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.enrollments[id] != e {
		outcome = fmt.Errorf("host changed during validation; retry")
		return nil, attempt.ID, outcome
	}
	now := timestamp()
	if err := s.persist(`UPDATE host_enrollments SET machine_identity=$2,platform=$3,verified_at=now(),updated_at=$4 WHERE id=$1`, e.ID, machine, platform, now); err != nil {
		outcome = fmt.Errorf("the verified record could not be saved")
		return nil, attempt.ID, fmt.Errorf("persist verified enrollment: %w", err)
	}
	e.Platform, e.MachineIdentity, e.UpdatedAt = platform, machine, now
	h := &Host{ID: e.HostID, Name: e.HostID, Kind: "host", Address: e.Address, Labels: maps.Clone(e.Labels), Platform: e.Platform, DesiredState: "ready", Actual: "verified", CreatedAt: e.CreatedAt, UpdatedAt: e.UpdatedAt, User: e.User, IdentityPath: e.IdentityPath, KnownHostsPath: known, Port: mustPort(port)}
	h.setIdentityProjection(e.PublicKey)
	return h, attempt.ID, nil
}

func (e *enrollment) step(name string) {
	if e.progress != nil {
		e.progress(name)
	}
}

// verifyEnrollment is deliberately the only SSH observation path. Its errors
// are fixed operator-facing summaries; raw subprocess output is never exposed.
func verifyEnrollment(e *enrollment, host, port, known string) (string, string, error) {
	e.step("Read the SSH host key")
	scan := exec.Command("ssh-keyscan", "-p", port, host)
	key, err := scan.Output()
	if err != nil || len(key) == 0 {
		return "", "", fmt.Errorf("host unreachable or setup script was not run")
	}
	key = stableHostKeys(key)
	if previous, readErr := os.ReadFile(known); readErr == nil && !sameHostKeys(previous, key) {
		return "", "", fmt.Errorf("host identity changed at this address; refusing to operate")
	}
	if err := os.WriteFile(known, key, 0600); err != nil {
		return "", "", err
	}
	e.step("Sign in and verify the platform and machine identity")
	cmd := exec.Command("ssh", "-i", e.IdentityPath, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile="+known, "-p", port, e.User+"@"+host, `. /etc/os-release; printf '%s/%s/%s/' "$ID" "$(uname -s)" "$(uname -m)"; cat /etc/machine-id`)
	out, err := cmd.Output()
	if err != nil {
		return "", "", fmt.Errorf("host unreachable or setup script was not run")
	}
	bits := strings.Split(strings.TrimSpace(string(out)), "/")
	if len(bits) != 4 {
		return "", "", fmt.Errorf("platform verification returned an invalid response")
	}
	if bits[0] != "ubuntu" || bits[1] != "Linux" || bits[2] != "x86_64" {
		return "", "", fmt.Errorf("unsupported platform found %s/%s; supported platforms: ubuntu/x86_64", bits[0], bits[2])
	}
	return "ubuntu/x86_64", bits[3], nil
}

// ObservedPlatform reuses the pinned enrolled identity to reject platform
// drift before a privileged workflow can mutate the remote machine.
func ObservedPlatform(ctx context.Context, h Host) (string, error) {
	target := HostOf(h.Address)
	if target == "" {
		target = h.ID
	}
	cmd := exec.CommandContext(ctx, "ssh", "-i", h.IdentityPath, "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none", "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile="+h.KnownHostsPath, "-p", fmt.Sprint(h.Port), h.User+"@"+target, `. /etc/os-release; printf '%s/%s/%s' "$ID" "$(uname -s)" "$(uname -m)"`)
	out, err := cmd.Output()
	if err != nil {
		return "", errors.New("host platform observation failed")
	}
	bits := strings.Split(strings.TrimSpace(string(out)), "/")
	if len(bits) != 3 {
		return "", errors.New("host platform observation failed")
	}
	if bits[0] != "ubuntu" || bits[1] != "Linux" || bits[2] != "x86_64" {
		return "", fmt.Errorf("unsupported platform found %s/%s; supported platforms: ubuntu/x86_64", bits[0], bits[2])
	}
	return "ubuntu/x86_64", nil
}
func stableHostKeys(raw []byte) []byte {
	lines := strings.FieldsFunc(string(raw), func(r rune) bool { return r == '\n' || r == '\r' })
	sort.Strings(lines)
	return []byte(strings.Join(lines, "\n") + "\n")
}

// sameHostKeys compares SSH key material, not the host aliases that prefix a
// known_hosts line. The full records remain pinned for SSH verification.
func sameHostKeys(a, b []byte) bool {
	normalize := func(raw []byte) string {
		var values []string
		for _, line := range strings.FieldsFunc(string(raw), func(r rune) bool { return r == '\n' || r == '\r' }) {
			fields := strings.Fields(line)
			if len(fields) >= 3 {
				values = append(values, fields[len(fields)-2]+" "+fields[len(fields)-1])
			}
		}
		sort.Strings(values)
		return strings.Join(values, "\n")
	}
	return normalize(a) == normalize(b)
}

func sharesHostKey(a, b []byte) bool {
	keys := func(raw []byte) map[string]bool {
		out := map[string]bool{}
		for _, line := range strings.FieldsFunc(string(raw), func(r rune) bool { return r == '\n' || r == '\r' }) {
			f := strings.Fields(line)
			if len(f) >= 3 {
				out[f[len(f)-2]+" "+f[len(f)-1]] = true
			}
		}
		return out
	}
	left, right := keys(a), keys(b)
	for key := range left {
		if right[key] {
			return true
		}
	}
	return false
}

// trustedHostKeys asks OpenSSH to select entries for precisely the prior
// endpoint. This deliberately supports hashed entries and port-qualified
// records without treating a different host in a shared known_hosts file as
// authority for an address reassignment.
func trustedHostKeys(path, host, port string) ([]byte, error) {
	var out []byte
	for _, query := range []string{host, "[" + host + "]:" + port} {
		result, err := exec.Command("ssh-keygen", "-F", query, "-f", path).Output()
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(result), "\n") {
			if !strings.HasPrefix(line, "#") && strings.TrimSpace(line) != "" {
				out = append(out, line...)
				out = append(out, '\n')
			}
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("no pinned host key for prior address")
	}
	return out, nil
}
func mustPort(v string) int { var n int; fmt.Sscanf(v, "%d", &n); return n }
func (s *Service) InitializeEnrollment(id string) (*Host, *Operation, error) {
	// Validate again here: a prior observation is never authority to operate a
	// different machine that has appeared at the same address.
	h, attempt, err := s.validate(id, false)
	if err != nil {
		// Initialization started, reached for the host and failed.
		if attempt != "" {
			s.mu.RLock()
			e := s.enrollments[id]
			var name string
			if e != nil {
				name = e.HostID
			}
			s.mu.RUnlock()
			if name != "" {
				r := hostRecord(name, name, Initialize)
				r.Status, r.Reason, r.OperationID = activity.Failed, err.Error(), attempt
				if recordErr := s.inTx(func(tx pgx.Tx) error { return activity.Write(context.Background(), tx, r) }); recordErr != nil {
					err = errors.Join(err, recordErr)
				}
			}
		}
		return nil, nil, err
	}
	s.mu.Lock()
	e := s.enrollments[id]
	if e == nil {
		s.mu.Unlock()
		return nil, nil, fmt.Errorf("enrollment not found")
	}
	if e.Address != h.Address || e.HostID != h.ID {
		s.mu.Unlock()
		return nil, nil, fmt.Errorf("host changed during initialization; retry")
	}
	if existing := s.hosts[e.HostID]; existing != nil {
		out := cloneHost(existing)
		s.mu.Unlock()
		return out, nil, fmt.Errorf("host name already exists")
	}
	h.Actual, h.UpdatedAt = "initializing", timestamp()
	labels, _ := json.Marshal(h.Labels)
	h.MachineIdentity = e.MachineIdentity
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		s.mu.Unlock()
		return nil, nil, err
	}
	o := &Operation{ID: fmt.Sprintf("op-%s", hex.EncodeToString(b)), Type: Initialize, Status: "waiting"}
	if s.db != nil {
		tx, err := s.db.Begin(context.Background())
		if err != nil {
			s.mu.Unlock()
			return nil, nil, err
		}
		defer tx.Rollback(context.Background())
		if _, err = tx.Exec(context.Background(), `INSERT INTO hosts(id,name,platform,ssh_user,ssh_identity_path,ssh_known_hosts_path,ssh_port,address,labels,actual_state,machine_identity,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, h.ID, h.Name, h.Platform, h.User, h.IdentityPath, h.KnownHostsPath, h.Port, h.Address, labels, h.Actual, h.MachineIdentity, h.CreatedAt, h.UpdatedAt); err == nil {
			_, err = tx.Exec(context.Background(), `INSERT INTO host_operations(id,host_id,operation_type,status) VALUES($1,$2,$3,$4)`, o.ID, h.ID, o.Type, o.Status)
		}
		if err == nil {
			_, err = tx.Exec(context.Background(), `DELETE FROM host_enrollments WHERE id=$1`, id)
		}
		if err == nil {
			err = activity.Write(context.Background(), tx, operationRecord(h, o))
		}
		if err == nil {
			err = tx.Commit(context.Background())
		}
		if err != nil {
			s.mu.Unlock()
			return nil, nil, fmt.Errorf("persist enrollment: %w", err)
		}
	}
	h.statusMu = newStatusGate()
	h.Operations = append(h.Operations, o)
	s.hosts[h.ID] = h
	delete(s.enrollments, id)
	hostProjection, operationProjection := cloneHost(h), clone(o)
	s.mu.Unlock()
	s.signal()
	go s.scheduler()
	return hostProjection, operationProjection, nil
}

func cloneHost(h *Host) *Host {
	x := *h
	x.Labels = maps.Clone(h.Labels)
	x.Observation = cloneObservation(h.Observation)
	x.LastKnown = cloneObservation(h.LastKnown)
	setObservationAge(&x)
	x.Operations = make([]*Operation, len(h.Operations))
	for i, operation := range h.Operations {
		x.Operations[i] = clone(operation)
	}
	return &x
}
func cloneObservation(o *Observation) *Observation {
	if o == nil {
		return nil
	}
	x := *o
	x.Missing = append([]string{}, o.Missing...)
	if o.Platform != nil {
		p := *o.Platform
		x.Platform = &p
	}
	if o.CPU != nil {
		p := *o.CPU
		x.CPU = &p
	}
	if o.Memory != nil {
		p := *o.Memory
		x.Memory = &p
	}
	if o.Disk != nil {
		p := *o.Disk
		x.Disk = &p
	}
	return &x
}
func setObservationAge(h *Host) {
	if h.LastObservedAt != nil {
		age := time.Since(*h.LastObservedAt).Seconds()
		if age > 0 {
			h.ObservationAge = int64(age)
		}
	}
}
func (s *Service) Enroll(id, platform string) error {
	if id == "" || strings.ContainsAny(id, "/ ") {
		return fmt.Errorf("invalid host id")
	}
	if platform != "ubuntu/x86_64" {
		return fmt.Errorf("unsupported platform")
	}
	c := connection{}
	if s.db != nil {
		var err error
		c, err = configuredConnection(id)
		if err != nil {
			return err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.hosts[id]; ok || s.pendingLocked(id) != nil {
		return fmt.Errorf("host already enrolled")
	}
	now := timestamp()
	if err := s.recorded(hostRecord(id, id, activity.Create), `INSERT INTO hosts(id,name,platform,ssh_user,ssh_identity_path,ssh_known_hosts_path,ssh_port,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8)`, id, id, platform, c.User, c.IdentityPath, c.KnownHostsPath, c.Port, now); err != nil {
		return fmt.Errorf("persist host: %w", err)
	}
	h := &Host{ID: id, Name: id, Kind: "host", DesiredState: "ready", Actual: "ready", Readiness: "unknown", Labels: map[string]string{}, Platform: platform, Address: id, User: c.User, IdentityPath: c.IdentityPath, KnownHostsPath: c.KnownHostsPath, Port: c.Port, CreatedAt: now, UpdatedAt: now, statusMu: newStatusGate()}
	h.setIdentityProjectionFromPath()
	s.hosts[id] = h
	return nil
}
func (s *Service) Start(host string) (*Operation, error) {
	return s.StartType(host, Initialize)
}
func (s *Service) StartType(host, operationType string) (*Operation, error) {
	s.mu.Lock()
	h := s.resolveLocked(host)
	if h == nil {
		err := s.missingLocked(host)
		s.mu.Unlock()
		return nil, err
	}
	for _, pending := range h.Operations {
		if pending.Type == Delete && (pending.Status == "waiting" || pending.Status == "running") {
			s.mu.Unlock()
			return nil, fmt.Errorf("host deletion is already pending")
		}
	}
	_, supported := s.runners[operationType]
	if operationType == RotateKey && s.keyRotator != nil {
		supported = true
	}
	if operationType == Delete && s.deleter != nil {
		supported = true
	}
	if !supported {
		s.mu.Unlock()
		return nil, fmt.Errorf("unsupported host operation")
	}
	s.next++
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		s.mu.Unlock()
		return nil, err
	}
	o := &Operation{ID: fmt.Sprintf("op-%s", hex.EncodeToString(b)), Type: operationType, Status: "waiting"}
	h.Operations = append(h.Operations, o)
	if err := s.recorded(operationRecord(h, o), `INSERT INTO host_operations(id,host_id,operation_type,status) VALUES($1,$2,$3,$4)`, o.ID, h.ID, o.Type, o.Status); err != nil {
		h.Operations = h.Operations[:len(h.Operations)-1]
		s.mu.Unlock()
		return nil, fmt.Errorf("persist operation: %w", err)
	}
	response := clone(o)
	s.mu.Unlock()
	s.signal()
	go s.scheduler()
	return response, nil
}

// DeleteHost queues a host retirement behind all earlier work for that host,
// then waits for the terminal outcome.  The operation remains observable via
// the normal host and log routes while it is waiting or running.
func (s *Service) DeleteHost(reference string, force bool, confirmed ...string) (string, error) {
	s.mu.Lock()
	h := s.resolveLocked(reference)
	if h == nil {
		defer s.mu.Unlock()
		e := s.pendingLocked(reference)
		if e == nil {
			return "", fmt.Errorf("host not found")
		}
		if len(confirmed) > 0 {
			return "", &hostInventoryChanged{[]string{}}
		}
		return "", s.deletePendingLocked(e)
	}
	if s.deleter == nil {
		s.mu.Unlock()
		return "", fmt.Errorf("host deletion is unavailable")
	}
	for _, pending := range h.Operations {
		if pending.Type == Delete && (pending.Status == "waiting" || pending.Status == "running") {
			s.mu.Unlock()
			return "", fmt.Errorf("host deletion is already pending")
		}
	}
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		s.mu.Unlock()
		return "", err
	}
	state := map[string]string{}
	if force {
		state["force"] = "true"
	}
	o := &Operation{ID: fmt.Sprintf("op-%s", hex.EncodeToString(b)), Type: Delete, Status: "waiting", ActualState: state}
	if err := s.reserveHostDelete(h.ID, o, confirmed); err != nil {
		s.mu.Unlock()
		return "", err
	}
	h.Operations = append(h.Operations, o)
	done := make(chan struct{})
	s.waiters[o.ID] = done
	s.mu.Unlock()
	s.signal()
	go s.scheduler()
	<-done
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.waiters, o.ID)
	if o.Status != "succeeded" {
		return "", &DeleteFailure{Reason: "host deletion failed: " + terminalReason(o), ForceEligible: o.ActualState["force_eligible"] == "true"}
	}
	if force {
		return o.ActualState["cleanup_command"], nil
	}
	return "", nil
}

func terminalReason(o *Operation) string {
	if reason := o.ActualState["failure_reason"]; reason != "" {
		return reason
	}
	for i := len(o.Lines) - 1; i >= 0; i-- {
		if strings.Contains(o.Lines[i], "failed") || strings.Contains(o.Lines[i], "retained") {
			return o.Lines[i]
		}
	}
	return "cleanup did not complete"
}
func (s *Service) scheduler() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for s.running < s.limit {
		var pick *Operation
		for _, h := range s.hosts {
			for _, o := range h.Operations {
				if o.Status == "waiting" {
					blocked := false
					for _, older := range h.Operations {
						if older == o {
							break
						}
						if older.Status == "waiting" || older.Status == "running" {
							blocked = true
							break
						}
					}
					if !blocked {
						pick = o
						break
					}
				}
			}
			if pick != nil {
				break
			}
		}
		if pick == nil {
			return
		}
		pick.Status = "running"
		pick.StartedAt = time.Now().UTC()
		pick.Lines, pick.Entries = nil, nil
		for _, line := range []string{"workflow " + pick.Type + " started", "connecting to enrolled host", "running shipped ubuntu/x86_64 " + pick.Type + " playbook"} {
			pick.say(line)
		}
		s.persist(`UPDATE host_operations SET status='running',started_at=$2 WHERE id=$1`, pick.ID, pick.StartedAt)
		for _, line := range pick.Lines {
			s.persist(`INSERT INTO host_operation_logs(operation_id,line) VALUES($1,$2)`, pick.ID, line)
		}
		s.running++
		var owner *Host
		for _, h := range s.hosts {
			for _, candidate := range h.Operations {
				if candidate == pick {
					owner = h
					break
				}
			}
			if owner != nil {
				break
			}
		}
		go s.run(*owner, pick)
	}
}

// readDetails runs the status check as the last step of initialization. The
// host is initialized whether or not the details can be read.
func (s *Service) readDetails(host Host, output func(string)) *Observation {
	ctx, cancel := context.WithTimeout(context.Background(), statusCheckTimeout)
	defer cancel()
	s.mu.RLock()
	checker := s.checker
	s.mu.RUnlock()
	observation, err := checker.Check(WithProgress(ctx, func(line string) {
		if reason, failed := strings.CutPrefix(line, failedPrefix); failed {
			line = warningPrefix + reason
		}
		output(line)
	}), host)
	if err == nil && observation != nil && observation.Reachable {
		return observation
	}
	output(stepPrefix + stepDetails)
	output(warningPrefix + reasonDetails)
	return nil
}

func (s *Service) run(host Host, o *Operation) {
	if host.statusMu != nil {
		host.statusMu.Lock()
		defer host.statusMu.Unlock()
	}
	s.mu.RLock()
	if live := s.hosts[host.ID]; live != nil {
		host = *cloneHost(live)
	}
	s.mu.RUnlock()
	output := s.recorder(o)
	s.mu.RLock()
	runner, keyRotator, deleter, sandboxCleanup := s.runners[o.Type], s.keyRotator, s.deleter, s.sandboxCleanup
	forceDelete := o.ActualState["force"] == "true"
	if o.Type == Initialize {
		runner = s.runner
	}
	s.mu.RUnlock()
	var result map[string]string
	var err error
	var cleanupCommand string
	if o.Type == Delete {
		// Collect at execution, after all earlier queued work for this host has
		// settled. A rotation ahead of delete may have changed the active key.
		keys, keyErr := ManagedPublicKeys(host, s.keyDir)
		var identifiers []string
		if raw := o.ActualState["confirmed_sandboxes"]; raw != "" {
			err = json.Unmarshal([]byte(raw), &identifiers)
		}
		switch {
		case keyErr != nil:
			err = keyErr
		case err != nil:
			err = errors.New("invalid persisted sandbox inventory")
		case forceDelete:
			// PurgeHost deletes the association rows with the host in one DB
			// transaction. A forced operation never contacts the machine.
			cleanupCommand = forceCleanupCommand(host, keys, identifiers)
		case deleter == nil:
			err = errors.New("host deletion is unavailable")
		default:
			if len(identifiers) > 0 {
				if failure := verifyDeleteIdentity(context.Background(), host); failure != nil {
					err = failure
				} else if sandboxCleanup == nil {
					err = errors.New("sandbox cleanup is unavailable")
				} else {
					err = sandboxCleanup(context.Background(), host.ID)
				}
			}
			if err == nil {
				err = deleter.Delete(context.Background(), host, keys, output)
			}
		}
	} else if o.Type == RotateKey && keyRotator != nil {
		result, err = keyRotator.Rotate(context.Background(), host, o.ID, output, func(identityPath string) error {
			if !strings.HasPrefix(identityPath, "/") {
				return fmt.Errorf("invalid rotated key path")
			}
			s.mu.Lock()
			defer s.mu.Unlock()
			live := s.hosts[host.ID]
			if live == nil {
				return fmt.Errorf("host not found")
			}
			if err := s.persist(`UPDATE hosts SET ssh_identity_path=$2,updated_at=$3 WHERE id=$1`, live.ID, identityPath, timestamp()); err != nil {
				return fmt.Errorf("persist rotated key: %w", err)
			}
			live.IdentityPath, live.UpdatedAt = identityPath, timestamp()
			live.setIdentityProjectionFromPath()
			return nil
		})
	} else if o.Type == RotateKey {
		err = fmt.Errorf("key rotation workflow is unavailable")
	} else {
		if runner == nil {
			runner = s.runner
		}
		result, err = runner.Run(context.Background(), host, output)
	}
	var details *Observation
	if err == nil && (o.Type == Initialize || o.Type == Reinitialize) {
		details = s.readDetails(host, output)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if o.Status != "running" {
		return
	}
	now := time.Now().UTC().Truncate(time.Microsecond)
	var owner *Host
	for _, h := range s.hosts {
		for _, candidate := range h.Operations {
			if candidate == o {
				owner = h
				break
			}
		}
		if owner != nil {
			break
		}
	}
	if owner == nil {
		return
	}
	staged := cloneHost(owner)
	if cleanupCommand != "" {
		if o.ActualState == nil {
			o.ActualState = map[string]string{}
		}
		o.ActualState["cleanup_command"] = cleanupCommand
	}
	// Workflows may return a safe structured partial result with an error (most
	// notably key rotation after new-key verification). Project it immediately
	// so live readers agree with durable terminal history.
	if result != nil {
		o.ActualState = maps.Clone(result)
	}
	if o.Type == Delete && err != nil {
		var failure *DeleteFailure
		if errors.As(err, &failure) {
			if o.ActualState == nil {
				o.ActualState = map[string]string{}
			}
			o.ActualState["failure_reason"] = failure.Reason
			if failure.ForceEligible {
				o.ActualState["force_eligible"] = "true"
			}
		}
	}
	if err != nil {
		o.Status = "failed"
		if o.Type != RotateKey && o.Type != Delete {
			// A failed workflow is not an observation proving the old readiness.
			staged.Actual, staged.Readiness, staged.Observation = "failed", "unknown", nil
		}
		o.Entries = slices.Clone(o.Entries)
		o.Entries.Settle(StepFailed, "")
		o.say("workflow " + o.Type + " failed")
	} else {
		o.Status = "succeeded"
		if o.Type != RotateKey && o.Type != Delete {
			// Initialization's fixed playbook observed the supported platform and
			// successfully wrote the managed state, but it did not measure capacity.
			observed := &Observation{Reachable: true, Platform: &PlatformObservation{OS: "ubuntu", Architecture: "x86_64"}, ManagedState: "present"}
			if details != nil {
				observed = details
				staged.LastCheckedAt = &now
			}
			staged.Actual, staged.Readiness = "ready", "ready"
			staged.Observation, staged.LastKnown, staged.LastObservedAt = observed, cloneObservation(observed), &now
		}
		o.Entries = slices.Clone(o.Entries)
		o.Entries.Settle(StepSucceeded, "")
		o.say("host " + o.Type + " succeeded")
		o.say("workflow " + o.Type + " succeeded")
	}
	if o.Type != Delete {
		staged.UpdatedAt = now
	}
	o.FinishedAt = &now
	o.DurationMS = now.Sub(o.StartedAt).Milliseconds()
	state, _ := json.Marshal(o.ActualState)
	s.persist(settleLog, o.ID, settled(o.Status), "")
	terminal := []string{"workflow " + o.Type + " failed"}
	if o.Status == "succeeded" {
		terminal = []string{"host " + o.Type + " succeeded", "workflow " + o.Type + " succeeded"}
	}
	if o.Type == Delete && o.Status == "succeeded" {
		if e := s.purgeHostLocked(owner, o.ID, forceDelete); e != nil {
			var committed *purgeCommittedError
			if errors.As(e, &committed) {
				// The SQL cascade has committed; never keep a stale live host.
				delete(s.hosts, owner.ID)
			} else {
				o.Status = "failed"
				o.say("controller cleanup failed; host was retained")
				_ = s.persistTerminal(o, now, state, []string{"controller cleanup failed; host was retained"}, staged)
			}
		} else {
			delete(s.hosts, owner.ID)
		}
	} else if e := s.persistTerminal(o, now, state, terminal, staged); e != nil {
		o.Status = "failed"
		o.say("terminal persistence failed")
	} else {
		owner.Actual, owner.Readiness, owner.UpdatedAt = staged.Actual, staged.Readiness, staged.UpdatedAt
		owner.Observation, owner.LastKnown, owner.LastObservedAt = staged.Observation, staged.LastKnown, staged.LastObservedAt
		owner.LastCheckedAt = staged.LastCheckedAt
	}
	s.running--
	if done := s.waiters[o.ID]; done != nil {
		close(done)
	}
	s.signal()
	go s.scheduler()
}

func clone(o *Operation) *Operation {
	x := *o
	x.Lines = append([]string{}, o.Lines...)
	x.Entries = slices.Clone(o.Entries)
	if o.ActualState != nil {
		x.ActualState = maps.Clone(o.ActualState)
	}
	return &x
}

// SandboxOperation is a sandbox install, sync or uninstall that ran on a host,
// with the log it also has under its sandbox.
type SandboxOperation struct {
	ID                string   `json:"id"`
	Sandbox           string   `json:"sandbox"`
	SandboxIdentifier string   `json:"sandbox_identifier"`
	Type              string   `json:"type"`
	Status            string   `json:"status"`
	Reason            string   `json:"reason,omitempty"`
	Warning           string   `json:"warning,omitempty"`
	Lines             []string `json:"lines"`
	Entries           Log      `json:"entries"`
	// Absent while the operation has not started or finished.
	StartedAt  *time.Time `json:"started_at,omitempty"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
}

func (s *Service) sandboxOperations(ctx context.Context, reference string) ([]SandboxOperation, error) {
	s.mu.RLock()
	var host string
	if h := s.resolveLocked(reference); h != nil {
		host = h.ID
	}
	s.mu.RUnlock()
	if s.db == nil || host == "" {
		return []SandboxOperation{}, nil
	}
	rows, err := s.db.Query(ctx, `SELECT o.id,o.sandbox_name,s.identifier,o.operation_type,o.status,o.reason,o.warning,
	 ARRAY(SELECT l.line FROM sandbox_operation_logs l WHERE l.operation_id=o.id ORDER BY l.sequence),`+SandboxEntries+`,o.started_at,o.finished_at
	 FROM sandbox_operations o JOIN sandboxes s ON s.name=o.sandbox_name WHERE o.host_name=$1 ORDER BY o.started_at DESC,o.id LIMIT 200`, host)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[SandboxOperation])
	for i := range out {
		out[i].Entries = out[i].Entries.Shown(out[i].Status, out[i].Reason)
	}
	return out, err
}

func (s *Service) Logs(host string) ([]*Operation, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var name string
	var operations []*Operation
	if h := s.resolveLocked(host); h != nil {
		name, operations = h.ID, h.Operations
	} else if e := s.pendingLocked(host); e != nil {
		name = e.HostID
	} else {
		return nil, fmt.Errorf("host not found")
	}
	a := []*Operation{}
	for _, o := range append(slices.Clone(s.validations[name]), operations...) {
		x := clone(o)
		x.Entries = x.Entries.Shown(x.Status, "")
		a = append(a, x)
	}
	return a, nil
}
func (s *Service) Hosts() []*Host {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]*Host, 0, len(s.hosts))
	for _, h := range s.hosts {
		x := *h
		x.OperationRunning = slices.ContainsFunc(h.Operations, func(o *Operation) bool {
			return o.Status == "waiting" || o.Status == "running"
		})
		x.Operations = nil
		x.Labels = maps.Clone(h.Labels)
		x.Observation = cloneObservation(h.Observation)
		x.LastKnown = cloneObservation(h.LastKnown)
		setObservationAge(&x)
		out = append(out, &x)
	}
	for _, e := range s.enrollments {
		if s.resolveLocked(e.HostID) == nil {
			out = append(out, pendingHost(e))
		}
	}
	// Both sources are maps, so the order has to be imposed here.
	slices.SortFunc(out, func(a, b *Host) int {
		return cmp.Or(a.CreatedAt.Compare(b.CreatedAt), strings.Compare(a.ID, b.ID))
	})
	return out
}
func (s *Service) Host(id string) (*Host, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	h := s.resolveLocked(id)
	if h == nil {
		e := s.pendingLocked(id)
		if e == nil {
			return nil, fmt.Errorf("host not found")
		}
		p := pendingHost(e)
		p.Setup, p.Operations = setupBlock(e.User, e.PublicKey), []*Operation{}
		return p, nil
	}
	x := *h
	x.Labels = maps.Clone(h.Labels)
	x.Operations = make([]*Operation, len(h.Operations))
	for i, o := range h.Operations {
		x.Operations[i] = clone(o)
	}
	setObservationAge(&x)
	if s.db != nil {
		rows, err := s.db.Query(context.Background(), `SELECT sb.name,sb.identifier,sh.state,sh.reason,sh.warning,sh.installed_at,
		 coalesce((SELECT jsonb_agg(jsonb_build_object('name',a.name,'identifier',a.identifier,'type',a.type,'version',a.version) ORDER BY a.name) FROM agents a WHERE a.sandbox_identifier=sb.identifier),'[]'::jsonb) FROM sandbox_hosts sh JOIN sandboxes sb ON sb.name=sh.sandbox_name WHERE sh.host_name=$1 ORDER BY sb.created_at,sb.name`, x.ID)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var item SandboxInstall
				var installed *time.Time
				var agents []byte
				if rows.Scan(&item.Name, &item.Identifier, &item.State, &item.Reason, &item.Warning, &installed, &agents) == nil && json.Unmarshal(agents, &item.Agents) == nil {
					if installed != nil {
						item.InstalledAt = installed.UTC().Format(time.RFC3339Nano)
					}
					x.Sandboxes = append(x.Sandboxes, item)
				}
			}
		}
	}
	return &x, nil
}

func (s *Service) resolveLocked(reference string) *Host {
	if h := s.hosts[reference]; h != nil {
		return h
	}
	for _, h := range s.hosts {
		if h.Name == reference {
			return h
		}
	}
	return nil
}

// UpdateInput is intentionally a partial document. A nil Labels preserves the
// existing labels; an empty object explicitly clears them.
type UpdateInput struct {
	Name              *string            `json:"name,omitempty"`
	Address           *string            `json:"address,omitempty"`
	Labels            *map[string]string `json:"labels,omitempty"`
	ConfirmIdentity   string             `json:"confirmIdentity,omitempty"`
	ConfirmationToken string             `json:"confirmationToken,omitempty"`
}

type IdentityConfirmationRequired struct {
	Candidate         map[string]string `json:"candidate"`
	ConfirmationToken string            `json:"confirmationToken"`
}

func (e *IdentityConfirmationRequired) Error() string {
	return "address resolves to a different machine; explicit identity confirmation is required"
}

func validLabels(labels map[string]string) bool {
	for k, v := range labels {
		if strings.TrimSpace(k) == "" || strings.TrimSpace(v) == "" {
			return false
		}
	}
	return true
}

func (s *Service) observeAddress(h *Host, address string) (moveCandidate, error) {
	target, port, err := endpoint(address)
	if err != nil {
		return moveCandidate{}, err
	}
	// Probe using a temporary known-hosts file. A candidate must never overwrite
	// the pinned host key before the operator has confirmed the reassignment.
	dir, err := os.MkdirTemp("", "clawrium-move-known-*")
	if err != nil {
		return moveCandidate{}, err
	}
	defer os.RemoveAll(dir)
	// The path must not exist yet: verifyEnrollment accepts an absent pin on
	// this candidate-only probe, while a pre-created empty file means “a pin
	// exists but changed” and rejects before any SSH observation.
	knownName := filepath.Join(dir, "known_hosts")
	e := &enrollment{IdentityPath: h.IdentityPath, User: h.User}
	platform, machine, err := s.verify(e, target, port, knownName)
	if err != nil {
		return moveCandidate{}, err
	}
	keys, err := os.ReadFile(knownName)
	if err != nil {
		return moveCandidate{}, err
	}
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return moveCandidate{}, err
	}
	return moveCandidate{Address: address, Platform: platform, MachineIdentity: machine, Token: hex.EncodeToString(b), HostKeys: stableHostKeys(keys)}, nil
}

// Update validates all requested changes before modifying the durable host.
// Its stable primary key remains unchanged, preserving operations and state.
func synchronousUpdateType(in UpdateInput) string {
	n := 0
	if in.Name != nil {
		n++
	}
	if in.Address != nil {
		n++
	}
	if in.Labels != nil {
		n++
	}
	if n != 1 {
		return Update
	}
	if in.Name != nil {
		return Rename
	}
	if in.Address != nil {
		return ChangeAddress
	}
	return EditLabels
}

func (s *Service) Update(reference string, in UpdateInput) (result *Host, retErr error) {
	s.mu.RLock()
	current := s.resolveLocked(reference)
	if current == nil {
		defer s.mu.RUnlock()
		return nil, s.missingLocked(reference)
	}
	snapshot := cloneHost(current)
	statusMu := current.statusMu
	s.mu.RUnlock()
	if statusMu != nil {
		statusMu.Lock()
		defer statusMu.Unlock()
	}
	s.mu.RLock()
	current = s.hosts[snapshot.ID]
	if current != nil {
		snapshot = cloneHost(current)
	}
	s.mu.RUnlock()
	if current == nil {
		return nil, fmt.Errorf("host not found")
	}
	// Metadata requests share the host gate with checks and workflows. Publish
	// their running record only once the gate has established this live host.
	s.mu.Lock()
	live := s.hosts[snapshot.ID]
	if live == nil {
		s.mu.Unlock()
		return nil, fmt.Errorf("host not found")
	}
	action, err := s.beginSynchronousActionLocked(live, synchronousUpdateType(in))
	s.mu.Unlock()
	if err != nil {
		return nil, fmt.Errorf("persist host update action: %w", err)
	}
	// An update is recorded when it is accepted. One that has to reach a new
	// address is running until then, and fails only if reaching it does.
	preservePending, reaching := false, false
	defer func() {
		if retErr != nil && !preservePending {
			var confirmation *IdentityConfirmationRequired
			if reaching && errors.As(retErr, &confirmation) {
				if err := s.inTx(func(tx pgx.Tx) error { return activity.Drop(context.Background(), tx, action.ID) }); err != nil {
					retErr = errors.Join(retErr, fmt.Errorf("persist host update action: %w", err))
				}
			}
			if err := s.failSynchronousAction(snapshot.ID, action, "failed", retErr); err != nil {
				retErr = errors.Join(retErr, fmt.Errorf("persist host update action: %w", err))
			}
		}
	}()
	if in.Name != nil && !safeTarget.MatchString(*in.Name) {
		return nil, fmt.Errorf("invalid host name")
	}
	if in.Labels != nil && !validLabels(*in.Labels) {
		return nil, fmt.Errorf("labels must have string keys and values")
	}
	var candidate moveCandidate
	if in.Address != nil {
		normalized, err := normalizeAddress(*in.Address)
		if err != nil {
			return nil, err
		}
		in.Address = &normalized
	}
	if in.Name != nil && *in.Name != snapshot.Name {
		s.mu.RLock()
		other := s.resolveLocked(*in.Name)
		taken := (other != nil && other.ID != snapshot.ID) || s.pendingLocked(*in.Name) != nil
		s.mu.RUnlock()
		if taken {
			return nil, fmt.Errorf("host name already exists")
		}
	}
	if in.Address != nil && !sameAddress(*in.Address, snapshot.Address) {
		if err := s.inTx(func(tx pgx.Tx) error {
			r := operationRecord(snapshot, action)
			r.Action = Update
			return activity.Write(context.Background(), tx, r)
		}); err != nil {
			return nil, fmt.Errorf("persist host update action: %w", err)
		}
		reaching = true
		var err error
		candidate, err = s.observeAddress(snapshot, *in.Address)
		if err != nil {
			return nil, err
		}
		oldHost, oldPort := HostOf(snapshot.Address), strconv.Itoa(snapshot.Port)
		pinned, pinErr := trustedHostKeys(snapshot.KnownHostsPath, oldHost, oldPort)
		if pinErr != nil {
			return nil, fmt.Errorf("read pinned host identity: %w", pinErr)
		}
		if candidate.MachineIdentity != snapshot.MachineIdentity || !sameHostKeys(pinned, candidate.HostKeys) {
			s.mu.Lock()
			pending, exists := s.pendingMoves[snapshot.ID]
			if !exists || pending.Address != candidate.Address || pending.MachineIdentity != candidate.MachineIdentity || pending.Platform != candidate.Platform || !sameHostKeys(pending.HostKeys, candidate.HostKeys) {
				s.pendingMoves[snapshot.ID] = candidate
				pending = candidate
			}
			s.mu.Unlock()
			if in.ConfirmIdentity != snapshot.Name || in.ConfirmationToken != pending.Token {
				return nil, &IdentityConfirmationRequired{Candidate: map[string]string{"address": candidate.Address, "machine_identity": candidate.MachineIdentity, "platform": candidate.Platform, "host_name": snapshot.Name}, ConfirmationToken: pending.Token}
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	h := s.resolveLocked(reference)
	if h == nil || h.ID != snapshot.ID {
		return nil, fmt.Errorf("host changed during update")
	}
	if in.Name != nil && *in.Name != h.Name {
		if other := s.resolveLocked(*in.Name); (other != nil && other.ID != h.ID) || s.pendingLocked(*in.Name) != nil {
			return nil, fmt.Errorf("host name already exists")
		}
	}
	staged := cloneHost(h)
	var stagedPin string
	if in.Address != nil && !sameAddress(*in.Address, h.Address) {
		oldHost, oldPort := HostOf(h.Address), strconv.Itoa(h.Port)
		pinned, pinErr := trustedHostKeys(h.KnownHostsPath, oldHost, oldPort)
		if pinErr != nil {
			return nil, fmt.Errorf("read pinned host identity: %w", pinErr)
		}
		changedIdentity := candidate.MachineIdentity != h.MachineIdentity || !sameHostKeys(pinned, candidate.HostKeys)
		if changedIdentity {
			pending, ok := s.pendingMoves[h.ID]
			if !ok || pending.Token != in.ConfirmationToken || in.ConfirmIdentity != h.Name || pending.Address != candidate.Address || pending.MachineIdentity != candidate.MachineIdentity || pending.Platform != candidate.Platform || !sameHostKeys(pending.HostKeys, candidate.HostKeys) {
				return nil, fmt.Errorf("identity confirmation is stale; retry the address update")
			}
		}
		// Re-observation just above bound this exact candidate; update the pinned
		// address only once validation and confirmation have succeeded.
		staged.Address = *in.Address
		if _, p, err := endpoint(*in.Address); err == nil {
			staged.Port = mustPort(p)
		}
		if err := os.MkdirAll(s.keyDir, 0700); err != nil {
			return nil, fmt.Errorf("prepare pinned host identity: %w", err)
		}
		stagedPin = filepath.Join(s.keyDir, h.ID+"-known_hosts")
		if err := os.WriteFile(stagedPin, candidate.HostKeys, 0600); err != nil {
			return nil, fmt.Errorf("persist pinned host identity: %w", err)
		}
		staged.KnownHostsPath = stagedPin
		if candidate.MachineIdentity != "" {
			staged.MachineIdentity = candidate.MachineIdentity
			staged.Platform = candidate.Platform
		}
	}
	if in.Address != nil {
		// A new spelling of the same endpoint is saved without moving the pin.
		staged.Address = *in.Address
	}
	if in.Name != nil {
		staged.Name = *in.Name
	}
	if in.Labels != nil {
		staged.Labels = maps.Clone(*in.Labels)
	}
	staged.UpdatedAt = timestamp()
	var changes []string
	if staged.Name != h.Name {
		changes = append(changes, "Renamed from "+h.Name)
	}
	if staged.Address != h.Address {
		changes = append(changes, "Address changed")
	}
	if !maps.Equal(staged.Labels, h.Labels) {
		changes = append(changes, "Labels changed")
	}
	terminal := stagedSynchronousTerminal(action, "succeeded")
	if err := commitSynchronousTerminal(action, terminal, func() error {
		return s.persistSynchronousTerminal(terminal, staged, true, func(tx pgx.Tx) error {
			labels, _ := json.Marshal(staged.Labels)
			if _, err := tx.Exec(context.Background(), `UPDATE hosts SET name=$2,address=$3,ssh_port=$4,ssh_known_hosts_path=$5,labels=$6,machine_identity=$7,platform=$8,updated_at=$9 WHERE id=$1`, staged.ID, staged.Name, staged.Address, staged.Port, staged.KnownHostsPath, labels, staged.MachineIdentity, staged.Platform, staged.UpdatedAt); err != nil {
				return err
			}
			// An address change that had to reach the host already has its
			// record, which now says what changed.
			if reaching {
				return activity.Amend(context.Background(), tx, action.ID, staged.Name, activity.Changes(changes))
			}
			if len(changes) == 0 {
				return nil
			}
			r := operationRecord(staged, action)
			r.Action, r.Summary, r.Status = Update, activity.Changes(changes), activity.Succeeded
			return activity.Write(context.Background(), tx, r)
		})
	}); err != nil {
		// The host and terminal record share this transaction. If it rejects the
		// update, leave the already-durable running action recoverable at startup
		// rather than claiming a terminal outcome that was not committed.
		preservePending = true
		if stagedPin != "" {
			_ = os.Remove(stagedPin)
		}
		return nil, fmt.Errorf("persist host update: %w", err)
	}
	h.UpdatedAt = staged.UpdatedAt
	h.Name, h.Address, h.Port, h.KnownHostsPath, h.Labels, h.MachineIdentity, h.Platform = staged.Name, staged.Address, staged.Port, staged.KnownHostsPath, staged.Labels, staged.MachineIdentity, staged.Platform
	delete(s.pendingMoves, h.ID)
	s.signal()
	go s.scheduler()
	return cloneHost(h), nil
}

// Check is the sole status-refresh path. Reads intentionally only project the
// stored result; they never reach a machine or advance either timestamp.
func (s *Service) Check(ctx context.Context, id string) (*Host, error) {
	s.mu.RLock()
	h := s.resolveLocked(id)
	if h == nil {
		defer s.mu.RUnlock()
		return nil, s.missingLocked(id)
	}
	input := cloneHost(h)
	s.mu.RUnlock()
	if input.statusMu != nil {
		if err := input.statusMu.LockContext(ctx); err != nil {
			return nil, err
		}
		defer input.statusMu.Unlock()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.mu.RLock()
	if live := s.hosts[input.ID]; live != nil {
		input = cloneHost(live)
	} else {
		s.mu.RUnlock()
		return nil, fmt.Errorf("host not found")
	}
	s.mu.RUnlock()
	// Publish only after this request owns the same host gate used by queued
	// workflows. This makes the running action visible without allowing a
	// concurrent operation to observe a different host instance.
	s.mu.Lock()
	live := s.hosts[input.ID]
	if live == nil {
		s.mu.Unlock()
		return nil, fmt.Errorf("host not found")
	}
	action, beginErr := s.beginSynchronousActionLocked(live, Check)
	s.mu.Unlock()
	if beginErr != nil {
		return nil, fmt.Errorf("persist status action: %w", beginErr)
	}
	o, err := s.checker.Check(WithProgress(ctx, s.recorder(action)), *input)
	if err != nil {
		status := "failed"
		if ctx.Err() != nil {
			status = "interrupted"
		}
		if terminalErr := s.failSynchronousAction(input.ID, action, status); terminalErr != nil {
			return nil, errors.Join(err, fmt.Errorf("persist status action: %w", terminalErr))
		}
		return nil, err
	}
	// A timed-out SSH probe/playbook can otherwise look just like a normal
	// unreachable observation. Never overwrite a previously good projection
	// when this request no longer owns a live observation window.
	if err := ctx.Err(); err != nil {
		if terminalErr := s.failSynchronousAction(input.ID, action, "interrupted"); terminalErr != nil {
			return nil, errors.Join(err, fmt.Errorf("persist status action: %w", terminalErr))
		}
		return nil, err
	}
	if o == nil {
		if terminalErr := s.failSynchronousAction(input.ID, action, "failed"); terminalErr != nil {
			return nil, fmt.Errorf("status checker returned no observation: persist status action: %w", terminalErr)
		}
		return nil, fmt.Errorf("status checker returned no observation")
	}
	now := time.Now().UTC().Truncate(time.Microsecond)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		terminal := stagedSynchronousTerminal(action, "interrupted")
		if terminalErr := commitSynchronousTerminal(action, terminal, func() error {
			return s.persistSynchronousTerminal(terminal, nil, false, nil)
		}); terminalErr != nil {
			return nil, errors.Join(err, fmt.Errorf("persist status action: %w", terminalErr))
		}
		s.signal()
		go s.scheduler()
		return nil, err
	}
	h = s.hosts[input.ID]
	if h == nil {
		terminal := stagedSynchronousTerminal(action, "failed")
		if err := commitSynchronousTerminal(action, terminal, func() error {
			return s.persistSynchronousTerminal(terminal, nil, false, nil)
		}); err != nil {
			return nil, fmt.Errorf("host not found; persist status action: %w", err)
		}
		s.signal()
		go s.scheduler()
		return nil, fmt.Errorf("host not found")
	}
	if action.Status != "running" {
		return nil, fmt.Errorf("status action was interrupted")
	}
	staged := cloneHost(h)
	staged.LastCheckedAt = &now
	staged.Observation = cloneObservation(o)
	if o.Reachable {
		staged.LastObservedAt = &now
		staged.LastKnown = cloneObservation(o)
		if o.ManagedState == "missing" {
			staged.Actual, staged.Readiness = "not_ready", "not_ready"
		} else {
			staged.Actual, staged.Readiness = "ready", "ready"
		}
	} else {
		staged.Actual, staged.Readiness = "unreachable", "unreachable"
	}
	terminal := stagedSynchronousTerminal(action, "succeeded")
	if err := commitSynchronousTerminal(action, terminal, func() error {
		return s.persistSynchronousTerminal(terminal, staged, true, func(tx pgx.Tx) error {
			observation, _ := json.Marshal(staged.Observation)
			lastKnown, _ := json.Marshal(staged.LastKnown)
			_, err := tx.Exec(context.Background(), `UPDATE hosts SET actual_state=$2,readiness=$3,observation=$4,last_known_observation=$5,last_checked_at=$6,last_observed_at=$7 WHERE id=$1`, staged.ID, staged.Actual, staged.Readiness, observation, lastKnown, staged.LastCheckedAt, staged.LastObservedAt)
			return err
		})
	}); err != nil {
		return nil, fmt.Errorf("persist status observation: %w", err)
	}
	// Keep the live operation slice and its pointers: scheduler goroutines can
	// still own them while a status result is being persisted.
	h.Actual, h.Readiness = staged.Actual, staged.Readiness
	h.LastCheckedAt, h.LastObservedAt = staged.LastCheckedAt, staged.LastObservedAt
	h.Observation, h.LastKnown = staged.Observation, staged.LastKnown
	s.signal()
	go s.scheduler()
	return cloneHost(h), nil
}
func (s *Service) Find(host, id string) (*Operation, error) {
	a, e := s.Logs(host)
	if e != nil {
		return nil, e
	}
	for _, o := range a {
		if o.ID == id {
			return o, nil
		}
	}
	return nil, fmt.Errorf("operation not found")
}

// InterruptRunning is invoked by the server lifecycle before shutdown. A
// later persistence-backed host store can retain these records unchanged.
func (s *Service) InterruptRunning() {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	for _, h := range s.hosts {
		for _, o := range h.Operations {
			if o.Status == "running" {
				o.Status = "interrupted"
				o.FinishedAt = &now
				o.DurationMS = now.Sub(o.StartedAt).Milliseconds()
				o.Entries = slices.Clone(o.Entries)
				o.Entries.Settle(StepFailed, "interrupted by kernel restart")
				o.say("workflow interrupted by kernel restart")
				s.persist(settleLog, o.ID, StepFailed, "interrupted by kernel restart")
				s.persist(`UPDATE host_operations SET status='interrupted',finished_at=$2,duration_ms=$3 WHERE id=$1`, o.ID, now, o.DurationMS)
				s.persist(`INSERT INTO host_operation_logs(operation_id,line) VALUES($1,$2)`, o.ID, "workflow interrupted by kernel restart")
				s.inTx(func(tx pgx.Tx) error {
					return activity.Finish(context.Background(), tx, o.ID, activity.Interrupted, "workflow interrupted by kernel restart")
				})
				if !isSynchronousAction(o.Type) && s.running > 0 {
					s.running--
				}
			}
		}
	}
}

func isSynchronousAction(operationType string) bool {
	switch operationType {
	case Check, Rename, EditLabels, ChangeAddress, Update:
		return true
	default:
		return false
	}
}
func write(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func (s *Service) Handler(w http.ResponseWriter, r *http.Request) {
	p := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/hosts"), "/"), "/")
	if len(p) == 1 && p[0] == "" && r.Method == "GET" {
		write(w, 200, map[string]any{"hosts": s.Hosts()})
		return
	}
	if len(p) == 1 && p[0] != "" && r.Method == http.MethodDelete {
		host, err := s.Host(p[0])
		if err != nil {
			write(w, http.StatusNotFound, map[string]string{"error": "host not found"})
			return
		}
		force := false
		if values, present := r.URL.Query()["force"]; present {
			if len(values) != 1 || values[0] != "true" {
				write(w, http.StatusBadRequest, map[string]string{"error": "force must be requested exactly as ?force=true"})
				return
			}
			force = true
		}
		var in struct {
			Sandboxes []string `json:"sandboxes"`
		}
		if r.Body != nil {
			decoder := json.NewDecoder(r.Body)
			decoder.DisallowUnknownFields()
			if e := decoder.Decode(&in); e != io.EOF && (e != nil || decoder.Decode(&struct{}{}) != io.EOF) {
				write(w, 400, map[string]string{"error": "invalid host delete confirmation"})
				return
			}
		}
		cleanupCommand, err := s.DeleteHost(p[0], force, in.Sandboxes...)
		if err != nil {
			var changed *hostInventoryChanged
			if errors.As(err, &changed) {
				write(w, 409, map[string]any{"error": changed.Error(), "sandboxes": changed.current})
				return
			}
			status := http.StatusUnprocessableEntity
			if err.Error() == "host not found" {
				status = http.StatusNotFound
			}
			response := map[string]any{"error": err.Error()}
			var failure *DeleteFailure
			if errors.As(err, &failure) && failure.ForceEligible {
				response["forceEligible"] = true
			}
			write(w, status, response)
			return
		}
		response := map[string]any{"deleted": true, "name": host.Name}
		if cleanupCommand != "" {
			response["cleanupCommand"] = cleanupCommand
		}
		write(w, http.StatusOK, response)
		return
	}
	if len(p) == 1 && p[0] == "setup" && r.Method == "POST" {
		var in SetupRequest
		if json.NewDecoder(r.Body).Decode(&in) != nil {
			write(w, 400, map[string]string{"error": "invalid host setup"})
			return
		}
		id, block, err := s.SaveHost(in)
		if err != nil {
			status := 400
			if strings.Contains(err.Error(), "already exists") {
				status = 409
			}
			write(w, status, map[string]string{"error": err.Error()})
			return
		}
		write(w, 201, map[string]string{"enrollment_id": id, "setup": block})
		return
	}
	if len(p) == 1 && p[0] == "enroll" && r.Method == "POST" {
		var in struct {
			ID       string `json:"id"`
			Platform string `json:"platform"`
		}
		if json.NewDecoder(r.Body).Decode(&in) != nil || s.Enroll(in.ID, in.Platform) != nil {
			write(w, 400, map[string]string{"error": "invalid enrollment"})
			return
		}
		write(w, 201, map[string]string{"status": "enrolled"})
		return
	}
	host := p[0]
	if len(p) == 1 && r.Method == "GET" {
		h, e := s.Host(host)
		if e != nil {
			write(w, 404, map[string]string{"error": e.Error()})
		} else {
			write(w, 200, map[string]any{"host": h})
		}
		return
	}
	if len(p) == 1 && r.Method == http.MethodPatch {
		var in UpdateInput
		decoder := json.NewDecoder(r.Body)
		decoder.DisallowUnknownFields()
		if decoder.Decode(&in) != nil || decoder.Decode(&struct{}{}) != io.EOF {
			write(w, 400, map[string]string{"error": "invalid host update"})
			return
		}
		h, err := s.Update(host, in)
		if err != nil {
			var confirmation *IdentityConfirmationRequired
			if errors.As(err, &confirmation) {
				write(w, 409, map[string]any{"error": confirmation.Error(), "candidate": confirmation.Candidate, "confirmationToken": confirmation.ConfirmationToken})
				return
			}
			status := 400
			if err.Error() == "host not found" {
				status = 404
			}
			if strings.Contains(err.Error(), "already exists") || strings.Contains(err.Error(), "stale") || errors.Is(err, ErrNotSetUp) {
				status = 409
			}
			write(w, status, map[string]string{"error": err.Error()})
			return
		}
		write(w, 200, map[string]any{"host": h})
		return
	}
	if len(p) < 2 {
		write(w, 404, map[string]string{"error": "not found"})
		return
	}
	if len(p) == 2 && p[1] == "validate" && r.Method == "POST" {
		var in struct {
			EnrollmentID string `json:"enrollment_id"`
		}
		if json.NewDecoder(r.Body).Decode(&in) != nil {
			write(w, 400, map[string]string{"error": "invalid validation request"})
			return
		}
		id := s.enrollmentFor(host, in.EnrollmentID)
		if id == "" {
			write(w, 404, map[string]string{"error": "enrollment not found"})
			return
		}
		h, e2 := s.Validate(id)
		if e2 != nil {
			write(w, 422, map[string]string{"error": e2.Error()})
			return
		}
		write(w, 200, map[string]any{"host": h})
		return
	}
	if len(p) == 2 && p[1] == "initialize" && r.Method == "POST" {
		var in struct {
			EnrollmentID string `json:"enrollment_id"`
		}
		if json.NewDecoder(r.Body).Decode(&in) != nil {
			write(w, 400, map[string]string{"error": "invalid initialization request"})
			return
		}
		id := s.enrollmentFor(host, in.EnrollmentID)
		if id == "" {
			write(w, 404, map[string]string{"error": "enrollment not found"})
			return
		}
		h, o, e2 := s.InitializeEnrollment(id)
		if e2 != nil {
			status := 422
			if strings.Contains(e2.Error(), "already exists") {
				status = 409
			}
			write(w, status, map[string]string{"error": e2.Error()})
			return
		}
		write(w, 202, map[string]any{"host": h, "operation": o})
		return
	}
	if len(p) == 2 && p[1] == "operations" && r.Method == "POST" {
		var o *Operation
		var e error
		if id := s.enrollmentFor(host, ""); id != "" {
			_, o, e = s.InitializeEnrollment(id)
		} else {
			o, e = s.Start(host)
		}
		if e != nil {
			write(w, 404, map[string]string{"error": e.Error()})
			return
		}
		write(w, 202, o)
		return
	}
	if len(p) == 2 && (p[1] == Reinitialize || p[1] == RotateKey) && r.Method == http.MethodPost {
		var in struct{}
		decoder := json.NewDecoder(r.Body)
		decoder.DisallowUnknownFields()
		if decoder.Decode(&in) != nil || decoder.Decode(&struct{}{}) != io.EOF {
			write(w, 400, map[string]string{"error": "invalid operation request"})
			return
		}
		o, e := s.StartType(host, p[1])
		if e != nil {
			status := 400
			if e.Error() == "host not found" {
				status = 404
			}
			write(w, status, map[string]string{"error": e.Error()})
			return
		}
		write(w, 202, o)
		return
	}
	if len(p) == 2 && p[1] == "check" && r.Method == "POST" {
		ctx, cancel := context.WithTimeout(r.Context(), statusCheckTimeout)
		defer cancel()
		h, e := s.Check(ctx, host)
		if e != nil {
			status := 500
			if e.Error() == "host not found" {
				status = 404
			}
			if errors.Is(e, ErrNotSetUp) {
				status = http.StatusConflict
			}
			if errors.Is(e, context.DeadlineExceeded) || errors.Is(e, context.Canceled) {
				status = http.StatusGatewayTimeout
				write(w, status, map[string]string{"error": "host status check timed out before observing the host"})
				return
			}
			write(w, status, map[string]string{"error": e.Error()})
			return
		}
		write(w, 200, map[string]any{"host": h})
		return
	}
	if len(p) == 2 && p[1] == "logs" && r.Method == "GET" {
		a, e := s.Logs(host)
		if e != nil {
			write(w, 404, map[string]string{"error": e.Error()})
			return
		}
		sandboxed, e := s.sandboxOperations(r.Context(), host)
		if e != nil {
			write(w, 500, map[string]string{"error": "read sandbox logs"})
			return
		}
		write(w, 200, map[string]any{"host": host, "operations": a, "sandbox_operations": sandboxed})
		return
	}
	if len(p) == 4 && p[1] == "logs" && p[3] == "follow" && r.Method == "GET" {
		s.follow(w, r, host, p[2])
		return
	}
	write(w, 404, map[string]string{"error": "not found"})
}
func (s *Service) follow(w http.ResponseWriter, r *http.Request, host, id string) {
	f, ok := w.(http.Flusher)
	if !ok {
		write(w, 500, map[string]string{"error": "streaming unavailable"})
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	seen := 0
	for {
		o, e := s.Find(host, id)
		if e != nil {
			fmt.Fprintf(w, "event: error\ndata: %q\n\n", e.Error())
			f.Flush()
			return
		}
		for ; seen < len(o.Lines); seen++ {
			b, _ := json.Marshal(map[string]string{"line": o.Lines[seen]})
			fmt.Fprintf(w, "data: %s\n\n", b)
			f.Flush()
		}
		if o.Status != "waiting" && o.Status != "running" {
			b, _ := json.Marshal(map[string]string{"id": o.ID, "status": o.Status})
			fmt.Fprintf(w, "event: complete\ndata: %s\n\n", b)
			f.Flush()
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-time.After(25 * time.Millisecond):
		}
	}
}
func (s *Service) Playbook() string       { return ubuntuInitialize }
func (s *Service) Wait(_ context.Context) { <-s.wake }
