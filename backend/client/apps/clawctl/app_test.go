package clawctl

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ric03uec/clawrium/backend/client/system/config"
)

func TestSandboxCreateArguments(t *testing.T) {
	name, description, labels, maximum, err := sandboxCreateArgs([]string{"blue team", "--description", "owned", "--label", "team=platform", "--max-install-count", "4"})
	if err != nil || name != "blue team" || description != "owned" || labels["team"] != "platform" || maximum == nil || *maximum != 4 {
		t.Fatalf("sandbox arguments = %q %q %#v %#v %v", name, description, labels, maximum, err)
	}
	if _, _, _, _, err := sandboxCreateArgs([]string{"bad", "--max-install-count", "0"}); err == nil {
		t.Fatal("accepted non-positive sandbox limit")
	}
}

func TestSandboxEditArguments(t *testing.T) {
	ref, body, err := sandboxEditArgs([]string{"stable-id", "--name", "new name", "--description", "", "--label", "team=platform", "--max-install-count", "4", "--replace-keys"})
	if err != nil || ref != "stable-id" || body["name"] != "new name" || body["description"] != "" || body["max_install_count"] != 4 || !body["replace_keys"].(bool) || body["labels"].(map[string]string)["team"] != "platform" {
		t.Fatalf("edit arguments = %q %#v %v", ref, body, err)
	}
	if _, _, err := sandboxEditArgs([]string{"stable-id", "--max-install-count", "0"}); err == nil {
		t.Fatal("accepted non-positive sandbox edit limit")
	}
}

func TestCompatibleVersions(t *testing.T) {
	for _, test := range []struct {
		client, server string
		want           bool
	}{
		{"26.12.1", "26.12.9", true},
		{"26.12.1", "26.13.0", false},
		{"26.12.1", "26.12", false},
		{"26.12.1", "26.12.bad", false},
		{"26.12.1", "invalid", false},
	} {
		if got := compatible(test.client, test.server); got != test.want {
			t.Errorf("compatible(%q, %q) = %v, want %v", test.client, test.server, got, test.want)
		}
	}
}

func TestCLICommandBehavior(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/healthz":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"status":"healthy","version":"26.12.9","database":"connected"}`))
		case "/api/auth/sign-in":
			if r.Method != http.MethodPost {
				t.Errorf("sign-in method %s", r.Method)
			}
			if r.Header.Get("Cookie") != "" {
				t.Error("sign-in sent a saved token")
			}
			http.SetCookie(w, &http.Cookie{Name: "clawrium_session", Value: "new-token", Path: "/"})
			w.WriteHeader(http.StatusOK)
		case "/api/auth/session", "/api/auth/logout", "/api/auth/password":
			cookie, err := r.Cookie("clawrium_session")
			if err != nil || cookie.Value != "new-token" {
				http.Error(w, `{"error":"session is invalid or expired"}`, http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			if r.URL.Path == "/api/auth/session" {
				_, _ = w.Write([]byte(`{"status":"signed in"}`))
			} else {
				_, _ = w.Write([]byte(`{"status":"ok"}`))
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	bin := filepath.Join(t.TempDir(), "clawctl")
	build := exec.Command("go", "build", "-o", bin, "github.com/ric03uec/clawrium/backend/client/cmd/clawctl")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build CLI: %v: %s", err, out)
	}
	configDir := filepath.Join(t.TempDir(), "fresh", "config", "clawrium")
	run := func(input string, args ...string) (string, int) {
		cmd := exec.Command(bin, args...)
		cmd.Env = append(os.Environ(), "CLAWRIUM_CONFIG_DIR="+configDir)
		cmd.Stdin = strings.NewReader(input)
		out, err := cmd.CombinedOutput()
		if err == nil {
			return string(out), 0
		}
		if ee, ok := err.(*exec.ExitError); ok {
			return string(out), ee.ExitCode()
		}
		t.Fatal(err)
		return "", -1
	}
	if out, code := run("", "server", "set", server.URL); code != 0 || !strings.Contains(out, "server selected") {
		t.Fatalf("server set: %d %s", code, out)
	}
	if out, code := run("wrong-password\n", "sign-in", "--password-stdin"); code != 0 || !strings.Contains(out, "signed in") {
		t.Fatalf("sign-in: %d %s", code, out)
	}
	if out, code := run("", "status"); code != 0 || !strings.Contains(out, "Session: signed in") {
		t.Fatalf("status: %d %s", code, out)
	}
	if out, code := run("old-password\nnew-password-value\n", "password", "change", "--password-stdin"); code != 0 || !strings.Contains(out, "password changed") {
		t.Fatalf("password: %d %s", code, out)
	}
	if out, code := run("", "agents"); code == 0 || !strings.Contains(out, "not available") {
		t.Fatalf("agents: %d %s", code, out)
	}
	if _, code := run("", "sign-out"); code != 0 {
		t.Fatal("sign-out failed")
	}
	if out, code := run("", "status"); code == 0 || !strings.Contains(out, "not signed in") {
		t.Fatalf("signed-out status: %d %s", code, out)
	}
}

// TestCLIHostEnrollmentWorkflow is a literal, compiled-client acceptance
// fixture. The kernel API is intentionally represented only by HTTP here: it
// proves that clawctl does not acquire keys or reach hosts itself.
func TestCLIHostEnrollmentWorkflow(t *testing.T) {
	const enrollment = "owned-fixture-enrollment"
	var setupRequest struct {
		Name, Address, User string
		Labels              map[string]string
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cookie, err := r.Cookie("clawrium_session"); err != nil || cookie.Value != "fixture-session" {
			http.Error(w, `{"error":"session is invalid or expired"}`, http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/hosts/setup":
			if r.Method != http.MethodPost {
				t.Errorf("setup method = %s", r.Method)
			}
			if err := json.NewDecoder(r.Body).Decode(&setupRequest); err != nil {
				t.Errorf("decode setup: %v", err)
			}
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"enrollment_id":"owned-fixture-enrollment","setup":"curl -fsSL https://kernel.example/setup | sh","expires_at":"2030-01-02T03:04:05Z"}`))
		case "/api/hosts/host-a/validate":
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["enrollment_id"] != enrollment {
				http.Error(w, `{"error":"setup block has not run"}`, http.StatusBadRequest)
				return
			}
			_, _ = w.Write([]byte(`{"host":{"name":"host-a","kind":"host","address":"fixture.test:2222","labels":{"zone":"lab"},"platform":"ubuntu/x86_64","desired_state":"ready","actual_state":"verified"}}`))
		case "/api/hosts/host-a/initialize":
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["enrollment_id"] != enrollment {
				http.Error(w, `{"error":"setup block has not run"}`, http.StatusBadRequest)
				return
			}
			w.WriteHeader(http.StatusAccepted)
			_, _ = w.Write([]byte(`{"host":{"name":"host-a"},"operation":{"id":"initial-op"}}`))
		case "/api/hosts/host-a/logs/initial-op/follow":
			_, _ = w.Write([]byte("data: {\"line\":\"workflow initialize started\"}\n\nevent: complete\ndata: {\"status\":\"succeeded\"}\n\n"))
		case "/api/hosts":
			_, _ = w.Write([]byte(`{"hosts":[{"name":"host-a","platform":"ubuntu/x86_64","desired_state":"ready","actual_state":"ready"}]}`))
		case "/api/hosts/host-a":
			_, _ = w.Write([]byte(`{"host":{"name":"host-a","kind":"host","address":"fixture.test:2222","labels":{"zone":"lab"},"platform":"ubuntu/x86_64","desired_state":"ready","actual_state":"ready"}}`))
		case "/api/hosts/host-a/logs":
			_, _ = w.Write([]byte(`{"id":"host-a","operations":[{"id":"initial-op","type":"initialize","status":"succeeded","started_at":"2030-01-02T03:04:05Z","duration_ms":1,"lines":["workflow initialize succeeded"]}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	bin := filepath.Join(t.TempDir(), "clawctl")
	build := exec.Command("go", "build", "-o", bin, "github.com/ric03uec/clawrium/backend/client/cmd/clawctl")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build CLI: %v: %s", err, out)
	}
	configDir := filepath.Join(t.TempDir(), "config")
	t.Setenv("CLAWRIUM_CONFIG_DIR", configDir)
	if err := config.Save(config.State{Server: server.URL, Token: "fixture-session"}); err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) (string, int) {
		t.Helper()
		cmd := exec.Command(bin, args...)
		cmd.Env = append(os.Environ(), "CLAWRIUM_CONFIG_DIR="+configDir)
		out, err := cmd.CombinedOutput()
		if err == nil {
			return string(out), 0
		}
		if exit, ok := err.(*exec.ExitError); ok {
			return string(out), exit.ExitCode()
		}
		t.Fatal(err)
		return "", -1
	}
	if out, code := run("host", "create", "fixture.test", "--port", "2222", "--user", "ubuntu", "--alias", "host-a", "--label", "zone=lab"); code != 0 || !strings.Contains(out, "Run this setup block") || !strings.Contains(out, enrollment) {
		t.Fatalf("create: %d %s", code, out)
	}
	if setupRequest.Name != "host-a" || setupRequest.Address != "fixture.test:2222" || setupRequest.User != "ubuntu" || setupRequest.Labels["zone"] != "lab" {
		t.Fatalf("unexpected setup request: %#v", setupRequest)
	}
	if out, code := run("host", "validate", "host-a", enrollment); code != 0 || !strings.Contains(out, "Actual state: verified") {
		t.Fatalf("validate: %d %s", code, out)
	}
	if out, code := run("host", "initialize", "host-a", enrollment); code != 0 || !strings.Contains(out, "workflow initialize started") {
		t.Fatalf("initialize: %d %s", code, out)
	}
	if out, code := run("host", "list"); code != 0 || !strings.Contains(out, "host-a ubuntu/x86_64 ready ready") {
		t.Fatalf("list: %d %s", code, out)
	}
	if out, code := run("host", "describe", "host-a"); code != 0 || !strings.Contains(out, "Address: fixture.test:2222") {
		t.Fatalf("describe: %d %s", code, out)
	}
	if out, code := run("host", "logs", "host-a"); code != 0 || !strings.Contains(out, "workflow initialize succeeded") {
		t.Fatalf("logs: %d %s", code, out)
	}
	if out, code := run("host", "validate", "host-a", "wrong"); code == 0 || !strings.Contains(out, "setup block has not run") {
		t.Fatalf("validation failure: %d %s", code, out)
	}
}

// TestCLIHostDelete is a compiled-client acceptance fixture. It proves the
// terminal confirmation boundary and request shape without giving the client
// any direct access to the server's host state or SSH material.
func TestCLIHostDelete(t *testing.T) {
	var deletes atomic.Int32
	var forceQuery atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cookie, err := r.Cookie("clawrium_session"); err != nil || cookie.Value != "fixture-session" {
			http.Error(w, `{"error":"session is invalid or expired"}`, http.StatusUnauthorized)
			return
		}
		if r.Method == http.MethodGet && (r.URL.Path == "/api/hosts/host-a" || r.URL.Path == "/api/hosts/host-b") {
			writeJSON := map[string]any{"host": map[string]any{"name": strings.TrimPrefix(r.URL.Path, "/api/hosts/"), "sandboxes": []map[string]string{{"identifier": "fixture-sandbox"}}}}
			_ = json.NewEncoder(w).Encode(writeJSON)
			return
		}
		if (r.URL.Path != "/api/hosts/host-a" && r.URL.Path != "/api/hosts/host-b") || r.Method != http.MethodDelete {
			http.NotFound(w, r)
			return
		}
		var confirmed struct {
			Sandboxes []string `json:"sandboxes"`
		}
		if err := json.NewDecoder(r.Body).Decode(&confirmed); err != nil || len(confirmed.Sandboxes) != 1 || confirmed.Sandboxes[0] != "fixture-sandbox" {
			http.Error(w, "incorrect confirmed inventory", http.StatusConflict)
			return
		}
		deletes.Add(1)
		if r.URL.Query().Get("force") == "true" {
			forceQuery.Store(true)
			if r.URL.Path == "/api/hosts/host-b" {
				_, _ = w.Write([]byte(`{"deleted":true,"name":"host-b"}`))
				return
			}
			_, _ = w.Write([]byte(`{"deleted":true,"name":"host-a","cleanupCommand":"fixture-admin revoke host-a"}`))
			return
		}
		_, _ = w.Write([]byte(`{"deleted":true,"name":"host-a"}`))
	}))
	defer server.Close()
	bin := filepath.Join(t.TempDir(), "clawctl")
	build := exec.Command("go", "build", "-o", bin, "github.com/ric03uec/clawrium/backend/client/cmd/clawctl")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build CLI: %v: %s", err, out)
	}
	configDir := filepath.Join(t.TempDir(), "config")
	t.Setenv("CLAWRIUM_CONFIG_DIR", configDir)
	if err := config.Save(config.State{Server: server.URL, Token: "fixture-session"}); err != nil {
		t.Fatal(err)
	}
	run := func(input string, args ...string) (string, int) {
		t.Helper()
		cmd := exec.Command(bin, args...)
		cmd.Env = append(os.Environ(), "CLAWRIUM_CONFIG_DIR="+configDir)
		cmd.Stdin = strings.NewReader(input)
		out, err := cmd.CombinedOutput()
		if err == nil {
			return string(out), 0
		}
		if exit, ok := err.(*exec.ExitError); ok {
			return string(out), exit.ExitCode()
		}
		t.Fatal(err)
		return "", -1
	}
	if out, code := run("wrong-host\n", "host", "delete", "host-a"); code == 0 || !strings.Contains(out, "host deletion declined") {
		t.Fatalf("declined deletion: %d %s", code, out)
	}
	if got := deletes.Load(); got != 0 {
		t.Fatalf("declined deletion made %d requests", got)
	}
	if out, code := run("", "host", "delete", "host-a", "--confirm-name", "host-a"); code != 0 || !strings.Contains(out, "Deleted host: host-a") {
		t.Fatalf("typed deletion: %d %s", code, out)
	}
	if out, code := run("", "host", "delete", "host-a", "--force", "--confirm-name", "wrong-host"); code == 0 || !strings.Contains(out, "host deletion declined") {
		t.Fatalf("declined forced deletion: %d %s", code, out)
	}
	if got := deletes.Load(); got != 1 {
		t.Fatalf("declined forced deletion made %d requests, want 1", got)
	}
	if out, code := run("", "host", "delete", "host-a", "--force", "--confirm-name", "host-a"); code != 0 || !strings.Contains(out, "Operator cleanup command:\nfixture-admin revoke host-a") {
		t.Fatalf("forced deletion: %d %s", code, out)
	}
	if out, code := run("", "host", "delete", "host-b", "--force", "--confirm-name", "host-b"); code == 0 || !strings.Contains(out, "missing cleanup command") {
		t.Fatalf("forced deletion without cleanup: %d %s", code, out)
	}
	if got := deletes.Load(); got != 3 || !forceQuery.Load() {
		t.Fatalf("delete requests=%d force=%t, want 3 and true", got, forceQuery.Load())
	}
}

// TestCLIHostUpdates exercises the literal compiled client request shapes. It
// also keeps machine identity confirmation a server-bound two-request flow.
func TestCLIHostUpdates(t *testing.T) {
	var patched []map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cookie, err := r.Cookie("clawrium_session"); err != nil || cookie.Value != "fixture-session" {
			http.Error(w, `{"error":"session is invalid or expired"}`, http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/hosts/host-a":
			if r.Method == http.MethodGet {
				_, _ = w.Write([]byte(`{"host":{"name":"host-a","address":"old.test:2222","labels":{"zone":"lab"}}}`))
				return
			}
			if r.Method != http.MethodPatch {
				http.NotFound(w, r)
				return
			}
			var patch map[string]any
			_ = json.NewDecoder(r.Body).Decode(&patch)
			patched = append(patched, patch)
			if patch["address"] == "new.test:2222" && patch["confirmationToken"] == nil {
				w.WriteHeader(http.StatusConflict)
				_, _ = w.Write([]byte(`{"error":"machine identity changed","candidate":{"address":"new.test:2222","machine_identity":"candidate-machine","platform":"ubuntu/x86_64"},"confirmationToken":"candidate-bound-token"}`))
				return
			}
			if patch["confirmationToken"] != nil && (patch["confirmIdentity"] != "host-a" || patch["confirmationToken"] != "candidate-bound-token") {
				http.Error(w, `{"error":"identity confirmation rejected"}`, http.StatusConflict)
				return
			}
			_, _ = w.Write([]byte(`{"host":{"name":"host-b","address":"new.test:2222","labels":{"role":"worker"}}}`))
		case "/api/hosts/host-a/reinitialize", "/api/hosts/host-a/rotate-key":
			if r.Method != http.MethodPost {
				t.Errorf("operation method = %s", r.Method)
			}
			w.WriteHeader(http.StatusAccepted)
			_, _ = w.Write([]byte(`{"id":"update-op"}`))
		case "/api/hosts/host-a/logs/update-op/follow":
			_, _ = w.Write([]byte("data: {\"line\":\"operation running\"}\n\nevent: complete\ndata: {\"status\":\"succeeded\"}\n\n"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	bin := filepath.Join(t.TempDir(), "clawctl")
	if out, err := exec.Command("go", "build", "-o", bin, "github.com/ric03uec/clawrium/backend/client/cmd/clawctl").CombinedOutput(); err != nil {
		t.Fatalf("build CLI: %v: %s", err, out)
	}
	configDir := filepath.Join(t.TempDir(), "config")
	t.Setenv("CLAWRIUM_CONFIG_DIR", configDir)
	if err := config.Save(config.State{Server: server.URL, Token: "fixture-session"}); err != nil {
		t.Fatal(err)
	}
	runInput := func(input string, args ...string) (string, int) {
		cmd := exec.Command(bin, args...)
		cmd.Env = append(os.Environ(), "CLAWRIUM_CONFIG_DIR="+configDir)
		cmd.Stdin = strings.NewReader(input)
		out, err := cmd.CombinedOutput()
		if err == nil {
			return string(out), 0
		}
		return string(out), err.(*exec.ExitError).ExitCode()
	}
	run := func(args ...string) (string, int) { return runInput("", args...) }
	if out, code := run("host", "edit", "host-a", "--name", "host-b", "--address", "new.test:2222", "--label", "role=worker", "--remove-label", "zone", "--confirm-name", "host-a"); code != 0 || !strings.Contains(out, "Name: host-b") {
		t.Fatalf("edit: %d %s", code, out)
	}
	if len(patched) != 2 || patched[0]["confirmationToken"] != nil || patched[1]["confirmationToken"] != "candidate-bound-token" || patched[1]["confirmIdentity"] != "host-a" {
		t.Fatalf("identity confirmation requests = %#v", patched)
	}
	if out, code := runInput("host-a\n", "host", "edit", "host-a", "--address", "new.test:2222"); code != 0 || !strings.Contains(out, "Proposed address: new.test:2222") || !strings.Contains(out, "Candidate machine identity:") {
		t.Fatalf("interactive identity confirmation: %d %s", code, out)
	}
	if out, code := run("host", "reinitialize", "host-a"); code != 0 || !strings.Contains(out, "operation running") {
		t.Fatalf("reinitialize: %d %s", code, out)
	}
	if out, code := run("host", "rotate-key", "host-a"); code != 0 || !strings.Contains(out, "operation running") {
		t.Fatalf("rotate-key: %d %s", code, out)
	}
}

func TestCLIHostStatusUsesExplicitCheckAndPreservesReads(t *testing.T) {
	var checked atomic.Int32
	const observed = "2030-01-02T03:04:05Z"
	ready := `{"name":"status-host","address":"fixture.test:2222","platform":"ubuntu/x86_64","desired_state":"ready","actual_state":"ready","readiness":"ready","last_checked_at":"2030-01-02T03:04:05Z","last_observed_at":"2030-01-02T03:04:05Z","observation_age_seconds":7,"observation":{"reachable":true,"platform":{"os":"ubuntu","architecture":"x86_64"},"cpu":{"logical_cores":4},"memory":{"total_bytes":1024},"disk":{"path":"/","total_bytes":2048,"free_bytes":1024},"managed_state":"present"}}`
	unreachable := `{"name":"status-host","address":"fixture.test:2222","platform":"ubuntu/x86_64","desired_state":"ready","actual_state":"unreachable","readiness":"unreachable","last_checked_at":"2030-01-02T03:05:05Z","last_observed_at":"2030-01-02T03:04:05Z","observation_age_seconds":67,"observation":{"reachable":false,"reason":"host unreachable"},"last_known_observation":{"reachable":true,"managed_state":"present"}}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cookie, err := r.Cookie("clawrium_session"); err != nil || cookie.Value != "fixture-session" {
			http.Error(w, `{"error":"session is invalid or expired"}`, http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/hosts":
			_, _ = w.Write([]byte(`{"hosts":[` + ready + `]}`))
		case "/api/hosts/status-host":
			_, _ = w.Write([]byte(`{"host":` + ready + `}`))
		case "/api/hosts/status-host/check":
			if r.Method != http.MethodPost {
				t.Errorf("check method = %s", r.Method)
			}
			checked.Add(1)
			_, _ = w.Write([]byte(`{"host":` + unreachable + `}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	bin := filepath.Join(t.TempDir(), "clawctl")
	if out, err := exec.Command("go", "build", "-o", bin, "github.com/ric03uec/clawrium/backend/client/cmd/clawctl").CombinedOutput(); err != nil {
		t.Fatalf("build CLI: %v: %s", err, out)
	}
	configDir := filepath.Join(t.TempDir(), "config")
	t.Setenv("CLAWRIUM_CONFIG_DIR", configDir)
	if err := config.Save(config.State{Server: server.URL, Token: "fixture-session"}); err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) (string, int) {
		cmd := exec.Command(bin, args...)
		cmd.Env = append(os.Environ(), "CLAWRIUM_CONFIG_DIR="+configDir)
		out, err := cmd.CombinedOutput()
		if err == nil {
			return string(out), 0
		}
		return string(out), err.(*exec.ExitError).ExitCode()
	}
	if out, code := run("hosts"); code != 0 || !strings.Contains(out, "fixture.test:2222") || !strings.Contains(out, "last observed="+observed) {
		t.Fatalf("readable list: %d %s", code, out)
	}
	if out, code := run("host", "list", "--json"); code != 0 || !json.Valid([]byte(out)) || !strings.Contains(out, `"logical_cores":4`) {
		t.Fatalf("json list: %d %s", code, out)
	}
	if out, code := run("host", "describe", "status-host", "--json"); code != 0 || !json.Valid([]byte(out)) || !strings.Contains(out, `"last_observed_at":"`+observed) {
		t.Fatalf("json describe: %d %s", code, out)
	}
	if count := checked.Load(); count != 0 {
		t.Fatalf("passive reads checked host %d times", count)
	}
	if out, code := run("host", "check", "status-host"); code == 0 || !strings.Contains(out, "host unreachable") || !strings.Contains(out, "Last known observation") {
		t.Fatalf("unreachable check: %d %s", code, out)
	}
	if count := checked.Load(); count != 1 {
		t.Fatalf("check requests = %d, want 1", count)
	}
}

func TestCLIHostCheckAllowsBoundedStatusPlaybookTime(t *testing.T) {
	const response = `{"host":{"name":"slow-status","address":"fixture.test:2222","desired_state":"ready","actual_state":"ready","readiness":"ready","observation":{"reachable":true}}}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/hosts/slow-status/check" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		// This crosses the ordinary five-second transport deadline while
		// remaining comfortably inside the kernel's bounded status operation.
		time.Sleep(timeout + 150*time.Millisecond)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(response))
	}))
	defer server.Close()
	bin := filepath.Join(t.TempDir(), "clawctl")
	if out, err := exec.Command("go", "build", "-o", bin, "github.com/ric03uec/clawrium/backend/client/cmd/clawctl").CombinedOutput(); err != nil {
		t.Fatalf("build CLI: %v: %s", err, out)
	}
	configDir := filepath.Join(t.TempDir(), "config")
	t.Setenv("CLAWRIUM_CONFIG_DIR", configDir)
	if err := config.Save(config.State{Server: server.URL, Token: "fixture-session"}); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(bin, "host", "check", "slow-status")
	cmd.Env = append(os.Environ(), "CLAWRIUM_CONFIG_DIR="+configDir)
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "Name: slow-status") {
		t.Fatalf("bounded check: %v %s", err, out)
	}
}

func TestHealthAndSessionResponseValidation(t *testing.T) {
	if validHealth(health{Status: "healthy", Version: "26.12.1", Database: "connected"}) == false {
		t.Fatal("valid health rejected")
	}
	if validHealth(health{Status: "healthy"}) {
		t.Fatal("malformed health accepted")
	}
	response := httptest.NewRecorder()
	response.Header().Set("Content-Type", "application/json")
	_, _ = response.Write([]byte(`{"status":"unexpected"}`))
	if validSession(response.Result()) {
		t.Fatal("malformed session accepted")
	}
}

func TestNormalizeServerURLRejectsNonBaseURLs(t *testing.T) {
	for _, raw := range []string{"ftp://server", "http://user@server", "http://server/a", "http://server/?q=x", "http://server/#x", "server"} {
		if _, err := normalizeServerURL(raw); err == nil {
			t.Errorf("accepted %q", raw)
		}
	}
	got, err := normalizeServerURL("https://example.test/")
	if err != nil || got != "https://example.test" {
		t.Fatalf("got %q, %v", got, err)
	}
}

func TestClientSuppressesRedirectAndDoesNotForwardToken(t *testing.T) {
	redirected := false
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		redirected = true
		if _, err := r.Cookie("clawrium_session"); err == nil {
			t.Error("token leaked to redirect target")
		}
	}))
	defer other.Close()
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, other.URL, http.StatusFound) }))
	defer origin.Close()
	c, err := newClient(config.State{Server: origin.URL, Token: "private-token"})
	if err != nil {
		t.Fatal(err)
	}
	r, err := c.request(t.Context(), http.MethodGet, "/api/auth/session", nil, true)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Body.Close()
	if r.StatusCode != http.StatusFound {
		t.Fatalf("status %d", r.StatusCode)
	}
	if redirected {
		t.Fatal("client followed redirect")
	}
}

// TestCLIPublicAndPrivateTLSBoundary exercises the compiled client, rather
// than newClient directly.  In particular, it makes the persisted CA path and
// its failure modes part of the command-line contract.
func TestCLIPublicAndPrivateTLSBoundary(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/healthz":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"status":"healthy","version":"26.12.9","database":"connected"}`))
		case "/api/auth/session":
			if cookie, err := r.Cookie("clawrium_session"); err != nil || cookie.Value != "test-session" {
				http.Error(w, `{"error":"session is invalid or expired"}`, http.StatusUnauthorized)
				return
			}
			_, _ = w.Write([]byte(`{"status":"signed in"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	writeServerCert := func(name string, source *httptest.Server) string {
		t.Helper()
		cert, err := x509.ParseCertificate(source.Certificate().Raw)
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(t.TempDir(), name)
		if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Raw}), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	writeUnrelatedCA := func() string {
		t.Helper()
		key, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			t.Fatal(err)
		}
		template := &x509.Certificate{
			SerialNumber:          big.NewInt(1),
			Subject:               pkix.Name{CommonName: "unrelated test CA"},
			NotBefore:             time.Now().Add(-time.Minute),
			NotAfter:              time.Now().Add(time.Hour),
			IsCA:                  true,
			BasicConstraintsValid: true,
			KeyUsage:              x509.KeyUsageCertSign,
		}
		der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
		if err != nil {
			t.Fatal(err)
		}
		if sha256.Sum256(der) == sha256.Sum256(server.Certificate().Raw) {
			t.Fatal("generated unrelated CA has the server certificate fingerprint")
		}
		path := filepath.Join(t.TempDir(), "unrelated-ca.pem")
		if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	caFile := writeServerCert("server-ca.pem", server)
	unrelatedCA := writeUnrelatedCA()

	bin := filepath.Join(t.TempDir(), "clawctl")
	build := exec.Command("go", "build", "-o", bin, "github.com/ric03uec/clawrium/backend/client/cmd/clawctl")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build CLI: %v: %s", err, out)
	}
	configDir := filepath.Join(t.TempDir(), "config")
	run := func(dir string, args ...string) (string, int) {
		t.Helper()
		cmd := exec.Command(bin, args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "CLAWRIUM_CONFIG_DIR="+configDir)
		out, err := cmd.CombinedOutput()
		if err == nil {
			return string(out), 0
		}
		if exit, ok := err.(*exec.ExitError); ok {
			return string(out), exit.ExitCode()
		}
		t.Fatal(err)
		return "", -1
	}
	mustFail := func(want string, args ...string) {
		t.Helper()
		out, code := run("", args...)
		if code == 0 || !strings.Contains(out, want) {
			t.Fatalf("%v: exit %d, output %s", args, code, out)
		}
	}

	// A private TLS endpoint is not trusted just because it was selected.
	if out, code := run("", "server", "set", server.URL); code != 0 || !strings.Contains(out, "server selected") {
		t.Fatalf("set private TLS server: %d %s", code, out)
	}
	mustFail("x509", "status")

	// Store a relative input as an absolute path, then run from another CWD.
	selectDir := t.TempDir()
	localCA := filepath.Join(selectDir, "private-ca.pem")
	data, err := os.ReadFile(caFile)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(localCA, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if out, code := run(selectDir, "server", "set", server.URL, "--ca-file", "private-ca.pem"); code != 0 || !strings.Contains(out, "server selected") {
		t.Fatalf("set private CA: %d %s", code, out)
	}
	t.Setenv("CLAWRIUM_CONFIG_DIR", configDir)
	saved, err := config.Load()
	if err != nil || saved.CAFile != localCA {
		t.Fatalf("saved CA path = %q, %v; want %q", saved.CAFile, err, localCA)
	}
	saved.Token = "test-session"
	if err := config.Save(saved); err != nil {
		t.Fatal(err)
	}
	if out, code := run(t.TempDir(), "status"); code != 0 || !strings.Contains(out, "Server:") {
		t.Fatalf("status with saved private CA: %d %s", code, out)
	}

	// An explicit but unrelated root must not fall back to system trust.
	if out, code := run("", "server", "set", server.URL, "--ca-file", unrelatedCA); code != 0 || !strings.Contains(out, "server selected") {
		t.Fatalf("set unrelated CA: %d %s", code, out)
	}
	mustFail("x509", "status")

	// A saved explicit root is fail-closed if it later stops being usable.
	if out, code := run("", "server", "set", server.URL, "--ca-file", caFile); code != 0 {
		t.Fatalf("restore private CA: %d %s", code, out)
	}
	if err := os.Remove(caFile); err != nil {
		t.Fatal(err)
	}
	mustFail("read private CA file", "status")
	if err := os.WriteFile(caFile, []byte("not a certificate"), 0o600); err != nil {
		t.Fatal(err)
	}
	mustFail("contains no certificate", "status")

	prior := config.State{Server: "https://prior.example.test", Token: "existing-session", CAFile: unrelatedCA}
	if err := config.Save(prior); err != nil {
		t.Fatal(err)
	}
	missing := filepath.Join(t.TempDir(), "missing.pem")
	mustFail("read private CA file", "server", "set", server.URL, "--ca-file", missing)
	if got, err := config.Load(); err != nil || got != prior {
		t.Fatalf("missing CA changed state: %#v, %v", got, err)
	}
	bad := filepath.Join(t.TempDir(), "bad.pem")
	if err := os.WriteFile(bad, []byte("not a certificate"), 0o600); err != nil {
		t.Fatal(err)
	}
	mustFail("contains no certificate", "server", "set", server.URL, "--ca-file", bad)
	if got, err := config.Load(); err != nil || got != prior {
		t.Fatalf("malformed CA changed state: %#v, %v", got, err)
	}
	mustFail("requires an https server URL", "server", "set", "http://127.0.0.1:8080", "--ca-file", unrelatedCA)
	if got, err := config.Load(); err != nil || got != prior {
		t.Fatalf("HTTP CA option changed state: %#v, %v", got, err)
	}
}

// These execute the built client rather than calling helpers so exit status,
// diagnostics, and persisted token behavior remain part of the contract.
func TestCLIAuthenticationAndStatusRegressions(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "clawctl")
	build := exec.Command("go", "build", "-o", bin, "github.com/ric03uec/clawrium/backend/client/cmd/clawctl")
	build.Env = append(os.Environ(), "CGO_ENABLED=0")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build CLI: %v: %s", err, out)
	}
	run := func(configDir, input string, args ...string) (string, int) {
		cmd := exec.Command(bin, args...)
		cmd.Env = append(os.Environ(), "CLAWRIUM_CONFIG_DIR="+configDir)
		cmd.Stdin = strings.NewReader(input)
		out, err := cmd.CombinedOutput()
		if err == nil {
			return string(out), 0
		}
		if exit, ok := err.(*exec.ExitError); ok {
			return string(out), exit.ExitCode()
		}
		t.Fatal(err)
		return "", -1
	}
	withServer := func(t *testing.T, healthBody string, healthCode, sessionCode int, sessionBody string) (string, string) {
		t.Helper()
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/healthz":
				w.WriteHeader(healthCode)
				_, _ = w.Write([]byte(healthBody))
			case "/api/auth/session":
				w.WriteHeader(sessionCode)
				_, _ = w.Write([]byte(sessionBody))
			default:
				http.NotFound(w, r)
			}
		}))
		t.Cleanup(server.Close)
		dir := filepath.Join(t.TempDir(), "config")
		t.Setenv("CLAWRIUM_CONFIG_DIR", dir)
		if err := config.Save(config.State{Server: server.URL, Token: "stale-token"}); err != nil {
			t.Fatal(err)
		}
		return dir, server.URL
	}

	t.Run("sign-in rejects no-new-cookie without replacing stale token", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/api/auth/sign-in" {
				w.WriteHeader(http.StatusOK)
				return
			}
			http.NotFound(w, r)
		}))
		defer server.Close()
		dir := filepath.Join(t.TempDir(), "config")
		t.Setenv("CLAWRIUM_CONFIG_DIR", dir)
		if err := config.Save(config.State{Server: server.URL, Token: "stale-token"}); err != nil {
			t.Fatal(err)
		}
		out, code := run(dir, "password-value\n", "sign-in", "--password-stdin")
		if code == 0 || !strings.Contains(out, "did not issue a session") {
			t.Fatalf("no-cookie sign-in: %d %s", code, out)
		}
		state, err := config.Load()
		if err != nil || state.Token != "stale-token" {
			t.Fatalf("stale token was changed: %#v, %v", state, err)
		}
	})

	for _, test := range []struct {
		name, health            string
		healthCode, sessionCode int
		session, want           string
	}{
		{"expired session", `{"status":"healthy","version":"26.12.1","database":"connected"}`, 200, 401, `{"error":"expired"}`, "not signed in; run 'clawctl sign-in'"},
		{"health unavailable", `{"error":"down"}`, 503, 200, `{"status":"signed in"}`, "health check failed"},
		{"session unavailable", `{"status":"healthy","version":"26.12.1","database":"connected"}`, 200, 503, `{"error":"down"}`, "session check failed"},
		{"malformed health", `{}`, 200, 200, `{"status":"signed in"}`, "malformed response"},
		{"malformed session", `{"status":"healthy","version":"26.12.1","database":"connected"}`, 200, 200, `{}`, "malformed response"},
	} {
		t.Run(test.name, func(t *testing.T) {
			dir, _ := withServer(t, test.health, test.healthCode, test.sessionCode, test.session)
			out, code := run(dir, "", "status")
			if code == 0 || !strings.Contains(out, test.want) {
				t.Fatalf("status: %d %s", code, out)
			}
		})
	}
	for _, test := range []struct{ name, version string }{{"incompatible", "26.13.1"}, {"malformed", "26.12.bad"}} {
		t.Run("version warning "+test.name, func(t *testing.T) {
			health := `{"status":"healthy","version":"` + test.version + `","database":"connected"}`
			dir, _ := withServer(t, health, 200, 200, `{"status":"signed in"}`)
			out, code := run(dir, "", "status")
			if code != 0 || !strings.Contains(out, "warning: client") {
				t.Fatalf("version status: %d %s", code, out)
			}
		})
	}
}
