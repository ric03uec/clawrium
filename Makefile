.PHONY: build test vet lint compose-verify https-verify client-build gui-build frontend-deps kernel-build test-unit test-api test-cli test-ui test-release full-test release-artifacts

# CI installs browser dependencies before Playwright; callers that already did
# the immutable install may set NPM_CI=: without weakening the local target.
NPM_CI ?= npm ci

frontend-deps:
	$(NPM_CI)

gui-build: frontend-deps
	npm run build
	rm -rf backend/kernel/apps/gui/web/*
	cp -a out/. backend/kernel/apps/gui/web/

kernel-build: gui-build
	go build ./backend/kernel/cmd/clawrium-server

build: kernel-build
	CGO_ENABLED=0 go build ./backend/client/cmd/clawctl

client-build:
	CGO_ENABLED=0 go build ./backend/client/cmd/clawctl

test: gui-build
	go test ./...

vet:
	go vet ./...

lint: vet

compose-verify:
	./scripts/verify-compose.sh

https-verify:
	./scripts/verify-https.sh

https-verify-fixtures:
	./scripts/test-verify-https-ownership.sh
	./scripts/test-https-entrypoint.sh

# These targets are intentionally disjoint. Each one is independently runnable
# on a checkout; full-test remains the complete local and release gate.
test-unit:
	# Kernel GUI embed contracts require the generated production export.
	./scripts/run-test-tier.sh unit $(MAKE) gui-build
	./scripts/run-test-tier.sh unit go vet ./backend/kernel/...
	./scripts/run-test-tier.sh unit go test ./backend/kernel/...

test-api:
	./scripts/run-test-tier.sh api ./scripts/verify-host-operations.sh
	./scripts/run-test-tier.sh api ./scripts/test-verify-https-ownership.sh
	./scripts/run-test-tier.sh api ./scripts/test-https-entrypoint.sh
	./scripts/run-test-tier.sh api ./scripts/verify-https.sh

test-cli:
	# The isolated host-operation CLI fixture is enabled by its explicit URL/password environment.
	@if [ -n "$$CLAWRIUM_HOSTOPS_URL" ]; then ./scripts/verify-host-operations-cli.sh; fi
	./scripts/run-test-tier.sh cli go vet ./backend/client/...
	./scripts/run-test-tier.sh cli go test ./backend/client/...
	./scripts/run-test-tier.sh cli go build ./backend/kernel/cmd/clawrium-server
	./scripts/run-test-tier.sh cli env CGO_ENABLED=0 go build ./backend/client/cmd/clawctl
	# app_test drives clawctl's sign-in/status/logout commands over httptest HTTP.

test-ui:
	./scripts/run-test-tier.sh ui $(NPM_CI)
	./scripts/run-test-tier.sh ui npm run lint
	./scripts/run-test-tier.sh ui npm run test
	./scripts/run-test-tier.sh ui npm run build
	./scripts/run-test-tier.sh ui ./scripts/test-docker-context.sh
	./scripts/run-test-tier.sh ui ./scripts/test-verify-gui-integration.sh
	./scripts/run-test-tier.sh ui ./scripts/test-browser-export.sh

# Checks that protect tag publication but are not a pull-request product tier.
test-release:
	./scripts/run-test-tier.sh release ./scripts/test-verify-release-artifacts.sh
	./scripts/run-test-tier.sh release ./scripts/test-release-workflow.sh
	./scripts/run-test-tier.sh release ./scripts/verify-compose.sh
	./scripts/run-test-tier.sh release env CLAWRIUM_GUI_VERIFY_RUN_ID=release-$$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n') CLAWRIUM_GUI_VERIFY_PORT=18096 CLAWRIUM_GUI_VERIFY_SSH_PORT=18226 CLAWRIUM_GUI_VERIFY_LOG=$${TMPDIR:-/tmp}/clawrium-release-$$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n').log CLAWRIUM_GUI_VERIFY_EXIT=$${TMPDIR:-/tmp}/clawrium-release-$$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n').exit ./scripts/verify-gui-integration.sh

full-test: test-unit test-api test-cli test-ui test-release

release-artifacts:
	./scripts/verify-release-artifacts.sh
