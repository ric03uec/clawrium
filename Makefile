.PHONY: build test vet lint compose-verify client-build

build:
	go build ./backend/kernel/cmd/clawrium-server
	go build ./backend/client/cmd/clawctl

client-build:
	go build ./backend/client/cmd/clawctl

test:
	go test ./...

vet:
	go vet ./...

lint: vet

compose-verify:
	./scripts/verify-compose.sh
