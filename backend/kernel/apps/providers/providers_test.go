// Kernel contracts for providers. The model service is the shared stand-in. The
// database contracts run when an owned database is supplied, as
// scripts/verify-provider-api.sh does.
package providers

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ric03uec/clawrium/backend/kernel/apps/agents"
	"github.com/ric03uec/clawrium/backend/kernel/apps/sandboxes"
	"github.com/ric03uec/clawrium/backend/kernel/system/modelstub"
)

func statusOf(err error) int {
	var r rejection
	if errors.As(err, &r) {
		return r.status
	}
	return 0
}

func TestShippedTypesAndModels(t *testing.T) {
	types := Types()
	if len(types) != 2 || types[0].Type != "codex-chatgpt" || types[0].Credential != credentialFile || types[1].Type != "codex-api-key" || types[1].Credential != credentialKey {
		t.Fatalf("types = %+v", types)
	}
	for _, kind := range types {
		defaults := 0
		for _, m := range kind.Models {
			if m.Name == "" || m.ContextWindow <= 0 || m.MaxOutputTokens <= 0 || len(m.ThinkingModes) == 0 {
				t.Errorf("%s: incomplete model %+v", kind.Type, m)
			}
			if m.Default {
				defaults++
				if m.Name != kind.DefaultModel {
					t.Errorf("%s: default is %s, want %s", kind.Type, m.Name, kind.DefaultModel)
				}
			}
		}
		if defaults != 1 {
			t.Errorf("%s: %d defaults", kind.Type, defaults)
		}
	}
	_, err := lookup("claude")
	if statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "codex-chatgpt, codex-api-key") {
		t.Fatalf("unsupported type: %v", err)
	}
}

func TestNamesAndLabels(t *testing.T) {
	for _, name := range []string{"", "a/b", "a\nb", ".", "..", "new", strings.Repeat("a", 121)} {
		if validName(name) == nil {
			t.Errorf("accepted name %q", name)
		}
	}
	for _, name := range []string{"team codex", "codex.prod", "types"} {
		if err := validName(name); err != nil {
			t.Errorf("name %q: %v", name, err)
		}
	}
	if validLabels(map[string]string{"team": " "}) == nil {
		t.Error("accepted an empty label value")
	}
}

func testService(t *testing.T) (*Service, *modelstub.Server) {
	t.Helper()
	stub := modelstub.Start(t)
	s, err := New(nil, bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	s.Client = stub.Client()
	return s, stub
}

func TestCredentialValidation(t *testing.T) {
	s, stub := testService(t)
	ctx := context.Background()
	chatgpt, _ := lookup("codex-chatgpt")
	apiKey, _ := lookup("codex-api-key")

	// A sign-in file is accepted as uploaded, byte for byte, with no request.
	file := " {\"tokens\":\n\"fixture\"} \n"
	if stored, err := s.validCredential(ctx, chatgpt, file); err != nil || stored != file || len(stub.Requests()) != 0 {
		t.Fatalf("sign-in file: %q %v", stored, err)
	}
	stored, err := s.validCredential(ctx, apiKey, "  sk-fixture-unit-good\n")
	if err != nil || stored != "sk-fixture-unit-good" {
		t.Fatalf("api key: %q %v", stored, err)
	}
	requests := stub.Requests()
	if len(requests) != 1 || requests[0].Method != http.MethodGet || requests[0].Path != "/v1/models" || requests[0].Credential != stored {
		t.Fatalf("validation request = %+v", requests)
	}
	stub.Refuse("sk-fixture-unit-refused", "Incorrect API key provided: sk-fixtu*****used. It was revoked (sk-fixture-unit-refused).")
	_, err = s.validCredential(ctx, apiKey, "sk-fixture-unit-refused")
	if statusOf(err) != http.StatusUnprocessableEntity || !strings.Contains(err.Error(), "It was revoked") {
		t.Fatalf("refusal: %v", err)
	}
	if strings.Contains(err.Error(), "fixtu") || strings.Contains(err.Error(), "refused)") {
		t.Fatalf("refusal repeats the key: %v", err)
	}
	for kind, credential := range map[string]string{"codex-chatgpt": "", "codex-api-key": "  "} {
		k, _ := lookup(kind)
		if _, err := s.validCredential(ctx, k, credential); statusOf(err) != http.StatusBadRequest {
			t.Errorf("%s empty credential: %v", kind, err)
		}
	}
	for _, credential := range []string{"sk two words", "sk-line\nsk-line", strings.Repeat("k", maxCredential+1)} {
		if _, err := s.validCredential(ctx, apiKey, credential); statusOf(err) != http.StatusBadRequest {
			t.Errorf("malformed key accepted: %v", err)
		}
	}
	unreachable, _ := New(nil, bytes.Repeat([]byte{7}, 32))
	unreachable.Client = &http.Client{Transport: failingTransport{}}
	if _, err := unreachable.validCredential(ctx, apiKey, "sk-fixture-unit-good"); statusOf(err) != http.StatusBadGateway || strings.Contains(err.Error(), "sk-") {
		t.Fatalf("unreachable service: %v", err)
	}
}

type failingTransport struct{}

func (failingTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return nil, errors.New("dial failed for " + r.Header.Get("Authorization"))
}

func TestSealedCredentialIsBoundAndUnreadable(t *testing.T) {
	s, _ := testService(t)
	sealed, err := s.seal("one", []byte("sk-fixture-sealed"))
	if err != nil || bytes.Contains(sealed, []byte("sk-fixture")) {
		t.Fatalf("seal: %v", err)
	}
	gcm, err := s.gcm()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := gcm.Open(nil, sealed[:gcm.NonceSize()], sealed[gcm.NonceSize():], []byte("two")); err == nil {
		t.Fatal("a credential could be moved to another provider")
	}
}

func TestHandlerRejectionsBeforeTheDatabase(t *testing.T) {
	s, _ := testService(t)
	for _, test := range []struct {
		method, path, body string
		status             int
	}{
		{"POST", "/api/providers", `{"name":`, http.StatusBadRequest},
		{"POST", "/api/providers", `{"name":"x","type":"claude"}`, http.StatusBadRequest},
		{"POST", "/api/providers", `{"name":"x","type":"codex-api-key","model":"nope"}`, http.StatusBadRequest},
		{"POST", "/api/providers", `{"credential":"` + strings.Repeat("k", maxRequest) + `"}`, http.StatusBadRequest},
		{"DELETE", "/api/providers/x", "", http.StatusMethodNotAllowed},
		{"GET", "/api/providers/x/y", "", http.StatusNotFound},
	} {
		w := httptest.NewRecorder()
		s.Handler(w, httptest.NewRequest(test.method, test.path, strings.NewReader(test.body)))
		if w.Code != test.status {
			t.Errorf("%s %s = %d %s", test.method, test.path, w.Code, w.Body)
		}
	}
	w := httptest.NewRecorder()
	TypesHandler(w, httptest.NewRequest("GET", "/api/provider-types", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"codex-api-key"`) {
		t.Fatalf("types = %d %s", w.Code, w.Body)
	}
	if _, err := New(nil, []byte("short")); err == nil {
		t.Fatal("accepted a short key")
	}
}

func TestPostgresProviders(t *testing.T) {
	dsn := os.Getenv("CLAWRIUM_PROVIDER_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("CLAWRIUM_PROVIDER_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	// A provider record lists the agents that use it, so reading one needs their tables.
	for _, migration := range []string{"CREATE TABLE IF NOT EXISTS hosts (id text PRIMARY KEY)", sandboxes.Migration(), Migration(), agents.Migration()} {
		if _, err := pool.Exec(ctx, migration); err != nil {
			t.Fatal(err)
		}
	}
	s, stub := testService(t)
	s.DB = pool

	if list, err := s.List(ctx); err != nil || len(list) != 0 {
		t.Fatalf("empty list: %v %v", list, err)
	}
	// The stored copy is Clawrium's own: the original can change or go away.
	path := t.TempDir() + "/auth.json"
	original := `{"tokens":"fixture-sign-in"}`
	if err := os.WriteFile(path, []byte(original), 0o600); err != nil {
		t.Fatal(err)
	}
	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	p, err := s.Create(ctx, createRequest{Name: " sign in ", Type: "codex-chatgpt", Credential: string(content), Description: "d", Labels: map[string]string{"a": "b"}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if p.Name != "sign in" || p.DefaultModel != "gpt-6.3-astra" || p.CredentialChangedAt == "" || p.Agents == nil || len(p.Agents) != 0 || p.Labels["a"] != "b" || len(p.Models) == 0 {
		t.Fatalf("created = %+v", p)
	}
	if stored, err := s.Credential(ctx, p.Name); err != nil || string(stored) != original {
		t.Fatalf("stored credential differs: %v", err)
	}
	chosen, err := s.Create(ctx, createRequest{Name: "key", Type: "codex-api-key", Credential: "sk-fixture-db", Model: "gpt-6-sol"})
	if err != nil || chosen.DefaultModel != "gpt-6-sol" {
		t.Fatalf("chosen model: %+v %v", chosen, err)
	}
	for _, m := range chosen.Models {
		if m.Default != (m.Name == "gpt-6-sol") {
			t.Errorf("default mark on %s = %v", m.Name, m.Default)
		}
	}
	before := len(stub.Requests())
	if _, err := s.Create(ctx, createRequest{Name: "key", Type: "codex-api-key", Credential: "sk-fixture-db-2"}); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("duplicate: %v", err)
	}
	stub.Refuse("sk-fixture-db-refused", "fixture refusal")
	if _, err := s.Create(ctx, createRequest{Name: "refused", Type: "codex-api-key", Credential: "sk-fixture-db-refused"}); statusOf(err) != http.StatusUnprocessableEntity {
		t.Fatalf("refused: %v", err)
	}
	// Once added, a credential is not checked again.
	stub.Refuse("sk-fixture-db", "revoked later")
	list, err := s.List(ctx)
	if err != nil || len(list) != 2 {
		t.Fatalf("list: %v %v", list, err)
	}
	if _, err := s.Get(ctx, "key"); err != nil {
		t.Fatal(err)
	}
	if got := len(stub.Requests()); got != before+1 {
		t.Fatalf("model service requests = %d, want %d", got, before+1)
	}
	if _, err := s.Get(ctx, "refused"); statusOf(err) != http.StatusNotFound {
		t.Fatalf("a refused provider was saved: %v", err)
	}
	var count int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM provider_credentials").Scan(&count); err != nil || count != 2 {
		t.Fatalf("credential records = %d %v", count, err)
	}
}

// The credential a running stack stored must decrypt, after a restart, to the
// bytes that were uploaded.
func TestRuntimeStoredProviderCredential(t *testing.T) {
	keyPath := os.Getenv("CLAWRIUM_PROVIDER_TEST_KEY_FILE")
	cipherPath := os.Getenv("CLAWRIUM_PROVIDER_TEST_CIPHER_FILE")
	name, expected := os.Getenv("CLAWRIUM_PROVIDER_TEST_NAME"), os.Getenv("CLAWRIUM_PROVIDER_TEST_EXPECTED_FILE")
	if keyPath == "" {
		t.Skip("requires owned provider fixture")
	}
	key, err := os.ReadFile(keyPath)
	if err != nil {
		t.Fatal("read fixture installation key")
	}
	sealed, err := os.ReadFile(cipherPath)
	if err != nil {
		t.Fatal("read fixture ciphertext")
	}
	want, err := os.ReadFile(expected)
	if err != nil {
		t.Fatal("read uploaded credential")
	}
	s, err := New(nil, key)
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := s.gcm()
	if err != nil {
		t.Fatal(err)
	}
	plain, err := gcm.Open(nil, sealed[:gcm.NonceSize()], sealed[gcm.NonceSize():], []byte(name))
	if err != nil || !bytes.Equal(plain, want) {
		t.Fatal("the stored credential is not the uploaded one")
	}
}
