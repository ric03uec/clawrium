package modelstub

import (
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
	if last := s.Requests()[3]; last.Body != `{"input":"hello"}` {
		t.Fatalf("body %q", last.Body)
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
