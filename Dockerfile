FROM golang:1.26-bookworm AS build
ARG KERNEL_SCHEMA_VERSION=2
WORKDIR /src
COPY go.mod go.sum* ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.schemaVersion=${KERNEL_SCHEMA_VERSION}" -o /out/clawrium-server ./backend/kernel/cmd/clawrium-server

FROM debian:bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ansible openssh-client ca-certificates curl && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/clawrium-server /usr/local/bin/clawrium-server
ENV CLAWRIUM_KEY_PATH=/var/lib/clawrium/key/encryption.key
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/clawrium-server"]
