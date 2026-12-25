package activity_test

// What one request for the activity may ask, refused before anything is read.

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
)

func TestRequestRefusals(t *testing.T) {
	for query, reason := range map[string]string{
		"page=0": "page must be", "page=-1": "page must be", "page=two": "page must be", "page=": "page must be", "page=1&page=2": "page must be",
		"size=0": "size must be", "size=51": "size must be one whole number from 1 to 50", "size=1.5": "size must be", "size=": "size must be",
	} {
		response := httptest.NewRecorder()
		activity.Handler(nil).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/activity?"+query, nil))
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), reason) {
			t.Errorf("%s: %d %s", query, response.Code, response.Body)
		}
	}
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete, http.MethodHead} {
		response := httptest.NewRecorder()
		activity.Handler(nil).ServeHTTP(response, httptest.NewRequest(method, "/api/activity", nil))
		if response.Code != http.StatusMethodNotAllowed {
			t.Errorf("%s: %d", method, response.Code)
		}
	}
}

func TestChangePhrases(t *testing.T) {
	got := activity.Changes([]string{"Renamed from docs", "Description changed", "Provider team-key added", "SSH key replaced"})
	if got != "Renamed from docs, description changed, provider team-key added, SSH key replaced" {
		t.Fatal(got)
	}
}
