package main

import "testing"

func TestCompatibleVersions(t *testing.T) {
	for _, test := range []struct {
		client, server string
		want           bool
	}{
		{"26.12.1", "26.12.9", true},
		{"26.12.1", "26.13.0", false},
		{"26.12.1", "26.12", false},
		{"26.12.1", "26.12.bad", false},
		{"26.12.1", "invalid", false},
	} {
		if got := compatible(test.client, test.server); got != test.want {
			t.Errorf("compatible(%q, %q) = %v, want %v", test.client, test.server, got, test.want)
		}
	}
}
