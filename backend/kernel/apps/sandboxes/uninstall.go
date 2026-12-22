package sandboxes

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os/exec"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
)

// Serialize admission with the host retirement transaction. A queued host
// deletion owns its confirmed inventory until it succeeds or fails.
func lockHostAdmission(ctx context.Context, tx pgx.Tx, host string, retiringHost bool) error {
	var id string
	if err := tx.QueryRow(ctx, `SELECT id FROM hosts WHERE id=$1 FOR UPDATE`, host).Scan(&id); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return errors.New("host not found")
		}
		return err
	}
	if retiringHost {
		return nil
	}
	var pending bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM host_operations
        WHERE host_id=$1 AND operation_type='delete' AND status IN ('waiting','running'))`, host).Scan(&pending); err != nil {
		return err
	}
	if pending {
		return errors.New("host deletion is already pending")
	}
	return nil
}

// Uninstall removes only an account which is proven to belong to this
// sandbox. The enrolled host account invokes the narrowly-scoped root helper;
// the sandbox credential is never read or used for removal.
func (s *Service) Uninstall(ctx context.Context, ref, hostRef string) (*Operation, error) {
	return s.uninstall(ctx, ref, hostRef, false)
}

func (s *Service) uninstall(ctx context.Context, ref, hostRef string, retiringHost bool) (*Operation, error) {
	if s.hosts == nil {
		return nil, errors.New("sandbox uninstall is unavailable")
	}
	h, err := s.hosts.Host(hostRef)
	if err != nil {
		return nil, errors.New("host not found")
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if err = lockHostAdmission(ctx, tx, h.ID, retiringHost); err != nil {
		return nil, err
	}

	var name, identifier, user string
	err = tx.QueryRow(ctx, `SELECT s.name,s.identifier,s.user_name FROM sandboxes s JOIN sandbox_hosts h ON h.sandbox_name=s.name WHERE (s.name=$1 OR s.identifier=$1) AND h.host_name=$2 FOR UPDATE OF s,h`, ref, h.ID).Scan(&name, &identifier, &user)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errors.New("sandbox is not installed on this host")
	}
	if err != nil {
		return nil, err
	}
	var running bool
	if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM sandbox_operations WHERE sandbox_name=$1 AND host_name=$2 AND status='running')`, name, h.ID).Scan(&running); err != nil {
		return nil, err
	}
	if running {
		return nil, errors.New("sandbox operation is already running on this host")
	}
	id, err := installationID()
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	o := &Operation{ID: id, Sandbox: name, SandboxIdentifier: identifier, Host: h.ID, Type: "uninstall", Status: "running", StartedAt: now.Format(time.RFC3339Nano), Lines: []string{"sandbox uninstall started", "connecting with host key"}}
	if _, err = tx.Exec(ctx, `UPDATE sandbox_hosts SET state='installing',reason='' WHERE sandbox_name=$1 AND host_name=$2`, name, h.ID); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO sandbox_operations(id,sandbox_name,host_name,operation_type,status,started_at,key_fingerprint,key_pending) VALUES($1,$2,$3,'uninstall','running',$4,'',false)`, id, name, h.ID, now); err != nil {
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
	go s.runUninstall(id, identifier, user, *h)
	return o, nil
}

func (s *Service) runUninstall(id, identifier, user string, h operations.Host) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	s.log(id, "running shipped root-owned sandbox removal helper")
	err := s.uninstallRemote(ctx, h, user, identifier)
	if err != nil {
		s.finishUninstall(id, err.Error())
		return
	}
	s.finishUninstall(id, "")
}
func (s *Service) uninstallRemote(ctx context.Context, h operations.Host, user, identifier string) error {
	if h.User == "" || h.IdentityPath == "" || h.KnownHostsPath == "" || h.Port < 1 {
		return errors.New("host connection is not enrolled")
	}
	if h.MachineIdentity == "" {
		return errors.New("host machine identity is unavailable")
	}
	target := h.Address
	if host, _, e := net.SplitHostPort(target); e == nil {
		target = host
	}
	if target == "" {
		target = h.ID
	}
	remote := "test -n " + shellArg(h.MachineIdentity) + " && test \"$(cat /etc/machine-id)\" = " + shellArg(h.MachineIdentity) + " || exit 66; exec sudo -n /usr/local/libexec/clawrium-remove-sandbox " + shellArg(user) + " " + shellArg(identifier)
	cmd := exec.CommandContext(ctx, "ssh", "-i", h.IdentityPath, "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none", "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile="+h.KnownHostsPath, "-p", fmt.Sprint(h.Port), h.User+"@"+target, remote)
	if _, e := cmd.CombinedOutput(); e != nil {
		var exit *exec.ExitError
		if errors.As(e, &exit) && exit.ExitCode() == 66 {
			return errors.New("host machine identity mismatch")
		}
		if errors.As(e, &exit) && exit.ExitCode() == 65 {
			return errors.New("sandbox ownership verification failed")
		}
		return errors.New("sandbox user could not be removed")
	}
	return nil
}
func shellArg(v string) string { return "'" + strings.ReplaceAll(v, "'", "'\\''") + "'" }
func (s *Service) finishUninstall(id, reason string) {
	ctx := context.Background()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return
	}
	defer tx.Rollback(ctx)
	var name, host string
	if err = tx.QueryRow(ctx, `SELECT sandbox_name,host_name FROM sandbox_operations WHERE id=$1 AND status='running' FOR UPDATE`, id).Scan(&name, &host); err != nil {
		return
	}
	now := time.Now().UTC()
	status := "succeeded"
	if reason != "" {
		status = "failed"
	}
	line := "sandbox uninstall " + status
	_, err = tx.Exec(ctx, `INSERT INTO sandbox_operation_logs(operation_id,line) VALUES($1,$2)`, id, line)
	if err != nil {
		return
	}
	_, err = tx.Exec(ctx, `INSERT INTO sandbox_logs(sandbox_name,host_name,line) VALUES($1,$2,$3)`, name, host, line)
	if err != nil {
		return
	}
	_, err = tx.Exec(ctx, `UPDATE sandbox_operations SET status=$2,reason=$3,finished_at=$4 WHERE id=$1`, id, status, reason, now)
	if err != nil {
		return
	}
	if status == "succeeded" {
		_, err = tx.Exec(ctx, `DELETE FROM sandbox_hosts WHERE sandbox_name=$1 AND host_name=$2`, name, host)
	} else {
		_, err = tx.Exec(ctx, `UPDATE sandbox_hosts SET state='failed',reason=$3 WHERE sandbox_name=$1 AND host_name=$2`, name, host, reason)
	}
	if err == nil {
		_ = tx.Commit(ctx)
	}
}

// Delete validates the operator's displayed inventory under a sandbox row lock
// and removes every remote account before the catalogue row (and encrypted key)
// can be cascaded away.
func (s *Service) Delete(ctx context.Context, ref, confirmation string, requested []string) (string, error) {
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)
	var name, identifier string
	var deleting bool
	if err := tx.QueryRow(ctx, `SELECT name,identifier,deleting FROM sandboxes WHERE name=$1 OR identifier=$1 FOR UPDATE`, ref).Scan(&name, &identifier, &deleting); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", errors.New("sandbox not found")
		}
		return "", err
	}
	if deleting {
		return "", errors.New("sandbox deletion is already running")
	}
	if confirmation != name {
		return "", errors.New("sandbox delete confirmation must match the sandbox name")
	}
	rows, err := tx.Query(ctx, `SELECT host_name FROM sandbox_hosts WHERE sandbox_name=$1 ORDER BY host_name`, name)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	actual := []string{}
	for rows.Next() {
		var h string
		if err = rows.Scan(&h); err != nil {
			return "", err
		}
		actual = append(actual, h)
	}
	if err = rows.Err(); err != nil {
		return "", err
	}
	if len(actual) != len(requested) {
		return "", fmt.Errorf("sandbox host inventory changed; confirm current hosts: %s", strings.Join(actual, ", "))
	}
	for i := range actual {
		if actual[i] != requested[i] {
			return "", fmt.Errorf("sandbox host inventory changed; confirm current hosts: %s", strings.Join(actual, ", "))
		}
	}
	var active bool
	if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM sandbox_operations WHERE sandbox_name=$1 AND status='running')`, name).Scan(&active); err != nil {
		return "", err
	}
	if active {
		return "", errors.New("sandbox operation is already running")
	}
	if _, err = tx.Exec(ctx, `UPDATE sandboxes SET deleting=true WHERE identifier=$1`, identifier); err != nil {
		return "", err
	}
	if err = tx.Commit(ctx); err != nil {
		return "", err
	}
	deleted := false
	defer func() {
		if !deleted {
			_, _ = s.DB.Exec(context.Background(), `UPDATE sandboxes SET deleting=false WHERE identifier=$1`, identifier)
		}
	}()
	for _, h := range actual {
		o, e := s.Uninstall(ctx, identifier, h)
		if e != nil {
			return "", fmt.Errorf("uninstall %s: %w", h, e)
		}
		deadline := time.Now().Add(95 * time.Second)
		for {
			var status, reason string
			e = s.DB.QueryRow(ctx, `SELECT status,reason FROM sandbox_operations WHERE id=$1`, o.ID).Scan(&status, &reason)
			if e != nil {
				return "", e
			}
			if status == "succeeded" {
				break
			}
			if status == "failed" {
				return "", fmt.Errorf("uninstall %s failed: %s", h, reason)
			}
			if time.Now().After(deadline) {
				return "", fmt.Errorf("uninstall %s failed: timed out", h)
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	finalTx, err := s.DB.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer finalTx.Rollback(ctx)
	var remaining int
	if err = finalTx.QueryRow(ctx, `SELECT count(*) FROM sandbox_hosts WHERE sandbox_name=(SELECT name FROM sandboxes WHERE identifier=$1 AND deleting=true FOR UPDATE)`, identifier).Scan(&remaining); err != nil {
		return "", err
	}
	if remaining != 0 {
		return "", errors.New("sandbox host inventory changed during deletion")
	}
	result, err := finalTx.Exec(ctx, `DELETE FROM sandboxes WHERE identifier=$1 AND deleting=true`, identifier)
	if err != nil {
		return "", err
	}
	if result.RowsAffected() != 1 {
		return "", errors.New("sandbox not found")
	}
	if err = finalTx.Commit(ctx); err != nil {
		return "", err
	}
	deleted = true
	return name, nil
}

// RemoveHost is the host-retirement integration point. Forced retirement only
// removes Clawrium's association records; it never claims remote cleanup.
func (s *Service) RemoveHost(ctx context.Context, host string) error {
	rows, err := s.DB.Query(ctx, `SELECT s.identifier FROM sandbox_hosts h JOIN sandboxes s ON s.name=h.sandbox_name WHERE h.host_name=$1 ORDER BY s.identifier`, host)
	if err != nil {
		return err
	}
	defer rows.Close()
	refs := []string{}
	for rows.Next() {
		var ref string
		if err = rows.Scan(&ref); err != nil {
			return err
		}
		refs = append(refs, ref)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for _, ref := range refs {
		o, e := s.uninstall(ctx, ref, host, true)
		if e != nil {
			return fmt.Errorf("uninstall %s: %w", ref, e)
		}
		deadline := time.Now().Add(95 * time.Second)
		for {
			var status, reason string
			e = s.DB.QueryRow(ctx, `SELECT status,reason FROM sandbox_operations WHERE id=$1`, o.ID).Scan(&status, &reason)
			if e != nil {
				return e
			}
			if status == "succeeded" {
				break
			}
			if status == "failed" {
				return fmt.Errorf("uninstall %s failed: %s", ref, reason)
			}
			if time.Now().After(deadline) {
				return fmt.Errorf("uninstall %s timed out", ref)
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	return nil
}
