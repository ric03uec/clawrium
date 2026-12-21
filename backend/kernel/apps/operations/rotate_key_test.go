package operations

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestGenerateServerKeyKeepsPrivateMaterialControllerOnly(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "next")
	if err := generateServerKey(path, "isolated-host"); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("private key mode = %v, %v", info.Mode(), err)
	}
	public, err := os.ReadFile(path + ".pub")
	if err != nil || !strings.HasPrefix(string(public), "ssh-ed25519 ") {
		t.Fatalf("public key = %q, %v", public, err)
	}
}

func TestRotationPlaybooksPreserveUnrelatedAuthorizedKeys(t *testing.T) {
	for name, playbook := range map[string]string{"authorize": ubuntuAuthorizeKey, "retire": ubuntuRetireKey} {
		if !strings.Contains(playbook, "ansible_distribution == 'Ubuntu'") || !strings.Contains(playbook, "ansible_architecture == 'x86_64'") || !strings.Contains(playbook, "clawrium_managed_public_key") {
			t.Fatalf("%s playbook lacks fixed platform/key contract", name)
		}
	}
	if !strings.Contains(ubuntuAuthorizeKey, "state: present") || !strings.Contains(ubuntuRetireKey, "state: absent") || strings.Contains(ubuntuRetireKey, "authorized_keys: \"\"") {
		t.Fatal("rotation playbooks do not add and remove only the managed key")
	}
}
