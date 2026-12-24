# Pieces the design-system bundle does not have yet

Built here so they can be moved into the bundle later. They use the bundle's
components and tokens only. `src/design-system` is not edited.

| File | What it is for | Extends |
| --- | --- | --- |
| `code-block.tsx` | Highlighted bash with a Copy button and a scrolling height limit | `Terminal`, `Button` |
| `bash-tokens.ts` | The tokenizer behind `code-block.tsx` | none |
| `dialog-footer.tsx` | Dialog footer with a dividing line | `ui/dialog` `DialogFooter` |
| `icon.tsx` | The `arrow-left` and `settings` glyphs | `Icon` |
| `back-link.tsx` | "All ..." link with an arrow | `.ds-link` |
| `code-text.tsx` | Code style for values in tables and details | none |
| `data-table-narrow.css` | Keeps a table's search box and actions inside it on narrow screens | `DataTable` |
| `confirm-dialog.tsx` | Confirmation with a ghost Cancel; destructive only for a final delete | `ui/dialog`, `Button` |
| `narrow-pages.css` | Stacks page titles and key-value lists on narrow screens | `PageHeader`, `KeyValueList` |
| `label-rows.tsx` | Labels edited as key and value rows | `Input`, `Button` |
