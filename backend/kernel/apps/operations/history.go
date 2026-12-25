// Writing an operation's history, and the validation attempts made before a
// host has any operation of its own.
package operations

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"github.com/jackc/pgx/v5"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"slices"
	"time"
)

const Validation = "validate"

// LogMigration adds step results to stored logs and keeps validation attempts.
func LogMigration() string {
	return `ALTER TABLE host_operation_logs ADD COLUMN IF NOT EXISTS result text NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS detail text NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS host_validations (id text PRIMARY KEY, host_id text NOT NULL, status text NOT NULL, started_at timestamptz NOT NULL, finished_at timestamptz NOT NULL, entries jsonb NOT NULL);`
}

// SandboxEntries selects the steps of the sandbox operation aliased o.
const SandboxEntries = `(SELECT COALESCE(jsonb_agg(jsonb_build_object('text',l.line,'result',l.result,'detail',l.detail,'at',l.created_at) ORDER BY l.sequence),'[]'::jsonb) FROM sandbox_operation_logs l WHERE l.operation_id=o.id)`

func (o *Operation) add(entry LogEntry) {
	o.Lines = append(o.Lines, entry.Text)
	o.Entries = append(o.Entries, entry)
}

func (o *Operation) say(text string) { o.add(NewEntry(text, "", "")) }

const insertLog = `INSERT INTO host_operation_logs(operation_id,line,result,detail,created_at) VALUES($1,$2,$3,$4,$5)`
const settleLog = `UPDATE host_operation_logs SET result=$2,detail=$3 WHERE operation_id=$1 AND result='running'`

// recorder writes what a runner reports into a running operation, so that the
// lines show while it runs.
func (s *Service) recorder(o *Operation) func(string) {
	add := func(entry LogEntry) {
		s.mu.Lock()
		o.add(entry)
		s.mu.Unlock()
		s.persist(insertLog, o.ID, entry.Text, entry.Result, entry.Detail, entry.At)
	}
	settle := func(result, detail string) {
		s.mu.Lock()
		o.Entries = slices.Clone(o.Entries)
		o.Entries.Settle(result, detail)
		s.mu.Unlock()
		s.persist(settleLog, o.ID, result, detail)
	}
	return func(line string) {
		ReadProgress(line,
			func(step string) {
				settle(StepSucceeded, "")
				add(NewEntry(step, StepRunning, ""))
			},
			settle,
			func(text string) { add(NewEntry(safeProgress(text), "", "")) })
	}
}

// validationLocked starts the record of one attempt to validate a pending host.
func (s *Service) validationLocked(host string) (*Operation, error) {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	o := &Operation{ID: "op-" + hex.EncodeToString(b), Type: Validation, Status: "running", StartedAt: time.Now().UTC().Truncate(time.Microsecond)}
	o.say("host validation started")
	if s.validations == nil {
		s.validations = map[string][]*Operation{}
	}
	s.validations[host] = append(s.validations[host], o)
	return o, nil
}

func (s *Service) finishValidation(host string, o *Operation, cause error) {
	s.mu.Lock()
	o.Entries = slices.Clone(o.Entries)
	o.Status = "succeeded"
	if cause != nil {
		o.Status = "failed"
		o.Entries.Settle(StepFailed, cause.Error())
	} else {
		o.Entries.Settle(StepSucceeded, "")
	}
	o.say("host validation " + o.Status)
	now := time.Now().UTC().Truncate(time.Microsecond)
	o.FinishedAt, o.DurationMS = &now, now.Sub(o.StartedAt).Milliseconds()
	entries, _ := json.Marshal(o.Entries)
	reason := ""
	if cause != nil {
		reason = cause.Error()
	}
	s.mu.Unlock()
	s.inTx(func(tx pgx.Tx) error {
		if _, err := tx.Exec(context.Background(), `INSERT INTO host_validations(id,host_id,status,started_at,finished_at,entries) VALUES($1,$2,$3,$4,$5,$6)`, o.ID, host, o.Status, o.StartedAt, now, entries); err != nil {
			return err
		}
		return activity.Finish(context.Background(), tx, o.ID, o.Status, reason)
	})
}

func (s *Service) loadValidations(ctx context.Context) error {
	rows, err := s.db.Query(ctx, `SELECT id,host_id,status,started_at,finished_at,entries FROM host_validations ORDER BY started_at,id`)
	if err != nil {
		return err
	}
	defer rows.Close()
	s.validations = map[string][]*Operation{}
	for rows.Next() {
		o := &Operation{Type: Validation}
		var host string
		var finished time.Time
		var entries []byte
		if err := rows.Scan(&o.ID, &host, &o.Status, &o.StartedAt, &finished, &entries); err != nil {
			return err
		}
		if err := json.Unmarshal(entries, &o.Entries); err != nil {
			return fmt.Errorf("decode validation history: %w", err)
		}
		for _, entry := range o.Entries {
			o.Lines = append(o.Lines, entry.Text)
		}
		o.FinishedAt, o.DurationMS = &finished, finished.Sub(o.StartedAt).Milliseconds()
		s.validations[host] = append(s.validations[host], o)
	}
	return rows.Err()
}

func (s *Service) forgetValidationsLocked(host string) {
	delete(s.validations, host)
	s.persist(`DELETE FROM host_validations WHERE host_id=$1`, host)
}
