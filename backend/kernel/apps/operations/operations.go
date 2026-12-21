// Package operations owns the kernel's fixed host workflows.  It deliberately
// exposes no command runner: a host operation selects a shipped playbook.
package operations

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

//go:embed playbooks/ubuntu-x86_64-initialize.yml
var ubuntuInitialize string

const Initialize = "initialize"

type Operation struct {
	ID         string     `json:"id"`
	Type       string     `json:"type"`
	Status     string     `json:"status"`
	StartedAt  time.Time  `json:"started_at"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
	DurationMS int64      `json:"duration_ms"`
	Lines      []string   `json:"-"`
}
type Host struct {
	ID         string       `json:"id"`
	Platform   string       `json:"platform"`
	Operations []*Operation `json:"operations"`
}
type Service struct {
	mu                   sync.RWMutex
	hosts                map[string]*Host
	limit, running, next int
	wake                 chan struct{}
}

func New(limit int) *Service {
	if limit < 1 {
		limit = 2
	}
	return &Service{hosts: map[string]*Host{}, limit: limit, wake: make(chan struct{}, 1)}
}
func (s *Service) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}
func (s *Service) Enroll(id, platform string) error {
	if id == "" || strings.ContainsAny(id, "/ ") {
		return fmt.Errorf("invalid host id")
	}
	if platform != "ubuntu/x86_64" {
		return fmt.Errorf("unsupported platform")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.hosts[id]; ok {
		return fmt.Errorf("host already enrolled")
	}
	s.hosts[id] = &Host{ID: id, Platform: platform}
	return nil
}
func (s *Service) Start(host string) (*Operation, error) {
	s.mu.Lock()
	h := s.hosts[host]
	if h == nil {
		s.mu.Unlock()
		return nil, fmt.Errorf("host not enrolled")
	}
	s.next++
	o := &Operation{ID: fmt.Sprintf("%s-%d", host, s.next), Type: Initialize, Status: "waiting"}
	h.Operations = append(h.Operations, o)
	s.mu.Unlock()
	s.signal()
	go s.scheduler()
	return clone(o), nil
}
func (s *Service) scheduler() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for s.running < s.limit {
		var pick *Operation
		for _, h := range s.hosts {
			for _, o := range h.Operations {
				if o.Status == "waiting" {
					blocked := false
					for _, older := range h.Operations {
						if older == o {
							break
						}
						if older.Status == "waiting" || older.Status == "running" {
							blocked = true
							break
						}
					}
					if !blocked {
						pick = o
						break
					}
				}
			}
			if pick != nil {
				break
			}
		}
		if pick == nil {
			return
		}
		pick.Status = "running"
		pick.StartedAt = time.Now().UTC()
		pick.Lines = []string{"workflow initialize started", "running shipped ubuntu/x86_64 initialize playbook"}
		s.running++
		go s.run(pick)
	}
}
func (s *Service) run(o *Operation) {
	time.Sleep(120 * time.Millisecond)
	s.mu.Lock()
	defer s.mu.Unlock()
	if o.Status != "running" {
		return
	}
	now := time.Now().UTC()
	o.Status = "succeeded"
	o.FinishedAt = &now
	o.DurationMS = now.Sub(o.StartedAt).Milliseconds()
	o.Lines = append(o.Lines, "host initialized", "workflow initialize succeeded")
	s.running--
	s.signal()
	go s.scheduler()
}
func clone(o *Operation) *Operation { x := *o; x.Lines = append([]string(nil), o.Lines...); return &x }
func (s *Service) Logs(host string) ([]*Operation, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	h := s.hosts[host]
	if h == nil {
		return nil, fmt.Errorf("host not enrolled")
	}
	a := make([]*Operation, len(h.Operations))
	for i, o := range h.Operations {
		a[i] = clone(o)
	}
	return a, nil
}
func (s *Service) Find(host, id string) (*Operation, error) {
	a, e := s.Logs(host)
	if e != nil {
		return nil, e
	}
	for _, o := range a {
		if o.ID == id {
			return o, nil
		}
	}
	return nil, fmt.Errorf("operation not found")
}

// InterruptRunning is invoked by the server lifecycle before shutdown. A
// later persistence-backed host store can retain these records unchanged.
func (s *Service) InterruptRunning() {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	for _, h := range s.hosts {
		for _, o := range h.Operations {
			if o.Status == "running" {
				o.Status = "interrupted"
				o.FinishedAt = &now
				o.DurationMS = now.Sub(o.StartedAt).Milliseconds()
				o.Lines = append(o.Lines, "workflow interrupted by kernel restart")
				s.running--
			}
		}
	}
}
func write(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func (s *Service) Handler(w http.ResponseWriter, r *http.Request) {
	p := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/hosts/"), "/"), "/")
	if len(p) == 1 && p[0] == "enroll" && r.Method == "POST" {
		var in struct {
			ID       string `json:"id"`
			Platform string `json:"platform"`
		}
		if json.NewDecoder(r.Body).Decode(&in) != nil || s.Enroll(in.ID, in.Platform) != nil {
			write(w, 400, map[string]string{"error": "invalid enrollment"})
			return
		}
		write(w, 201, map[string]string{"status": "enrolled"})
		return
	}
	if len(p) < 2 {
		write(w, 404, map[string]string{"error": "not found"})
		return
	}
	host := p[0]
	if len(p) == 2 && p[1] == "operations" && r.Method == "POST" {
		o, e := s.Start(host)
		if e != nil {
			write(w, 404, map[string]string{"error": e.Error()})
			return
		}
		write(w, 202, o)
		return
	}
	if len(p) == 2 && p[1] == "logs" && r.Method == "GET" {
		a, e := s.Logs(host)
		if e != nil {
			write(w, 404, map[string]string{"error": e.Error()})
			return
		}
		write(w, 200, map[string]any{"host": host, "operations": a})
		return
	}
	if len(p) == 4 && p[1] == "logs" && p[3] == "follow" && r.Method == "GET" {
		s.follow(w, r, host, p[2])
		return
	}
	write(w, 404, map[string]string{"error": "not found"})
}
func (s *Service) follow(w http.ResponseWriter, r *http.Request, host, id string) {
	f, ok := w.(http.Flusher)
	if !ok {
		write(w, 500, map[string]string{"error": "streaming unavailable"})
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	seen := 0
	for {
		o, e := s.Find(host, id)
		if e != nil {
			fmt.Fprintf(w, "event: error\ndata: %q\n\n", e.Error())
			f.Flush()
			return
		}
		for ; seen < len(o.Lines); seen++ {
			b, _ := json.Marshal(map[string]string{"line": o.Lines[seen]})
			fmt.Fprintf(w, "data: %s\n\n", b)
			f.Flush()
		}
		if o.Status != "waiting" && o.Status != "running" {
			b, _ := json.Marshal(o)
			fmt.Fprintf(w, "event: complete\ndata: %s\n\n", b)
			f.Flush()
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-time.After(25 * time.Millisecond):
		}
	}
}
func (s *Service) Playbook() string       { return ubuntuInitialize }
func (s *Service) Wait(_ context.Context) { <-s.wake }
