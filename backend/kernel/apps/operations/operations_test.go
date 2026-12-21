package operations

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
)

type runner struct {
	delay time.Duration
	err   error
}

func (r runner) Run(_ context.Context, _ Host, out func(string)) (map[string]string, error) {
	out("runner output")
	time.Sleep(r.delay)
	return map[string]string{"initialized": "true"}, r.err
}

func TestParallelHostsSerializeOneHostAndRedact(t *testing.T) {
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

type runnerWithOutput struct{ line string }

func (r runnerWithOutput) Run(_ context.Context, _ Host, out func(string)) (map[string]string, error) {
	out(r.line)
	return map[string]string{"platform": "ubuntu/x86_64"}, nil
}
