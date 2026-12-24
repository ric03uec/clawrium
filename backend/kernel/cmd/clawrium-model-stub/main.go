// The model-service container of the Compose test fixtures. It serves the
// modelstub stand-in over TLS for the real service names, publishes the CA the
// fixtures trust, and exposes its control surface over plain HTTP. It also
// answers for the package registry and for the releases of Pi and Claude Code,
// from packages the harness fetched once, so that installing an agent on a test
// host does not download it every time.
package main

import (
	"crypto/sha256"
	"crypto/sha512"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/ric03uec/clawrium/backend/kernel/system/modelstub"
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "probe the running stand-in and exit")
	packages := flag.String("packages", "/srv/packages", "directory of package archives the registry name serves")
	caDir := flag.String("ca-dir", "/run/model-service-ca", "directory that receives ca.crt")
	flag.Parse()
	if *healthcheck {
		res, err := (&http.Client{Timeout: time.Second}).Get("http://127.0.0.1:9000/healthz")
		if err != nil || res.StatusCode != http.StatusNoContent {
			os.Exit(1)
		}
		return
	}
	certificate, ca, err := modelstub.Certificate(registryHost, releaseHost, claudeHost)
	if err != nil {
		log.Fatal(err)
	}
	// Rename into place so a waiting container never reads a partial file.
	staged := filepath.Join(*caDir, "ca.new")
	if err = os.WriteFile(staged, ca, 0o644); err != nil {
		log.Fatal(err)
	}
	if err = os.Rename(staged, filepath.Join(*caDir, "ca.crt")); err != nil {
		log.Fatal(err)
	}
	stub := modelstub.New()
	service := &http.Server{Addr: ":443", Handler: withClaude(*packages, withReleases(*packages, withRegistry(*packages, stub))), ReadHeaderTimeout: 5 * time.Second, TLSConfig: &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS12}}
	go func() { log.Fatal(service.ListenAndServeTLS("", "")) }()
	control := &http.Server{Addr: ":9000", Handler: stub.Control(), ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(control.ListenAndServe())
}

const (
	registryHost = "registry.npmjs.org"
	releaseHost  = "github.com"
	piArchive    = "pi-linux-x64.tar.gz"
	claudeHost   = "downloads.claude.ai"
)

// withClaude answers, for Claude Code's Linux build only, the two requests an
// install makes of a release: its manifest and its program. A release with no
// program in dir does not exist.
func withClaude(dir string, service http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != claudeHost {
			service.ServeHTTP(w, r)
			return
		}
		tail, ok := strings.CutPrefix(r.URL.Path, "/claude-code-releases/")
		version, file, found := strings.Cut(tail, "/")
		if !ok || !found || (file != "manifest.json" && file != "linux-x64/claude") {
			http.NotFound(w, r)
			return
		}
		program := filepath.Join(dir, "claude-"+filepath.Base(version)+"-linux-x64")
		if file != "manifest.json" {
			http.ServeFile(w, r, program)
			return
		}
		content, err := os.Open(program)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer content.Close()
		digest := sha256.New()
		if _, err = io.Copy(digest, content); err != nil {
			http.Error(w, "unreadable package", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"version": version, "platforms": map[string]any{
			"linux-x64": map[string]string{"checksum": fmt.Sprintf("%x", digest.Sum(nil))},
		}})
	})
}

// withReleases answers, for Pi's Linux build only, the two requests an install
// makes of a release: its checksums and its archive. A release with no archive
// in dir does not exist.
func withReleases(dir string, service http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != releaseHost {
			service.ServeHTTP(w, r)
			return
		}
		tail, ok := strings.CutPrefix(r.URL.Path, "/earendil-works/pi/releases/download/v")
		version, file, found := strings.Cut(tail, "/")
		if !ok || !found || (file != "SHA256SUMS" && file != piArchive) {
			http.NotFound(w, r)
			return
		}
		archive := filepath.Join(dir, "pi-"+filepath.Base(version)+"-linux-x64.tar.gz")
		if file == piArchive {
			http.ServeFile(w, r, archive)
			return
		}
		content, err := os.Open(archive)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer content.Close()
		digest := sha256.New()
		if _, err = io.Copy(digest, content); err != nil {
			http.Error(w, "unreadable package", http.StatusInternalServerError)
			return
		}
		fmt.Fprintf(w, "%x  %s\n", digest.Sum(nil), piArchive)
	})
}

// withRegistry answers, for the Codex platform packages only, the two requests
// an install makes: the version's metadata and its archive. A version with no
// archive in dir does not exist.
func withRegistry(dir string, service http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != registryHost {
			service.ServeHTTP(w, r)
			return
		}
		if version, ok := strings.CutPrefix(r.URL.Path, "/@openai/codex/-/"); ok {
			http.ServeFile(w, r, filepath.Join(dir, filepath.Base(version)))
			return
		}
		version, ok := strings.CutPrefix(r.URL.Path, "/@openai/codex/")
		if !ok || strings.Contains(version, "/") {
			http.NotFound(w, r)
			return
		}
		name := "codex-" + version + ".tgz"
		archive, err := os.Open(filepath.Join(dir, name))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer archive.Close()
		digest := sha512.New()
		if _, err = io.Copy(digest, archive); err != nil {
			http.Error(w, "unreadable package", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"dist": map[string]string{
			"tarball":   "https://" + registryHost + "/@openai/codex/-/" + name,
			"integrity": "sha512-" + base64.StdEncoding.EncodeToString(digest.Sum(nil)),
		}})
	})
}
