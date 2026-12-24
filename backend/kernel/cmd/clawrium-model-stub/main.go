// The model-service container of the Compose test fixtures. It serves the
// modelstub stand-in over TLS for the real service names, publishes the CA the
// fixtures trust, and exposes its control surface over plain HTTP. It also
// answers for the package registry, from packages the harness fetched once, so
// that installing an agent on a test host does not download it every time.
package main

import (
	"crypto/sha512"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"flag"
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
	certificate, ca, err := modelstub.Certificate(registryHost)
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
	service := &http.Server{Addr: ":443", Handler: withRegistry(*packages, stub), ReadHeaderTimeout: 5 * time.Second, TLSConfig: &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS12}}
	go func() { log.Fatal(service.ListenAndServeTLS("", "")) }()
	control := &http.Server{Addr: ":9000", Handler: stub.Control(), ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(control.ListenAndServe())
}

const registryHost = "registry.npmjs.org"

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
