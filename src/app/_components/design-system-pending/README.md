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
