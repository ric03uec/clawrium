// A schema 26 database is upgraded by the server's own migration: activity
// starts empty, and what was recorded before stays where it was.
package main

import (
	"context"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestPostgresActivityUpgrade(t *testing.T) {
	dsn := os.Getenv("CLAWRIUM_ACTIVITY_UPGRADE_DATABASE_URL")
	if dsn == "" {
		t.Skip("CLAWRIUM_ACTIVITY_UPGRADE_DATABASE_URL is not set")
	}
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	release := schemaVersion
	t.Cleanup(func() { schemaVersion = release })
	upgrade := func(version string) {
		t.Helper()
		schemaVersion = version
		if err := migrate(ctx, conn); err != nil {
			t.Fatalf("migrate to %s: %v", version, err)
		}
	}
	count := func(query string) (n int) {
		t.Helper()
		if err := conn.QueryRow(ctx, query).Scan(&n); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
		return n
	}
	upgrade("26")
	if count("SELECT count(*) FROM pg_tables WHERE tablename='activity'") != 0 {
		t.Fatal("schema 26 has an activity table")
	}
	for _, statement := range []string{
		"INSERT INTO hosts(id,name,platform) VALUES('before','before','ubuntu/x86_64')",
		"INSERT INTO host_operations(id,host_id,operation_type,status) VALUES('op-before','before','initialize','succeeded')",
	} {
		if _, err := conn.Exec(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	upgrade(release)
	if release != "27" || count("SELECT max(version) FROM schema_migrations") != 27 {
		t.Fatalf("release schema = %s", release)
	}
	if count("SELECT count(*) FROM activity") != 0 || count("SELECT count(*) FROM host_operations WHERE id='op-before'") != 1 {
		t.Fatal("history was copied or lost")
	}
}
