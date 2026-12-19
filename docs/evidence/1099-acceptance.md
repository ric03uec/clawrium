# #1099 release acceptance evidence

Final source under review: `c9009ead0dced4dc56efb80fdb2d1d64e05519a9`.
The expensive runtime suite was recorded at
`b9ecbab7001b3ec799d7f7250602e8dd356fb5d6`; the final delta is limited to the
release-identity guard and evidence, which have their own retained fixtures.
Evidence logs are sanitized: they contain no passwords, cookies, DSNs, or key
material.

| #1099 acceptance criterion | Status before publication | Evidence / boundary |
| --- | --- | --- |
| Versioned server image and build-free Compose install | publication pending | `1099-artifacts-b9ecbab7.exit` is `0` for the source-free Compose verifier; the actual GHCR image is intentionally not published on this branch. |
| Versioned Linux/macOS `clawctl` assets and checksums | publication pending | verifier exit `0` cross-builds four CGO-disabled artifacts and verifies `checksums.txt`; release assets await tag publication. |
| Server, CLI, and GUI agree on release version | passed locally | artifact verifier exit `0` checks CLI `version`, `/healthz`, and an authenticated served GUI footer for `26.12.1`. |
| Self-sufficient clean-machine instructions | documented; external hand check pending | `docs/release.md` covers separate private URI/dotenv-safe DB/admin generation, no-source Compose, architecture selection, checksums, and writable client installation; `1099-install-doc-validation.md` records isolated `0600`/length/distinctness validation. |
| One documented local full-suite command | passed | `1099-final-gates-b9ecbab7.log` records `make full-test exit=0`. |
| Real server/database, sign-in/password/CLI end-to-end | passed | the full suite invokes the owned #1098 integration harness. |
| Disposable SSH target | passed | the same harness proves the ephemeral key-only SSH target accepts the test key and rejects unauthorized/password access. |
| Automatic proposed-change suite; failure blocks release | implemented; matching CI pending | CI runs `make full-test`; executable local guard fixtures reject branch, wrong-version, and non-main refs. GitHub `needs: gate` blocking is structurally reviewed, not locally simulated. |
| Repeatable documented release process | implemented; publication pending | release workflow performs trusted-tag guard, full/artifact gates, immutable preflight, multiarch build; docs prohibit tag/image/release overwrite and describe retry boundaries. |

Linux runtime coverage is exercised locally and in CI. macOS client artifacts are
cross-compiled and checksum-verified on Linux; macOS runtime installation remains
a post-publication maintainer hand check. Published image availability, release
asset visibility, external clean-machine install, and maintainer review are
intentionally pending: no image, tag, release, or asset is published from this
feature branch.

Manual self-attestation/coordinator review applies because no repository
review-rating configuration was found. The issue-mandated final owner hand
verification remains pending after merged-tag publication: workflow URL, image
digest, asset checksums, health/client/authenticated-GUI versions, and a clean
no-source install must be recorded without claiming publication from this branch.
