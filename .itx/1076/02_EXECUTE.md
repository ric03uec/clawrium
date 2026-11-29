# Issue #1076 — Execution Log

## Stage execution

**Stage**: execute
**Skill**: /itx-execute
**Timestamp**: 2026-11-29T09:00:00Z
**Model**: claude-opus-4-7

```prompt
/itx-execute 1076
```

**Output**: Delivered the channel → integration fold-in across
`core/integrations.py`, `core/channels.py`, `core/render.py`, the CLI
integration surface, the GUI backend registry route, and the CHANGELOG
entry. Deletes the `clawctl channel` + `clawctl agent channel` command
groups, the `channels.json` store, the `channel:<name>` secret
namespace, and the per-agent `channels[]` list on host records.
Channel CLI tests deleted; `tests/core/test_channels.py` rewritten
against the new render API; `tests/core/test_integration_categories.py`
added for the category helpers + the OpenClaw-only attach gate.

### Known limitations (callout on PR)

- Plan assumed hermes and nemoclaw were removed in #1071, but hermes
  remains a supported agent type and nemoclaw is reclassified (not
  removed). This expanded scope: channel removal from hermes + ethos
  renderers was done in-line rather than falling out from an agent
  removal.
- `src/clawrium/core/render.py` retains a vestigial `ChannelInputs`
  dataclass and `RenderInputs.channels` field so the 7,400-line
  `tests/core/test_render.py` still collects. Renderers ignore the
  field. 53 tests + 68 errors in `test_render.py` still fail because
  they assert channel output in rendered bytes — a comprehensive
  rewrite is a follow-up PR.
- SPA (Category column, filter dropdown, two-step Add modal) is not
  updated. The backend route `GET /api/integrations/registry` returns
  categorized catalog shape; SPA wire-up + bundle rebuild is a
  follow-up.
- Docs sweep (`docs/` + `website/docs/`) for `clawctl channel`
  references is not yet done — ~10 files still reference the removed
  surface. CHANGELOG is updated.
- Real-host UAT (memory `no_pr_without_real_host_uat`) was not run
  from this session.
