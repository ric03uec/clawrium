package clawctl

import (
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ric03uec/clawrium/backend/client/system/config"
)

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
