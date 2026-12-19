.PHONY: build test vet lint compose-verify client-build

build:
	go build ./backend/kernel/cmd/clawrium-server
	CGO_ENABLED=0 go build ./backend/client/cmd/clawctl

client-build:
	CGO_ENABLED=0 go build ./backend/client/cmd/clawctl

test:
	go test ./...

vet:
	go vet ./...

lint: vet

compose-verify:
	./scripts/verify-compose.sh
