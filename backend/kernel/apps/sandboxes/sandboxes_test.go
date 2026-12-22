package sandboxes

import (
	"crypto/ed25519"
	"crypto/rand"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

func TestIdentifierIsStableLinuxSafeDerivative(t *testing.T) {
	got, err := identifier("  Production / Blue Team  ")
	if err != nil || got != "production-blue-team" {
		t.Fatalf("identifier = %q, %v", got, err)
	}
	if _, err := identifier("---"); err == nil {
		t.Fatal("empty derived identifier was accepted")
	}
}
func TestLongIdentifierMapsToValidDistinctUbuntuUser(t *testing.T) {
	left := strings.Repeat("a", 62) + "b"
	right := strings.Repeat("a", 62) + "c"
	if len(linuxUser(left)) > 32 || len(linuxUser(right)) > 32 {
		t.Fatal("user name exceeds useradd limit")
	}
	if linuxUser(left) == linuxUser(right) {
		t.Fatal("long identifiers share an account name")
	}
	if !strings.HasPrefix(linuxUser(left), "claw-") {
		t.Fatal("sandbox account lost claw prefix")
	}
}
func TestMaxInstallCountRequiresPositiveWholeNumber(t *testing.T) {
	if validCount(0) == nil || validCount(-1) == nil {
		t.Fatal("non-positive install count was accepted")
	}
	if err := validCount(1); err != nil {
		t.Fatal(err)
	}
}
func TestSandboxPrivateKeyEncryptionDoesNotContainPrivateMaterial(t *testing.T) {
	pub, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	key := make([]byte, 32)
	ciphertext, err := encrypt(key, private)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(ciphertext), string(private)) {
		t.Fatal("ciphertext contains plaintext private key")
	}
	plain, err := decrypt(key, ciphertext)
	if err != nil || string(plain) != string(private) {
		t.Fatal("encrypted key does not survive round trip")
	}
	sshPublic, err := ssh.NewPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	if got := fingerprint(sshPublic); !strings.HasPrefix(got, "SHA256:") {
		t.Fatalf("fingerprint = %q", got)
	}
}
