// Which agent type accepts which provider, held by the database. A schema 23
// database with Codex agents and providers is upgraded by the server's own
// migration, then disallowed and unsupported writes are made with plain SQL, as
// anything that bypasses the kernel would make them.
package main

import (
	"context"
	"errors"
	"os"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func TestPostgresCompatibility(t *testing.T) {
	dsn := os.Getenv("CLAWRIUM_COMPATIBILITY_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("CLAWRIUM_COMPATIBILITY_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	exec := func(statements ...string) {
		t.Helper()
		for _, statement := range statements {
			if _, err := conn.Exec(ctx, statement); err != nil {
				t.Fatalf("%s: %v", statement, err)
			}
		}
	}
	list := func(query string) []string {
		t.Helper()
		rows, err := conn.Query(ctx, query)
		if err != nil {
			t.Fatalf("%s: %v", query, err)
		}
		out, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			t.Fatalf("%s: %v", query, err)
		}
		return out
	}
	release := schemaVersion
	t.Cleanup(func() { schemaVersion = release })
	upgrade := func(version string) {
		t.Helper()
		schemaVersion = version
		if err := migrate(ctx, conn); err != nil {
			t.Fatalf("migrate to %s: %v", version, err)
		}
	}

	upgrade("23")
	exec(
		"INSERT INTO sandboxes(name,identifier,max_install_count,user_name,key_fingerprint,private_key_ciphertext,public_key) SELECT n,n,3,n,'f','x','k' FROM unnest(ARRAY['one','two','three']) n",
		"INSERT INTO providers(name,type,description,default_model) VALUES('sign in','codex-chatgpt','kept','gpt-6-sol'),('key','codex-api-key','','gpt-6-luna')",
		"INSERT INTO provider_credentials(provider_name,ciphertext) VALUES('sign in','\\x0102'),('key','\\x0304')",
		"INSERT INTO agents(identifier,name,type,sandbox_identifier,version,description,default_provider) VALUES('a','A','codex','one','0.180.0','first','key'),('b','B','codex','two','0.179.0','','gone')",
		"INSERT INTO agent_providers(agent_identifier,provider_name) VALUES('a','key'),('a','sign in'),('b','sign in')",
		// A provider that was removed stays listed.
		"INSERT INTO agent_providers(agent_identifier,provider_name,removed_type) VALUES('b','gone','codex-api-key')",
	)
	// Only the columns schema 23 had, so both reads are of the same things.
	snapshot := func() []string {
		t.Helper()
		var out []string
		for _, query := range []string{
			"SELECT to_jsonb(p)::text FROM providers p ORDER BY name",
			"SELECT to_jsonb(c)::text FROM provider_credentials c ORDER BY provider_name",
			"SELECT to_jsonb(a)::text FROM agents a ORDER BY identifier",
			"SELECT jsonb_build_array(agent_identifier,provider_name,position,removed_type)::text FROM agent_providers ORDER BY position",
			"SELECT to_jsonb(r)::text FROM agent_records r ORDER BY identifier",
		} {
			out = append(out, list(query)...)
		}
		return out
	}
	before := snapshot()
	upgrade(release)
	if after := snapshot(); !slices.Equal(before, after) {
		t.Fatalf("the upgrade changed Codex records:\nbefore %q\nafter  %q", before, after)
	}

	pairs := []string{"claude-code/claude-api-key", "codex/codex-api-key", "codex/codex-chatgpt", "pi/claude-api-key", "pi/codex-api-key", "pi/openrouter-api-key"}
	if got := list("SELECT agent_type||'/'||provider_type FROM agent_type_providers ORDER BY 1"); !slices.Equal(got, pairs) {
		t.Fatalf("allowed pairs = %q, want %q", got, pairs)
	}

	refused := func(statement, code, constraint string) {
		t.Helper()
		_, err := conn.Exec(ctx, statement)
		var pg *pgconn.PgError
		if !errors.As(err, &pg) || pg.Code != code || constraint != "" && pg.ConstraintName != constraint {
			t.Fatalf("%s: error = %v, want %s %s", statement, err, code, constraint)
		}
		t.Logf("refused: %s: %s", statement, pg.Message)
	}

	// Every agent type with every provider type: stored only if allowed.
	exec(
		"INSERT INTO providers(name,type,default_model) SELECT type,type,'m' FROM provider_types",
		"INSERT INTO agents(identifier,name,type,sandbox_identifier,version) VALUES('codex','codex','codex','three','1'),('pi','pi','pi','three','1'),('claude-code','claude-code','claude-code','three','1')",
	)
	for _, agent := range []string{"codex", "pi", "claude-code"} {
		for _, provider := range []string{"codex-chatgpt", "codex-api-key", "openrouter-api-key", "claude-api-key"} {
			insert := "INSERT INTO agent_providers(agent_identifier,provider_name,agent_type,provider_type) VALUES('" + agent + "','" + provider + "','" + agent + "','" + provider + "')"
			if slices.Contains(pairs, agent+"/"+provider) {
				exec(insert)
			} else {
				refused(insert, "23503", "agent_providers_accepted_fkey")
			}
		}
	}

	const link = "INSERT INTO agent_providers(agent_identifier,provider_name,agent_type,provider_type) "
	// Claiming another type, for the provider or the agent, or claiming none.
	refused(link+"VALUES('codex','openrouter-api-key','codex','codex-api-key')", "23503", "agent_providers_provider_fkey")
	refused(link+"VALUES('codex','openrouter-api-key','pi','openrouter-api-key')", "23503", "agent_providers_agent_fkey")
	refused("INSERT INTO agent_providers(agent_identifier,provider_name) VALUES('codex','openrouter-api-key')", "23502", "")
	// Changing an existing link.
	const held = " WHERE agent_identifier='codex' AND provider_name='codex-api-key'"
	refused("UPDATE agent_providers SET provider_name='openrouter-api-key'"+held, "23503", "agent_providers_provider_fkey")
	refused("UPDATE agent_providers SET provider_name='openrouter-api-key',provider_type='openrouter-api-key'"+held, "23503", "agent_providers_accepted_fkey")
	refused("UPDATE agent_providers SET agent_identifier='claude-code',agent_type='claude-code'"+held, "23503", "agent_providers_accepted_fkey")
	refused("UPDATE agent_providers SET removed_type='openrouter-api-key' WHERE provider_name='gone'", "23514", "agent_providers_removed_type_check")
	refused("UPDATE agent_providers SET removed_type='openrouter-api-key',provider_type='openrouter-api-key' WHERE provider_name='gone'", "23503", "agent_providers_accepted_fkey")
	// Changing the type of an agent or a provider that is linked.
	refused("UPDATE agents SET type='claude-code',sandbox_identifier='one' WHERE identifier='a'", "23503", "agent_providers_accepted_fkey")
	refused("UPDATE providers SET type='openrouter-api-key' WHERE name='key'", "23503", "agent_providers_provider_fkey")
	// Types Clawrium does not support, new or by changing a row.
	refused("INSERT INTO agents(identifier,name,type,sandbox_identifier,version) VALUES('x','x','cursor','one','1')", "23503", "agents_type_fkey")
	refused("UPDATE agents SET type='cursor' WHERE identifier='a'", "23503", "agents_type_fkey")
	refused("INSERT INTO providers(name,type,default_model) VALUES('x','mistral-api-key','m')", "23503", "providers_type_fkey")
	exec("INSERT INTO providers(name,type,default_model) VALUES('unused','codex-api-key','m')")
	refused("UPDATE providers SET type='mistral-api-key' WHERE name='unused'", "23503", "providers_type_fkey")
	if got := list("SELECT agent_identifier||'/'||provider_name FROM agent_providers WHERE agent_identifier IN ('a','b') ORDER BY position"); !slices.Equal(got, []string{"a/key", "a/sign in", "b/sign in", "b/gone"}) {
		t.Fatalf("a refused write changed the links: %q", got)
	}
}
