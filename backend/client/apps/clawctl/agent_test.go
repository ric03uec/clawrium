// Argument and output contracts of the agent commands.
package clawctl

import (
	"reflect"
	"strings"
	"testing"
)

func TestAgentArguments(t *testing.T) {
	create, err := agentCreateArgs([]string{"reviewer", "--type", "codex", "--sandbox", "dev", "--provider", "a", "--provider", "b", "--default-provider", "b", "--version", "1.2.3", "--description", "d"})
	want := agentCreate{Name: "reviewer", Type: "codex", Sandbox: "dev", Version: "1.2.3", Description: "d", Providers: []string{"a", "b"}, DefaultProvider: "b"}
	if err != nil || !reflect.DeepEqual(create, want) {
		t.Fatalf("create = %+v %v", create, err)
	}
	ref, edit, err := agentEditArgs([]string{"reviewer", "--add-provider", "a", "--remove-provider", "b", "--remove-provider", "c", "--default-provider", "a"})
	if err != nil || ref != "reviewer" || !reflect.DeepEqual(edit, agentEdit{AddProviders: []string{"a"}, RemoveProviders: []string{"b", "c"}, DefaultProvider: "a"}) {
		t.Fatalf("edit = %q %+v %v", ref, edit, err)
	}
	_, change, err := agentEditArgs([]string{"reviewer", "--name", "Other", "--version", "1.2.3", "--description", ""})
	if err != nil || change.Name == nil || *change.Name != "Other" || change.Version == nil || *change.Version != "1.2.3" || change.Description == nil || *change.Description != "" {
		t.Fatalf("change = %+v %v", change, err)
	}
	for _, test := range []struct{ args, reason string }{
		{"create", "name is required"},
		{"create x --sandbox s", "--type is required"},
		{"create x --type codex", "--sandbox is required"},
		{"create x --type codex --sandbox s --host h", "unknown option --host"},
		{"create x --type codex --sandbox", "--sandbox requires a value"},
		{"edit", "agent is required"},
		{"edit x", "provide --name"},
		{"edit x --name", "--name requires a value"},
		{"edit x --description", "--description requires a value"},
		{"edit x --sandbox other", "cannot be moved"},
		{"edit x --add-provider", "requires a value"},
		{"edit x --host y", "unknown option --host"},
	} {
		args := strings.Fields(test.args)
		if args[0] == "create" {
			_, err = agentCreateArgs(args[1:])
		} else {
			_, _, err = agentEditArgs(args[1:])
		}
		if err == nil || !strings.Contains(err.Error(), test.reason) {
			t.Errorf("%q: %v, want %q", test.args, err, test.reason)
		}
	}
}

func TestAgentHostSummary(t *testing.T) {
	if got := hostSummary(nil); got != "no hosts" {
		t.Error(got)
	}
	if got := hostSummary([]agentHost{{State: "configured"}, {State: "installed"}, {State: "configured"}}); got != "1 installed, 2 configured" {
		t.Error(got)
	}
}
