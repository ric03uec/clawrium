import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
const root = resolve(import.meta.dirname, "..");
const idPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*$/;
function files(path) { const out = []; for (const entry of readdirSync(path, { withFileTypes: true })) entry.isDirectory() ? out.push(...files(resolve(path, entry.name))) : entry.name.endsWith(".tsx") && out.push(resolve(path, entry.name)); return out; }
function requiredExports(modulePath) { return /trackingId\s*:\s*string/.test(readFileSync(resolve(root, `${modulePath.replace("@/", "src/")}.tsx`), "utf8")); }
function check(path) {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); const tracked = new Set(); const structural = new Set(["AppSidebar", "AppSidebarHeader", "AppNav", "AppSidebarFooter", "AppMain", "AppTopbar", "AppPage", "AppFooter", "TableHeader", "TableRow", "TableHead", "TableBody", "TableCell", "Dialog", "DialogTrigger"]); const failures = [];
  for (const statement of source.statements) if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text.startsWith("@/design-system/")) { const clause = statement.importClause; if (!clause?.namedBindings || !ts.isNamedImports(clause.namedBindings) || !requiredExports(statement.moduleSpecifier.text)) continue; for (const item of clause.namedBindings.elements) tracked.add(item.name.text); }
  function visit(node) { if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) { const name = node.tagName.getText(source); if (tracked.has(name) && !structural.has(name)) { const attribute = node.attributes.properties.find((prop) => ts.isJsxAttribute(prop) && prop.name.text === "trackingId"); if (!attribute || !ts.isJsxAttribute(attribute) || !attribute.initializer) failures.push(`${path}: ${name} missing trackingId`); else { const raw = attribute.initializer.getText(source); const literal = /^"([^"]*)"$/.exec(raw); if (literal && !idPattern.test(literal[1])) failures.push(`${path}: ${name} has invalid trackingId ${literal[1]}`); if (!literal && !/^\{`[a-z0-9-]+\.[a-z0-9-]+\.\$\{/.test(raw)) failures.push(`${path}: ${name} has non-auditable dynamic trackingId`); } } } ts.forEachChild(node, visit); }
  visit(source); return failures;
}
const target = process.env.VERIFY_TRACKING_TARGET ? [resolve(root, process.env.VERIFY_TRACKING_TARGET)] : files(resolve(root, "src/app"));
const failures = target.flatMap(check); if (failures.length) throw new Error(failures.join("\n"));
if (!process.env.VERIFY_TRACKING_TARGET) { for (const fixture of ["scripts/fixtures/missing-tracking.tsx", "scripts/fixtures/invalid-tracking.tsx"]) { const { status } = await import("node:child_process").then(({ spawnSync }) => spawnSync(process.execPath, [process.argv[1]], { env: { ...process.env, VERIFY_TRACKING_TARGET: fixture }, stdio: "ignore" })); if (status === 0) throw new Error(`negative fixture unexpectedly passed: ${fixture}`); } }
console.log(`tracking policy: ${target.length} application consumers pass; missing and invalid fixtures rejected`);
