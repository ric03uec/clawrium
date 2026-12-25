package sandboxes

// The terminal: who may open one, what it carries, and what ends it.

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ric03uec/clawrium/backend/kernel/apps/access"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"github.com/ric03uec/clawrium/backend/kernel/apps/agents"
	"github.com/ric03uec/clawrium/backend/kernel/apps/providers"
	"golang.org/x/crypto/ssh"
)

func TestTerminalNeedsASessionAndThisOrigin(t *testing.T) {
	s := &Service{}
	get := func(signedIn bool, origin string) int {
		r := httptest.NewRequest("GET", "http://clawrium.test/api/sandboxes/box/terminal?host=h", nil)
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		if signedIn {
			r = r.WithContext(access.WithSession(r.Context(), access.Session{ID: "one", Alive: func(context.Context) bool { return true }}))
		}
		w := httptest.NewRecorder()
		s.Handler(w, r)
		return w.Code
	}
	if code := get(false, "http://clawrium.test"); code != http.StatusUnauthorized {
		t.Errorf("no session = %d", code)
	}
	for _, origin := range []string{"", "null", "http://other.test", "http://clawrium.test.other.test", "file://clawrium.test"} {
		if code := get(true, origin); code != http.StatusForbidden {
			t.Errorf("origin %q = %d", origin, code)
		}
	}
	if code := get(true, "http://clawrium.test"); code != http.StatusServiceUnavailable {
		t.Errorf("own origin = %d", code)
	}
}

// shellServer is an SSH server whose "shell" echoes what it is sent, ends on
// "exit" and reports window changes and the closing of the connection.
func shellServer(t *testing.T) (client *ssh.Client, resized chan [2]uint32, closed chan struct{}) {
	t.Helper()
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	config := &ssh.ServerConfig{NoClientAuth: true}
	config.AddHostKey(signer)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	resized, closed = make(chan [2]uint32, 4), make(chan struct{})
	go func() {
		raw, err := listener.Accept()
		if err != nil {
			return
		}
		conn, channels, requests, err := ssh.NewServerConn(raw, config)
		if err != nil {
			return
		}
		go ssh.DiscardRequests(requests)
		go func() {
			_ = conn.Wait()
			close(closed)
		}()
		for offered := range channels {
			channel, asked, err := offered.Accept()
			if err != nil {
				return
			}
			go func() {
				for request := range asked {
					if request.Type == "window-change" {
						resized <- [2]uint32{binary.BigEndian.Uint32(request.Payload), binary.BigEndian.Uint32(request.Payload[4:])}
					}
					_ = request.Reply(true, nil)
				}
			}()
			go func() {
				buffer := make([]byte, 1024)
				for {
					n, err := channel.Read(buffer)
					if err != nil {
						return
					}
					if string(buffer[:n]) == "exit\r" {
						_, _ = channel.SendRequest("exit-status", false, make([]byte, 4))
						_ = channel.Close()
						return
					}
					_, _ = channel.Write(buffer[:n])
				}
			}()
		}
	}()
	client, err = ssh.Dial("tcp", listener.Addr().String(), &ssh.ClientConfig{User: "claw-test", HostKeyCallback: ssh.InsecureIgnoreHostKey()})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return client, resized, closed
}

// openShell serves one terminal and returns the browser's end of it.
func openShell(t *testing.T, watch func(context.Context) string) (*websocket.Conn, chan [2]uint32, chan struct{}, chan string) {
	t.Helper()
	client, resized, closed := shellServer(t)
	reasons := make(chan string, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		socket, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer socket.CloseNow()
		ctx, stop := context.WithCancelCause(context.Background())
		defer stop(nil)
		reason := serveTerminal(ctx, stop, socket, client, size{80, 24}, watch)
		_ = client.Close()
		reasons <- reason
		finishTerminal(socket, reason)
	}))
	t.Cleanup(server.Close)
	socket, _, err := websocket.Dial(context.Background(), server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = socket.CloseNow() })
	expect(t, socket, `{"type":"connected"}`)
	return socket, resized, closed, reasons
}

func expect(t *testing.T, socket *websocket.Conn, want string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, data, err := socket.Read(ctx)
	if err != nil || !strings.Contains(string(data), want) {
		t.Fatalf("received %q %v, want %q", data, err, want)
	}
}

func ended(t *testing.T, reasons chan string, closed chan struct{}, want string) {
	t.Helper()
	select {
	case reason := <-reasons:
		if reason != want {
			t.Fatalf("ended with %q, want %q", reason, want)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("still open, want %q", want)
	}
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("the SSH connection stayed open")
	}
}

func TestTerminalCarriesBytesResizesAndEnds(t *testing.T) {
	ctx := context.Background()
	stay := func(context.Context) string { return "" }
	socket, resized, closed, reasons := openShell(t, stay)
	if err := socket.Write(ctx, websocket.MessageBinary, []byte("hello")); err != nil {
		t.Fatal(err)
	}
	expect(t, socket, "hello")
	if err := socket.Write(ctx, websocket.MessageText, []byte(`{"type":"resize","cols":132,"rows":50}`)); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-resized:
		if got != [2]uint32{132, 50} {
			t.Fatalf("resized to %v", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("not resized")
	}
	if err := socket.Write(ctx, websocket.MessageBinary, []byte("exit\r")); err != nil {
		t.Fatal(err)
	}
	expect(t, socket, closedShell)
	ended(t, reasons, closed, closedShell)

	socket, _, closed, reasons = openShell(t, stay)
	_ = socket.Close(websocket.StatusNormalClosure, "")
	ended(t, reasons, closed, closedByClient)
}

func TestTerminalIsEndedBySignOutAndIdleness(t *testing.T) {
	idle, watch := terminalIdle, terminalWatch
	t.Cleanup(func() { terminalIdle, terminalWatch = idle, watch })
	terminalWatch = 10 * time.Millisecond
	signedOut := make(chan struct{})
	socket, _, closed, reasons := openShell(t, func(context.Context) string {
		select {
		case <-signedOut:
			return closedSignedOut
		default:
			return ""
		}
	})
	close(signedOut)
	expect(t, socket, closedSignedOut)
	ended(t, reasons, closed, closedSignedOut)

	terminalIdle = 50 * time.Millisecond
	socket, _, closed, reasons = openShell(t, func(context.Context) string { return "" })
	expect(t, socket, closedIdle)
	ended(t, reasons, closed, closedIdle)
}

func TestTerminalsAreLimitedAndEndedWithTheirSandbox(t *testing.T) {
	var all terminals
	add := func(session, sandbox string) (*openTerminal, bool) {
		ctx, stop := context.WithCancelCause(context.Background())
		terminal := &openTerminal{session: session, sandbox: sandbox, host: "h", stop: stop, done: make(chan struct{})}
		ok := all.add(terminal)
		if ok {
			go func() {
				<-ctx.Done()
				all.remove(terminal)
			}()
		}
		return terminal, ok
	}
	for i := range terminalsInAll {
		if _, ok := add(string(rune('a'+i/terminalsPerSession)), "box"); !ok {
			t.Fatalf("terminal %d refused", i)
		}
	}
	if _, ok := add("z", "box"); ok {
		t.Fatal("more than the limit opened")
	}
	all.end("box", "h")
	if _, ok := add("a", "other"); !ok || len(all.open) != 1 {
		t.Fatalf("after the sandbox ended: %d open", len(all.open))
	}
}

func TestPostgresTerminalTarget(t *testing.T) {
	dsn := os.Getenv("CLAWRIUM_SANDBOX_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("CLAWRIUM_SANDBOX_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	for _, migration := range []string{"CREATE TABLE IF NOT EXISTS hosts (id text PRIMARY KEY)", Migration(), EditMigration(), InstallMigration(), SyncMigration(), UninstallMigration(), AgentMigration(), providers.Migration(), providers.CheckMigration(), agents.Migration(), agents.RemovalMigration(), LogMigration(), TerminalMigration(), activity.Migration()} {
		if _, err = pool.Exec(ctx, migration); err != nil {
			t.Fatal(err)
		}
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	const name, id, host = "terminal-target", "terminal-target-id", "terminal-target-host"
	exec("DELETE FROM sandboxes WHERE identifier=$1", id)
	exec("INSERT INTO hosts(id) VALUES($1) ON CONFLICT DO NOTHING", host)
	exec("INSERT INTO sandboxes(name,identifier,max_install_count,user_name,key_fingerprint,private_key_ciphertext,public_key) VALUES($1,$2,1,'claw-terminal','new','new-cipher','new-public')", name, id)
	s := &Service{DB: pool}
	refused := func(state string) {
		t.Helper()
		if _, err := s.terminalTarget(ctx, name, host); !errors.Is(err, errNotInstalled) {
			t.Fatalf("%s: %v", state, err)
		}
	}
	refused("never installed")
	exec("INSERT INTO sandbox_hosts(sandbox_name,host_name,state,key_fingerprint) VALUES($1,$2,'installing','old')", name, host)
	refused("installing")
	exec("INSERT INTO sandbox_retired_keys(sandbox_identifier,private_key_ciphertext,public_key,key_fingerprint) VALUES($1,'old-cipher','old-public','old')", id)
	exec("UPDATE sandbox_hosts SET state='configured',installed_at=now() WHERE sandbox_name=$1", name)
	target, err := s.terminalTarget(ctx, id, host)
	if err != nil || target.user != "claw-terminal" || len(target.keys) != 2 || string(target.keys[0]) != "old-cipher" || string(target.keys[1]) != "new-cipher" {
		t.Fatalf("unsynced host = %+v %v", target, err)
	}
	if !s.stillInstalled(ctx, id, host) {
		t.Fatal("not installed")
	}
	record := s.recordTerminal(id, host, "terminal host")
	record(closedShell)
	var lines string
	if err := pool.QueryRow(ctx, "SELECT string_agg(l.line, '; ' ORDER BY l.sequence) FROM sandbox_operations o JOIN sandbox_operation_logs l ON l.operation_id=o.id WHERE o.sandbox_name=$1 AND o.operation_type='terminal' AND o.finished_at IS NOT NULL", name).Scan(&lines); err != nil || lines != "terminal opened; terminal closed: "+closedShell {
		t.Fatalf("history = %q %v", lines, err)
	}
	exec("INSERT INTO sandbox_operations(id,sandbox_name,host_name,operation_type,status) VALUES('terminal-target-uninstall',$1,$2,'uninstall','running')", name, host)
	if s.stillInstalled(ctx, id, host) {
		t.Fatal("installed while being uninstalled")
	}
}
