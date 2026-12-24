package gui

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func request(t *testing.T, h http.Handler, method, target string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(method, target, nil))
	return w
}

func TestStaticHandlerRoutesAndHead(t *testing.T) {
	h := handler(fstest.MapFS{
		"index.html":              {Data: []byte("home")},
		"sign-in/index.html":      {Data: []byte("sign in")},
		"_next/static/app.js":     {Data: []byte("console.log(1)")},
		"_next/static/app.css":    {Data: []byte("body{}")},
		"_next/static/logo.svg":   {Data: []byte("<svg/>")},
		"_next/static/font.woff2": {Data: []byte("font")},
	})
	for _, target := range []string{"/sign-in", "/sign-in/"} {
		w := request(t, h, http.MethodGet, target)
		if w.Code != http.StatusOK || w.Body.String() != "sign in" {
			t.Fatalf("%s: status=%d body=%q", target, w.Code, w.Body.String())
		}
		if got := w.Header().Get("Cache-Control"); got != "no-store" {
			t.Fatalf("%s cache=%q", target, got)
		}
	}
	for target, wants := range map[string][]string{
		"/_next/static/app.js":     {"text/javascript", "application/javascript"},
		"/_next/static/app.css":    {"text/css"},
		"/_next/static/logo.svg":   {"image/svg+xml"},
		"/_next/static/font.woff2": {"font/woff2"},
	} {
		w := request(t, h, http.MethodGet, target)
		matches := false
		for _, want := range wants {
			matches = matches || strings.HasPrefix(w.Header().Get("Content-Type"), want)
		}
		if w.Code != http.StatusOK || !matches {
			t.Fatalf("%s: status=%d content-type=%q", target, w.Code, w.Header().Get("Content-Type"))
		}
	}
	head := request(t, h, http.MethodHead, "/sign-in")
	if head.Code != http.StatusOK || head.Body.Len() != 0 {
		t.Fatalf("HEAD: status=%d body=%q", head.Code, head.Body.String())
	}
	for _, target := range []string{"/api/nope", "/missing", "/../secret", "/_next/../../secret"} {
		if w := request(t, h, http.MethodGet, target); w.Code != http.StatusNotFound {
			t.Fatalf("%s: got %d", target, w.Code)
		}
	}
	if w := request(t, h, http.MethodPost, "/sign-in"); w.Code != http.StatusNotFound {
		t.Fatalf("POST: got %d", w.Code)
	}
}

func TestEmbeddedProductionExportContainsRealClientAssets(t *testing.T) {
	files, err := fs.Sub(web, "web")
	if err != nil {
		t.Fatal(err)
	}
	signIn, err := fs.ReadFile(files, "sign-in/index.html")
	if err != nil {
		t.Fatalf("production sign-in artifact is absent: %v", err)
	}
	if !strings.Contains(string(signIn), "Admin sign in") || !strings.Contains(string(signIn), "/_next/static/") {
		t.Fatal("production sign-in artifact is not a Next client export")
	}
	entries, err := fs.Glob(files, "_next/static/chunks/*.js")
	if err != nil || len(entries) == 0 {
		t.Fatalf("production JavaScript assets missing: %v", err)
	}
	css, err := fs.Glob(files, "_next/static/chunks/*.css")
	if err != nil || len(css) == 0 {
		t.Fatalf("production CSS assets missing: %v", err)
	}
}

func TestSandboxDocumentsUseCatalogueExport(t *testing.T) {
	h := handler(fstest.MapFS{
		"sandboxes/index.html":     {Data: []byte("catalogue")},
		"sandboxes/new/index.html": {Data: []byte("create")},
	})
	for _, route := range []string{"/sandboxes/alpha", "/sandboxes/alpha-2/overview", "/sandboxes/new/hosts/", "/sandboxes/alpha/settings", "/sandboxes/alpha/agents/"} {
		w := request(t, h, http.MethodGet, route)
		if w.Code != 200 || w.Body.String() != "catalogue" || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("GET %s: %d %q", route, w.Code, w.Body.String())
		}
		if head := request(t, h, http.MethodHead, route); head.Code != 200 || head.Body.Len() != 0 {
			t.Fatalf("HEAD %s: %d", route, head.Code)
		}
	}
	if w := request(t, h, http.MethodGet, "/sandboxes/new/"); w.Body.String() != "create" {
		t.Fatalf("create route: %q", w.Body.String())
	}
	for _, route := range []string{"/sandboxes/alpha/missing.js", "/sandboxes/alpha/typo", "/sandboxes/alpha/hosts/extra", "/api/sandboxes/alpha", "/sandboxes/" + strings.Repeat("a", 64)} {
		if w := request(t, h, http.MethodGet, route); w.Code != 404 {
			t.Fatalf("GET %s: %d", route, w.Code)
		}
	}
}

func TestHostDocumentsUseHostsExport(t *testing.T) {
	h := handler(fstest.MapFS{
		"hosts/index.html": {Data: []byte("hosts")},
		"hosts/index.txt":  {Data: []byte("route payload")},
	})
	for _, route := range []string{"/hosts/Node-1.example.org", "/hosts/worker-2/overview/", "/hosts/unknown/sandboxes", "/hosts/test/logs", "/hosts/test/settings"} {
		w := request(t, h, http.MethodGet, route)
		if w.Code != 200 || w.Body.String() != "hosts" || w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: got %d %q", route, w.Code, w.Body.String())
		}
	}
	for _, route := range []string{"/hosts/-invalid/logs", "/hosts/node/other", "/hosts/node/logs/asset.js", "/api/hosts/node", "/hosts/" + strings.Repeat("a", 254) + "/overview"} {
		if w := request(t, h, http.MethodGet, route); w.Code != 404 {
			t.Errorf("%s: got %d", route, w.Code)
		}
	}
	if w := request(t, h, http.MethodGet, "/hosts/index.txt"); w.Body.String() != "route payload" {
		t.Fatal("static asset shadowed by host route")
	}
}

func TestProviderDocumentRoutes(t *testing.T) {
	for route, want := range map[string]bool{
		"providers/team": true, "providers/codex.prod": true, "providers/team codex": true,
		"providers/new": false, "providers/": false, "providers/a/b": false, "providers": false,
	} {
		if got := providerDocument(route); got != want {
			t.Errorf("providerDocument(%q) = %v", route, got)
		}
	}
}

func TestAgentDocumentRoutes(t *testing.T) {
	for route, want := range map[string]bool{
		"agents/reviewer": true, "agents/codex-1": true,
		"agents/reviewer/overview": true, "agents/reviewer/providers": true, "agents/reviewer/settings": true,
		"agents/new/settings": false, "agents/reviewer/hosts": false,
		"agents/new": false, "agents/": false, "agents/a/b": false, "agents": false, "agents/index.txt": false,
	} {
		if got := agentDocument(route); got != want {
			t.Errorf("agentDocument(%q) = %v", route, got)
		}
	}
}
