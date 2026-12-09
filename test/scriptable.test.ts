import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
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

test("UsageWidget renders Gemini 5h and 100% completely in medium widget", async () => {
  const usageDisk = readFileSync(path.join(process.cwd(), "scriptable", "UsageWidget.js"), "utf8");
  const texts: Array<{ value: string; minimumScaleFactor: number; lineLimit: number }> = [];
  const makeNode = () => {
    const node: Record<string, unknown> = {
      addStack: () => makeNode(),
      addSpacer: () => {},
      centerAlignContent: () => {},
      topAlignContent: () => {},
      layoutHorizontally: () => {},
      layoutVertically: () => {},
      setPadding: () => {},
      addText: (val: unknown) => {
        const el = { value: String(val), minimumScaleFactor: 1, lineLimit: 0, textColor: null, font: null };
        texts.push(el);
        return el;
      },
    };
    return node;
  };

  let createdWidget: unknown = null;
  const mockOverview = {
    schemaVersion: 1,
    source: "paseo",
    generatedAt: new Date().toISOString(),
    timezone: "Asia/Shanghai",
    hostLabel: "test-pc",
    sources: {
      quotas: { state: "ok", observedAt: new Date().toISOString() },
      today: { state: "ok", observedAt: new Date().toISOString() },
      week: { state: "ok", observedAt: new Date().toISOString() },
    },
    display: {
      subscriptions: ["*"],
      subscriptionHidden: [],
      subscriptionOrder: [],
      widgetMode: "remaining",
      widgetCard: "",
      names: {},
    },
    subscriptions: [
      { id: "codex", provider: "codex", vendor: "Codex", label: "Codex", account: null, plan: "plus", status: "available", stale: false, updatedAt: null, windows: [{ id: "w1", label: "5h", remainingPercent: 100, usedPercent: 0, resetsAt: null }], usage: null },
      {
        id: "antigravity",
        provider: "antigravity",
        vendor: "Antigravity",
        label: "Antigravity",
        account: null,
        plan: "",
        status: "available",
        stale: false,
        updatedAt: null,
        windows: [
          { id: "gemini-5h", label: "Gemini 5h", remainingPercent: 100, usedPercent: 0, resetsAt: null },
          { id: "gemini-weekly", label: "Gemini 7d", remainingPercent: 100, usedPercent: 0, resetsAt: null },
        ],
        usage: null,
      },
      { id: "minimax", provider: "minimax", vendor: "MiniMax", label: "MiniMax", account: null, plan: "", status: "available", stale: false, updatedAt: null, windows: [{ id: "w1", label: "5h", remainingPercent: 84, usedPercent: 16, resetsAt: null }], usage: null },
      { id: "glm", provider: "glm", vendor: "GLM", label: "GLM", account: null, plan: "max", status: "available", stale: false, updatedAt: null, windows: [{ id: "w1", label: "5h", remainingPercent: 95, usedPercent: 5, resetsAt: null }], usage: null },
      { id: "claude", provider: "claude", vendor: "Claude", label: "Claude", account: null, plan: "max", status: "available", stale: false, updatedAt: null, windows: [{ id: "w1", label: "5h", remainingPercent: 91, usedPercent: 9, resetsAt: null }], usage: null },
    ],
    usage: { today: { totalTokens: 1234, requests: 2 }, week: { totalTokens: 5678, requests: 9 } },
  };

  const sandbox = {
    config: { widgetFamily: "medium", runsInWidget: true },
    args: { widgetParameter: "" },
    Device: { name: () => "iPhone", screenSize: () => ({ width: 393, height: 852 }) },
    FileManager: {
      local: () => ({
        documentsDirectory: () => "/tmp",
        joinPath: (a: string, b: string) => `${a}/${b}`,
        fileExists: () => false,
        readString: () => "",
        writeString: () => {},
      }),
    },
    Keychain: {
      get: () => JSON.stringify({ mode: "direct", baseURL: "http://127.0.0.1:8792", token: "tok" }),
      set: () => {},
    },
    Request: class {
      headers = {};
      timeoutInterval = 10;
      async loadJSON() {
        return mockOverview;
      }
    },
    Color: class {
      static dynamic(a: unknown) { return a; }
    },
    Font: {
      systemFont: (s: number) => ({ size: s, weight: "regular" }),
      mediumSystemFont: (s: number) => ({ size: s, weight: "medium" }),
    },
    Size: class {
      constructor(public width: number, public height: number) {}
    },
    ListWidget: class {
      constructor() {
        Object.assign(this, makeNode());
      }
    },
    Script: {
      setWidget: (w: unknown) => { createdWidget = w; },
      complete: () => {},
    },
    Intl,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Set,
    Map,
    encodeURIComponent,
  };

  const wrapped = `(async () => {\n${usageDisk}\n})()`;
  await vm.runInNewContext(wrapped, sandbox);
  assert.ok(createdWidget);
  const renderedValues = texts.map((t) => t.value);
  // 5 cards in medium 3-col dense layout: 100% must appear intact alongside compact G 5h (not raw overlapping Gemini 5h)
  const pct100Count = renderedValues.filter((v) => v === "100%").length;
  assert.equal(pct100Count, 2);
  assert.equal(renderedValues.some((v) => v.includes("100…")), false);

  // Also test 4-card non-dense medium layout where Gemini 5h + Gemini 7d 100% are rendered
  texts.length = 0;
  mockOverview.subscriptions = mockOverview.subscriptions.slice(0, 4);
  await vm.runInNewContext(wrapped, sandbox);
  const nonDenseValues = texts.map((t) => t.value);
  assert.ok(nonDenseValues.includes("100%"));
  assert.ok(nonDenseValues.some((v) => v.endsWith("100%") && !v.includes("…%")));
});
