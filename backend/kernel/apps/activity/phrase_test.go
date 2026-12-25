package activity

// The phrase of each action with each result it can have.

import "testing"

func TestPhraseFollowsResult(t *testing.T) {
	for action, want := range map[string][2]string{
		Create: {"Created", "Create"}, Delete: {"Deleted", "Delete"}, Test: {"Tested connection", "Test connection"},
		Edit:         {"Credential replaced", "Replace credential"},
		"initialize": {"Initialized", "Initialize"}, "reinitialize": {"Reinitialized", "Reinitialize"},
		"rotate-key": {"Rotated key", "Rotate key"}, "check": {"Checked status", "Check status"},
		"validate": {"Validated", "Validate"}, "update": {"Updated", "Update"},
		"install": {"Installed on edge", "Install on edge"}, "sync": {"Synced on edge", "Sync on edge"},
		"uninstall": {"Uninstalled from edge", "Uninstall from edge"},
		"terminal":  {"Terminal session on edge", "Terminal session on edge"},
	} {
		host := ""
		switch action {
		case "install", "sync", "uninstall", "terminal":
			host = "edge"
		}
		for result, expected := range map[string]string{Succeeded: want[0], Warning: want[0], Running: want[1], Failed: want[1], Interrupted: want[1]} {
			if got := phrase(action, result, host, want[0]); got != expected {
				t.Errorf("%s %s = %q, want %q", action, result, got, expected)
			}
		}
	}
}
