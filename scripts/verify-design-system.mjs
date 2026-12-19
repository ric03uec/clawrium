import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { relative, resolve } from "node:path";
const root = resolve(import.meta.dirname, "..");
const manifestDigest = "a94649eee3cb4cfb579751f42a67c989ab919fafec0fc196bb033ab2e66bc84a";
const sha = (value) => createHash("sha256").update(value).digest("hex");
function verify(target) {
  const raw = readFileSync(resolve(target, "MANIFEST.sha256"));
  if (sha(raw) !== manifestDigest) throw new Error("MANIFEST.sha256 does not match the pinned authoritative digest");
  const entries = raw.toString().trim().split("\n").map((line) => { const match = /^([a-f0-9]{64})  (.+)$/.exec(line); if (!match || match[2].startsWith("/") || match[2].includes("..")) throw new Error(`unsafe manifest entry: ${line}`); return { expected: match[1], file: match[2] }; });
  if (entries.length !== 48 || new Set(entries.map(({ file }) => file)).size !== 48) throw new Error("manifest must contain 48 unique entries");
  const expected = new Set(entries.map(({ file }) => file));
  for (const { expected: digest, file } of entries) { const path = resolve(target, file); if (!path.startsWith(`${target}/`) || !existsSync(path)) throw new Error(`missing bundled file: ${file}`); if (sha(readFileSync(path)) !== digest) throw new Error(`bundle byte mismatch: ${file}`); }
  const actual = new Set(); const stack = ["src/design-system", "src/lib/utils.ts", "public/agents"].map((file) => resolve(target, file));
  while (stack.length) { const path = stack.pop(); if (statSync(path).isDirectory()) stack.push(...readdirSync(path).map((entry) => resolve(path, entry))); else actual.add(relative(target, path)); }
  if (actual.size !== expected.size || [...actual].some((file) => !expected.has(file))) throw new Error("immutable bundle inventory mismatch");
}
function unlock(path) { chmodSync(path, 0o700); if (statSync(path).isDirectory()) for (const entry of readdirSync(path)) unlock(resolve(path, entry)); }
function negativeFixtures() {
  const temp = mkdtempSync(resolve(tmpdir(), "clawrium-bundle-")); cpSync(root, temp, { recursive: true, filter: (source) => !source.includes("node_modules") && !source.includes(".next") });
  try { unlock(temp); const file = readFileSync(resolve(temp, "MANIFEST.sha256"), "utf8").trim().split("\n")[0].split("  ")[1]; writeFileSync(resolve(temp, file), "tampered"); try { verify(temp); throw new Error("changed-file fixture unexpectedly passed"); } catch (error) { if (!String(error).includes("bundle byte mismatch")) throw error; } cpSync(resolve(root, file), resolve(temp, file)); chmodSync(resolve(temp, file), 0o600); writeFileSync(resolve(temp, "MANIFEST.sha256"), "altered"); try { verify(temp); throw new Error("altered-manifest fixture unexpectedly passed"); } catch (error) { if (!String(error).includes("authoritative digest")) throw error; } cpSync(resolve(root, "MANIFEST.sha256"), resolve(temp, "MANIFEST.sha256")); chmodSync(resolve(temp, "MANIFEST.sha256"), 0o600); rmSync(resolve(temp, file)); try { verify(temp); throw new Error("missing-file fixture unexpectedly passed"); } catch (error) { if (!String(error).includes("missing bundled file")) throw error; } } finally { unlock(temp); rmSync(temp, { recursive: true, force: true }); }
}
verify(root); negativeFixtures();
const provenance = readFileSync(resolve(root, "docs/design-system-provenance.md"), "utf8"); for (const pin of ["b1668f0cfdf351ffc72c4569ab7a130954a1f859", "c569bd30d99c5eb9feb88eaafce09e34842ea035"]) if (!provenance.includes(pin)) throw new Error(`provenance missing ${pin}`);
console.log("design-system bundle: 48 immutable files verified; changed, missing, and altered-manifest fixtures rejected");
