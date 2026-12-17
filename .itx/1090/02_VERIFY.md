## Verification

**Stage**: verification
**Skill**: /itx-verify
**Timestamp**: 2026-12-17T05:15:33Z
**Model**: openai/gpt-6.2-sol

```prompt
great. now commit these changes (alongwith plan) in the a new pr and merge the pr and pull latest main. do not run atx on this
```

**Output**: `make test` passed (4,320 Python tests passed, 2 skipped; 271 GUI
tests passed). `make lint` passed (Ruff and Next.js ESLint). ATX was waived
for this PR by the maintainer.

From a clean clone, `itx project init` with the documented model flags
preserved the committed template. `itx workorder create template-smoke
--tasks-count 2` pinned the clone's base commit, copied the execution defaults
and standing instructions, and left both `exec` fields blank in both tasks.
After filling in the four fields, `itx workorder validate template-smoke`
returned `valid: true`. No workorder attempt was started.
