// Package dashboard serves the fleet summary: how many of each thing there is.
// It only reads.
package dashboard

import (
	"encoding/json"
	"net/http"

	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
	"github.com/ric03uec/clawrium/backend/kernel/apps/providers"
	"github.com/ric03uec/clawrium/backend/kernel/apps/sandboxes"
)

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
		Used  int `json:"used"`
	} `json:"providers"`
	Sandboxes struct {
		Total     int `json:"total"`
		Installed int `json:"installed"`
	} `json:"sandboxes"`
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
		if len(provider.Agents) > 0 {
			summary.Providers.Used++
		}
		if provider.Check != nil && provider.Check.Status == providers.CheckValid {
			summary.Providers.Valid++
		}
	}
}

// Handler serves GET /api/dashboard. Sign-in is enforced in front of it.
func Handler(boxes *sandboxes.Service, hosts *operations.Service, stored *providers.Service) http.Handler {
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
		if err != nil {
			write(http.StatusInternalServerError, map[string]string{"error": "read dashboard"})
			return
		}
		count(&summary, sandboxList, hosts.Hosts(), providerList)
		write(http.StatusOK, summary)
	})
}
