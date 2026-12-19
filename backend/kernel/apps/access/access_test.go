package access

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"
)

func TestEncryptInitialPasswordDoesNotPersistPlaintext(t *testing.T) {
	password := "a-long-enough-test-secret"
	ciphertext, err := encryptInitialPassword(password, []byte("01234567890123456789012345678901"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(ciphertext), password) {
		t.Fatal("plaintext persisted")
	}
}

type failingWriter struct{}

func (failingWriter) Write([]byte) (int, error) { return 0, errors.New("output unavailable") }

type blockingWriter struct {
	strings.Builder
	started chan struct{}
	release chan struct{}
	once    sync.Once
}

func (w *blockingWriter) Write(p []byte) (int, error) {
	w.once.Do(func() { close(w.started) })
	<-w.release
	return w.Builder.Write(p)
}

func TestHealthIsOnlyUnauthenticatedRoute(t *testing.T) {
	s := New(nil, nil)
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	for _, path := range []string{"/api/anything", "/api/auth/password"} {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		w := httptest.NewRecorder()
		s.Handler(next).ServeHTTP(w, r)
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("%s got %d, want 401", path, w.Code)
		}
	}
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	w := httptest.NewRecorder()
	s.Handler(next).ServeHTTP(w, r)
	if w.Code != http.StatusFound || w.Header().Get("Location") != "/sign-in" {
		t.Fatalf("page got %d location %q", w.Code, w.Header().Get("Location"))
	}
	r = httptest.NewRequest(http.MethodGet, "/healthz", nil)
	w = httptest.NewRecorder()
	s.Handler(next).ServeHTTP(w, r)
	if w.Code != http.StatusNoContent {
		t.Fatalf("health got %d", w.Code)
	}
}

func TestSessionIntrospectionRequiresAValidSession(t *testing.T) {
	s := New(nil, nil)
	r := httptest.NewRequest(http.MethodGet, "/api/auth/session", nil)
	w := httptest.NewRecorder()
	s.Handler(http.NotFoundHandler()).ServeHTTP(w, r)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("got %d, want 401", w.Code)
	}
	if got := w.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
}

func TestFiveFailuresTemporarilyBlockAnAddress(t *testing.T) {
	now := time.Now()
	s := New(nil, nil)
	s.Now = func() time.Time { return now }
	for i := 0; i < 5; i++ {
		s.failed("127.0.0.1")
	}
	if !s.blocked("127.0.0.1") {
		t.Fatal("expected address to be throttled")
	}
	now = now.Add(time.Minute + time.Second)
	if s.blocked("127.0.0.1") {
		t.Fatal("throttle did not expire")
	}
}

func TestPasswordBoundsMatchBcrypt(t *testing.T) {
	if err := validPassword(strings.Repeat("a", 11)); err == nil {
		t.Fatal("accepted short password")
	}
	if err := validPassword(strings.Repeat("a", 72)); err != nil {
		t.Fatalf("rejected bcrypt-safe password: %v", err)
	}
	if err := validPassword(strings.Repeat("a", 73)); err == nil {
		t.Fatal("accepted bcrypt-unsafe password")
	}
}

func TestBrowserStateChangesRejectCrossSiteRequests(t *testing.T) {
	for site, want := range map[string]bool{"": true, "same-origin": true, "same-site": true, "none": true, "cross-site": false} {
		r := httptest.NewRequest(http.MethodPost, "/api/auth/sign-in", nil)
		r.Header.Set("Sec-Fetch-Site", site)
		if got := sameSiteStateChange(r); got != want {
			t.Fatalf("site %q got %v want %v", site, got, want)
		}
	}
}

// TestPostgresAccountSerialization exercises the transaction boundaries against
// PostgreSQL itself. It is intentionally skipped for ordinary unit-test
// invocations, while scripts/verify-compose.sh supplies an isolated database
// and fails if this suite does not run.
func TestPostgresAccountSerialization(t *testing.T) {
	dsn := os.Getenv("CLAWRIUM_TEST_DATABASE_URL")
	if dsn == "" {
		if path := os.Getenv("CLAWRIUM_TEST_DATABASE_URL_FILE"); path != "" {
			contents, err := os.ReadFile(path)
			if err != nil {
				t.Fatalf("read CLAWRIUM_TEST_DATABASE_URL_FILE: %v", err)
			}
			dsn = strings.TrimSpace(string(contents))
		}
	}
	if dsn == "" {
		t.Skip("CLAWRIUM_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := pool.Ping(ctx); err != nil {
		t.Fatal(err)
	}

	const original = "original-password-value"
	const changed = "changed-password-value"
	const changedAgain = "changed-again-password-value"

	newService := func(t *testing.T) *Service {
		t.Helper()
		if _, err := pool.Exec(ctx, Migration()); err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, "TRUNCATE admin_sessions, admin_account"); err != nil {
			t.Fatal(err)
		}
		s := New(pool, []byte("01234567890123456789012345678901"))
		if err := s.Bootstrap(ctx, original); err != nil {
			t.Fatal(err)
		}
		var persistedHash string
		if err := pool.QueryRow(ctx, "SELECT password_hash FROM admin_account WHERE id=true").Scan(&persistedHash); err != nil {
			t.Fatal(err)
		}
		if persistedHash == original || bcrypt.CompareHashAndPassword([]byte(persistedHash), []byte(original)) != nil {
			t.Fatal("bootstrap did not persist a valid bcrypt password hash")
		}
		return s
	}
	newGeneratedService := func(t *testing.T) *Service {
		t.Helper()
		if _, err := pool.Exec(ctx, Migration()); err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, "TRUNCATE admin_initial_delivery, admin_sessions, admin_account"); err != nil {
			t.Fatal(err)
		}
		s := New(pool, []byte("01234567890123456789012345678901"))
		if err := s.Bootstrap(ctx, ""); err != nil {
			t.Fatal(err)
		}
		return s
	}

	t.Run("HTTPS handler emits and deletes Secure session cookies", func(t *testing.T) {
		s := newService(t)
		s.SecureCookies = true
		req := httptest.NewRequest(http.MethodPost, "/api/auth/sign-in", strings.NewReader(`{"username":"admin","password":"original-password-value"}`))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.Handler(http.NotFoundHandler()).ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("sign in = %d", w.Code)
		}
		cookies := w.Result().Cookies()
		if len(cookies) != 1 || !cookies[0].Secure || !cookies[0].HttpOnly {
			t.Fatalf("sign-in cookie = %#v, want secure HttpOnly", cookies)
		}
		logout := httptest.NewRequest(http.MethodPost, "/api/auth/logout", nil)
		logout.AddCookie(cookies[0])
		logoutW := httptest.NewRecorder()
		s.Handler(http.NotFoundHandler()).ServeHTTP(logoutW, logout)
		if logoutW.Code != http.StatusOK {
			t.Fatalf("sign out = %d", logoutW.Code)
		}
		deleted := logoutW.Result().Cookies()
		if len(deleted) != 1 || !deleted[0].Secure || deleted[0].MaxAge >= 0 {
			t.Fatalf("logout cookie = %#v, want secure deletion", deleted)
		}
	})

	// lockAdmin holds the same row that the service locks. waitForBlockedSQL
	// observes PostgreSQL's lock wait, which makes the ordering below explicit
	// instead of relying on scheduler sleeps.
	lockAdmin := func(t *testing.T) (pgx.Tx, *pgxpool.Conn) {
		t.Helper()
		conn, err := pool.Acquire(ctx)
		if err != nil {
			t.Fatal(err)
		}
		tx, err := conn.Begin(ctx)
		if err != nil {
			conn.Release()
			t.Fatal(err)
		}
		if _, err := tx.Exec(ctx, "SELECT 1 FROM admin_account WHERE id=true FOR UPDATE"); err != nil {
			_ = tx.Rollback(ctx)
			conn.Release()
			t.Fatal(err)
		}
		return tx, conn
	}
	waitForBlockedSQL := func(t *testing.T, want int) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			var blocked int
			err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity
				WHERE datname=current_database() AND wait_event_type='Lock'
				AND (query LIKE '%admin_account%' OR query LIKE '%pg_advisory_xact_lock(1097)%')`).Scan(&blocked)
			if err != nil {
				t.Fatal(err)
			}
			if blocked >= want {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("operation did not reach PostgreSQL account-row lock wait")
	}
	unlock := func(t *testing.T, tx pgx.Tx, conn *pgxpool.Conn) {
		t.Helper()
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		conn.Release()
	}

	t.Run("old password sign-in cannot survive a queued password change", func(t *testing.T) {
		s := newService(t)
		current, err := s.Authenticate(ctx, AdminUsername, original)
		if err != nil {
			t.Fatal(err)
		}
		tx, conn := lockAdmin(t)
		changeResult := make(chan error, 1)
		go func() { changeResult <- s.ChangePassword(ctx, current, original, changed) }()
		waitForBlockedSQL(t, 1)
		signInResult := make(chan struct {
			token string
			err   error
		}, 1)
		go func() {
			token, err := s.Authenticate(ctx, AdminUsername, original)
			signInResult <- struct {
				token string
				err   error
			}{token, err}
		}()
		waitForBlockedSQL(t, 2)
		unlock(t, tx, conn)
		if err := <-changeResult; err != nil {
			t.Fatal(err)
		}
		result := <-signInResult
		if !errors.Is(result.err, ErrInvalidCredentials) || result.token != "" {
			t.Fatalf("old password sign-in result = token %q, error %v", result.token, result.err)
		}
	})

	t.Run("old password sign-in cannot survive a queued reset", func(t *testing.T) {
		s := newService(t)
		tx, conn := lockAdmin(t)
		resetResult := make(chan error, 1)
		go func() { resetResult <- s.ResetPassword(ctx, changed) }()
		waitForBlockedSQL(t, 1)
		signInResult := make(chan error, 1)
		go func() { _, err := s.Authenticate(ctx, AdminUsername, original); signInResult <- err }()
		waitForBlockedSQL(t, 2)
		unlock(t, tx, conn)
		if err := <-resetResult; err != nil {
			t.Fatal(err)
		}
		if err := <-signInResult; !errors.Is(err, ErrInvalidCredentials) {
			t.Fatalf("old password sign-in after reset: %v", err)
		}
		var sessions int
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM admin_sessions").Scan(&sessions); err != nil || sessions != 0 {
			t.Fatalf("sessions after reset = %d, error %v", sessions, err)
		}
	})

	t.Run("parallel password updates serialize and revalidate", func(t *testing.T) {
		s := newService(t)
		first, err := s.Authenticate(ctx, AdminUsername, original)
		if err != nil {
			t.Fatal(err)
		}
		tx, conn := lockAdmin(t)
		firstResult := make(chan error, 1)
		go func() { firstResult <- s.ChangePassword(ctx, first, original, changed) }()
		waitForBlockedSQL(t, 1)
		secondResult := make(chan error, 1)
		go func() { secondResult <- s.ChangePassword(ctx, first, original, changedAgain) }()
		waitForBlockedSQL(t, 2)
		unlock(t, tx, conn)
		if err := <-firstResult; err != nil {
			t.Fatal(err)
		}
		if err := <-secondResult; !errors.Is(err, ErrInvalidCredentials) {
			t.Fatalf("second concurrent update error = %v, want stale current password", err)
		}
		if _, err := s.Authenticate(ctx, AdminUsername, changed); err != nil {
			t.Fatalf("first password was not retained: %v", err)
		}
		if _, err := s.Authenticate(ctx, AdminUsername, changedAgain); !errors.Is(err, ErrInvalidCredentials) {
			t.Fatalf("second password unexpectedly persisted: %v", err)
		}
	})

	t.Run("current session survives and other sessions are revoked", func(t *testing.T) {
		s := newService(t)
		current, err := s.Authenticate(ctx, AdminUsername, original)
		if err != nil {
			t.Fatal(err)
		}
		other, err := s.Authenticate(ctx, AdminUsername, original)
		if err != nil {
			t.Fatal(err)
		}
		if err := s.ChangePassword(ctx, current, original, changed); err != nil {
			t.Fatal(err)
		}
		if ok, err := s.session(ctx, current); err != nil || !ok {
			t.Fatalf("current session active = %t, error %v", ok, err)
		}
		if ok, err := s.session(ctx, other); err != nil || ok {
			t.Fatalf("other session active = %t, error %v", ok, err)
		}
	})

	t.Run("revoked in-flight session cannot mutate after waiting for account lock", func(t *testing.T) {
		s := newService(t)
		token, err := s.Authenticate(ctx, AdminUsername, original)
		if err != nil {
			t.Fatal(err)
		}
		tx, conn := lockAdmin(t)
		result := make(chan error, 1)
		go func() { result <- s.ChangePassword(ctx, token, original, changed) }()
		waitForBlockedSQL(t, 1)
		if err := s.revoke(ctx, token); err != nil {
			t.Fatal(err)
		}
		unlock(t, tx, conn)
		if err := <-result; !errors.Is(err, ErrInvalidSession) {
			t.Fatalf("revoked in-flight update error = %v, want %v", err, ErrInvalidSession)
		}
		if _, err := s.Authenticate(ctx, AdminUsername, original); err != nil {
			t.Fatalf("revoked in-flight update changed password: %v", err)
		}
	})

	t.Run("bootstrap delivery is transactional across interrupted and ambiguous outcomes", func(t *testing.T) {
		if _, err := pool.Exec(ctx, Migration()); err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, "TRUNCATE admin_initial_delivery, admin_sessions, admin_account"); err != nil {
			t.Fatal(err)
		}
		s := New(pool, []byte("01234567890123456789012345678901"))
		s.bootstrapBeforeCommit = func() error { return errors.New("injected interruption") }
		if err := s.Bootstrap(ctx, ""); err == nil {
			t.Fatal("interrupted bootstrap unexpectedly succeeded")
		}
		var accounts, deliveries int
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM admin_account").Scan(&accounts); err != nil || accounts != 0 {
			t.Fatalf("accounts after interrupted bootstrap = %d, error %v", accounts, err)
		}
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM admin_initial_delivery").Scan(&deliveries); err != nil || deliveries != 0 {
			t.Fatalf("deliveries after interrupted bootstrap = %d, error %v", deliveries, err)
		}
		s.bootstrapBeforeCommit = nil
		s.bootstrapAfterCommit = func() error { return errors.New("injected ambiguous commit outcome") }
		if err := s.Bootstrap(ctx, ""); err == nil {
			t.Fatal("ambiguous committed bootstrap unexpectedly reported success")
		}
		s.bootstrapAfterCommit = nil
		if err := s.Bootstrap(ctx, ""); err != nil {
			t.Fatalf("retry after ambiguous commit: %v", err)
		}
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM admin_account").Scan(&accounts); err != nil || accounts != 1 {
			t.Fatalf("accounts after retry = %d, error %v", accounts, err)
		}
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM admin_initial_delivery").Scan(&deliveries); err != nil || deliveries != 1 {
			t.Fatalf("deliveries after retry = %d, error %v", deliveries, err)
		}
	})

	t.Run("delivery is at most once across output and ambiguous commit failures", func(t *testing.T) {
		s := newGeneratedService(t)
		if err := s.ConsumeInitialPassword(ctx, failingWriter{}); err == nil {
			t.Fatal("failing output accepted")
		}
		var deliveries int
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM admin_initial_delivery").Scan(&deliveries); err != nil || deliveries != 0 {
			t.Fatalf("delivery after output failure = %d, error %v", deliveries, err)
		}
		if err := s.ConsumeInitialPassword(ctx, io.Discard); err == nil {
			t.Fatal("output-failed delivery was retried")
		}
		if err := s.ResetPassword(ctx, changed); err != nil {
			t.Fatalf("reset after failed output: %v", err)
		}
		if _, err := s.Authenticate(ctx, AdminUsername, changed); err != nil {
			t.Fatalf("reset recovery password did not authenticate: %v", err)
		}

		s = newGeneratedService(t)
		s.consumeAfterCommit = func() error { return errors.New("injected ambiguous delivery commit") }
		if err := s.ConsumeInitialPassword(ctx, io.Discard); err == nil {
			t.Fatal("ambiguous delivery commit unexpectedly succeeded")
		}
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM admin_initial_delivery").Scan(&deliveries); err != nil || deliveries != 0 {
			t.Fatalf("delivery after ambiguous commit = %d, error %v", deliveries, err)
		}
		s.consumeAfterCommit = nil
		if err := s.ConsumeInitialPassword(ctx, io.Discard); err == nil {
			t.Fatal("ambiguous delivery outcome was retried")
		}

		s = newGeneratedService(t)
		results := make(chan error, 2)
		for range 2 {
			go func() { results <- s.ConsumeInitialPassword(ctx, io.Discard) }()
		}
		success := 0
		for range 2 {
			if <-results == nil {
				success++
			}
		}
		if success != 1 {
			t.Fatalf("consumer successes = %d, want 1", success)
		}
	})

	t.Run("reset and change wait for a claimed delivery before invalidating it", func(t *testing.T) {
		for _, operation := range []struct {
			name string
			run  func(*Service) error
		}{
			{name: "change", run: func(s *Service) error {
				token, err := s.Authenticate(ctx, AdminUsername, original)
				if err != nil {
					return err
				}
				return s.ChangePassword(ctx, token, original, changed)
			}},
			{name: "reset", run: func(s *Service) error { return s.ResetPassword(ctx, changed) }},
		} {
			t.Run(operation.name, func(t *testing.T) {
				s := newService(t)
				ciphertext, err := encryptInitialPassword("bootstrap-delivery-secret", s.InstallationKey)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := pool.Exec(ctx, "INSERT INTO admin_initial_delivery(id, ciphertext) VALUES(true, $1)", ciphertext); err != nil {
					t.Fatal(err)
				}
				started := make(chan struct{})
				release := make(chan struct{})
				released := false
				defer func() {
					if !released {
						close(release)
					}
				}()
				out := &blockingWriter{started: started, release: release}
				consumeResult := make(chan error, 1)
				go func() { consumeResult <- s.ConsumeInitialPassword(ctx, out) }()
				<-started
				operationResult := make(chan error, 1)
				go func() { operationResult <- operation.run(s) }()
				waitForBlockedSQL(t, 1)
				close(release)
				released = true
				if err := <-consumeResult; err != nil {
					t.Fatal(err)
				}
				if err := <-operationResult; err != nil {
					t.Fatal(err)
				}
				if !strings.Contains(out.String(), "bootstrap-delivery-secret") {
					t.Fatal("claimed delivery did not finish before invalidation")
				}
				if err := s.ConsumeInitialPassword(ctx, io.Discard); err == nil {
					t.Fatal("stale delivery was available after invalidation")
				}
			})
		}
	})

	t.Run("password change and reset remove an unread bootstrap delivery", func(t *testing.T) {
		s := newService(t)
		ciphertext, err := encryptInitialPassword("bootstrap-delivery-secret", s.InstallationKey)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, "INSERT INTO admin_initial_delivery(id, ciphertext) VALUES(true, $1)", ciphertext); err != nil {
			t.Fatal(err)
		}
		token, err := s.Authenticate(ctx, AdminUsername, original)
		if err != nil {
			t.Fatal(err)
		}
		if err := s.ChangePassword(ctx, token, original, changed); err != nil {
			t.Fatal(err)
		}
		var deliveries int
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM admin_initial_delivery").Scan(&deliveries); err != nil || deliveries != 0 {
			t.Fatalf("change left pending delivery: %d, %v", deliveries, err)
		}
		if _, err := pool.Exec(ctx, "INSERT INTO admin_initial_delivery(id, ciphertext) VALUES(true, $1)", ciphertext); err != nil {
			t.Fatal(err)
		}
		if err := s.ResetPassword(ctx, changedAgain); err != nil {
			t.Fatal(err)
		}
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM admin_initial_delivery").Scan(&deliveries); err != nil || deliveries != 0 {
			t.Fatalf("reset left pending delivery: %d, %v", deliveries, err)
		}
	})

}
