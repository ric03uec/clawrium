package operations

import (
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

//go:embed playbooks/ubuntu-x86_64-authorize-key.yml
var ubuntuAuthorizeKey string

//go:embed playbooks/ubuntu-x86_64-retire-key.yml
var ubuntuRetireKey string

// RotateKey is deliberately distinct from initialize: the fixed workflow
// changes just the Clawrium-managed SSH credential, not host configuration.
const RotateKey = "rotate-key"

// KeyRotationRunner performs the remote half of a rotation.  activate is
// called only after the new key has authenticated as the pinned machine, and
// before the old key can be retired.  The service makes that switch durable;
// an interruption after it leaves the machine reachable with the new key.
type KeyRotationRunner interface {
	Rotate(context.Context, Host, string, func(string), func(string) error) (map[string]string, error)
}

// SSHKeyRotationRunner is the production workflow.  It uses only controller
// owned private files and its two shipped, platform-specific playbooks leave
// unrelated authorized_keys lines and file ownership untouched.
type SSHKeyRotationRunner struct {
	Binary string
	KeyDir string
}

type rotationPredecessor struct {
	IdentityPath string `json:"identity_path"`
	PublicKey    string `json:"public_key"`
}

// ManagedPublicKeys returns every controller-generated credential that may
// still grant this host access.  A rotation can be interrupted after the next
// key is authorized but before its predecessor is retired, so the active key
// alone is not sufficient for host retirement.  The inventory is deliberately
// derived only from controller-owned rotation state and keys carrying this
// host's generated key comment: an operator's pre-existing account, keys, and
// files are never inferred from the SSH user name or from authorized_keys.
//
// Delete workflows use this inventory to remove exact public-key lines.  It is
// also safe to run repeatedly: duplicates are coalesced and no remote state is
// changed here.
func ManagedPublicKeys(host Host, keyDir string) ([]string, error) {
	wantComment := "clawrium-host-" + host.ID
	keys := map[string]struct{}{}
	add := func(raw string) error {
		key, err := managedPublicKey(raw, wantComment)
		if err != nil {
			return err
		}
		keys[key] = struct{}{}
		return nil
	}
	// The current identity may have been supplied through legacy connection
	// configuration.  Include it only when its public half proves that the
	// kernel generated it for this exact host.
	if host.IdentityPath != "" {
		if raw, err := os.ReadFile(host.IdentityPath + ".pub"); err == nil {
			if key, keyErr := managedPublicKey(string(raw), wantComment); keyErr == nil {
				keys[key] = struct{}{}
			}
		}
	}
	if keyDir == "" {
		keyDir = "/var/lib/clawrium/hosts"
	}
	dir := filepath.Join(keyDir, host.ID)
	entries, err := os.ReadDir(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return sortedManagedKeys(keys), nil
		}
		return nil, fmt.Errorf("read managed key inventory: %w", err)
	}
	for _, entry := range entries {
		if entry.IsDir() || entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		name := entry.Name()
		path := filepath.Join(dir, name)
		switch {
		case strings.HasPrefix(name, "managed-") && !strings.HasSuffix(name, ".pub"):
			raw, readErr := os.ReadFile(path + ".pub")
			if readErr != nil {
				continue
			}
			if err := add(string(raw)); err != nil {
				return nil, fmt.Errorf("read managed key inventory: %w", err)
			}
		case strings.HasPrefix(name, "predecessor-") && strings.HasSuffix(name, ".json"):
			raw, readErr := os.ReadFile(path)
			if readErr != nil {
				return nil, fmt.Errorf("read managed key inventory: %w", readErr)
			}
			var predecessor rotationPredecessor
			if json.Unmarshal(raw, &predecessor) != nil {
				return nil, fmt.Errorf("read managed key inventory: invalid rotation predecessor")
			}
			if err := add(predecessor.PublicKey); err != nil {
				return nil, fmt.Errorf("read managed key inventory: %w", err)
			}
		}
	}
	return sortedManagedKeys(keys), nil
}

func managedPublicKey(raw, wantComment string) (string, error) {
	fields := strings.Fields(strings.TrimSpace(raw))
	if len(fields) != 3 || !strings.HasPrefix(fields[0], "ssh-") || fields[1] == "" || fields[2] != wantComment {
		return "", fmt.Errorf("not a controller-managed key")
	}
	return strings.Join(fields, " "), nil
}

func sortedManagedKeys(keys map[string]struct{}) []string {
	out := make([]string, 0, len(keys))
	for key := range keys {
		out = append(out, key)
	}
	sort.Strings(out)
	return out
}

func (r SSHKeyRotationRunner) Rotate(ctx context.Context, host Host, operationID string, output func(string), activate func(string) error) (map[string]string, error) {
	if host.Platform != "ubuntu/x86_64" || host.User == "" || host.IdentityPath == "" || host.KnownHostsPath == "" || host.Port < 1 || host.Port > 65535 {
		return nil, fmt.Errorf("host connection is not enrolled")
	}
	oldPublic, err := os.ReadFile(host.IdentityPath + ".pub")
	if err != nil || strings.TrimSpace(string(oldPublic)) == "" {
		return nil, fmt.Errorf("managed ssh public key is unavailable")
	}
	dir := r.KeyDir
	if dir == "" {
		// Enrollment keys may arrive through a read-only fixture or deployment
		// mount. Rotations are kernel-owned durable state, never siblings of a
		// caller-provided connection file.
		dir = "/var/lib/clawrium/hosts"
	}
	dir = filepath.Join(dir, host.ID)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	if err := r.retireStaleKeys(ctx, host, dir, output); err != nil {
		return nil, err
	}
	// A random filename avoids overwriting a prior interrupted attempt.  It is
	// never returned, logged, or accepted from an operator.
	var nonce [12]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return nil, err
	}
	nextPath := filepath.Join(dir, "managed-"+operationID+"-"+hex.EncodeToString(nonce[:]))
	if err := generateServerKey(nextPath, host.ID); err != nil {
		return nil, err
	}
	newPublic, err := os.ReadFile(nextPath + ".pub")
	if err != nil {
		return nil, err
	}
	if err := r.assertPinnedIdentity(ctx, host, host.IdentityPath); err != nil {
		output("prior managed key cannot verify the pinned host identity")
		return nil, err
	}
	output("authorizing next managed ssh key")
	if err := r.playbook(ctx, host, host.IdentityPath, ubuntuAuthorizeKey, string(newPublic)); err != nil {
		output("new managed key was not authorized")
		return nil, fmt.Errorf("authorize next managed key: %w", err)
	}
	if err := r.assertPinnedIdentity(ctx, host, nextPath); err != nil {
		output("new managed key cannot reach the pinned host")
		if cleanupErr := r.retirePublicKey(ctx, host, host.IdentityPath, string(newPublic)); cleanupErr == nil {
			_ = os.Remove(nextPath)
			_ = os.Remove(nextPath + ".pub")
			output("unverified next managed key was retired")
		} else {
			output("unverified next managed key may remain authorized")
		}
		return nil, fmt.Errorf("verify next managed key: %w", err)
	}
	output("new managed key verified")
	predecessorPath := filepath.Join(dir, "predecessor-"+operationID+".json")
	if err := writePredecessor(predecessorPath, host.IdentityPath, string(oldPublic)); err != nil {
		return nil, err
	}
	if err := activate(nextPath); err != nil {
		_ = os.Remove(predecessorPath)
		output("new managed key verified but durable activation failed")
		return nil, err
	}
	// Do not remove the old file after activation; it is evidence for recovery
	// and may be needed to describe an interrupted final retirement.
	output("retiring prior managed ssh key")
	if err := r.playbook(ctx, host, nextPath, ubuntuRetireKey, string(oldPublic)); err != nil {
		output("new managed key works; prior managed key retirement is incomplete")
		return map[string]string{"new_key": "works", "old_key": "unknown", "rotation": "incomplete"}, fmt.Errorf("retire prior managed key: %w", err)
	}
	if err := r.assertPinnedIdentity(ctx, host, nextPath); err != nil {
		output("new managed key cannot reach the pinned host after retirement")
		return map[string]string{"new_key": "failed", "old_key": "unknown", "rotation": "incomplete"}, err
	}
	oldWorks, oldDenied, oldErr := r.probePinnedIdentity(ctx, host, host.IdentityPath)
	if oldWorks {
		output("prior managed key still works; retirement is incomplete")
		return map[string]string{"new_key": "works", "old_key": "works", "rotation": "incomplete"}, fmt.Errorf("prior managed key remains authorized")
	}
	if oldErr != nil || !oldDenied {
		output("prior managed key outcome could not be determined")
		return map[string]string{"new_key": "works", "old_key": "unknown", "rotation": "incomplete"}, fmt.Errorf("could not determine prior managed key outcome")
	}
	if err := os.Remove(predecessorPath); err != nil {
		return map[string]string{"new_key": "works", "old_key": "retired", "rotation": "incomplete"}, err
	}
	output("new managed key works; prior managed key retired")
	return map[string]string{"new_key": "works", "old_key": "retired", "rotation": "complete"}, nil
}

func writePredecessor(path, identityPath, publicKey string) error {
	raw, err := json.Marshal(rotationPredecessor{IdentityPath: identityPath, PublicKey: strings.TrimSpace(publicKey)})
	if err != nil {
		return err
	}
	return os.WriteFile(path, raw, 0600)
}

func generateServerKey(path, host string) error {
	cmd := exec.Command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", path, "-C", "clawrium-host-"+host)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("create next kernel ssh key: %s", strings.TrimSpace(string(out)))
	}
	return os.Chmod(path, 0600)
}

func (r SSHKeyRotationRunner) retireStaleKeys(ctx context.Context, host Host, dir string, output func(string)) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		if !entry.IsDir() && strings.HasPrefix(name, "predecessor-") && strings.HasSuffix(name, ".json") {
			path := filepath.Join(dir, name)
			raw, readErr := os.ReadFile(path)
			predecessor := rotationPredecessor{}
			if readErr != nil || json.Unmarshal(raw, &predecessor) != nil || predecessor.IdentityPath == "" || predecessor.PublicKey == "" {
				return fmt.Errorf("read durable rotation predecessor")
			}
			// The process may have died after recording but before activation.
			// Current identity equal to the record means the prior key must stay.
			if predecessor.IdentityPath == host.IdentityPath {
				_ = os.Remove(path)
				continue
			}
			output("retiring durable predecessor managed ssh key")
			if err := r.retirePublicKey(ctx, host, host.IdentityPath, predecessor.PublicKey); err != nil {
				output("durable predecessor managed key could not be retired")
				return fmt.Errorf("retire durable predecessor key: %w", err)
			}
			works, denied, probeErr := r.probePinnedIdentity(ctx, host, predecessor.IdentityPath)
			if probeErr != nil || works || !denied {
				return fmt.Errorf("could not verify durable predecessor retirement")
			}
			if err := os.Remove(path); err != nil {
				return err
			}
			continue
		}
		if entry.IsDir() || !strings.HasPrefix(name, "managed-") || strings.HasSuffix(name, ".pub") {
			continue
		}
		path := filepath.Join(dir, name)
		if path == host.IdentityPath {
			continue
		}
		public, readErr := os.ReadFile(path + ".pub")
		if readErr != nil {
			continue
		}
		output("retiring stale pending managed ssh key")
		if err := r.retirePublicKey(ctx, host, host.IdentityPath, string(public)); err != nil {
			output("stale pending managed key could not be retired")
			return fmt.Errorf("retire stale managed key: %w", err)
		}
		_ = os.Remove(path)
		_ = os.Remove(path + ".pub")
	}
	return nil
}

func (r SSHKeyRotationRunner) retirePublicKey(ctx context.Context, host Host, identityPath, publicKey string) error {
	return r.playbook(ctx, host, identityPath, ubuntuRetireKey, publicKey)
}

func (r SSHKeyRotationRunner) assertPinnedIdentity(ctx context.Context, host Host, identityPath string) error {
	works, _, err := r.probePinnedIdentity(ctx, host, identityPath)
	if err != nil || !works {
		return fmt.Errorf("host identity changed or could not be verified")
	}
	return nil
}

// probePinnedIdentity retains private ssh diagnostics only long enough to
// distinguish an explicit public-key denial from a transport or host-identity
// problem.  Only that distinction controls a retirement claim.
func (r SSHKeyRotationRunner) probePinnedIdentity(ctx context.Context, host Host, identityPath string) (works, denied bool, err error) {
	target := host.Address
	if parsed, _, err := net.SplitHostPort(target); err == nil {
		target = parsed
	}
	out, runErr := exec.CommandContext(ctx, "ssh", "-i", identityPath, "-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none", "-o", "PreferredAuthentications=publickey", "-o", "PasswordAuthentication=no", "-o", "KbdInteractiveAuthentication=no", "-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile="+host.KnownHostsPath, "-p", fmt.Sprint(host.Port), host.User+"@"+target, "cat /etc/machine-id").CombinedOutput()
	if runErr != nil {
		if strings.Contains(string(out), "Permission denied") {
			return false, true, nil
		}
		return false, false, fmt.Errorf("ssh probe failed")
	}
	if strings.TrimSpace(string(out)) != host.MachineIdentity {
		return false, false, fmt.Errorf("host identity changed")
	}
	return true, false, nil
}

func (r SSHKeyRotationRunner) playbook(ctx context.Context, host Host, identityPath, source, publicKey string) error {
	dir, err := os.MkdirTemp("", "clawrium-rotate-key-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	if err := os.Chmod(dir, 0700); err != nil {
		return err
	}
	playbook := filepath.Join(dir, "rotate.yml")
	vars := filepath.Join(dir, "vars.yml")
	if err := os.WriteFile(playbook, []byte(source), 0600); err != nil {
		return err
	}
	if err := os.WriteFile(vars, []byte("clawrium_managed_public_key: "+yamlQuote(strings.TrimSpace(publicKey))+"\n"), 0600); err != nil {
		return err
	}
	target := host.Address
	if parsed, _, err := net.SplitHostPort(target); err == nil {
		target = parsed
	}
	binary := r.Binary
	if binary == "" {
		binary = "ansible-playbook"
	}
	args := []string{"-i", target + ",", "-u", host.User, "--private-key", identityPath, "--extra-vars", "ansible_port=" + fmt.Sprint(host.Port), "--extra-vars", "@" + vars, "--ssh-common-args=-o IdentitiesOnly=yes -o IdentityAgent=none -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o ControlMaster=no -o ControlPath=none -o UserKnownHostsFile=" + host.KnownHostsPath + " -o StrictHostKeyChecking=yes", playbook}
	cmd := exec.CommandContext(ctx, binary, args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); _, _ = io.Copy(io.Discard, stdout) }()
	go func() { defer wg.Done(); _, _ = io.Copy(io.Discard, stderr) }()
	err = cmd.Wait()
	wg.Wait()
	return err
}

func yamlQuote(v string) string { return "'" + strings.ReplaceAll(v, "'", "''") + "'" }
