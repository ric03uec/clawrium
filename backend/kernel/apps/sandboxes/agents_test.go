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
	r := agentRow{ID: "a", Name: "A", AgentType: "codex", Version: "1.0.0", Default: fallback, Provider: &provider, Removed: &removed, Sealed: []byte(sealed)}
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
		{"none", []agentRow{{ID: "a", Name: "A", AgentType: "codex", Version: "1.0.0"}}, ""},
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
	retyped := base()
	retyped[0].AgentType, retyped[1].AgentType = "pi", "pi"
	for name, changed := range map[string]plan{
		"replaced credential": planOf(replaced), "version": planOf(version), "another agent type": planOf(retyped), "provider taken off": planOf(base()[:1]), "agent deleted": nil,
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
	agent := &stepAgent{ID: "agent", Type: "codex", Version: "1.0.0"}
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
	if out, err := step(t, home, "prune", stepPayload{Kept: []stepAgent{{ID: "agent", Type: "codex"}}}); err != nil || out != "" {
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

func TestPiKeysArePlacedAsLiteralsForTheirService(t *testing.T) {
	// Pi reads "$NAME" as a variable and a leading "!" as a command.
	for key, stored := range map[string]string{"sk-made-up": "sk-made-up", "a$HOME${B}": "a$$HOME$${B}", "!rm -rf x": "$!rm -rf x", "!$x": "$!$$x"} {
		got, err := piAuth("openrouter-api-key", []byte(key))
		var file map[string]map[string]string
		if err != nil || json.Unmarshal(got, &file) != nil || file["openrouter"]["type"] != "api_key" || file["openrouter"]["key"] != stored {
			t.Errorf("%q: %s %v", key, got, err)
		}
	}
	for kind, service := range map[string]string{"codex-api-key": "openai", "claude-api-key": "anthropic"} {
		if got, err := piAuth(kind, []byte("k")); err != nil || string(got) != `{"`+service+`":{"key":"k","type":"api_key"}}` {
			t.Errorf("%s: %s %v", kind, got, err)
		}
	}
	if _, err := piAuth("codex-chatgpt", []byte("{}")); err == nil {
		t.Error("a ChatGPT sign-in was written for Pi")
	}
	// A short key of any service is kept out of messages too.
	for _, kind := range []string{"codex-api-key", "openrouter-api-key", "claude-api-key"} {
		if got := redactAll("refused sk-x today", secrets(kind, []byte("sk-x"))); got != "refused [redacted] today" {
			t.Errorf("%s: %q", kind, got)
		}
	}
}

func TestPiCredentialStepPlacesAndRemovesWhatPiReads(t *testing.T) {
	home := t.TempDir()
	agent := &stepAgent{ID: "agent", Type: "pi", Version: "1.0.0"}
	// Stands in for the pinned program's list of its own models.
	binary := filepath.Join(home, ".local/share/clawrium/pi/1.0.0/pi")
	if err := os.MkdirAll(filepath.Dir(binary), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(binary, []byte("#!/bin/sh\necho 'provider  model'\necho 'openai    known'\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(home, ".pi/agent")
	files := func() map[string]string {
		found := map[string]string{}
		err := filepath.Walk(filepath.Join(home, ".pi"), func(path string, info os.FileInfo, err error) error {
			if err != nil {
				return err
			}
			if info.Mode().Perm()&0o077 != 0 {
				t.Errorf("%s is readable by others: %v", path, info.Mode())
			}
			if !info.IsDir() {
				content, err := os.ReadFile(path)
				found[strings.TrimPrefix(path, dir+"/")] = string(content)
				return err
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		return found
	}
	key, err := piAuth("codex-api-key", []byte("sk-made-up"))
	if err != nil {
		t.Fatal(err)
	}
	held, err := piAuth("claude-api-key", []byte("sk-made-up-held"))
	if err != nil {
		t.Fatal(err)
	}
	place := func(payload stepPayload) map[string]string {
		t.Helper()
		if out, err := step(t, home, "credentials", payload); err != nil {
			t.Fatal(out, err)
		}
		return files()
	}
	got := place(stepPayload{Agent: agent, Provider: "openai", Model: "new-model", Auth: key, Held: map[string][]byte{"the key": held}})
	if len(got) != 4 || got["auth.json"] != string(key) || got["providers/the key.json"] != string(held) ||
		got["settings.json"] != `{"defaultProvider": "openai", "defaultModel": "new-model"}`+"\n" ||
		got["models.json"] != `{"providers": {"openai": {"models": [{"id": "new-model"}]}}}`+"\n" {
		t.Fatalf("placed: %q", got)
	}
	// A model Pi already lists needs no entry of its own.
	if got = place(stepPayload{Agent: agent, Provider: "openai", Model: "known", Auth: key}); len(got) != 2 || got["auth.json"] != string(key) {
		t.Fatalf("replaced: %q", got)
	}
	if got = place(stepPayload{Agent: agent}); len(got) != 0 {
		t.Fatalf("an agent with no provider keeps: %q", got)
	}
}

func TestPruneKeepsTheAgentThatStaysBesideOneThatLeaves(t *testing.T) {
	home := t.TempDir()
	placed := []string{".local/share/clawrium/codex-agent", ".codex/auth.json", ".local/share/clawrium/pi-agent", ".pi/agent/auth.json"}
	for _, path := range placed {
		full := filepath.Join(home, path)
		if err := os.MkdirAll(filepath.Dir(full), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte("agent\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	gone := func(path string) bool {
		_, err := os.Lstat(filepath.Join(home, path))
		return os.IsNotExist(err)
	}
	if out, err := step(t, home, "prune", stepPayload{Kept: []stepAgent{{ID: "agent", Type: "codex"}}}); err != nil || !strings.HasPrefix(out, "LOG removed agent agent") {
		t.Fatalf("prune: %q %v", out, err)
	}
	if gone(placed[0]) || gone(placed[1]) || !gone(placed[2]) || !gone(".pi") {
		t.Fatal("removing Pi did not leave Codex alone")
	}
	if out, err := step(t, home, "prune", stepPayload{}); err != nil {
		t.Fatal(out, err)
	}
	if !gone(".codex") || !gone(".local/share/clawrium") {
		t.Fatal("the last agent left something behind")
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
