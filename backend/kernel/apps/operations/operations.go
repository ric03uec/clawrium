// Package operations owns the kernel's fixed host workflows.  It deliberately
// exposes no command runner: a host operation selects a shipped playbook.
package operations

import (
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed playbooks/ubuntu-x86_64-initialize.yml
var ubuntuInitialize string

const Initialize = "initialize"

func Migration() string {
	return `CREATE TABLE IF NOT EXISTS hosts (id text PRIMARY KEY, platform text NOT NULL CHECK(platform='ubuntu/x86_64'), created_at timestamptz NOT NULL DEFAULT now()); CREATE TABLE IF NOT EXISTS host_operations (id text PRIMARY KEY, host_id text NOT NULL REFERENCES hosts(id) ON DELETE CASCADE, operation_type text NOT NULL CHECK(operation_type='initialize'), status text NOT NULL CHECK(status IN ('waiting','running','succeeded','failed','interrupted')), started_at timestamptz, finished_at timestamptz, duration_ms bigint NOT NULL DEFAULT 0, actual_state jsonb NOT NULL DEFAULT '{}'::jsonb, sequence bigserial NOT NULL); CREATE TABLE IF NOT EXISTS host_operation_logs (operation_id text NOT NULL REFERENCES host_operations(id) ON DELETE CASCADE, sequence bigserial PRIMARY KEY, line text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()); CREATE INDEX IF NOT EXISTS host_operations_host_sequence ON host_operations(host_id, sequence);`
}
func ConnectionMigration() string {
	return `ALTER TABLE hosts ADD COLUMN IF NOT EXISTS ssh_user text; ALTER TABLE hosts ADD COLUMN IF NOT EXISTS ssh_identity_path text; ALTER TABLE hosts ADD COLUMN IF NOT EXISTS ssh_known_hosts_path text; ALTER TABLE hosts ADD COLUMN IF NOT EXISTS ssh_port integer;`
}

type Operation struct {
	ID          string            `json:"id"`
	Type        string            `json:"type"`
	Status      string            `json:"status"`
	StartedAt   time.Time         `json:"started_at"`
	FinishedAt  *time.Time        `json:"finished_at,omitempty"`
	DurationMS  int64             `json:"duration_ms"`
	ActualState map[string]string `json:"actual_state,omitempty"`
	Lines       []string          `json:"lines"`
}
type Host struct {
	ID             string       `json:"id"`
	Platform       string       `json:"platform"`
	User           string       `json:"-"`
	IdentityPath   string       `json:"-"`
	KnownHostsPath string       `json:"-"`
	Port           int          `json:"-"`
	Operations     []*Operation `json:"operations"`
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

var safeTarget = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$`)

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
	args := []string{"-i", host.ID + ",", "-u", host.User, "--private-key", host.IdentityPath, "--extra-vars", fmt.Sprintf("ansible_port=%d", port), "--ssh-common-args=-o UserKnownHostsFile=" + host.KnownHostsPath + " -o StrictHostKeyChecking=yes"}
	args = append(args, playbook)
	cmd := exec.CommandContext(ctx, binary, args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		output("unable to start fixed remote workflow")
		return nil, fmt.Errorf("initialize playbook could not start")
	}
	// Ansible's human diagnostics can contain inventory and authentication
	// context. Drain both pipes so the child cannot block, but never turn raw
	// subprocess bytes into an operator-facing event or durable history.
	var wg sync.WaitGroup
	pump := func(r io.Reader) {
		defer wg.Done()
		_, _ = io.Copy(io.Discard, r)
	}
	wg.Add(2)
	go pump(stdout)
	go pump(stderr)
	output("remote workflow started")
	err = cmd.Wait()
	wg.Wait()
	if err != nil {
		output("remote platform or health check failed")
		return nil, fmt.Errorf("initialize playbook failed")
	}
	output("remote platform observed: ubuntu/x86_64")
	output("remote health observation succeeded")
	return map[string]string{"initialized": "true", "platform": host.Platform, "health": "observed"}, nil
}

var safeProgressEvents = map[string]struct{}{
	"connecting to enrolled host":             {},
	"remote workflow started":                 {},
	"remote platform observed: ubuntu/x86_64": {},
	"remote health observation succeeded":     {},
	"remote platform or health check failed":  {},
	"unable to start fixed remote workflow":   {},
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
	limit, running, next int
	wake                 chan struct{}
	runner               Runner
	db                   *pgxpool.Pool
}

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
	return &Service{hosts: map[string]*Host{}, limit: limit, wake: make(chan struct{}, 1), runner: runner}
}
func NewPersistent(limit int, runner Runner, db *pgxpool.Pool) (*Service, error) {
	s := NewWithRunner(limit, runner)
	s.db = db
	rows, err := db.Query(context.Background(), `SELECT id, platform,COALESCE(ssh_user,''),COALESCE(ssh_identity_path,''),COALESCE(ssh_known_hosts_path,''),COALESCE(ssh_port,0) FROM hosts`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		h := &Host{}
		if err := rows.Scan(&h.ID, &h.Platform, &h.User, &h.IdentityPath, &h.KnownHostsPath, &h.Port); err != nil {
			return nil, err
		}
		s.hosts[h.ID] = h
	}
	if err := rows.Err(); err != nil {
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
			logs, le := db.Query(context.Background(), `SELECT line FROM host_operation_logs WHERE operation_id=$1 ORDER BY sequence`, o.ID)
			if le != nil {
				r.Close()
				return nil, le
			}
			for logs.Next() {
				var line string
				if le = logs.Scan(&line); le != nil {
					logs.Close()
					r.Close()
					return nil, le
				}
				o.Lines = append(o.Lines, line)
			}
			logs.Close()
		}
		r.Close()
	}
	// Recovery has loaded every host and its ordered operations. Schedule only
	// now, so persisted waiting work can resume without a new client request.
	go s.scheduler()
	return s, nil
}
func (s *Service) persist(sql string, args ...any) error {
	if s.db != nil {
		if _, err := s.db.Exec(context.Background(), sql, args...); err != nil {
			return err
		}
	}
	return nil
}
func (s *Service) persistTerminal(o *Operation, now time.Time, state []byte, lines []string) error {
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
	for _, line := range lines {
		if _, err = tx.Exec(context.Background(), `INSERT INTO host_operation_logs(operation_id,line) VALUES($1,$2)`, o.ID, line); err != nil {
			return err
		}
	}
	return tx.Commit(context.Background())
}
func (s *Service) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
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
	if _, ok := s.hosts[id]; ok {
		return fmt.Errorf("host already enrolled")
	}
	if err := s.persist(`INSERT INTO hosts(id,platform,ssh_user,ssh_identity_path,ssh_known_hosts_path,ssh_port) VALUES($1,$2,$3,$4,$5,$6)`, id, platform, c.User, c.IdentityPath, c.KnownHostsPath, c.Port); err != nil {
		return fmt.Errorf("persist host: %w", err)
	}
	s.hosts[id] = &Host{ID: id, Platform: platform, User: c.User, IdentityPath: c.IdentityPath, KnownHostsPath: c.KnownHostsPath, Port: c.Port}
	return nil
}
func (s *Service) Start(host string) (*Operation, error) {
	s.mu.Lock()
	h := s.hosts[host]
	if h == nil {
		s.mu.Unlock()
		return nil, fmt.Errorf("host not enrolled")
	}
	s.next++
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		s.mu.Unlock()
		return nil, err
	}
	o := &Operation{ID: fmt.Sprintf("op-%s", hex.EncodeToString(b)), Type: Initialize, Status: "waiting"}
	h.Operations = append(h.Operations, o)
	if err := s.persist(`INSERT INTO host_operations(id,host_id,operation_type,status) VALUES($1,$2,$3,$4)`, o.ID, host, o.Type, o.Status); err != nil {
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
		pick.Lines = []string{"workflow initialize started", "connecting to enrolled host", "running shipped ubuntu/x86_64 initialize playbook"}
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
func (s *Service) run(host Host, o *Operation) {
	result, err := s.runner.Run(context.Background(), host, func(line string) {
		line = safeProgress(line)
		s.mu.Lock()
		o.Lines = append(o.Lines, line)
		s.mu.Unlock()
		s.persist(`INSERT INTO host_operation_logs(operation_id,line) VALUES($1,$2)`, o.ID, line)
	})
	s.mu.Lock()
	defer s.mu.Unlock()
	if o.Status != "running" {
		return
	}
	now := time.Now().UTC()
	if err != nil {
		o.Status = "failed"
		o.Lines = append(o.Lines, "workflow initialize failed")
	} else {
		o.Status = "succeeded"
		o.ActualState = result
		o.Lines = append(o.Lines, "host initialized", "workflow initialize succeeded")
	}
	o.FinishedAt = &now
	o.DurationMS = now.Sub(o.StartedAt).Milliseconds()
	state, _ := json.Marshal(result)
	terminal := []string{"workflow initialize failed"}
	if o.Status == "succeeded" {
		terminal = []string{"host initialized", "workflow initialize succeeded"}
	}
	if e := s.persistTerminal(o, now, state, terminal); e != nil {
		o.Status = "failed"
		o.Lines = append(o.Lines, "terminal persistence failed")
	}
	s.running--
	s.signal()
	go s.scheduler()
}
func clone(o *Operation) *Operation {
	x := *o
	x.Lines = append([]string(nil), o.Lines...)
	if o.ActualState != nil {
		x.ActualState = maps.Clone(o.ActualState)
	}
	return &x
}
func (s *Service) Logs(host string) ([]*Operation, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	h := s.hosts[host]
	if h == nil {
		return nil, fmt.Errorf("host not enrolled")
	}
	a := make([]*Operation, len(h.Operations))
	for i, o := range h.Operations {
		a[i] = clone(o)
	}
	return a, nil
}
func (s *Service) Hosts() []map[string]string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]map[string]string, 0, len(s.hosts))
	for _, h := range s.hosts {
		out = append(out, map[string]string{"id": h.ID, "platform": h.Platform})
	}
	return out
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
				o.Lines = append(o.Lines, "workflow interrupted by kernel restart")
				s.persist(`UPDATE host_operations SET status='interrupted',finished_at=$2,duration_ms=$3 WHERE id=$1`, o.ID, now, o.DurationMS)
				s.persist(`INSERT INTO host_operation_logs(operation_id,line) VALUES($1,$2)`, o.ID, "workflow interrupted by kernel restart")
				s.running--
			}
		}
	}
}
func write(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func (s *Service) Handler(w http.ResponseWriter, r *http.Request) {
	p := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/hosts/"), "/"), "/")
	if len(p) == 1 && p[0] == "" && r.Method == "GET" {
		write(w, 200, map[string]any{"hosts": s.Hosts()})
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
	if len(p) < 2 {
		write(w, 404, map[string]string{"error": "not found"})
		return
	}
	host := p[0]
	if len(p) == 2 && p[1] == "operations" && r.Method == "POST" {
		o, e := s.Start(host)
		if e != nil {
			write(w, 404, map[string]string{"error": e.Error()})
			return
		}
		write(w, 202, o)
		return
	}
	if len(p) == 2 && p[1] == "logs" && r.Method == "GET" {
		a, e := s.Logs(host)
		if e != nil {
			write(w, 404, map[string]string{"error": e.Error()})
			return
		}
		write(w, 200, map[string]any{"host": host, "operations": a})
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
