package access

import (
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
	if err := writeInitialPassword(path, "a-long-enough-test-secret"); err != nil {
		t.Fatal(err)
	}
	var output strings.Builder
	if err := ConsumeInitialPassword(path, &output); err != nil {
		t.Fatal(err)
	}
	if output.String() != "a-long-enough-test-secret\n" {
		t.Fatalf("unexpected output %q", output.String())
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("password file was not deleted: %v", err)
	}
	if err := ConsumeInitialPassword(path, &output); err == nil {
		t.Fatal("second read unexpectedly succeeded")
	}
}

func TestHealthIsOnlyUnauthenticatedRoute(t *testing.T) {
	s := New(nil, "")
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
	s := New(nil, "")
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
