FROM node:22-bookworm-slim AS frontend
ARG CLAWRIUM_VERSION=26.12.5
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY next.config.ts tsconfig.json postcss.config.mjs ./
COPY src ./src
COPY public ./public
RUN NEXT_PUBLIC_CLAWRIUM_VERSION="$CLAWRIUM_VERSION" npm run build

FROM golang:1.26-bookworm AS build
ARG KERNEL_SCHEMA_VERSION=24
ARG CLAWRIUM_VERSION=26.12.5
WORKDIR /src
COPY go.mod go.sum* ./
RUN go mod download
COPY . .
COPY --from=frontend /src/out ./backend/kernel/apps/gui/web
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.schemaVersion=${KERNEL_SCHEMA_VERSION} -X github.com/ric03uec/clawrium/backend/system/version.Release=${CLAWRIUM_VERSION}" -o /out/clawrium-server ./backend/kernel/cmd/clawrium-server
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/clawrium-admin ./backend/kernel/cmd/clawrium-admin

FROM debian:bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ansible openssh-client ca-certificates curl && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/clawrium-server /usr/local/bin/clawrium-server
COPY --from=build /out/clawrium-admin /usr/local/bin/clawrium-admin
ENV CLAWRIUM_KEY_PATH=/var/lib/clawrium/key/encryption.key
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/clawrium-server"]
