package activity_test

// The activity records against a real database, written by the services as
// their HTTP handlers run them.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"github.com/ric03uec/clawrium/backend/kernel/apps/agents"
	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
	"github.com/ric03uec/clawrium/backend/kernel/apps/providers"
	"github.com/ric03uec/clawrium/backend/kernel/apps/sandboxes"
	"github.com/ric03uec/clawrium/backend/kernel/system/modelstub"
)

type scripted func(func(string)) error

func (run scripted) Run(_ context.Context, _ operations.Host, output func(string)) (map[string]string, error) {
	return nil, run(output)
}

type fixture struct {
	t    *testing.T
	db   *pgxpool.Pool
	stub *modelstub.Server
	mux  *http.ServeMux
	host *operations.Service
}

// call runs one request and refuses any status but the expected one.
func (f *fixture) call(want int, method, path string, body any) map[string]any {
	f.t.Helper()
	encoded, _ := json.Marshal(body)
	request := httptest.NewRequest(method, path, strings.NewReader(string(encoded)))
	request.Header.Set("Cookie", "clawrium_session=fixture")
	response := httptest.NewRecorder()
	f.mux.ServeHTTP(response, request)
	if response.Code != want {
		f.t.Fatalf("%s %s = %d, want %d: %s", method, path, response.Code, want, response.Body)
	}
	out := map[string]any{}
	_ = json.Unmarshal(response.Body.Bytes(), &out)
	return out
}

func (f *fixture) page(query string) activity.Page {
	f.t.Helper()
	response := httptest.NewRecorder()
	activity.Handler(f.db).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/activity?"+query, nil))
	var page activity.Page
	if err := json.Unmarshal(response.Body.Bytes(), &page); err != nil || response.Code != http.StatusOK {
		f.t.Fatalf("activity?%s = %d %s", query, response.Code, response.Body)
	}
	return page
}

func (f *fixture) records() []activity.Entry { return f.page("size=50").Activity }

// line is a record as the table shows it.
func line(e activity.Entry) string {
	return e.Type + " " + e.Name + ": " + e.Summary + " = " + e.Result
}

// added runs work and returns the records it added, oldest first.
func (f *fixture) added(work func()) []string {
	f.t.Helper()
	var last int64
	if records := f.records(); len(records) > 0 {
		last = records[0].ID
	}
	work()
	var out []string
	for _, record := range f.records() {
		if record.ID > last {
			out = append(out, line(record))
		}
	}
	slices.Reverse(out)
	return out
}

func (f *fixture) expect(work func(), want ...string) {
	f.t.Helper()
	if got := f.added(work); !slices.Equal(got, want) {
		f.t.Fatalf("records added = %q, want %q", got, want)
	}
}

// find is the newest record that reads as given.
func (f *fixture) find(want string) activity.Entry {
	f.t.Helper()
	var seen []string
	for _, record := range f.records() {
		if line(record) == want {
			return record
		}
		seen = append(seen, line(record))
	}
	f.t.Fatalf("no record %q in %q", want, seen)
	return activity.Entry{}
}

func (f *fixture) until(want string) activity.Entry {
	f.t.Helper()
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		for _, record := range f.records() {
			if line(record) == want {
				return record
			}
		}
	}
	return f.find(want)
}

func (f *fixture) count(query string) (n int) {
	f.t.Helper()
	if err := f.db.QueryRow(context.Background(), query).Scan(&n); err != nil {
		f.t.Fatal(err)
	}
	return n
}

func (f *fixture) exec(statement string) {
	f.t.Helper()
	if _, err := f.db.Exec(context.Background(), statement); err != nil {
		f.t.Fatal(err)
	}
}

func TestPostgresActivity(t *testing.T) {
	dsn := os.Getenv("CLAWRIUM_ACTIVITY_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("CLAWRIUM_ACTIVITY_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	db, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	f := &fixture{t: t, db: db, stub: modelstub.Start(t), mux: http.NewServeMux()}
	// The server's migrations, in their order.
	for _, migration := range []string{
		operations.Migration(), operations.ConnectionMigration(), operations.EnrollmentMigration(), operations.StatusMigration(), operations.UpdateMigration(), operations.DeleteMigration(), operations.SynchronousActionMigration(),
		sandboxes.Migration(), sandboxes.EditMigration(), sandboxes.InstallMigration(), sandboxes.SyncMigration(), sandboxes.UninstallMigration(),
		providers.Migration(), agents.Migration(), agents.RemovalMigration(), sandboxes.AgentMigration(), operations.TimesMigration(), providers.CheckMigration(),
		operations.LogMigration() + sandboxes.LogMigration(), sandboxes.TerminalMigration(), agents.CompatibilityMigration(), agents.PiMigration(), agents.ClaudeCodeMigration(), activity.Migration(),
	} {
		f.exec(migration)
	}
	t.Setenv("CLAWRIUM_HOST_KEY_DIR", t.TempDir())
	t.Setenv("CLAWRIUM_HOST_CONNECTIONS", `{"built":{"user":"clawrium","identity_path":"/nonexistent/key","known_hosts_path":"/nonexistent/known","port":22},"linked":{"user":"clawrium","identity_path":"/nonexistent/key","known_hosts_path":"/nonexistent/known","port":22}}`)
	key := []byte("01234567890123456789012345678901")
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	f.host, err = operations.NewPersistent(2, scripted(func(func(string)) error { return nil }), db)
	if err != nil {
		t.Fatal(err)
	}
	boxes, err := sandboxes.New(db, key, f.host)
	if err != nil {
		t.Fatal(err)
	}
	stored, err := providers.New(db, key)
	if err != nil {
		t.Fatal(err)
	}
	stored.Client = f.stub.Client()
	held := &agents.Service{DB: db}
	f.mux.HandleFunc("/api/hosts/", f.host.Handler)
	f.mux.HandleFunc("/api/sandboxes", boxes.Handler)
	f.mux.HandleFunc("/api/sandboxes/", boxes.Handler)
	f.mux.HandleFunc("/api/agents", held.Handler)
	f.mux.HandleFunc("/api/agents/", held.Handler)
	f.mux.HandleFunc("/api/providers", stored.Handler)
	f.mux.HandleFunc("/api/providers/", stored.Handler)
	f.mux.HandleFunc("/api/provider-tests", stored.TestHandler)

	f.providerRecords()
	f.sandboxAndAgentRecords()
	f.hostRecords()
	f.logLinks()
	f.togetherOrNotAtAll()
	f.results()
	f.interrupted(key, release)
	f.limitOrderAndPages()
}

func (f *fixture) providerRecords() {
	// Made-up keys that share no six characters with each other or any message.
	const good, bad, worse = "sk-qzvxjw-811", "sk-kfhgpq-272", "sk-mbnczd-593"
	f.stub.Refuse(bad, "key "+bad+" was revoked")
	f.stub.Refuse(worse, "no")
	tested := f.call(200, "POST", "/api/provider-tests", map[string]string{"type": "codex-api-key", "credential": good})
	model := tested["models"].([]any)[0].(string)
	other := tested["models"].([]any)[1].(string)
	// Testing details that are not saved records nothing, whatever the result.
	f.expect(func() {
		f.call(200, "POST", "/api/provider-tests", map[string]string{"type": "codex-api-key", "credential": bad})
	})
	if got := f.records(); len(got) != 0 {
		f.t.Fatalf("after tests of unsaved details: %+v", got)
	}
	add := map[string]any{"name": "team-key", "type": "codex-api-key", "credential": bad, "model": model}
	f.expect(func() { f.call(422, "POST", "/api/providers", add) }, "provider team-key: Create = failed")
	if record := f.find("provider team-key: Create = failed"); !strings.Contains(record.Reason, "revoked") || strings.Contains(record.Reason, bad) || record.Exists {
		f.t.Fatalf("failed add = %+v", record)
	}
	add["credential"] = good
	f.expect(func() { f.call(201, "POST", "/api/providers", add) }, "provider team-key: Created = succeeded")
	// The attempts that added nothing never link to the provider added later.
	for _, record := range f.records() {
		if record.Result == activity.Failed && record.Exists {
			f.t.Fatalf("a failed add links to the provider: %+v", record)
		}
	}
	// Refused requests add nothing.
	f.expect(func() {
		f.call(409, "POST", "/api/providers", add)
		f.call(409, "DELETE", "/api/providers/team-key", map[string]any{"confirm_name": "no"})
		f.call(400, "PATCH", "/api/providers/team-key", map[string]any{})
		f.call(400, "PATCH", "/api/providers/team-key", map[string]any{"credential": "two words"})
		f.call(200, "PATCH", "/api/providers/team-key", map[string]any{"model": model})
		f.call(200, "GET", "/api/providers/team-key", nil)
	})
	f.expect(func() {
		f.call(200, "PATCH", "/api/providers/team-key", map[string]any{"model": other, "description": "private words", "labels": map[string]string{"a": "private"}})
	}, "provider team-key: Default model changed, description changed, labels changed = succeeded")
	f.expect(func() { f.call(422, "PATCH", "/api/providers/team-key", map[string]any{"credential": bad}) }, "provider team-key: Replace credential = failed")
	if record := f.find("provider team-key: Replace credential = failed"); !record.Exists || strings.Contains(record.Reason, bad) || !strings.Contains(record.Reason, "revoked") {
		f.t.Fatalf("failed replacement = %+v", record)
	}
	f.expect(func() { f.call(200, "PATCH", "/api/providers/team-key", map[string]any{"credential": good + "4"}) }, "provider team-key: Credential replaced = succeeded")
	f.expect(func() { f.call(200, "POST", "/api/providers/team-key/check", nil) }, "provider team-key: Tested connection = succeeded")
	if record := f.find("provider team-key: Tested connection = succeeded"); record.Log {
		f.t.Fatalf("a connection test has no log to open: %+v", record)
	}
	f.stub.Refuse(good+"4", "expired")
	f.expect(func() { f.call(200, "POST", "/api/providers/team-key/check", nil) }, "provider team-key: Test connection = failed")
	if record := f.find("provider team-key: Test connection = failed"); record.Reason == "" || strings.Contains(record.Reason, "qzvxjw") {
		f.t.Fatalf("failed test = %+v", record)
	}
	if n := f.count("SELECT count(*) FROM activity a WHERE a::text ~ 'qzvxjw|kfhgpq|mbnczd|private'"); n != 0 {
		f.t.Fatalf("%d records hold a credential or a described value", n)
	}
}

func (f *fixture) sandboxAndAgentRecords() {
	t := f.t
	f.expect(func() { f.call(201, "POST", "/api/sandboxes", map[string]any{"name": "docs"}) }, "sandbox docs: Created = succeeded")
	f.expect(func() {
		f.call(200, "PUT", "/api/sandboxes/docs", map[string]any{"name": "box", "replace_keys": true})
	}, "sandbox box: Renamed from docs, SSH key replaced = succeeded")
	f.expect(func() {
		f.call(201, "POST", "/api/agents", map[string]any{"name": "Reviewer", "type": "codex", "sandbox": "docs", "providers": []string{"team-key"}})
	}, "agent Reviewer: Created = succeeded")
	f.expect(func() {
		f.call(200, "PATCH", "/api/agents/reviewer", map[string]any{"name": "Critic", "remove_providers": []string{"team-key"}})
	}, "agent Critic: Renamed from Reviewer, provider team-key removed, default provider changed = succeeded")
	f.expect(func() {
		f.call(200, "PATCH", "/api/agents/reviewer", map[string]any{"add_providers": []string{"team-key"}})
	}, "agent Critic: Provider team-key added, default provider changed = succeeded")
	// The earlier name stays, and its record still reaches the agent.
	if record := f.find("agent Reviewer: Created = succeeded"); !record.Exists || record.Reference != "reviewer" {
		t.Fatalf("after rename = %+v", record)
	}
	f.expect(func() {
		f.call(409, "DELETE", "/api/agents/reviewer", map[string]any{"confirm_name": "no"})
		f.call(400, "POST", "/api/sandboxes", map[string]any{"name": "box"})
		f.call(422, "DELETE", "/api/sandboxes/docs", map[string]any{"confirm_name": "no"})
		f.call(200, "PATCH", "/api/agents/reviewer", map[string]any{"name": "Critic"})
		f.call(200, "PUT", "/api/sandboxes/docs", map[string]any{"name": "box"})
	})
	f.expect(func() {
		f.call(200, "DELETE", "/api/agents/reviewer", map[string]any{"confirm_name": "Critic", "hosts": []string{}})
	}, "agent Critic: Deleted = succeeded")
	// The same names again are other objects.
	f.call(201, "POST", "/api/agents", map[string]any{"name": "Reviewer", "type": "codex", "sandbox": "docs"})
	for _, record := range f.records() {
		if record.Type == activity.Agent && record.Exists != (record.ID == f.records()[0].ID) {
			t.Fatalf("after recreation = %+v", record)
		}
	}
	f.expect(func() {
		f.call(200, "DELETE", "/api/sandboxes/docs", map[string]any{"confirm_name": "box", "agents": []string{"Reviewer"}})
	}, "sandbox box: Deleted = succeeded", "agent Reviewer: Deleted = succeeded")
	// The deletion of the sandbox is one record from when it started.
	if record := f.find("sandbox box: Deleted = succeeded"); record.Exists {
		t.Fatalf("deleted sandbox = %+v", record)
	}
	f.call(201, "POST", "/api/sandboxes", map[string]any{"name": "docs"})
	for _, record := range f.records()[1:] {
		if record.Type != activity.Provider && record.Exists {
			t.Fatalf("a deleted object is linked: %+v", record)
		}
	}
	f.expect(func() {
		f.call(200, "DELETE", "/api/providers/team-key", map[string]any{"confirm_name": "team-key"})
	}, "provider team-key: Deleted = succeeded")
	for _, record := range f.records() {
		if record.Type == activity.Provider && record.Exists {
			t.Fatalf("a deleted provider is linked: %+v", record)
		}
	}
}

func (f *fixture) hostRecords() {
	t := f.t
	setup := func(name, enrollment string) map[string]any {
		return map[string]any{"name": name, "address": "edge.test", "enrollment_id": enrollment}
	}
	var enrollment string
	f.expect(func() {
		enrollment = f.call(201, "POST", "/api/hosts/setup", setup("edge", ""))["enrollment_id"].(string)
	}, "host edge: Created = succeeded")
	f.expect(func() {
		f.call(201, "POST", "/api/hosts/setup", setup("edge", ""))
		f.call(400, "POST", "/api/hosts/setup", setup("not a name", ""))
		f.call(201, "POST", "/api/hosts/setup", setup("edge", enrollment))
	})
	f.expect(func() { f.call(201, "POST", "/api/hosts/setup", setup("rim", enrollment)) }, "host rim: Renamed from edge = succeeded")
	if record := f.find("host edge: Created = succeeded"); !record.Exists || record.Reference != "rim" {
		t.Fatalf("renamed saved host = %+v", record)
	}
	f.expect(func() { f.call(200, "DELETE", "/api/hosts/rim", map[string]any{}) }, "host rim: Deleted = succeeded")
	f.call(201, "POST", "/api/hosts/setup", setup("rim", ""))
	for _, record := range f.records()[1:] {
		if record.Type == activity.Host && record.Exists {
			t.Fatalf("a deleted host is linked to its successor: %+v", record)
		}
	}

	f.expect(func() {
		f.call(201, "POST", "/api/hosts/enroll", map[string]string{"id": "built", "platform": "ubuntu/x86_64"})
	}, "host built: Created = succeeded")
	f.expect(func() {
		f.call(409, "PATCH", "/api/hosts/built", map[string]any{"name": "rim"})
		f.call(400, "PATCH", "/api/hosts/built", map[string]any{"name": "not a name"})
	})
	f.expect(func() {
		f.call(200, "PATCH", "/api/hosts/built", map[string]any{"name": "renamed", "labels": map[string]string{"zone": "private"}})
	}, "host renamed: Renamed from built, labels changed = succeeded")
	if record := f.find("host built: Created = succeeded"); record.Reference != "renamed" || !record.Exists {
		t.Fatalf("renamed host = %+v", record)
	}
	f.host.SetRunner(operations.Reinitialize, scripted(func(output func(string)) error {
		output("step: Gather machine facts")
		output("unlisted output with sk-qzvxjw-811")
		output("failed: the machine facts could not be read")
		return fmt.Errorf("sk-qzvxjw-811")
	}))
	f.call(202, "POST", "/api/hosts/renamed/reinitialize", map[string]any{})
	failed := f.until("host renamed: Reinitialize = failed")
	if failed.Reason != "the machine facts could not be read" || !failed.Log || failed.OperationID == "" {
		t.Fatalf("failed operation = %+v", failed)
	}
	f.expect(func() { f.call(200, "DELETE", "/api/hosts/renamed?force=true", map[string]any{}) }, "host renamed: Deleted = succeeded")
	for _, record := range f.records() {
		if record.Type == activity.Host && record.Reference == "built" && (record.Exists || record.Log) {
			t.Fatalf("a deleted host is linked: %+v", record)
		}
	}
}

// A sandbox's operation links to its log while the sandbox is on that host.
func (f *fixture) logLinks() {
	ctx := context.Background()
	f.call(201, "POST", "/api/hosts/enroll", map[string]string{"id": "linked", "platform": "ubuntu/x86_64"})
	if err := activity.In(ctx, f.db, func(tx pgx.Tx) error {
		return activity.Write(ctx, tx, activity.Record{Kind: activity.Sandbox, Object: "docs", Name: "docs", Action: "install", HostID: "linked", HostName: "linked", OperationID: "linked-install"})
	}); err != nil {
		f.t.Fatal(err)
	}
	linked := func() bool { return f.find("sandbox docs: Installed on linked = succeeded").Log }
	if linked() {
		f.t.Fatal("a log link for a host the sandbox is not on")
	}
	f.exec("INSERT INTO sandbox_hosts(sandbox_name,host_name,state,key_fingerprint) VALUES('docs','linked','installed','fixture')")
	if !linked() {
		f.t.Fatal("no log link for a host the sandbox is on")
	}
	f.exec("DELETE FROM sandbox_hosts WHERE host_name='linked'")
	if linked() {
		f.t.Fatal("a log link after the sandbox left the host")
	}
}

// A running record names the action until it succeeds.
func (f *fixture) results() {
	ctx := context.Background()
	for operation, want := range map[string]string{activity.Succeeded: "Installed on edge", activity.Warning: "Installed on edge", activity.Failed: "Install on edge"} {
		in := func(work func(pgx.Tx) error) {
			if err := activity.In(ctx, f.db, work); err != nil {
				f.t.Fatal(err)
			}
		}
		in(func(tx pgx.Tx) error {
			return activity.Write(ctx, tx, activity.Record{Kind: activity.Sandbox, Object: "docs", Name: "docs", Action: "install", HostID: "edge", HostName: "edge", Status: activity.Running, OperationID: "result-" + operation})
		})
		f.find("sandbox docs: Install on edge = running")
		in(func(tx pgx.Tx) error { return activity.Finish(ctx, tx, "result-"+operation, operation, "") })
		f.find("sandbox docs: " + want + " = " + operation)
	}
}

// A change and its record are saved together, or neither is.
func (f *fixture) togetherOrNotAtAll() {
	const good = "sk-qzvxjw-811"
	model := f.call(200, "POST", "/api/provider-tests", map[string]string{"type": "codex-api-key", "credential": good})["models"].([]any)[0]
	f.call(201, "POST", "/api/providers", map[string]any{"name": "kept", "type": "codex-api-key", "credential": good, "model": model})
	f.call(201, "POST", "/api/agents", map[string]any{"name": "Kept", "type": "codex", "sandbox": "docs"})
	state := func() (out []string) {
		for _, query := range []string{"sandboxes", "agents", "providers", "host_enrollments", "hosts", "activity"} {
			out = append(out, fmt.Sprintf("%s=%d", query, f.count("SELECT count(*) FROM "+query)))
		}
		return out
	}
	before := state()
	f.exec("ALTER TABLE activity ADD CONSTRAINT refuse_all CHECK(false) NOT VALID")
	f.call(400, "POST", "/api/sandboxes", map[string]any{"name": "other"})
	f.call(400, "PUT", "/api/sandboxes/docs", map[string]any{"name": "moved"})
	f.call(500, "POST", "/api/providers", map[string]any{"name": "other", "type": "codex-api-key", "credential": good, "model": model})
	f.call(500, "DELETE", "/api/providers/kept", map[string]any{"confirm_name": "kept"})
	f.call(500, "DELETE", "/api/agents/kept", map[string]any{"confirm_name": "Kept", "hosts": []string{}})
	f.call(400, "POST", "/api/hosts/setup", map[string]any{"name": "other", "address": "other.test"})
	f.exec("ALTER TABLE activity DROP CONSTRAINT refuse_all")
	if after := state(); !slices.Equal(before, after) {
		f.t.Fatalf("a change was saved without its record: %q, was %q", after, before)
	}
	if n := f.count("SELECT count(*) FROM sandboxes WHERE name='docs'"); n != 1 {
		f.t.Fatal("the sandbox was renamed without its record")
	}
}

// What the server was doing when it stopped is Interrupted after it starts,
// and what was still queued goes on running.
func (f *fixture) interrupted(key []byte, release chan struct{}) {
	t := f.t
	f.call(201, "POST", "/api/hosts/enroll", map[string]string{"id": "built", "platform": "ubuntu/x86_64"})
	started := make(chan struct{}, 4)
	block := scripted(func(func(string)) error { started <- struct{}{}; <-release; return nil })
	f.host.SetRunner(operations.Reinitialize, block)
	f.call(202, "POST", "/api/hosts/built/reinitialize", map[string]any{})
	<-started
	f.call(202, "POST", "/api/hosts/built/reinitialize", map[string]any{})
	ctx := context.Background()
	if err := activity.In(ctx, f.db, func(tx pgx.Tx) error {
		return activity.Write(ctx, tx,
			activity.Record{Kind: activity.Sandbox, Object: "docs", Name: "docs", Action: activity.Delete, Status: activity.Running},
			activity.Record{Kind: activity.Provider, Object: "kept", Name: "kept", Action: activity.Test, Status: activity.Running, OperationID: "check-cut"},
			activity.Record{Kind: activity.Sandbox, Object: "docs", Name: "docs", Action: "install", HostID: "edge", HostName: "edge", Status: activity.Running, OperationID: "install-cut"})
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := sandboxes.New(f.db, key); err != nil {
		t.Fatal(err)
	}
	if _, err := providers.New(f.db, key); err != nil {
		t.Fatal(err)
	}
	// The restarted service resumes the queued operation on its own runner.
	restarted := scripted(func(func(string)) error { <-release; return nil })
	if _, err := operations.NewPersistent(2, restarted, f.db); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"sandbox docs: Delete = interrupted", "provider kept: Test connection = interrupted", "host built: Reinitialize = interrupted", "sandbox docs: Install on edge = interrupted"} {
		if record := f.find(want); record.Reason != "workflow interrupted by kernel restart" {
			t.Fatalf("%s: %+v", want, record)
		}
	}
	f.find("host built: Reinitialize = running")
}

func (f *fixture) limitOrderAndPages() {
	t := f.t
	ctx := context.Background()
	write := func(name, status, operation string) {
		if err := activity.In(ctx, f.db, func(tx pgx.Tx) error {
			return activity.Write(ctx, tx, activity.Record{Kind: activity.Sandbox, Object: name, Name: name, Action: activity.Create, Status: status, OperationID: operation})
		}); err != nil {
			t.Error(err)
		}
	}
	f.exec("DELETE FROM activity")
	if page := f.page(""); page.Total != 0 || page.Page != 1 || page.Size != 10 || page.Activity == nil || len(page.Activity) != 0 {
		t.Fatalf("empty = %+v", page)
	}
	write("slow", activity.Running, "slow-operation")
	for i := range 60 {
		write(fmt.Sprintf("n%02d", i), "", "")
	}
	// The record of an operation that the limit removed is not written again.
	if err := activity.In(ctx, f.db, func(tx pgx.Tx) error {
		return activity.Finish(ctx, tx, "slow-operation", activity.Succeeded, "")
	}); err != nil {
		t.Fatal(err)
	}
	names := func(records []activity.Entry) (out []string) {
		for _, record := range records {
			out = append(out, record.Name)
		}
		return out
	}
	first := f.page("")
	if first.Total != 50 || len(first.Activity) != 10 || first.Activity[0].Name != "n59" || first.Activity[9].Name != "n50" {
		t.Fatalf("first page = %d %q", first.Total, names(first.Activity))
	}
	if last := f.page("page=5"); len(last.Activity) != 10 || last.Activity[9].Name != "n10" {
		t.Fatalf("last page = %q", names(last.Activity))
	}
	for _, past := range []string{"page=6", "page=9223372036854775807", "page=2&size=50"} {
		if page := f.page(past); page.Total != 50 || len(page.Activity) != 0 {
			t.Fatalf("%s = %d %q", past, page.Total, names(page.Activity))
		}
	}
	if three := f.page("page=2&size=3"); !slices.Equal(names(three.Activity), []string{"n56", "n55", "n54"}) {
		t.Fatalf("size 3 = %q", names(three.Activity))
	}
	// Equal times keep the order of writing.
	f.exec("UPDATE activity SET at='2026-01-02T03:04:05Z'")
	f.exec("UPDATE activity SET at='2026-01-02T03:04:06Z' WHERE name='n20'")
	if got := names(f.page("size=4").Activity); !slices.Equal(got, []string{"n20", "n59", "n58", "n57"}) {
		t.Fatalf("equal times = %q", got)
	}
	f.exec("DELETE FROM activity")
	for i := range 48 {
		write(fmt.Sprintf("old%02d", i), "", "")
	}
	var wait sync.WaitGroup
	for i := range 40 {
		wait.Add(1)
		go func() { defer wait.Done(); write(fmt.Sprintf("new%02d", i), "", "") }()
	}
	wait.Wait()
	if n := f.count("SELECT count(*) FROM activity"); n != activity.Limit {
		t.Fatalf("after concurrent writes %d records remain", n)
	}
	if n := f.count("SELECT count(*) FROM activity WHERE name LIKE 'new%'"); n != 40 {
		t.Fatalf("%d of the 40 latest remain", n)
	}
}
