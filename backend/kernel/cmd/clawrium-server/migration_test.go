package main

import (
	"errors"
	"testing"
)

func TestValidateMigrationHistory(t *testing.T) {
	tests := []struct {
		name        string
		versions    []int
		target      int
		wantCurrent int
		wantNewer   bool
		wantError   bool
	}{
		{"empty", nil, 2, 0, false, false},
		{"contiguous", []int{1, 2}, 2, 2, false, false},
		{"admin migration", []int{1, 2, 3}, 3, 3, false, false},
		{"gap", []int{2}, 2, 0, false, true},
		{"unknown newer", []int{1, 3}, 2, 0, true, true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			current, err := validateMigrationHistory(test.versions, test.target)
			if (err != nil) != test.wantError {
				t.Fatalf("error = %v", err)
			}
			if errors.Is(err, errNewerSchema) != test.wantNewer {
				t.Fatalf("newer schema error = %v", err)
			}
			if err == nil && current != test.wantCurrent {
				t.Fatalf("current = %d, want %d", current, test.wantCurrent)
			}
		})
	}
}
