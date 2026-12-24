package providers

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/ric03uec/clawrium/backend/kernel/system/modelstub"
)

func signInFile(expiry time.Time) string {
	part := func(v string) string { return base64.RawURLEncoding.EncodeToString([]byte(v)) }
	token := part(`{"alg":"none"}`) + "." + part(fmt.Sprintf(`{"exp":%d}`, expiry.Unix())) + ".c2ln"
	return `{"tokens":{"access_token":"` + token + `","account_id":"acct-fixture","refresh_token":"fixture-refresh"}}`
}

func TestCheckKey(t *testing.T) {
	s, stub := testService(t)
	ctx := context.Background()
	apiKey, _ := lookup("codex-api-key")
	stub.Offer("model-a", "model-b", "model-c")
	// A model on a later page is in the list.
	if status, detail := s.check(ctx, apiKey, "fixture-key", "model-c"); status != CheckValid || !strings.Contains(detail, "is available") {
		t.Fatalf("listed default: %s %s", status, detail)
	}
	if status, detail := s.check(ctx, apiKey, "fixture-key", "model-z"); status != CheckValid || !strings.Contains(detail, "not in the list") {
		t.Fatalf("missing default: %s %s", status, detail)
	}
	stub.Refuse("fixture-key", "fixture-key is revoked")
	status, detail := s.check(ctx, apiKey, "fixture-key", "model-a")
	if status != CheckRefused || strings.Contains(detail, "fixture-key") {
		t.Fatalf("refused: %s %s", status, detail)
	}
	s.CheckTimeout = 100 * time.Millisecond
	stub.Hold("/models")
	if status, detail := s.check(ctx, apiKey, "fixture-key", "model-a"); status != CheckUnknown || !strings.Contains(detail, "in time") {
		t.Fatalf("timeout: %s %s", status, detail)
	}
}

func TestCheckSignIn(t *testing.T) {
	s, stub := testService(t)
	ctx := context.Background()
	chatgpt, _ := lookup("codex-chatgpt")
	if status, detail := s.check(ctx, chatgpt, signInFile(time.Now().Add(-time.Minute)), "m"); status != CheckUnknown || !strings.Contains(detail, "expired") || len(stub.Requests()) != 0 {
		t.Fatalf("expired: %s %s, %d requests", status, detail, len(stub.Requests()))
	}
	file := signInFile(time.Now().Add(time.Hour))
	if status, detail := s.check(ctx, chatgpt, file, "gpt-6-sol"); status != CheckValid || !strings.Contains(detail, "ChatGPT accepted") {
		t.Fatalf("valid: %s %s", status, detail)
	}
	sent := stub.Requests()[0]
	if sent.Method != "GET" || sent.Host != modelstub.Hosts[1] || sent.Path != "/backend-api/codex/models" || sent.Query != "client_version=0.180.0" || sent.Header.Get("Chatgpt-Account-Id") != "acct-fixture" {
		t.Fatalf("request: %+v", sent)
	}
	stub.Refuse(sent.Credential, "revoked")
	if status, _ := s.check(ctx, chatgpt, file, "m"); status != CheckRefused {
		t.Fatalf("refused: %s", status)
	}
	// The refresh token is never sent anywhere.
	for _, r := range stub.Requests() {
		if r.Method != "GET" || strings.Contains(r.Body+r.Credential+fmt.Sprint(r.Header), "fixture-refresh") {
			t.Fatalf("unsafe request: %+v", r)
		}
	}
}

func TestUnsavedCredentialIsTestedAndItsListRemembered(t *testing.T) {
	s, stub := testService(t)
	post := func(session, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/api/provider-tests", strings.NewReader(body))
		if session != "" {
			r.AddCookie(&http.Cookie{Name: "clawrium_session", Value: session})
		}
		w := httptest.NewRecorder()
		s.TestHandler(w, r)
		return w
	}
	if w := post("", `{"type":"codex-api-key","credential":"sk-fixture-form"}`); w.Code != http.StatusUnauthorized || len(stub.Requests()) != 0 {
		t.Fatalf("no session = %d %s", w.Code, w.Body)
	}
	// The service has no database here, so a test that stored anything would fail.
	w := post("one", `{"type":"codex-api-key","credential":"sk-fixture-form"}`)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"status":"valid"`) || strings.Contains(w.Body.String(), "sk-fixture") {
		t.Fatalf("valid = %d %s", w.Code, w.Body)
	}
	if !strings.Contains(w.Body.String(), `"models":["gpt-6.3-astra","gpt-6.1-sol","gpt-6-sol","gpt-6-luna","fixture-embedding"]`) {
		t.Fatalf("list = %s", w.Body)
	}
	stub.Refuse("sk-fixture-refused", "sk-fixture-refused is revoked")
	w = post("one", `{"type":"codex-api-key","credential":"sk-fixture-refused"}`)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"status":"refused"`) || !strings.Contains(w.Body.String(), "[redacted] is revoked") ||
		!strings.Contains(w.Body.String(), `"models":[]`) || strings.Contains(w.Body.String(), "sk-fixture") {
		t.Fatalf("refused = %d %s", w.Code, w.Body)
	}
	kind, _ := lookup("codex-api-key")
	if list, ok := s.recall(s.digest(kind, "sk-fixture-form")); !ok || len(list.models) != 5 {
		t.Fatalf("remembered = %+v %v", list, ok)
	}
	for name, sum := range map[string][32]byte{"another credential": s.digest(kind, "sk-fixture-other"), "a refused one": s.digest(kind, "sk-fixture-refused")} {
		if _, ok := s.recall(sum); ok {
			t.Fatalf("%s has a list", name)
		}
	}
	claude, _ := lookup("claude-api-key")
	if _, ok := s.recall(s.digest(claude, "sk-fixture-form")); ok {
		t.Fatal("another type took the list")
	}
	s.now = func() time.Time { return time.Now().Add(fetchedFor) }
	if _, ok := s.recall(s.digest(kind, "sk-fixture-form")); ok {
		t.Fatal("an old list was kept")
	}
	if w := post("one", `{"type":"codex-api-key","credential":"`+strings.Repeat("k", maxCredential+1)+`"}`); w.Code != http.StatusBadRequest {
		t.Fatalf("oversize = %d", w.Code)
	}
}
