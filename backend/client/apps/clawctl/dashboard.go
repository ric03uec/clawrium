package clawctl

// clawctl dashboard: the fleet totals the server reports.

import (
	"fmt"
	"io"
)

type dashboardSummary struct {
	Agents, Hosts, Providers, Sandboxes struct {
		Total     int `json:"total"`
		Installed int `json:"installed"`
		Attention int `json:"attention"`
		Valid     int `json:"valid"`
	}
}

func (s dashboardSummary) print(w io.Writer) {
	fmt.Fprintf(w, "Agents: %d (%d installed)\n", s.Agents.Total, s.Agents.Installed)
	fmt.Fprintf(w, "Hosts: %d (%d need attention)\n", s.Hosts.Total, s.Hosts.Attention)
	fmt.Fprintf(w, "Providers: %d (%d valid)\n", s.Providers.Total, s.Providers.Valid)
	fmt.Fprintf(w, "Sandboxes: %d (%d installed)\n", s.Sandboxes.Total, s.Sandboxes.Installed)
}
