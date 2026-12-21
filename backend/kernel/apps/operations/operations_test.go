package operations

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestParallelHostsSerializeOneHostAndRedact(t *testing.T) {
	s := New(2)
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
	s := New(1)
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
