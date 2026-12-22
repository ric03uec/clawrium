package operations

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type deleteRunner struct {
	started chan struct{}
	release <-chan struct{}
	err     error
}

func TestPurgeHostRemovesOriginalRotatedAndMovedControllerArtifacts(t *testing.T) {
	dir := t.TempDir()
	s := NewWithRunner(1, runner{})
	s.keyDir = dir
	host := &Host{ID: "moved-host", IdentityPath: filepath.Join(dir, "moved-host", "managed-current"), KnownHostsPath: filepath.Join(dir, "moved-host-known_hosts")}
	if err := os.Mkdir(filepath.Join(dir, host.ID), 0700); err != nil {
		t.Fatal(err)
	}
	write := func(path, value string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	// The original enrollment identity survives a partial rotation; its public
	// comment proves ownership even though it is no longer Host.IdentityPath.
	write(filepath.Join(dir, "enr-original.pub"), "ssh-ed25519 ORIGINAL clawrium-host-moved-host\n")
	write(filepath.Join(dir, "enr-original"), "private")
	write(filepath.Join(dir, "enr-original.known_hosts"), "fixture ssh-ed25519 PIN\n")
	write(host.IdentityPath, "private")
	write(host.IdentityPath+".pub", "ssh-ed25519 CURRENT clawrium-host-moved-host\n")
	write(host.KnownHostsPath, "fixture ssh-ed25519 MOVED\n")
	external := filepath.Join(dir, "external-key")
	write(external, "foreign")
	if err := s.purgeHostLocked(host, "op-000000000000000000000001", false); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{filepath.Join(dir, "enr-original"), filepath.Join(dir, "enr-original.pub"), filepath.Join(dir, "enr-original.known_hosts"), filepath.Join(dir, host.ID), host.KnownHostsPath} {
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("controller artifact remains %s: %v", path, err)
		}
	}
	if _, err := os.Stat(external); err != nil {
		t.Fatalf("foreign artifact was removed: %v", err)
	}
}

func (r deleteRunner) Delete(_ context.Context, _ Host, _ []string, _ func(string)) error {
	if r.started != nil {
		close(r.started)
	}
	if r.release != nil {
		<-r.release
	}
	return r.err
}

func deleteFixture(s *Service, name string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.hosts[name] = &Host{ID: name, Name: name, Kind: "host", Platform: "ubuntu/x86_64", User: "clawrium", Address: "fixture.example:2222", IdentityPath: "/foreign/key", KnownHostsPath: "/foreign/known", Port: 2222, MachineIdentity: "fixture-machine", Labels: map[string]string{}, statusMu: newStatusGate()}
}

func TestDeleteHTTPWaitsForVisibleOperationThenPurgesHost(t *testing.T) {
	s := NewWithRunner(1, runner{})
	started, release := make(chan struct{}), make(chan struct{})
	s.SetDeleteRunner(deleteRunner{started: started, release: release})
	deleteFixture(s, "delete-visible")
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		s.Handler(w, httptest.NewRequest(http.MethodDelete, "/api/hosts/delete-visible", nil))
		close(done)
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("delete runner did not start")
	}
	h, err := s.Host("delete-visible")
	if err != nil || len(h.Operations) != 1 || h.Operations[0].Type != Delete || h.Operations[0].Status != "running" {
		t.Fatalf("visible delete operation = %#v, %v", h, err)
	}
	close(release)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("delete response did not wait for completion")
	}
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"deleted":true`) || !strings.Contains(w.Body.String(), `"name":"delete-visible"`) {
		t.Fatalf("delete response = %d %s", w.Code, w.Body.String())
	}
	if _, err := s.Host("delete-visible"); err == nil {
		t.Fatal("deleted host remains projected")
	}
}

func TestDeleteFailureRetainsHostAndReturnsSafeReason(t *testing.T) {
	s := NewWithRunner(1, runner{})
	s.SetDeleteRunner(deleteRunner{err: errors.New("host unreachable or cleanup playbook failed")})
	deleteFixture(s, "delete-unreachable")
	w := httptest.NewRecorder()
	s.Handler(w, httptest.NewRequest(http.MethodDelete, "/api/hosts/delete-unreachable", nil))
	if w.Code < 400 || !strings.Contains(w.Body.String(), "host deletion failed") || strings.Contains(w.Body.String(), "/foreign") || strings.Contains(w.Body.String(), "forceEligible") {
		t.Fatalf("failure response = %d %s", w.Code, w.Body.String())
	}
	if _, err := s.Host("delete-unreachable"); err != nil {
		t.Fatalf("failed delete erased host: %v", err)
	}
}

func TestOnlyVerifiedTransportFailureOffersForce(t *testing.T) {
	s := NewWithRunner(1, runner{})
	s.SetDeleteRunner(deleteRunner{err: &DeleteFailure{Reason: "host unreachable before cleanup", ForceEligible: true}})
	deleteFixture(s, "delete-transport")
	w := httptest.NewRecorder()
	s.Handler(w, httptest.NewRequest(http.MethodDelete, "/api/hosts/delete-transport", nil))
	if w.Code < 400 || !strings.Contains(w.Body.String(), `"forceEligible":true`) {
		t.Fatalf("transport failure response = %d %s", w.Code, w.Body.String())
	}
	if _, err := s.Host("delete-transport"); err != nil {
		t.Fatalf("transport refusal erased host: %v", err)
	}
}

func TestForcedDeleteRequiresExactQueryAndReturnsCleanupCommand(t *testing.T) {
	s := NewWithRunner(1, runner{})
	deleteFixture(s, "delete-force")
	bad := httptest.NewRecorder()
	s.Handler(bad, httptest.NewRequest(http.MethodDelete, "/api/hosts/delete-force?force=false", nil))
	if bad.Code != http.StatusBadRequest {
		t.Fatalf("force=false status = %d", bad.Code)
	}
	w := httptest.NewRecorder()
	s.Handler(w, httptest.NewRequest(http.MethodDelete, "/api/hosts/delete-force?force=true", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "cleanupCommand") || strings.Contains(w.Body.String(), "/foreign/key") {
		t.Fatalf("force response = %d %s", w.Code, w.Body.String())
	}
}

func TestDeleteCleanupContractsPreserveUnrelatedAccess(t *testing.T) {
	key := "ssh-ed25519 PUBLIC clawrium-host-fixture"
	command := ForceCleanupCommand(Host{User: "clawrium"}, []string{key})
	for _, want := range []string{"sh -seu <<'CLAWRIUM_CLEANUP'", "sudo -u \"$user\"", "test -s \"$keys\"", "awk", "host-state.json", "CLAWRIUM_CLEANUP\n"} {
		if !strings.Contains(command, want) {
			t.Fatalf("force cleanup lacks %q: %s", want, command)
		}
	}
	if !strings.HasSuffix(command, "CLAWRIUM_CLEANUP\n") {
		t.Fatal("force cleanup can escape its child shell")
	}
	if strings.Contains(command, "NR==FNR { drop[$0]=1; next } !($0 in drop)") && !strings.Contains(command, "test -s \"$keys\"") {
		t.Fatal("empty managed key list could discard unrelated authorized keys")
	}
	stateAt, keysAt := strings.Index(ubuntuDelete, "remove Clawrium host state only"), strings.Index(ubuntuDelete, "remove all Clawrium managed SSH keys as final action")
	if stateAt < 0 || keysAt < 0 || stateAt > keysAt || !strings.Contains(ubuntuDelete, "os.replace") {
		t.Fatal("delete playbook does not remove state before one atomic final key cleanup")
	}
}

func TestForceCleanupFailureDoesNotExitPastingShell(t *testing.T) {
	// A nonexistent account makes the generated child script fail before any
	// host file is considered. The parent shell must still reach its next word.
	command := ForceCleanupCommand(Host{User: "clawrium-no-such-fixture"}, nil)
	out, err := exec.Command("sh", "-c", command+"printf parent-survived").CombinedOutput()
	if err != nil || !strings.Contains(string(out), "parent-survived") {
		t.Fatalf("paste shell did not survive cleanup failure: %v %q", err, out)
	}
}

func TestRecoverPartlyStagedHostDelete(t *testing.T) {
	const id = "op-000000000000000000000002"
	for _, keep := range []bool{true, false} {
		t.Run(map[bool]string{true: "restore before commit", false: "remove after commit"}[keep], func(t *testing.T) {
			root := t.TempDir()
			write := func(path, value string) {
				t.Helper()
				if err := os.WriteFile(path, []byte(value), 0600); err != nil {
					t.Fatal(err)
				}
			}
			dir := filepath.Join(root, retirementPrefix+id)
			if err := os.Mkdir(dir, 0700); err != nil {
				t.Fatal(err)
			}
			write(filepath.Join(dir, "enr-test"), "prior key")
			write(filepath.Join(root, "unmoved"), "keep")
			if !keep {
				write(filepath.Join(root, "enr-test"), "replacement")
			}
			exists := func(got string) (bool, error) {
				if got != id {
					t.Fatal("wrong operation", got)
				}
				return keep, nil
			}
			for i := 0; i < 2; i++ {
				if err := cleanupRetiredArtifacts(root, exists); err != nil {
					t.Fatal(err)
				}
			}
			want := "replacement"
			if keep {
				want = "prior key"
			}
			got, err := os.ReadFile(filepath.Join(root, "enr-test"))
			if err != nil || string(got) != want {
				t.Fatalf("restored artifact = %q, %v", got, err)
			}
			if _, err := os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("retired directory remains", err)
			}
			if unchanged, err := os.ReadFile(filepath.Join(root, "unmoved")); err != nil || string(unchanged) != "keep" {
				t.Fatal("untouched artifact changed", err)
			}
		})
	}
}
