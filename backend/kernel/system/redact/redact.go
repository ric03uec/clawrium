// Package redact keeps credentials out of messages that came from somewhere
// else, such as a model service's refusal.
package redact

import "strings"

// Secret removes from a message anything that repeats part of the secret,
// including the masked form a model service uses.
func Secret(message, secret string) string {
	words := strings.Fields(message)
	for i, word := range words {
		repeats := strings.Contains(word, "*") || strings.Contains(word, secret)
		for start := 0; !repeats && start+6 <= len(secret); start++ {
			repeats = strings.Contains(word, secret[start:start+6])
		}
		if repeats {
			words[i] = "[redacted]"
		}
	}
	return strings.Join(words, " ")
}
