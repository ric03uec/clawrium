// Package dashboard serves the fleet summary: how many of each thing there is,
// and the latest recorded activity. It only reads.
package dashboard

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
	"github.com/ric03uec/clawrium/backend/kernel/apps/providers"
	"github.com/ric03uec/clawrium/backend/kernel/apps/sandboxes"
)

const activityLimit = 20

type Summary struct {
	Agents struct {
		Total     int `json:"total"`
		Installed int `json:"installed"`
	} `json:"agents"`
	Hosts struct {
		Total     int `json:"total"`
		Attention int `json:"attention"`
	} `json:"hosts"`
	Providers struct {
		Total int `json:"total"`
		Valid int `json:"valid"`
	} `json:"providers"`
	Sandboxes struct {
		Total     int `json:"total"`
		Installed int `json:"installed"`
	} `json:"sandboxes"`
	Activity []Activity `json:"activity"`
}

// Activity is one recorded event. Subject is the sandbox, host or provider it
// is about, Reference what that object's address uses, and Host the host a
// sandbox operation ran on.
type Activity struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"`
	Action    string    `json:"action"`
	Status    string    `json:"status"`
	Subject   string    `json:"subject"`
	Reference string    `json:"reference"`
	Host      string    `json:"host,omitempty"`
	HostName  string    `json:"host_name,omitempty"`
	Reason    string    `json:"reason,omitempty"`
	At        time.Time `json:"at"`
}

// count fills the totals from what the other services report.
func count(summary *Summary, boxes []sandboxes.Sandbox, hosts []*operations.Host, stored []providers.Provider) {
	for _, box := range boxes {
		installed := false
		for _, host := range box.Hosts {
			if host.State == "installed" || (host.State == "configured" && host.InstalledAt != "") {
				installed = true
			}
		}
		summary.Sandboxes.Total++
		summary.Agents.Total += len(box.Agents)
		if installed {
			summary.Sandboxes.Installed++
			summary.Agents.Installed += len(box.Agents)
		}
	}
	for _, host := range hosts {
		summary.Hosts.Total++
		// The status the host list shows.
		status := host.Readiness
		if status == "" {
			status = host.Actual
		}
		if status != "ready" {
			summary.Hosts.Attention++
		}
	}
	for _, provider := range stored {
		summary.Providers.Total++
		if provider.Check != nil && provider.Check.Status == providers.CheckValid {
			summary.Providers.Valid++
		}
	}
}

const activity = `SELECT * FROM (
 SELECT o.id, 'host' AS kind, o.operation_type, o.status, h.name, h.name AS reference, '' AS host, '' AS host_name, '' AS reason, COALESCE(o.finished_at,o.started_at) AS at
   FROM host_operations o JOIN hosts h ON h.id=o.host_id
 UNION ALL
 SELECT o.id, 'sandbox', o.operation_type, CASE WHEN o.status='succeeded' AND o.warning<>'' THEN 'warning' ELSE o.status END, s.name, s.identifier, o.host_name, h.name,
        CASE WHEN o.warning<>'' THEN o.warning ELSE o.reason END, COALESCE(o.finished_at,o.started_at)
   FROM sandbox_operations o JOIN sandboxes s ON s.name=o.sandbox_name JOIN hosts h ON h.id=o.host_name
 UNION ALL
 SELECT 'check-'||name, 'provider', 'test', CASE check_status WHEN 'valid' THEN 'succeeded' WHEN 'refused' THEN 'failed' ELSE 'warning' END, name, name, '', '',
        CASE WHEN check_status='valid' THEN '' ELSE check_detail END, checked_at
   FROM providers WHERE checked_at IS NOT NULL
) recorded WHERE at IS NOT NULL ORDER BY at DESC, id LIMIT $1`

func recent(ctx context.Context, db *pgxpool.Pool) ([]Activity, error) {
	rows, err := db.Query(ctx, activity, activityLimit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Activity])
}

// Handler serves GET /api/dashboard. Sign-in is enforced in front of it.
func Handler(db *pgxpool.Pool, boxes *sandboxes.Service, hosts *operations.Service, stored *providers.Service) http.Handler {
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
		var summary Summary
		sandboxList, err := boxes.List(r.Context())
		var providerList []providers.Provider
		if err == nil {
			providerList, err = stored.List(r.Context())
		}
		if err == nil {
			summary.Activity, err = recent(r.Context(), db)
		}
		if err != nil {
			write(http.StatusInternalServerError, map[string]string{"error": "read dashboard"})
			return
		}
		count(&summary, sandboxList, hosts.Hosts(), providerList)
		write(http.StatusOK, summary)
	})
}
