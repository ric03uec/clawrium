package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSecureCookiesFromEnvFailsClosedOnMalformedValue(t *testing.T) {
	for _, test := range []struct {
		name, value        string
		set, want, wantErr bool
	}{
		{"unset local default", "", false, false, false},
		{"enabled", "true", true, true, false},
		{"disabled", "false", true, false, false},
		{"malformed", "definitely", true, false, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			if test.set {
				t.Setenv("CLAWRIUM_SECURE_COOKIES", test.value)
			} else {
				t.Setenv("CLAWRIUM_SECURE_COOKIES", "")
			}
			got, err := secureCookiesFromEnv()
			if (err != nil) != test.wantErr || got != test.want {
				t.Fatalf("secureCookiesFromEnv() = %v, %v", got, err)
			}
		})
	}
}

func TestValidateMigrationHistory(t *testing.T) {
	tests := []struct {
		name        string
		versions    []int
		target      int
		wantCurrent int
		wantNewer   bool
		wantError   bool
	}{
		{"empty", nil, 2, 0, false, false},
		{"contiguous", []int{1, 2}, 2, 2, false, false},
		{"admin migration", []int{1, 2, 3}, 3, 3, false, false},
		{"gap", []int{2}, 2, 0, false, true},
		{"unknown newer", []int{1, 3}, 2, 0, true, true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			current, err := validateMigrationHistory(test.versions, test.target)
			if (err != nil) != test.wantError {
				t.Fatalf("error = %v", err)
			}
			if errors.Is(err, errNewerSchema) != test.wantNewer {
				t.Fatalf("newer schema error = %v", err)
			}
			if err == nil && current != test.wantCurrent {
				t.Fatalf("current = %d, want %d", current, test.wantCurrent)
			}
		})
	}
}

func TestCurrentSchemaVersionIsAccepted(t *testing.T) {
	old := schemaVersion
	schemaVersion = "6"
	t.Cleanup(func() { schemaVersion = old })
	if got, err := targetSchema(); err != nil || got != 6 {
		t.Fatalf("targetSchema() = %d, %v", got, err)
	}
}

func TestUnavailableAccessBoundaryMatchesInitializedDocumentAndAPIContract(t *testing.T) {
	public := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	h := unavailableAccessHandler(public)
	for _, path := range []string{"/sign-in", "/sign-in/", "/_next/chunk.js", "/favicon.ico"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != http.StatusNoContent {
			t.Fatalf("public %s = %d", path, w.Code)
		}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/hosts", nil))
	if w.Code != http.StatusFound || w.Header().Get("Location") != "/sign-in" || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("document redirect = %d %q %q", w.Code, w.Header().Get("Location"), w.Header().Get("Cache-Control"))
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/auth/session", nil))
	if w.Code != http.StatusServiceUnavailable || w.Header().Get("Content-Type") != "application/json" || w.Header().Get("Cache-Control") != "no-store" || w.Body.String() != `{"error":"authentication temporarily unavailable"}` {
		t.Fatalf("API unavailable response = %d %q %q %q", w.Code, w.Header().Get("Content-Type"), w.Header().Get("Cache-Control"), w.Body.String())
	}
}
