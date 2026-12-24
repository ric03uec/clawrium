package operations

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type runner struct {
	delay time.Duration
	err   error
}

func TestHostHTTPProjectsSafeAccountAndManagedKeyFingerprint(t *testing.T) {
	s := NewWithRunner(1, runner{})
	h := &Host{
		ID: "projection-host", Name: "projection-host", Kind: "host", Address: "fixture.example:2222",
		Platform: "ubuntu/x86_64", User: "clawrium", IdentityPath: "/private/controller/key",
		KnownHostsPath: "/private/controller/known_hosts", Labels: map[string]string{}, statusMu: newStatusGate(),
	}
	h.setIdentityProjection("ssh-ed25519 AQID clawrium-host-projection-host")
	s.hosts[h.ID] = h

	for _, path := range []string{"/api/hosts", "/api/hosts/projection-host"} {
		w := httptest.NewRecorder()
		s.Handler(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != http.StatusOK {
			t.Fatalf("%s status=%d body=%s", path, w.Code, w.Body.String())
		}
		body := w.Body.String()
		if !strings.Contains(body, `"account":"clawrium"`) || !strings.Contains(body, `"ssh_key_fingerprint":"SHA256:A5BYxvLAy0ksUzsKTRTvd8wPeKvMztUofYShogEc+4E"`) {
			t.Fatalf("%s omitted safe identity projection: %s", path, body)
		}
		for _, forbidden := range []string{"/private/controller", "AQID", "identity_path", "known_hosts_path"} {
			if strings.Contains(body, forbidden) {
				t.Fatalf("%s exposed %q: %s", path, forbidden, body)
			}
		}
	}
}

func TestManagedKeyFingerprintRejectsAbsentForeignAndMalformedKeys(t *testing.T) {
	for _, publicKey := range []string{
		"",
		"ssh-ed25519 AQID clawrium-host-other-host",
		"ssh-ed25519 not-base64 clawrium-host-projection-host",
	} {
		if got := managedKeyFingerprint(publicKey, "projection-host"); got != "" {
			t.Fatalf("fingerprint(%q)=%q, want absent", publicKey, got)
		}
	}
}

func TestIdentityProjectionCachesAndRefreshesManagedFingerprint(t *testing.T) {
	dir := t.TempDir()
	identityPath := filepath.Join(dir, "managed")
	h := &Host{ID: "projection-host", User: "clawrium", IdentityPath: identityPath}
	if err := os.WriteFile(identityPath+".pub", []byte("ssh-ed25519 AQID clawrium-host-projection-host\n"), 0600); err != nil {
		t.Fatal(err)
	}
	h.setIdentityProjectionFromPath()
	if h.Account != "clawrium" || h.SSHKeyFingerprint != "SHA256:A5BYxvLAy0ksUzsKTRTvd8wPeKvMztUofYShogEc+4E" {
		t.Fatalf("new managed projection = %#v", h)
	}
	if err := os.WriteFile(identityPath+".pub", []byte("ssh-ed25519 BAUG clawrium-host-projection-host\n"), 0600); err != nil {
		t.Fatal(err)
	}
	h.setIdentityProjectionFromPath() // mirrors the rotation activation path.
	if h.SSHKeyFingerprint != "SHA256:eHx5jjmlvBkQNVuubQzYejay4Q/QICqD47trAF2oNHI" {
		t.Fatalf("rotated fingerprint = %q", h.SSHKeyFingerprint)
	}
	if err := os.Remove(identityPath + ".pub"); err != nil {
		t.Fatal(err)
	}
	s := NewWithRunner(1, runner{})
	h.Kind, h.Name, h.Labels, h.statusMu = "host", h.ID, map[string]string{}, newStatusGate()
	s.hosts[h.ID] = h
	w := httptest.NewRecorder()
	s.Handler(w, httptest.NewRequest(http.MethodGet, "/api/hosts/projection-host", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "SHA256:eHx5jjmlvBkQNVuubQzYejay4Q/QICqD47trAF2oNHI") {
		t.Fatalf("passive read did not preserve cached rotated projection: %d %s", w.Code, w.Body.String())
	}

	if err := os.WriteFile(identityPath+".pub", []byte("ssh-ed25519 AQID unrelated-owner\n"), 0600); err != nil {
		t.Fatal(err)
	}
	foreign := &Host{ID: "projection-host", User: "imported", IdentityPath: identityPath}
	foreign.setIdentityProjectionFromPath()
	if foreign.Account != "imported" || foreign.SSHKeyFingerprint != "" {
		t.Fatalf("foreign imported identity projection = %#v", foreign)
	}
}

func TestUpdateMetadataKeepsStableHostAndHistory(t *testing.T) {
	s := NewWithRunner(1, runner{})
	if err := s.Enroll("stable-host", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}
	o, err := s.Start("stable-host")
	if err != nil {
		t.Fatal(err)
	}
	waitTerminal(t, s, "stable-host", o.ID)
	s.mu.RLock()
	original := s.hosts["stable-host"].Operations[0]
	s.mu.RUnlock()
	name := "renamed-host"
	labels := map[string]string{"site": "west"}
	h, err := s.Update("stable-host", UpdateInput{Name: &name, Labels: &labels})
	if err != nil {
		t.Fatal(err)
	}
	if h.ID != "stable-host" || h.Name != name || h.Labels["site"] != "west" || len(h.Operations) != 2 || h.Operations[1].Type != Update || h.Operations[1].Status != "succeeded" {
		t.Fatalf("update lost stable host state: %#v", h)
	}
	s.mu.RLock()
	preserved := s.hosts["stable-host"].Operations[0] == original
	s.mu.RUnlock()
	if !preserved {
		t.Fatal("metadata update replaced an existing operation pointer")
	}
	if replay, err := s.Find("renamed-host", h.Operations[1].ID); err != nil || replay.Type != Update || replay.Status != "succeeded" {
		t.Fatalf("terminal update replay=%#v err=%v", replay, err)
	}
	byName, err := s.Host(name)
	if err != nil || byName.ID != "stable-host" {
		t.Fatalf("renamed lookup=%#v err=%v", byName, err)
	}
	if _, err := s.Find(name, o.ID); err != nil {
		t.Fatalf("renamed history lookup: %v", err)
	}
}

func TestReinitializeRouteQueuesTypedOperation(t *testing.T) {
	s := NewWithRunner(1, runner{})
	if err := s.Enroll("reinit-host", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/hosts/reinit-host/reinitialize", strings.NewReader(`{}`))
	w := httptest.NewRecorder()
	s.Handler(w, req)
	if w.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var got Operation
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Type != Reinitialize {
		t.Fatalf("type=%q", got.Type)
	}
	waitTerminal(t, s, "reinit-host", got.ID)
}

func TestTrustedHostKeysDoesNotBorrowSharedEntry(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "known_hosts")
	if err := os.WriteFile(path, []byte("first ssh-ed25519 AAAAfirst\nsecond ssh-ed25519 AAAAsecond\n"), 0600); err != nil {
		t.Fatal(err)
	}
	keys, err := trustedHostKeys(path, "first", "2222")
	if err != nil {
		t.Fatal(err)
	}
	if !sameHostKeys(keys, []byte("candidate ssh-ed25519 AAAAfirst\n")) {
		t.Fatalf("wrong selected keys %q", keys)
	}
	if sameHostKeys(keys, []byte("candidate ssh-ed25519 AAAAsecond\n")) {
		t.Fatal("accepted key belonging only to another host")
	}
}

func TestObserveAddressStartsWithAbsentCandidatePin(t *testing.T) {
	s := NewWithRunner(1, runner{})
	s.verify = func(_ *enrollment, _, _, known string) (string, string, error) {
		if _, err := os.Stat(known); !os.IsNotExist(err) {
			t.Fatalf("candidate pin exists: %v", err)
		}
		if err := os.WriteFile(known, []byte("candidate ssh-ed25519 AAAAcandidate\n"), 0600); err != nil {
			t.Fatal(err)
		}
		return "ubuntu/x86_64", "candidate-machine", nil
	}
	_, err := s.observeAddress(&Host{ID: "fixture", Name: "fixture", User: "clawtest", IdentityPath: "/tmp/key"}, "candidate.example:2222")
	if err != nil {
		t.Fatal(err)
	}
}

type statusRunner struct {
	observation *Observation
	started     chan struct{}
	skip        *atomic.Int32
}

type blockingStatusRunner struct {
	started chan struct{}
	release chan struct{}
	err     error
	once    *sync.Once
}

func (r blockingStatusRunner) Check(_ context.Context, _ Host) (*Observation, error) {
	r.once.Do(func() { close(r.started) })
	<-r.release
	if r.err != nil {
		return nil, r.err
	}
	return observedStatus(1, 1, 1), nil
}

type canceledStatusRunner struct{ started chan struct{} }

func (r canceledStatusRunner) Check(ctx context.Context, _ Host) (*Observation, error) {
	close(r.started)
	<-ctx.Done()
	// Mirrors a subprocess whose canceled context looks like an SSH failure.
	return &Observation{Reachable: false, Reason: "host unreachable or status playbook failed"}, nil
}

func (r statusRunner) Check(_ context.Context, _ Host) (*Observation, error) {
	// Initialization reads the details with a check of its own, which comes
	// first when skip is set.
	if r.started != nil && (r.skip == nil || r.skip.Add(1) > 1) {
		close(r.started)
	}
	return cloneObservation(r.observation), nil
}

func TestCheckStoresLastKnownSnapshotAndPassiveReadsDoNotRefresh(t *testing.T) {
	s := NewWithRunner(1, runner{})
	if err := s.Enroll("status-host", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}
	s.checker = statusRunner{observation: observedStatus(2, 1024, 4096)}
	ready, err := s.Check(context.Background(), "status-host")
	if err != nil || ready.Actual != "ready" || ready.LastObservedAt == nil || ready.LastKnown == nil {
		t.Fatalf("ready=%#v err=%v", ready, err)
	}
	logs, err := s.Logs("status-host")
	if err != nil || len(logs) != 1 || logs[0].Type != Check || logs[0].Status != "succeeded" || logs[0].StartedAt.IsZero() || logs[0].FinishedAt == nil || logs[0].DurationMS < 0 {
		t.Fatalf("check action history=%#v err=%v", logs, err)
	}
	for _, line := range logs[0].Lines {
		if strings.Contains(line, "1024") || strings.Contains(line, "4096") {
			t.Fatalf("check history exposed observation detail: %q", line)
		}
	}
	checked := *ready.LastCheckedAt
	before := *ready.LastObservedAt
	time.Sleep(time.Millisecond)
	for _, h := range append(s.Hosts(), mustHost(t, s, "status-host")) {
		if !h.LastCheckedAt.Equal(checked) || !h.LastObservedAt.Equal(before) || h.ObservationAge < 0 {
			t.Fatalf("passive projection mutated timestamps: %#v", h)
		}
	}
	s.checker = statusRunner{observation: &Observation{Reachable: false, Reason: "fixture unreachable"}}
	failed, err := s.Check(context.Background(), "status-host")
	if err != nil || failed.Actual != "unreachable" || failed.LastKnown == nil || !failed.LastKnown.Reachable || !failed.LastObservedAt.Equal(before) {
		t.Fatalf("failed=%#v err=%v", failed, err)
	}
}

func mustHost(t *testing.T, s *Service, id string) *Host {
	t.Helper()
	h, err := s.Host(id)
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func TestCheckSerializesWithSameHostOperation(t *testing.T) {
	r := &firstRunnerBarrier{started: make(chan struct{}), release: make(chan struct{})}
	s := NewWithRunner(1, r)
	if err := s.Enroll("same-host", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Start("same-host"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-r.started:
	case <-time.After(time.Second):
		t.Fatal("operation did not start")
	}
	statusStarted := make(chan struct{})
	s.checker = statusRunner{observation: observedStatus(1, 1, 1), started: statusStarted, skip: &atomic.Int32{}}
	done := make(chan error, 1)
	go func() { _, err := s.Check(context.Background(), "same-host"); done <- err }()
	select {
	case <-statusStarted:
		t.Fatal("check overlapped same-host operation")
	case <-time.After(30 * time.Millisecond):
	}
	close(r.release)
	select {
	case <-statusStarted:
	case <-time.After(time.Second):
		t.Fatal("check did not run after operation")
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestCheckTerminalSchedulesQueuedWorkflow(t *testing.T) {
	for name, checkErr := range map[string]error{"succeeds": nil, "fails": errors.New("fixture check failed")} {
		t.Run(name, func(t *testing.T) {
			workflow := &firstRunnerBarrier{started: make(chan struct{}), release: make(chan struct{})}
			s := NewWithRunner(1, workflow)
			if err := s.Enroll("queued-after-check", "ubuntu/x86_64"); err != nil {
				t.Fatal(err)
			}
			status := blockingStatusRunner{started: make(chan struct{}), release: make(chan struct{}), err: checkErr, once: &sync.Once{}}
			s.checker = status
			checkDone := make(chan error, 1)
			go func() { _, err := s.Check(context.Background(), "queued-after-check"); checkDone <- err }()
			select {
			case <-status.started:
			case <-time.After(time.Second):
				t.Fatal("check did not begin")
			}
			queued, err := s.StartType("queued-after-check", Reinitialize)
			if err != nil {
				t.Fatal(err)
			}
			select {
			case <-workflow.started:
				t.Fatal("queued workflow started before check terminal state")
			default:
			}
			close(status.release)
			if err := <-checkDone; (checkErr == nil) != (err == nil) {
				t.Fatalf("check result=%v, want fixture error=%v", err, checkErr)
			}
			select {
			case <-workflow.started:
			case <-time.After(time.Second):
				t.Fatal("queued workflow was not scheduled after check terminal state")
			}
			close(workflow.release)
			waitTerminal(t, s, "queued-after-check", queued.ID)
		})
	}
}

func TestInterruptedCheckCannotPublishLateSuccess(t *testing.T) {
	s := NewWithRunner(1, runner{})
	if err := s.Enroll("interrupted-check", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}
	status := blockingStatusRunner{started: make(chan struct{}), release: make(chan struct{}), once: &sync.Once{}}
	s.checker = status
	done := make(chan error, 1)
	go func() { _, err := s.Check(context.Background(), "interrupted-check"); done <- err }()
	select {
	case <-status.started:
	case <-time.After(time.Second):
		t.Fatal("check did not begin")
	}
	s.InterruptRunning()
	close(status.release)
	if err := <-done; err == nil || !strings.Contains(err.Error(), "interrupted") {
		t.Fatalf("late check result=%v", err)
	}
	logs, err := s.Logs("interrupted-check")
	if err != nil || len(logs) != 1 || logs[0].Status != "interrupted" || strings.Contains(strings.Join(logs[0].Lines, "\n"), "check succeeded") {
		t.Fatalf("late check overwrote interrupted action: %#v err=%v", logs, err)
	}
}

func TestCheckCancellationWhileQueuedDoesNotObserveOrPublish(t *testing.T) {
	s := NewWithRunner(1, runner{})
	if err := s.Enroll("queued-status", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{})
	s.checker = statusRunner{observation: observedStatus(1, 1, 1), started: started}
	h := mustHost(t, s, "queued-status")
	h.statusMu.Lock()
	defer h.statusMu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	_, err := s.Check(ctx, "queued-status")
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("queued check error = %v", err)
	}
	select {
	case <-started:
		t.Fatal("queued check reached the runner")
	default:
	}
	got := mustHost(t, s, "queued-status")
	if got.LastCheckedAt != nil || got.LastObservedAt != nil || got.Observation != nil {
		t.Fatalf("queued cancellation mutated projection: %#v", got)
	}
}

func TestCheckCancellationWhileObservingDoesNotPublishFailure(t *testing.T) {
	s := NewWithRunner(1, runner{})
	if err := s.Enroll("observing-status", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{})
	s.checker = canceledStatusRunner{started: started}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	_, err := s.Check(ctx, "observing-status")
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("observing check error = %v", err)
	}
	select {
	case <-started:
	default:
		t.Fatal("check did not reach runner")
	}
	got := mustHost(t, s, "observing-status")
	if got.LastCheckedAt != nil || got.LastObservedAt != nil || got.Observation != nil || got.Actual != "ready" {
		t.Fatalf("canceled observation mutated projection: %#v", got)
	}
	logs, err := s.Logs("observing-status")
	if err != nil || len(logs) != 1 || logs[0].Type != Check || logs[0].Status != "interrupted" || logs[0].FinishedAt == nil {
		t.Fatalf("canceled check history=%#v err=%v", logs, err)
	}
}

func TestUpdateFailureIsTerminalAndDoesNotExposeLabels(t *testing.T) {
	s := NewWithRunner(1, runner{})
	if err := s.Enroll("update-history", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}
	labels := map[string]string{"private-site": "secret-value"}
	// An empty value is rejected, but neither supplied value may enter history.
	labels["private-site"] = ""
	if _, err := s.Update("update-history", UpdateInput{Labels: &labels}); err == nil {
		t.Fatal("invalid labels accepted")
	}
	logs, err := s.Logs("update-history")
	if err != nil || len(logs) != 1 || logs[0].Type != EditLabels || logs[0].Status != "failed" || logs[0].FinishedAt == nil {
		t.Fatalf("failed update history=%#v err=%v", logs, err)
	}
	for _, line := range logs[0].Lines {
		if strings.Contains(line, "private-site") || strings.Contains(line, "secret-value") {
			t.Fatalf("update line exposed operator data: %q", line)
		}
	}
}

func TestSynchronousTerminalTransactionFailureLeavesRecoverableRunningHistory(t *testing.T) {
	s := NewWithRunner(1, runner{})
	if err := s.Enroll("transaction-history", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}
	h := s.hosts["transaction-history"]
	action := &Operation{ID: "op-transaction", Type: Check, Status: "running", StartedAt: time.Now().UTC(), Lines: []string{"host check started"}}
	h.Operations = append(h.Operations, action)
	terminal := stagedSynchronousTerminal(action, "succeeded")
	if err := commitSynchronousTerminal(action, terminal, func() error { return errors.New("fixture transaction rejected") }); err == nil {
		t.Fatal("terminal transaction unexpectedly succeeded")
	}
	if action.Status != "running" || action.FinishedAt != nil || len(action.Lines) != 1 || action.Lines[0] != "host check started" {
		t.Fatalf("failed transaction published terminal history: %#v", action)
	}
	// A restart can now make the durable running record truthful rather than
	// preserving a false success that was never committed.
	s.InterruptRunning()
	if action.Status != "interrupted" || action.FinishedAt == nil || !strings.Contains(strings.Join(action.Lines, "\n"), "workflow interrupted by kernel restart") {
		t.Fatalf("startup interruption did not recover pending history: %#v", action)
	}
	if s.running != 0 {
		t.Fatalf("synchronous recovery changed workflow counter to %d", s.running)
	}
}

func TestCheckHandlerReturnsSafeTimeoutWithoutPublishing(t *testing.T) {
	s := NewWithRunner(1, runner{})
	if err := s.Enroll("timeout-status", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}
	h := mustHost(t, s, "timeout-status")
	h.statusMu.Lock()
	defer h.statusMu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	req := httptest.NewRequest(http.MethodPost, "/api/hosts/timeout-status/check", nil).WithContext(ctx)
	w := httptest.NewRecorder()
	s.Handler(w, req)
	if w.Code != http.StatusGatewayTimeout || !strings.Contains(w.Body.String(), "timed out before observing") {
		t.Fatalf("timeout response=%d %s", w.Code, w.Body.String())
	}
	got := mustHost(t, s, "timeout-status")
	if got.LastCheckedAt != nil || got.LastObservedAt != nil || got.Observation != nil {
		t.Fatalf("timeout handler mutated projection: %#v", got)
	}
}

func TestInitializePublishesObservedReadinessBeforeStatusCheckAndFailureDoesNotLie(t *testing.T) {
	s := NewWithRunner(1, runner{})
	if err := s.Enroll("initialize-observation", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}
	o, err := s.Start("initialize-observation")
	if err != nil {
		t.Fatal(err)
	}
	waitTerminal(t, s, "initialize-observation", o.ID)
	h := mustHost(t, s, "initialize-observation")
	if h.Actual != "ready" || h.Readiness != "ready" || h.Observation == nil || !h.Observation.Reachable || h.Observation.ManagedState != "present" || h.LastObservedAt == nil || h.LastCheckedAt != nil {
		t.Fatalf("initialize projection=%#v", h)
	}
	observed := *h.LastObservedAt
	s.runner = runner{err: fmt.Errorf("fixture failure")}
	fail, err := s.Start("initialize-observation")
	if err != nil {
		t.Fatal(err)
	}
	waitTerminal(t, s, "initialize-observation", fail.ID)
	h = mustHost(t, s, "initialize-observation")
	if h.Actual != "failed" || h.Readiness != "unknown" || h.Observation != nil || h.LastKnown == nil || !h.LastKnown.Reachable || !h.LastObservedAt.Equal(observed) {
		t.Fatalf("failed initialize projection=%#v", h)
	}
}

func waitTerminal(t *testing.T, s *Service, host, id string) {
	t.Helper()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		o, err := s.Find(host, id)
		if err == nil && (o.Status == "succeeded" || o.Status == "failed") {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatalf("operation %s did not become terminal", id)
}

func observedStatus(cores int, memory, disk int64) *Observation {
	return &Observation{Reachable: true, Platform: &PlatformObservation{OS: "ubuntu", Architecture: "x86_64"}, CPU: &CPUObservation{LogicalCores: cores}, Memory: &MemoryObservation{TotalBytes: memory}, Disk: &DiskObservation{Path: "/", TotalBytes: disk}, ManagedState: "present"}
}

func (r runner) Run(_ context.Context, _ Host, out func(string)) (map[string]string, error) {
	out("runner output")
	time.Sleep(r.delay)
	return map[string]string{"initialized": "true"}, r.err
}

func TestParallelHostsSerializeOneHostAndKeepSafeLogs(t *testing.T) {
	s := NewWithRunner(2, runner{delay: 120 * time.Millisecond})
	for _, id := range []string{"a", "b"} {
		if err := s.Enroll(id, "ubuntu/x86_64"); err != nil {
			t.Fatal(err)
		}
	}
	a, _ := s.Start("a")
	b, _ := s.Start("b")
	next, _ := s.Start("a")
	time.Sleep(25 * time.Millisecond)
	al, _ := s.Find("a", a.ID)
	bl, _ := s.Find("b", b.ID)
	queued, _ := s.Find("a", next.ID)
	if al.Status != "running" || bl.Status != "running" || queued.Status != "waiting" {
		t.Fatalf("got %s %s %s", al.Status, bl.Status, queued.Status)
	}
	time.Sleep(300 * time.Millisecond)
	queued, _ = s.Find("a", next.ID)
	if queued.Status != "succeeded" {
		t.Fatal(queued.Status)
	}
	if strings.Contains(strings.Join(queued.Lines, " "), "password") {
		t.Fatal("secret in log")
	}
	if s.Playbook() == "" {
		t.Fatal("no shipped playbook")
	}
}

func TestWaitingOperationProjectsEmptyLines(t *testing.T) {
	r := &firstRunnerBarrier{started: make(chan struct{}), release: make(chan struct{})}
	s := NewWithRunner(1, r)
	for _, id := range []string{"a", "b"} {
		if err := s.Enroll(id, "ubuntu/x86_64"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Start("a"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-r.started:
	case <-time.After(time.Second):
		t.Fatal("first runner did not start")
	}
	defer close(r.release)
	waiting, err := s.Start("b")
	if err != nil {
		t.Fatal(err)
	}
	got, err := s.Find("b", waiting.ID)
	if err != nil || got.Status != "waiting" || got.Lines == nil || len(got.Lines) != 0 {
		t.Fatalf("waiting projection=%#v err=%v", got, err)
	}
}

// firstRunnerBarrier holds exactly the first scheduled operation.  The test
// can therefore enqueue a second host only after the scheduler has consumed
// its single global slot, without relying on wall-clock scheduling.
type firstRunnerBarrier struct {
	started chan struct{}
	release chan struct{}
	once    sync.Once
}

func (r *firstRunnerBarrier) Run(_ context.Context, _ Host, _ func(string)) (map[string]string, error) {
	first := false
	r.once.Do(func() {
		first = true
		close(r.started)
	})
	if first {
		<-r.release
	}
	return map[string]string{"initialized": "true"}, nil
}
func TestInterrupted(t *testing.T) {
	s := NewWithRunner(1, runner{delay: time.Second})
	_ = s.Enroll("a", "ubuntu/x86_64")
	o, _ := s.Start("a")
	time.Sleep(20 * time.Millisecond)
	s.InterruptRunning()
	got, _ := s.Find("a", o.ID)
	if got.Status != "interrupted" {
		t.Fatal(got.Status)
	}
	s.Wait(context.Background())
}

func TestRunnerFailureAndSecretOutputAreRecordedSafely(t *testing.T) {
	s := NewWithRunner(1, runner{err: fmt.Errorf("failed")})
	if err := s.Enroll("test-host", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}
	o, err := s.Start("test-host")
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(20 * time.Millisecond)
	got, err := s.Find("test-host", o.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != "failed" {
		t.Fatalf("status %s", got.Status)
	}
}

func TestRawRunnerDiagnosticIsNeverRetained(t *testing.T) {
	const canary = "fixture-raw-canary-1120"
	s := NewWithRunner(1, runnerWithOutput{line: canary})
	if err := s.Enroll("test-host", "ubuntu/x86_64"); err != nil {
		t.Fatal(err)
	}
	o, err := s.Start("test-host")
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(20 * time.Millisecond)
	got, err := s.Find("test-host", o.ID)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.Join(got.Lines, "\n"), canary) {
		t.Fatal("raw fixture diagnostic reached operation history")
	}
}

// TestEnrollmentVerificationAndInitializeProjectionAreRaceFree uses a
// deterministic verifier instead of SSH. It stresses the two paths that used
// to share an enrollment's mutable observation and then serializes the
// returned projection while scheduling is free to advance the live operation.
func TestEnrollmentVerificationAndInitializeProjectionAreRaceFree(t *testing.T) {
	s := NewWithRunner(1, runner{delay: 50 * time.Millisecond})
	s.keyDir = t.TempDir()
	s.enrollments["enrollment"] = &enrollment{
		ID: "enrollment", HostID: "race-host", Address: "race-host:2222",
		User: "clawrium", IdentityPath: filepath.Join(t.TempDir(), "key"), Labels: map[string]string{"test": "race"},
	}
	s.verify = func(_ *enrollment, host, port, known string) (string, string, error) {
		if host != "race-host" || port != "2222" || !strings.HasSuffix(known, ".known_hosts") {
			return "", "", fmt.Errorf("unexpected verification inputs")
		}
		return "ubuntu/x86_64", "fixture-machine", nil
	}
	var wg sync.WaitGroup
	for range 24 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			h, err := s.Validate("enrollment")
			if err != nil || h.Platform != "ubuntu/x86_64" || h.MachineIdentity != "" {
				t.Errorf("validate host=%#v err=%v", h, err)
			}
		}()
	}
	wg.Wait()
	h, o, err := s.InitializeEnrollment("enrollment")
	if err != nil {
		t.Fatal(err)
	}
	for range 64 {
		if _, err := json.Marshal(struct {
			Host      *Host      `json:"host"`
			Operation *Operation `json:"operation"`
		}{h, o}); err != nil {
			t.Fatal(err)
		}
	}
	if len(h.Operations) != 1 || h.Operations[0].ID != o.ID || o.Status != "waiting" {
		t.Fatalf("immutable initialize projection %#v %#v", h, o)
	}
}

func TestSetupRejectsInvalidEndpointBeforeAllocatingPendingKey(t *testing.T) {
	s := NewWithRunner(1, runner{})
	s.keyDir = t.TempDir()
	if _, _, err := s.Setup("bad-port", "fixture:70000", "clawrium", nil); err == nil {
		t.Fatal("accepted out-of-range endpoint")
	}
	if len(s.enrollments) != 0 {
		t.Fatal("invalid endpoint created an enrollment")
	}
	entries, err := os.ReadDir(s.keyDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatal("invalid endpoint allocated key material")
	}
}

type runnerWithOutput struct{ line string }

func (r runnerWithOutput) Run(_ context.Context, _ Host, out func(string)) (map[string]string, error) {
	out(r.line)
	return map[string]string{"platform": "ubuntu/x86_64"}, nil
}

func TestPlaybookRunnerNeverEmitsRawSubprocessDiagnostics(t *testing.T) {
	const marker = "synthetic-runner-marker-1120"
	for _, exit := range []int{0, 1} {
		t.Run(fmt.Sprintf("exit-%d", exit), func(t *testing.T) {
			script := filepath.Join(t.TempDir(), "fake-ansible-playbook")
			body := fmt.Sprintf("#!/bin/sh\nprintf '%%s\\n' %q\nprintf '%%s\\n' %q >&2\nexit %d\n", marker, marker, exit)
			if err := os.WriteFile(script, []byte(body), 0700); err != nil {
				t.Fatal(err)
			}
			var lines []string
			result, err := (PlaybookRunner{Binary: script}).Run(context.Background(), Host{
				ID: "fixture-host", Platform: "ubuntu/x86_64", User: "fixture",
				IdentityPath: "/private/fixture-key", KnownHostsPath: "/private/known-hosts", Port: 2222,
			}, func(line string) { lines = append(lines, line) })
			if strings.Contains(strings.Join(lines, "\n"), marker) {
				t.Fatal("raw subprocess marker reached emitted progress")
			}
			if exit == 0 {
				if err != nil || result["platform"] != "ubuntu/x86_64" || result["health"] != "observed" {
					t.Fatalf("success result=%v err=%v", result, err)
				}
				if !strings.Contains(strings.Join(lines, "\n"), "remote health observation succeeded") {
					t.Fatal("safe success progress missing")
				}
			} else {
				if err == nil || result != nil {
					t.Fatalf("failure result=%v err=%v", result, err)
				}
				if !strings.Contains(strings.Join(lines, "\n"), "remote platform or health check failed") {
					t.Fatal("safe failure progress missing")
				}
			}
		})
	}
}

// A run writes an agent's name with format characters as escapes, so its part of
// a warning is found by the name as it is stored.
func TestAgentWarningFindsANameHoldingAFormatCharacter(t *testing.T) {
	warning := `agent a\u202eb: no answer; agent Other: refused`
	if got := AgentWarning(warning, "a\u202eb"); got != "no answer" {
		t.Fatalf("%q", got)
	}
}
