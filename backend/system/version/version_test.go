package version

import "testing"

func TestReleaseIsCanonicalSemanticDate(t *testing.T) {
	if Release != "26.12.2" {
		t.Fatalf("Release = %q, want 26.12.2", Release)
	}
}
