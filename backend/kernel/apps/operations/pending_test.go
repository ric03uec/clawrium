// A saved host's state follows its validation.
package operations

import "testing"

func TestPendingHostState(t *testing.T) {
	for name, tc := range map[string]struct {
		record *enrollment
		want   string
	}{
		"not validated":         {&enrollment{}, "pending"},
		"validated":             {&enrollment{Platform: "ubuntu/x86_64", MachineIdentity: "abc"}, "verified"},
		"empty /etc/machine-id": {&enrollment{Platform: "ubuntu/x86_64"}, "verified"},
	} {
		tc.record.HostID, tc.record.Address = "box", "box.example"
		if got := pendingHost(tc.record).Actual; got != tc.want {
			t.Errorf("%s: state = %q, want %q", name, got, tc.want)
		}
	}
}
