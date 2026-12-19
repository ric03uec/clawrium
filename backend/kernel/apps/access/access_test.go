package access

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestConsumeInitialPasswordIsOneTimeAndPrivate(t *testing.T) {
	path := filepath.Join(t.TempDir(), "initial-password")
	key := []byte("01234567890123456789012345678901")
	if err := writeInitialPassword(path, "a-long-enough-test-secret", key); err != nil {
		t.Fatal(err)
	}
	var output strings.Builder
	stored, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(stored), "a-long-enough-test-secret") {
		t.Fatal("plaintext persisted")
	}
	if err := ConsumeInitialPassword(path, key, &output); err != nil {
		t.Fatal(err)
	}
	if output.String() != "a-long-enough-test-secret\n" {
		t.Fatalf("unexpected output %q", output.String())
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("password file was not deleted: %v", err)
	}
	if err := ConsumeInitialPassword(path, key, &output); err == nil {
		t.Fatal("second read unexpectedly succeeded")
	}
}

func TestInitialPasswordDecryptFailureDoesNotConsumeDelivery(t *testing.T) {
	path := filepath.Join(t.TempDir(), "initial-password")
	key := []byte("01234567890123456789012345678901")
	if err := writeInitialPassword(path, "a-long-enough-test-secret", key); err != nil {
		t.Fatal(err)
	}
	if err := ConsumeInitialPassword(path, []byte("11111111111111111111111111111111"), io.Discard); err == nil {
		t.Fatal("wrong key accepted")
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("delivery was lost: %v", err)
	}
}

func TestInitialPasswordIsClaimedByOnlyOneConsumer(t *testing.T) {
	path := filepath.Join(t.TempDir(), "initial-password")
	key := []byte("01234567890123456789012345678901")
	if err := writeInitialPassword(path, "a-long-enough-test-secret", key); err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	for range 2 {
		go func() { var out strings.Builder; results <- ConsumeInitialPassword(path, key, &out) }()
	}
	success := 0
	for range 2 {
		if <-results == nil {
			success++
		}
	}
	if success != 1 {
		t.Fatalf("successes = %d, want 1", success)
	}
}

func TestHealthIsOnlyUnauthenticatedRoute(t *testing.T) {
	s := New(nil, "", nil)
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	for _, path := range []string{"/api/anything", "/", "/api/auth/password"} {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		w := httptest.NewRecorder()
		s.Handler(next).ServeHTTP(w, r)
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("%s got %d, want 401", path, w.Code)
		}
	}
	r := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	w := httptest.NewRecorder()
	s.Handler(next).ServeHTTP(w, r)
	if w.Code != http.StatusNoContent {
		t.Fatalf("health got %d", w.Code)
	}
}

func TestFiveFailuresTemporarilyBlockAnAddress(t *testing.T) {
	now := time.Now()
	s := New(nil, "", nil)
	s.Now = func() time.Time { return now }
	for i := 0; i < 5; i++ {
		s.failed("127.0.0.1")
	}
	if !s.blocked("127.0.0.1") {
		t.Fatal("expected address to be throttled")
	}
	now = now.Add(time.Minute + time.Second)
	if s.blocked("127.0.0.1") {
		t.Fatal("throttle did not expire")
	}
}

func TestPasswordBoundsMatchBcrypt(t *testing.T) {
	if err := validPassword(strings.Repeat("a", 11)); err == nil {
		t.Fatal("accepted short password")
	}
	if err := validPassword(strings.Repeat("a", 72)); err != nil {
		t.Fatalf("rejected bcrypt-safe password: %v", err)
	}
	if err := validPassword(strings.Repeat("a", 73)); err == nil {
		t.Fatal("accepted bcrypt-unsafe password")
	}
}
