// Package activity records what happened in the fleet and serves the latest of
// it. A record is written in the transaction of the change it describes, has no
// foreign key to its object and so outlives it, and only the latest Limit
// records are kept. Every writer takes one lock for the rest of its
// transaction, so call these last, after the change itself.
package activity

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// The types of object.
const (
	Agent    = "agent"
	Sandbox  = "sandbox"
	Host     = "host"
	Provider = "provider"
)

// What was done. An operation on a host or sandbox is named by its own type.
const (
	Create = "create"
	Edit   = "edit"
	Delete = "delete"
	Test   = "test"
)

// The short phrase a client shows for an action: done says it happened, attempt
// names it while it has not. A sandbox operation names its host after it. A
// change is described by what was changed instead, and the only one that can
// fail is the replacement of a provider's credential.
var phrases = map[string]struct{ done, attempt string }{
	Create: {"Created", "Create"}, Delete: {"Deleted", "Delete"}, Test: {"Tested connection", "Test connection"},
	Edit:         {"", "Replace credential"},
	"initialize": {"Initialized", "Initialize"}, "reinitialize": {"Reinitialized", "Reinitialize"},
	"rotate-key": {"Rotated key", "Rotate key"}, "check": {"Checked status", "Check status"},
	"validate": {"Validated", "Validate"}, "update": {"Updated", "Update"},
	"install": {"Installed on", "Install on"}, "sync": {"Synced on", "Sync on"}, "uninstall": {"Uninstalled from", "Uninstall from"},
	// A session is a thing and not a deed, so it reads the same either way.
	"terminal": {"Terminal session on", "Terminal session on"},
}

func onHost(words, host string) string {
	if host == "" {
		return words
	}
	return words + " " + host
}

// phrase follows the result of a record. It is applied when the record is read,
// so that whatever set the result, the two agree. The stored summary is that of
// a success.
func phrase(action, result, host, summary string) string {
	switch result {
	case Running, Failed, Interrupted:
		return onHost(phrases[action].attempt, host)
	}
	return summary
}

// Changes is the phrase for a change: what was changed, never a value of a
// description, labels or credential.
func Changes(changes []string) string {
	out := slices.Clone(changes)
	for i := 1; i < len(out); i++ {
		// "SSH key replaced" keeps its capitals.
		if first := []rune(out[i]); len(first) > 1 && !unicode.IsUpper(first[1]) {
			first[0] = unicode.ToLower(first[0])
			out[i] = string(first)
		}
	}
	return strings.Join(out, ", ")
}

// The results a record can have.
const (
	Running     = "running"
	Succeeded   = "succeeded"
	Failed      = "failed"
	Interrupted = "interrupted"
	Warning     = "warning"
)

// Limit is how many records are kept, and the most one request returns.
const (
	Limit       = 50
	defaultSize = 10
)

// Migration makes the table. object is the stable reference of the object, and
// gone says that it, or the host of a sandbox operation, has been deleted.
func Migration() string {
	return `CREATE TABLE IF NOT EXISTS activity (id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT clock_timestamp(),
 kind text NOT NULL CHECK(kind IN ('agent','sandbox','host','provider')), object text NOT NULL, name text NOT NULL,
 action text NOT NULL, summary text NOT NULL, host_id text NOT NULL DEFAULT '', host_name text NOT NULL DEFAULT '',
 status text NOT NULL CHECK(status IN ('running','succeeded','failed','interrupted','warning')), reason text NOT NULL DEFAULT '',
 operation_id text NOT NULL DEFAULT '', gone boolean NOT NULL DEFAULT false, host_gone boolean NOT NULL DEFAULT false);`
}

// Record is one thing that happened. Name is the object's at that moment,
// Summary the phrase when the action does not give it, HostID and HostName the
// host of a sandbox operation, and OperationID the operation whose log tells
// more. Gone is for an object that was never created. Reason must already be
// free of secrets.
type Record struct {
	Kind, Object, Name, Action string
	Summary                    string
	HostID, HostName           string
	Status, Reason             string
	OperationID                string
	Gone                       bool
}

// Execer is a transaction.
type Execer interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

func lock(ctx context.Context, tx Execer) error {
	_, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext('clawrium.activity'))")
	return err
}

// Write adds records, then removes what is beyond the latest Limit. An empty
// status is success.
func Write(ctx context.Context, tx Execer, records ...Record) error {
	if len(records) == 0 {
		return nil
	}
	if err := lock(ctx, tx); err != nil {
		return err
	}
	for _, r := range records {
		if r.Status == "" {
			r.Status = Succeeded
		}
		if r.Summary == "" {
			r.Summary = onHost(phrases[r.Action].done, r.HostName)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO activity(kind,object,name,action,summary,host_id,host_name,status,reason,operation_id,gone) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
			r.Kind, r.Object, r.Name, r.Action, r.Summary, r.HostID, r.HostName, r.Status, r.Reason, r.OperationID, r.Gone); err != nil {
			return err
		}
	}
	_, err := tx.Exec(ctx, "DELETE FROM activity WHERE id NOT IN (SELECT id FROM activity ORDER BY at DESC,id DESC LIMIT $1)", Limit)
	return err
}

// Drop removes the running record of a request that was then refused.
func Drop(ctx context.Context, tx Execer, operation string) error {
	if err := lock(ctx, tx); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, "DELETE FROM activity WHERE operation_id=$1 AND status='running'", operation)
	return err
}

// Amend completes the running record of a change whose description is known
// only when it succeeds. The record keeps its ID and the time it started.
func Amend(ctx context.Context, tx Execer, operation, name, summary string) error {
	if err := lock(ctx, tx); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, "UPDATE activity SET name=$2,summary=$3,status='succeeded' WHERE operation_id=$1 AND status='running'", operation, name, summary)
	return err
}

// Finish gives the running record of an operation its result. A record already
// removed by the limit is not written again.
func Finish(ctx context.Context, tx Execer, operation, status, reason string) error {
	if err := lock(ctx, tx); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, "UPDATE activity SET status=$2,reason=$3 WHERE operation_id=$1 AND status='running'", operation, status, reason)
	return err
}

// End finishes a record by its type and object, for work that has no operation.
func End(ctx context.Context, tx Execer, kind, object, action, status, reason string) error {
	if err := lock(ctx, tx); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, "UPDATE activity SET status=$4,reason=$5 WHERE kind=$1 AND object=$2 AND action=$3 AND status='running'", kind, object, action, status, reason)
	return err
}

// Forget marks every record of a deleted object, so that nothing links to it or
// to an object later given the same reference.
func Forget(ctx context.Context, tx Execer, kind, object string) error {
	if err := lock(ctx, tx); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, "UPDATE activity SET gone=true WHERE kind=$1 AND object=$2", kind, object); err != nil {
		return err
	}
	if kind != Host {
		return nil
	}
	_, err := tx.Exec(ctx, "UPDATE activity SET host_gone=true WHERE host_id=$1", object)
	return err
}

// Move follows a host that was renamed before it was set up, whose reference is
// its name.
func Move(ctx context.Context, tx Execer, kind, from, to string) error {
	if err := lock(ctx, tx); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, "UPDATE activity SET object=$3 WHERE kind=$1 AND object=$2 AND NOT gone", kind, from, to)
	return err
}

// In runs work in a transaction of its own.
func In(ctx context.Context, db *pgxpool.Pool, work func(pgx.Tx) error) error {
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err := work(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Entry is a record as a client reads it. Reference is what the object's
// address uses, Exists says whether the object is still there, and Log whether
// the log of the operation can be opened.
type Entry struct {
	ID          int64     `json:"id"`
	At          time.Time `json:"at"`
	Type        string    `json:"type"`
	Reference   string    `json:"reference"`
	Name        string    `json:"name"`
	Action      string    `json:"action"`
	Summary     string    `json:"summary"`
	Host        string    `json:"host,omitempty"`
	HostName    string    `json:"host_name,omitempty"`
	Result      string    `json:"result"`
	Reason      string    `json:"reason,omitempty"`
	OperationID string    `json:"operation_id,omitempty"`
	Exists      bool      `json:"exists"`
	Log         bool      `json:"log"`
}

// Page is one page, newest first, and how many records there are.
type Page struct {
	Activity []Entry `json:"activity"`
	Total    int     `json:"total"`
	Page     int     `json:"page"`
	Size     int     `json:"size"`
}

// Records of equal time are ordered by the order they were written in.
const list = `SELECT a.id,a.at,a.kind,CASE WHEN a.kind='host' AND NOT a.gone THEN COALESCE(h.name,a.object) ELSE a.object END,
 a.name,a.action,a.summary,a.host_id,a.host_name,a.status,a.reason,a.operation_id,NOT a.gone,
 a.operation_id<>'' AND NOT a.gone AND NOT a.host_gone AND (a.kind='host' OR a.kind='sandbox' AND EXISTS(
   SELECT 1 FROM sandbox_hosts p JOIN sandboxes s ON s.name=p.sandbox_name WHERE s.identifier=a.object AND p.host_name=a.host_id))
 FROM activity a LEFT JOIN hosts h ON a.kind='host' AND h.id=a.object ORDER BY a.at DESC,a.id DESC LIMIT $1 OFFSET $2`

// Read returns one page. The page and its total are of the same moment.
func Read(ctx context.Context, db *pgxpool.Pool, page, size int) (Page, error) {
	out := Page{Page: page, Size: size}
	tx, err := db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	if err := tx.QueryRow(ctx, "SELECT count(*) FROM activity").Scan(&out.Total); err != nil {
		return out, err
	}
	// A page past the last is empty, however large its number.
	offset := Limit
	if page <= Limit {
		offset = (page - 1) * size
	}
	rows, err := tx.Query(ctx, list, size, offset)
	if err != nil {
		return out, err
	}
	out.Activity, err = pgx.CollectRows(rows, pgx.RowToStructByPos[Entry])
	if out.Activity == nil {
		out.Activity = []Entry{}
	}
	for i, e := range out.Activity {
		out.Activity[i].Summary = phrase(e.Action, e.Result, e.HostName, e.Summary)
	}
	return out, err
}

func paging(query url.Values) (page, size int, err error) {
	read := func(name string, fallback, most int, refusal string) (int, error) {
		values, given := query[name]
		if !given {
			return fallback, nil
		}
		n, err := strconv.Atoi(values[0])
		if len(values) != 1 || err != nil || n < 1 || most > 0 && n > most {
			return 0, errors.New(refusal)
		}
		return n, nil
	}
	if page, err = read("page", 1, 0, "page must be one whole number, 1 or more"); err != nil {
		return 0, 0, err
	}
	size, err = read("size", defaultSize, Limit, "size must be one whole number from 1 to "+strconv.Itoa(Limit))
	return page, size, err
}

// Handler serves GET /api/activity. Sign-in is enforced in front of it.
func Handler(db *pgxpool.Pool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		write := func(status int, body any) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(body)
		}
		if r.Method != http.MethodGet {
			write(http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		page, size, err := paging(r.URL.Query())
		if err != nil {
			write(http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		body, err := Read(r.Context(), db, page, size)
		if err != nil {
			write(http.StatusInternalServerError, map[string]string{"error": "read activity"})
			return
		}
		write(http.StatusOK, body)
	})
}
