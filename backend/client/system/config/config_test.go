package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSaveIsPrivateAndRoundTrips(t *testing.T) {
	t.Setenv("CLAWRIUM_CONFIG_DIR", t.TempDir()+"/clawrium")
	want := State{Server: "http://127.0.0.1:8080", Token: "opaque-session"}
	if err := Save(want); err != nil {
		t.Fatal(err)
	}
	got, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("got %#v, want %#v", got, want)
	}
	info, err := os.Stat(filepath.Join(os.Getenv("CLAWRIUM_CONFIG_DIR"), "clawctl.json"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("config mode = %o, want 600", info.Mode().Perm())
	}
}

func TestSaveCreatesFreshNestedConfigRoot(t *testing.T) {
	root := filepath.Join(t.TempDir(), "fresh", "linux-home", ".config", "clawrium")
	t.Setenv("CLAWRIUM_CONFIG_DIR", root)
	if err := Save(State{Server: "http://127.0.0.1:8080"}); err != nil {
		t.Fatalf("Save fresh nested root: %v", err)
	}
	info, err := os.Stat(root)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o700 {
		t.Fatalf("directory mode = %o, want 700", info.Mode().Perm())
	}
	if _, err := Load(); err != nil {
		t.Fatalf("Load fresh config: %v", err)
	}
}

func TestLoadRejectsUnsafeConfig(t *testing.T) {
	d := t.TempDir()
	t.Setenv("CLAWRIUM_CONFIG_DIR", d)
	p := filepath.Join(d, "clawctl.json")
	if err := os.WriteFile(p, []byte(`{"server":"http://example.test"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(); err == nil {
		t.Fatal("unsafe config was accepted")
	}
}

func TestLoadRejectsCredentialSymlink(t *testing.T) {
	d := t.TempDir()
	t.Setenv("CLAWRIUM_CONFIG_DIR", d)
	target := filepath.Join(d, "target")
	if err := os.WriteFile(target, []byte(`{"server":"http://example.test"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(d, "clawctl.json")); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(); err == nil {
		t.Fatal("credential symlink was accepted")
	}
}

func TestSaveRejectsUnsafeExistingCredentialTarget(t *testing.T) {
	d := t.TempDir()
	t.Setenv("CLAWRIUM_CONFIG_DIR", d)
	if err := os.Symlink(filepath.Join(d, "elsewhere"), filepath.Join(d, "clawctl.json")); err != nil {
		t.Fatal(err)
	}
	if err := Save(State{Server: "http://127.0.0.1:8080"}); err == nil {
		t.Fatal("Save replaced a symlink")
	}
}
