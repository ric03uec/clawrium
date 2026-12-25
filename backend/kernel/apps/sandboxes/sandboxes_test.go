package sandboxes

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"github.com/ric03uec/clawrium/backend/kernel/apps/agents"
	"github.com/ric03uec/clawrium/backend/kernel/apps/providers"
	"golang.org/x/crypto/ssh"
)

// TestPostgresEditMigrationAndRetirement runs only against a caller-owned
// database. It starts with the v11 schema and real host/log associations.
func TestPostgresEditMigrationAndRetirement(t *testing.T) {
	dsn := os.Getenv("CLAWRIUM_SANDBOX_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("CLAWRIUM_SANDBOX_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err = pool.Exec(ctx, "CREATE TABLE IF NOT EXISTS hosts (id text PRIMARY KEY)"); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, Migration()); err != nil {
		t.Fatal(err)
	}
	const (
		oldName = "sandbox-migration-old"
		newName = "sandbox-migration-new"
		id      = "sandbox-migration-id"
		oldFP   = "old-fingerprint"
		newFP   = "new-fingerprint"
	)
	_, _ = pool.Exec(ctx, "DELETE FROM sandbox_logs WHERE sandbox_name=$1", oldName)
	_, _ = pool.Exec(ctx, "DELETE FROM sandbox_hosts WHERE sandbox_name=$1", oldName)
	_, _ = pool.Exec(ctx, "DELETE FROM sandboxes WHERE identifier=$1", id)
	if _, err = pool.Exec(ctx, "INSERT INTO hosts(id) VALUES('sandbox-migration-host-1'),('sandbox-migration-host-2') ON CONFLICT DO NOTHING"); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "INSERT INTO sandboxes(name,identifier,max_install_count,user_name,key_fingerprint,private_key_ciphertext,public_key) VALUES($1,$2,3,'claw-sandbox-migration-id',$3,'cipher','public')", oldName, id, oldFP); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "INSERT INTO sandbox_hosts(sandbox_name,host_name,state) VALUES($1,'sandbox-migration-host-1','installed'),($1,'sandbox-migration-host-2','installed')", oldName); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "INSERT INTO sandbox_logs(sandbox_name,host_name,line) VALUES($1,'sandbox-migration-host-1','migration fixture')", oldName); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, EditMigration()); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "UPDATE sandboxes SET name=$1 WHERE identifier=$2", newName, id); err != nil {
		t.Fatal(err)
	}
	var associations, logs, keyed int
	if err = pool.QueryRow(ctx, "SELECT count(*) FROM sandbox_hosts WHERE sandbox_name=$1 AND key_fingerprint=$2", newName, oldFP).Scan(&associations); err != nil {
		t.Fatal(err)
	}
	if err = pool.QueryRow(ctx, "SELECT count(*) FROM sandbox_logs WHERE sandbox_name=$1", newName).Scan(&logs); err != nil {
		t.Fatal(err)
	}
	if associations != 2 || logs != 1 {
		t.Fatalf("migrated associations=%d logs=%d", associations, logs)
	}
	if _, err = pool.Exec(ctx, InstallMigration()); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, SyncMigration()); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, UninstallMigration()); err != nil {
		t.Fatal(err)
	}
	// A sandbox record lists its agents, so reading one needs their tables.
	for _, migration := range []string{AgentMigration(), providers.Migration(), providers.CheckMigration(), agents.Migration(), agents.RemovalMigration(), LogMigration(), activity.Migration()} {
		if _, err = pool.Exec(ctx, migration); err != nil {
			t.Fatal(err)
		}
	}
	service, err := New(pool, []byte("01234567890123456789012345678901"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "INSERT INTO sandbox_retired_keys(sandbox_identifier,private_key_ciphertext,public_key,key_fingerprint) VALUES($1,'old','public',$2)", id, oldFP); err != nil {
		t.Fatal(err)
	}
	if err = service.RetireUnusedKeys(ctx, id); err != nil {
		t.Fatal(err)
	}
	if err = pool.QueryRow(ctx, "SELECT count(*) FROM sandbox_retired_keys WHERE sandbox_identifier=$1", id).Scan(&keyed); err != nil {
		t.Fatal(err)
	}
	if keyed != 1 {
		t.Fatal("retired key vanished while two hosts reference it")
	}
	if _, err = pool.Exec(ctx, "UPDATE sandbox_hosts SET key_fingerprint=$1 WHERE sandbox_name=$2 AND host_name='sandbox-migration-host-1'", newFP, newName); err != nil {
		t.Fatal(err)
	}
	if err = service.RetireUnusedKeys(ctx, id); err != nil {
		t.Fatal(err)
	}
	if err = pool.QueryRow(ctx, "SELECT count(*) FROM sandbox_retired_keys WHERE sandbox_identifier=$1", id).Scan(&keyed); err != nil {
		t.Fatal(err)
	}
	if keyed != 1 {
		t.Fatal("retired key vanished while one host references it")
	}
	if _, err = pool.Exec(ctx, "UPDATE sandbox_hosts SET key_fingerprint=$1 WHERE sandbox_name=$2", newFP, newName); err != nil {
		t.Fatal(err)
	}
	if err = service.RetireUnusedKeys(ctx, id); err != nil {
		t.Fatal(err)
	}
	if err = pool.QueryRow(ctx, "SELECT count(*) FROM sandbox_retired_keys WHERE sandbox_identifier=$1", id).Scan(&keyed); err != nil {
		t.Fatal(err)
	}
	if keyed != 0 {
		t.Fatal("retired key survived after all hosts moved")
	}
}

// TestPostgresUninstallReservationRecovery proves that an interrupted delete
// never strands a catalogue row behind its controller-local reservation.
func TestPostgresUninstallReservationRecovery(t *testing.T) {
	dsn := os.Getenv("CLAWRIUM_SANDBOX_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("CLAWRIUM_SANDBOX_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	for _, migration := range []string{Migration(), EditMigration(), InstallMigration(), SyncMigration(), UninstallMigration(), AgentMigration(), providers.Migration(), providers.CheckMigration(), agents.Migration(), agents.RemovalMigration(), LogMigration(), TerminalMigration(), activity.Migration()} {
		if _, err = pool.Exec(ctx, migration); err != nil {
			t.Fatal(err)
		}
	}
	const name, id = "sandbox-uninstall-recovery", "sandbox-uninstall-recovery"
	_, _ = pool.Exec(ctx, `DELETE FROM sandboxes WHERE identifier=$1`, id)
	if _, err = pool.Exec(ctx, `INSERT INTO sandboxes(name,identifier,max_install_count,user_name,key_fingerprint,private_key_ciphertext,public_key,deleting) VALUES($1,$2,1,'claw-uninstall-recovery','fp','cipher','public',true)`, name, id); err != nil {
		t.Fatal(err)
	}
	if _, err = New(pool, []byte("01234567890123456789012345678901")); err != nil {
		t.Fatal(err)
	}
	var deleting bool
	if err = pool.QueryRow(ctx, `SELECT deleting FROM sandboxes WHERE identifier=$1`, id).Scan(&deleting); err != nil {
		t.Fatal(err)
	}
	if deleting {
		t.Fatal("interrupted delete reservation remained set")
	}
}

// TestPostgresInstallReservations invokes the same locked admission helper as
// Install. It uses no machine: several durable host rows model capacity,
// configured key rotation, and a failed pair retry independently of SSH.
func TestPostgresInstallReservations(t *testing.T) {
	dsn := os.Getenv("CLAWRIUM_SANDBOX_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("CLAWRIUM_SANDBOX_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	for _, migration := range []string{"CREATE TABLE IF NOT EXISTS hosts (id text PRIMARY KEY)", Migration(), EditMigration(), InstallMigration(), SyncMigration(), UninstallMigration(), AgentMigration(), providers.Migration(), providers.CheckMigration(), agents.Migration(), agents.RemovalMigration(), LogMigration(), TerminalMigration(), activity.Migration()} {
		if _, err = pool.Exec(ctx, migration); err != nil {
			t.Fatal(err)
		}
	}
	const name = "sandbox-reservation-test"
	const id = "sandbox-reservation-test-id"
	const fp = "reservation-fingerprint"
	_, _ = pool.Exec(ctx, "DELETE FROM sandboxes WHERE identifier=$1", id)
	if _, err = pool.Exec(ctx, "INSERT INTO sandboxes(name,identifier,max_install_count,user_name,key_fingerprint,private_key_ciphertext,public_key) VALUES($1,$2,3,'claw-sandbox-reservation-test-id',$3,'cipher','public')", name, id, fp); err != nil {
		t.Fatal(err)
	}
	for _, host := range []string{"reservation-host-1", "reservation-host-2", "reservation-host-3", "reservation-host-4"} {
		if _, err = pool.Exec(ctx, "INSERT INTO hosts(id) VALUES($1) ON CONFLICT DO NOTHING", host); err != nil {
			t.Fatal(err)
		}
	}
	reserve := func(host, state string) {
		tx, e := pool.Begin(ctx)
		if e != nil {
			t.Fatal(e)
		}
		got, e := admitInstall(ctx, tx, name, host, 3)
		if e != nil {
			tx.Rollback(ctx)
			t.Fatalf("admit %s: %v", host, e)
		}
		if got != "" {
			tx.Rollback(ctx)
			t.Fatalf("new pair %s had state %q", host, got)
		}
		if _, e = tx.Exec(ctx, "INSERT INTO sandbox_hosts(sandbox_name,host_name,state,key_fingerprint) VALUES($1,$2,$3,$4)", name, host, state, fp); e != nil {
			tx.Rollback(ctx)
			t.Fatal(e)
		}
		if e = tx.Commit(ctx); e != nil {
			t.Fatal(e)
		}
	}
	reserve("reservation-host-1", "installed")
	reserve("reservation-host-2", "failed")
	reserve("reservation-host-3", "configured")
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	_, err = admitInstall(ctx, tx, name, "reservation-host-4", 3)
	_ = tx.Rollback(ctx)
	if err == nil || !strings.Contains(err.Error(), "max install count") {
		t.Fatalf("fourth host error=%v", err)
	}
	tx, err = pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	state, err := admitInstall(ctx, tx, name, "reservation-host-2", 3)
	_ = tx.Rollback(ctx)
	if err != nil || state != "failed" {
		t.Fatalf("failed pair retry state=%q err=%v", state, err)
	}
	var rows int
	if err = pool.QueryRow(ctx, "SELECT count(*) FROM sandbox_hosts WHERE sandbox_name=$1", name).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 3 {
		t.Fatalf("refused fourth host mutated reservations=%d", rows)
	}
}

// TestPostgresSyncGenerationRecovery models an interrupted A→B replacement
// followed by desired B→C. Completion records the generation actually proven
// on that pair (B), so a retry can authenticate with it rather than A or C.
func TestPostgresSyncGenerationRecovery(t *testing.T) {
	dsn := os.Getenv("CLAWRIUM_SANDBOX_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("CLAWRIUM_SANDBOX_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	for _, migration := range []string{"CREATE TABLE IF NOT EXISTS hosts (id text PRIMARY KEY)", Migration(), EditMigration(), InstallMigration(), SyncMigration(), UninstallMigration(), AgentMigration(), providers.Migration(), providers.CheckMigration(), agents.Migration(), agents.RemovalMigration(), LogMigration(), TerminalMigration(), activity.Migration()} {
		if _, err = pool.Exec(ctx, migration); err != nil {
			t.Fatal(err)
		}
	}
	const name, id, host, otherHost = "sync-generation-recovery", "sync-generation-recovery-id", "sync-generation-recovery-host", "sync-generation-recovery-other-host"
	_, _ = pool.Exec(ctx, "DELETE FROM sandboxes WHERE identifier=$1", id)
	if _, err = pool.Exec(ctx, "INSERT INTO hosts(id) VALUES($1),($2) ON CONFLICT DO NOTHING", host, otherHost); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "INSERT INTO sandboxes(name,identifier,max_install_count,user_name,key_fingerprint,private_key_ciphertext,public_key) VALUES($1,$2,1,'claw-sync-generation','C','cipher','C-public')", name, id); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "INSERT INTO sandbox_hosts(sandbox_name,host_name,state,key_fingerprint) VALUES($1,$2,'installing','A')", name, host); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "INSERT INTO sandbox_hosts(sandbox_name,host_name,state,key_fingerprint) VALUES($1,$2,'installed','A')", name, otherHost); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "INSERT INTO sandbox_retired_keys(sandbox_identifier,private_key_ciphertext,public_key,key_fingerprint) VALUES($1,'B-cipher','B-public','B')", id); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "INSERT INTO sandbox_operations(id,sandbox_name,host_name,operation_type,status,key_fingerprint) VALUES('sync-generation-recovery-op',$1,$2,'sync','running','B')", name, host); err != nil {
		t.Fatal(err)
	}
	s, err := New(pool, []byte("01234567890123456789012345678901"))
	if err != nil {
		t.Fatal(err)
	}
	// Startup correctly marks the interrupted operation failed. The retry keeps
	// its proven B generation rather than falling back to the original A.
	if _, err = pool.Exec(ctx, "INSERT INTO sandbox_operations(id,sandbox_name,host_name,operation_type,status,key_fingerprint,key_pending) VALUES('sync-generation-recovery-retry',$1,$2,'sync','running','B',true)", name, host); err != nil {
		t.Fatal(err)
	}
	s.finish("sync-generation-recovery-retry", "succeeded", "", nil)
	var fingerprint, state string
	if err = pool.QueryRow(ctx, "SELECT key_fingerprint,state FROM sandbox_hosts WHERE sandbox_name=$1 AND host_name=$2", name, host).Scan(&fingerprint, &state); err != nil {
		t.Fatal(err)
	}
	if fingerprint != "B" || state != "configured" {
		t.Fatalf("recovered pair state=%s fingerprint=%s", state, fingerprint)
	}
	if err = pool.QueryRow(ctx, "SELECT key_fingerprint,state FROM sandbox_hosts WHERE sandbox_name=$1 AND host_name=$2", name, otherHost).Scan(&fingerprint, &state); err != nil {
		t.Fatal(err)
	}
	if fingerprint != "A" || state != "installed" {
		t.Fatalf("unrelated host changed state=%s fingerprint=%s", state, fingerprint)
	}
	var retained int
	if err = pool.QueryRow(ctx, "SELECT count(*) FROM sandbox_retired_keys WHERE sandbox_identifier=$1 AND key_fingerprint='B'", id).Scan(&retained); err != nil {
		t.Fatal(err)
	}
	if retained != 1 {
		t.Fatal("proven B generation was retired")
	}
	if _, err = pool.Exec(ctx, "UPDATE sandbox_hosts SET key_fingerprint='C',state='installed' WHERE sandbox_name=$1 AND host_name=$2", name, host); err != nil {
		t.Fatal(err)
	}
	if err = s.RetireUnusedKeys(ctx, id); err != nil {
		t.Fatal(err)
	}
	if err = pool.QueryRow(ctx, "SELECT count(*) FROM sandbox_retired_keys WHERE sandbox_identifier=$1 AND key_fingerprint='B'", id).Scan(&retained); err != nil {
		t.Fatal(err)
	}
	if retained != 0 {
		t.Fatal("unused completed generation B was retained")
	}
}

// TestRuntimeStoredSandboxKey is enabled only by the owned API fixture. It
// deliberately has no production API: fixture paths carry key/ciphertext data.
func TestRuntimeStoredSandboxKey(t *testing.T) {
	keyPath := os.Getenv("CLAWRIUM_SANDBOX_TEST_KEY_FILE")
	cipherPath := os.Getenv("CLAWRIUM_SANDBOX_TEST_CIPHER_FILE")
	dumpPath, expectedFingerprint := os.Getenv("CLAWRIUM_SANDBOX_TEST_DUMP_FILE"), os.Getenv("CLAWRIUM_SANDBOX_TEST_FINGERPRINT")
	if keyPath == "" && cipherPath == "" {
		t.Skip("requires owned sandbox fixture")
	}
	if keyPath == "" || cipherPath == "" || dumpPath == "" || expectedFingerprint == "" {
		t.Fatal("owned sandbox fixture inputs are incomplete")
	}
	key, err := os.ReadFile(keyPath)
	if err != nil || len(key) != 32 {
		t.Fatal("read fixture installation key")
	}
	ciphertext, err := os.ReadFile(cipherPath)
	if err != nil {
		t.Fatal("read fixture ciphertext")
	}
	plain, err := decrypt(key, ciphertext)
	if err != nil {
		t.Fatal("decrypt fixture sandbox key")
	}
	private, err := base64.StdEncoding.DecodeString(string(plain))
	if err != nil || len(private) != ed25519.PrivateKeySize {
		t.Fatal("decode fixture sandbox key")
	}
	message := []byte("clawrium sandbox fixture challenge")
	signature := ed25519.Sign(ed25519.PrivateKey(private), message)
	if !ed25519.Verify(ed25519.PrivateKey(private).Public().(ed25519.PublicKey), message, signature) {
		t.Fatal("sandbox key signature verification failed")
	}
	pub, _ := ssh.NewPublicKey(ed25519.PrivateKey(private).Public())
	if expectedFingerprint != fingerprint(pub) {
		t.Fatal("sandbox public fingerprint mismatch")
	}
	dump, err := os.ReadFile(dumpPath)
	if err != nil {
		t.Fatal("read fixture dump")
	}
	encoded, hexPlain := base64.StdEncoding.EncodeToString(private), hex.EncodeToString(private)
	if !bytes.Contains(dump, []byte(`\\x`+hex.EncodeToString(ciphertext))) {
		t.Fatal("backup missing stored ciphertext")
	}
	leaks := func(candidate []byte) bool {
		for _, forbidden := range [][]byte{private, []byte(encoded), []byte(hexPlain), []byte(`\\x` + hexPlain)} {
			if bytes.Contains(candidate, forbidden) {
				return true
			}
		}
		return false
	}
	if leaks(dump) {
		t.Fatal("backup contains plaintext key encoding")
	}
	if !leaks([]byte("sample " + encoded)) {
		t.Fatal("leak detector positive control failed")
	}
}

func TestIdentifierIsStableLinuxSafeDerivative(t *testing.T) {
	got, err := identifier("  Production / Blue Team  ")
	if err != nil || got != "production-blue-team" {
		t.Fatalf("identifier = %q, %v", got, err)
	}
	if _, err := identifier("---"); err == nil {
		t.Fatal("empty derived identifier was accepted")
	}
}
func TestLongIdentifierMapsToValidDistinctUbuntuUser(t *testing.T) {
	left := strings.Repeat("a", 62) + "b"
	right := strings.Repeat("a", 62) + "c"
	if len(linuxUser(left)) > 32 || len(linuxUser(right)) > 32 {
		t.Fatal("user name exceeds useradd limit")
	}
	if linuxUser(left) == linuxUser(right) {
		t.Fatal("long identifiers share an account name")
	}
	if !strings.HasPrefix(linuxUser(left), "claw-") {
		t.Fatal("sandbox account lost claw prefix")
	}
}
func TestMaxInstallCountRequiresPositiveWholeNumber(t *testing.T) {
	if validCount(0) == nil || validCount(-1) == nil {
		t.Fatal("non-positive install count was accepted")
	}
	if err := validCount(1); err != nil {
		t.Fatal(err)
	}
}
func TestSandboxPrivateKeyEncryptionDoesNotContainPrivateMaterial(t *testing.T) {
	pub, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	key := make([]byte, 32)
	ciphertext, err := encrypt(key, private)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(ciphertext), string(private)) {
		t.Fatal("ciphertext contains plaintext private key")
	}
	plain, err := decrypt(key, ciphertext)
	if err != nil || string(plain) != string(private) {
		t.Fatal("encrypted key does not survive round trip")
	}
	sshPublic, err := ssh.NewPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	if got := fingerprint(sshPublic); !strings.HasPrefix(got, "SHA256:") {
		t.Fatalf("fingerprint = %q", got)
	}
}
