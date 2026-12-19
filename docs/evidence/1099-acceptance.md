# #1099 release acceptance evidence

Source under review: `4fb115fdf7fc47ab571aa1aa02dbf0dedc871675` plus the
uncommitted hardening changes recorded by the final gate log. Evidence logs are
sanitized: they contain no passwords, cookies, DSNs, or key material.

| AC | Status before publication | Evidence / boundary |
| --- | --- | --- |
| 1. Complete local suite | pending final run | `1099-final-gates.log` records the exact command and exit. |
| 2. Frontend and Go checks | pending final run | `make full-test` runs npm lint/test/build, vet, tests and both Go builds. |
| 3. Real Compose, GUI, clawctl, SSH | pending final run | `make full-test` invokes the owned #1098 integration harness. |
| 4. Release-shaped clients/checksums | pending final run | artifact verifier cross-builds four CGO-disabled clients and checks checksums. |
| 5. Source-free install and version agreement | pending final run | verifier builds a labelled image, uses copied `compose.install.yaml`, then checks health and authenticated GUI footer. |
| 6. Ownership and failure paths | passed | `scripts/test-verify-release-artifacts.sh` covers existing project/image/marker, inventory failure, and partial startup cleanup without Docker. |
| 7. Publication trust gate | implemented; publication pending | workflow validates tag/ref/version/main ancestry, runs full and artifact gates, then preflights immutable artifacts. |
| 8. Immutable publication behavior | implemented; publication pending | workflow refuses existing release/image; docs prohibit force tags and describe a same-tag, absent-only retry. |
| 9. Operator install and hand check | documentation complete; runtime/publication pending | `docs/release.md` supplies URI-safe password generation, selected-platform client download, checksum, writable install location, and post-merge checks. |

Linux runtime coverage is exercised locally and in CI. macOS client artifacts are
cross-compiled and checksum-verified on Linux; macOS runtime installation remains
a post-publication maintainer hand check. Published image availability, release
asset visibility, external clean-machine install, and maintainer review are
intentionally pending: no image, tag, release, or asset is published from this
feature branch.

Manual review fallback: no repository review-rating configuration was found, so
the maintainer must record a normal PR review against the final commit and verify
the workflow URL, image digest, all asset checksums, health version, client
version, and authenticated GUI footer after merge/tag publication.
