// Package gui serves the static operator interface embedded in the kernel.
package gui

import (
	"embed"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
)

//go:embed all:web
var web embed.FS

func Handler() http.Handler {
	files, err := fs.Sub(web, "web")
	if err != nil {
		panic(err)
	}
	return handler(files)
}

// handler is split out so routing semantics can be exercised with both small
// fixtures and the embedded production export.  The production entry point is
// Handler above; callers cannot replace its filesystem at runtime.
func handler(files fs.FS) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.NotFound(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			http.NotFound(w, r)
			return
		}
		name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if name == "" {
			name = "index.html"
		} else if !strings.Contains(path.Base(name), ".") {
			name = path.Join(name, "index.html")
		}
		data, err := fs.ReadFile(files, name)
		if err != nil {
			if name == "index.html" {
				http.Error(w, "GUI assets are not built; run make build", http.StatusServiceUnavailable)
				return
			}
			http.NotFound(w, r)
			return
		}
		if strings.HasSuffix(name, ".html") {
			w.Header().Set("Cache-Control", "no-store")
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if contentType := mime.TypeByExtension(path.Ext(name)); contentType != "" {
			w.Header().Set("Content-Type", contentType)
		}
		if r.Method == http.MethodHead {
			return
		}
		_, _ = w.Write(data)
	})
}
