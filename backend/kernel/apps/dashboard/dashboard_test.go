package dashboard

// What the four totals count.

import (
	"testing"

	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
	"github.com/ric03uec/clawrium/backend/kernel/apps/providers"
	"github.com/ric03uec/clawrium/backend/kernel/apps/sandboxes"
)

func TestCount(t *testing.T) {
	var got Summary
	count(&got,
		[]sandboxes.Sandbox{
			{Agents: []sandboxes.Agent{{}, {}}, Hosts: []sandboxes.Host{{State: "failed"}, {State: "configured", InstalledAt: "then"}}},
			{Agents: []sandboxes.Agent{{}}, Hosts: []sandboxes.Host{{State: "configured"}}},
		},
		[]*operations.Host{{Readiness: "ready"}, {Readiness: "unreachable"}, {Actual: "pending"}},
		[]providers.Provider{
			{},
			{Check: &providers.Check{Status: providers.CheckValid}, Agents: []providers.Agent{{}, {}}},
			{Check: &providers.Check{Status: providers.CheckRefused}},
		},
	)
	if got.Agents.Total != 3 || got.Agents.Installed != 2 || got.Sandboxes.Total != 2 || got.Sandboxes.Installed != 1 ||
		got.Hosts.Total != 3 || got.Hosts.Attention != 2 || got.Providers.Total != 3 || got.Providers.Valid != 1 || got.Providers.Used != 1 {
		t.Fatalf("%+v", got)
	}
}
