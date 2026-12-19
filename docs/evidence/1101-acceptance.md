# #1101 acceptance evidence

| Acceptance criterion | Evidence |
| --- | --- |
| 48 files byte-identical | `npm run verify:bundle` verifies the supplied manifest and provenance pins. |
| Bundle provenance | `docs/design-system-provenance.md`; source branch `ui-bundle/v26.12.1` commit `b1668f0cfdf351ffc72c4569ab7a130954a1f859`, upstream pin `c569bd30d99c5eb9feb88eaafce09e34842ea035`. |
| All 37 primitives | `/catalogue` imports and renders the complete registry count: 7 base, 28 design-system, 2 data. |
| Shell / navigation | `/catalogue` uses `AppShell`, `Brand`, `AuthCard`; sidebar names Hosts, Agents, Providers, Integrations, with Settings in the footer. |
| Tracking IDs | `npm run verify:tracking`; the deliberate missing-ID fixture records the invalid consumer form. |
| Build/typecheck | `npm run build`, `npm run typecheck` succeeded on this checkout. |

There was no owner-supplied independent upstream visual catalogue/screenshot baseline in this checkout, and private upstream was not fetched. The required final hand check is: run `npm run dev`, open `http://127.0.0.1:31801/catalogue`, compare each registry section against the owner-supplied upstream catalogue, then test the Dialog and tab controls plus data-table search/sort.

Browser automation was unavailable on this worker host; no screenshot or visual equivalence claim is made.
