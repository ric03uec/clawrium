package printable

import "testing"

func TestFormatCharactersAreShownAsEscapes(t *testing.T) {
	for given, want := range map[string]string{
		"team codex":          "team codex",
		"évil\u202egpj.exe":   `évil\u202egpj.exe`,
		"a\u2066b\u200dc":     `a\u2066b\u200dc`,
		"tag\U000e0041string": `tag\ue0041string`,
	} {
		if got := Text(given); got != want {
			t.Errorf("Text(%q) = %q, want %q", given, got, want)
		}
	}
}
