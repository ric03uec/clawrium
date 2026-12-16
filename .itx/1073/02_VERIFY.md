## hosts-inventory — 2026-12-11

```
make lint  → ✔ No ESLint warnings or errors
make test  → 37 files, 324 tests passed
pytest -k topology → 20 passed (2 new: status/last_seen)
```

Columns: Alias, Address, Agents, CPU, Memory, OS, Status, Last check.
`status` = "ready"/"pending" from `metadata.last_seen`; future timestamps clamped to "today".

## modal-seed patch — 2026-12-12

`make test-ui` → 38 files, 332 tests passed (10 new: host-detail-modal); diff 23651 bytes < 24576 limit.

## deep-link-seed patch — 2026-12-12

Applied `git show refs/heads/itx/1073-hosts-fast:.itx/1073/deep-link-seed.patch | git apply --index`.

Staged files (7): `gui/src/app/hosts/page.tsx`, `gui/src/app/hosts/page.test.tsx`, `gui/src/components/hosts/host-table.tsx`, `gui/src/components/hosts/host-table.test.tsx`, `gui/src/components/hosts/hosts-view.tsx`, `gui/src/components/hosts/hosts-view.test.tsx`, `gui/src/components/hosts/index.ts`.

`make test-ui` → 39 files, 339 tests passed (5 new: hosts-view deep-link + dismiss + unknown-alias; 2 new: host-table row/button click). Exit 0.

## metadata-api-seed patch — 2026-12-12

Applied `git show refs/heads/itx/1073-hosts-fast-90:.itx/1073/metadata-api-seed.patch | git apply --index`.

Staged files (4): `src/clawrium/core/keys.py`, `src/clawrium/gui/routes/topology.py`, `tests/test_gui_topology_providers.py`, `.itx/1073-hosts-fast-90/itx.yaml`. Diff 21072 bytes < 24576 limit.

`make test-py PYTEST_ADDOPTS=tests/test_gui_topology_providers.py` → 33 passed in 1.01s. Exit 0.

`GET /api/fleet/topology` now returns `labels` and optional `ssh_key` (`type`, `fingerprint`) per host. Missing/invalid keys yield empty metadata; no key material or paths exposed.

## metadata-render patch — 2026-12-12

Added `labels?: Record<string,string>|null`, `ssh_key_type?`, `ssh_key_fingerprint?` to `TopologyHost` in `gui/src/lib/types.ts` to match the `/api/fleet/topology` contract (B1). `host-detail-modal.tsx` renders all label key-value pairs via `Object.entries(host.labels)` with bidi-control stripping via `stripBidi()` (W1). Added 3 new fixture tests in `host-detail-modal.test.tsx`: API-shaped populated metadata, legacy host (fields absent), bidi regression.

`make test-ui` → 39 files, 342 tests passed (3 new). Exit 0.

## connectivity API verification

Applied the connectivity API seed patch. Initial GUI and CLI test attempts failed to build the editable package because the generated `src/clawrium/gui/frontend` directory was absent; a temporary ignored placeholder allowed testing without a frontend build.

- `timeout 180s make test-py PYTEST_ADDOPTS=tests/test_gui_routes_hosts.py` → 12 passed, exit 0.
- `timeout 180s make test-py PYTEST_ADDOPTS=tests/cli/clawctl/host/test_validate.py` → 6 passed, exit 0.
- Focused Ruff check on changed Python files → passed. Pytest reported unrelated temporary-directory cleanup warnings.

## Edit address API verification

- `timeout 180s make test-py PYTEST_ADDOPTS=tests/test_gui_routes_hosts.py` initially failed (exit 2): the editable build requires the absent generated `src/clawrium/gui/frontend` directory.
- After creating an ignored temporary frontend placeholder, the same command passed: 16 tests, exit 0, in 1.16s. Pytest reported a pre-existing lifecycle SyntaxWarning and temporary-directory cleanup warnings.
- Fixture-only tests cover a successful primary address change and invalid/conflicting requests without a hosts.json write.

## Remove host API verification

- `timeout 180s make test-py PYTEST_ADDOPTS=tests/test_gui_routes_hosts.py` → 22 passed, exit 0, in 1.17s after creating the ignored frontend directory required for the editable build.
- Fixture-only tests mock record and key deletion and cover alias resolution, key ID fallback, missing host, record removal failure, and key deletion failure. Pytest reported an existing lifecycle SyntaxWarning and temporary-directory cleanup warnings.

## Connectivity modal verification

- `timeout 180s make test-ui` → exit 0; 39 files, 347 tests passed. Mocked fetch tests exercise both POST endpoints, real healthy/unhealthy results, simulated failure labeling, and request failures.
- `cd gui && npx tsc --noEmit --pretty false` → exit 2 on existing unrelated errors in `overview-tab.test.tsx` and `visual-system.test.ts`; no errors reported in the changed files. No live fleet operations were performed.

## Edit address modal verification

- `timeout 180s make test-ui` initially exited 2: the new test needed a dialog mock and the input needed the design-system component. After fixing both, the same command passed: 40 files, 349 tests, exit 0.
- Fixture-backed component tests exercise the PATCH request, refreshed table and modal, retained labels and secondary address, and failed-edit feedback without a refresh.
- `make lint-ui` passed. `npx tsc --noEmit --pretty false` exited 2 on the existing unrelated errors in `overview-tab.test.tsx` and `visual-system.test.ts`; no changed-file errors were reported. No live fleet operations were performed.

## Remove host modal verification

- `timeout 180s make test-ui` → exit 0; 40 files and 353 tests passed.
- Mocked tests cover cancellation, confirmed DELETE with encoded host ID, failure feedback and retention, and closing and refreshing after success. No live fleet operations were performed.

## Agents host tiles verification

- `timeout 180s make test-ui` → exit 0; 41 files and 354 tests passed. A fixture verifies inventory host cards, links, an empty host, and the absence of a React Flow canvas.

## Retired topology page verification

- Decision: `/topology` returns 404, not a redirect or SPA fallback; use the Agents graph tab and Agent detail instead. The server also rejects stale `topology.html` exports. `/api/fleet/topology` remains available for existing reads.
- Agent detail already shows the modal's identity, status, model, provider, version and uptime. The provider endpoint is the only newly moved field: fixture tests cover its presence, absence and selection by agent key.
- `timeout 180s make test-ui` → exit 0; 41 files, 356 tests passed. Earlier attempts exposed the retired PageHeader contract and a missing test mock, both corrected. React reported an existing duplicate-key warning in Agent detail.
- `timeout 45s make test-py PYTEST_ADDOPTS=tests/test_gui_server_static.py` → 5 passed, exit 0, including 404 with a stale export. The first attempt failed because the generated frontend directory was absent; a temporary ignored placeholder enabled the retry and was removed. Pytest reported temporary-directory cleanup warnings. No live fleet operations were performed.

## Full Python suite verification

- `timeout 240s make test-py` **failed**, exit 2 (`make`: pytest error 1). Wall time: 157.464s; pytest time: 154.74s. Collected 4310: 4297 passed, 6 failed, 7 skipped; 9 warnings.
- An empty ignored `src/clawrium/gui/frontend` directory was created for editable installation; no production export was built. The suite used its test fixtures, not live fleet operations.
- All six failures were in `tests/test_gui_removed_routes.py`. The following returned 404 instead of the asserted 405 (`:58`): `POST /api/agents/some-agent/chat`, `PUT /api/agents/some-agent/memory/test.txt`, and `POST /api/agents/some-agent/exec`. The following returned 404 instead of the asserted SPA-shell 200 (`:72`): `GET /api/agents/some-agent/chat/info`, `GET /api/agents/some-agent/memory`, and `GET /api/agents/some-agent/memory/test.txt`. These observations do not establish the cause of the failures.
- Pytest additionally emitted temporary-directory cleanup warnings (`OSError: [Errno 39] Directory not empty`). This run is superseded by the publication verification using the production export below.

## UI, lint, and TypeScript verification

- `timeout 180s make test-ui` passed (exit 0): 36 files, 266 tests. A React duplicate-key warning remains in the agent page test.
- `timeout 60s make lint` initially failed because the editable build required the missing `src/clawrium/gui/frontend` directory. Created that empty directory, which is ignored by `.gitignore`; the next run exposed an import lint error. Split the imports in `tests/test_gui_topology_providers.py`; the final run passed (exit 0), including Ruff and ESLint.
- The GUI type check initially failed. ITX removed an unsupported health-fixture field; publication verification removed the seven redundant dotAll regex flags. The ES2017 target and the assertions are unchanged.

## Publication verification

- `make build-ui` passed, including the production TypeScript check. The static export contains `/hosts` and `/agents` but no `/topology` page.
- `make lint` passed (Ruff and ESLint). The Python suite passed with the actual export present: 4,312 passed, 2 skipped. The final GUI suite passed: 271 tests in 36 files. The Python failures in the placeholder-only run are superseded by this result.
- The final test-only review follow-up added direct host update and removal-helper checks. The focused host CLI and API suites passed all 65 tests, and lint passed again.
- `npm run test:e2e:ci` in `gui/` passed all nine Chromium acceptance tests after updating the old Name-column and React Flow assertions. The browser suite verifies all eight Hosts columns, opening details from the table, and the Agents Graph tab's host cards.
- The populated, loading, error and empty inventory states were verified in the Agents Graph tab. Browser-visible probe failures use fixed messages. CLI output and displayed identifiers are sanitized while requests retain the original host identifier. No live fleet operations were run.

| Acceptance criterion | Evidence |
| --- | --- |
| Searchable and sortable Hosts table with all eight columns | `host-table.test.tsx`, shared `data-table.test.tsx` |
| Row click and deep link open the four-section detail modal | `hosts-view.test.tsx`, `host-detail-modal.test.tsx` |
| Labels and multiple addresses appear with host details | `host-detail-modal.test.tsx`, `test_gui_topology_providers.py`, `test_label_alias_address.py` |
| Re-verify runs existing validation and simulation avoids SSH and writes | `test_gui_routes_hosts.py`, `test_validate.py`, `host-detail-modal.test.tsx` |
| Edit preserves identity and other addresses; Remove requires confirmation | `test_gui_routes_hosts.py`, `edit-address.test.tsx`, `host-detail-modal.test.tsx` |
| Agents uses host cards; old `/topology` returns 404 | `agents/page.test.tsx`, `test_gui_server_static.py`, production export |
| Graph implementation removed; shared utilities and Agent detail retained | Static export and retained utility tests, `agents/page.test.tsx`, `overview-tab.test.tsx` |
