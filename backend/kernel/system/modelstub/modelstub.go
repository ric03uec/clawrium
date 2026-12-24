// Package modelstub is the one test stand-in for the model services that
// providers, agents and sandboxes talk to. Tests tell it which credential to
// refuse, or whose list of models to fail, and read back what it received.
// Its lists are paged at two models, so that reading one to its end is tested. Kernel tests use it in
// process (Start); the Compose fixtures run it as the model-service container,
// which answers for the real hostnames. It is never part of the product.
package modelstub

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// Its model requests are the three Codex, Pi and Claude Code make: responses,
// Claude's messages and OpenRouter's chat completions.

// Hosts are the real service names the stand-in answers for. The Compose
// overlay aliases each of them to the model-service container.
var Hosts = []string{"api.openai.com", "chatgpt.com", "auth.openai.com", "api.anthropic.com", "openrouter.ai"}

// Lists is what each service lists unless Offer replaces it. Each holds models
// no product would pick by itself, to show a list is not filtered.
var Lists = map[string][]string{
	"api.openai.com":    {"gpt-6.3-astra", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna", "fixture-embedding"},
	"chatgpt.com":       {"gpt-6.3-astra", "gpt-6-sol", "gpt-6-luna", "fixture-hidden"},
	"api.anthropic.com": {"claude-fixture-opus", "claude-fixture-sonnet", "claude-fixture-haiku"},
	"openrouter.ai":     {"fixture/alpha", "fixture/beta:free", "fixture/gamma", "~fixture/latest", "fixture/embedding"},
}

const pageSize = 2

// Request is one call the stand-in received. Only fixture credentials ever
// reach it, so they are recorded unchanged.
type Request struct {
	Method     string      `json:"method"`
	Host       string      `json:"host"`
	Path       string      `json:"path"`
	Query      string      `json:"query"`
	Credential string      `json:"credential"`
	Header     http.Header `json:"header"`
	Body       string      `json:"body"`
	Accepted   bool        `json:"accepted"`
}

type Stub struct {
	mu       sync.Mutex
	refused  map[string]string
	unlisted map[string]string
	offered  []string
	requests []Request
	held     string
	release  chan struct{}
	waiting  int
}

func New() *Stub { return &Stub{refused: map[string]string{}, unlisted: map[string]string{}} }

// Refuse makes every later request carrying credential fail with reason.
func (s *Stub) Refuse(credential, reason string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.refused[credential] = reason
}

// Unlist makes every later request for a list of models carrying credential
// fail with reason, while the credential itself stays good.
func (s *Stub) Unlist(credential, reason string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.unlisted[credential] = reason
}

// Accept undoes Refuse and Unlist. A credential that was never refused is
// accepted.
func (s *Stub) Accept(credential string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.refused, credential)
	delete(s.unlisted, credential)
}

func (s *Stub) Requests() []Request {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.requests)
}

// Offer sets the models every service lists, in place of Lists.
func (s *Stub) Offer(models ...string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.offered = models
}

// Hold records but does not answer requests whose path ends in suffix until
// Release, so a test can act while an operation waits for its model.
func (s *Stub) Hold(suffix string) {
	s.Release()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.held, s.release = suffix, make(chan struct{})
}

// Waiting is the number of requests currently held.
func (s *Stub) Waiting() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.waiting
}

func (s *Stub) Release() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.release != nil {
		close(s.release)
	}
	s.held, s.release = "", nil
}

// Reset releases held requests and forgets refusals and recordings.
func (s *Stub) Reset() {
	s.Release()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.refused, s.unlisted, s.requests, s.offered = map[string]string{}, map[string]string{}, nil, nil
}

// ServeHTTP is the model service itself.
func (s *Stub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// Claude Code compresses its request to Claude, so it is recorded and
	// answered as what it says.
	var sent io.Reader = r.Body
	if r.Header.Get("Content-Encoding") == "gzip" {
		unzipped, err := gzip.NewReader(r.Body)
		if err != nil {
			http.Error(w, "unreadable request", http.StatusBadRequest)
			return
		}
		sent = unzipped
	}
	body, err := io.ReadAll(io.LimitReader(sent, 8<<20))
	if err != nil {
		http.Error(w, "unreadable request", http.StatusBadRequest)
		return
	}
	credential, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	// Claude also takes a key in its own header.
	if credential == "" {
		credential = r.Header.Get("X-Api-Key")
	}

	host := r.Host
	if name, _, err := net.SplitHostPort(host); err == nil {
		host = name
	}
	// OpenRouter's list of models is public: it says nothing about a key.
	public := host == "openrouter.ai" && r.URL.Path == "/api/v1/models"
	listing := r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/models")

	s.mu.Lock()
	reason, refused := s.refused[credential]
	if credential == "" {
		reason, refused = "missing credential", true
	}
	refused = refused && !public
	unlisted, failing := s.unlisted[credential]
	s.requests = append(s.requests, Request{Method: r.Method, Host: r.Host, Path: r.URL.Path, Query: r.URL.RawQuery, Credential: credential, Header: r.Header.Clone(), Body: string(body), Accepted: !refused})
	release := s.release
	offered := s.offered
	if offered == nil {
		offered = Lists[host]
	}
	if release != nil && strings.HasSuffix(r.URL.Path, s.held) {
		s.waiting++
		s.mu.Unlock()
		select {
		case <-release:
		case <-r.Context().Done():
		}
		s.mu.Lock()
		s.waiting--
	}
	s.mu.Unlock()

	switch {
	case refused:
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": map[string]string{"message": reason, "type": "invalid_request_error", "code": "invalid_api_key"}})
	case listing && host == "api.anthropic.com" && r.Header.Get("Anthropic-Version") == "":
		writeJSON(w, http.StatusBadRequest, map[string]any{"type": "error", "error": map[string]string{"type": "invalid_request_error", "message": "anthropic-version: header is required"}})
	case listing && failing:
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": map[string]string{"message": unlisted}})
	case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/responses") && r.Header.Get("Upgrade") != "":
		// Codex tries a websocket first; this answer makes it use HTTPS at once.
		writeJSON(w, http.StatusUpgradeRequired, map[string]string{"error": "the model service stand-in has no websocket endpoint"})
	case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/wham/accounts/check"):
		// With a ChatGPT sign-in, Codex first asks where its account is served.
		writeJSON(w, http.StatusOK, map[string]any{"accounts": []any{map[string]string{"id": r.Header.Get("Chatgpt-Account-Id"), "workspace_backend_origin": "https://chatgpt.com", "account_routing_override": "NO_CONSTRAINT"}}})
	case host == "openrouter.ai" && r.Method == http.MethodGet && r.URL.Path == "/api/v1/key":
		writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"label": "fixture key", "limit": nil}})
	case listing && strings.HasSuffix(r.URL.Path, "/codex/models"):
		listed := []any{}
		for _, id := range offered {
			listed = append(listed, map[string]string{"slug": id})
		}
		writeJSON(w, http.StatusOK, map[string]any{"models": listed})
	case listing && host == "openrouter.ai":
		from, _ := strconv.Atoi(r.URL.Query().Get("offset"))
		from = min(max(from, 0), len(offered))
		to := min(from+pageSize, len(offered))
		var next any
		if to < len(offered) {
			next = "/api/v1/models?offset=" + strconv.Itoa(to)
		}
		writeJSON(w, http.StatusOK, map[string]any{"data": entries(offered[from:to]), "total_count": len(offered), "links": map[string]any{"next": next}})
	case listing:
		// OpenAI pages with after, Claude with after_id.
		after := r.URL.Query().Get("after")
		if host == "api.anthropic.com" {
			after = r.URL.Query().Get("after_id")
		}
		from := 0
		if after != "" {
			from = slices.Index(offered, after) + 1
		}
		to := min(from+pageSize, len(offered))
		page := map[string]any{"object": "list", "data": entries(offered[from:to]), "has_more": to < len(offered)}
		if to > from {
			page["first_id"], page["last_id"] = offered[from], offered[to-1]
		}
		writeJSON(w, http.StatusOK, page)
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/responses"):
		// A compressed body cannot be read for "stream", so ask what is accepted.
		respond(w, body, strings.Contains(r.Header.Get("Accept"), "text/event-stream"))
	case r.Method == http.MethodPost && host == "api.anthropic.com" && r.URL.Path == "/v1/messages":
		message(w, body)
	case r.Method == http.MethodPost && host == "openrouter.ai" && r.URL.Path == "/api/v1/chat/completions":
		complete(w, body)
	default:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "the model service stand-in has no such endpoint"})
	}
}

func entries(ids []string) []any {
	listed := []any{}
	for _, id := range ids {
		listed = append(listed, map[string]string{"id": id, "object": "model"})
	}
	return listed
}

func respond(w http.ResponseWriter, body []byte, stream bool) {
	var in struct {
		Stream bool `json:"stream"`
	}
	_ = json.NewDecoder(bytes.NewReader(body)).Decode(&in)
	content := []any{map[string]any{"type": "output_text", "text": "ok", "annotations": []any{}}}
	message := map[string]any{"id": "msg_stub", "type": "message", "role": "assistant", "status": "completed", "content": content}
	done := map[string]any{"id": "resp_stub", "object": "response", "status": "completed", "model": "stub-model", "output": []any{message},
		"usage": map[string]any{"input_tokens": 1, "output_tokens": 1, "total_tokens": 2}}
	if !in.Stream && !stream {
		writeJSON(w, http.StatusOK, done)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	for _, event := range []map[string]any{
		{"type": "response.created", "response": map[string]any{"id": "resp_stub", "status": "in_progress"}},
		{"type": "response.output_item.done", "output_index": 0, "item": message},
		{"type": "response.completed", "response": done},
	} {
		encoded, _ := json.Marshal(event)
		_, _ = io.WriteString(w, "event: "+event["type"].(string)+"\ndata: "+string(encoded)+"\n\n")
	}
}

// streamed reports whether a request body asks for server-sent events.
func streamed(body []byte) bool {
	var in struct {
		Stream bool `json:"stream"`
	}
	_ = json.NewDecoder(bytes.NewReader(body)).Decode(&in)
	return in.Stream
}

// message answers Claude's messages request with "ok".
func message(w http.ResponseWriter, body []byte) {
	reply := map[string]any{"id": "msg_stub", "type": "message", "role": "assistant", "model": "stub-model", "stop_reason": "end_turn",
		"content": []any{map[string]string{"type": "text", "text": "ok"}}, "usage": map[string]int{"input_tokens": 1, "output_tokens": 1}}
	if !streamed(body) {
		writeJSON(w, http.StatusOK, reply)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	for _, event := range []map[string]any{
		{"type": "message_start", "message": map[string]any{"id": "msg_stub", "type": "message", "role": "assistant", "model": "stub-model", "content": []any{}, "usage": map[string]int{"input_tokens": 1, "output_tokens": 0}}},
		{"type": "content_block_start", "index": 0, "content_block": map[string]string{"type": "text", "text": ""}},
		{"type": "content_block_delta", "index": 0, "delta": map[string]string{"type": "text_delta", "text": "ok"}},
		{"type": "content_block_stop", "index": 0},
		{"type": "message_delta", "delta": map[string]string{"stop_reason": "end_turn"}, "usage": map[string]int{"output_tokens": 1}},
		{"type": "message_stop"},
	} {
		encoded, _ := json.Marshal(event)
		_, _ = io.WriteString(w, "event: "+event["type"].(string)+"\ndata: "+string(encoded)+"\n\n")
	}
}

// complete answers OpenRouter's chat completions request with "ok".
func complete(w http.ResponseWriter, body []byte) {
	if !streamed(body) {
		writeJSON(w, http.StatusOK, map[string]any{"id": "chat_stub", "object": "chat.completion", "model": "stub-model",
			"choices": []any{map[string]any{"index": 0, "finish_reason": "stop", "message": map[string]string{"role": "assistant", "content": "ok"}}}})
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	for _, choice := range []map[string]any{
		{"index": 0, "delta": map[string]string{"role": "assistant", "content": "ok"}},
		{"index": 0, "delta": map[string]string{}, "finish_reason": "stop"},
	} {
		encoded, _ := json.Marshal(map[string]any{"id": "chat_stub", "object": "chat.completion.chunk", "model": "stub-model", "choices": []any{choice}})
		_, _ = io.WriteString(w, "data: "+string(encoded)+"\n\n")
	}
	_, _ = io.WriteString(w, "data: [DONE]\n\n")
}

// Control is the plain HTTP surface shell and browser tests use.
func (s *Stub) Control() http.Handler {
	mux := http.NewServeMux()
	input := func(r *http.Request) (in struct{ Credential, Reason, Path string }, ok bool) {
		return in, json.NewDecoder(r.Body).Decode(&in) == nil
	}
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	mux.HandleFunc("GET /requests", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"requests": append([]Request{}, s.Requests()...), "waiting": s.Waiting()})
	})
	mux.HandleFunc("POST /refuse", func(w http.ResponseWriter, r *http.Request) {
		in, ok := input(r)
		if !ok || in.Credential == "" || in.Reason == "" {
			http.Error(w, "credential and reason are required", http.StatusBadRequest)
			return
		}
		s.Refuse(in.Credential, in.Reason)
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /unlist", func(w http.ResponseWriter, r *http.Request) {
		in, ok := input(r)
		if !ok || in.Credential == "" || in.Reason == "" {
			http.Error(w, "credential and reason are required", http.StatusBadRequest)
			return
		}
		s.Unlist(in.Credential, in.Reason)
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /accept", func(w http.ResponseWriter, r *http.Request) {
		in, ok := input(r)
		if !ok || in.Credential == "" {
			http.Error(w, "credential is required", http.StatusBadRequest)
			return
		}
		s.Accept(in.Credential)
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /hold", func(w http.ResponseWriter, r *http.Request) {
		in, ok := input(r)
		if !ok || in.Path == "" {
			http.Error(w, "path is required", http.StatusBadRequest)
			return
		}
		s.Hold(in.Path)
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /release", func(w http.ResponseWriter, _ *http.Request) { s.Release(); w.WriteHeader(http.StatusNoContent) })
	mux.HandleFunc("POST /reset", func(w http.ResponseWriter, _ *http.Request) { s.Reset(); w.WriteHeader(http.StatusNoContent) })
	return mux
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

// Certificate issues a throwaway CA and a server certificate for Hosts and any
// other names a fixture answers for. The CA private key is discarded; the PEM
// returned is what a fixture must trust.
func Certificate(also ...string) (tls.Certificate, []byte, error) {
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	from, until := time.Now().Add(-time.Hour), time.Now().Add(7*24*time.Hour)
	ca := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "Clawrium test model service CA"}, NotBefore: from, NotAfter: until, IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	caDER, err := x509.CreateCertificate(rand.Reader, ca, ca, &caKey.PublicKey, caKey)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	leaf := &x509.Certificate{SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: Hosts[0]}, DNSNames: append(slices.Clone(Hosts), also...), NotBefore: from, NotAfter: until, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	leafDER, err := x509.CreateCertificate(rand.Reader, leaf, ca, &leafKey.PublicKey, caKey)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	return tls.Certificate{Certificate: [][]byte{leafDER, caDER}, PrivateKey: leafKey}, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER}), nil
}

// Server is a stand-in running inside a Go test.
type Server struct {
	*Stub
	client *http.Client
}

// Client sends a request for any hostname, the real ones included, to this
// stand-in. Give it to the code under test; it cannot reach the network.
func (s *Server) Client() *http.Client { return s.client }

func Start(t testing.TB) *Server {
	t.Helper()
	certificate, ca, err := Certificate()
	if err != nil {
		t.Fatal(err)
	}
	listener, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS12})
	if err != nil {
		t.Fatal(err)
	}
	stub := New()
	server := &http.Server{Handler: stub, ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = server.Serve(listener) }()
	roots := x509.NewCertPool()
	roots.AppendCertsFromPEM(ca)
	transport := &http.Transport{
		TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12},
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, listener.Addr().String())
		},
	}
	t.Cleanup(func() {
		stub.Release()
		transport.CloseIdleConnections()
		_ = server.Close()
	})
	return &Server{stub, &http.Client{Transport: transport, Timeout: 30 * time.Second}}
}
