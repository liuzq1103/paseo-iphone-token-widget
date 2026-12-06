import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { renderQrSvg } from "../server/qr";
import { SETUP_USAGE_WIDGET_SOURCE, renderSetupUsageWidgetScript } from "../server/templates/setupUsageWidget";
import { USAGE_WIDGET_SOURCE, renderUsageWidgetScript } from "../server/templates/usageWidget";

test("Scriptable files match server templates byte-for-byte", () => {
  const usageDisk = readFileSync(path.join(process.cwd(), "scriptable", "UsageWidget.js"), "utf8");
  const setupDisk = readFileSync(path.join(process.cwd(), "scriptable", "SetupUsageWidget.js"), "utf8");

  assert.equal(USAGE_WIDGET_SOURCE, usageDisk);
  assert.equal(SETUP_USAGE_WIDGET_SOURCE, setupDisk);
  assert.equal(usageDisk.toLowerCase().includes("magpie"), false);
  assert.equal(setupDisk.toLowerCase().includes("magpie"), false);
  assert.match(usageDisk, /resolveCard/);
  assert.match(usageDisk, /"Cache-Control": "no-cache"/);
});

test("renderUsageWidgetScript injects direct, gist, and webhook configs cleanly", () => {
  const direct = renderUsageWidgetScript({
    mode: "direct",
    baseURL: "http://100.64.0.12:8792",
    code: "PAIR123",
  });
  assert.match(direct, /let PAIRED = \{"mode":"direct","baseURL":"http:\/\/100\.64\.0\.12:8792","code":"PAIR123"\};/);
  assert.doesNotThrow(() => new Function(`return (async () => {\n${direct}\n});`));

  const gist = renderUsageWidgetScript({
    mode: "gist",
    gistId: "abc123",
    fileName: "paseo-usage-snapshot.json",
    token: "ghp_sample",
  });
  assert.match(gist, /"mode":"gist"/);
  assert.match(gist, /"gistId":"abc123"/);

  const setup = renderSetupUsageWidgetScript(9123);
  assert.match(setup, /const DEFAULT_PORT = 9123;/);
  assert.equal(setup.includes("fm.writeString"), false);
  assert.equal(setup.includes("/scriptable/UsageWidget.js"), false);
  assert.match(setup, /queryParameters\.pair/);
  assert.doesNotThrow(() => new Function(`return (async () => {\n${setup}\n});`));
});

test("renderQrSvg generates compact valid SVG below Paseo limit", () => {
  const svg = renderQrSvg("http://100.64.0.12:8792/p/PAIRCODE123");
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.endsWith("</svg>"));
  assert.ok(svg.includes('<path d="M'));
  assert.ok(Buffer.byteLength(svg, "utf8") < 64 * 1024);
});
