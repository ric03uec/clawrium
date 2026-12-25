package sandboxes

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"os/exec"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
	"github.com/ric03uec/clawrium/backend/kernel/system/printable"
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
	if h.EnrollmentID != "" {
		return nil, operations.ErrNotSetUp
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
	if _, err = tx.Exec(ctx, `UPDATE sandbox_hosts SET state='installing',reason='',warning='' WHERE sandbox_name=$1 AND host_name=$2`, name, h.ID); err != nil {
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
	if err = activity.Write(ctx, tx, operationRecord(identifier, name, "uninstall", id, h.ID, h.Name)); err != nil {
		return nil, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	// An open shell would keep the account busy.
	s.terminals.end(identifier, h.ID)
	go s.runUninstall(id, identifier, user, *h)
	return o, nil
}

func (s *Service) runUninstall(id, identifier, user string, h operations.Host) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	if rows, err := s.DB.Query(ctx, `SELECT name FROM agents WHERE sandbox_identifier=$1 ORDER BY name`, identifier); err == nil {
		if names, err := pgx.CollectRows(rows, pgx.RowTo[string]); err == nil {
			for _, name := range names {
				s.log(id, "agent "+printable.Text(name)+": removing it and its credentials with the sandbox's user space")
			}
		}
	}
	s.step(id, "running shipped root-owned sandbox removal helper")
	err := s.uninstallRemote(ctx, h, user, identifier)
	if err != nil {
		s.finish(id, "failed", err.Error(), nil)
		return
	}
	s.finish(id, "succeeded", "", nil)
}
func (s *Service) uninstallRemote(ctx context.Context, h operations.Host, user, identifier string) error {
	if h.User == "" || h.IdentityPath == "" || h.KnownHostsPath == "" || h.Port < 1 {
		return errors.New("host connection is not enrolled")
	}
	if h.MachineIdentity == "" {
		return errors.New("host machine identity is unavailable")
	}
	target := operations.HostOf(h.Address)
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

// waitForUninstall follows exactly the child operation accepted by this delete.
func (s *Service) waitForUninstall(ctx context.Context, id string) error {
	ctx, cancel := context.WithTimeout(ctx, 95*time.Second)
	defer cancel()
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for {
		var status, reason string
		if err := s.DB.QueryRow(ctx, `SELECT status,reason FROM sandbox_operations WHERE id=$1`, id).Scan(&status, &reason); err != nil {
			return err
		}
		switch status {
		case "succeeded":
			return nil
		case "failed":
			return errors.New(reason)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

// Delete validates the operator's displayed hosts and agents under a sandbox
// row lock and removes every remote account before the catalogue row (and its
// agents and encrypted key) can be cascaded away.
func (s *Service) Delete(ctx context.Context, ref, confirmation string, requested, requestedAgents []string) (_ string, failure error) {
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
	// No agent can be added or renamed while the sandbox row is held.
	agentRows, err := tx.Query(ctx, `SELECT name FROM agents WHERE sandbox_identifier=$1`, identifier)
	if err != nil {
		return "", err
	}
	agents, err := pgx.CollectRows(agentRows, pgx.RowTo[string])
	if err != nil {
		return "", err
	}
	slices.Sort(agents)
	slices.Sort(requestedAgents)
	if !slices.Equal(agents, requestedAgents) {
		return "", fmt.Errorf("sandbox agent inventory changed; confirm current agents: %s", cmp.Or(printable.Text(strings.Join(agents, ", ")), "none"))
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
	started := sandboxRecord(identifier, name, activity.Delete)
	started.Status = activity.Running
	if err = activity.Write(ctx, tx, started); err != nil {
		return "", err
	}
	if err = tx.Commit(ctx); err != nil {
		return "", err
	}
	deleted := false
	defer func() {
		if deleted {
			return
		}
		ctx := context.Background()
		reason := "sandbox deletion failed"
		if failure != nil {
			reason = installSafe(failure.Error())
		}
		if err := activity.In(ctx, s.DB, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `UPDATE sandboxes SET deleting=false WHERE identifier=$1`, identifier); err != nil {
				return err
			}
			return activity.End(ctx, tx, activity.Sandbox, identifier, activity.Delete, activity.Failed, reason)
		}); err != nil {
			failure = errors.Join(failure, err)
		}
	}()
	for _, h := range actual {
		o, e := s.Uninstall(ctx, identifier, h)
		if e != nil {
			return "", fmt.Errorf("uninstall %s: %w", h, e)
		}
		if e = s.waitForUninstall(ctx, o.ID); e != nil {
			return "", fmt.Errorf("uninstall %s failed: %w", h, e)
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
	// The agents go with the sandbox, so each is recorded as deleted.
	gone, err := finalTx.Query(ctx, `SELECT identifier,name FROM agents WHERE sandbox_identifier=$1 ORDER BY name`, identifier)
	if err != nil {
		return "", err
	}
	var records []activity.Record
	var agentID, agentName string
	if _, err = pgx.ForEachRow(gone, []any{&agentID, &agentName}, func() error {
		records = append(records, activity.Record{Kind: activity.Agent, Object: agentID, Name: agentName, Action: activity.Delete})
		return nil
	}); err != nil {
		return "", err
	}
	result, err := finalTx.Exec(ctx, `DELETE FROM sandboxes WHERE identifier=$1 AND deleting=true`, identifier)
	if err != nil {
		return "", err
	}
	if result.RowsAffected() != 1 {
		return "", errors.New("sandbox not found")
	}
	if err = activity.Write(ctx, finalTx, records...); err != nil {
		return "", err
	}
	for _, record := range records {
		if err = activity.Forget(ctx, finalTx, activity.Agent, record.Object); err != nil {
			return "", err
		}
	}
	if err = activity.End(ctx, finalTx, activity.Sandbox, identifier, activity.Delete, activity.Succeeded, ""); err != nil {
		return "", err
	}
	if err = activity.Forget(ctx, finalTx, activity.Sandbox, identifier); err != nil {
		return "", err
	}
	if err = finalTx.Commit(ctx); err != nil {
		return "", err
	}
	deleted = true
	return name, nil
}

// RemoveHost uninstalls confirmed associations before normal host retirement.
// Force retirement bypasses remote work and drops references with the host.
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
		if e = s.waitForUninstall(ctx, o.ID); e != nil {
			return fmt.Errorf("uninstall %s failed: %w", ref, e)
		}
	}
	return nil
}
