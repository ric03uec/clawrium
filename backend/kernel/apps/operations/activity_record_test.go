package operations

// The activity record of an address change that has to reach the host, against
// a real database. It needs ssh-keygen, which reads the pinned host keys.

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
)

func TestPostgresAddressChangeRecord(t *testing.T) {
	dsn := os.Getenv("CLAWRIUM_ADDRESS_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("CLAWRIUM_ADDRESS_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	db, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	for _, migration := range []string{Migration(), ConnectionMigration(), EnrollmentMigration(), StatusMigration(), UpdateMigration(), DeleteMigration(), SynchronousActionMigration(), TimesMigration(), LogMigration(), activity.Migration()} {
		if _, err := db.Exec(ctx, migration); err != nil {
			t.Fatal(err)
		}
	}
	const key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"
	dir := t.TempDir()
	known := filepath.Join(dir, "known_hosts")
	if err := os.WriteFile(known, []byte("moved "+key+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CLAWRIUM_HOST_KEY_DIR", dir)
	t.Setenv("CLAWRIUM_HOST_CONNECTIONS", `{"moved":{"user":"clawrium","identity_path":"/nonexistent/key","known_hosts_path":"`+known+`","port":22}}`)
	s, err := NewPersistent(1, runner{}, db)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Enroll("moved", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}

	type row struct {
		id            int64
		at            time.Time
		name, summary string
		status        string
	}
	record := func() (out row) {
		t.Helper()
		if err := db.QueryRow(ctx, "SELECT id,at,name,summary,status FROM activity WHERE action='update' ORDER BY id DESC LIMIT 1").
			Scan(&out.id, &out.at, &out.name, &out.summary, &out.status); err != nil {
			t.Fatal(err)
		}
		return out
	}
	// The new address answers as the same machine; what is recorded while it is
	// being reached is kept for comparison.
	var during row
	trim := false
	s.verify = func(_ *enrollment, host, _, knownName string) (string, string, error) {
		during = record()
		if trim {
			if _, err := db.Exec(ctx, "DELETE FROM activity"); err != nil {
				t.Error(err)
			}
		}
		return "ubuntu/x86_64", "", os.WriteFile(knownName, []byte(host+" "+key+"\n"), 0600)
	}
	name, address := "arrived", "elsewhere.test:22"
	if _, err := s.Update("moved", UpdateInput{Name: &name, Address: &address}); err != nil {
		t.Fatal(err)
	}
	after := record()
	if during.status != activity.Running || during.name != "moved" {
		t.Fatalf("while reaching: %+v", during)
	}
	if after.id != during.id || !after.at.Equal(during.at) || after.name != name || after.status != activity.Succeeded || after.summary != "Renamed from moved, address changed" {
		t.Fatalf("after %+v, while reaching %+v", after, during)
	}
	// A record the limit removed meanwhile is not written again.
	trim = true
	address = "further.test:22"
	if _, err := s.Update(name, UpdateInput{Address: &address}); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM activity").Scan(&left); err != nil || left != 0 {
		t.Fatalf("%d records after the running one was removed: %v", left, err)
	}
}
