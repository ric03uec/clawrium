package sandboxes

// Kernel contracts for what a sandbox run applies, and for the steps that put
// an agent on a host, run here against a throwaway home directory.

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func row(provider, fallback string, removed bool, sealed string) agentRow {
	kind, model := "codex-api-key", "model-"+provider
	r := agentRow{ID: "a", Name: "A", Version: "1.0.0", Default: fallback, Provider: &provider, Removed: &removed, Sealed: []byte(sealed)}
	if !removed {
		r.Type, r.Model = &kind, &model
	}
	return r
}

func TestPlanUsesTheDefaultOrTheProviderThatFollowsARemovedOne(t *testing.T) {
	for _, c := range []struct {
		name string
		rows []agentRow
		want string
	}{
		{"default", []agentRow{row("one", "two", false, "1"), row("two", "two", false, "2")}, "two"},
		{"removed default", []agentRow{row("one", "two", false, "1"), row("two", "two", true, ""), row("three", "two", false, "3")}, "three"},
		{"removed last default wraps", []agentRow{row("one", "two", false, "1"), row("two", "two", true, "")}, "one"},
		{"all removed", []agentRow{row("one", "one", true, "")}, ""},
		{"none", []agentRow{{ID: "a", Name: "A", Version: "1.0.0"}}, ""},
	} {
		got := planOf(c.rows)
		if len(got) != 1 {
			t.Fatalf("%s: %d agents", c.name, len(got))
		}
		name := ""
		if len(got[0].Providers) > 0 {
			name = got[0].Providers[got[0].Default].Name
		}
		if name != c.want {
			t.Errorf("%s: default %q, want %q", c.name, name, c.want)
		}
		if (got.warning() != "") != (c.want == "") {
			t.Errorf("%s: warning %q", c.name, got.warning())
		}
	}
}

func TestPlanFingerprintFollowsOnlyWhatReachesTheHost(t *testing.T) {
	base := func() []agentRow {
		return []agentRow{row("one", "one", false, "1"), row("two", "one", false, "2")}
	}
	first := planOf(base()).fingerprint()
	renamed := base()
	renamed[0].Name, renamed[1].Name = "B", "B"
	if planOf(renamed).fingerprint() != first {
		t.Error("a rename changed the fingerprint")
	}
	replaced := base()
	replaced[1].Sealed = []byte("2 again")
	version := base()
	version[0].Version, version[1].Version = "1.0.1", "1.0.1"
	for name, changed := range map[string]plan{
		"replaced credential": planOf(replaced), "version": planOf(version), "provider taken off": planOf(base()[:1]), "agent deleted": nil,
	} {
		if changed.fingerprint() == first {
			t.Errorf("%s did not change the fingerprint", name)
		}
	}
}

// step runs the host program as the kernel sends it, with home as the sandbox
// user's home.
func step(t *testing.T, home, name string, payload stepPayload) (string, error) {
	t.Helper()
	encoded, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	command := exec.Command("python3", "-", name, "agent")
	command.Env = []string{"HOME=" + home, "PATH=/usr/bin:/bin"}
	command.Stdin = strings.NewReader("PAYLOAD = '" + base64.StdEncoding.EncodeToString(encoded) + "'\n" + agentStepScript)
	out, err := command.CombinedOutput()
	return string(out), err
}

func TestCredentialStepPlacesEachCredentialOnceAndRemovesTheRest(t *testing.T) {
	home := t.TempDir()
	agent := &stepAgent{ID: "agent", Version: "1.0.0"}
	files := func() map[string]string {
		found := map[string]string{}
		err := filepath.Walk(filepath.Join(home, ".codex"), func(path string, info os.FileInfo, err error) error {
			if err != nil {
				return err
			}
			if info.Mode().Perm()&0o077 != 0 {
				t.Errorf("%s is readable by others: %v", path, info.Mode())
			}
			if !info.IsDir() {
				content, err := os.ReadFile(path)
				found[strings.TrimPrefix(path, home+"/.codex/")] = string(content)
				return err
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		return found
	}
	signIn := []byte("{\"tokens\": \"kept byte for byte\"}\r\n\n")
	key, err := codexAuth(apiKeyType, []byte("sk-made-up"))
	if err != nil {
		t.Fatal(err)
	}
	if out, err := step(t, home, "credentials", stepPayload{Agent: agent, Model: "m", Auth: signIn, Held: map[string][]byte{"the key": key}}); err != nil {
		t.Fatal(out, err)
	}
	got := files()
	if len(got) != 3 || got["auth.json"] != string(signIn) || got["providers/the key.json"] != `{"OPENAI_API_KEY":"sk-made-up","auth_mode":"apikey"}` || got["config.toml"] != "model = \"m\"\n" {
		t.Fatalf("placed: %q", got)
	}
	if out, err := step(t, home, "credentials", stepPayload{Agent: agent, Model: "n", Auth: key}); err != nil {
		t.Fatal(out, err)
	}
	if got = files(); len(got) != 2 || got["auth.json"] != string(key) || got["config.toml"] != "model = \"n\"\n" {
		t.Fatalf("replaced: %q", got)
	}
	if out, err := step(t, home, "credentials", stepPayload{Agent: agent}); err != nil {
		t.Fatal(out, err)
	}
	if got = files(); len(got) != 0 {
		t.Fatalf("an agent with no provider keeps: %q", got)
	}
}

func TestPruneRemovesAnAgentThatIsNoLongerInTheSandbox(t *testing.T) {
	home := t.TempDir()
	marker := filepath.Join(home, ".local/share/clawrium/codex-agent")
	for _, path := range []string{marker, filepath.Join(home, ".codex/auth.json")} {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("agent\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if out, err := step(t, home, "prune", stepPayload{Agent: &stepAgent{ID: "agent"}}); err != nil || out != "" {
		t.Fatalf("the agent still there was touched: %q %v", out, err)
	}
	if out, err := step(t, home, "prune", stepPayload{}); err != nil || !strings.HasPrefix(out, "LOG removed agent agent") {
		t.Fatalf("prune: %q %v", out, err)
	}
	for _, gone := range []string{marker, filepath.Join(home, ".codex")} {
		if _, err := os.Lstat(gone); !os.IsNotExist(err) {
			t.Errorf("%s survived: %v", gone, err)
		}
	}
}

func TestSecretsOfASignInFileAreItsValues(t *testing.T) {
	found := secrets("codex-chatgpt", []byte(`{"tokens":{"access_token":"made-up-access-token"},"last_refresh":null}`))
	if len(found) != 1 || found[0] != "made-up-access-token" {
		t.Fatalf("%q", found)
	}
	if got := redactAll("refused made-up-access-token today", found); got != "refused [redacted] today" {
		t.Fatalf("%q", got)
	}
}
