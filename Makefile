.PHONY: build test vet lint compose-verify

build:
	go build ./backend/kernel/cmd/clawrium-server

test:
	go test ./...

vet:
	go vet ./...

lint: vet

compose-verify:
	./scripts/verify-compose.sh
