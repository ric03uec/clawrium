package health

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandlerSanitizesUnhealthyDatabaseDetail(t *testing.T) {
	const secret = "postgres://clawrium:secret@db.internal:5432/clawrium"
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/healthz", nil)

	Handler(func() Snapshot {
		return Snapshot{Version: "26.12.1", Database: "unavailable: " + secret}
	}).ServeHTTP(recorder, request)

	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusServiceUnavailable)
	}
	if strings.Contains(recorder.Body.String(), secret) {
		t.Fatalf("health response disclosed internal database detail: %s", recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), `"database":"unavailable"`) {
		t.Fatalf("health response did not use fixed unavailable state: %s", recorder.Body.String())
	}
}
