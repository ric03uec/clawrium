.PHONY: build test vet lint compose-verify client-build gui-build kernel-build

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
