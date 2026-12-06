// SetupUsageWidget · paseo-iphone-token-widget · MIT
// Shipped inside the Paseo iPhone Token Widget package.
// Paste this entire script into Scriptable, then run it once to verify JSON endpoints and save settings into iOS Keychain.
// Never downloads or writes executable JavaScript from the network; copy UsageWidget.js directly from the Paseo plugin screen.
const SETTINGS_KEY = "paseo-iphone-token-widget-v1";
const DEFAULT_PORT = 8792;

let saved = {};
try { saved = JSON.parse(Keychain.get(SETTINGS_KEY)) || {}; } catch {}

function decodeBase64Url(input) {
  let b64 = String(input || "").replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4) b64 += "=";
  return Data.fromBase64String(b64).toRawString();
}

function deviceName() {
  try {
    const name = String(Device.name() || "");
    if (name) return name.slice(0, 32);
  } catch {}
  return "iPhone";
}

function getScriptableFm() {
  try {
    const icloud = FileManager.iCloud();
    icloud.documentsDirectory();
    return icloud;
  } catch {
    return FileManager.local();
  }
}

async function verifyAndSaveCloud(cfg) {
  if (cfg.mode === "gist") {
    if (!cfg.gistId || !cfg.token) throw new Error("需要填写 Gist ID 与 GitHub Token。");
    const req = new Request("https://api.github.com/gists/" + encodeURIComponent(cfg.gistId));
    req.headers = {
      Authorization: "Bearer " + cfg.token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Scriptable-Paseo-Widget"
    };
    req.timeoutInterval = 12;
    const gist = await req.loadJSON();
    const fileName = cfg.fileName || "paseo-usage-snapshot.json";
    const fileEntry = gist && gist.files && gist.files[fileName];
    if (!fileEntry || typeof fileEntry.content !== "string") throw new Error("Gist 中未找到 " + fileName);
    const data = JSON.parse(fileEntry.content);
    if (!data || data.schemaVersion !== 1) throw new Error("快照格式不兼容。");
    Keychain.set(SETTINGS_KEY, JSON.stringify({
      mode: "gist",
      gistId: cfg.gistId,
      fileName,
      token: cfg.token,
      pairingNeeded: false
    }));
    return data;
  }

  if (cfg.mode === "webhook") {
    if (!cfg.pullUrl || !/^https:\/\//i.test(cfg.pullUrl)) throw new Error("云端快照拉取地址必须使用 HTTPS。");
    const req = new Request(cfg.pullUrl);
    req.headers = cfg.token
      ? { Authorization: "Bearer " + cfg.token, Accept: "application/json" }
      : { Accept: "application/json" };
    req.timeoutInterval = 12;
    const data = await req.loadJSON();
    if (!data || data.schemaVersion !== 1) throw new Error("未识别到兼容快照。");
    Keychain.set(SETTINGS_KEY, JSON.stringify({
      mode: "webhook",
      pullUrl: cfg.pullUrl,
      token: cfg.token || "",
      pairingNeeded: false
    }));
    return data;
  }
  throw new Error("不支持的配置模式。");
}

function isTrustedHost(name) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name)) {
    const p = name.split(".").map(Number);
    if (p.some(o => !Number.isInteger(o) || o < 0 || o > 255)) return false;
    if (p[0] === 127) return true;
    if (p[0] === 10 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31)) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    return false;
  }
  if (name.includes(":")) {
    if (name === "::1") return true;
    if (/^f[cd][0-9a-f]{2}:/.test(name)) return true;
    if (/^fe[89ab][0-9a-f]:/.test(name)) return true;
    return false;
  }
  const bare = name.replace(/\.$/, "");
  if (!bare.includes(".")) return true;
  return [".localhost", ".local", ".lan", ".home.arpa", ".internal", ".ts.net"].some(s => bare.endsWith(s));
}

function checkServiceAddress(value) {
  const text = String(value || "").trim();
  if (!text) return { ok: true, empty: true };
  if (text.includes("?") || text.includes("#")) return { ok: false, error: "地址里不能带问号或 # 参数。" };
  const match = /^(https?):\/\/([^/]+)(\/.*)?$/i.exec(text);
  if (!match) return { ok: false, error: "请输入完整地址，例如 http://100.83.33.80:" + DEFAULT_PORT + " 或 https://example.com。" };
  const scheme = match[1].toLowerCase();
  const authority = match[2];
  if (authority.includes("@")) return { ok: false, error: "地址里不能带用户名或密码。" };
  const pth = match[3] || "";
  if (pth && pth !== "/") return { ok: false, error: "不支持带路径的地址，请将独立域名根路径反代到插件端口。" };
  let host = authority;
  let portText = "";
  if (authority.startsWith("[")) {
    const end = authority.indexOf("]");
    if (end < 0) return { ok: false, error: "IPv6 地址需要方括号，如 [::1]。" };
    host = authority.slice(1, end);
    const tail = authority.slice(end + 1);
    if (tail && !tail.startsWith(":")) return { ok: false, error: "端口格式不对。" };
    portText = tail.slice(1);
  } else {
    const colon = authority.lastIndexOf(":");
    if (colon >= 0) { host = authority.slice(0, colon); portText = authority.slice(colon + 1); }
  }
  if (!host) return { ok: false, error: "缺少主机名。" };
  if (portText) {
    if (!/^\d+$/.test(portText)) return { ok: false, error: "端口不对。" };
    const port = Number(portText);
    if (port < 1 || port > 65535) return { ok: false, error: "端口超出范围。" };
  }
  if (scheme === "http" && !isTrustedHost(host.toLowerCase())) {
    return { ok: false, error: "公网明文 HTTP 不接受：请用 HTTPS，或使用 Tailscale/内网地址。" };
  }
  return { ok: true, empty: false };
}

async function notifyDone(title, hasWidgetMsg, missingWidgetMsg) {
  const fm = getScriptableFm();
  const target = fm.joinPath(fm.documentsDirectory(), "UsageWidget.js");
  const hasWidget = fm.fileExists(target);
  const done = new Alert();
  done.title = title;
  done.message = hasWidget ? hasWidgetMsg : missingWidgetMsg;
  if (hasWidget) done.addAction("预览组件");
  done.addCancelAction("完成");
  if (await done.presentAlert() !== -1 && hasWidget) {
    Safari.open("scriptable:///run?scriptName=UsageWidget");
  }
}

async function runSetup() {
  try {
    // Deep link from LAN / direct pairing page: exchanges one-time pairing code via JSON only (never downloads JS)
    if (args.queryParameters && args.queryParameters.pair) {
      const decoded = JSON.parse(decodeBase64Url(args.queryParameters.pair));
      const baseURL = String(decoded && decoded.baseURL ? decoded.baseURL : "").trim().replace(/\/+$/, "");
      const code = String(decoded && decoded.code ? decoded.code : "").trim();
      const checked = checkServiceAddress(baseURL);
      if (!checked.ok || checked.empty || !code) throw new Error("配对链接无效，请重新扫码。");

      const req = new Request(baseURL + "/api/v1/session");
      req.method = "POST";
      req.headers = { "Content-Type": "application/json" };
      req.body = JSON.stringify({ code, name: deviceName() });
      req.timeoutInterval = 12;
      const session = await req.loadJSON();
      if (!session || !session.token) throw new Error("配对码已失效或被使用，请在 Paseo 刷新二维码后重试。");

      Keychain.set(SETTINGS_KEY, JSON.stringify({
        mode: "direct",
        baseURL,
        token: String(session.token),
        pairingNeeded: false
      }));

      await notifyDone(
        "已完成配对",
        "只读令牌已保存至 iOS Keychain。可立即预览或回到桌面添加 UsageWidget。",
        "只读令牌已保存至 iOS Keychain。请在 Paseo 插件页点击「复制 UsageWidget.js」，在 Scriptable 新建名为 UsageWidget 的脚本粘贴即可（不通过局域网 HTTP 下载脚本）。"
      );
      return;
    }

    // QR code in Cloud mode passes base64url JSON via args.queryParameters.cfg
    if (args.queryParameters && args.queryParameters.cfg) {
      const decoded = JSON.parse(decodeBase64Url(args.queryParameters.cfg));
      const data = await verifyAndSaveCloud(decoded);
      await notifyDone(
        "云端配置已保存",
        "已验证云端快照（共 " + data.subscriptions.length + " 张卡片）并更新 Keychain。可立即预览 UsageWidget。",
        "已验证云端快照并写入 Keychain。请先从 Paseo 插件页「复制 UsageWidget.js」粘贴为名为 UsageWidget 的脚本，再添加到桌面。"
      );
      return;
    }

    const modeAlert = new Alert();
    modeAlert.title = "选择 Paseo 连接模式";
    modeAlert.message = "Tailscale / 局域网适合同尾网或内网直连；无 Tailscale 时请选择云端快照模式。本脚本仅验证 JSON 并写入 Keychain，不从网络下载任何代码。";
    modeAlert.addAction("Tailscale / 局域网 / HTTPS 直连");
    modeAlert.addAction("GitHub Secret Gist（未列出链接 · 无 Tailscale）");
    modeAlert.addAction("自定义 HTTPS Webhook（无 Tailscale）");
    modeAlert.addCancelAction("取消");
    const choice = await modeAlert.presentSheet();
    if (choice === -1) return;

    if (choice === 0) {
      const alert = new Alert();
      alert.title = "直连 Paseo 插件";
      alert.message = "输入 Paseo 插件页显示的服务地址（如 Tailscale 100.x 或内网地址）与只读访问令牌。";
      alert.addTextField("http://100.x.y.z:" + DEFAULT_PORT, typeof saved.baseURL === "string" ? saved.baseURL : "");
      alert.addSecureTextField("只读访问令牌", typeof saved.token === "string" ? saved.token : "");
      alert.addAction("验证并保存配置");
      alert.addCancelAction("取消");
      if (await alert.presentAlert() === -1) return;

      const baseURL = alert.textFieldValue(0).trim().replace(/\/+$/, "");
      const token = alert.textFieldValue(1).trim();
      const checked = checkServiceAddress(baseURL);
      if (!checked.ok) throw new Error(checked.error);
      if (checked.empty) throw new Error("请填写服务地址。");
      if (token.length < 32) throw new Error("令牌不完整，请复制完整的只读令牌。");

      const probe = new Request(baseURL + "/api/v1/overview");
      probe.headers = { Authorization: "Bearer " + token };
      probe.timeoutInterval = 12;
      let data = null;
      try {
        data = await probe.loadJSON();
      } catch (error) {
        const status = (probe.response && Number(probe.response.statusCode)) || 0;
        if (status === 401) throw new Error("只读令牌无效。");
        throw new Error("连不上服务：" + (error && error.message ? error.message : "无响应"));
      }
      if (!data || data.schemaVersion !== 1) throw new Error("未识别到兼容的 Paseo 接口。");

      Keychain.set(SETTINGS_KEY, JSON.stringify({ mode: "direct", baseURL, token, pairingNeeded: false }));

      await notifyDone(
        "直连配置已保存",
        "已验证 Paseo 接口（共 " + (data.subscriptions || []).length + " 张卡片）并保存到 Keychain，可立即预览 UsageWidget。",
        "直连配置已保存到 Keychain。请先在 Paseo 插件页点击「复制 UsageWidget.js」粘贴为名为 UsageWidget 的脚本，再添加到桌面。"
      );
      return;
    }

    if (choice === 1) {
      const alert = new Alert();
      alert.title = "GitHub Secret Gist（未列出链接）";
      alert.message = "填写 Gist ID、文件名与 GitHub 只读 Token。注意：Secret Gist 为未列出链接，知道 URL 即可访问脱敏快照。";
      alert.addTextField("Gist ID", typeof saved.gistId === "string" ? saved.gistId : "");
      alert.addTextField("文件名", typeof saved.fileName === "string" ? saved.fileName : "paseo-usage-snapshot.json");
      alert.addSecureTextField("GitHub Token (gist)", typeof saved.token === "string" ? saved.token : "");
      alert.addAction("验证并保存");
      alert.addCancelAction("取消");
      if (await alert.presentAlert() === -1) return;

      const data = await verifyAndSaveCloud({
        mode: "gist",
        gistId: alert.textFieldValue(0).trim(),
        fileName: alert.textFieldValue(1).trim() || "paseo-usage-snapshot.json",
        token: alert.textFieldValue(2).trim()
      });
      await notifyDone(
        "Gist 已连接",
        "已读取到 " + data.subscriptions.length + " 张订阅卡片。可预览 UsageWidget。",
        "配置已保存！请确保 Scriptable 中已新建 UsageWidget 脚本（内容从 Paseo 插件页复制）。"
      );
      return;
    }

    if (choice === 2) {
      const alert = new Alert();
      alert.title = "自定义 HTTPS Webhook";
      alert.message = "填写云端快照拉取地址（HTTPS）及可选 Bearer Token。";
      alert.addTextField("https://worker.example.com/snapshot", typeof saved.pullUrl === "string" ? saved.pullUrl : "");
      alert.addSecureTextField("可选 Pull Bearer Token", typeof saved.token === "string" ? saved.token : "");
      alert.addAction("验证并保存");
      alert.addCancelAction("取消");
      if (await alert.presentAlert() === -1) return;

      const data = await verifyAndSaveCloud({
        mode: "webhook",
        pullUrl: alert.textFieldValue(0).trim(),
        token: alert.textFieldValue(1).trim()
      });
      await notifyDone(
        "Webhook 已连接",
        "已读取到 " + data.subscriptions.length + " 张订阅卡片。可预览 UsageWidget。",
        "配置已保存！请确保 Scriptable 中已新建 UsageWidget 脚本（内容从 Paseo 插件页复制）。"
      );
    }
  } catch (error) {
    const failed = new Alert();
    failed.title = "配置未完成";
    failed.message = String((error && error.message) || "请检查地址、Token 或网络连接后重试。");
    failed.addAction("知道了");
    await failed.presentAlert();
  }
}

await runSetup();
Script.complete();
