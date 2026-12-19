import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dirname, "..");
const applicationRoot = resolve(root, "src");
const idPattern =
  /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*$/;

function tsxFiles(path) {
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = resolve(path, entry.name);
    if (entry.isDirectory())
      return entry.name === "design-system" ? [] : tsxFiles(child);
    return entry.name.endsWith(".tsx") ? [child] : [];
  });
}

function compilerOptions() {
  const config = ts.readConfigFile(
    resolve(root, "tsconfig.json"),
    ts.sys.readFile,
  );
  if (config.error)
    throw new Error(
      ts.flattenDiagnosticMessageText(config.error.messageText, "\n"),
    );
  return ts.parseJsonConfigFileContent(config.config, ts.sys, root).options;
}

function isBundledSymbol(symbol) {
  return (
    symbol.declarations?.some((declaration) =>
      declaration
        .getSourceFile()
        .fileName.startsWith(resolve(root, "src/design-system") + "/"),
    ) ?? false
  );
}

function requiresTracking(checker, symbol, node) {
  const signature = checker
    .getTypeOfSymbolAtLocation(symbol, node)
    .getCallSignatures()[0];
  if (!signature) return false;
  const parameter = signature.getParameters()[0];
  return Boolean(
    parameter &&
      checker
        .getTypeOfSymbolAtLocation(parameter, node)
        .getProperty("trackingId"),
  );
}

function resolvedSymbol(checker, node) {
  const symbol = checker.getSymbolAtLocation(node);
  return symbol?.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol)
    : symbol;
}

function verify(paths) {
  const program = ts.createProgram(paths, compilerOptions());
  const checker = program.getTypeChecker();
  const failures = [];
  for (const path of paths) {
    const source = program.getSourceFile(path);
    if (!source) throw new Error(`could not parse ${path}`);
    function visit(node) {
      if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
        const symbol = resolvedSymbol(checker, node.tagName);
        if (
          symbol &&
          isBundledSymbol(symbol) &&
          requiresTracking(checker, symbol, node.tagName)
        ) {
          const component = node.tagName.getText(source);
          const attribute = node.attributes.properties.find(
            (property) =>
              ts.isJsxAttribute(property) &&
              property.name.text === "trackingId",
          );
          if (!attribute?.initializer)
            failures.push(`${path}: ${component} missing trackingId`);
          else if (!ts.isStringLiteral(attribute.initializer))
            failures.push(`${path}: ${component} has non-literal trackingId`);
          else if (!idPattern.test(attribute.initializer.text))
            failures.push(
              `${path}: ${component} has invalid trackingId ${attribute.initializer.text}`,
            );
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return failures;
}

const target = process.env.VERIFY_TRACKING_TARGET
  ? [resolve(root, process.env.VERIFY_TRACKING_TARGET)]
  : tsxFiles(applicationRoot);
const failures = verify(target);
if (failures.length) throw new Error(failures.join("\n"));
if (!process.env.VERIFY_TRACKING_TARGET) {
  for (const fixture of [
    "scripts/fixtures/positive-alias-tracking.tsx",
    "scripts/fixtures/positive-namespace-tracking.tsx",
    "scripts/fixtures/positive-relative-tracking.tsx",
    "scripts/fixtures/positive-barrel-tracking.tsx",
  ]) {
    const result = spawnSync(process.execPath, [process.argv[1]], {
      env: { ...process.env, VERIFY_TRACKING_TARGET: fixture },
      encoding: "utf8",
    });
    if (result.error || result.status !== 0)
      throw new Error(
        `positive fixture did not pass (${fixture}): ${result.error?.message ?? result.stderr}`,
      );
  }
  const fixtures = [
    ["scripts/fixtures/missing-tracking.tsx", "missing trackingId"],
    ["scripts/fixtures/invalid-tracking.tsx", "invalid trackingId"],
    ["scripts/fixtures/alias-tracking.tsx", "missing trackingId"],
    ["scripts/fixtures/namespace-tracking.tsx", "missing trackingId"],
    ["scripts/fixtures/relative-tracking.tsx", "missing trackingId"],
    ["scripts/fixtures/barrel-tracking.tsx", "missing trackingId"],
    ["scripts/fixtures/dynamic-tracking.tsx", "non-literal trackingId"],
  ];
  for (const [fixture, diagnostic] of fixtures) {
    const result = spawnSync(process.execPath, [process.argv[1]], {
      env: { ...process.env, VERIFY_TRACKING_TARGET: fixture },
      encoding: "utf8",
    });
    if (
      result.error ||
      result.status === 0 ||
      !`${result.stdout}\n${result.stderr}`.includes(diagnostic)
    )
      throw new Error(
        `negative fixture did not produce policy rejection (${fixture}): ${result.error?.message ?? result.stderr}`,
      );
  }
}
console.log(
  `tracking policy: ${target.length} application consumers pass; four alternate import forms pass and seven import/value bypass fixtures reject`,
);
