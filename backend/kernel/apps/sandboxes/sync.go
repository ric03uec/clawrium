package sandboxes

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
	"golang.org/x/crypto/ssh"
)

//go:embed playbooks/sync-authorized-keys.sh
var syncKeysScript string

type syncCredential struct {
	public    string
	encrypted []byte
}

// An interrupted write can leave either the confirmed generation or a later
// one on the target. Only credentials referenced by this host are eligible.
func syncCredentials(ctx context.Context, tx pgx.Tx, identifier, name, host, confirmedFP string) ([]syncCredential, error) {
	rows, err := tx.Query(ctx, `SELECT r.public_key,r.private_key_ciphertext FROM sandbox_retired_keys r
    WHERE r.sandbox_identifier=$1 AND r.key_fingerprint IN
      (SELECT key_fingerprint FROM sandbox_host_key_refs WHERE sandbox_name=$2 AND host_name=$3)
    ORDER BY (r.key_fingerprint=$4) DESC,r.retired_at DESC`, identifier, name, host, confirmedFP)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (syncCredential, error) {
		var key syncCredential
		err := row.Scan(&key.public, &key.encrypted)
		return key, err
	})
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
	if h.EnrollmentID != "" {
		return nil, operations.ErrNotSetUp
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

	var name, identifier, user, public, currentFP, hostFP, state string
	var deleting bool
	var currentCipher []byte
	err = tx.QueryRow(ctx, `SELECT s.name,s.identifier,s.user_name,s.public_key,s.key_fingerprint,s.private_key_ciphertext,h.key_fingerprint,h.state,s.deleting FROM sandboxes s JOIN sandbox_hosts h ON h.sandbox_name=s.name WHERE (s.name=$1 OR s.identifier=$1) AND h.host_name=$2 FOR UPDATE`, ref, h.ID).Scan(&name, &identifier, &user, &public, &currentFP, &currentCipher, &hostFP, &state, &deleting)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errors.New("sandbox is not installed on this host")
		}
		return nil, err
	}
	if deleting {
		return nil, errors.New("sandbox deletion is already running")
	}
	if state == "installing" {
		return nil, errors.New("sandbox operation is already running")
	}
	retained, err := syncCredentials(ctx, tx, identifier, name, h.ID, hostFP)
	if err != nil {
		return nil, err
	}
	agents, err := readPlan(ctx, tx, identifier)
	if err != nil {
		return nil, err
	}
	id, err := installationID()
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	o := &Operation{ID: id, Sandbox: name, SandboxIdentifier: identifier, Host: h.ID, Type: "sync", Status: "running", StartedAt: now.Format(time.RFC3339Nano), Lines: []string{"sandbox sync started", "connecting with sandbox key"}}
	if _, err = tx.Exec(ctx, `UPDATE sandbox_hosts SET state='installing',reason='',warning='' WHERE sandbox_name=$1 AND host_name=$2`, name, h.ID); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO sandbox_operations(id,sandbox_name,host_name,operation_type,status,started_at,key_fingerprint,key_pending) VALUES($1,$2,$3,'sync','running',$4,$5,true)`, id, name, h.ID, now, currentFP); err != nil {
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
	if err = activity.Write(ctx, tx, operationRecord(identifier, name, "sync", id, h.ID, h.Name)); err != nil {
		return nil, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	go s.runSync(id, user, syncCredential{public, currentCipher}, retained, *h, agents)
	return o, nil
}

func (s *Service) runSync(id, user string, current syncCredential, retained []syncCredential, host operations.Host, agents plan) {
	ctx, cancel := context.WithTimeout(context.Background(), applyTimeout)
	defer cancel()
	s.step(id, "re-applying sandbox key with sandbox identity")
	err := s.applySync(ctx, host, user, current, retained)
	if err == nil {
		s.step(id, "verifying sandbox connection with current key")
		err = s.verifySandbox(ctx, host, user, current.encrypted)
	}
	var unanswered []string
	if err == nil {
		unanswered, err = s.applyAgents(ctx, id, host, user, current.encrypted, agents)
	}
	if errors.Is(err, errSandboxConnection) {
		err = errors.New("the sandbox key is not accepted on this host; install the sandbox again")
	}
	s.conclude(id, err, agents, unanswered...)
}

func (s *Service) applySync(ctx context.Context, host operations.Host, user string, current syncCredential, retained []syncCredential) error {
	var client *ssh.Client
	var err error
	for _, key := range append(retained, current) {
		client, err = s.sandboxClient(ctx, host, user, key.encrypted)
		if err == nil {
			break
		}
		if !errors.Is(err, errSandboxConnection) {
			return err
		}
	}
	if err != nil {
		return err
	}
	defer client.Close()
	session, err := client.NewSession()
	if err != nil {
		return errSandboxConnection
	}
	defer session.Close()
	args := []string{shellQuote(current.public)}
	for _, key := range retained {
		args = append(args, shellQuote(key.public))
	}
	session.Stdin = strings.NewReader(syncKeysScript)
	if err = session.Run("sh -se -- " + strings.Join(args, " ")); err != nil {
		return errors.New("could not reapply the sandbox authorized key")
	}
	return nil
}
func shellQuote(v string) string { return "'" + strings.ReplaceAll(v, "'", "'\\''") + "'" }
