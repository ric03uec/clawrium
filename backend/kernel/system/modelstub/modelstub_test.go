package modelstub

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func call(t *testing.T, s *Server, method, url, credential, body string) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if credential != "" {
		req.Header.Set("Authorization", "Bearer "+credential)
	}
	res, err := s.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	out, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, string(out)
}

func TestRefusesOnRequestAndRecordsWhatItReceived(t *testing.T) {
	s := Start(t)
	const url = "https://api.openai.com/v1/models"
	if status, _ := call(t, s, "GET", url, "fixture-key", ""); status != 200 {
		t.Fatalf("accepted credential: %d", status)
	}
	s.Refuse("fixture-key", "key was revoked")
	if status, body := call(t, s, "GET", url, "fixture-key", ""); status != 401 || !strings.Contains(body, "key was revoked") {
		t.Fatalf("refused credential: %d %s", status, body)
	}
	s.Accept("fixture-key")
	if status, _ := call(t, s, "GET", url, "fixture-key", ""); status != 200 {
		t.Fatalf("accepted again: %d", status)
	}
	if status, _ := call(t, s, "GET", url, "", ""); status != 401 {
		t.Fatalf("no credential: %d", status)
	}
	got := s.Requests()
	if len(got) != 4 || got[0].Credential != "fixture-key" || got[0].Host != "api.openai.com" || got[0].Path != "/v1/models" || !got[0].Accepted || got[1].Accepted {
		t.Fatalf("recorded %+v", got)
	}
	s.Reset()
	if len(s.Requests()) != 0 {
		t.Fatal("reset kept recordings")
	}
}

func TestAnswersModelRequestsForEveryRealHost(t *testing.T) {
	s := Start(t)
	for _, host := range Hosts {
		status, body := call(t, s, "POST", "https://"+host+"/v1/responses", "fixture-token", `{"model":"stub-model","stream":true}`)
		if status != 200 || !strings.Contains(body, "event: response.completed") {
			t.Fatalf("%s: %d %s", host, status, body)
		}
	}
	status, body := call(t, s, "POST", "https://api.openai.com/v1/responses", "fixture-token", `{"input":"hello"}`)
	if status != 200 || !strings.Contains(body, `"status":"completed"`) {
		t.Fatalf("plain response: %d %s", status, body)
	}
	if got := s.Requests(); got[len(got)-1].Body != `{"input":"hello"}` {
		t.Fatalf("body %q", got[len(got)-1].Body)
	}
}

func TestAnswersTheRequestsPiMakesOfClaudeAndOpenRouter(t *testing.T) {
	s := Start(t)
	s.Refuse("refused-key", "turned away")
	for url, want := range map[string]string{
		"https://api.anthropic.com/v1/messages?beta=true": "event: message_stop",
		"https://openrouter.ai/api/v1/chat/completions":   "data: [DONE]",
	} {
		status, body := call(t, s, "POST", url, "fixture-token", `{"model":"stub-model","stream":true}`)
		if status != 200 || !strings.Contains(body, want) || !strings.Contains(body, `ok`) {
			t.Fatalf("%s: %d %s", url, status, body)
		}
		if status, body = call(t, s, "POST", url, "refused-key", `{"stream":true}`); status != 401 || !strings.Contains(body, "turned away") {
			t.Fatalf("%s refused: %d %s", url, status, body)
		}
	}
	// Claude also takes the key in its own header.
	request, err := http.NewRequest("POST", "https://api.anthropic.com/v1/messages", strings.NewReader(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("X-Api-Key", "header-key")
	response, err := s.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if got := s.Requests(); response.StatusCode != 200 || got[len(got)-1].Credential != "header-key" {
		t.Fatalf("x-api-key: %d %+v", response.StatusCode, got[len(got)-1])
	}
}

func TestReadsTheCompressedRequestClaudeCodeSends(t *testing.T) {
	s := Start(t)
	var sent bytes.Buffer
	compressed := gzip.NewWriter(&sent)
	if _, err := compressed.Write([]byte(`{"model":"stub-model","stream":true}`)); err != nil || compressed.Close() != nil {
		t.Fatal(err)
	}
	request, err := http.NewRequest("POST", "https://api.anthropic.com/v1/messages?beta=true", &sent)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("X-Api-Key", "header-key")
	request.Header.Set("Content-Encoding", "gzip")
	response, err := s.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if got := s.Requests(); err != nil || !strings.Contains(string(body), "event: message_stop") || got[0].Body != `{"model":"stub-model","stream":true}` {
		t.Fatalf("%v %d %s %+v", err, response.StatusCode, body, got)
	}
}

func TestListsArePagedAsEachServiceDoesAndCanFail(t *testing.T) {
	s := Start(t)
	get := func(url string) (int, string) {
		t.Helper()
		req, err := http.NewRequest("GET", url, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer fixture-key")
		req.Header.Set("Anthropic-Version", "2026-10-21")
		res, err := s.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		out, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		return res.StatusCode, string(out)
	}
	for url, want := range map[string]string{
		"https://api.openai.com/v1/models":                                    `"has_more":true,"last_id":"gpt-6.1-sol"`,
		"https://api.openai.com/v1/models?after=gpt-6-luna":                   `"has_more":false,"last_id":"fixture-embedding"`,
		"https://api.anthropic.com/v1/models?after_id=claude-fixture-sonnet":  `"has_more":false,"last_id":"claude-fixture-haiku"`,
		"https://openrouter.ai/api/v1/models":                                 `"next":"/api/v1/models?offset=2"`,
		"https://openrouter.ai/api/v1/models?offset=4":                        `"next":null`,
		"https://chatgpt.com/backend-api/codex/models?client_version=0.180.0": `{"slug":"fixture-hidden"}`,
		"https://openrouter.ai/api/v1/key":                                    `"label":"fixture key"`,
	} {
		if status, body := get(url); status != 200 || !strings.Contains(body, want) {
			t.Errorf("%s = %d %s, want %s", url, status, body, want)
		}
	}
	// A list that cannot be fetched leaves the key itself good.
	s.Unlist("fixture-key", "the list is out")
	if status, body := get("https://openrouter.ai/api/v1/models"); status != 503 || !strings.Contains(body, "the list is out") {
		t.Fatalf("unlisted = %d %s", status, body)
	}
	if status, _ := get("https://openrouter.ai/api/v1/key"); status != 200 {
		t.Fatalf("key check of an unlisted credential = %d", status)
	}
	// OpenRouter's list is public, so only its key check refuses a key.
	s.Accept("fixture-key")
	s.Refuse("fixture-key", "revoked")
	if status, _ := get("https://openrouter.ai/api/v1/models"); status != 200 {
		t.Fatalf("public list = %d", status)
	}
	if status, _ := get("https://openrouter.ai/api/v1/key"); status != 401 {
		t.Fatalf("refused key = %d", status)
	}
}

func TestControlSurfaceHoldsAndRefuses(t *testing.T) {
	s := Start(t)
	control := httptest.NewServer(s.Control())
	defer control.Close()
	post := func(path, body string) {
		t.Helper()
		res, err := http.Post(control.URL+path, "application/json", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != http.StatusNoContent {
			t.Fatalf("%s: %d", path, res.StatusCode)
		}
	}
	state := func() (out struct {
		Requests []Request
		Waiting  int
	}) {
		t.Helper()
		res, err := http.Get(control.URL + "/requests")
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if err = json.NewDecoder(res.Body).Decode(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	post("/refuse", `{"credential":"fixture-key","reason":"no quota"}`)
	post("/hold", `{"path":"/responses"}`)
	done := make(chan int, 1)
	go func() {
		status, _ := call(t, s, "POST", "https://api.openai.com/v1/responses", "fixture-key", "{}")
		done <- status
	}()
	deadline := time.Now().Add(5 * time.Second)
	for state().Waiting != 1 {
		if time.Now().After(deadline) {
			t.Fatal("request was not held")
		}
		time.Sleep(10 * time.Millisecond)
	}
	select {
	case <-done:
		t.Fatal("held request was answered")
	default:
	}
	post("/release", "")
	if status := <-done; status != 401 {
		t.Fatalf("status %d", status)
	}
	post("/accept", `{"credential":"fixture-key"}`)
	post("/reset", "")
	if len(state().Requests) != 0 {
		t.Fatal("reset kept recordings")
	}
}
