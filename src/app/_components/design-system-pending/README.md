# Pieces the design-system bundle does not have yet

Built here so they can be moved into the bundle later. They use the bundle's
components and tokens only. `src/design-system` is not edited.

| File | What it is for | Extends |
| --- | --- | --- |
| `code-block.tsx` | Highlighted bash with a Copy button and a scrolling height limit | `Terminal`, `Button` |
| `bash-tokens.ts` | The tokenizer behind `code-block.tsx` | none |
| `dialog-footer.tsx` | Dialog footer with a dividing line | `ui/dialog` `DialogFooter` |
| `icon.tsx` | Glyphs `Icon` lacks, including the filled GitHub and Discord marks | `Icon` |
| `frame.tsx` | "Home / Section" and the project links for the top bar and footer | `AppTopbar`, `AppFooter` |
| `back-link.tsx` | "All ..." link with an arrow | `.ds-link` |
| `code-text.tsx` | Code style for values in tables and details | none |
| `data-table-narrow.css` | Keeps a table's search box and actions inside it on narrow screens | `DataTable` |
| `page-frame.css` | Page spacing, details rows, field labels and dialogs | `PageHeader`, `KeyValueList`, `Field`, `ui/dialog` |
| `card-heading.tsx` | Heading of a details or credential card | none |
| `description-card.tsx` | Description with its Edit button | `Card`, `Button` |
| `fingerprint.tsx` | A long value shortened in the middle | `code-text.tsx` |
| `select.tsx` | A native drop-down | `Input` |
| `create-layout.tsx` | Create page with "How it works" beside the form | `Card`, `Eyebrow` |
| `confirm-dialog.tsx` | Confirmation with a ghost Cancel; destructive only for a final delete | `ui/dialog`, `Button` |
| `choice-list.tsx` | Radio buttons or checkboxes with a detail line, a disabled row saying why | `Badge`, `Button` |
| `narrow-pages.css` | Stacks page titles and key-value lists on narrow screens | `PageHeader`, `KeyValueList` |
| `label-rows.tsx` | Labels edited as key and value rows | `Input`, `Button` |
| `terminal-emulator.tsx` | Interactive terminal (xterm.js) | `Terminal` styles |
