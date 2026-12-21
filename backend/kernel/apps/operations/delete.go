package operations

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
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
	target := host.Address
	if parsed, _, err := net.SplitHostPort(target); err == nil {
		target = parsed
	}
	if target == "" || !safeTarget.MatchString(target) {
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
	target := host.Address
	if parsed, _, err := net.SplitHostPort(target); err == nil {
		target = parsed
	}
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

// ForceCleanupCommand uses only the host user and controller-generated public
// key lines.  The command is idempotent, removes no account or unrelated key,
// and is suitable for an operator to run locally after a forced delete.
func ForceCleanupCommand(host Host, keys []string) string {
	var b strings.Builder
	// Keep all failure exits in a child shell. Operators can paste this into an
	// interactive session without a cleanup error terminating their shell.
	b.WriteString("sh -ceu <<'CLAWRIUM_CLEANUP'\n")
	b.WriteString("user=" + shellQuote(host.User) + "\n")
	b.WriteString("home=$(getent passwd \"$user\" | cut -d: -f6)\n")
	b.WriteString("test -n \"$home\" || { echo 'user not found' >&2; exit 1; }\n")
	b.WriteString("if test \"$(id -u)\" -ne 0 && test \"$(id -un)\" != \"$user\"; then echo 'run as the enrolled user or root' >&2; exit 1; fi\n")
	b.WriteString("as_user() { if [ \"$(id -u)\" -eq 0 ]; then sudo -u \"$user\" -- \"$@\"; else \"$@\"; fi; }\n")
	b.WriteString("keys=$(mktemp)\ntrap 'rm -f \"$keys\"' EXIT\nchmod 644 \"$keys\"\ncat >\"$keys\" <<'CLAWRIUM_KEYS'\n")
	for _, key := range keys {
		b.WriteString(key)
		b.WriteByte('\n')
	}
	b.WriteString("CLAWRIUM_KEYS\nauth=\"$home/.ssh/authorized_keys\"\nif test -f \"$auth\" && test -s \"$keys\"; then as_user sh -ceu 'auth=$1; keys=$2; tmp=$(mktemp \"${auth}.clawrium.XXXXXX\"); trap \"rm -f \\\"$tmp\\\"\" EXIT; awk \"NR==FNR { drop[\\$0]=1; next } !(\\$0 in drop)\" \"$keys\" \"$auth\" >\"$tmp\"; chmod --reference=\"$auth\" \"$tmp\"; mv \"$tmp\" \"$auth\"' sh \"$auth\" \"$keys\"; fi\nas_user rm -f \"$home/.config/clawrium/host-state.json\"\nCLAWRIUM_CLEANUP\n")
	return b.String()
}
