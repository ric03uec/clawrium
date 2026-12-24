package operations

import (
	"slices"
	"testing"
	"time"
)

func TestAddressIsKeptAsEntered(t *testing.T) {
	for _, test := range []struct{ in, host, port string }{
		{"host.example.ts.net", "host.example.ts.net", "22"},
		{"host.example.ts.net:22", "host.example.ts.net", "22"},
		{"10.0.0.5:2222", "10.0.0.5", "2222"},
		{"fd00::5", "fd00::5", "22"},
		{"[fd00::5]", "fd00::5", "22"},
		{"[fd00::5]:2222", "fd00::5", "2222"},
	} {
		kept, err := normalizeAddress(" " + test.in + " ")
		if err != nil || kept != test.in {
			t.Errorf("normalizeAddress(%q) = %q, %v", test.in, kept, err)
		}
		host, port, err := endpoint(test.in)
		if err != nil || host != test.host || port != test.port {
			t.Errorf("endpoint(%q) = %q, %q, %v", test.in, host, port, err)
		}
	}
	for _, bad := range []string{"", "-host", "host:0", "host:port", "a b", "[host.example.ts.net]", "fd00::5::1"} {
		if _, err := normalizeAddress(bad); err == nil {
			t.Errorf("normalizeAddress(%q) accepted", bad)
		}
	}
	if !sameAddress("name", "name:22") || !sameAddress("fd00::5", "[fd00:0::5]:22") || sameAddress("name", "name:23") {
		t.Error("sameAddress treats spellings of one endpoint differently")
	}
}

func TestHostsKeepCreationOrder(t *testing.T) {
	added := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	s := &Service{hosts: map[string]*Host{}, enrollments: map[string]*enrollment{}}
	for _, host := range []struct {
		name  string
		after time.Duration
	}{{"delta", 1}, {"alpha", 4}, {"charlie", 3}} {
		s.hosts[host.name] = &Host{ID: host.name, Name: host.name, CreatedAt: added.Add(host.after * time.Hour)}
	}
	for _, host := range []struct {
		name  string
		after time.Duration
	}{{"echo", 2}, {"bravo", 4}} {
		s.enrollments["enr-"+host.name] = &enrollment{ID: "enr-" + host.name, HostID: host.name, CreatedAt: added.Add(host.after * time.Hour)}
	}
	// Oldest first, pending and ready together; equal times fall back to the ID.
	want := []string{"delta", "echo", "charlie", "alpha", "bravo"}
	for range 20 {
		var got []string
		for _, h := range s.Hosts() {
			got = append(got, h.Name)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("Hosts() = %v, want %v", got, want)
		}
	}
}
