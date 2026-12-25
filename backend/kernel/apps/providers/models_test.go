// What is asked of each model service, and what adding a provider does with the
// answer. The model services are the shared stand-in, whose lists are paged.
package providers

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"github.com/ric03uec/clawrium/backend/kernel/system/modelstub"
)

// requested is what the stand-in received, as "service path?query" lines.
func requested(stub *modelstub.Server) []string {
	var out []string
	for _, r := range stub.Requests() {
		labels := strings.Split(r.Host, ".")
		line := labels[len(labels)-2] + " " + r.Path
		if r.Query != "" {
			line += "?" + r.Query
		}
		out = append(out, line)
	}
	return out
}

func credentialFor(kind string) string {
	if kind == codexChatGPT {
		return signInFile(time.Now().Add(time.Hour))
	}
	return "sk-fixture-unit-" + kind
}

// sentWith is the credential a service receives for what the operator gave.
func sentWith(kind, credential string) string {
	if kind == codexChatGPT {
		return strings.Split(strings.Split(credential, `"access_token":"`)[1], `"`)[0]
	}
	return credential
}

func TestEveryTypeFetchesItsWholeList(t *testing.T) {
	for kind, test := range map[string]struct {
		host string
		sent []string
	}{
		codexChatGPT:  {modelstub.Hosts[1], []string{"chatgpt /backend-api/codex/models?client_version=0.180.0"}},
		codexKey:      {modelstub.Hosts[0], []string{"openai /v1/models", "openai /v1/models?after=gpt-6.1-sol", "openai /v1/models?after=gpt-6-luna"}},
		claudeKey:     {modelstub.Hosts[3], []string{"anthropic /v1/models?limit=1000", "anthropic /v1/models?after_id=claude-fixture-sonnet&limit=1000"}},
		openRouterKey: {modelstub.Hosts[4], []string{"openrouter /api/v1/key", "openrouter /api/v1/models", "openrouter /api/v1/models?offset=2", "openrouter /api/v1/models?offset=4"}},
	} {
		s, stub := testService(t)
		supported, err := lookup(kind)
		if err != nil {
			t.Fatal(err)
		}
		models, failed := s.models(context.Background(), supported, credentialFor(kind))
		if failed != nil || !slices.Equal(models, modelstub.Lists[test.host]) {
			t.Errorf("%s: list %v %+v, want %v", kind, models, failed, modelstub.Lists[test.host])
		}
		if got := requested(stub); !slices.Equal(got, test.sent) {
			t.Errorf("%s: requests %q, want %q", kind, got, test.sent)
		}
		for _, r := range stub.Requests() {
			if version := r.Header.Get("Anthropic-Version"); (kind == claudeKey) != (version != "") {
				t.Errorf("%s: anthropic-version %q", kind, version)
			}
		}
	}
}

// A refused credential and a list that cannot be fetched are told apart, and
// neither repeats the credential. Nothing is saved: these have no database.
func TestCredentialsAndListsThatFail(t *testing.T) {
	ctx := context.Background()
	for _, kind := range Types() {
		s, stub := testService(t)
		credential := credentialFor(kind.Type)
		sent := sentWith(kind.Type, credential)
		stub.Refuse(sent, "this credential is revoked: "+sent)
		_, failed := s.models(ctx, kind, credential)
		if failed == nil || !failed.refused() || !strings.Contains(failed.why, "answered 401: this credential is revoked: [redacted]") {
			t.Errorf("%s refused: %+v", kind.Type, failed)
		}
		// OpenRouter's list is public, so its key is refused before the list.
		if kind.Type == openRouterKey && !slices.Equal(requested(stub), []string{"openrouter /api/v1/key"}) {
			t.Errorf("openrouter: %q", requested(stub))
		}
		stub.Reset()
		stub.Unlist(sent, "the list is out")
		_, failed = s.models(ctx, kind, credential)
		if failed == nil || failed.refused() || failed.why != "the model service answered 503: the list is out" {
			t.Errorf("%s unlisted: %+v", kind.Type, failed)
		}
	}
	s, stub := testService(t)
	chatgpt, _ := lookup(codexChatGPT)
	for name, file := range map[string]string{"no sign-in": `{"tokens":{}}`, "not a file": "nonsense", "expired": signInFile(time.Now().Add(-time.Minute))} {
		if _, failed := s.models(ctx, chatgpt, file); failed == nil || !failed.refused() {
			t.Errorf("%s: %+v", name, failed)
		}
	}
	if len(stub.Requests()) != 0 {
		t.Errorf("a sign-in that cannot work was sent: %q", requested(stub))
	}
	s.Client = &http.Client{Transport: failingTransport{}}
	key, _ := lookup(claudeKey)
	if _, failed := s.models(ctx, key, "sk-fixture-unit-unreachable"); failed == nil || failed.code != 0 || strings.Contains(failed.why, "sk-") {
		t.Errorf("unreachable: %+v", failed)
	}
}

// Adding in two steps fetches once; a provider always has a listed default.
func addContracts(t *testing.T, ctx context.Context, s *Service, stub *modelstub.Server) {
	for _, kind := range []string{openRouterKey, claudeKey} {
		stub.Reset()
		name, key := "added "+kind, "sk-fixture-db-added-"+kind
		supported, _ := lookup(kind)
		check, models, err := s.Test(ctx, "session", testRequest{Type: kind, Credential: key})
		if err != nil || check.Status != CheckValid || len(models) == 0 {
			t.Fatalf("%s test: %+v %v %v", kind, check, models, err)
		}
		fetches := len(stub.Requests())
		for model, reason := range map[string]string{"": "cannot be left out or cleared", "unlisted/model": "does not list model"} {
			if _, err := s.Create(ctx, createRequest{Name: name, Type: kind, Credential: key, Model: model}); statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), reason) {
				t.Fatalf("%s with model %q: %v", kind, model, err)
			}
		}
		added, err := s.Create(ctx, createRequest{Name: name, Type: kind, Credential: key, Model: models[len(models)-1]})
		if err != nil || added.DefaultModel != models[len(models)-1] || added.Check == nil || added.Check.Status != CheckValid {
			t.Fatalf("%s: %+v %v", kind, added, err)
		}
		if got := len(stub.Requests()); got != fetches {
			t.Fatalf("%s: adding fetched again: %q", kind, requested(stub))
		}
		if _, ok := s.recall(s.digest(supported, key)); ok {
			t.Fatalf("%s: the list was kept after adding", kind)
		}
		// Replacing the key takes one request, the one that shows the key works.
		stub.Reset()
		next := key + "-next"
		if _, err := s.Edit(ctx, name, editRequest{Credential: &next}); err != nil {
			t.Fatal(err)
		}
		if got := requested(stub); len(got) != 1 || got[0] != map[string]string{openRouterKey: "openrouter /api/v1/key", claudeKey: "anthropic /v1/models?limit=1"}[kind] {
			t.Fatalf("%s replacement: %q", kind, got)
		}
		stub.Refuse(key+"-refused", "revoked")
		refused := key + "-refused"
		if _, err := s.Edit(ctx, name, editRequest{Credential: &refused}); statusOf(err) != http.StatusUnprocessableEntity || !strings.Contains(err.Error(), "previous credential stays in use") {
			t.Fatalf("%s refused replacement: %v", kind, err)
		}
	}
	// Without the first step, adding fetches the list itself, and saves nothing
	// when it cannot.
	stub.Reset()
	for key, fail := range map[string]func(string, string){"sk-fixture-db-unlisted": stub.Unlist, "sk-fixture-db-no": stub.Refuse} {
		fail(key, "no")
		_, err := s.Create(ctx, createRequest{Name: "never", Type: openRouterKey, Credential: key, Model: "fixture/alpha"})
		if (statusOf(err) != http.StatusBadGateway && statusOf(err) != http.StatusUnprocessableEntity) || !strings.Contains(err.Error(), "nothing was saved: the model service answered") {
			t.Fatalf("%s: %v", key, err)
		}
	}
	if _, err := s.Get(ctx, "never"); statusOf(err) != http.StatusNotFound {
		t.Fatalf("saved without a list: %v", err)
	}
}

// A provider stored by the release before this one, when the default came from
// a list the product shipped and no test was run on adding, keeps its default
// model and keeps working.
func upgradeContracts(t *testing.T, ctx context.Context, s *Service) {
	sealed, err := s.seal("from before", []byte("sk-fixture-db-before"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.Exec(ctx, "INSERT INTO providers(name,type,default_model) VALUES('from before','codex-api-key','gpt-6-terra-retired')"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.Exec(ctx, "INSERT INTO provider_credentials(provider_name,ciphertext) VALUES('from before',$1)", sealed); err != nil {
		t.Fatal(err)
	}
	for _, migration := range []string{Migration(), CheckMigration(), activity.Migration()} {
		if _, err := s.DB.Exec(ctx, migration); err != nil {
			t.Fatal(err)
		}
	}
	kept, err := s.Get(ctx, "from before")
	if err != nil || kept.DefaultModel != "gpt-6-terra-retired" || kept.Check != nil {
		t.Fatalf("after upgrade: %+v %v", kept, err)
	}
	// Its default need not be in any list: the test says so and changes nothing.
	tested, err := s.Check(ctx, "from before")
	if err != nil || tested.Check.Status != CheckValid || !strings.Contains(tested.Check.Detail, "not in the list") || tested.DefaultModel != kept.DefaultModel {
		t.Fatalf("check after upgrade: %+v %v", tested, err)
	}
	note := "still here"
	edited, err := s.Edit(ctx, "from before", editRequest{Description: &note})
	if err != nil || edited.Provider.DefaultModel != kept.DefaultModel {
		t.Fatalf("edit after upgrade: %+v %v", edited, err)
	}
	if stored, err := s.Credential(ctx, "from before"); err != nil || string(stored) != "sk-fixture-db-before" {
		t.Fatalf("credential after upgrade: %v", err)
	}
}
