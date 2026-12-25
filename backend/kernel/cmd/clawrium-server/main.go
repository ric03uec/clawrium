package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ric03uec/clawrium/backend/kernel/apps/access"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"github.com/ric03uec/clawrium/backend/kernel/apps/agents"
	"github.com/ric03uec/clawrium/backend/kernel/apps/dashboard"
	"github.com/ric03uec/clawrium/backend/kernel/apps/gui"
	"github.com/ric03uec/clawrium/backend/kernel/apps/health"
	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
	"github.com/ric03uec/clawrium/backend/kernel/apps/providers"
	"github.com/ric03uec/clawrium/backend/kernel/apps/sandboxes"
	kernelcrypto "github.com/ric03uec/clawrium/backend/kernel/system/crypto"
	"github.com/ric03uec/clawrium/backend/system/version"
)

var schemaVersion = "27" // Set at image build time; a server never accepts a newer database schema.

var errNewerSchema = errors.New("database schema is newer than this server")

type kernel struct {
	dsn, version, ansible, playbook string
	mu                              sync.RWMutex
	database                        string
	vector                          bool
}

// unavailableAccessHandler keeps the startup boundary identical to the
// initialized access middleware: sign-in assets remain public, documents
// redirect, and machine/API callers always receive an uncached JSON error.
func unavailableAccessHandler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/sign-in" || r.URL.Path == "/sign-in/" || strings.HasPrefix(r.URL.Path, "/_next/") || r.URL.Path == "/favicon.ico" {
			next.ServeHTTP(w, r)
			return
		}
		if r.Method == http.MethodGet && !strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Cache-Control", "no-store")
			http.Redirect(w, r, "/sign-in", http.StatusFound)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"error":"authentication temporarily unavailable"}`))
	})
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
func positiveEnv(key string, fallback int) (int, error) {
	value := env(key, strconv.Itoa(fallback))
	n, err := strconv.Atoi(value)
	if err != nil || n < 1 {
		return 0, fmt.Errorf("%s must be a positive integer", key)
	}
	return n, nil
}

func secureCookiesFromEnv() (bool, error) {
	value, present := os.LookupEnv("CLAWRIUM_SECURE_COOKIES")
	if !present || value == "" {
		return false, nil
	}
	secure, err := strconv.ParseBool(value)
	if err != nil {
		return false, fmt.Errorf("CLAWRIUM_SECURE_COOKIES must be true or false, got %q", value)
	}
	return secure, nil
}

func commandVersion(name string) string {
	out, err := exec.Command(name, "--version").CombinedOutput()
	if err != nil {
		return fmt.Sprintf("unavailable: %v", err)
	}
	return strings.TrimSpace(strings.SplitN(string(out), "\n", 2)[0])
}

var migrations = []string{
	"CREATE EXTENSION IF NOT EXISTS vector; CREATE TABLE IF NOT EXISTS kernel_metadata (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()); INSERT INTO kernel_metadata(key, value) VALUES ('installation_id', md5(random()::text || clock_timestamp()::text)) ON CONFLICT (key) DO NOTHING",
	"ALTER TABLE kernel_metadata ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'system'; CREATE INDEX IF NOT EXISTS kernel_metadata_kind_idx ON kernel_metadata(kind); CREATE TABLE IF NOT EXISTS kernel_events (id bigserial PRIMARY KEY, kind text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())",
	access.Migration(),
	operations.Migration(),
	operations.ConnectionMigration(),
	operations.EnrollmentMigration(),
	operations.StatusMigration(),
	operations.UpdateMigration(),
	operations.DeleteMigration(),
	operations.SynchronousActionMigration(),
	sandboxes.Migration(),
	sandboxes.EditMigration(),
	sandboxes.InstallMigration(),
	sandboxes.SyncMigration(),
	sandboxes.UninstallMigration(),
	providers.Migration(),
	agents.Migration(),
	agents.RemovalMigration(),
	sandboxes.AgentMigration(),
	operations.TimesMigration(),
	providers.CheckMigration(),
	operations.LogMigration() + sandboxes.LogMigration(),
	sandboxes.TerminalMigration(),
	agents.CompatibilityMigration(),
	agents.PiMigration(),
	agents.ClaudeCodeMigration(),
	activity.Migration(),
}

func targetSchema() (int, error) {
	target, err := strconv.Atoi(schemaVersion)
	if err != nil || target < 1 || target > len(migrations) {
		return 0, fmt.Errorf("invalid server schema version %q", schemaVersion)
	}
	return target, nil
}

func validateMigrationHistory(versions []int, target int) (int, error) {
	for index, version := range versions {
		expected := index + 1
		if version > target {
			return 0, fmt.Errorf("%w: database schema %d is newer than server schema %d", errNewerSchema, version, target)
		}
		if version != expected {
			return 0, fmt.Errorf("invalid migration history: expected version %d, found %d", expected, version)
		}
	}
	return len(versions), nil
}

func migrate(ctx context.Context, conn *pgx.Conn) error {
	if _, err := conn.Exec(ctx, "CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"); err != nil {
		return err
	}
	target, err := targetSchema()
	if err != nil {
		return err
	}
	rows, err := conn.Query(ctx, "SELECT version FROM schema_migrations ORDER BY version")
	if err != nil {
		return err
	}
	defer rows.Close()
	var versions []int
	for rows.Next() {
		var version int
		if err := rows.Scan(&version); err != nil {
			return err
		}
		versions = append(versions, version)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	current, err := validateMigrationHistory(versions, target)
	if err != nil {
		return err
	}
	for version := 1; version <= target; version++ {
		if version <= current {
			continue
		}
		if _, err := conn.Exec(ctx, "BEGIN"); err != nil {
			return err
		}
		if _, err := conn.Exec(ctx, migrations[version-1]); err != nil {
			conn.Exec(ctx, "ROLLBACK")
			return fmt.Errorf("apply migration %d: %w", version, err)
		}
		if _, err := conn.Exec(ctx, "INSERT INTO schema_migrations(version) VALUES($1)", version); err != nil {
			conn.Exec(ctx, "ROLLBACK")
			return err
		}
		if _, err := conn.Exec(ctx, "COMMIT"); err != nil {
			return err
		}
	}
	return nil
}

func (k *kernel) check(ctx context.Context) {
	conn, err := pgx.Connect(ctx, k.dsn)
	if err != nil {
		log.Printf("database connection failed: %v", err)
		k.mu.Lock()
		k.database = "unavailable"
		k.vector = false
		k.mu.Unlock()
		return
	}
	defer conn.Close(ctx)
	if err := migrate(ctx, conn); err != nil {
		if errors.Is(err, errNewerSchema) {
			log.Fatal(err)
		}
		log.Printf("database health check failed: %v", err)
		k.mu.Lock()
		k.database = "unavailable"
		k.vector = false
		k.mu.Unlock()
		return
	}
	var vector bool
	err = conn.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='vector')").Scan(&vector)
	k.mu.Lock()
	defer k.mu.Unlock()
	if err != nil {
		log.Printf("pgvector health check failed: %v", err)
		k.database = "unavailable"
		k.vector = false
		return
	}
	k.database, k.vector = "connected", vector
}

// initialize applies migrations when the database is already available. A
// missing database is non-fatal so /healthz can truthfully report it; a schema
// incompatibility is fatal and must never leave a runnable kernel behind.
func (k *kernel) initialize(ctx context.Context, suppliedPassword, keyPath string, secureCookies bool) (*access.Service, error) {
	conn, err := pgx.Connect(ctx, k.dsn)
	if err != nil {
		return nil, nil
	}
	if err := migrate(ctx, conn); err != nil {
		conn.Close(ctx)
		return nil, err
	}
	target, err := targetSchema()
	if err != nil || target < 3 {
		conn.Close(ctx)
		return nil, err
	}
	conn.Close(ctx)
	key, err := os.ReadFile(keyPath)
	if err != nil {
		return nil, fmt.Errorf("read installation key: %w", err)
	}
	pool, err := pgxpool.New(ctx, k.dsn)
	if err != nil {
		return nil, err
	}
	service := access.New(pool, key)
	service.SecureCookies = secureCookies
	if err := service.Bootstrap(ctx, suppliedPassword); err != nil {
		pool.Close()
		return nil, err
	}
	return service, nil
}

func main() {
	secureCookies, err := secureCookiesFromEnv()
	if err != nil {
		log.Fatal(err)
	}
	operationLimit, err := positiveEnv("CLAWRIUM_OPERATION_LIMIT", 2)
	if err != nil {
		log.Fatal(err)
	}
	if err := kernelcrypto.EnsureKey(env("CLAWRIUM_KEY_PATH", "/var/lib/clawrium/key/encryption.key")); err != nil {
		log.Fatal(err)
	}
	// Version is compiled into the server image. Accepting a runtime override
	// would let one artifact falsely claim a different client/GUI release.
	k := &kernel{dsn: env("DATABASE_URL", "postgres://clawrium:clawrium@db:5432/clawrium?sslmode=disable"), version: version.Release, ansible: commandVersion("ansible"), playbook: commandVersion("ansible-playbook")}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	accessService, err := k.initialize(ctx, os.Getenv("CLAWRIUM_ADMIN_PASSWORD"), env("CLAWRIUM_KEY_PATH", "/var/lib/clawrium/key/encryption.key"), secureCookies)
	if err != nil {
		cancel()
		log.Fatal(err)
	}
	cancel()
	var accessRuntime atomic.Pointer[access.Service]
	if accessService != nil {
		accessRuntime.Store(accessService)
	}
	go func() {
		for {
			ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
			k.check(ctx)
			cancel()
			if accessRuntime.Load() == nil {
				initCtx, initCancel := context.WithTimeout(context.Background(), 4*time.Second)
				service, initErr := k.initialize(initCtx, os.Getenv("CLAWRIUM_ADMIN_PASSWORD"), env("CLAWRIUM_KEY_PATH", "/var/lib/clawrium/key/encryption.key"), secureCookies)
				initCancel()
				if initErr != nil {
					log.Printf("access initialization failed: %v", initErr)
				} else if service != nil {
					accessRuntime.Store(service)
				}
			}
			time.Sleep(2 * time.Second)
		}
	}()
	mux := http.NewServeMux()
	// Host work remains in the kernel boundary.  The authenticated client and
	// browser only request the fixed workflow; neither receives a shell.
	var hostOperations *operations.Service
	var sandboxService *sandboxes.Service
	var providerService *providers.Service
	var agentService *agents.Service
	if accessService != nil {
		persisted, persistErr := operations.NewPersistent(operationLimit, operations.PlaybookRunner{}, accessService.DB)
		if persistErr != nil {
			log.Printf("operations persistence unavailable: %v", persistErr)
		} else {
			hostOperations = persisted
		}
		if persisted, persistErr := sandboxes.New(accessService.DB, accessService.InstallationKey, hostOperations); persistErr != nil {
			log.Printf("sandbox persistence unavailable: %v", persistErr)
		} else {
			sandboxService = persisted
			sandboxService.OperationLimit = operationLimit
			sandboxService.GUIPort, _ = strconv.Atoi(os.Getenv("CLAWRIUM_PORT"))
			if hostOperations != nil {
				hostOperations.SetSandboxCleanup(sandboxService.RemoveHost)
			}
		}
		if persisted, persistErr := providers.New(accessService.DB, accessService.InstallationKey); persistErr != nil {
			log.Printf("provider persistence unavailable: %v", persistErr)
		} else {
			providerService = persisted
		}
		agentService = &agents.Service{DB: accessService.DB}
		if sandboxService != nil && providerService != nil {
			sandboxService.OpenCredential = providerService.Open
		}
	}
	hostsHandler := func(w http.ResponseWriter, r *http.Request) {
		if hostOperations == nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":"operations temporarily unavailable"}`))
			return
		}
		hostOperations.Handler(w, r)
	}
	mux.HandleFunc("/api/hosts", hostsHandler)
	mux.HandleFunc("/api/hosts/", hostsHandler)
	sandboxHandler := func(w http.ResponseWriter, r *http.Request) {
		if sandboxService == nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":"sandboxes temporarily unavailable"}`))
			return
		}
		sandboxService.Handler(w, r)
	}
	settingsHandler := func(w http.ResponseWriter, r *http.Request) {
		if sandboxService == nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":"settings temporarily unavailable"}`))
			return
		}
		sandboxService.SettingsHandler(w, r)
	}
	providerHandler := func(w http.ResponseWriter, r *http.Request) {
		if providerService == nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":"providers temporarily unavailable"}`))
			return
		}
		providerService.Handler(w, r)
	}
	agentRoute := func(serve func(*agents.Service, http.ResponseWriter, *http.Request)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if agentService == nil {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte(`{"error":"agents temporarily unavailable"}`))
				return
			}
			serve(agentService, w, r)
		}
	}
	mux.HandleFunc("/api/agents", agentRoute((*agents.Service).Handler))
	mux.HandleFunc("/api/agents/", agentRoute((*agents.Service).Handler))
	mux.HandleFunc("/api/agent-types", agentRoute((*agents.Service).TypesHandler))
	mux.HandleFunc("/api/providers", providerHandler)
	mux.HandleFunc("/api/providers/", providerHandler)
	mux.HandleFunc("/api/provider-types", providers.TypesHandler)
	mux.HandleFunc("/api/provider-tests", func(w http.ResponseWriter, r *http.Request) {
		if providerService == nil {
			providerHandler(w, r)
			return
		}
		providerService.TestHandler(w, r)
	})
	mux.HandleFunc("/api/sandboxes", sandboxHandler)
	mux.HandleFunc("/api/sandboxes/", sandboxHandler)
	mux.HandleFunc("/api/settings", settingsHandler)
	mux.HandleFunc("/api/activity", func(w http.ResponseWriter, r *http.Request) {
		if accessService == nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":"activity temporarily unavailable"}`))
			return
		}
		activity.Handler(accessService.DB).ServeHTTP(w, r)
	})
	mux.HandleFunc("/api/dashboard", func(w http.ResponseWriter, r *http.Request) {
		if sandboxService == nil || providerService == nil || hostOperations == nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":"dashboard temporarily unavailable"}`))
			return
		}
		dashboard.Handler(sandboxService, hostOperations, providerService).ServeHTTP(w, r)
	})
	mux.Handle("/", gui.Handler())
	mux.Handle("/healthz", health.Handler(func() health.Snapshot {
		k.mu.RLock()
		defer k.mu.RUnlock()
		return health.Snapshot{Version: k.version, Database: k.database, Pgvector: k.vector, Ansible: k.ansible, AnsiblePlay: k.playbook}
	}))
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			mux.ServeHTTP(w, r)
			return
		}
		service := accessRuntime.Load()
		if service == nil {
			unavailableAccessHandler(mux).ServeHTTP(w, r)
			return
		}
		service.Handler(mux).ServeHTTP(w, r)
	})
	server := &http.Server{Addr: env("CLAWRIUM_LISTEN", "0.0.0.0:8080"), Handler: handler, ReadHeaderTimeout: 5 * time.Second}
	log.Printf("clawrium kernel %s listening on %s", k.version, server.Addr)
	log.Fatal(server.ListenAndServe())
}
