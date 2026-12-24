// Operator-entered names may hold Unicode format characters, including the bidi
// controls that reorder what is read around them. They are printed as escapes,
// the form the server's messages use.
package clawctl

import (
	"fmt"
	"strings"
	"unicode"
)

func printable(value string) string {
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
