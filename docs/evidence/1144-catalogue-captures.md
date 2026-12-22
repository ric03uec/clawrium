# #1144 catalogue capture matrix

These captures were produced on 2026-12-22 by `tests/catalogue.browser.spec.ts`
against the exported preview. That test intercepts only `/api/auth/session` with
a successful fixture response; it is fixture-authenticated evidence, not a
claim about a real deployment or default-trust browser session.

| Surface | Capture |
| --- | --- |
| Populated desktop catalogue, including the danger action list | [desktop](1144-catalogue-fixture-desktop.png) |
| Populated narrow catalogue, including the wrapped danger action row | [narrow](1144-catalogue-fixture-narrow.png) |
| Desktop searchable picker dialog | [desktop picker](1144-catalogue-fixture-picker-desktop.png) |
| Narrow searchable picker dialog | [narrow picker](1144-catalogue-fixture-picker-narrow.png) |

`tests/live-http.browser.spec.ts` also supplies the `@catalogue-1144` case.
It signs in via the normal isolated Clawrium server before opening the same
catalogue route, and the `make test-ui` browser selection includes that case.
