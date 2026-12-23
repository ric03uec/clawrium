package clawctl

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestProviderCreateArguments(t *testing.T) {
	request, err := providerCreateArgs([]string{"team", "--type", "codex-chatgpt", "--model", "m", "--description", "d", "--label", "a=b", "--file", "auth.json"})
	if err != nil || request.Name != "team" || request.Type != "codex-chatgpt" || request.Model != "m" || request.Description != "d" || request.Labels["a"] != "b" || request.file != "auth.json" || request.Credential != "" {
		t.Fatalf("arguments = %+v %v", request, err)
	}
	// A key given as an argument is refused without being repeated.
	for _, args := range [][]string{
		{"team", "--type", "codex-api-key", "--key", "sk-fixture-argument"},
		{"team", "--type", "codex-api-key", "--key=sk-fixture-argument"},
		{"team", "--type", "codex-api-key", "sk-fixture-argument"},
		{"team", "--type", "codex-api-key", "-ksk-fixture-argument"},
	} {
		_, err := providerCreateArgs(args)
		if err == nil || strings.Contains(err.Error(), "sk-fixture") {
			t.Errorf("%v: %v", args[3:], err)
		}
	}
	for _, args := range [][]string{{}, {"--type", "codex-api-key"}, {"team"}, {"team", "--type"}, {"team", "--type", "t", "--label", "a"}} {
		if _, err := providerCreateArgs(args); err == nil {
			t.Errorf("accepted %v", args)
		}
	}
}

func TestReadSignInFile(t *testing.T) {
	directory := t.TempDir()
	path := filepath.Join(directory, "auth.json")
	write := func(content []byte) {
		if err := os.WriteFile(path, content, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write([]byte("{\"a\": 1}\n"))
	content, absolute, err := readSignInFile(path)
	if err != nil || content != "{\"a\": 1}\n" || absolute != path {
		t.Fatalf("read = %q %q %v", content, absolute, err)
	}
	for _, bad := range [][]byte{{}, {0xff, 0xfe}, make([]byte, maxCredential+1)} {
		write(bad)
		if _, _, err := readSignInFile(path); err == nil {
			t.Errorf("accepted a file of %d bytes", len(bad))
		}
	}
	if _, _, err := readSignInFile(filepath.Join(directory, "missing")); err == nil {
		t.Error("accepted a missing file")
	}
}
