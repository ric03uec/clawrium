package providers

import (
	"context"
	"encoding/base64"
	"fmt"
	"strings"
	"testing"
	"time"
)

func signInFile(expiry time.Time) string {
	part := func(v string) string { return base64.RawURLEncoding.EncodeToString([]byte(v)) }
	token := part(`{"alg":"none"}`) + "." + part(fmt.Sprintf(`{"exp":%d}`, expiry.Unix())) + ".c2ln"
	return `{"tokens":{"access_token":"` + token + `","account_id":"acct-fixture","refresh_token":"fixture-refresh"}}`
}

func TestCheckKey(t *testing.T) {
	s, stub := testService(t)
	ctx := context.Background()
	stub.Offer("model-a", "model-b")
	if status, detail := s.checkKey(ctx, "fixture-key", "model-a"); status != CheckValid || !strings.Contains(detail, "is available") {
		t.Fatalf("listed default: %s %s", status, detail)
	}
	if status, detail := s.checkKey(ctx, "fixture-key", "model-z"); status != CheckValid || !strings.Contains(detail, "not in the list") {
		t.Fatalf("missing default: %s %s", status, detail)
	}
	stub.Refuse("fixture-key", "fixture-key is revoked")
	status, detail := s.checkKey(ctx, "fixture-key", "model-a")
	if status != CheckRefused || strings.Contains(detail, "fixture-key") {
		t.Fatalf("refused: %s %s", status, detail)
	}
	s.CheckTimeout = 100 * time.Millisecond
	stub.Hold("/models")
	if status, detail := s.checkKey(ctx, "fixture-key", "model-a"); status != CheckUnknown || !strings.Contains(detail, "in time") {
		t.Fatalf("timeout: %s %s", status, detail)
	}
}

func TestCheckSignIn(t *testing.T) {
	s, stub := testService(t)
	ctx := context.Background()
	if status, detail := s.checkSignIn(ctx, []byte(signInFile(time.Now().Add(-time.Minute)))); status != CheckUnknown || detail != expiredSignIn || len(stub.Requests()) != 0 {
		t.Fatalf("expired: %s %s, %d requests", status, detail, len(stub.Requests()))
	}
	file := signInFile(time.Now().Add(time.Hour))
	if status, detail := s.checkSignIn(ctx, []byte(file)); status != CheckValid {
		t.Fatalf("valid: %s %s", status, detail)
	}
	sent := stub.Requests()[0]
	if sent.Method != "GET" || sent.Host != "chatgpt.com" || sent.Path != "/backend-api/codex/models" || sent.Header.Get("Chatgpt-Account-Id") != "acct-fixture" {
		t.Fatalf("request: %+v", sent)
	}
	stub.Refuse(sent.Credential, "revoked")
	if status, _ := s.checkSignIn(ctx, []byte(file)); status != CheckRefused {
		t.Fatalf("refused: %s", status)
	}
	// The refresh token is never sent anywhere.
	for _, r := range stub.Requests() {
		if r.Method != "GET" || strings.Contains(r.Body+r.Credential+fmt.Sprint(r.Header), "fixture-refresh") {
			t.Fatalf("unsafe request: %+v", r)
		}
	}
}
