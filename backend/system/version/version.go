// Package version defines the release identity shared by the server and clients.
package version

// Release is replaced by release builds with -ldflags. Development builds use
// the currently planned release so local integration checks exercise the same
// compatibility contract as published artifacts.
var Release = "26.12.6"
