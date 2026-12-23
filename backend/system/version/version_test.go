package version

import "testing"

func TestReleaseIsCanonicalSemanticDate(t *testing.T) {
	if Release != "26.12.4" {
		t.Fatalf("Release = %q, want 26.12.4", Release)
	}
}
