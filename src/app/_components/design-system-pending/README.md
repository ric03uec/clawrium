# Pieces the design-system bundle does not have yet

Built here so they can be moved into the bundle later. They use the bundle's
components and tokens only. `src/design-system` is not edited.

| File | What it is for | Extends |
| --- | --- | --- |
| `code-block.tsx` | Highlighted bash with a Copy button and a scrolling height limit | `Terminal`, `Button` |
| `bash-tokens.ts` | The tokenizer behind `code-block.tsx` | none |
| `dialog-footer.tsx` | Dialog footer with a dividing line | `ui/dialog` `DialogFooter` |
| `icon.tsx` | Glyphs `Icon` lacks, including the filled GitHub and Discord marks | `Icon` |
| `frame.tsx` | The project links and version for the top bar and footer | `AppTopbar`, `AppFooter` |
| `back-link.tsx` | "All ..." link with an arrow | `.ds-link` |
| `code-text.tsx` | Code style for values in tables and details | none |
| `data-table-narrow.css` | Keeps a table's search box and actions inside it on narrow screens | `DataTable` |
| `page-frame.css` | Details rows, field labels, dialogs and the links in the top bar's actions | `AppTopbar`, `KeyValueList`, `Field`, `ui/dialog` |
| `card-heading.tsx` | Heading of a details or credential card | none |
| `description-card.tsx` | Description with its Edit button | `Card`, `Button` |
| `fingerprint.tsx` | A long value shortened in the middle | `code-text.tsx` |
| `select.tsx` | A native drop-down | `Input` |
| `create-layout.tsx` | A help panel beside the content: a create page's "How it works", a sandbox's configuration | `Card`, `Eyebrow` |
| `confirm-dialog.tsx` | Confirmation with a ghost Cancel; destructive only for a final delete | `ui/dialog`, `Button` |
| `choice-list.tsx` | Radio buttons or checkboxes with a detail line, a disabled row saying why | `Badge`, `Button` |
| `narrow-pages.css` | Stacks key-value lists on narrow screens | `KeyValueList` |
| `label-rows.tsx` | Labels edited as key and value rows | `Input`, `Button` |
| `terminal-emulator.tsx` | Interactive terminal (xterm.js) | `Terminal` styles |
