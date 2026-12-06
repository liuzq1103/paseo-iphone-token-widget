import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const errors = [];

function fail(msg) {
  errors.push(msg);
}

function walkFiles(dir, predicate) {
  const results = [];
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...walkFiles(full, predicate));
    } else if (!predicate || predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

// 1. Validate paseo-plugin.json and referenced assets
const manifestPath = path.join(ROOT, "paseo-plugin.json");
if (!existsSync(manifestPath)) {
  fail("Missing paseo-plugin.json");
} else {
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    for (const key of ["id", "name", "description", "icon", "media", "requirements"]) {
      if (!manifest[key]) fail(`paseo-plugin.json missing required field: ${key}`);
    }
    if (!manifest.requirements?.paseo) {
      fail("paseo-plugin.json missing requirements.paseo");
    }
    if (!manifest.translations?.["zh-CN"]?.name || !manifest.translations?.["zh-CN"]?.description) {
      fail("paseo-plugin.json missing zh-CN translation name/description");
    }
    const imagePaths = [manifest.icon, ...(Array.isArray(manifest.media) ? manifest.media : [])].filter(Boolean);
    for (const rel of imagePaths) {
      if (typeof rel !== "string" || rel.startsWith("/") || rel.includes("..")) {
        fail(`Invalid asset path in paseo-plugin.json: ${rel}`);
        continue;
      }
      const full = path.join(ROOT, rel);
      if (!existsSync(full)) {
        fail(`Referenced asset does not exist: ${rel}`);
      } else if (!/\.(png|jpe?g|webp|gif)$/i.test(rel)) {
        fail(`Asset must be raster image (png/jpg/webp/gif): ${rel}`);
      }
    }
  } catch (err) {
    fail(`Invalid JSON in paseo-plugin.json: ${err.message}`);
  }
}

// 2. Client cross-platform React Native audit (no DOM/web globals or HTML tags)
const clientFiles = [
  path.join(ROOT, "index.client.tsx"),
  ...walkFiles(path.join(ROOT, "client"), (f) => /\.(ts|tsx|js|jsx)$/.test(f)),
].filter((f) => existsSync(f));

const forbiddenClientPattern =
  /\b(document|window|localStorage|sessionStorage|navigator)\b|className=|onClick=|<div\b|<span\b|<button\b|<input\b|<img\b|<a\b/;

for (const file of clientFiles) {
  const text = readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
    if (forbiddenClientPattern.test(line)) {
      fail(`Client cross-platform violation in ${path.relative(ROOT, file)}:${idx + 1}: ${trimmed.slice(0, 80)}`);
    }
  });
}

// 3. Registry OVERVIEW.md and OVERVIEW.zh-CN.md compliance
for (const docName of ["OVERVIEW.md", "OVERVIEW.zh-CN.md"]) {
  const full = path.join(ROOT, docName);
  if (!existsSync(full)) {
    fail(`Missing required documentation file: ${docName}`);
    continue;
  }
  const text = readFileSync(full, "utf8");
  if (/paseo\s+plugin\s+add/i.test(text)) {
    fail(`${docName} must not contain 'paseo plugin add'`);
  }
  if (/npm\s+(install|i)\b/i.test(text)) {
    fail(`${docName} must not contain 'npm install' or 'npm i'`);
  }
  if (text.includes("—")) {
    fail(`${docName} must not contain em dash '—'`);
  }
}

// 4. Zero Magpie dependency leaks across runtime code & Scriptable scripts
const codeFiles = [
  path.join(ROOT, "index.client.tsx"),
  path.join(ROOT, "index.server.ts"),
  ...walkFiles(path.join(ROOT, "client")),
  ...walkFiles(path.join(ROOT, "server")),
  ...walkFiles(path.join(ROOT, "shared")),
  ...walkFiles(path.join(ROOT, "scriptable")),
].filter((f) => existsSync(f));

for (const file of codeFiles) {
  const text = readFileSync(file, "utf8");
  if (/magpie/i.test(text)) {
    fail(`Forbidden reference to legacy source in ${path.relative(ROOT, file)}`);
  }
}

// 5. Validate Scriptable scripts parse cleanly as JavaScript and match server templates
for (const scriptName of ["UsageWidget.js", "SetupUsageWidget.js"]) {
  const scriptPath = path.join(ROOT, "scriptable", scriptName);
  if (!existsSync(scriptPath)) {
    fail(`Missing scriptable/${scriptName}`);
    continue;
  }
  const source = readFileSync(scriptPath, "utf8");
  try {
    // Wrap in async function body validation via Function constructor
    new Function(`return (async () => {\n${source}\n});`);
  } catch (err) {
    fail(`Syntax error in scriptable/${scriptName}: ${err.message}`);
  }

  const tplName = scriptName === "UsageWidget.js" ? "usageWidget.ts" : "setupUsageWidget.ts";
  const tplPath = path.join(ROOT, "server", "templates", tplName);
  if (!existsSync(tplPath)) {
    fail(`Missing server/templates/${tplName}`);
  } else {
    const tplText = readFileSync(tplPath, "utf8");
    const marker = scriptName === "UsageWidget.js" ? "USAGE_WIDGET_SOURCE" : "SETUP_USAGE_WIDGET_SOURCE";
    if (!tplText.includes(marker) || !tplText.includes(JSON.stringify(source))) {
      fail(`server/templates/${tplName} is out of sync with scriptable/${scriptName}`);
    }
  }
}

// 5b. Security & honesty checks on Scriptable setup and Gist visibility wording
const setupPath = path.join(ROOT, "scriptable", "SetupUsageWidget.js");
if (existsSync(setupPath)) {
  const setupText = readFileSync(setupPath, "utf8");
  if (/fm\.writeString|writeString\(|\/scriptable\/UsageWidget\.js/i.test(setupText)) {
    fail("scriptable/SetupUsageWidget.js must not download or write remote widget code");
  }
}

const unlistedFiles = [
  path.join(ROOT, "OVERVIEW.md"),
  path.join(ROOT, "OVERVIEW.zh-CN.md"),
  path.join(ROOT, "index.server.ts"),
  path.join(ROOT, "server", "cloudPush.ts"),
  ...walkFiles(path.join(ROOT, "client")),
  ...walkFiles(path.join(ROOT, "scriptable")),
].filter((f) => existsSync(f));

for (const file of unlistedFiles) {
  const text = readFileSync(file, "utf8");
  if (/private\s+gist|私有\s*gist/i.test(text)) {
    fail(`${path.relative(ROOT, file)} describes secret Gist as private instead of unlisted`);
  }
}

// 6. Verify no stray code files at repo root other than index.client.tsx / index.server.ts
const rootFiles = readdirSync(ROOT).filter((name) => /\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(name));
for (const name of rootFiles) {
  if (name !== "index.client.tsx" && name !== "index.server.ts") {
    fail(`Unexpected code file at plugin root (Paseo only allows index.client/index.server): ${name}`);
  }
}

// 7. Runtime boundary bare-import allowlist (devDependencies like @getpaseo/client are unavailable during clean Paseo install)
const SERVER_ALLOWED_BARE_IMPORTS = new Set([
  "@getpaseo/plugin",
  "@getpaseo/plugin/server",
  "zod",
]);
const CLIENT_ALLOWED_BARE_IMPORTS = new Set([
  "@getpaseo/plugin",
  "@getpaseo/plugin/client",
  "@getpaseo/plugin/client/ui",
  "react",
  "react-native",
  "@tanstack/react-query",
  "zod",
]);

function extractStaticModuleSpecifiers(sourceText) {
  // Strip comments so examples in comments do not trigger false positives
  const withoutComments = sourceText
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^\S\r\n])\/\/.*$/gm, "");
  const specifiers = [];
  const patterns = [
    /(?:^|\r?\n)\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\bfrom\s+)?["']([^"']+)["']/g,
    /\brequire\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) {
    let match;
    while ((match = re.exec(withoutComments)) !== null) {
      specifiers.push(match[1]);
    }
  }
  return specifiers;
}

function checkImportBoundary(files, allowedBare, scopeLabel, allowNodeBuiltins) {
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const specifiers = extractStaticModuleSpecifiers(text);
    for (const spec of specifiers) {
      if (spec.startsWith("./") || spec.startsWith("../")) continue;
      if (allowNodeBuiltins && spec.startsWith("node:")) continue;
      if (allowedBare.has(spec)) continue;
      fail(
        `Disallowed ${scopeLabel} import "${spec}" in ${path.relative(ROOT, file)} (only relative${allowNodeBuiltins ? ", node:*" : ""}, and Paseo host boundary modules are allowed)`,
      );
    }
  }
}

const serverBoundaryFiles = [
  path.join(ROOT, "index.server.ts"),
  ...walkFiles(path.join(ROOT, "server"), (f) => /\.(ts|tsx|js|jsx)$/.test(f)),
  ...walkFiles(path.join(ROOT, "shared"), (f) => /\.(ts|tsx|js|jsx)$/.test(f)),
].filter((f) => existsSync(f));

checkImportBoundary(serverBoundaryFiles, SERVER_ALLOWED_BARE_IMPORTS, "server/shared", true);
checkImportBoundary(clientFiles, CLIENT_ALLOWED_BARE_IMPORTS, "client", false);

if (errors.length > 0) {
  console.error("Lint checks failed:\n" + errors.map((e) => `  - ${e}`).join("\n"));
  process.exit(1);
}

console.log(`Lint passed (${codeFiles.length} code files checked).`);
