.PHONY: build test vet lint compose-verify https-verify client-build build-server build-cli gui-build frontend-deps kernel-build test-unit test-api test-cli test-ui test-release full-test release-artifacts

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

# Source builds for operators: these need only Docker, not Go or Node.
SERVER_PROJECT ?= clawrium-main

build-server:
	$(if $(wildcard build/.env),,$(error build/.env is missing: create it from build/.env.example))
	docker compose -p $(SERVER_PROJECT) -f build/docker-compose.yml --env-file build/.env build

build-cli:
	install -d -m 0700 bin
	docker run --rm --user "$$(id -u):$$(id -g)" --env HOME=/tmp --env GOPATH=/tmp/go --env GOCACHE=/tmp/go-build \
	  --volume "$(CURDIR):/src" --workdir /src golang:1.26-bookworm \
	  sh -ceu 'CGO_ENABLED=0 go build -trimpath -o bin/clawctl ./backend/client/cmd/clawctl'
	test -x bin/clawctl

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
	./scripts/run-test-tier.sh unit ./scripts/test-learning-contract.sh
	./scripts/run-test-tier.sh unit ./scripts/test-1172-contract.sh
	./scripts/run-test-tier.sh unit ./scripts/test-model-service-contract.sh
	./scripts/run-test-tier.sh unit ./scripts/test-ci-workflow.sh
	./scripts/run-test-tier.sh unit go vet ./backend/kernel/...
	./scripts/run-test-tier.sh unit go test -exec 'env HTTPS_PROXY=http://127.0.0.1:9' ./backend/kernel/...

test-api:
	./scripts/test-api-parallel.sh

test-cli:
	./scripts/test-cli-parallel.sh

test-ui:
	CLAWRIUM_UI_PART=all ./scripts/test-ui-parallel.sh

test-ui-frontend:
	CLAWRIUM_UI_PART=frontend ./scripts/test-ui-parallel.sh

test-ui-hosts:
	CLAWRIUM_UI_PART=hosts ./scripts/test-ui-parallel.sh

test-ui-hosts-initialize:
	CLAWRIUM_UI_PART=hosts-initialize ./scripts/test-ui-parallel.sh

test-ui-hosts-update:
	CLAWRIUM_UI_PART=hosts-update ./scripts/test-ui-parallel.sh

test-ui-hosts-delete:
	CLAWRIUM_UI_PART=hosts-delete ./scripts/test-ui-parallel.sh

test-ui-hosts-other:
	CLAWRIUM_UI_PART=hosts-other ./scripts/test-ui-parallel.sh

# Checks that protect tag publication but are not a pull-request product tier.
test-release:
	./scripts/run-test-tier.sh release ./scripts/test-verify-release-artifacts.sh
	./scripts/run-test-tier.sh release ./scripts/test-release-workflow.sh
	./scripts/run-test-tier.sh release ./scripts/verify-compose.sh
	./scripts/run-test-tier.sh release env CLAWRIUM_GUI_VERIFY_RUN_ID=release-$$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n') CLAWRIUM_GUI_VERIFY_PORT=18096 CLAWRIUM_GUI_VERIFY_SSH_PORT=18226 CLAWRIUM_GUI_VERIFY_LOG=$${TMPDIR:-/tmp}/clawrium-release-$$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n').log CLAWRIUM_GUI_VERIFY_EXIT=$${TMPDIR:-/tmp}/clawrium-release-$$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n').exit ./scripts/verify-gui-integration.sh

full-test: test-unit test-api test-cli test-ui test-release

release-artifacts:
	./scripts/verify-release-artifacts.sh
