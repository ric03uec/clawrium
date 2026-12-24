package providers

// The database contracts of removing a provider, run from TestPostgresProviders
// on the sandboxes, agents and hosts that editContracts leaves.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ric03uec/clawrium/backend/kernel/apps/agents"
)

func editProviders(ctx context.Context, s *Service, agent string, add, takeOff []string, byDefault string) error {
	body, err := json.Marshal(map[string]any{"add_providers": add, "remove_providers": takeOff, "default_provider": byDefault})
	if err != nil {
		return err
	}
	response := httptest.NewRecorder()
	(&agents.Service{DB: s.DB}).Handler(response, httptest.NewRequestWithContext(ctx, http.MethodPatch, "/api/agents/"+agent, bytes.NewReader(body)))
	if response.Code != http.StatusOK {
		return errors.New(response.Body.String())
	}
	return nil
}

func removalContracts(t *testing.T, ctx context.Context, s *Service) {
	exec := func(statement string) {
		t.Helper()
		if _, err := s.DB.Exec(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	states := func() map[string]string {
		t.Helper()
		rows, err := s.DB.Query(ctx, "SELECT sandbox_name, string_agg(state,',' ORDER BY host_name) FROM sandbox_hosts GROUP BY 1")
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]string{}
		var name, joined string
		for rows.Next() {
			if err := rows.Scan(&name, &joined); err != nil {
				t.Fatal(err)
			}
			out[name] = joined
		}
		return out
	}
	count := func(query string) (n int) {
		t.Helper()
		if err := s.DB.QueryRow(ctx, query).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	exec("UPDATE sandbox_hosts SET state='installed' WHERE state='configured'")
	const before = "installed,installed,failed,installing"
	const marked = "configured,configured,failed,installing"
	untouched := map[string]string{"default": before, "held": before, "other": before, "empty": before}
	hosts := []string{"h1", "h2", "h3", "h4"}
	agentService := &agents.Service{DB: s.DB}
	agent := func(ref string) *agents.Agent {
		t.Helper()
		a, err := agentService.Get(ctx, ref)
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	is := func(ref, state, reason, byDefault string) {
		t.Helper()
		if a := agent(ref); a.State != state || a.StateReason != reason || a.DefaultProvider != byDefault {
			t.Errorf("agent %s is %s (%s), default %q; want %s (%s), default %q", ref, a.State, a.StateReason, a.DefaultProvider, state, reason, byDefault)
		}
	}
	remove := func(name string, identifiers, on []string) *Change {
		t.Helper()
		change, err := s.Delete(ctx, name, deleteRequest{ConfirmName: name, Agents: identifiers, Hosts: on})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.Get(ctx, name); statusOf(err) != http.StatusNotFound {
			t.Fatalf("%s survived its removal: %v", name, err)
		}
		if _, err := s.Credential(ctx, name); err == nil {
			t.Fatalf("the credential of %s survived its removal", name)
		}
		return change
	}

	// A confirmation that does not match what there is removes nothing.
	for _, test := range []struct {
		name, reason string
		req          deleteRequest
		status       int
	}{
		{"absent", "provider not found", deleteRequest{ConfirmName: "absent"}, http.StatusNotFound},
		{"key", "must match the provider name", deleteRequest{ConfirmName: "other", Agents: []string{"a", "b"}, Hosts: hosts}, http.StatusConflict},
		{"key", "current agents: a, b; hosts: h1, h2, h3, h4", deleteRequest{ConfirmName: "key", Agents: []string{"a"}, Hosts: hosts}, http.StatusConflict},
		{"key", "what uses the provider changed", deleteRequest{ConfirmName: "key", Agents: []string{"a", "b"}, Hosts: hosts[:3]}, http.StatusConflict},
	} {
		if _, err := s.Delete(ctx, test.name, test.req); statusOf(err) != test.status || !strings.Contains(err.Error(), test.reason) {
			t.Errorf("%+v: %v, want %d %q", test.req, err, test.status, test.reason)
		}
	}
	if count("SELECT count(*) FROM provider_credentials WHERE provider_name='key'") != 1 || !maps.Equal(states(), untouched) {
		t.Fatalf("a refused removal changed something: %v", states())
	}

	if _, err := s.Create(ctx, createRequest{Name: "spare", Type: "codex-chatgpt", Credential: signInFile(time.Now().Add(time.Hour)), Model: "gpt-6-sol"}); err != nil {
		t.Fatal(err)
	}
	if change := remove("spare", nil, nil); len(change.NeedsSync) != 0 || !maps.Equal(states(), untouched) {
		t.Fatalf("an unused provider affected something: %+v %v", change, states())
	}

	change := remove("key", []string{"b", "a"}, hosts)
	if want := []SyncNeeded{
		{"h1", "clawctl sandbox sync default --host h1"}, {"h2", "clawctl sandbox sync default --host h2"},
		{"h1", "clawctl sandbox sync held --host h1"}, {"h2", "clawctl sandbox sync held --host h2"},
	}; !slices.Equal(change.NeedsSync, want) {
		t.Errorf("needs sync = %v", change.NeedsSync)
	}
	if want := (map[string]string{"default": marked, "held": marked, "other": before, "empty": before}); !maps.Equal(states(), want) {
		t.Errorf("states = %v", states())
	}
	if len(change.Provider.Agents) != 2 || change.Provider.Agents[0].State != "failed" || change.Provider.Agents[0].StateReason != "provider key was removed" {
		t.Errorf("returned agents = %+v", change.Provider.Agents)
	}
	is("a", "failed", "provider key was removed", "key")
	is("b", "failed", "provider key was removed", "sign in")
	is("c", "configured", "", "sign in")
	if got := agent("a").Providers; len(got) != 1 || !got[0].Removed || got[0].Name != "key" || got[0].Type != "codex-api-key" {
		t.Errorf("a removed provider is listed as %+v", got)
	}

	// A later provider of the same name is another provider.
	if _, err := s.Create(ctx, createRequest{Name: "key", Type: "codex-chatgpt", Credential: signInFile(time.Now().Add(time.Hour)), Model: "gpt-6-sol"}); err != nil {
		t.Fatal(err)
	}
	if p, err := s.Get(ctx, "key"); err != nil || len(p.Agents) != 0 {
		t.Fatalf("a new provider inherited agents: %+v %v", p, err)
	}
	is("a", "failed", "provider key was removed", "key")
	if err := editProviders(ctx, s, "a", []string{"key"}, nil, ""); err == nil || !strings.Contains(err.Error(), "still lists the deleted provider") {
		t.Errorf("adding a namesake: %v", err)
	}

	// Taking the removed provider off recovers the agent.
	edit := func(ref string, add, takeOff []string, byDefault string) {
		t.Helper()
		if err := editProviders(ctx, s, ref, add, takeOff, byDefault); err != nil {
			t.Fatal(err)
		}
	}
	edit("a", nil, []string{"key"}, "")
	is("a", "created", "it has no provider", "")
	edit("b", nil, []string{"key"}, "")
	is("b", "configured", "", "sign in")

	for _, name := range []string{"first", "second", "third"} {
		if _, err := s.Create(ctx, createRequest{Name: name, Type: "codex-chatgpt", Credential: signInFile(time.Now().Add(time.Hour)), Model: "gpt-6-sol"}); err != nil {
			t.Fatal(err)
		}
		if name == "first" {
			exec("INSERT INTO agents(identifier,name,type,sandbox_identifier,version,default_provider) VALUES('d','d','codex','empty','1.0.0','first')")
		}
		exec("INSERT INTO agent_providers(agent_identifier,provider_name,agent_type,provider_type) SELECT 'd',name,'codex',type FROM providers WHERE name='" + name + "'")
	}
	remove("second", []string{"d"}, hosts)
	remove("first", []string{"d"}, hosts)
	is("d", "failed", "providers first, second were removed", "first")
	if err := editProviders(ctx, s, "d", nil, nil, "second"); err == nil || !strings.Contains(err.Error(), "cannot be the default") {
		t.Errorf("a removed default: %v", err)
	}
	// The default goes to the next provider that still exists.
	edit("d", nil, []string{"first"}, "")
	is("d", "failed", "provider second was removed", "third")
	edit("d", nil, []string{"second"}, "")
	is("d", "configured", "", "third")
}
