package sandboxes

// The sandbox installer is intentionally owned by this package rather than by
// clawctl.  It has access to encrypted sandbox material only long enough to
// verify the newly-created account; neither HTTP nor the client sees a key.

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

//go:embed playbooks/ubuntu-x86_64-install.yml
var installPlaybook string

var errSandboxConnection = errors.New("sandbox connection verification failed")

func installationID() (string, error) {
	b := make([]byte, 12)
	if _, e := rand.Read(b); e != nil {
		return "", e
	}
	return "sbop-" + hex.EncodeToString(b), nil
}

// admitInstall is deliberately small and transactional: callers must hold the
// sandbox row lock first. It preserves an existing pair for retry, while every
// association (Configured, Installing, Installed, or Failed) reserves a host
// slot against a new pair.
func admitInstall(ctx context.Context, tx pgx.Tx, sandboxName, hostName string, maximum int) (string, error) {
	var state string
	err := tx.QueryRow(ctx, `SELECT state FROM sandbox_hosts WHERE sandbox_name=$1 AND host_name=$2 FOR UPDATE`, sandboxName, hostName).Scan(&state)
	if err == nil && state == "installed" {
		return "", errors.New("sandbox is already installed on this host")
	}
	if err == nil && state == "configured" {
		return "", errors.New("sandbox is already installed on this host")
	}
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	var reservations int
	if err = tx.QueryRow(ctx, `SELECT count(*) FROM sandbox_hosts WHERE sandbox_name=$1`, sandboxName).Scan(&reservations); err != nil {
		return "", err
	}
	if state == "" && reservations >= maximum {
		return "", fmt.Errorf("sandbox has reached its max install count of %d", maximum)
	}
	if state == "installing" {
		return "", errors.New("sandbox installation is already running")
	}
	return state, nil
}
func installSafe(line string) string {
	if strings.Contains(strings.ToLower(line), "private") || strings.Contains(line, "BEGIN") {
		return "sandbox installation progress"
	}
	return line
}

// Install accepts a new request only when the pair is not already Installed.
// A failed/interrupt-recovery row may be retried: the playbook is idempotent
// and the final SSH proof makes a replay of previously-applied remote work
// succeed without changing an already-correct account or key.
func (s *Service) Install(ctx context.Context, ref, hostRef string) (*Operation, error) {
	if s.hosts == nil {
		return nil, errors.New("sandbox installation is unavailable")
	}
	h, err := s.hosts.Host(hostRef)
	if err != nil {
		return nil, errors.New("host not found")
	}
	if h.EnrollmentID != "" {
		return nil, operations.ErrNotSetUp
	}
	if h.Platform != "ubuntu/x86_64" {
		return nil, fmt.Errorf("unsupported platform found %s; supported platforms: ubuntu/x86_64", h.Platform)
	}
	if h.Readiness != "ready" {
		return nil, fmt.Errorf("host %s is not ready", h.Name)
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if err = lockHostAdmission(ctx, tx, h.ID, false); err != nil {
		return nil, err
	}

	var name, identifier, user, public string
	var encrypted []byte
	var maximum int
	var deleting bool
	err = tx.QueryRow(ctx, `SELECT name,identifier,user_name,public_key,private_key_ciphertext,max_install_count,deleting FROM sandboxes WHERE name=$1 OR identifier=$1 FOR UPDATE`, ref).Scan(&name, &identifier, &user, &public, &encrypted, &maximum, &deleting)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errors.New("sandbox not found")
		}
		return nil, err
	}
	if deleting {
		return nil, errors.New("sandbox deletion is already running")
	}
	_, err = admitInstall(ctx, tx, name, h.ID, maximum)
	if err != nil {
		return nil, err
	}
	agents, err := readPlan(ctx, tx, identifier)
	if err != nil {
		return nil, err
	}
	probeCtx, cancelProbe := context.WithTimeout(ctx, 10*time.Second)
	_, err = operations.ObservedPlatform(probeCtx, *h)
	cancelProbe()
	if err != nil {
		return nil, err
	}
	id, err := installationID()
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	o := &Operation{ID: id, Sandbox: name, SandboxIdentifier: identifier, Host: h.ID, Type: "install", Status: "running", StartedAt: now.Format(time.RFC3339Nano), Lines: []string{"sandbox install started", "connecting with host key"}}
	_, err = tx.Exec(ctx, `INSERT INTO sandbox_hosts(sandbox_name,host_name,state,key_fingerprint,reason) SELECT name,$2,'installing',key_fingerprint,'' FROM sandboxes WHERE name=$1 ON CONFLICT(sandbox_name,host_name) DO UPDATE SET state='installing',reason='',warning=''`, name, h.ID)
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO sandbox_operations(id,sandbox_name,host_name,operation_type,status,started_at,key_fingerprint,key_pending)
        SELECT $1,name,$3,'install','running',$4,key_fingerprint,true FROM sandboxes WHERE name=$2`, id, name, h.ID, now)
	if err != nil {
		return nil, err
	}
	for _, line := range o.Lines {
		if _, err = tx.Exec(ctx, `INSERT INTO sandbox_operation_logs(operation_id,line) VALUES($1,$2)`, id, line); err != nil {
			return nil, err
		}
		if _, err = tx.Exec(ctx, `INSERT INTO sandbox_logs(sandbox_name,host_name,line) VALUES($1,$2,$3)`, name, h.ID, line); err != nil {
			return nil, err
		}
	}
	if err = activity.Write(ctx, tx, operationRecord(identifier, name, "install", id, h.ID, h.Name)); err != nil {
		return nil, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	go s.runInstall(id, identifier, user, public, encrypted, *h, agents)
	return o, nil
}

// A first install downloads each agent's program from the package registry.
const applyTimeout = 10 * time.Minute

func (s *Service) runInstall(id, identifier, user, public string, encrypted []byte, host operations.Host, agents plan) {
	ctx, cancel := context.WithTimeout(context.Background(), applyTimeout)
	defer cancel()
	s.log(id, "running shipped ubuntu/x86_64 sandbox install playbook")
	err := s.installPlaybook(ctx, host, user, public, identifier, s.progress(id))
	if err == nil {
		s.step(id, "verifying sandbox connection with sandbox key")
		err = s.verifySandbox(ctx, host, user, encrypted)
	}
	var unanswered []string
	if err == nil {
		unanswered, err = s.applyAgents(ctx, id, host, user, encrypted, agents)
	}
	s.conclude(id, err, agents, unanswered...)
}

// conclude records how an install or sync ended, against what it applied.
func (s *Service) conclude(id string, err error, agents plan, unanswered ...string) {
	if err != nil {
		s.finish(id, "failed", err.Error(), nil)
		return
	}
	s.finish(id, "succeeded", "", agents, unanswered...)
}

func (s *Service) installPlaybook(ctx context.Context, h operations.Host, user, public, identifier string, report func(string)) error {
	if h.User == "" || h.IdentityPath == "" || h.KnownHostsPath == "" || h.Port < 1 {
		return errors.New("host connection is not enrolled")
	}
	target := operations.HostOf(h.Address)
	if target == "" {
		target = h.ID
	}
	// Refuse a foreign account before the playbook can mutate anything. The
	// only reusable account is one carrying our identifier marker from a prior
	// interrupted accepted operation. Read the complete passwd entry once: an
	// empty GECOS field is still an existing foreign account, not a missing one.
	entry, err := exec.CommandContext(ctx, "ssh", "-i", h.IdentityPath, "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none", "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile="+h.KnownHostsPath, "-p", fmt.Sprint(h.Port), h.User+"@"+target, "getent passwd "+user).Output()
	if err != nil {
		var exitErr *exec.ExitError
		if !errors.As(err, &exitErr) || exitErr.ExitCode() != 2 {
			return errors.New("sandbox account check failed")
		}
	} else {
		fields := strings.Split(strings.TrimSpace(string(entry)), ":")
		if len(fields) < 5 {
			return errors.New("sandbox account check failed")
		}
		if fields[4] != "clawrium-sandbox-"+identifier {
			return errors.New("sandbox user already exists")
		}
	}
	dir, e := os.MkdirTemp("", "clawrium-sandbox-install-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(dir)
	playbook := filepath.Join(dir, "install.yml")
	if e = os.WriteFile(playbook, []byte(installPlaybook), 0600); e != nil {
		return e
	}
	vars := filepath.Join(dir, "vars.json")
	encoded, e := json.Marshal(map[string]any{"ansible_port": h.Port, "sandbox_user": user, "sandbox_identifier": identifier, "sandbox_public_key": public})
	if e != nil || os.WriteFile(vars, encoded, 0600) != nil {
		return errors.New("sandbox install preparation failed")
	}
	args := []string{"-i", target + ",", "-u", h.User, "--private-key", h.IdentityPath, "--extra-vars", "@" + vars, "--ssh-common-args=-o UserKnownHostsFile=" + h.KnownHostsPath + " -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o IdentityAgent=none", playbook}
	cmd := exec.CommandContext(ctx, "ansible-playbook", args...)
	if e = operations.RunPlaybook(cmd, report); e != nil {
		return errors.New("sandbox user could not be provisioned")
	}
	return nil
}

func (s *Service) verifySandbox(ctx context.Context, h operations.Host, user string, encrypted []byte) error {
	client, e := s.sandboxClient(ctx, h, user, encrypted)
	if e != nil {
		return e
	}
	defer client.Close()
	session, e := client.NewSession()
	if e != nil {
		return errors.New("sandbox connection verification failed")
	}
	defer session.Close()
	if e = session.Run("id -un"); e != nil {
		return errors.New("sandbox connection verification failed")
	}
	return nil
}

// sandboxClient pins the private material in memory only. Sync must never
// materialize a sandbox key into a reusable file or command argument.
func (s *Service) sandboxClient(ctx context.Context, h operations.Host, user string, encrypted []byte) (*ssh.Client, error) {
	client, _, err := s.sandboxConn(ctx, h, user, encrypted)
	return client, err
}

func sandboxAddress(h operations.Host) string {
	target := operations.HostOf(h.Address)
	if target == "" {
		target = h.ID
	}
	return net.JoinHostPort(target, fmt.Sprint(h.Port))
}

// sandboxConn also returns the network connection, which carries the deadline.
func (s *Service) sandboxConn(ctx context.Context, h operations.Host, user string, encrypted []byte) (*ssh.Client, net.Conn, error) {
	plain, e := decrypt(s.key, encrypted)
	if e != nil {
		return nil, nil, errors.New("sandbox key could not be read")
	}
	defer clear(plain)
	raw, e := base64.StdEncoding.DecodeString(string(plain))
	if e != nil || len(raw) != ed25519.PrivateKeySize {
		return nil, nil, errors.New("sandbox key is invalid")
	}
	defer clear(raw)
	signer, e := ssh.NewSignerFromKey(ed25519.PrivateKey(raw))
	if e != nil {
		return nil, nil, errors.New("sandbox key is invalid")
	}
	callback, e := knownhosts.New(h.KnownHostsPath)
	if e != nil {
		return nil, nil, errors.New("host identity verification is unavailable")
	}
	target := sandboxAddress(h)
	dialer := net.Dialer{}
	conn, e := dialer.DialContext(ctx, "tcp", target)
	if e != nil {
		return nil, nil, errSandboxConnection
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	c, chans, reqs, e := ssh.NewClientConn(conn, target, &ssh.ClientConfig{User: user, Auth: []ssh.AuthMethod{ssh.PublicKeys(signer)}, HostKeyCallback: callback, Timeout: 20 * time.Second})
	if e != nil {
		_ = conn.Close()
		var mismatch *knownhosts.KeyError
		var revoked *knownhosts.RevokedError
		if errors.As(e, &mismatch) || errors.As(e, &revoked) {
			return nil, nil, errors.New("SSH host identity verification failed")
		}
		return nil, nil, errSandboxConnection
	}
	return ssh.NewClient(c, chans, reqs), conn, nil
}

func (s *Service) log(id, line string) { s.record(id, line, "") }

// step starts a real step: the one before it succeeded, and this one runs until
// the next starts or the operation ends.
func (s *Service) step(id, line string) {
	s.settle(id, operations.StepSucceeded, "")
	s.record(id, line, operations.StepRunning)
}

func (s *Service) settle(id, result, detail string) {
	_, _ = s.DB.Exec(context.Background(), `UPDATE sandbox_operation_logs SET result=$2,detail=$3 WHERE operation_id=$1 AND result='running'`, id, result, installSafe(detail))
}

func (s *Service) progress(id string) func(string) {
	return func(line string) {
		operations.ReadProgress(line,
			func(step string) { s.step(id, step) },
			func(result, detail string) { s.settle(id, result, detail) },
			func(text string) { s.log(id, text) })
	}
}

func (s *Service) record(id, line, result string) {
	line = installSafe(line)
	_, _ = s.DB.Exec(context.Background(), `INSERT INTO sandbox_operation_logs(operation_id,line,result) VALUES($1,$2,$3)`, id, line, result)
	_, _ = s.DB.Exec(context.Background(), `INSERT INTO sandbox_logs(sandbox_name,host_name,line) SELECT sandbox_name,host_name,$2 FROM sandbox_operations WHERE id=$1`, id, line)
}

// Commit the terminal log, the observed key and the pair state together.
// Lock the sandbox first, like admission and rotation, so that a concurrent
// rename or key replacement cannot change which generation we record.
func (s *Service) finish(id, status, reason string, applied plan, unanswered ...string) {
	ctx := context.Background()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return
	}
	defer tx.Rollback(ctx)
	var identifier, name, host, kind, verifiedFP, desiredFP string
	err = tx.QueryRow(ctx, `SELECT s.identifier,s.name,o.host_name,o.operation_type,o.key_fingerprint,s.key_fingerprint
    FROM sandbox_operations o JOIN sandboxes s ON s.name=o.sandbox_name
    WHERE o.id=$1 AND o.status='running' FOR UPDATE OF s`, id).
		Scan(&identifier, &name, &host, &kind, &verifiedFP, &desiredFP)
	if err != nil {
		return
	}
	now := time.Now().UTC()
	warning := ""
	changed := false
	if status == "succeeded" && kind != "uninstall" {
		current, err := currentPlan(ctx, tx, identifier)
		if err != nil {
			return
		}
		warning, changed = applied.warning(), current.fingerprint() != applied.fingerprint()
		if warning != "" {
			unanswered = append([]string{warning}, unanswered...)
		}
		warning = strings.Join(unanswered, "; ")
	}
	line := "sandbox " + kind + " " + status
	if warning != "" {
		line = "sandbox " + kind + " finished with a warning"
	}
	ended := operations.StepSucceeded
	if status != "succeeded" {
		ended = operations.StepFailed
	}
	if _, err = tx.Exec(ctx, `UPDATE sandbox_operation_logs SET result=$2,detail=$3 WHERE operation_id=$1 AND result='running'`, id, ended, installSafe(reason)); err != nil {
		return
	}
	if _, err = tx.Exec(ctx, `INSERT INTO sandbox_operation_logs(operation_id,line) VALUES ($1,$2)`, id, line); err != nil {
		return
	}
	if _, err = tx.Exec(ctx, `INSERT INTO sandbox_logs(sandbox_name,host_name,line) VALUES ($1,$2,$3)`, name, host, line); err != nil {
		return
	}
	if _, err = tx.Exec(ctx, `UPDATE sandbox_operations SET status=$2,reason=$3,finished_at=$4,warning=$5 WHERE id=$1`, id, status, reason, now, warning); err != nil {
		return
	}
	if status == "succeeded" {
		if kind == "uninstall" {
			if _, err = tx.Exec(ctx, `DELETE FROM sandbox_hosts WHERE sandbox_name=$1 AND host_name=$2`, name, host); err != nil {
				return
			}
		} else {
			state := "installed"
			if changed {
				state = "configured"
				reason = "the sandbox's agents or their providers changed during the operation"
			}
			if desiredFP != verifiedFP {
				state = "configured"
				reason = "sandbox key changed during operation"
			}
			if _, err = tx.Exec(ctx, `UPDATE sandbox_hosts SET state=$3,reason=$4,key_fingerprint=$5,installed_at=$6,warning=$7
        WHERE sandbox_name=$1 AND host_name=$2`, name, host, state, reason, verifiedFP, now, warning); err != nil {
				return
			}
			if _, err = tx.Exec(ctx, `UPDATE sandbox_operations SET key_pending=false WHERE sandbox_name=$1 AND host_name=$2 AND key_pending`, name, host); err != nil {
				return
			}
		}
		if _, err = tx.Exec(ctx, retireUnreferencedKeys, identifier); err != nil {
			return
		}
	} else {
		if _, err = tx.Exec(ctx, `UPDATE sandbox_hosts SET state='failed',reason=$3 WHERE sandbox_name=$1 AND host_name=$2`, name, host, reason); err != nil {
			return
		}
	}
	result, why := status, installSafe(reason)
	if status == "succeeded" {
		why = installSafe(warning)
		if warning != "" {
			result = activity.Warning
		}
	}
	if err = activity.Finish(ctx, tx, id, result, why); err != nil {
		return
	}
	_ = tx.Commit(ctx)
}

func (s *Service) InstallationLogs(ctx context.Context, ref, host string) ([]Operation, error) {
	rows, e := s.DB.Query(ctx, `SELECT o.id,o.sandbox_name,s.identifier,o.host_name,o.operation_type,o.status,o.reason,o.warning,o.started_at,o.finished_at,COALESCE(json_agg(l.line ORDER BY l.sequence) FILTER (WHERE l.sequence IS NOT NULL),'[]'::json),`+operations.SandboxEntries+` FROM sandbox_operations o JOIN sandboxes s ON s.name=o.sandbox_name LEFT JOIN sandbox_operation_logs l ON l.operation_id=o.id WHERE (s.name=$1 OR s.identifier=$1) AND ($2='' OR o.host_name=$2) GROUP BY o.id,s.identifier ORDER BY o.started_at DESC LIMIT 200`, ref, host)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []Operation{}
	for rows.Next() {
		var o Operation
		var started time.Time
		var finished *time.Time
		var lines, entries []byte
		if e = rows.Scan(&o.ID, &o.Sandbox, &o.SandboxIdentifier, &o.Host, &o.Type, &o.Status, &o.Reason, &o.Warning, &started, &finished, &lines, &entries); e != nil {
			return nil, e
		}
		o.StartedAt = started.UTC().Format(time.RFC3339Nano)
		if finished != nil {
			o.FinishedAt = finished.UTC().Format(time.RFC3339Nano)
		}
		if e = json.Unmarshal(lines, &o.Lines); e != nil {
			return nil, e
		}
		if e = json.Unmarshal(entries, &o.Entries); e != nil {
			return nil, e
		}
		o.Entries = o.Entries.Shown(o.Status, o.Reason)
		out = append(out, o)
	}
	return out, rows.Err()
}
