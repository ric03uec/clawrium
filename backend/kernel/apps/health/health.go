// Package health owns the kernel health HTTP boundary.
package health

import (
	"encoding/json"
	"net/http"
)

type Snapshot struct {
	Status      string `json:"status"`
	Version     string `json:"version"`
	Database    string `json:"database"`
	Pgvector    bool   `json:"pgvector_enabled"`
	Ansible     string `json:"ansible_version"`
	AnsiblePlay string `json:"ansible_playbook_version"`
}

func Handler(snapshot func() Snapshot) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := snapshot()
		h.Status = "unhealthy"
		w.Header().Set("Content-Type", "application/json")
		if h.Database == "connected" && h.Pgvector {
			h.Status = "healthy"
			w.WriteHeader(http.StatusOK)
		} else {
			// The health endpoint is unauthenticated. Never pass an internal
			// database error through this public boundary.
			h.Database = "unavailable"
			w.WriteHeader(http.StatusServiceUnavailable)
		}
		_ = json.NewEncoder(w).Encode(h)
	})
}
