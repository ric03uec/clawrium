# Issue #1083 — Core: 10 single-auth provider types + pricing-aware default model

Parent: #1070 (`.itx/1070/00_PLAN.md`). Blocks #1084, #1085, #1086, #1087.

## Overview

Deliver in two PRs so `main` works after each one:

- **PR A (additive):** pricing metadata, `select_default_model`, fetchers, transactional create helper. No type id changes.
- **PR B (breaking):** swap the registry to the 10 ids and update every consumer in the same PR.

Do not cut a release between PR B and #1087, which carries the operator docs.

## Findings that change the issue's scope

1. **Editing `core/providers/` alone breaks the CLI and GUI.** `cli/clawctl/provider.py`, `cli/clawctl/agent/provider.py`, `gui/routes/providers.py` and `core/validation.py` import names this issue deletes. `core/render.py`, `install.py`, `lifecycle.py` and `pi.py` compare literal old ids, so a renamed provider would be rejected at sync. The issue's own grep criterion also covers `render.py` and `validation.py`. PR B therefore includes the id swap in all consumers; new CLI/GUI *behaviour* stays in #1084/#1086.
2. **The price tier as specified picks an embedding model for OpenAI.** In models.dev today the cheapest OpenAI entry is `text-embedding-3-small` ($0.02/1M), and its output modality is reported as `text`. Modality alone cannot filter it.
3. **The price tier picks a `:free` model for OpenRouter** (several are 0/0). Accepted, see D2.
4. **OpenAI, Anthropic and Bedrock list APIs return no price.** Prices must be joined from bundled `models.json`. models.dev has no default/recommended field either, so tier 2 fires only if an upstream API supplies one.
5. **OpenRouter `GET /api/v1/models` is public** (200 without a key; checked), so it cannot validate a key. `GET /api/v1/models/user` returns 401 without one, and is one call.
6. **`boto3` is not a dependency.** `fetch_bedrock_models` needs SigV4 and SSO profile support.
7. **Removing `openai-codex` removes Pi's shipped Codex OAuth support** (#1040), including its attach/detach flow and `PI_CODEX_MODELS`. The parent plan left this unverified.
8. **The GUI source is in this repo** (`gui/src/`), contrary to the parent plan and #1086. `add-provider-modal.tsx`, `edit-provider-modal.tsx` and `provider-brands.ts` compare old ids.

## Decisions (confirmed by owner)

| # | Decision |
|---|---|
| D1 | Keep Codex auth for both Codex and Pi agents. Pi accepts `codex-oauth`; `core/pi.py` still passes Pi's own `--provider openai-codex`. The record may carry a `default_model` from `PI_CODEX_MODELS`. Codex agents ignore it. |
| D2 | Free (0/0) models are eligible in the price tier and may become the default, as #1070 specifies. |
| D3 | Add `boto3` as a runtime dependency, imported inside the fetcher only. |
| D4 | No fleet migration; providers are reinitialized. Keep stored keys and the existing JSON stores (`secrets.json`, `providers.json`, `hosts.json`) so this needs no re-entry of credentials. |

## Design

### Registry and family

```python
"openai-api-key": {"auth_method": "api-key", "family": "openai", "endpoint": "https://api.openai.com/v1"}
```

| id | auth_method | family |
|---|---|---|
| `anthropic-api-key` | `api-key` | `anthropic` |
| `openai-api-key` | `api-key` | `openai` |
| `openrouter-api-key` | `api-key` | `openrouter` |
| `ollama` | `url` | `ollama` |
| `vllm` | `url+api-key` | `vllm` |
| `claude-code-oauth` | `oauth-import` | `claude-code` |
| `claude-code-api-key` | `api-key` | `claude-code` |
| `codex-oauth` | `oauth-import` | `codex` |
| `bedrock-sso` | `aws-sso` | `bedrock` |
| `bedrock-access-keys` | `aws-static-keys` | `bedrock` |

- Registry ids live in `providers.json`, the CLI/GUI, and the per-agent support table.
- `family` is what renderers, templates and playbooks branch on. It is resolved once wherever a record becomes `ProviderInputs` or an overlay. Existing `provider.type == 'openrouter'` template branches keep working, and on-host output stays byte-identical for surviving families.
- The support gate uses registry ids: hermes and openclaw accept `bedrock-access-keys` only; Pi accepts `bedrock-sso` only.
- `validate_provider_type` lists the 10 ids in registry order.
- Loading a removed id does not crash or delete the record. `get`/`delete` still work; render fails with a "re-register" message naming the new id where one exists.
- Pi's existing `openai-codex` records reinitialize as `codex-oauth`.

### Selection chain

`select_default_model(models)` raises `NoModelsAvailableError` on an empty list. Otherwise:

1. `price`: among models not known to be non-text, with input and output prices known (zero counts as known), lowest `(input, output)`. List order breaks exact ties.
2. `recommended`: first with `default is True`.
3. `first-text`: first with `text_capable is True`.
4. `first`: first returned.

`text_capable` is tri-state. It is `False` for embedding/rerank/moderation ids and for any model with a non-text output; `None` when unknown. ollama and vLLM report no modality, so there it is derived from the id: `False` on an exclusion match, otherwise `True`. An embedding model listed first is therefore skipped. Catalog entries with upstream status `deprecated` are excluded from tier 1.

Prices are USD per 1K tokens: models.dev is per 1M (divide by 1000); OpenRouter is per token (multiply by 1000). Negative OpenRouter prices mean variable and become `None`.

### Fetchers

All return `list[ModelInfo]` and raise `ProviderValidationError` carrying the upstream body text. Never include the credential in the message.

| Fetcher | Call | Price source |
|---|---|---|
| `fetch_openai_models` | `GET /v1/models`, Bearer | catalog join |
| `fetch_anthropic_models` | `GET /v1/models`, `x-api-key` + `anthropic-version`, paginated | catalog join |
| `fetch_openrouter_models` | `GET /api/v1/models/user`, Bearer | response |
| `fetch_vllm_models` | `GET {base}/v1/models`, Bearer | none |
| `fetch_ollama_models` | `GET {base}/api/tags` | none |
| `fetch_bedrock_models` | `list_foundation_models` (profile session or static keys) | catalog join |

- Keep `allow_redirects=False` so a bearer is never forwarded, and the metadata-endpoint block for both URL types.
- Bedrock: keep only `ACTIVE` text-output models with `ON_DEMAND` inference, so the default is callable without an inference profile.
- vLLM: copy `max_model_len` into `context_window` when present. The renderers must keep honouring a stored `context_window` (#831).
- OAuth types have no provider-scoped credential, so they have no fetcher; the `claude-code-*` buckets supply models. `claude-code-api-key` validates through `fetch_anthropic_models`.
- Existing `fetch_ollama_models` callers (CLI and GUI) use `list[str]`; update them in PR A.

### Transactional create

`create_provider(record, *, api_key=None, aws_credentials=None)` in `storage.py`, under the providers lock: check duplicate → write secrets → write record. If any step fails, restore the previous secret entries, leave `providers.json` untouched, and re-raise.

This writes secrets before the record, the reverse of the issue comment. The required outcome is the same (`get_provider(name) is None`, `providers.json` byte-identical) with no window where a record exists without its secret. It also covers the AWS case where only the first of two secrets is written.

Optional record fields `available_models`, `available_models_cached_at` and `selected_via` pass through storage unchanged.

### Reinitialize without re-entering keys

Secrets are stored under `provider:<name>` and agents reference providers by name, so re-registering under the **same name** can keep both.

- Nothing in the upgrade deletes or rewrites `secrets.json`, `providers.json` or `hosts.json`.
- `create_provider` treats an existing record with a removed type as replaceable instead of a duplicate. A record with a valid new type is still a duplicate.
- When no credential is passed, it reuses the stored secret if it matches the new `auth_method` (API key, or both AWS keys). The old `endpoint` and `region` are reused the same way.
- Before the first replacement, copy `providers.json` once to `providers.json.pre-1070.bak` (mode 0600).
- A failed replacement restores the old record and secrets byte-for-byte.
- Do not tell operators to `delete` first: `delete` removes the stored key. CHANGELOG must say so.
- Agent-scoped OAuth documents (Claude, Codex, Pi) are not touched.

#1084 must keep this behaviour when it rewrites `create`, including running live validation against the reused key.

## Steps

### PR A — additive

1. `core/providers/models.py`: extend `ModelInfo` with optional fields; add `select_default_model`, `NoModelsAvailableError`.
2. `scripts/refresh_model_catalog.py`: emit price, `text_capable` and deprecated status; regenerate `models.json` with **existing** bucket names. `models.json` is generated, so the script must change with it. The script currently has no `opencode*` mapping; preserve those two buckets until PR B.
3. `core/providers/storage.py`: `ProviderValidationError`, five new fetchers, ollama return-type change, `create_provider`.
4. `pyproject.toml` / `uv.lock`: `boto3` (D3).
5. Tests for the above; CHANGELOG `### Added`.

### PR B — breaking swap

1. `core/providers/storage.py`, `__init__.py`: 10-entry registry, `family` lookup; delete LiteLLM/OpenCode constants, errors and helpers; fold the `openai-codex` type into `codex-oauth` (D1); add stale-record replacement to `create_provider`.
2. `scripts/refresh_model_catalog.py`, `models.json`: new bucket names; drop `vertex`, `zai`, `opencode*`; add `vllm`, `claude-code-oauth`, `claude-code-api-key`. Both bedrock ids resolve to the same model list.
3. Core consumers: `render.py` (support tables, credential fetch, litellm → vllm branches, opencode/zai removal), `install.py`, `lifecycle.py`, `validation.py`, `pi.py`, `openclaw_sandbox.py`, `lifecycle_canonical.py` (comments).
4. `platform/registry/`: hermes, zeroclaw and openclaw templates, openclaw `configure*.yaml`, `verify_config.py`. Linux and macOS playbooks change together.
5. CLI and GUI routes: id swap, plus `create` routed through `create_provider` so stored keys are reused. Pi attach/detach/configure accept `codex-oauth`. `provider.py` keeps its current flags (`--litellm-url` serves `vllm` until #1084). `/api/providers/types` keeps its boolean fields, derived from `auth_method`, until #1086.
6. `gui/src/`: id swap in the two modals and `provider-brands.ts`.
7. `scripts/generate_provider_docs.py`: map new ids to the existing doc files until #1087 renames them.
8. Tests and fixtures; CHANGELOG `### BREAKING` with the old → new id table and same-name re-registration steps.

`claude-code-api-key` can be registered after PR B but not attached: `core/claude_credentials.py` already has an API-key mode, but no subtask wires attach to it. Add that to #1085.

## Test strategy

**PR A**
- `tests/test_core_providers_models.py`: tier table; output-price tie-break; embedding cheaper than any chat model is not chosen; free model chosen when cheapest; negative price; deprecated skipped; empty list raises.
- `tests/test_core_providers_validation.py` (new): per-fetcher success, 401, timeout, malformed body; error text preserved; credential absent from the error; OpenRouter uses the authenticated endpoint.
- Same file, rollback: API-key write fails; second AWS secret write fails; record write fails. Assert `providers.json` is byte-identical and no new secret remains.

**PR B**
- `tests/test_core_providers.py`: exactly 10 ids; old ids rejected with all 10 listed; `auth_method` per id; stale record stays loadable and deletable.
- `tests/core/test_render.py`, `tests/integration/test_render_matrix.py`: rendered output for surviving families unchanged from before the swap.
- Pi: `codex-oauth` attach, configure, detach and chat keep working, and argv still contains `--provider openai-codex` (D1). The native Codex agent flow is unchanged.
- Reinit: same-name create over a stale record reuses the API key / AWS keys / endpoint; `secrets.json` unchanged; attachments still resolve; backup written once; failure restores the old record; create over a valid new-type record is still rejected.
- Grep test: `litellm|zai|vertex|azure-openai` absent from `src/clawrium/core/*.py` as provider types. `models.json` is excluded, since OpenRouter and Bedrock model ids contain `z-ai`/`zai`.
- `make lint && make test`, plus the `gui/` unit tests.

**Real host (required before each PR)**
- PR A: call the fetchers with real credentials for OpenAI, Anthropic, OpenRouter, ollama, vLLM and Bedrock; record the chosen model and tier.
- PR B: re-register a provider under the same name without passing a key, sync one hermes and one openclaw agent, confirm chat works and the rendered config diff is empty (use the same model for the comparison). Include Pi and Codex agents for D1.

## Risks

- **Every registered provider except `ollama` and `codex-oauth` stops rendering after PR B.** Attached agents keep running on their current config, but the next sync fails until the provider is re-registered. There is no automatic migration (D4); same-name re-registration reuses the stored key.
- **Free OpenRouter defaults** may be rate-limited or withdrawn. The create output shows the chosen model, and it can be changed afterwards.
- **OpenCode users lose the provider** with no direct replacement id. `vllm` may work for other OpenAI-compatible endpoints, but that is untested for OpenCode.
- **LiteLLM proxies move to `vllm`.** They serve the same `/v1/models` shape but do not report `max_model_len`, so a custom context window needs a setting once #1084 removes `--context-window`.
- **Bedrock prices vary by region**, and the catalog carries one price per model id. The choice is a reasonable default, not a guaranteed cheapest.

## Subtasks

None. #1083 is already a subtask of #1070; it ships as PR A then PR B.

---

## Planning

**Stage**: plan
**Skill**: /itx-plan-create
**Timestamp**: 2026-12-17T05:39:10Z
**Model**: claude-opus-5-5

```prompt
plan 1083
```

**Output**: Two-PR implementation plan for #1083 with three decisions to confirm.

## Planning (revision)

**Stage**: plan
**Skill**: /itx-plan-create
**Timestamp**: 2026-12-17T05:42:15Z
**Model**: claude-opus-5-5

```prompt
yes to all three, update the plan. dont worry about the existing fleet. it can be reinit. just keep the keys and db so thatthe new data structure canbe reinitialized. dont remove codex. keep pi and codex auth. yes, free model is fine. yes boto3 is fine
```

**Output**: Decisions confirmed; added key-preserving reinitialization.
