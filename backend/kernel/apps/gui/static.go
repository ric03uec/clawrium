// Package gui serves the static operator interface embedded in the kernel.
package gui

import (
	"embed"
	"errors"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"regexp"
	"strings"
)

//go:embed all:web
var web embed.FS

var hostDocument = regexp.MustCompile(`^hosts/[A-Za-z0-9][A-Za-z0-9.-]{0,252}(/(overview|sandboxes|logs|settings))?$`)

var sandboxID = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

func sandboxDocument(route string) bool {
	ref, ok := strings.CutPrefix(route, "sandboxes/")
	if !ok || ref == "new" {
		return false
	}
	id, tab, hasTab := strings.Cut(ref, "/")
	return len(id) <= 63 && sandboxID.MatchString(id) &&
		(!hasTab || tab == "overview" || tab == "agents" || tab == "hosts" || tab == "settings")
}

// An agent's address is its identifier, which survives a rename.
func agentDocument(route string) bool {
	ref, ok := strings.CutPrefix(route, "agents/")
	if !ok {
		return false
	}
	id, tab, hasTab := strings.Cut(ref, "/")
	return id != "new" && len(id) <= 63 && sandboxID.MatchString(id) &&
		(!hasTab || tab == "overview" || tab == "providers" || tab == "settings")
}

// A provider's address is its name; "new" is the page that adds one.
func providerDocument(route string) bool {
	name, ok := strings.CutPrefix(route, "providers/")
	return ok && name != "" && name != "new" && !strings.Contains(name, "/")
}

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
		route := name
		if name == "" {
			name = "index.html"
		} else if !strings.Contains(path.Base(name), ".") {
			name = path.Join(name, "index.html")
		}
		data, err := fs.ReadFile(files, name)
		if errors.Is(err, fs.ErrNotExist) {
			switch {
			case sandboxDocument(route):
				name = "sandboxes/index.html"
				data, err = fs.ReadFile(files, name)
			case agentDocument(route):
				name = "agents/index.html"
				data, err = fs.ReadFile(files, name)
			case providerDocument(route):
				name = "providers/index.html"
				data, err = fs.ReadFile(files, name)
			case hostDocument.MatchString(route):
				name = "hosts/index.html"
				data, err = fs.ReadFile(files, name)
			}
		}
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
