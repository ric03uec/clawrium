// clawctl is the self-contained terminal client for a Clawrium kernel.
package clawctl

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/ric03uec/clawrium/backend/client/system/config"
	"github.com/ric03uec/clawrium/backend/system/version"
	"golang.org/x/term"
)

const timeout = 5 * time.Second

type client struct {
	base, token string
	http        *http.Client
}
type health struct {
	Status   string `json:"status"`
	Version  string `json:"version"`
	Database string `json:"database"`
}

func validHealth(h health) bool {
	return h.Status == "healthy" && h.Version != "" && h.Database != ""
}

func validSession(res *http.Response) bool {
	var body struct {
		Status string `json:"status"`
	}
	return json.NewDecoder(io.LimitReader(res.Body, 8192)).Decode(&body) == nil && body.Status == "signed in"
}

func usage(w io.Writer) {
	fmt.Fprint(w, `Usage: clawctl <command>

Commands:
  server set <URL> [--ca-file PEM] select the Clawrium server
  sign-in [--password-stdin]  sign in as the sole admin (username is admin)
  sign-out               revoke this local session
  status                 show server, versions, session, and database state
  password change [--password-stdin]  change the admin password
  host enroll <name> ubuntu/x86_64  enroll an explicit test host
  host initialize <name>             run the fixed initialize workflow and follow it
  host logs <name>                   read that host's operation log
  hosts|providers|agents unavailable in this release
  version

Setup commands, help, and version are usable before sign-in. Status prints
diagnostics before sign-in but exits nonzero with a sign-in hint.
Passwords are prompted without echo on a terminal; --password-stdin reads secret lines and never accepts passwords as arguments.
`)
}
func fail(format string, a ...any) { fmt.Fprintf(os.Stderr, "clawctl: "+format+"\n", a...); os.Exit(1) }

// normalizeServerURL is the sole server-selection policy.  A base URL is not
// a request URL: paths, queries, fragments, and userinfo would make endpoint
// construction ambiguous or risk credential routing to an unexpected origin.
func normalizeServerURL(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return "", errors.New("server URL must be an http(s) URL without credentials, path, query, or fragment")
	}
	u.Path = ""
	return u.String(), nil
}
func newClient(s config.State) (*client, error) {
	if s.Server == "" {
		return nil, errors.New("no server selected; run 'clawctl server set http://127.0.0.1:8080'")
	}
	base, err := normalizeServerURL(s.Server)
	if err != nil {
		return nil, fmt.Errorf("configured server URL is invalid: %w", err)
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	if s.CAFile != "" {
		pem, err := os.ReadFile(s.CAFile)
		if err != nil {
			return nil, fmt.Errorf("read private CA file: %w", err)
		}
		roots := x509.NewCertPool()
		if !roots.AppendCertsFromPEM(pem) {
			return nil, errors.New("private CA file contains no certificate")
		}
		transport.TLSClientConfig = &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}
	}
	return &client{base, s.Token, &http.Client{Timeout: timeout, Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}

func privateCA(path string) (string, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", fmt.Errorf("resolve private CA file: %w", err)
	}
	pem, err := os.ReadFile(abs)
	if err != nil {
		return "", fmt.Errorf("read private CA file: %w", err)
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(pem) {
		return "", errors.New("private CA file contains no certificate")
	}
	return abs, nil
}
func (c *client) request(ctx context.Context, method, path string, body any, auth bool) (*http.Response, error) {
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, r)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if auth && c.token != "" {
		req.Header.Set("Cookie", "clawrium_session="+c.token)
	}
	return c.http.Do(req)
}
func message(res *http.Response) string {
	defer res.Body.Close()
	var v struct {
		Error string `json:"error"`
	}
	_ = json.NewDecoder(io.LimitReader(res.Body, 8192)).Decode(&v)
	if v.Error != "" {
		return v.Error
	}
	return res.Status
}
func mustReach(c *client, method, path string, body any, auth bool) *http.Response {
	res, err := c.request(context.Background(), method, path, body, auth)
	if err != nil {
		fail("server %s is unreachable within %s: %v", c.base, timeout, err)
	}
	return res
}
func password(label string, stdin bool) string {
	if stdin {
		b, err := io.ReadAll(io.LimitReader(os.Stdin, 2048))
		if err != nil {
			fail("read password: %v", err)
		}
		return strings.TrimSuffix(strings.TrimSuffix(string(b), "\n"), "\r")
	}
	if !term.IsTerminal(int(os.Stdin.Fd())) {
		fail("%s requires a terminal or --password-stdin", label)
	}
	fmt.Fprint(os.Stderr, label+": ")
	b, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Fprintln(os.Stderr)
	if err != nil {
		fail("read password: %v", err)
	}
	return string(b)
}
func twoPasswords(stdin bool) (string, string) {
	if stdin {
		b, err := io.ReadAll(io.LimitReader(os.Stdin, 4096))
		if err != nil {
			fail("read passwords: %v", err)
		}
		lines := strings.Split(strings.TrimSuffix(string(b), "\n"), "\n")
		if len(lines) != 2 {
			fail("--password-stdin for password change requires current and new passwords on two lines")
		}
		return strings.TrimSuffix(lines[0], "\r"), strings.TrimSuffix(lines[1], "\r")
	}
	return password("Current password", false), password("New password", false)
}
func compatible(client, server string) bool {
	var ay, am, ap, by, bm, bp int
	if _, err := fmt.Sscanf(client, "%d.%d.%d", &ay, &am, &ap); err != nil || fmt.Sprintf("%d.%d.%d", ay, am, ap) != client {
		return false
	}
	if _, err := fmt.Sscanf(server, "%d.%d.%d", &by, &bm, &bp); err != nil || fmt.Sprintf("%d.%d.%d", by, bm, bp) != server {
		return false
	}
	return ay == by && am == bm
}
func Run() {
	args := os.Args[1:]
	if len(args) == 0 || args[0] == "--help" || args[0] == "help" {
		usage(os.Stdout)
		return
	}
	if args[0] == "version" {
		fmt.Println(version.Release)
		return
	}
	if args[0] == "hosts" || args[0] == "providers" || args[0] == "agents" {
		fmt.Fprintf(os.Stderr, "clawctl: %s is not available in %s\n", args[0], version.Release)
		os.Exit(1)
	}
	if len(args) >= 3 && args[0] == "server" && args[1] == "set" {
		base, err := normalizeServerURL(args[2])
		if err != nil {
			fail("%v", err)
		}
		s, err := config.Load()
		if err != nil {
			fail("config: %v", err)
		}
		s.Server = base
		s.Token = ""
		s.CAFile = ""
		if len(args) == 5 && args[3] == "--ca-file" && args[4] != "" {
			if !strings.HasPrefix(base, "https://") {
				fail("--ca-file requires an https server URL")
			}
			ca, caErr := privateCA(args[4])
			if caErr != nil {
				fail("%v", caErr)
			}
			s.CAFile = ca
		} else if len(args) != 3 {
			usage(os.Stderr)
			os.Exit(2)
		}
		if err := config.Save(s); err != nil {
			fail("save config: %v", err)
		}
		fmt.Println("server selected:", s.Server)
		return
	}
	s, err := config.Load()
	if err != nil {
		fail("config: %v", err)
	}
	c, err := newClient(s)
	if err != nil {
		fail("%v", err)
	}
	if args[0] == "sign-in" {
		stdin := len(args) == 2 && args[1] == "--password-stdin"
		if len(args) > 1 && !stdin {
			usage(os.Stderr)
			os.Exit(2)
		}
		p := password("Admin password", stdin)
		res := mustReach(c, http.MethodPost, "/api/auth/sign-in", map[string]string{"username": "admin", "password": p}, false)
		if res.StatusCode != 200 {
			fail("sign-in failed: %s", message(res))
		}
		newToken := ""
		for _, v := range res.Cookies() {
			if v.Name == "clawrium_session" {
				newToken = v.Value
			}
		}
		res.Body.Close()
		if newToken == "" {
			fail("sign-in failed: server did not issue a session")
		}
		s.Token = newToken
		if err := config.Save(s); err != nil {
			fail("save session: %v", err)
		}
		fmt.Println("signed in")
		return
	}
	if args[0] == "status" {
		hres := mustReach(c, http.MethodGet, "/healthz", nil, false)
		if hres.StatusCode != http.StatusOK {
			fail("health check failed: %s", message(hres))
		}
		var h health
		err := json.NewDecoder(hres.Body).Decode(&h)
		hres.Body.Close()
		if err != nil {
			fail("read health: %v", err)
		}
		if !validHealth(h) {
			fail("health check returned a malformed response")
		}
		session := "signed out"
		if s.Token != "" {
			r := mustReach(c, http.MethodGet, "/api/auth/session", nil, true)
			if r.StatusCode == 200 {
				if !validSession(r) {
					r.Body.Close()
					fail("session check returned a malformed response")
				}
				session = "signed in"
			} else if r.StatusCode == 401 {
				s.Token = ""
				if err := config.Save(s); err != nil {
					fail("clear invalid session: %v", err)
				}
			} else {
				fail("session check failed: %s", message(r))
			}
			r.Body.Close()
		}
		fmt.Printf("Server: %s\nClient version: %s\nServer version: %s\nSession: %s\nDatabase: %s\n", s.Server, version.Release, h.Version, session, h.Database)
		if !compatible(version.Release, h.Version) {
			fmt.Fprintf(os.Stderr, "warning: client %s may be incompatible with server %s\n", version.Release, h.Version)
		}
		if session != "signed in" {
			fmt.Fprintln(os.Stderr, "clawctl: not signed in; run 'clawctl sign-in'")
			os.Exit(1)
		}
		return
	}
	if s.Token == "" {
		fail("not signed in; run 'clawctl sign-in' after selecting a server")
	}
	if len(args) == 4 && args[0] == "host" && args[1] == "enroll" && args[3] == "ubuntu/x86_64" {
		r := mustReach(c, http.MethodPost, "/api/hosts/enroll", map[string]string{"id": args[2], "platform": args[3]}, true)
		if r.StatusCode != http.StatusCreated {
			fail("host enrollment failed: %s", message(r))
		}
		r.Body.Close()
		fmt.Println("host enrolled:", args[2])
		return
	}
	if len(args) == 3 && args[0] == "host" && args[1] == "logs" {
		r := mustReach(c, http.MethodGet, "/api/hosts/"+args[2]+"/logs", nil, true)
		if r.StatusCode != http.StatusOK {
			fail("host logs failed: %s", message(r))
		}
		var v struct {
			ID         string `json:"id"`
			Operations []struct {
				ID         string    `json:"id"`
				Type       string    `json:"type"`
				Status     string    `json:"status"`
				StartedAt  time.Time `json:"started_at"`
				DurationMS int64     `json:"duration_ms"`
				Lines      []string  `json:"lines"`
			} `json:"operations"`
		}
		if err := json.NewDecoder(r.Body).Decode(&v); err != nil {
			r.Body.Close()
			fail("read host logs: %v", err)
		}
		r.Body.Close()
		for _, o := range v.Operations {
			fmt.Printf("%s %s %s %s %dms\n", o.ID, o.Type, o.Status, o.StartedAt.Format(time.RFC3339), o.DurationMS)
			for _, line := range o.Lines {
				fmt.Println(line)
			}
		}
		return
	}
	if len(args) == 2 && args[0] == "host" && args[1] == "get" {
		r := mustReach(c, http.MethodGet, "/api/hosts", nil, true)
		if r.StatusCode != http.StatusOK {
			fail("host get failed: %s", message(r))
		}
		var v struct {
			Hosts []struct {
				ID       string `json:"id"`
				Platform string `json:"platform"`
			} `json:"hosts"`
		}
		if err := json.NewDecoder(r.Body).Decode(&v); err != nil {
			r.Body.Close()
			fail("read hosts: %v", err)
		}
		r.Body.Close()
		for _, h := range v.Hosts {
			fmt.Printf("%s %s\n", h.ID, h.Platform)
		}
		return
	}
	if len(args) == 3 && args[0] == "host" && args[1] == "initialize" {
		r := mustReach(c, http.MethodPost, "/api/hosts/"+args[2]+"/operations", nil, true)
		if r.StatusCode != http.StatusAccepted {
			fail("initialize failed: %s", message(r))
		}
		var o struct {
			ID string `json:"id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&o); err != nil {
			r.Body.Close()
			fail("read initialize response: %v", err)
		}
		r.Body.Close()
		follow := *c.http
		follow.Timeout = 0
		req, err := http.NewRequest(http.MethodGet, c.base+"/api/hosts/"+args[2]+"/logs/"+o.ID+"/follow", nil)
		if err == nil {
			req.Header.Set("Cookie", "clawrium_session="+c.token)
		}
		stream, err := follow.Do(req)
		if err != nil {
			fail("follow initialize: %v", err)
		}
		if stream.StatusCode != http.StatusOK {
			fail("follow initialize: %s", message(stream))
		}
		defer stream.Body.Close()
		scanner := bufio.NewScanner(stream.Body)
		scanner.Buffer(make([]byte, 1024), 65536)
		complete := false
		succeeded := false
		event := "message"
		for scanner.Scan() {
			line := scanner.Text()
			if strings.HasPrefix(line, "event: ") {
				event = strings.TrimPrefix(line, "event: ")
				continue
			}
			if strings.HasPrefix(line, "data: ") {
				payload := strings.TrimPrefix(line, "data: ")
				if event == "complete" {
					var v struct {
						Status string `json:"status"`
					}
					_ = json.Unmarshal([]byte(payload), &v)
					complete = true
					succeeded = v.Status == "succeeded"
				} else {
					var v struct {
						Line string `json:"line"`
					}
					if json.Unmarshal([]byte(payload), &v) == nil {
						fmt.Println(v.Line)
					}
				}
				event = "message"
			}
		}
		if err := scanner.Err(); err != nil {
			fail("follow initialize: %v", err)
		}
		if !complete || !succeeded {
			fail("initialize did not succeed")
		}
		return
	}
	if args[0] == "sign-out" && len(args) == 1 {
		r := mustReach(c, http.MethodPost, "/api/auth/logout", nil, true)
		if r.StatusCode == 401 {
			fail("session is invalid or expired; run 'clawctl sign-in'")
		}
		if r.StatusCode != 200 {
			fail("sign-out failed: %s", message(r))
		}
		r.Body.Close()
		s.Token = ""
		if err := config.Save(s); err != nil {
			fail("clear session: %v", err)
		}
		fmt.Println("signed out")
		return
	}
	if len(args) >= 2 && args[0] == "password" && args[1] == "change" {
		stdin := len(args) == 3 && args[2] == "--password-stdin"
		if len(args) != 2 && !stdin {
			usage(os.Stderr)
			os.Exit(2)
		}
		current, next := twoPasswords(stdin)
		r := mustReach(c, http.MethodPost, "/api/auth/password", map[string]string{"current_password": current, "new_password": next}, true)
		if r.StatusCode == 401 {
			fail("password change failed: %s; run 'clawctl sign-in' if the session expired", message(r))
		}
		if r.StatusCode != 200 {
			fail("password change failed: %s", message(r))
		}
		r.Body.Close()
		fmt.Println("password changed")
		return
	}
	usage(os.Stderr)
	os.Exit(2)
}
