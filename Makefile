.PHONY: build test vet lint compose-verify https-verify client-build gui-build kernel-build full-test release-artifacts

gui-build:
	npm ci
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

# This is the one local command required before a release. It keeps the
# immutable GUI checks, Go checks, real Postgres/HTTP/CLI verification, and
# the disposable SSH handshake together.
full-test:
	npm ci
	npm run lint
	npm run test
	$(MAKE) gui-build
	go vet ./...
	go test ./...
	go build ./backend/kernel/cmd/clawrium-server
	CGO_ENABLED=0 go build ./backend/client/cmd/clawctl
	./scripts/test-docker-context.sh
	./scripts/test-verify-gui-integration.sh
	./scripts/test-verify-release-artifacts.sh
	./scripts/test-release-workflow.sh
	./scripts/test-verify-https-ownership.sh
	./scripts/test-https-entrypoint.sh
	./scripts/verify-https.sh
	run_id=full-$$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n'); CLAWRIUM_VERIFY_RUN_ID=$$run_id CLAWRIUM_VERIFY_PORT=18097 ./scripts/verify-compose.sh
	run_id=full-$$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n'); CLAWRIUM_GUI_VERIFY_RUN_ID=$$run_id CLAWRIUM_GUI_VERIFY_PORT=18096 CLAWRIUM_GUI_VERIFY_SSH_PORT=18226 CLAWRIUM_GUI_VERIFY_LOG=$${TMPDIR:-/tmp}/clawrium-$$run_id.log CLAWRIUM_GUI_VERIFY_EXIT=$${TMPDIR:-/tmp}/clawrium-$$run_id.exit ./scripts/verify-gui-integration.sh

release-artifacts:
	./scripts/verify-release-artifacts.sh
