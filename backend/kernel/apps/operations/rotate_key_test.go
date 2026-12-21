package operations

import (
	"encoding/json"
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

func TestManagedPublicKeysIncludesInterruptedRotationCredentialsOnly(t *testing.T) {
	dir := t.TempDir()
	host := Host{ID: "fixture-host", IdentityPath: filepath.Join(dir, "enrollment")}
	current := "ssh-ed25519 CURRENT clawrium-host-fixture-host"
	if err := os.WriteFile(host.IdentityPath+".pub", []byte(current+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	rotationDir := filepath.Join(dir, host.ID)
	if err := os.Mkdir(rotationDir, 0700); err != nil {
		t.Fatal(err)
	}
	// This represents an already-authorized intermediate key after a failed
	// rotation. Its private file remains controller-owned until retirement.
	if err := os.WriteFile(filepath.Join(rotationDir, "managed-interrupted"), []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	intermediate := "ssh-ed25519 INTERMEDIATE clawrium-host-fixture-host"
	if err := os.WriteFile(filepath.Join(rotationDir, "managed-interrupted.pub"), []byte(intermediate+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	original := "ssh-ed25519 ORIGINAL clawrium-host-fixture-host"
	predecessor, err := json.Marshal(rotationPredecessor{IdentityPath: "/private/old", PublicKey: original})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rotationDir, "predecessor-partial.json"), predecessor, 0600); err != nil {
		t.Fatal(err)
	}
	// A pre-existing key on the same target account must never enter a delete
	// inventory merely because it is readable beside controller state.
	if err := os.WriteFile(filepath.Join(rotationDir, "managed-unrelated.pub"), []byte("ssh-ed25519 OTHER unrelated-owner\n"), 0600); err != nil {
		t.Fatal(err)
	}

	got, err := ManagedPublicKeys(host, dir)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{current, intermediate, original}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("managed keys = %#v, want %#v", got, want)
	}
}

func TestManagedPublicKeysRefusesForeignRotationArtifact(t *testing.T) {
	dir := t.TempDir()
	host := Host{ID: "fixture-host"}
	rotationDir := filepath.Join(dir, host.ID)
	if err := os.Mkdir(rotationDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rotationDir, "managed-foreign"), []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rotationDir, "managed-foreign.pub"), []byte("ssh-ed25519 FOREIGN clawrium-host-other\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := ManagedPublicKeys(host, dir); err == nil {
		t.Fatal("foreign managed artifact was accepted")
	}
}
