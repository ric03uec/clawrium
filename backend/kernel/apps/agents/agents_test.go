// Kernel contracts for agents. The database contracts run when an owned
// database is supplied, as scripts/verify-agent-api.sh does.
package agents_test

import (
	"context"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"github.com/ric03uec/clawrium/backend/kernel/apps/agents"
	"github.com/ric03uec/clawrium/backend/kernel/apps/providers"
	"github.com/ric03uec/clawrium/backend/kernel/apps/sandboxes"
)

func TestAgentNames(t *testing.T) {
	for name, want := range map[string]string{"Code Reviewer": "code-reviewer", "codex_1": "codex-1"} {
		if id, err := agents.ValidName(name); err != nil || id != want {
			t.Errorf("ValidName(%q) = %q, %v", name, id, err)
		}
	}
	for _, name := range []string{"", "a/b", "..", "new", "New", "!!!", "a\nb", strings.Repeat("a", 64), strings.Repeat("a ", 61)} {
		if _, err := agents.ValidName(name); err == nil {
			t.Errorf("ValidName(%q) was accepted", name)
		}
	}
}

func TestDefaultSuccession(t *testing.T) {
	held := []string{"a", "b", "c"}
	for _, test := range []struct {
		current, want string
		removed       []string
	}{
		{"a", "a", nil},
		{"b", "b", []string{"a"}},
		{"a", "b", []string{"a"}},
		{"b", "c", []string{"b"}},
		{"c", "a", []string{"c"}},
		{"b", "a", []string{"b", "c"}},
		{"a", "", []string{"a", "b", "c"}},
		{"", "a", nil},
	} {
		if got := agents.NextDefault(held, test.current, test.removed); got != test.want {
			t.Errorf("default %q without %v = %q, want %q", test.current, test.removed, got, test.want)
		}
	}
	if got := agents.NextDefault(nil, "", nil); got != "" {
		t.Errorf("default of no providers = %q", got)
	}
}

func TestDefaultAfterRemovedProviders(t *testing.T) {
	held := []string{"a", "b", "c"}
	for _, test := range []struct {
		current           string
		takenOff          []string
		removed           []string
		want, explanation string
	}{
		{"a", nil, []string{"a"}, "a", "a removed default stays until it is taken off"},
		{"a", []string{"a"}, []string{"a"}, "b", "the next one takes over"},
		{"a", []string{"a"}, []string{"a", "b"}, "c", "a provider that exists comes first"},
		{"a", []string{"a"}, []string{"a", "b", "c"}, "b", "else the next listed"},
		{"a", held, []string{"a"}, "", "none are left"},
	} {
		if got := agents.DefaultAfter(held, test.current, test.takenOff, test.removed); got != test.want {
			t.Errorf("%s: got %q, want %q", test.explanation, got, test.want)
		}
	}
}

func TestSyncCommands(t *testing.T) {
	got := agents.SyncCommands("dev-box", []string{"h1"})
	if len(got) != 1 || got[0].Host != "h1" || got[0].Command != "clawctl sandbox sync dev-box --host h1" {
		t.Fatalf("commands = %+v", got)
	}
	if empty := agents.SyncCommands("dev-box", nil); empty == nil || len(empty) != 0 {
		t.Fatalf("no hosts = %#v", empty)
	}
}

func TestPostgresAgents(t *testing.T) {
	dsn := os.Getenv("CLAWRIUM_AGENT_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("CLAWRIUM_AGENT_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, statement, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("CREATE TABLE IF NOT EXISTS hosts (id text PRIMARY KEY, name text NOT NULL DEFAULT '', address text NOT NULL DEFAULT '')")
	for _, migration := range []string{sandboxes.Migration(), sandboxes.EditMigration(), sandboxes.InstallMigration(), sandboxes.SyncMigration(), sandboxes.UninstallMigration(), sandboxes.AgentMigration(), providers.Migration(), providers.CheckMigration(), agents.Migration(), agents.RemovalMigration(), sandboxes.LogMigration(), sandboxes.TerminalMigration(), agents.CompatibilityMigration(), agents.PiMigration(), agents.ClaudeCodeMigration(), activity.Migration()} {
		exec(migration)
	}
	key := []byte("01234567890123456789012345678901")
	sandboxService, err := sandboxes.New(pool, key)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"one", "two", "three"} {
		exec("INSERT INTO sandboxes(name,identifier,max_install_count,user_name,key_fingerprint,private_key_ciphertext,public_key) VALUES($1,$1,3,$1,'f','x','k')", name)
	}
	for _, name := range []string{"sign-in", "key", "spare"} {
		kind := map[string]string{"sign-in": "codex-chatgpt"}[name]
		if kind == "" {
			kind = "codex-api-key"
		}
		exec("INSERT INTO providers(name,type,default_model) VALUES($1,$2,'gpt-6.3-astra')", name, kind)
	}
	// Two hosts where "one" is installed and one where it is not.
	exec("INSERT INTO hosts(id) VALUES('h1'),('h2'),('h3')")
	exec("INSERT INTO sandbox_hosts(sandbox_name,host_name,state,key_fingerprint) VALUES('one','h1','installed','f'),('one','h2','installed','f'),('one','h3','failed','f'),('two','h1','installed','f')")
	states := func(sandbox string) []string {
		t.Helper()
		record, err := sandboxService.Get(ctx, sandbox)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, host := range record.Hosts {
			out = append(out, host.State)
		}
		return out
	}
	installed := func() { exec("UPDATE sandbox_hosts SET state='installed' WHERE host_name<>'h3'") }
	// Creating in a sandbox marks every host where it was Installed, no other.
	changed := []string{"configured", "configured", "failed"}

	s := &agents.Service{DB: pool}
	types, err := s.Types(ctx)
	var accepted []string
	for _, kind := range types {
		accepted = append(accepted, fmt.Sprintf("%s %s", kind.Type, strings.Join(kind.ProviderTypes, ",")))
	}
	if want := []string{"codex codex-api-key,codex-chatgpt", "pi claude-api-key,codex-api-key,openrouter-api-key", "claude-code claude-api-key"}; err != nil || !slices.Equal(accepted, want) || types[0].DefaultVersion == "" || types[1].DefaultVersion != "1.11.0" || types[2].DefaultVersion != "2.1.352" {
		t.Fatalf("types = %q %v, want %q", accepted, err, want)
	}
	create := func(req agents.CreateRequest) (*agents.Agent, error) {
		if req.Type == "" {
			req.Type = "codex"
		}
		change, err := s.Create(ctx, req)
		if err != nil {
			return nil, err
		}
		return &change.Agent, nil
	}
	refused := func(err error, reason string) {
		t.Helper()
		if err == nil || !strings.Contains(err.Error(), reason) {
			t.Fatalf("error = %v, want %q", err, reason)
		}
	}
	first, err := create(agents.CreateRequest{Name: "First Agent", Sandbox: "one"})
	if err != nil {
		t.Fatal(err)
	}
	if first.Identifier != "first-agent" || first.State != "created" || first.StateReason != "it has no provider" || first.Version != types[0].DefaultVersion || first.DefaultProvider != "" || len(first.Providers) != 0 || len(first.Hosts) != 3 {
		t.Fatalf("created = %+v", first)
	}
	if got := states("one"); !slices.Equal(got, changed) {
		t.Fatalf("hosts after create = %v", got)
	}
	if got := states("two"); !slices.Equal(got, []string{"installed"}) {
		t.Fatalf("another sandbox changed: %v", got)
	}
	for _, test := range []struct {
		req    agents.CreateRequest
		reason string
	}{
		{agents.CreateRequest{Name: "second", Sandbox: "one"}, `sandbox "one" already has a Codex agent`},
		{agents.CreateRequest{Name: "First Agent", Sandbox: "two"}, "already exists"},
		{agents.CreateRequest{Name: "first-agent", Sandbox: "two"}, "already exists"},
		{agents.CreateRequest{Name: "x", Type: "claude", Sandbox: "two"}, "supported types: codex"},
		{agents.CreateRequest{Name: "x", Type: "claude-code", Sandbox: "two", Providers: []string{"key"}}, `provider "key" is of type codex-api-key, which a claude-code agent does not accept; accepted provider types: claude-api-key`},
		{agents.CreateRequest{Name: "x", Sandbox: "absent"}, "sandbox not found"},
		{agents.CreateRequest{Name: "x"}, "sandbox is required"},
		{agents.CreateRequest{Name: "x", Sandbox: "two", Version: "latest"}, "version must look like"},
		{agents.CreateRequest{Name: "x", Sandbox: "two", Providers: []string{"absent"}}, "not found"},
		{agents.CreateRequest{Name: "x", Sandbox: "two", Providers: []string{"key", "key"}}, "given twice"},
		{agents.CreateRequest{Name: "x", Sandbox: "two", Providers: []string{"key"}, DefaultProvider: "spare"}, "is not one of"},
	} {
		_, err := create(test.req)
		refused(err, test.reason)
	}
	if list, err := s.List(ctx, ""); err != nil || len(list) != 1 {
		t.Fatalf("a refused agent was saved: %+v %v", list, err)
	}

	// The same provider on two agents, the first given as the default.
	second, err := create(agents.CreateRequest{Name: "second", Sandbox: "two", Version: "1.2.3", Providers: []string{"key", "sign-in"}})
	if err != nil || second.DefaultProvider != "key" || second.State != "configured" || second.StateReason != "" || second.Version != "1.2.3" {
		t.Fatalf("second = %+v %v", second, err)
	}
	named, err := create(agents.CreateRequest{Name: "third", Sandbox: "three", Providers: []string{"key", "sign-in"}, DefaultProvider: "sign-in"})
	if err != nil || named.DefaultProvider != "sign-in" {
		t.Fatalf("named default = %+v %v", named, err)
	}

	edit := func(req agents.EditRequest) *agents.Agent {
		t.Helper()
		installed()
		change, err := s.Edit(ctx, "First Agent", req)
		if err != nil {
			t.Fatal(err)
		}
		if want := agents.SyncCommands("one", []string{"h1", "h2"}); !slices.Equal(change.NeedsSync, want) {
			t.Fatalf("needs sync after %+v = %v", req, change.NeedsSync)
		}
		if got := states("one"); !slices.Equal(got, changed) {
			t.Fatalf("hosts after %+v = %v", req, got)
		}
		return &change.Agent
	}
	if a := edit(agents.EditRequest{AddProviders: []string{"key", "sign-in", "spare"}}); a.DefaultProvider != "key" || a.State != "configured" || len(a.Providers) != 3 {
		t.Fatalf("added = %+v", a)
	}
	if a := edit(agents.EditRequest{DefaultProvider: "sign-in"}); a.DefaultProvider != "sign-in" {
		t.Fatalf("default = %+v", a)
	}
	// Choosing what is already chosen changes nothing anywhere.
	installed()
	if _, err := s.Edit(ctx, "first-agent", agents.EditRequest{DefaultProvider: "sign-in"}); err != nil || !slices.Equal(states("one"), []string{"installed", "installed", "failed"}) {
		t.Fatalf("no-op edit: %v %v", err, states("one"))
	}
	for _, test := range []struct {
		req    agents.EditRequest
		reason string
	}{
		{agents.EditRequest{}, "at least one change"},
		{agents.EditRequest{AddProviders: []string{"key"}}, "already has"},
		{agents.EditRequest{AddProviders: []string{"absent"}}, "not found"},
		{agents.EditRequest{RemoveProviders: []string{"absent"}}, "does not have"},
		{agents.EditRequest{DefaultProvider: "absent"}, "is not one of"},
		// All or nothing: the removal is not kept when the default is refused.
		{agents.EditRequest{RemoveProviders: []string{"spare"}, DefaultProvider: "spare"}, "is not one of"},
	} {
		_, err := s.Edit(ctx, "first-agent", test.req)
		refused(err, test.reason)
	}
	if got := states("one"); !slices.Equal(got, []string{"installed", "installed", "failed"}) {
		t.Fatalf("a refused edit changed hosts: %v", got)
	}
	if a := edit(agents.EditRequest{RemoveProviders: []string{"sign-in"}}); a.DefaultProvider != "spare" || len(a.Providers) != 2 {
		t.Fatalf("default succession = %+v", a)
	}
	if a := edit(agents.EditRequest{RemoveProviders: []string{"spare", "key"}}); a.DefaultProvider != "" || a.State != "created" || a.StateReason == "" {
		t.Fatalf("emptied = %+v", a)
	}

	// A provider of a type Codex does not accept, stored as a later release would.
	exec("INSERT INTO providers(name,type,default_model) VALUES('router','openrouter-api-key','m')")
	_, err = s.Edit(ctx, "first-agent", agents.EditRequest{AddProviders: []string{"router"}})
	refused(err, `provider "router" is of type openrouter-api-key, which a codex agent does not accept; accepted provider types: codex-api-key, codex-chatgpt`)
	exec("DELETE FROM providers WHERE name='router'")

	list, err := s.List(ctx, "two")
	if err != nil || len(list) != 1 || list[0].Name != "second" {
		t.Fatalf("sandbox list = %+v %v", list, err)
	}
	_, err = s.List(ctx, "absent")
	refused(err, "sandbox not found")
	record, err := sandboxService.Get(ctx, "two")
	if err != nil || len(record.Agents) != 1 || record.Agents[0].Name != "second" || record.Agents[0].State != "configured" {
		t.Fatalf("sandbox agents = %+v %v", record, err)
	}
	// A rename or a description changes nothing on any host.
	installed()
	text := func(v string) *string { return &v }
	untouched := []string{"installed", "installed", "failed"}
	change, err := s.Edit(ctx, "first-agent", agents.EditRequest{Name: text("Renamed Agent"), Description: text("described")})
	if err != nil || change.Agent.Name != "Renamed Agent" || change.Agent.Identifier != "first-agent" || change.Agent.Description != "described" || len(change.NeedsSync) != 0 || !slices.Equal(states("one"), untouched) {
		t.Fatalf("rename = %+v %v %v", change, err, states("one"))
	}
	change, err = s.Edit(ctx, "Renamed Agent", agents.EditRequest{Description: text(""), Version: text(change.Agent.Version)})
	if err != nil || change.Agent.Description != "" || len(change.NeedsSync) != 0 || !slices.Equal(states("one"), untouched) {
		t.Fatalf("same version = %+v %v %v", change, err, states("one"))
	}
	for _, test := range []struct {
		req    agents.EditRequest
		reason string
	}{
		{agents.EditRequest{Name: text("second")}, "already exists"},
		{agents.EditRequest{Name: text("a/b")}, "must not contain"},
		{agents.EditRequest{Name: text("")}, "name is required"},
		{agents.EditRequest{Version: text("latest")}, "version must look like"},
		// All or nothing: the name is not kept when the version is refused.
		{agents.EditRequest{Name: text("kept"), Version: text("1")}, "version must look like"},
	} {
		_, err := s.Edit(ctx, "first-agent", test.req)
		refused(err, test.reason)
	}
	_, err = create(agents.CreateRequest{Name: "Renamed Agent", Sandbox: "two"})
	refused(err, "already exists")
	if a, err := s.Get(ctx, "first-agent"); err != nil || a.Name != "Renamed Agent" {
		t.Fatalf("a refused edit renamed: %+v %v", a, err)
	}
	change, err = s.Edit(ctx, "first-agent", agents.EditRequest{Version: text("9.9.9")})
	if err != nil || change.Agent.Version != "9.9.9" || len(change.NeedsSync) != 2 || !slices.Equal(states("one"), changed) {
		t.Fatalf("version = %+v %v %v", change, err, states("one"))
	}

	// The delete repeats what was shown: a stale name or host list is refused.
	installed()
	for _, test := range []struct {
		req    agents.DeleteRequest
		reason string
	}{
		{agents.DeleteRequest{ConfirmName: "First Agent", Hosts: []string{"h1", "h2", "h3"}}, `must match the agent name "Renamed Agent"`},
		{agents.DeleteRequest{ConfirmName: "Renamed Agent", Hosts: []string{"h1"}}, "confirm the current hosts: h1, h2, h3"},
	} {
		_, err := s.Delete(ctx, "first-agent", test.req)
		refused(err, test.reason)
	}
	if !slices.Equal(states("one"), untouched) {
		t.Fatalf("a refused delete changed hosts: %v", states("one"))
	}
	change, err = s.Delete(ctx, "first-agent", agents.DeleteRequest{ConfirmName: "Renamed Agent", Hosts: []string{"h3", "h1", "h2"}})
	if err != nil || change.Agent.Name != "Renamed Agent" || len(change.NeedsSync) != 2 || !slices.Equal(states("one"), changed) {
		t.Fatalf("delete = %+v %v %v", change, err, states("one"))
	}
	_, err = s.Get(ctx, "first-agent")
	refused(err, "agent not found")
	// The sandbox is free for a new agent of the type.
	if _, err := create(agents.CreateRequest{Name: "First Agent", Sandbox: "one"}); err != nil {
		t.Fatal(err)
	}
	// On no host, a change and a delete touch nothing else.
	change, err = s.Edit(ctx, "third", agents.EditRequest{Version: text("2.0.0")})
	if err != nil || len(change.NeedsSync) != 0 {
		t.Fatalf("no hosts edit = %+v %v", change, err)
	}
	if change, err = s.Delete(ctx, "third", agents.DeleteRequest{ConfirmName: "third"}); err != nil || len(change.NeedsSync) != 0 {
		t.Fatalf("no hosts delete = %+v %v", change, err)
	}

	// Deleting a sandbox confirms its agents and takes them with it.
	_, err = sandboxService.Delete(ctx, "two", "two", []string{"h1"}, nil)
	refused(err, "confirm current agents: second")
	exec("DELETE FROM sandbox_hosts WHERE sandbox_name='two'")
	if _, err := sandboxService.Delete(ctx, "two", "two", []string{}, []string{"second"}); err != nil {
		t.Fatal(err)
	}
	_, err = s.Get(ctx, "second")
	refused(err, "agent not found")
	var count int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM providers").Scan(&count); err != nil || count != 3 {
		t.Fatalf("providers = %d %v", count, err)
	}
}
