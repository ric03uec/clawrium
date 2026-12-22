package sandboxes

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"os"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

// TestRuntimeStoredSandboxKey is enabled only by the owned API fixture. It
// deliberately has no production API: fixture paths carry key/ciphertext data.
func TestRuntimeStoredSandboxKey(t *testing.T) {
	keyPath := os.Getenv("CLAWRIUM_SANDBOX_TEST_KEY_FILE")
	cipherPath := os.Getenv("CLAWRIUM_SANDBOX_TEST_CIPHER_FILE")
	dumpPath, expectedFingerprint := os.Getenv("CLAWRIUM_SANDBOX_TEST_DUMP_FILE"), os.Getenv("CLAWRIUM_SANDBOX_TEST_FINGERPRINT")
	if keyPath == "" && cipherPath == "" {
		t.Skip("requires owned sandbox fixture")
	}
	if keyPath == "" || cipherPath == "" || dumpPath == "" || expectedFingerprint == "" {
		t.Fatal("owned sandbox fixture inputs are incomplete")
	}
	key, err := os.ReadFile(keyPath)
	if err != nil || len(key) != 32 {
		t.Fatal("read fixture installation key")
	}
	ciphertext, err := os.ReadFile(cipherPath)
	if err != nil {
		t.Fatal("read fixture ciphertext")
	}
	plain, err := decrypt(key, ciphertext)
	if err != nil {
		t.Fatal("decrypt fixture sandbox key")
	}
	private, err := base64.StdEncoding.DecodeString(string(plain))
	if err != nil || len(private) != ed25519.PrivateKeySize {
		t.Fatal("decode fixture sandbox key")
	}
	message := []byte("clawrium sandbox fixture challenge")
	signature := ed25519.Sign(ed25519.PrivateKey(private), message)
	if !ed25519.Verify(ed25519.PrivateKey(private).Public().(ed25519.PublicKey), message, signature) {
		t.Fatal("sandbox key signature verification failed")
	}
	pub, _ := ssh.NewPublicKey(ed25519.PrivateKey(private).Public())
	if expectedFingerprint != fingerprint(pub) {
		t.Fatal("sandbox public fingerprint mismatch")
	}
	dump, err := os.ReadFile(dumpPath)
	if err != nil {
		t.Fatal("read fixture dump")
	}
	encoded, hexPlain := base64.StdEncoding.EncodeToString(private), hex.EncodeToString(private)
	if !bytes.Contains(dump, []byte(`\\x`+hex.EncodeToString(ciphertext))) {
		t.Fatal("backup missing stored ciphertext")
	}
	leaks := func(candidate []byte) bool {
		for _, forbidden := range [][]byte{private, []byte(encoded), []byte(hexPlain), []byte(`\\x` + hexPlain)} {
			if bytes.Contains(candidate, forbidden) {
				return true
			}
		}
		return false
	}
	if leaks(dump) {
		t.Fatal("backup contains plaintext key encoding")
	}
	if !leaks([]byte("sample " + encoded)) {
		t.Fatal("leak detector positive control failed")
	}
}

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
