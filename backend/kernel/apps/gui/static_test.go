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
		for _, want := range wants { matches = matches || strings.HasPrefix(w.Header().Get("Content-Type"), want) }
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
