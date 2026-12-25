// Kernel contracts for providers. The model service is the shared stand-in. The
// database contracts run when an owned database is supplied, as
// scripts/verify-provider-api.sh does.
package providers

import (
	"bytes"
	"context"
	"errors"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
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

func TestSupportedTypes(t *testing.T) {
	var got []string
	for _, kind := range Types() {
		got = append(got, kind.Type+"/"+kind.Label+"/"+kind.Credential)
	}
	want := []string{"codex-chatgpt/Codex (ChatGPT sign-in)/file", "codex-api-key/Codex (API key)/api-key", "openrouter-api-key/OpenRouter (API key)/api-key", "claude-api-key/Claude (API key)/api-key"}
	if !slices.Equal(got, want) {
		t.Fatalf("types = %v", got)
	}
	_, err := lookup("claude")
	if statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "codex-chatgpt, codex-api-key, openrouter-api-key, claude-api-key") {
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
		{"PATCH", "/api/providers/x", `{"credential":`, http.StatusBadRequest},
		{"PATCH", "/api/providers/x", `{"name":"y"}`, http.StatusBadRequest},
		{"PATCH", "/api/providers/x", `{"type":"codex-api-key"}`, http.StatusBadRequest},
		{"PATCH", "/api/providers/x", `{"secret":"y"}`, http.StatusBadRequest},
		{"PATCH", "/api/providers/x", `{}`, http.StatusBadRequest},
		{"POST", "/api/providers", `{"name":"x","type":"claude"}`, http.StatusBadRequest},
		{"POST", "/api/providers", `{"name":"x","type":"codex-api-key","credential":"k"}`, http.StatusBadRequest},
		{"POST", "/api/providers", `{"name":"x","type":"claude-api-key","credential":"k","model":""}`, http.StatusBadRequest},
		{"POST", "/api/providers", `{"credential":"` + strings.Repeat("k", maxRequest) + `"}`, http.StatusBadRequest},
		{"DELETE", "/api/providers/x", "", http.StatusBadRequest},
		{"DELETE", "/api/providers/x", `{"force":true}`, http.StatusBadRequest},
		{"DELETE", "/api/providers", "", http.StatusMethodNotAllowed},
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
	for _, migration := range []string{"CREATE TABLE IF NOT EXISTS hosts (id text PRIMARY KEY, name text NOT NULL DEFAULT '')", sandboxes.Migration(), sandboxes.EditMigration(), sandboxes.InstallMigration(), sandboxes.SyncMigration(), sandboxes.UninstallMigration(), sandboxes.AgentMigration(), Migration(), CheckMigration(), agents.Migration(), agents.RemovalMigration(), sandboxes.TerminalMigration(), agents.CompatibilityMigration(), activity.Migration()} {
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
	original := signInFile(time.Now().Add(time.Hour))
	if err := os.WriteFile(path, []byte(original), 0o600); err != nil {
		t.Fatal(err)
	}
	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	p, err := s.Create(ctx, createRequest{Name: " sign in ", Type: "codex-chatgpt", Credential: string(content), Model: "gpt-6.3-astra", Description: "d", Labels: map[string]string{"a": "b"}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if p.Name != "sign in" || p.DefaultModel != "gpt-6.3-astra" || p.CredentialChangedAt == "" || p.Agents == nil || len(p.Agents) != 0 || p.Labels["a"] != "b" || p.Check == nil || p.Check.Status != CheckValid {
		t.Fatalf("created = %+v", p)
	}
	if stored, err := s.Credential(ctx, p.Name); err != nil || string(stored) != original {
		t.Fatalf("stored credential differs: %v", err)
	}
	chosen, err := s.Create(ctx, createRequest{Name: "key", Type: "codex-api-key", Credential: "sk-fixture-db", Model: "gpt-6-sol"})
	if err != nil || chosen.DefaultModel != "gpt-6-sol" {
		t.Fatalf("chosen model: %+v %v", chosen, err)
	}
	before := len(stub.Requests())
	if _, err := s.Create(ctx, createRequest{Name: "key", Type: "codex-api-key", Credential: "sk-fixture-db-2", Model: "gpt-6-sol"}); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("duplicate: %v", err)
	}
	stub.Refuse("sk-fixture-db-refused", "fixture refusal")
	if _, err := s.Create(ctx, createRequest{Name: "refused", Type: "codex-api-key", Credential: "sk-fixture-db-refused", Model: "gpt-6-sol"}); statusOf(err) != http.StatusUnprocessableEntity {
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
	// The duplicate asked nothing; the refused key stopped at its first page.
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
	// A test result is stored until the credential is replaced.
	if tested, err := s.Check(ctx, "key"); err != nil || tested.Check == nil || tested.Check.Status != CheckRefused {
		t.Fatalf("stored check: %+v %v", tested, err)
	}
	stub.Accept("sk-fixture-db")
	replaced := "sk-fixture-db"
	if changed, err := s.Edit(ctx, "key", editRequest{Credential: &replaced}); err != nil || changed.Provider.Check != nil {
		t.Fatalf("check after replacement: %+v %v", changed, err)
	}
	editContracts(t, ctx, s, stub)
	removalContracts(t, ctx, s)
	addContracts(t, ctx, s, stub)
	upgradeContracts(t, ctx, s)
}

// Changing a provider marks the sandboxes of the agents that have it, on the
// hosts where they were Installed, and no others.
func editContracts(t *testing.T, ctx context.Context, s *Service, stub *modelstub.Server) {
	exec := func(statement string) {
		t.Helper()
		if _, err := s.DB.Exec(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	// "key" is the default of the agent in "default", only held by the one in
	// "held", and not held in "other"; "empty" has no agent.
	for _, name := range []string{"default", "held", "other", "empty"} {
		exec("INSERT INTO sandboxes(name,identifier,max_install_count,user_name,key_fingerprint,private_key_ciphertext,public_key) VALUES('" + name + "','" + name + "',3,'" + name + "','f','x','k')")
	}
	exec("INSERT INTO hosts(id) VALUES('h1'),('h2'),('h3'),('h4')")
	exec("INSERT INTO sandbox_hosts(sandbox_name,host_name,state,key_fingerprint) SELECT s.name,h.id,'installed','f' FROM sandboxes s CROSS JOIN hosts h")
	exec("UPDATE sandbox_hosts SET state='failed' WHERE host_name='h3'")
	exec("UPDATE sandbox_hosts SET state='installing' WHERE host_name='h4'")
	exec("INSERT INTO agents(identifier,name,type,sandbox_identifier,version,default_provider) VALUES('a','a','codex','default','1.0.0','key'),('b','b','codex','held','1.0.0','sign in'),('c','c','codex','other','1.0.0','sign in')")
	exec("INSERT INTO agent_providers(agent_identifier,provider_name,agent_type,provider_type) VALUES('a','key','codex','codex-api-key'),('b','sign in','codex','codex-chatgpt'),('b','key','codex','codex-api-key'),('c','sign in','codex','codex-chatgpt')")
	states := func() map[string]string {
		t.Helper()
		rows, err := s.DB.Query(ctx, "SELECT sandbox_name, string_agg(state,',' ORDER BY host_name) FROM sandbox_hosts GROUP BY 1")
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]string{}
		for rows.Next() {
			var name, joined string
			if err := rows.Scan(&name, &joined); err != nil {
				t.Fatal(err)
			}
			out[name] = joined
		}
		return out
	}
	const before = "installed,installed,failed,installing"
	const marked = "configured,configured,failed,installing"
	untouched := map[string]string{"default": before, "held": before, "other": before, "empty": before}
	affected := map[string]string{"default": marked, "held": marked, "other": before, "empty": before}
	reinstall := func() { exec("UPDATE sandbox_hosts SET state='installed' WHERE state='configured'") }
	text := func(value string) *string { return &value }
	get := func() *Provider {
		t.Helper()
		p, err := s.Get(ctx, "key")
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	stored := func(want string) {
		t.Helper()
		if got, err := s.Credential(ctx, "key"); err != nil || string(got) != want {
			t.Fatalf("stored credential is not the expected one: %v", err)
		}
	}
	added := get()

	stub.Refuse("sk-fixture-db-next-refused", "fixture refusal")
	for _, test := range []struct {
		name   string
		req    editRequest
		status int
		reason string
	}{
		{"key", editRequest{}, http.StatusBadRequest, "at least one change"},
		{"absent", editRequest{Description: text("x")}, http.StatusNotFound, "not found"},
		{"key", editRequest{Credential: text("sk-fixture-db-next-refused"), Model: text("gpt-6-sol"), Description: text("x")}, http.StatusUnprocessableEntity, "the previous credential stays in use"},
		{"key", editRequest{Credential: text("")}, http.StatusBadRequest, "API key is required"},
		{"key", editRequest{Model: text(""), Description: text("x")}, http.StatusBadRequest, "cannot be left out or cleared"},
		{"key", editRequest{Model: text(" gpt-6-sol"), Description: text("x")}, http.StatusBadRequest, "a model's name"},
		{"key", editRequest{Labels: map[string]string{"a": ""}}, http.StatusBadRequest, "labels"},
		{"sign in", editRequest{Credential: text("")}, http.StatusBadRequest, "must not be empty"},
	} {
		if _, err := s.Edit(ctx, test.name, test.req); statusOf(err) != test.status || !strings.Contains(err.Error(), test.reason) {
			t.Errorf("%s: %v, want %d %q", test.name, err, test.status, test.reason)
		}
	}
	stored("sk-fixture-db")
	if p := get(); p.CredentialChangedAt != added.CredentialChangedAt || p.DefaultModel != added.DefaultModel || p.Description != "" || !maps.Equal(states(), untouched) {
		t.Fatalf("a refused edit changed something: %+v %v", p, states())
	}

	// A description and labels act on nothing.
	change, err := s.Edit(ctx, "key", editRequest{Description: text("renamed"), Labels: map[string]string{"team": "a"}})
	if err != nil || change.Provider.Description != "renamed" || change.Provider.Labels["team"] != "a" || len(change.NeedsSync) != 0 || !maps.Equal(states(), untouched) {
		t.Fatalf("details: %+v %v %v", change, err, states())
	}
	change, err = s.Edit(ctx, "key", editRequest{Description: text(""), Labels: map[string]string{}})
	if err != nil || change.Provider.Description != "" || len(change.Provider.Labels) != 0 {
		t.Fatalf("cleared details: %+v %v", change, err)
	}
	// The model it already has is not a change.
	change, err = s.Edit(ctx, "key", editRequest{Model: text(added.DefaultModel)})
	if err != nil || len(change.NeedsSync) != 0 || !maps.Equal(states(), untouched) {
		t.Fatalf("same model: %+v %v", change, err)
	}

	needed := []SyncNeeded{
		{"h1", "clawctl sandbox sync default --host h1"}, {"h2", "clawctl sandbox sync default --host h2"},
		{"h1", "clawctl sandbox sync held --host h1"}, {"h2", "clawctl sandbox sync held --host h2"},
	}
	requestsBefore := len(stub.Requests())
	change, err = s.Edit(ctx, "key", editRequest{Credential: text(" sk-fixture-db-next\n")})
	if err != nil {
		t.Fatal(err)
	}
	stored("sk-fixture-db-next")
	if change.Provider.CredentialChangedAt <= added.CredentialChangedAt || !slices.Equal(change.NeedsSync, needed) || !maps.Equal(states(), affected) {
		t.Fatalf("replacement: %+v %v", change, states())
	}
	if got := stub.Requests(); len(got) != requestsBefore+1 || got[requestsBefore].Credential != "sk-fixture-db-next" {
		t.Fatalf("a replacement is validated once: %d requests", len(got)-requestsBefore)
	}
	var count int
	if err := s.DB.QueryRow(ctx, "SELECT count(*) FROM provider_credentials WHERE provider_name='key'").Scan(&count); err != nil || count != 1 {
		t.Fatalf("credential records = %d %v", count, err)
	}

	reinstall()
	change, err = s.Edit(ctx, "key", editRequest{Model: text("gpt-6.3-astra")})
	if err != nil || change.Provider.DefaultModel != "gpt-6.3-astra" || !slices.Equal(change.NeedsSync, needed) || !maps.Equal(states(), affected) {
		t.Fatalf("model: %+v %v %v", change, err, states())
	}
	// A sign-in file is replaced byte for byte, without a request.
	reinstall()
	requests := len(stub.Requests())
	replacement := "{\"tokens\":\"fixture-sign-in-next\"}\n"
	if _, err := s.Edit(ctx, "sign in", editRequest{Credential: &replacement}); err != nil {
		t.Fatal(err)
	}
	got, err := s.Credential(ctx, "sign in")
	if err != nil || string(got) != replacement || len(stub.Requests()) != requests {
		t.Fatalf("sign-in file: %v", err)
	}
	if want := (map[string]string{"default": before, "held": marked, "other": marked, "empty": before}); !maps.Equal(states(), want) {
		t.Fatalf("states after the sign-in file = %v", states())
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
