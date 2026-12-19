// clawrium-admin is deliberately a machine-local recovery tool. It is not an
// HTTP endpoint and is available only to an operator who can execute inside
// the server container (or otherwise access the stack's private network).
package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ric03uec/clawrium/backend/kernel/apps/access"
)

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: clawrium-admin initial-password | reset-password --password-stdin")
}

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, env("DATABASE_URL", "postgres://clawrium:clawrium@db:5432/clawrium?sslmode=disable"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "connect database:", err)
		os.Exit(1)
	}
	defer pool.Close()
	if os.Args[1] == "initial-password" {
		if len(os.Args) != 2 {
			usage()
			os.Exit(2)
		}
		key, err := os.ReadFile(env("CLAWRIUM_KEY_PATH", "/var/lib/clawrium/key/encryption.key"))
		if err != nil {
			fmt.Fprintln(os.Stderr, "read installation key:", err)
			os.Exit(1)
		}
		if err := access.New(pool, env("CLAWRIUM_INITIAL_PASSWORD_PATH", "/var/lib/clawrium/key/initial-admin-password"), key).ConsumeInitialPassword(ctx, os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if os.Args[1] != "reset-password" || len(os.Args) != 3 || os.Args[2] != "--password-stdin" {
		usage()
		os.Exit(2)
	}
	password, err := io.ReadAll(io.LimitReader(os.Stdin, 1025))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if err := access.New(pool, env("CLAWRIUM_INITIAL_PASSWORD_PATH", "/var/lib/clawrium/key/initial-admin-password"), nil).ResetPassword(ctx, string(password)); err != nil {
		fmt.Fprintln(os.Stderr, "reset password:", err)
		os.Exit(1)
	}
	fmt.Fprintln(os.Stdout, "admin password reset; all sessions were revoked")
}
