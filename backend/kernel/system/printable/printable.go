// Package printable makes operator-entered text safe to print. Names may hold
// Unicode format characters, including the bidi controls that reorder what is
// read around them, so each is shown as its escape.
package printable

import (
	"fmt"
	"strings"
	"unicode"
)

func Text(value string) string {
	var out strings.Builder
	for _, r := range value {
		if unicode.Is(unicode.Cf, r) {
			fmt.Fprintf(&out, `\u%04x`, r)
		} else {
			out.WriteRune(r)
		}
	}
	return out.String()
}
