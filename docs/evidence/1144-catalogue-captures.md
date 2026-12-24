# #1144 catalogue capture matrix

These captures were produced on 2026-12-22 by `tests/catalogue.browser.spec.ts`
against the exported preview. That test intercepts only `/api/auth/session` with
a successful fixture response; it is fixture-authenticated evidence, not a
claim about a real deployment or default-trust browser session.

The image files have since been removed from the repository. The captured
surfaces were:

- Populated desktop catalogue, including the danger action list
- Populated narrow catalogue, including the wrapped danger action row
- Desktop searchable picker dialog
- Narrow searchable picker dialog

The narrow captures are viewport captures at `window.innerWidth === 390`, not
full-page captures: their PNG width therefore cannot silently expand to the
document's scroll width. Before the catalogue-only adjustment, the rendered
page measured `scrollWidth: 700` because the unchanged plain app shell kept
its 248px sidebar. The post-adjustment measurements place the action list at
16–232px, its button at 33–118px, the picker trigger at 16–232px, and the
open picker at 9–381px; the examples are therefore readable and operable in
the actual viewport.

The remaining `scrollWidth: 436` is the pre-existing `HostCard` primitive at
`width: 420px`. Source comparison with `origin/main` confirms that the bundle
diff adds only the action-list and picker rules; its app-shell rules and
HostCard width are unchanged. This baseline reference-page overflow is
recorded rather than changed as unrelated coverage.

`tests/live-http.browser.spec.ts` also supplies the `@catalogue-1144` case.
It signs in via the normal isolated Clawrium server before opening the same
catalogue route, and the `make test-ui` browser selection includes that case.
