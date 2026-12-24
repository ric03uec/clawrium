package clawctl

// clawctl dashboard: the fleet totals and recent activity the server reports.

import (
	"fmt"
	"io"
	"time"
)

type dashboardSummary struct {
	Agents, Hosts, Providers, Sandboxes struct {
		Total     int `json:"total"`
		Installed int `json:"installed"`
		Attention int `json:"attention"`
		Valid     int `json:"valid"`
	}
	Activity []struct {
		Kind     string    `json:"kind"`
		Action   string    `json:"action"`
		Status   string    `json:"status"`
		Subject  string    `json:"subject"`
		HostName string    `json:"host_name"`
		Reason   string    `json:"reason"`
		At       time.Time `json:"at"`
	} `json:"activity"`
}

func (s dashboardSummary) print(w io.Writer) {
	fmt.Fprintf(w, "Agents: %d (%d installed)\n", s.Agents.Total, s.Agents.Installed)
	fmt.Fprintf(w, "Hosts: %d (%d need attention)\n", s.Hosts.Total, s.Hosts.Attention)
	fmt.Fprintf(w, "Providers: %d (%d valid)\n", s.Providers.Total, s.Providers.Valid)
	fmt.Fprintf(w, "Sandboxes: %d (%d installed)\n", s.Sandboxes.Total, s.Sandboxes.Installed)
	for _, a := range s.Activity {
		line := fmt.Sprintf("%s  %s %s  %s  %s", a.At.Format(time.RFC3339), a.Kind, printable(a.Subject), a.Action, a.Status)
		if a.HostName != "" {
			line += "  on " + a.HostName
		}
		if a.Reason != "" {
			line += "  " + a.Reason
		}
		fmt.Fprintln(w, line)
	}
}
