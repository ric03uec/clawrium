package operations

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
)

//go:embed playbooks/ubuntu-x86_64-delete.yml
var ubuntuDelete string

// HostDeleteRunner owns the fixed, supported-platform remote half of a host
// retirement.  Callers provide only controller-verified public keys; it never
// accepts an operator command or an arbitrary playbook.
type HostDeleteRunner interface {
	Delete(context.Context, Host, []string, func(string)) error
}

// DeleteFailure is deliberately a small public error vocabulary.  Only a
// verified transport failure can offer force: authentication, pinning, input,
// and cleanup failures must retain the host without suggesting destruction of
// controller state.
type DeleteFailure struct {
	Reason        string
	ForceEligible bool
}

func (e *DeleteFailure) Error() string { return e.Reason }

type SSHHostDeleteRunner struct{ Binary string }

func (r SSHHostDeleteRunner) Delete(ctx context.Context, host Host, keys []string, output func(string)) error {
	if host.Platform != "ubuntu/x86_64" || host.User == "" || host.IdentityPath == "" || host.KnownHostsPath == "" || host.Port < 1 || host.Port > 65535 {
		return fmt.Errorf("host connection is not enrolled")
	}
	target := HostOf(host.Address)
	if !validTarget(target) {
		return fmt.Errorf("host connection is not enrolled")
	}
	// Refuse to clean an address that has been reassigned.  In particular, a
	// forced-looking network error must never turn into remote cleanup of a
	// different machine.
	if failure := verifyDeleteIdentity(ctx, host); failure != nil {
		output("pinned host identity could not be verified; host was retained")
		return failure
	}
	dir, err := os.MkdirTemp("", "clawrium-delete-host-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	if err := os.Chmod(dir, 0700); err != nil {
		return err
	}
	playbook, vars := filepath.Join(dir, "delete.yml"), filepath.Join(dir, "vars.yml")
	if err := os.WriteFile(playbook, []byte(ubuntuDelete), 0600); err != nil {
		return err
	}
	encoded, err := json.Marshal(keys)
	if err != nil {
		return err
	}
	if err := os.WriteFile(vars, []byte("clawrium_managed_public_keys: "+string(encoded)+"\n"), 0600); err != nil {
		return err
	}
	binary := r.Binary
	if binary == "" {
		binary = "ansible-playbook"
	}
	args := []string{"-i", target + ",", "-u", host.User, "--private-key", host.IdentityPath, "--extra-vars", "ansible_port=" + fmt.Sprint(host.Port), "--extra-vars", "@" + vars, "--ssh-common-args=-o IdentitiesOnly=yes -o IdentityAgent=none -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o ControlMaster=no -o ControlPath=none -o UserKnownHostsFile=" + host.KnownHostsPath + " -o StrictHostKeyChecking=yes", playbook}
	cmd := exec.CommandContext(ctx, binary, args...)
	// Run the final module over the established SSH stream. A separate remote
	// temp-file cleanup would require the credential that was just removed.
	cmd.Env = append(os.Environ(), "ANSIBLE_PIPELINING=True")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		output("unable to start fixed remote cleanup")
		return fmt.Errorf("host cleanup playbook could not start")
	}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); _, _ = io.Copy(io.Discard, stdout) }()
	go func() { defer wg.Done(); _, _ = io.Copy(io.Discard, stderr) }()
	err = cmd.Wait()
	wg.Wait()
	if err != nil {
		output("remote cleanup failed; host was retained")
		return fmt.Errorf("host unreachable or cleanup playbook failed")
	}
	output("remote managed access and state removed")
	return nil
}

func verifyDeleteIdentity(ctx context.Context, host Host) *DeleteFailure {
	target := HostOf(host.Address)
	out, err := exec.CommandContext(ctx, "ssh", "-i", host.IdentityPath, "-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none", "-o", "PreferredAuthentications=publickey", "-o", "PasswordAuthentication=no", "-o", "KbdInteractiveAuthentication=no", "-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile="+host.KnownHostsPath, "-p", fmt.Sprint(host.Port), host.User+"@"+target, "cat /etc/machine-id").CombinedOutput()
	if err != nil {
		message := string(out)
		if strings.Contains(message, "Permission denied") {
			return &DeleteFailure{Reason: "host access could not be verified"}
		}
		if strings.Contains(message, "REMOTE HOST IDENTIFICATION HAS CHANGED") || strings.Contains(message, "Host key verification failed") || strings.Contains(message, "host key") {
			return &DeleteFailure{Reason: "host identity changed or could not be verified"}
		}
		return &DeleteFailure{Reason: "host unreachable before cleanup", ForceEligible: true}
	}
	if strings.TrimSpace(string(out)) != host.MachineIdentity {
		return &DeleteFailure{Reason: "host identity changed or could not be verified"}
	}
	return nil
}

type hostInventoryChanged struct{ current []string }

func (*hostInventoryChanged) Error() string {
	return "host sandbox inventory changed; confirm current sandboxes"
}

// The host-row lock also gates admission of new sandbox operations. Once the
// inventory matches, publish the queued retirement before releasing the lock.
func (s *Service) reserveHostDelete(host string, op *Operation, confirmed []string) error {
	if s.db == nil {
		if len(confirmed) > 0 {
			return &hostInventoryChanged{[]string{}}
		}
		return nil
	}
	ctx := context.Background()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var id string
	if err = tx.QueryRow(ctx, `SELECT id FROM hosts WHERE id=$1 FOR UPDATE`, host).Scan(&id); err != nil {
		return err
	}
	var actual []string
	if err = tx.QueryRow(ctx, `SELECT ARRAY(SELECT s.identifier FROM sandbox_hosts h JOIN sandboxes s ON s.name=h.sandbox_name WHERE h.host_name=$1 ORDER BY s.identifier)`, host).Scan(&actual); err != nil {
		return err
	}
	slices.Sort(confirmed)
	if !slices.Equal(confirmed, actual) {
		return &hostInventoryChanged{actual}
	}
	var running bool
	if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM sandbox_operations WHERE host_name=$1 AND status='running')`, host).Scan(&running); err != nil {
		return err
	}
	if running {
		return errors.New("sandbox operation is already running on this host")
	}
	inventory, err := json.Marshal(actual)
	if err != nil {
		return err
	}
	op.ActualState["confirmed_sandboxes"] = string(inventory)
	state, err := json.Marshal(op.ActualState)
	if err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO host_operations(id,host_id,operation_type,status,actual_state) VALUES($1,$2,$3,$4,$5)`, op.ID, host, op.Type, op.Status, state); err != nil {
		return err
	}
	var name string
	if err = tx.QueryRow(ctx, `SELECT name FROM hosts WHERE id=$1`, host).Scan(&name); err != nil {
		return err
	}
	record := hostRecord(host, name, activity.Delete)
	record.Status, record.OperationID = activity.Running, op.ID
	if err = activity.Write(ctx, tx, record); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ForceCleanupCommand uses only the host user and controller-generated public
// key lines.  The command is idempotent, removes no account or unrelated key,
// and is suitable for an operator to run locally after a forced delete.
func ForceCleanupCommand(host Host, keys []string) string {
	return forceCleanupCommand(host, keys, nil)
}
func forceCleanupCommand(host Host, keys, identifiers []string) string {
	var b strings.Builder
	// Keep all failure exits in a child shell. Operators can paste this into an
	// interactive session without a cleanup error terminating their shell.
	b.WriteString("sh -seu <<'CLAWRIUM_CLEANUP'\n")
	b.WriteString("user=" + shellQuote(host.User) + "\n")
	b.WriteString("home=$(getent passwd \"$user\" | cut -d: -f6)\n")
	b.WriteString("test -n \"$home\" || { echo 'user not found' >&2; exit 1; }\n")
	b.WriteString("if test \"$(id -u)\" -ne 0 && test \"$(id -un)\" != \"$user\"; then echo 'run as the enrolled user or root' >&2; exit 1; fi\n")
	if len(identifiers) > 0 {
		b.WriteString("test -n " + shellQuote(host.MachineIdentity) + " && test \"$(cat /etc/machine-id)\" = " + shellQuote(host.MachineIdentity) + " || { echo 'machine identity mismatch' >&2; exit 1; }\n")
		for _, id := range identifiers {
			b.WriteString("sudo -n /usr/local/libexec/clawrium-remove-sandbox " + shellQuote("claw-"+id) + " " + shellQuote(id) + "\n")
		}
	}
	b.WriteString("as_user() { if [ \"$(id -u)\" -eq 0 ]; then sudo -u \"$user\" -- \"$@\"; else \"$@\"; fi; }\n")
	b.WriteString("keys=$(mktemp)\ntrap 'rm -f \"$keys\"' EXIT\nchmod 644 \"$keys\"\ncat >\"$keys\" <<'CLAWRIUM_KEYS'\n")
	for _, key := range keys {
		b.WriteString(key)
		b.WriteByte('\n')
	}
	b.WriteString("CLAWRIUM_KEYS\nauth=\"$home/.ssh/authorized_keys\"\nif test -f \"$auth\" && test -s \"$keys\"; then as_user sh -ceu 'auth=$1; keys=$2; tmp=$(mktemp \"${auth}.clawrium.XXXXXX\"); trap \"rm -f \\\"$tmp\\\"\" EXIT; awk \"NR==FNR { drop[\\$0]=1; next } !(\\$0 in drop)\" \"$keys\" \"$auth\" >\"$tmp\"; chmod --reference=\"$auth\" \"$tmp\"; mv \"$tmp\" \"$auth\"' sh \"$auth\" \"$keys\"; fi\nas_user rm -f \"$home/.config/clawrium/host-state.json\"\nCLAWRIUM_CLEANUP\n")
	return b.String()
}

// The directory name identifies the globally unique delete operation. Its
// entries keep their original basenames so even a partially staged directory
// can be restored after a process stop, without a separate journal file.
const retirementPrefix = ".clawrium-delete-"

var deleteOperationID = regexp.MustCompile(`^op-[0-9a-f]{24}$`)

func restoreRetiredArtifacts(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		original := filepath.Join(filepath.Dir(dir), entry.Name())
		if _, err := os.Lstat(original); !errors.Is(err, os.ErrNotExist) {
			if err != nil {
				return err
			}
			return fmt.Errorf("cannot restore controller artifact over existing file")
		}
		if err := os.Rename(filepath.Join(dir, entry.Name()), original); err != nil {
			return err
		}
	}
	return os.Remove(dir)
}

func cleanupRetiredArtifacts(root string, operationExists func(string) (bool, error)) error {
	entries, err := os.ReadDir(root)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		id, ok := strings.CutPrefix(entry.Name(), retirementPrefix)
		if !ok || !entry.IsDir() || !deleteOperationID.MatchString(id) {
			continue
		}
		retained, err := operationExists(id)
		if err != nil {
			return err
		}
		dir := filepath.Join(root, entry.Name())
		if retained {
			err = restoreRetiredArtifacts(dir)
		} else {
			err = os.RemoveAll(dir)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// purgeHostLocked clears only controller-owned local artifacts and then
// deletes the durable host row in one transaction. Foreign connection files
// are deliberately outside keyDir and are never touched.
func (s *Service) purgeHostLocked(h *Host, operationID string, force bool) error {
	delete(s.validations, h.ID)
	root := s.keyDir
	if root == "" {
		root = "/var/lib/clawrium/hosts"
	}
	root = filepath.Clean(root)
	ownedPath := func(path string) (string, bool) {
		if path == "" {
			return "", false
		}
		clean := filepath.Clean(path)
		rel, err := filepath.Rel(root, clean)
		if err != nil || rel == "." || rel == "" || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
			return "", false
		}
		return clean, true
	}
	artifacts := map[string]struct{}{}
	add := func(path string) {
		if owned, ok := ownedPath(path); ok {
			artifacts[owned] = struct{}{}
		}
	}
	addManagedIdentity := func(path string) {
		owned, ok := ownedPath(path)
		if !ok {
			return
		}
		raw, err := os.ReadFile(owned + ".pub")
		if err != nil {
			return
		}
		if _, err := managedPublicKey(string(raw), "clawrium-host-"+h.ID); err == nil {
			add(owned)
			add(owned + ".pub")
			add(owned + ".known_hosts")
		}
	}
	addManagedIdentity(h.IdentityPath)
	if filepath.Base(h.KnownHostsPath) == h.ID+"-known_hosts" {
		add(h.KnownHostsPath)
	}
	if h.ID != "." && h.ID != ".." && safeTarget.MatchString(h.ID) {
		rotation := filepath.Join(root, h.ID)
		if info, err := os.Lstat(rotation); err == nil && info.IsDir() && info.Mode()&os.ModeSymlink == 0 {
			add(rotation)
		}
	}
	// Setup credentials predate the durable host row.  They may still exist
	// after a rotation or address move, so use their generated public-key
	// comment as durable provenance rather than guessing from the SSH user.
	entries, readErr := os.ReadDir(root)
	if readErr != nil && !errors.Is(readErr, os.ErrNotExist) {
		return fmt.Errorf("read controller credential inventory: %w", readErr)
	}
	for _, entry := range entries {
		if entry.IsDir() || entry.Type()&os.ModeSymlink != 0 || (!strings.HasPrefix(entry.Name(), "enr-") || !strings.HasSuffix(entry.Name(), ".pub")) {
			continue
		}
		pub := filepath.Join(root, entry.Name())
		raw, err := os.ReadFile(pub)
		if err != nil {
			return fmt.Errorf("read controller credential inventory: %w", err)
		}
		if _, err := managedPublicKey(string(raw), "clawrium-host-"+h.ID); err == nil {
			base := strings.TrimSuffix(pub, ".pub")
			add(base)
			add(pub)
			add(base + ".known_hosts")
		}
	}
	// Rotated credentials are stored inside the host directory, which is
	// moved as a whole. Every other generated artifact is a direct child of root.
	if !deleteOperationID.MatchString(operationID) {
		return fmt.Errorf("invalid delete operation id")
	}
	var retired string
	rollback := func(cause error) error {
		if retired == "" {
			return cause
		}
		return errors.Join(cause, restoreRetiredArtifacts(retired))
	}
	for path := range artifacts {
		if filepath.Dir(path) != root {
			continue
		}
		if retired == "" {
			retired = filepath.Join(root, retirementPrefix+operationID)
			if err := os.Mkdir(retired, 0700); err != nil {
				return err
			}
		}
		if err := os.Rename(path, filepath.Join(retired, filepath.Base(path))); err != nil && !errors.Is(err, os.ErrNotExist) {
			return rollback(err)
		}
	}
	if s.db != nil {
		tx, err := s.db.Begin(context.Background())
		if err != nil {
			return rollback(err)
		}
		defer tx.Rollback(context.Background())
		if force {
			// Dropping the final association releases only generations that
			// no other host might still need. The host and its associations
			// are purged in this same transaction.
			if _, err = tx.Exec(context.Background(), `DELETE FROM sandbox_retired_keys r USING sandboxes s
                WHERE r.sandbox_identifier=s.identifier
                  AND EXISTS (SELECT 1 FROM sandbox_hosts h WHERE h.sandbox_name=s.name AND h.host_name=$1)
                  AND NOT EXISTS (SELECT 1 FROM sandbox_host_key_refs ref WHERE ref.sandbox_name=s.name
                                  AND ref.host_name<>$1 AND ref.key_fingerprint=r.key_fingerprint)`, h.ID); err != nil {
				return rollback(err)
			}
		} else {
			var remains bool
			if err = tx.QueryRow(context.Background(), `SELECT EXISTS(SELECT 1 FROM sandbox_hosts WHERE host_name=$1)`, h.ID).Scan(&remains); err != nil {
				return rollback(err)
			}
			if remains {
				return rollback(errors.New("host still has sandbox associations"))
			}
		}
		if _, err = tx.Exec(context.Background(), `DELETE FROM host_enrollments WHERE host_id=$1`, h.ID); err != nil {
			return rollback(err)
		}
		if _, err = tx.Exec(context.Background(), `DELETE FROM host_validations WHERE host_id=$1`, h.ID); err != nil {
			return rollback(err)
		}
		if _, err = tx.Exec(context.Background(), `DELETE FROM hosts WHERE id=$1`, h.ID); err != nil {
			return rollback(err)
		}
		if err = activity.Finish(context.Background(), tx, operationID, activity.Succeeded, ""); err != nil {
			return rollback(err)
		}
		if err = activity.Forget(context.Background(), tx, activity.Host, h.ID); err != nil {
			return rollback(err)
		}
		if err = tx.Commit(context.Background()); err != nil {
			return rollback(err)
		}
	}
	delete(s.pendingMoves, h.ID)
	if retired != "" {
		if err := os.RemoveAll(retired); err != nil {
			return &purgeCommittedError{err: err}
		}
	}
	return nil
}
