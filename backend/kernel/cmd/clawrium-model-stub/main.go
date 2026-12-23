// The model-service container of the Compose test fixtures. It serves the
// modelstub stand-in over TLS for the real service names, publishes the CA the
// fixtures trust, and exposes its control surface over plain HTTP.
package main

import (
	"crypto/tls"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/ric03uec/clawrium/backend/kernel/system/modelstub"
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "probe the running stand-in and exit")
	caDir := flag.String("ca-dir", "/run/model-service-ca", "directory that receives ca.crt")
	flag.Parse()
	if *healthcheck {
		res, err := (&http.Client{Timeout: time.Second}).Get("http://127.0.0.1:9000/healthz")
		if err != nil || res.StatusCode != http.StatusNoContent {
			os.Exit(1)
		}
		return
	}
	certificate, ca, err := modelstub.Certificate()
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
	service := &http.Server{Addr: ":443", Handler: stub, ReadHeaderTimeout: 5 * time.Second, TLSConfig: &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS12}}
	go func() { log.Fatal(service.ListenAndServeTLS("", "")) }()
	control := &http.Server{Addr: ":9000", Handler: stub.Control(), ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(control.ListenAndServe())
}
