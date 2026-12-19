import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "..");
const manifest = readFileSync(resolve(root, "MANIFEST.sha256"), "utf8").trim().split("\n");
if (manifest.length !== 48) throw new Error(`expected 48 manifest entries, got ${manifest.length}`);
for (const line of manifest) {
  const [expected, file] = line.split(/\s+\*?/);
  const path = resolve(root, file);
  if (!existsSync(path)) throw new Error(`missing bundled file: ${file}`);
  const actual = createHash("sha256").update(readFileSync(path)).digest("hex");
  if (actual !== expected) throw new Error(`bundle byte mismatch: ${file}`);
}
const provenance = readFileSync(resolve(root, "docs/design-system-provenance.md"), "utf8");
for (const pin of ["b1668f0cfdf351ffc72c4569ab7a130954a1f859", "c569bd30d99c5eb9feb88eaafce09e34842ea035"]) if (!provenance.includes(pin)) throw new Error(`provenance missing ${pin}`);
console.log("design-system bundle: 48 immutable files verified");
