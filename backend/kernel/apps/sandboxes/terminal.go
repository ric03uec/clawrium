package sandboxes

// An interactive terminal in a sandbox. The kernel connects with the sandbox's
// own key, as the sandbox user, asks for a PTY, starts the login shell and
// carries the bytes over a WebSocket. The browser never receives a key, and
// nothing that is typed or shown is stored or logged. Only the opening and the
// closing are recorded in the host's history.
//
// Protocol: binary messages are terminal bytes in both directions. Text
// messages are JSON: {"type":"resize","cols":80,"rows":24} from the client;
// {"type":"connected"} and {"type":"closed","reason":"…"} from the server.

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5"
	"github.com/ric03uec/clawrium/backend/kernel/apps/access"
	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
	"golang.org/x/crypto/ssh"
)

const (
	terminalMessageLimit = 64 << 10
	terminalsPerSession  = 4
	terminalsInAll       = 16

	closedByClient    = "Disconnected."
	closedShell       = "The shell exited."
	closedSignedOut   = "The session was signed out or expired."
	closedUninstalled = "The sandbox is no longer installed on this host."
	closedIdle        = "Closed after 30 minutes without input."
	closedConnection  = "The connection to the host was lost."
	closedKey         = "The host did not accept the sandbox key. Sync the sandbox on this host, then reconnect."
	closedUnreachable = "Could not connect to the sandbox on this host."
)

// Variables so that tests need not wait.
var (
	terminalIdle  = 30 * time.Minute
	terminalWatch = 2 * time.Second
)

// TerminalMigration lets the host's history hold terminal sessions.
func TerminalMigration() string {
	return `ALTER TABLE sandbox_operations DROP CONSTRAINT IF EXISTS sandbox_operations_operation_type_check;
ALTER TABLE sandbox_operations ADD CONSTRAINT sandbox_operations_operation_type_check CHECK(operation_type IN ('install','sync','uninstall','terminal'));`
}

// terminals is the set of open terminals, so that they can be limited and ended.
type terminals struct {
	sync.Mutex
	open map[*openTerminal]struct{}
}

type openTerminal struct {
	session, sandbox, host string
	stop                   context.CancelCauseFunc
	done                   chan struct{}
}

func (t *terminals) add(terminal *openTerminal) bool {
	t.Lock()
	defer t.Unlock()
	mine := 0
	for other := range t.open {
		if other.session == terminal.session {
			mine++
		}
	}
	if len(t.open) >= terminalsInAll || mine >= terminalsPerSession {
		return false
	}
	if t.open == nil {
		t.open = map[*openTerminal]struct{}{}
	}
	t.open[terminal] = struct{}{}
	return true
}

func (t *terminals) remove(terminal *openTerminal) {
	t.Lock()
	delete(t.open, terminal)
	t.Unlock()
	close(terminal.done)
}

// end closes the terminals of a sandbox on a host and waits for their SSH
// connections to close, so that the account can be removed.
func (t *terminals) end(sandbox, host string) {
	t.Lock()
	var ending []*openTerminal
	for terminal := range t.open {
		if terminal.sandbox == sandbox && terminal.host == host {
			ending = append(ending, terminal)
		}
	}
	t.Unlock()
	timeout := time.After(10 * time.Second)
	for _, terminal := range ending {
		terminal.stop(errors.New(closedUninstalled))
		select {
		case <-terminal.done:
		case <-timeout:
			return
		}
	}
}

type terminalTarget struct {
	identifier, user string
	keys             [][]byte
}

var errNotInstalled = errors.New("the sandbox is not installed on this host")

// terminalTarget accepts only a sandbox that is installed on the host. The keys
// are the ones sync would use: an unsynced host still has an earlier one.
func (s *Service) terminalTarget(ctx context.Context, ref, host string) (*terminalTarget, error) {
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	var name string
	var current []byte
	var confirmed string
	target := &terminalTarget{}
	err = tx.QueryRow(ctx, `SELECT s.name,s.identifier,s.user_name,s.private_key_ciphertext,h.key_fingerprint
 FROM sandboxes s JOIN sandbox_hosts h ON h.sandbox_name=s.name
 WHERE (s.name=$1 OR s.identifier=$1) AND h.host_name=$2 AND NOT s.deleting
   AND h.installed_at IS NOT NULL AND h.state IN ('installed','configured')`, ref, host).Scan(&name, &target.identifier, &target.user, &current, &confirmed)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errNotInstalled
	}
	if err != nil {
		return nil, err
	}
	retained, err := syncCredentials(ctx, tx, target.identifier, name, host, confirmed)
	if err != nil {
		return nil, err
	}
	for _, key := range retained {
		target.keys = append(target.keys, key.encrypted)
	}
	target.keys = append(target.keys, current)
	return target, nil
}

// stillInstalled is false once an uninstall starts or the association is gone.
func (s *Service) stillInstalled(ctx context.Context, identifier, host string) bool {
	var there bool
	err := s.DB.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM sandbox_hosts h JOIN sandboxes s ON s.name=h.sandbox_name
 WHERE s.identifier=$1 AND h.host_name=$2 AND NOT s.deleting AND NOT EXISTS(
   SELECT 1 FROM sandbox_operations o WHERE o.sandbox_name=s.name AND o.host_name=h.host_name AND o.operation_type='uninstall' AND o.status='running'))`, identifier, host).Scan(&there)
	return err == nil && there
}

// sameOrigin requires an Origin that names this server.
func sameOrigin(r *http.Request) bool {
	origin, err := url.Parse(r.Header.Get("Origin"))
	return err == nil && (origin.Scheme == "http" || origin.Scheme == "https") && origin.Host != "" && origin.Host == r.Host
}

// Terminal serves GET /api/sandboxes/{sandbox}/terminal?host={host}.
func (s *Service) Terminal(w http.ResponseWriter, r *http.Request, ref string) {
	session, signedIn := access.SessionOf(r.Context())
	if !signedIn {
		write(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
		return
	}
	if !sameOrigin(r) {
		write(w, http.StatusForbidden, map[string]string{"error": "cross-site request rejected"})
		return
	}
	if s.hosts == nil {
		write(w, http.StatusServiceUnavailable, map[string]string{"error": "terminals are unavailable"})
		return
	}
	host, err := s.hosts.Host(r.URL.Query().Get("host"))
	if err != nil || host.EnrollmentID != "" {
		write(w, http.StatusConflict, map[string]string{"error": errNotInstalled.Error()})
		return
	}
	target, err := s.terminalTarget(r.Context(), ref, host.ID)
	if errors.Is(err, errNotInstalled) {
		write(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	}
	if err != nil {
		write(w, http.StatusInternalServerError, map[string]string{"error": "the terminal could not be opened"})
		return
	}
	ctx, stop := context.WithCancelCause(context.Background())
	defer stop(nil)
	open := &openTerminal{session: session.ID, sandbox: target.identifier, host: host.ID, stop: stop, done: make(chan struct{})}
	if !s.terminals.add(open) {
		write(w, http.StatusTooManyRequests, map[string]string{"error": "too many terminals are open; close one first"})
		return
	}
	defer s.terminals.remove(open)
	// The origin was checked above, against the same host the library compares.
	socket, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer socket.CloseNow()
	socket.SetReadLimit(terminalMessageLimit)

	client, err := s.terminalClient(ctx, *host, target)
	if err != nil {
		s.recordRefusedTerminal(target.identifier, host.ID, host.Name, err.Error())
		finishTerminal(socket, err.Error())
		return
	}
	defer client.Close()
	record := s.recordTerminal(target.identifier, host.ID, host.Name)
	reason := serveTerminal(ctx, stop, socket, client, terminalSize(r), func(ctx context.Context) string {
		if !session.Alive(ctx) {
			return closedSignedOut
		}
		if !s.stillInstalled(ctx, target.identifier, host.ID) {
			return closedUninstalled
		}
		return ""
	})
	// The SSH connection closes before anyone is told that it has.
	_ = client.Close()
	record(reason)
	finishTerminal(socket, reason)
}

// terminalClient connects as the sandbox user with a key the host accepts.
func (s *Service) terminalClient(ctx context.Context, host operations.Host, target *terminalTarget) (*ssh.Client, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var client *ssh.Client
	var conn net.Conn
	var err error
	for _, key := range target.keys {
		client, conn, err = s.sandboxConn(ctx, host, target.user, key)
		if !errors.Is(err, errSandboxConnection) {
			break
		}
	}
	if errors.Is(err, errSandboxConnection) {
		if probe, dialErr := (&net.Dialer{}).DialContext(ctx, "tcp", sandboxAddress(host)); dialErr != nil {
			return nil, errors.New(closedUnreachable)
		} else {
			_ = probe.Close()
		}
		return nil, errors.New(closedKey)
	}
	if err != nil {
		return nil, errors.New(closedUnreachable + " " + err.Error() + ".")
	}
	// The handshake's deadline must not end the terminal.
	_ = conn.SetDeadline(time.Time{})
	return client, nil
}

type size struct{ cols, rows int }

func (s size) valid() bool { return s.cols >= 2 && s.cols <= 1000 && s.rows >= 2 && s.rows <= 1000 }

func terminalSize(r *http.Request) size {
	cols, _ := strconv.Atoi(r.URL.Query().Get("cols"))
	rows, _ := strconv.Atoi(r.URL.Query().Get("rows"))
	if s := (size{cols, rows}); s.valid() {
		return s
	}
	return size{80, 24}
}

func send(ctx context.Context, socket *websocket.Conn, kind websocket.MessageType, data []byte) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	return socket.Write(ctx, kind, data)
}

func finishTerminal(socket *websocket.Conn, reason string) {
	message, _ := json.Marshal(map[string]string{"type": "closed", "reason": reason})
	_ = send(context.Background(), socket, websocket.MessageText, message)
	_ = socket.Close(websocket.StatusNormalClosure, "")
}

// serveTerminal runs a login shell on a PTY and carries it over the socket
// until one side ends, and returns why.
func serveTerminal(ctx context.Context, stop context.CancelCauseFunc, socket *websocket.Conn, client *ssh.Client, initial size, watch func(context.Context) string) string {
	shell, err := client.NewSession()
	if err != nil {
		return closedConnection
	}
	defer shell.Close()
	input, err := shell.StdinPipe()
	if err != nil {
		return closedConnection
	}
	output, err := shell.StdoutPipe()
	if err != nil {
		return closedConnection
	}
	errorOutput, err := shell.StderrPipe()
	if err != nil {
		return closedConnection
	}
	if err := shell.RequestPty("xterm-256color", initial.rows, initial.cols, ssh.TerminalModes{ssh.ECHO: 1}); err != nil {
		return closedConnection
	}
	if err := shell.Shell(); err != nil {
		return closedConnection
	}
	ended := func(reason string) { stop(errors.New(reason)) }
	if send(ctx, socket, websocket.MessageText, []byte(`{"type":"connected"}`)) != nil {
		return closedByClient
	}
	var typed sync.Mutex
	last := time.Now()
	// Reading is not tied to ctx: cancelling a read would drop the socket before
	// the reason could be sent.
	go func() {
		for {
			kind, data, err := socket.Read(context.Background())
			if err != nil {
				ended(closedByClient)
				return
			}
			if kind == websocket.MessageText {
				var message struct {
					Type string `json:"type"`
					Cols int    `json:"cols"`
					Rows int    `json:"rows"`
				}
				if json.Unmarshal(data, &message) == nil && message.Type == "resize" && (size{message.Cols, message.Rows}).valid() {
					_ = shell.WindowChange(message.Rows, message.Cols)
				}
				continue
			}
			typed.Lock()
			last = time.Now()
			typed.Unlock()
			if _, err := input.Write(data); err != nil {
				return
			}
		}
	}()
	var drained sync.WaitGroup
	for _, stream := range []io.Reader{output, errorOutput} {
		drained.Add(1)
		go func() {
			defer drained.Done()
			buffer := make([]byte, 16<<10)
			for {
				n, err := stream.Read(buffer)
				if n > 0 && send(ctx, socket, websocket.MessageBinary, buffer[:n]) != nil {
					ended(closedByClient)
					return
				}
				if err != nil {
					return
				}
			}
		}()
	}
	go func() {
		err := shell.Wait()
		var exit *ssh.ExitError
		if err == nil || errors.As(err, &exit) {
			drained.Wait()
			ended(closedShell)
			return
		}
		ended(closedConnection)
	}()
	ticker := time.NewTicker(terminalWatch)
	defer ticker.Stop()
	for beat := 1; ; beat++ {
		select {
		case <-ctx.Done():
			return context.Cause(ctx).Error()
		case <-ticker.C:
		}
		typed.Lock()
		idle := time.Since(last)
		typed.Unlock()
		if idle >= terminalIdle {
			return closedIdle
		}
		if reason := watch(ctx); reason != "" {
			return reason
		}
		// A tab that vanished without closing is noticed here.
		if beat%15 == 0 {
			ping, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := socket.Ping(ping)
			cancel()
			if err != nil {
				return closedByClient
			}
		}
	}
}

// recordTerminal adds the session to the host's history and to the activity,
// and returns how to close both.
func (s *Service) recordTerminal(identifier, host, hostName string) func(reason string) {
	ctx := context.Background()
	id, err := installationID()
	if err == nil {
		err = activity.In(ctx, s.DB, func(tx pgx.Tx) error {
			var name string
			if err := tx.QueryRow(ctx, `INSERT INTO sandbox_operations(id,sandbox_name,host_name,operation_type,status,started_at)
 SELECT $1,name,$3,'terminal','succeeded',now() FROM sandboxes WHERE identifier=$2 RETURNING sandbox_name`, id, identifier, host).Scan(&name); err != nil {
				return err
			}
			return activity.Write(ctx, tx, operationRecord(identifier, name, "terminal", id, host, hostName))
		})
	}
	if err != nil {
		return func(string) {}
	}
	s.historyLine(id, "terminal opened", operations.StepSucceeded)
	return func(reason string) {
		s.historyLine(id, "terminal closed: "+reason, "")
		_ = activity.In(ctx, s.DB, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, "UPDATE sandbox_operations SET finished_at=now() WHERE id=$1", id); err != nil {
				return err
			}
			return activity.Finish(ctx, tx, id, activity.Succeeded, "")
		})
	}
}

// recordRefusedTerminal records a session that could not reach the host.
func (s *Service) recordRefusedTerminal(identifier, host, hostName, reason string) {
	ctx := context.Background()
	_ = activity.In(ctx, s.DB, func(tx pgx.Tx) error {
		var name string
		if err := tx.QueryRow(ctx, "SELECT name FROM sandboxes WHERE identifier=$1", identifier).Scan(&name); err != nil {
			return err
		}
		r := operationRecord(identifier, name, "terminal", "", host, hostName)
		r.Status, r.Reason = activity.Failed, installSafe(reason)
		return activity.Write(ctx, tx, r)
	})
}

func (s *Service) historyLine(id, line, result string) {
	_, _ = s.DB.Exec(context.Background(), `INSERT INTO sandbox_operation_logs(operation_id,line,result) VALUES($1,$2,$3)`, id, line, result)
}
