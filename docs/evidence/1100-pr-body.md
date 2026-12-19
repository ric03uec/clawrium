## Summary

Adds Caddy-based managed HTTPS deployment overlays, deliberate internal and
operator-supplied certificate alternatives, and Secure session cookies for
HTTPS deployments. The candidate release is `26.12.2`; `v26.12.1` remains
immutable and is not claimed to include this behavior.

## Testing

- `make test`
- `make lint`
- `make build`
- Compose rendering for local/internal and install/managed overlays

## Security checklist

- [x] Server and database host publication is removed in HTTPS overlays.
- [x] HTTPS session cookies are `Secure`, `HttpOnly`, and `SameSite=Strict`.
- [x] Proxy headers are not used to infer TLS/authentication state.
- [x] Supplied certificate and key mounts are read-only.
- [x] Existing `v26.12.1` tags/assets are untouched.
- [ ] Controlled renewal, supplied-PEM runtime, and public-domain hand checks remain pending.
