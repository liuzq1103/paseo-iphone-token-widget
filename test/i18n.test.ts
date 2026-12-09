import assert from "node:assert/strict";
import test from "node:test";
import { EN_MESSAGES, ZH_MESSAGES, pluginMessages, resolveLanguage, translateKey, type WidgetMessageKey } from "../client/i18n";

function collectLeafKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") keys.push(path);
    else if (v && typeof v === "object") keys.push(...collectLeafKeys(v as Record<string, unknown>, path));
  }
  return keys;
}

test("pluginMessages validates identical English and Chinese translation trees and placeholders", () => {
  const enKeys = collectLeafKeys(EN_MESSAGES as unknown as Record<string, unknown>).sort();
  const zhKeys = collectLeafKeys(ZH_MESSAGES as unknown as Record<string, unknown>).sort();
  assert.deepEqual(zhKeys, enKeys);
  assert.ok(pluginMessages.resources.en);
  assert.ok(pluginMessages.resources["zh-CN"]);

  for (const key of enKeys as WidgetMessageKey[]) {
    const enText = translateKey("en", key, {
      count: 2,
      d: 1,
      detail: "ok",
      defaultName: "Codex",
      error: "err",
      file: "UsageWidget.js",
      from: "A",
      h: 2,
      hit: "50%",
      id: "codex",
      label: "Smart",
      last: "12:00",
      m: 5,
      method: "POST",
      name: "Codex",
      port: 8792,
      pref: "Auto",
      pull: "ok",
      push: "ok",
      requests: 3,
      shown: 3,
      source: "LocalGW",
      state: "Saved",
      time: "12:00",
      to: "B",
      tokens: "1K",
      total: 5,
      url: "https://example.com",
      addr: "192.168.1.2",
      ago: "2m ago",
      created: "10:00",
      index: 1,
    });
    const zhText = translateKey("zh-CN", key, {
      count: 2,
      d: 1,
      detail: "ok",
      defaultName: "Codex",
      error: "err",
      file: "UsageWidget.js",
      from: "A",
      h: 2,
      hit: "50%",
      id: "codex",
      label: "智能",
      last: "12:00",
      m: 5,
      method: "POST",
      name: "Codex",
      port: 8792,
      pref: "自动",
      pull: "✓",
      push: "✓",
      requests: 3,
      shown: 3,
      source: "本机网关",
      state: "已保存",
      time: "12:00",
      to: "B",
      tokens: "1K",
      total: 5,
      url: "https://example.com",
      addr: "192.168.1.2",
      ago: "2分钟前",
      created: "10:00",
      index: 1,
    });
    assert.ok(enText.length > 0 && enText !== key, `Missing EN text for ${key}`);
    assert.ok(zhText.length > 0 && zhText !== key, `Missing ZH text for ${key}`);
  }
});

test("resolveLanguage follows Paseo locale when set to auto and respects manual overrides", () => {
  assert.equal(resolveLanguage("auto", "zh-CN"), "zh-CN");
  assert.equal(resolveLanguage("auto", "zh-Hans"), "zh-CN");
  assert.equal(resolveLanguage("auto", "en-US"), "en");
  assert.equal(resolveLanguage("auto", ""), "en");
  assert.equal(resolveLanguage("zh-CN", "en-US"), "zh-CN");
  assert.equal(resolveLanguage("en", "zh-CN"), "en");
});
