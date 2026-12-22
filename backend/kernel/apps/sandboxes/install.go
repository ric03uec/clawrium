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
	var name, identifier, user, public string
	var encrypted []byte
	var maximum int
	err = tx.QueryRow(ctx, `SELECT name,identifier,user_name,public_key,private_key_ciphertext,max_install_count FROM sandboxes WHERE name=$1 OR identifier=$1 FOR UPDATE`, ref).Scan(&name, &identifier, &user, &public, &encrypted, &maximum)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errors.New("sandbox not found")
		}
		return nil, err
	}
	_, err = admitInstall(ctx, tx, name, h.ID, maximum)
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
	o := &Operation{ID: id, Sandbox: name, Host: h.ID, Type: "install", Status: "running", StartedAt: now.Format(time.RFC3339Nano), Lines: []string{"sandbox install started", "connecting with host key"}}
	_, err = tx.Exec(ctx, `INSERT INTO sandbox_hosts(sandbox_name,host_name,state,key_fingerprint,reason) SELECT name,$2,'installing',key_fingerprint,'' FROM sandboxes WHERE name=$1 ON CONFLICT(sandbox_name,host_name) DO UPDATE SET state='installing',reason=''`, name, h.ID)
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO sandbox_operations(id,sandbox_name,host_name,operation_type,status,started_at,key_fingerprint)
        SELECT $1,name,$3,'install','running',$4,key_fingerprint FROM sandboxes WHERE name=$2`, id, name, h.ID, now)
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
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	go s.runInstall(id, name, identifier, user, public, encrypted, *h)
	return o, nil
}

func (s *Service) runInstall(id, name, identifier, user, public string, encrypted []byte, host operations.Host) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	s.log(id, name, host.ID, "running shipped ubuntu/x86_64 sandbox install playbook")
	err := s.installPlaybook(ctx, host, user, public, identifier)
	if err == nil {
		s.log(id, name, host.ID, "verifying sandbox connection with sandbox key")
		err = s.verifySandbox(ctx, host, user, encrypted)
	}
	if err != nil {
		s.finish(id, name, host.ID, "failed", err.Error())
		return
	}
	s.finish(id, name, host.ID, "succeeded", "")
}

// Sync re-applies one sandbox generation to one existing host.  Unlike
// install it deliberately never uses the enrolled host identity: the account
// is reached using the generation recorded for that host, which is either the
// current sandbox key or a retained key awaiting rotation.
func (s *Service) Sync(ctx context.Context, ref, hostRef string) (*Operation, error) {
	if s.hosts == nil {
		return nil, errors.New("sandbox synchronization is unavailable")
	}
	h, err := s.hosts.Host(hostRef)
	if err != nil {
		return nil, errors.New("host not found")
	}
	if h.Readiness != "ready" {
		return nil, fmt.Errorf("host %s is not ready", h.Name)
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	var name, identifier, user, public, currentFP, hostFP, state string
	previousPublic := public
	var currentCipher, connectCipher []byte
	err = tx.QueryRow(ctx, `SELECT s.name,s.identifier,s.user_name,s.public_key,s.key_fingerprint,s.private_key_ciphertext,h.key_fingerprint,h.state FROM sandboxes s JOIN sandbox_hosts h ON h.sandbox_name=s.name WHERE (s.name=$1 OR s.identifier=$1) AND h.host_name=$2 FOR UPDATE`, ref, h.ID).Scan(&name, &identifier, &user, &public, &currentFP, &currentCipher, &hostFP, &state)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errors.New("sandbox is not installed on this host")
		}
		return nil, err
	}
	if state == "installing" {
		return nil, errors.New("sandbox operation is already running")
	}
	connectCipher = currentCipher
	if hostFP != currentFP {
		if err = tx.QueryRow(ctx, `SELECT private_key_ciphertext,public_key FROM sandbox_retired_keys WHERE sandbox_identifier=$1 AND key_fingerprint=$2`, identifier, hostFP).Scan(&connectCipher, &previousPublic); err != nil {
			return nil, errors.New("sandbox can no longer be reached on this host with its own key; install it again to recover")
		}
	} else {
		previousPublic = public
	}
	id, err := installationID()
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	o := &Operation{ID: id, Sandbox: name, Host: h.ID, Type: "sync", Status: "running", StartedAt: now.Format(time.RFC3339Nano), Lines: []string{"sandbox sync started", "connecting with sandbox key"}}
	if _, err = tx.Exec(ctx, `UPDATE sandbox_hosts SET state='installing',reason='' WHERE sandbox_name=$1 AND host_name=$2`, name, h.ID); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO sandbox_operations(id,sandbox_name,host_name,operation_type,status,started_at,key_fingerprint) VALUES($1,$2,$3,'sync','running',$4,$5)`, id, name, h.ID, now, currentFP); err != nil {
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
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	go s.runSync(id, name, user, public, previousPublic, currentFP, hostFP, connectCipher, currentCipher, *h)
	return o, nil
}

func (s *Service) runSync(id, name, user, public, previousPublic, targetFP, previousFP string, connectCipher, currentCipher []byte, host operations.Host) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	s.log(id, name, host.ID, "re-applying sandbox key with sandbox identity")
	err := s.applySandboxKey(ctx, host, user, connectCipher, public, previousPublic)
	// An interruption can happen after the remote key replacement but before
	// the association advances. In that case the current credential proves the
	// remote state and completes the idempotent retry.
	if err != nil && previousFP != targetFP {
		err = s.applySandboxKey(ctx, host, user, currentCipher, public, previousPublic)
	}
	if err == nil {
		s.log(id, name, host.ID, "verifying sandbox connection with current key")
		err = s.verifySandbox(ctx, host, user, currentCipher)
	}
	if err != nil {
		s.finishSync(id, name, host.ID, targetFP, "failed", err.Error())
		return
	}
	s.finishSync(id, name, host.ID, targetFP, "succeeded", "")
}

func (s *Service) applySandboxKey(ctx context.Context, h operations.Host, user string, encrypted []byte, public, previousPublic string) error {
	client, e := s.sandboxClient(ctx, h, user, encrypted)
	if e != nil {
		if errors.Is(e, errSandboxConnection) {
			return errors.New("sandbox can no longer be reached on this host with its own key; install it again to recover")
		}
		return e
	}
	defer client.Close()
	session, e := client.NewSession()
	if e != nil {
		return errors.New("sandbox connection verification failed")
	}
	defer session.Close()
	// Do not rewrite an unchanged file: that preserves both inode and mtime.
	// A rotated managed key is removed exactly, while all unrelated keys remain.
	command := "mkdir -p ~/.ssh && chmod 700 ~/.ssh && if grep -qxF " + shellQuote(public) + " ~/.ssh/authorized_keys 2>/dev/null; then :; else { grep -vxF " + shellQuote(previousPublic) + " ~/.ssh/authorized_keys 2>/dev/null || true; printf '%s\\n' " + shellQuote(public) + "; } > ~/.ssh/authorized_keys.clawrium && mv ~/.ssh/authorized_keys.clawrium ~/.ssh/authorized_keys; fi && chmod 600 ~/.ssh/authorized_keys"
	if e = session.Run(command); e != nil {
		return errors.New("sandbox can no longer be reached on this host with its own key")
	}
	return nil
}
func shellQuote(v string) string { return "'" + strings.ReplaceAll(v, "'", "'\\''") + "'" }

func (s *Service) finishSync(id, name, host, targetFP, status, reason string) {
	now := time.Now().UTC()
	tx, err := s.DB.Begin(context.Background())
	if err != nil {
		return
	}
	defer tx.Rollback(context.Background())
	line := "sandbox sync failed"
	if status == "succeeded" {
		line = "sandbox sync succeeded"
	}
	if _, err = tx.Exec(context.Background(), `INSERT INTO sandbox_operation_logs(operation_id,line) VALUES($1,$2)`, id, line); err != nil {
		return
	}
	if _, err = tx.Exec(context.Background(), `INSERT INTO sandbox_logs(sandbox_name,host_name,line) SELECT sandbox_name,host_name,$2 FROM sandbox_operations WHERE id=$1`, id, line); err != nil {
		return
	}
	if _, err = tx.Exec(context.Background(), `UPDATE sandbox_operations SET status=$2,reason=$3,finished_at=$4 WHERE id=$1`, id, status, reason, now); err != nil {
		return
	}
	if status == "succeeded" {
		_, err = tx.Exec(context.Background(), `UPDATE sandbox_hosts h SET state=CASE WHEN s.key_fingerprint=o.key_fingerprint THEN 'installed' ELSE 'configured' END,key_fingerprint=o.key_fingerprint,reason=CASE WHEN s.key_fingerprint=o.key_fingerprint THEN '' ELSE 'sandbox key changed during synchronization' END,installed_at=CASE WHEN s.key_fingerprint=o.key_fingerprint THEN $2 ELSE h.installed_at END FROM sandbox_operations o JOIN sandboxes s ON s.name=o.sandbox_name WHERE o.id=$1 AND h.sandbox_name=o.sandbox_name AND h.host_name=o.host_name`, id, now)
		if err == nil {
			_, err = tx.Exec(context.Background(), `DELETE FROM sandbox_retired_keys r WHERE r.sandbox_identifier=(SELECT s.identifier FROM sandbox_operations o JOIN sandboxes s ON s.name=o.sandbox_name WHERE o.id=$1) AND NOT EXISTS (SELECT 1 FROM sandbox_hosts h JOIN sandbox_operations o ON o.id=$1 WHERE h.sandbox_name=o.sandbox_name AND h.key_fingerprint=r.key_fingerprint)`, id)
		}
	} else {
		_, err = tx.Exec(context.Background(), `UPDATE sandbox_hosts h SET state='failed',reason=$2 FROM sandbox_operations o WHERE o.id=$1 AND h.sandbox_name=o.sandbox_name AND h.host_name=o.host_name`, id, reason)
	}
	if err == nil {
		_ = tx.Commit(context.Background())
	}
}

func (s *Service) installPlaybook(ctx context.Context, h operations.Host, user, public, identifier string) error {
	if h.User == "" || h.IdentityPath == "" || h.KnownHostsPath == "" || h.Port < 1 {
		return errors.New("host connection is not enrolled")
	}
	target := h.Address
	if x, _, e := net.SplitHostPort(target); e == nil {
		target = x
	}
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
	if e = cmd.Run(); e != nil {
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
	plain, e := decrypt(s.key, encrypted)
	if e != nil {
		return nil, errors.New("sandbox key could not be read")
	}
	defer clear(plain)
	raw, e := base64.StdEncoding.DecodeString(string(plain))
	if e != nil || len(raw) != ed25519.PrivateKeySize {
		return nil, errors.New("sandbox key is invalid")
	}
	signer, e := ssh.NewSignerFromKey(ed25519.PrivateKey(raw))
	if e != nil {
		return nil, errors.New("sandbox key is invalid")
	}
	callback, e := knownhosts.New(h.KnownHostsPath)
	if e != nil {
		return nil, errors.New("host identity verification is unavailable")
	}
	target := h.Address
	if target == "" {
		target = net.JoinHostPort(h.ID, fmt.Sprint(h.Port))
	}
	if _, _, e = net.SplitHostPort(target); e != nil {
		target = net.JoinHostPort(target, fmt.Sprint(h.Port))
	}
	dialer := net.Dialer{}
	conn, e := dialer.DialContext(ctx, "tcp", target)
	if e != nil {
		return nil, errSandboxConnection
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	c, chans, reqs, e := ssh.NewClientConn(conn, target, &ssh.ClientConfig{User: user, Auth: []ssh.AuthMethod{ssh.PublicKeys(signer)}, HostKeyCallback: callback, Timeout: 20 * time.Second})
	if e != nil {
		_ = conn.Close()
		return nil, errSandboxConnection
	}
	return ssh.NewClient(c, chans, reqs), nil
}

func (s *Service) log(id, name, host, line string) {
	line = installSafe(line)
	_, _ = s.DB.Exec(context.Background(), `INSERT INTO sandbox_operation_logs(operation_id,line) VALUES($1,$2)`, id, line)
	_, _ = s.DB.Exec(context.Background(), `INSERT INTO sandbox_logs(sandbox_name,host_name,line) SELECT sandbox_name,host_name,$2 FROM sandbox_operations WHERE id=$1`, id, line)
}
func (s *Service) finish(id, name, host, status, reason string) {
	now := time.Now().UTC()
	tx, err := s.DB.Begin(context.Background())
	if err != nil {
		return
	}
	defer tx.Rollback(context.Background())
	line := "sandbox install failed"
	if status == "succeeded" {
		line = "sandbox install succeeded"
	}
	if _, err = tx.Exec(context.Background(), `INSERT INTO sandbox_operation_logs(operation_id,line) VALUES($1,$2)`, id, line); err != nil {
		return
	}
	if _, err = tx.Exec(context.Background(), `INSERT INTO sandbox_logs(sandbox_name,host_name,line) SELECT sandbox_name,host_name,$2 FROM sandbox_operations WHERE id=$1`, id, line); err != nil {
		return
	}
	if _, err = tx.Exec(context.Background(), `UPDATE sandbox_operations SET status=$2,reason=$3,finished_at=$4 WHERE id=$1`, id, status, reason, now); err != nil {
		return
	}
	if status == "succeeded" {
		// A key rotation may race a running install. It must not be overwritten
		// as Installed with an obsolete verified key; leave it Configured for the
		// new generation while retaining the single host reservation.
		_, err = tx.Exec(context.Background(), `UPDATE sandbox_hosts h
            SET key_fingerprint=o.key_fingerprint, installed_at=$2,
                state=CASE WHEN o.key_fingerprint=s.key_fingerprint THEN 'installed' ELSE 'configured' END,
                reason=CASE WHEN o.key_fingerprint=s.key_fingerprint THEN '' ELSE 'sandbox key changed during installation' END
            FROM sandbox_operations o JOIN sandboxes s ON s.name=o.sandbox_name
            WHERE o.id=$1 AND h.sandbox_name=o.sandbox_name AND h.host_name=o.host_name`, id, now)
	} else {
		_, err = tx.Exec(context.Background(), `UPDATE sandbox_hosts h SET state='failed',reason=$2 FROM sandbox_operations o WHERE o.id=$1 AND h.sandbox_name=o.sandbox_name AND h.host_name=o.host_name`, id, reason)
	}
	if err == nil {
		_ = tx.Commit(context.Background())
	}
}

func (s *Service) InstallationLogs(ctx context.Context, ref, host string) ([]Operation, error) {
	rows, e := s.DB.Query(ctx, `SELECT o.id,o.sandbox_name,o.host_name,o.operation_type,o.status,o.reason,o.started_at,o.finished_at,COALESCE(json_agg(l.line ORDER BY l.sequence) FILTER (WHERE l.sequence IS NOT NULL),'[]'::json) FROM sandbox_operations o JOIN sandboxes s ON s.name=o.sandbox_name LEFT JOIN sandbox_operation_logs l ON l.operation_id=o.id WHERE (s.name=$1 OR s.identifier=$1) AND ($2='' OR o.host_name=$2) GROUP BY o.id ORDER BY o.started_at DESC LIMIT 200`, ref, host)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []Operation{}
	for rows.Next() {
		var o Operation
		var started time.Time
		var finished *time.Time
		var lines []byte
		if e = rows.Scan(&o.ID, &o.Sandbox, &o.Host, &o.Type, &o.Status, &o.Reason, &started, &finished, &lines); e != nil {
			return nil, e
		}
		o.StartedAt = started.UTC().Format(time.RFC3339Nano)
		if finished != nil {
			o.FinishedAt = finished.UTC().Format(time.RFC3339Nano)
		}
		if e = json.Unmarshal(lines, &o.Lines); e != nil {
			return nil, e
		}
		out = append(out, o)
	}
	return out, rows.Err()
}
