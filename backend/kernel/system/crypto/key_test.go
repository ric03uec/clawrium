package crypto

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEnsureKeyCreatesOnceAndRejectsReplacement(t *testing.T) {
	path := filepath.Join(t.TempDir(), "private", "encryption.key")
	if err := EnsureKey(path); err != nil {
		t.Fatalf("first install: %v", err)
	}
	key, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(key) != 32 {
		t.Fatalf("key length = %d, want 32", len(key))
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatalf("mode = %o, want 600", info.Mode().Perm())
	}
	if err := EnsureKey(path); err != nil {
		t.Fatalf("restart with key: %v", err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := EnsureKey(path); err == nil || !strings.Contains(err.Error(), "missing after initialization") {
		t.Fatalf("missing initialized key error = %v", err)
	}
}

func TestEnsureKeyRejectsNonRegularKey(t *testing.T) {
	path := filepath.Join(t.TempDir(), "encryption.key")
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	if err := EnsureKey(path); err == nil || !strings.Contains(err.Error(), "regular file") {
		t.Fatalf("non-regular key error = %v", err)
	}
}

func TestEnsureKeyRejectsUnmarkedExistingKey(t *testing.T) {
	path := filepath.Join(t.TempDir(), "encryption.key")
	if err := os.WriteFile(path, make([]byte, 32), 0600); err != nil {
		t.Fatal(err)
	}
	if err := EnsureKey(path); err == nil || !strings.Contains(err.Error(), "marker is missing") {
		t.Fatalf("unmarked key error = %v", err)
	}
}

func TestEnsureKeyRejectsInsecureOrRedirectedKey(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "encryption.key")
	if err := EnsureKey(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if err := EnsureKey(path); err == nil || !strings.Contains(err.Error(), "permissions are too broad") {
		t.Fatalf("broad key permissions error = %v", err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(dir, "target"), path); err != nil {
		t.Fatal(err)
	}
	if err := EnsureKey(path); err == nil || !strings.Contains(err.Error(), "regular file") {
		t.Fatalf("symlink key error = %v", err)
	}
}
