// UsageWidget · paseo-iphone-token-widget · MIT
// Supports Paseo Direct mode (Tailscale / LAN / custom HTTPS) and Cloud Snapshot mode (unlisted GitHub Secret Gist / HTTPS Webhook).
// Widget parameter: a provider id for the small family (claude, codex, antigravity, minimax, glm),
// optionally "|used" to show consumed instead of remaining percent (codex|used),
// or "|remaining" to show what is left again.
// One account of a vendor is named codex@<account>; the vendor on its own selects the first account.
// On medium and large families "used" flips every card, "page=2|used" selects another page,
// and comma-separated ids ("codex,glm" or "codex,codex@account|used") show custom subsets per widget instance.
const SETTINGS_KEY = "paseo-iphone-token-widget-v1";
let PAIRED = null;

const fm = FileManager.local();
const cachePath = fm.joinPath(fm.documentsDirectory(), "paseo-usage-widget-cache.json");
const family = ["small", "medium", "large"].includes(config.widgetFamily) ? config.widgetFamily : "medium";

function deviceName() {
  try {
    const name = String(Device.name() || "");
    if (name) return name.slice(0, 32);
  } catch {}
  return "iPhone";
}

function widgetDimensions() {
  const sizes = {
    "320x568": [292, 141, 311], "360x780": [329, 155, 345],
    "375x667": [322, 148, 324], "375x812": [329, 155, 345],
    "390x844": [338, 158, 354], "393x852": [338, 158, 354],
    "402x874": [349, 164, 366], "414x736": [348, 159, 357],
    "414x896": [360, 169, 379], "428x926": [364, 170, 382],
    "430x932": [364, 170, 382], "440x956": [364, 170, 382]
  };
  let bounds = [292, 141, 311];
  try {
    const screen = Device.screenSize();
    const short = Math.round(Math.min(screen.width, screen.height));
    const long = Math.round(Math.max(screen.width, screen.height));
    if (Number.isFinite(short) && short >= 320 && Number.isFinite(long)) {
      const width = Math.min(364, Math.floor(short * 0.84));
      bounds = sizes[short + "x" + long] || [width, Math.floor(width * 0.46), Math.floor(width * 1.05)];
    }
  } catch {}
  return { width: bounds[0], height: family === "large" ? bounds[2] : bounds[1] };
}

const dimensions = widgetDimensions();
const layout = {
  side: 16,
  vertical: family === "medium" && dimensions.height < 155 ? 12 : 14,
  width: (family === "small" ? dimensions.height : dimensions.width) - 32,
  header: 20,
  footer: family === "large" ? 30 : 13,
  columnGap: family === "large" ? 16 : 10
};

const colors = {
  bg: Color.dynamic(new Color("#ffffff"), new Color("#1f221e")),
  text: Color.dynamic(new Color("#232523"), new Color("#ebeee7")),
  muted: Color.dynamic(new Color("#8a8f85"), new Color("#92998d")),
  track: Color.dynamic(new Color("#eef0eb"), new Color("#30362d")),
  fill: Color.dynamic(new Color("#6b7268"), new Color("#8b9384")),
  warning: Color.dynamic(new Color("#b77c36"), new Color("#d2a061")),
  critical: Color.dynamic(new Color("#b35447"), new Color("#e09c88"))
};

const widget = new ListWidget();
widget.backgroundColor = colors.bg;
widget.setPadding(family === "small" ? 14 : layout.vertical, 16, family === "small" ? 14 : layout.vertical, 16);
widget.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);

let settings = null;
let data = null;
let cached = false;
let failure = "";

try { settings = JSON.parse(Keychain.get(SETTINGS_KEY)); } catch {}
if (settings && settings.pairingNeeded) failure = "令牌无效，请重新配对";

function saveSettings(next) {
  settings = next;
  try { Keychain.set(SETTINGS_KEY, JSON.stringify(next)); } catch {}
}

function parseHttpStatus(req, error) {
  const reason = String((error && error.message) || "");
  const said = /status\s*(\d{3})/i.exec(reason);
  return (req && req.response && Number(req.response.statusCode))
    || (error && error.response && Number(error.response.statusCode))
    || (said ? Number(said[1]) : 0);
}

function refusalIsOurs(response) {
  if (!response || !response.headers) return false;
  const headers = response.headers;
  const name = Object.keys(headers).find(key => String(key).toLowerCase() === "x-token-widget-service");
  return name ? String(headers[name]) === "paseo-iphone-token-widget" : false;
}

async function forgetToken(token, baseURL) {
  if (!token || !baseURL) return false;
  try {
    const request = new Request(baseURL + "/api/v1/device/forget");
    request.method = "POST";
    request.headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
    request.body = "{}";
    request.timeoutInterval = 8;
    const answer = await request.loadJSON();
    return !!(answer && answer.forgotten);
  } catch {
    return false;
  }
}

// Bootstrap from PAIRED config embedded in script when newly paired or updated
if (PAIRED && typeof PAIRED === "object") {
  const pMode = PAIRED.mode || "direct";
  if (pMode === "gist" && PAIRED.gistId) {
    saveSettings({
      mode: "gist",
      gistId: String(PAIRED.gistId),
      fileName: String(PAIRED.fileName || "paseo-usage-snapshot.json"),
      token: String(PAIRED.token || ""),
      pairingNeeded: false
    });
  } else if (pMode === "webhook" && PAIRED.pullUrl) {
    saveSettings({
      mode: "webhook",
      pullUrl: String(PAIRED.pullUrl),
      token: String(PAIRED.token || ""),
      pairingNeeded: false
    });
  } else if (pMode === "direct" && PAIRED.baseURL && PAIRED.code) {
    const storedToken = settings && settings.token ? String(settings.token) : "";
    const sameCode = settings && settings.code === PAIRED.code;
    if (!storedToken || !sameCode) {
      let exchanged = "";
      let codeIsSpent = false;
      let req = null;
      try {
        req = new Request(PAIRED.baseURL + "/api/v1/session");
        req.method = "POST";
        req.headers = { "Content-Type": "application/json" };
        req.body = JSON.stringify({ code: PAIRED.code, name: deviceName() });
        req.timeoutInterval = 12;
        const session = await req.loadJSON();
        if (session && session.token) exchanged = String(session.token);
      } catch (error) {
        const status = parseHttpStatus(req, error);
        codeIsSpent = status === 400 || status === 403 || status === 404 || status === 409 || status === 410;
      }
      if (exchanged) {
        const prevBase = (settings && settings.baseURL) || PAIRED.baseURL;
        saveSettings({
          mode: "direct",
          baseURL: PAIRED.baseURL,
          token: exchanged,
          code: PAIRED.code,
          pairingNeeded: false
        });
        if (storedToken) await forgetToken(storedToken, prevBase);
      } else {
        saveSettings({
          mode: "direct",
          baseURL: (settings && settings.baseURL) || PAIRED.baseURL,
          token: storedToken,
          code: codeIsSpent ? PAIRED.code : ((settings && settings.code) || ""),
          pairingNeeded: !!(settings && settings.pairingNeeded)
        });
      }
    }
  }
}

try {
  if (fm.fileExists(cachePath)) data = JSON.parse(fm.readString(cachePath));
} catch {}

const activeMode = (settings && settings.mode) || "direct";

function hasValidConfig(cfg) {
  if (!cfg) return false;
  const mode = cfg.mode || "direct";
  if (mode === "gist") return Boolean(cfg.gistId && cfg.token);
  if (mode === "webhook") return Boolean(cfg.pullUrl);
  return Boolean(cfg.baseURL && cfg.token);
}

if (hasValidConfig(settings)) {
  let req = null;
  try {
    let fresh = null;
    if (activeMode === "gist") {
      req = new Request("https://api.github.com/gists/" + encodeURIComponent(settings.gistId));
      req.headers = {
        Authorization: "Bearer " + settings.token,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Scriptable-Paseo-Widget"
      };
      req.timeoutInterval = 12;
      const gist = await req.loadJSON();
      const fileName = settings.fileName || "paseo-usage-snapshot.json";
      const fileEntry = gist && gist.files && gist.files[fileName];
      if (!fileEntry || typeof fileEntry.content !== "string") {
        throw new Error("Gist 中未找到 " + fileName);
      }
      fresh = JSON.parse(fileEntry.content);
    } else if (activeMode === "webhook") {
      req = new Request(settings.pullUrl);
      req.headers = settings.token
        ? { Authorization: "Bearer " + settings.token, Accept: "application/json" }
        : { Accept: "application/json" };
      req.timeoutInterval = 12;
      fresh = await req.loadJSON();
    } else {
      req = new Request(settings.baseURL + "/api/v1/overview");
      req.headers = { Authorization: "Bearer " + settings.token, "Cache-Control": "no-cache" };
      req.timeoutInterval = 10;
      fresh = await req.loadJSON();
    }

    if (!fresh || fresh.schemaVersion !== 1) throw new Error("数据格式不兼容");
    data = fresh;
    try { fm.writeString(cachePath, JSON.stringify(data)); } catch {}
  } catch (error) {
    cached = true;
    const reason = String((error && error.message) || "");
    const status = parseHttpStatus(req, error);
    if (activeMode === "direct" && status === 401) {
      if (refusalIsOurs(req && req.response) || refusalIsOurs(error && error.response)) {
        const dead = settings.token;
        saveSettings({ mode: "direct", baseURL: settings.baseURL, token: "", code: "", pairingNeeded: true });
        await forgetToken(dead, settings.baseURL);
        failure = "令牌无效，请重新配对";
      } else {
        failure = "服务返回 401";
      }
    } else if ((activeMode === "gist" || activeMode === "webhook") && (status === 401 || status === 403)) {
      failure = activeMode === "gist" ? "GitHub Token 无效" : "云端鉴权失败 " + status;
    } else {
      failure = status
        ? "服务返回 " + status
        : /timed out|timeout|超时/i.test(reason)
          ? "服务没有回答"
          : reason && activeMode !== "direct" && reason.length <= 24
            ? reason
            : "连不上服务";
    }
  }
}

if (settings) {
  if (activeMode === "direct" && settings.baseURL) {
    widget.url = settings.baseURL + (settings.token ? "/#token=" + encodeURIComponent(settings.token) : "/");
  } else if (activeMode === "gist" && settings.gistId) {
    widget.url = "https://gist.github.com/" + encodeURIComponent(settings.gistId);
  }
}

function text(parent, value, size, color, weight, minScale) {
  const element = parent.addText(String(value));
  element.font = weight === "medium" ? Font.mediumSystemFont(size) : Font.systemFont(size);
  element.textColor = color || colors.text;
  element.lineLimit = 1;
  element.minimumScaleFactor = minScale != null ? minScale : (family === "small" ? 0.7 : 0.85);
  return element;
}

const LINE_HEIGHT = 1.25;
const PROVIDER_ALIASES = {
  zhipu: "glm",
  zai: "glm",
  "z.ai": "glm",
  "minimax-cn": "minimax",
  "better-paseo-antigravity": "antigravity",
  "antigravity-plus": "antigravity",
  "opencode-go": "opencode"
};

function line(parent, size, width) {
  const row = parent.addStack();
  row.size = new Size(width, Math.round(size * LINE_HEIGHT));
  row.topAlignContent();
  return row;
}

function atLeft(row) {
  row.addSpacer();
  return row;
}

function compact(value) {
  if (value == null) return "—";
  if (value >= 1e9) return (value / 1e9).toFixed(2).replace(/\.?0+$/, "") + "B";
  if (value >= 1e6) return (value / 1e6).toFixed(2).replace(/\.?0+$/, "") + "M";
  if (value >= 1e3) return (value / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  return String(Math.round(value));
}

function nameWidth(value) {
  return [...String(value)].reduce((sum, char) => sum + (
    char.codePointAt(0) >= 0x2e80 ? 1 : /[MW%]/.test(char) ? 0.85 :
      /[il: .·]/.test(char) ? 0.28 : /\d/.test(char) ? 0.58 : 0.56
  ), 0);
}

const NUMBER_WIDTH = 2.95;
const NUMBER_GAP = 2;
const NUMBER_FIT = 2;

function valueSize(width, wordSize, wanted, reserved = 0) {
  const room = width - wordSize - NUMBER_GAP - NUMBER_FIT - reserved;
  return Math.max(11, Math.min(wanted, Math.floor(room / NUMBER_WIDTH)));
}

const minimumScale = family === "small" ? 0.7 : 0.9;

function fitName(value, size, width) {
  const label = String(value);
  const em = nameWidth(label);
  return { size: em > 0 ? Math.max(7, Math.min(size, Math.floor(width / em / minimumScale * 10) / 10)) : size, label };
}

function shortenName(label, size, width) {
  if (nameWidth(label) * size * minimumScale <= width) return label;
  let keep = label.length;
  while (keep > 1 && nameWidth(label.slice(0, keep) + "…") * size * minimumScale > width) keep--;
  return label.slice(0, keep) + "…";
}

function fitLabelWithSuffix(label, suffix, size, width) {
  const suffixW = Math.ceil(nameWidth(suffix) * size * 1.05) + 2;
  const maxLabelW = Math.max(12, width - suffixW);
  return shortenName(String(label), size, maxLabelW) + String(suffix);
}

function denseMediumStyle(frame) {
  const rowGap = 4;
  const titleGap = 1;
  const barGap = 1;
  const budget = (frame - rowGap - 5) / 2;
  const style = { name: 9, value: 15, reset: 9, secondary: 0, account: 8, titleGap, barGap, resetGap: 3, rowGap };
  for (const val of [20, 19, 18, 17, 16, 15]) {
    const rest = budget - Math.round(val * LINE_HEIGHT) - titleGap - barGap - BAR_HEIGHT;
    if (rest < Math.round(9 * LINE_HEIGHT)) continue;
    style.value = val;
    for (const name of [11, 10, 9]) {
      if (Math.round(name * LINE_HEIGHT) <= rest) { style.name = name; break; }
    }
    break;
  }
  return style;
}

function direction() { return showUsed ? "用" : "剩"; }

function splitLabel(label) {
  const parts = String(label).split("·").map(part => part.trim()).filter(Boolean);
  return { vendor: parts[0] || String(label), account: parts.slice(1).join(" · ") };
}

function expired(win) {
  return win.expired || (!!win.resetsAt && Date.parse(win.resetsAt) <= Date.now());
}

function parseReset(win) {
  if (expired(win)) return { state: "expired" };
  if (!win.resetsAt) return { state: "unknown" };
  const at = Date.parse(win.resetsAt);
  if (!Number.isFinite(at)) return { state: "unknown" };
  return { state: "known", minutes: Math.ceil((at - Date.now()) / 60000) };
}

function value(win) {
  if (expired(win)) return null;
  return showUsed ? win.usedPercent : win.remainingPercent;
}

function percent(win) {
  const current = value(win);
  return current == null ? "—" : Math.round(current) + "%";
}

function accent(win) {
  const current = value(win);
  if (current == null) return colors.muted;
  const consumed = showUsed ? current : 100 - current;
  return consumed >= 90 ? colors.critical : consumed >= 75 ? colors.warning : colors.text;
}

function reset(win) {
  const parsed = parseReset(win);
  if (parsed.state === "expired") return "已到期 · 待更新";
  if (parsed.state === "unknown") return "重置时间未知";
  const mins = parsed.minutes;
  if (mins < 60) return mins + " 分钟后重置";
  if (mins < 1440) return Math.floor(mins / 60) + "时 " + mins % 60 + "分后重置";
  return Math.floor(mins / 1440) + "天 " + Math.floor(mins % 1440 / 60) + "时后重置";
}

function shortReset(win) {
  const parsed = parseReset(win);
  if (parsed.state === "expired") return "待更新";
  if (parsed.state === "unknown") return "时间未知";
  const mins = parsed.minutes;
  if (mins < 60) return mins + "分";
  if (mins < 1440) return Math.floor(mins / 60) + "时" + String(mins % 60).padStart(2, "0") + "分";
  return Math.floor(mins / 1440) + "天" + Math.floor(mins % 1440 / 60) + "时";
}

function windowUnit(label) {
  const t = String(label || "");
  const hours = /^\s*(\d+(?:\.\d+)?)?\s*(?:hours?|hrs?|h)(?![a-z])/i.exec(t);
  if (hours) return (hours[1] ? hours[1] : "1") + "h";
  const days = /^\s*(\d+(?:\.\d+)?)?\s*(?:days?|d)(?![a-z])/i.exec(t);
  if (days) return (days[1] ? days[1] : "1") + "d";
  if (/week/i.test(t)) return "7d";
  if (/month/i.test(t)) return "30d";
  return t;
}

function windowLabel(win) {
  return windowUnit(win.label);
}

function pureWindowPeriod(label) {
  const t = String(label || "");
  if (/\b5\s*(?:hours?|hrs?|h)\b/i.test(t) || /5\s*小时/.test(t)) return "5h";
  if (/\b7\s*(?:days?|d)\b|\bweek(?:ly)?\b/i.test(t) || /7\s*天|每周/.test(t)) return "7d";
  if (/\b24\s*h\b|\bdaily\b/i.test(t) || /24\s*小时|每日/.test(t)) return "24h";
  if (/\b30\s*d\b|\bmonth(?:ly)?\b/i.test(t) || /30\s*天|每月/.test(t)) return "30d";
  const hours = /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/i.exec(t);
  if (hours) return hours[1] + "h";
  const days = /(\d+(?:\.\d+)?)\s*(?:days?|d)\b/i.exec(t);
  if (days) return days[1] + "d";
  return "";
}

function compactWindowLabel(win, tight) {
  const normalized = windowLabel(win);
  if (!tight) return normalized;
  const period = pureWindowPeriod(normalized) || pureWindowPeriod(win && win.label);
  if (/^gemini\b/i.test(normalized)) return period ? "G " + period : "G";
  if (/^(?:claude\s+and\s+gpt|3p)\b/i.test(normalized)) return period ? "3P " + period : "3P";
  if (/^claude\b/i.test(normalized)) return period ? "C " + period : "C";
  if (/^sonnet\b/i.test(normalized)) return period ? "S " + period : "S";
  if (/^opus\b/i.test(normalized)) return period ? "O " + period : "O";
  if (/^video\b/i.test(normalized)) return period ? "Vid " + period : "Vid";
  if (period) {
    const scope = normalized.replace(/\s+\S+$/, "").trim();
    if (scope && scope !== normalized && scope.length > 4) {
      return scope.slice(0, 3) + " " + period;
    }
    return normalized;
  }
  return normalized;
}

function clock(val) {
  if (!val) return "未更新";
  const tz = (data && data.timezone) || undefined;
  try {
    return new Date(val).toLocaleTimeString("zh-CN", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false });
  } catch {
    return new Date(val).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  }
}

const BAR_HEIGHT = 4;
function bar(parent, win, width) {
  const current = value(win);
  const row = parent.addStack();
  row.layoutHorizontally();
  row.size = new Size(width, BAR_HEIGHT);
  row.backgroundColor = colors.track;
  if (current != null) {
    const consumed = showUsed ? current : 100 - current;
    const filled = width * Math.max(0, Math.min(100, current)) / 100;
    if (filled > 0) {
      const fill = row.addStack();
      fill.size = new Size(filled, BAR_HEIGHT);
      fill.backgroundColor = consumed >= 90 ? colors.critical : consumed >= 75 ? colors.warning : colors.fill;
    }
  }
  row.addSpacer();
}

function header(status) {
  const row = widget.addStack();
  row.centerAlignContent();
  if (family !== "small") row.size = new Size(layout.width, layout.header);
  const tag = activeMode === "direct" ? "paseo." : "paseo · cloud";
  text(row, tag, 12, colors.muted, "medium");
  row.addSpacer();
  text(row, status, 9, cached ? colors.warning : colors.muted);
}

const parameter = String(args.widgetParameter || "").split("|").map(part => part.trim()).filter(Boolean);
const pageParts = parameter.filter(part => /^page=/i.test(part));
const rawSelectors = parameter.filter(part => part.toLowerCase() !== "used" && part.toLowerCase() !== "remaining" && !/^page=/i.test(part));
const looksLikeToken = rawSelectors.some(part => /^[A-Za-z0-9_-]{32,}$/.test(part));
const selectors = looksLikeToken ? [] : rawSelectors;

const plugin = data && data.display ? data.display : {};
const wantsUsed = parameter.some(part => part.toLowerCase() === "used");
const wantsRemaining = parameter.some(part => part.toLowerCase() === "remaining");
const showUsed = wantsUsed || (!wantsRemaining && plugin.widgetMode === "used");
const chosen = selectors[0] || plugin.widgetCard || "";
const requested = chosen || "codex";
const emptyWindow = { label: "Quota", remainingPercent: null, usedPercent: null, resetsAt: null };

function subscriptionGrid(parent, cards, sharedWindow) {
  const large = family === "large";
  if (!cards.length) return;
  const columns = large ? Math.min(2, cards.length) : cards.length > 4 ? 3 : cards.length;
  const rows = Math.ceil(cards.length / columns);
  const dense = large ? rows === 3 : rows === 2;
  const denseMedium = !large && dense;
  const cellWidth = (layout.width - layout.columnGap * (columns - 1)) / columns;
  const tight = large ? dimensions.height < 345 : dimensions.height < 155;

  const style = large
    ? dense
      ? { name: tight ? 11 : 12, value: tight ? 20 : 24, reset: 8, secondary: 8, account: 9, titleGap: 2, barGap: 3, resetGap: 3, rowGap: 8 }
      : { name: 13, value: 34, reset: 10, secondary: 10, account: 9, titleGap: 4, barGap: 6, resetGap: 5, rowGap: 16 }
    : dense
      ? denseMediumStyle(dimensions.height - 2 * layout.vertical - layout.header - layout.footer)
      : {
          name: tight ? 11 : 12,
          value: tight ? 21 : (cellWidth < 67 ? 22 : 23),
          reset: tight ? 8 : 9,
          secondary: tight ? 8 : 9,
          account: tight ? 8 : 9,
          titleGap: tight ? 2 : 3,
          barGap: tight ? 4 : 5,
          resetGap: tight ? 2 : 3,
          rowGap: 0
        };

  const grid = parent.addStack();
  grid.layoutVertically();
  grid.size = new Size(layout.width, 0);
  const reserveAccountLine = !dense && style.account > 0 && cards.some(card => splitLabel(card.label).account);
  const titleText = card => large && dense ? card.label : splitLabel(card.label).vendor;
  const names = cards.map(card => fitName(titleText(card), style.name, cellWidth));
  const nameSize = names.length ? Math.min(...names.map(n => n.size)) : style.name;

  for (let start = 0; start < cards.length; start += columns) {
    if (start) grid.addSpacer(style.rowGap);
    const row = grid.addStack();
    row.topAlignContent();
    for (let index = 0; index < columns; index++) {
      if (index) row.addSpacer(layout.columnGap);
      const column = row.addStack();
      column.layoutVertically();
      column.size = new Size(cellWidth, 0);
      const card = cards[start + index];
      if (!card) continue;

      const primary = card.windows[0] || emptyWindow;
      const parts = splitLabel(card.label);
      const inline = large && dense && parts.account;
      const accountSize = Math.max(7, Math.min(style.account || 9, nameSize - 3));
      const vendor = inline ? parts.vendor + " · " + parts.account : parts.vendor;

      if (denseMedium) {
        const titleRow = line(column, nameSize, cellWidth);
        const room = cellWidth - 6;
        const accSize = Math.max(7, Math.min(style.account, nameSize - 2));
        const account = parts.account ? shortenName(parts.account, accSize, room / 2) : "";
        const vName = shortenName(parts.vendor, nameSize, room - nameWidth(account) * accSize);
        text(titleRow, vName, nameSize, colors.text, "medium");
        if (account) {
          text(titleRow, "·", accSize, colors.muted);
          text(titleRow, account, accSize, colors.muted);
        }
        atLeft(titleRow);
      } else {
        const titleSize = large && dense ? nameSize : (inline ? accountSize : nameSize);
        const titleRow = line(column, titleSize, cellWidth);
        text(titleRow, shortenName(vendor, inline ? accountSize : nameSize, cellWidth), inline ? accountSize : nameSize, colors.text, "medium");
        atLeft(titleRow);
      }

      if (parts.account && style.account && !inline && !denseMedium) {
        const accountRow = line(column, accountSize, cellWidth);
        text(accountRow, shortenName(parts.account, accountSize, cellWidth), accountSize, colors.muted);
        atLeft(accountRow);
      } else if (reserveAccountLine) {
        const emptyRow = line(column, accountSize, cellWidth);
        text(emptyRow, " ", accountSize, colors.muted);
        atLeft(emptyRow);
      }

      column.addSpacer(style.titleGap);
      const wordSize = large ? 12 : 9;
      if (!large && dense && !sharedWindow) {
        const tagSize = Math.min(style.reset, 8);
        const maxTagW = Math.floor(cellWidth * 0.34);
        let tag = compactWindowLabel(primary, true);
        if (nameWidth(tag) * tagSize > maxTagW) {
          tag = pureWindowPeriod(primary.label) || tag;
          tag = shortenName(tag, tagSize, maxTagW);
        }
        let tagReserved = tag ? Math.ceil(nameWidth(tag) * tagSize) + 4 : 0;
        let numberSize = valueSize(cellWidth, wordSize, style.value, tagReserved);
        if (numberSize < 14) {
          const shortPeriod = pureWindowPeriod(primary.label);
          if (shortPeriod && shortPeriod.length < tag.length) {
            tag = shortPeriod;
            tagReserved = Math.ceil(nameWidth(tag) * tagSize) + 4;
            numberSize = valueSize(cellWidth, wordSize, style.value, tagReserved);
          }
          if (numberSize < 14) {
            tag = "";
            numberSize = valueSize(cellWidth, wordSize, style.value, 0);
          }
        }
        const valueRow = line(column, numberSize, cellWidth);
        valueRow.centerAlignContent();
        text(valueRow, direction(), wordSize, colors.muted);
        valueRow.addSpacer(NUMBER_GAP);
        text(valueRow, percent(primary), numberSize, accent(primary), "medium", 0.68);
        if (tag) {
          valueRow.addSpacer();
          text(valueRow, tag, tagSize, colors.muted, null, 0.75);
        } else {
          atLeft(valueRow);
        }
      } else {
        const numberSize = valueSize(cellWidth, wordSize, style.value, 0);
        const valueRow = line(column, numberSize, cellWidth);
        valueRow.centerAlignContent();
        text(valueRow, direction(), wordSize, colors.muted);
        valueRow.addSpacer(NUMBER_GAP);
        text(valueRow, percent(primary), numberSize, accent(primary), "medium", 0.68);
        atLeft(valueRow);
      }

      column.addSpacer(style.barGap);
      bar(column, primary, cellWidth);
      const secondary = card.windows[1];
      if (large) {
        if (!dense) {
          column.addSpacer(style.resetGap);
          const lbl = (sharedWindow ? "" : windowLabel(primary) + " · ") + shortReset(primary);
          text(column, lbl, style.reset, colors.muted);
        }
        if (secondary) {
          column.addSpacer(dense ? 2 : 3);
          const secLine = fitLabelWithSuffix(windowLabel(secondary), (showUsed ? " 用 " : " 剩 ") + percent(secondary), style.secondary, cellWidth);
          text(column, secLine, style.secondary, accent(secondary), null, 0.78);
        }
      } else if (!dense) {
        column.addSpacer(style.resetGap);
        const size = Math.min(style.reset, cellWidth < 64 ? 8 : 9);
        const first = (sharedWindow ? "" : compactWindowLabel(primary, true) + " · ") + shortReset(primary);
        text(column, shortenName(first, size, cellWidth), size, colors.muted);
        if (secondary && style.secondary) {
          column.addSpacer(1);
          const secLabel = compactWindowLabel(secondary, true);
          const weekly = fitLabelWithSuffix(secLabel, " " + percent(secondary), style.secondary, cellWidth);
          text(column, weekly, style.secondary, accent(secondary), null, 0.75);
        }
      }
    }
  }
}

if (!hasValidConfig(settings) || !data || data.schemaVersion !== 1) {
  header(failure || "未连接");
  widget.addSpacer(18);
  text(
    widget,
    settings && settings.pairingNeeded ? "需要重新配对" : (hasValidConfig(settings) ? "暂时无法连接" : "先连接你的用量"),
    16,
    colors.text,
    "medium"
  );
  widget.addSpacer(8);
  const hint = text(
    widget,
    failure || (hasValidConfig(settings)
      ? (activeMode === "direct" ? "检查 PC 与 Tailscale，稍后重试。" : "检查云端快照或网络，稍后重试。")
      : "在 Paseo 的 iPhone Token Widget 插件页扫码或复制配置。"),
    11,
    colors.muted
  );
  hint.lineLimit = 3;
  widget.addSpacer();
} else {
  const observations = Object.values(data.sources || {}).map(s => s && s.observedAt).filter(Boolean).sort();
  const localDay = (ms) => {
    try {
      const p = new Intl.DateTimeFormat("en-CA", { timeZone: data.timezone || undefined, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
      return p.find(x => x.type === "year").value + "-" + p.find(x => x.type === "month").value + "-" + p.find(x => x.type === "day").value;
    } catch {
      return new Date(ms).toISOString().slice(0, 10);
    }
  };
  if (data.sources && data.sources.today && (data.sources.today.outdated || (data.sources.today.observedAt && localDay(Date.parse(data.sources.today.observedAt)) !== localDay(Date.now())))) {
    if (data.usage) data.usage.today = null;
    for (const card of data.subscriptions || []) if (card) card.usage = null;
  }

  const staleWindowMs = activeMode === "direct" ? 180000 : 900000;
  cached = cached
    || Object.values(data.sources || {}).some(s => s && s.state !== "ok")
    || (data.subscriptions || []).some(c => c && c.stale)
    || observations.some(s => Date.now() - Date.parse(s) > staleWindowMs);

  const status = failure || (cached ? "缓存 " : "") + clock(observations[0] || data.generatedAt);

  function resolveCard(cards, rawToken) {
    const query = String(rawToken || "").trim();
    if (!query) return null;
    const exact = cards.find(c => c && c.id === query);
    if (exact) return exact;
    const lower = query.toLowerCase();
    const same = cards.filter(c => c && String(c.id).toLowerCase() === lower);
    if (same.length === 1) return same[0];
    const vendor = PROVIDER_ALIASES[lower] || lower;
    const byProvider = cards.find(c => c && (c.provider === vendor || c.provider === lower));
    if (byProvider) return byProvider;
    return cards.find(c => c && String(c.account || "").toLowerCase() === lower) || null;
  }

  if (family === "small") {
    const cards = data.subscriptions || [];
    const found = resolveCard(cards, chosen);
    const card = found || cards.find(c => c && c.usage && c.usage.today) || cards[0];
    const missing = Boolean(chosen) && !found && Boolean(card);
    const primary = (card && card.windows && card.windows[0]) || emptyWindow;

    const name = widget.addStack();
    name.topAlignContent();
    const title = fitName(card ? card.label : "暂无该套餐", 12, layout.width - 60);
    text(name, title.label, title.size, colors.text, "medium");
    name.addSpacer(4);
    if (missing || looksLikeToken) {
      text(name, shortenName(looksLikeToken ? "参数里的是令牌" : "未找到 " + requested, 8, Math.max(60, layout.width * 0.42)), 8, colors.warning);
    } else {
      text(name, windowLabel(primary), 9, colors.muted);
    }
    atLeft(name);

    widget.addSpacer(2);
    const valueRow = widget.addStack();
    valueRow.centerAlignContent();
    text(valueRow, direction(), 13, colors.muted);
    valueRow.addSpacer(4);
    text(valueRow, percent(primary), 34, accent(primary), "medium");
    atLeft(valueRow);

    widget.addSpacer(5);
    bar(widget, primary, layout.width);
    widget.addSpacer(5);
    text(widget, reset(primary), 9, colors.muted);
    if (card && card.windows && card.windows[1]) {
      widget.addSpacer(2);
      text(widget, windowLabel(card.windows[1]) + (showUsed ? " 用 " : " 剩 ") + percent(card.windows[1]), 9, colors.muted);
    }
    widget.addSpacer();

    const own = card && card.usage && card.usage.today;
    const tokens = own ? own.totalTokens : null;
    const foot = widget.addStack();
    text(foot, "今日 " + (tokens == null ? "—" : compact(tokens)) + " token", 10, colors.muted);
    foot.addSpacer();
    text(foot, status, 9, cached ? colors.warning : colors.muted);
  } else {
    const all = data.subscriptions || [];
    const rawCardList = selectors
      .flatMap(sel => String(sel).replace(/^cards=/i, "").split(","))
      .map(s => s.trim())
      .filter(Boolean);
    let pool = all;
    if (rawCardList.length > 0) {
      const picked = [];
      const seenIds = new Set();
      for (const item of rawCardList) {
        const matched = resolveCard(all, item);
        if (matched && !seenIds.has(matched.id)) {
          seenIds.add(matched.id);
          picked.push(matched);
        }
      }
      if (picked.length > 0) pool = picked;
    }
    const pages = Math.max(1, Math.ceil(pool.length / 6));
    const pageToken = pageParts[0] || "page=1";
    const rawPage = pageToken.slice(5);
    const pageNumber = /^\d+$/.test(rawPage) ? Number(rawPage) : NaN;
    const page = Number.isSafeInteger(pageNumber) && pageNumber > 0 ? Math.min(pageNumber, pages) : 1;
    const shown = pool.slice((page - 1) * 6, page * 6);
    const windows = shown.map(card => windowLabel((card.windows && card.windows[0]) || emptyWindow));
    const sharedWindow = windows.length && windows.every(lbl => lbl === windows[0]) ? windows[0] : "";
    const dirLabel = (showUsed ? "已用" : "剩余") + (sharedWindow ? " · " + sharedWindow : "额度");

    header((pages > 1 ? page + "/" + pages + "页 · " : "") + status);
    const body = widget.addStack();
    body.layoutVertically();
    body.size = new Size(layout.width, dimensions.height - 2 * layout.vertical - layout.header - layout.footer);
    body.addSpacer();
    if (!shown.length) text(body, "暂无套餐", 13, colors.muted, "medium");
    else subscriptionGrid(body, shown, sharedWindow);
    body.addSpacer();

    const todayTokens = data.usage && data.usage.today && data.usage.today.totalTokens;
    const weekTokens = data.usage && data.usage.week && data.usage.week.totalTokens;

    if (family === "medium") {
      const foot = widget.addStack();
      foot.size = new Size(layout.width, layout.footer);
      text(foot, "今日 " + compact(todayTokens) + " Token", 9, colors.muted);
      foot.addSpacer();
      text(foot, looksLikeToken ? "参数里的令牌已忽略" : dirLabel, 9, looksLikeToken ? colors.warning : colors.muted);
    } else {
      const foot = widget.addStack();
      foot.layoutVertically();
      foot.size = new Size(layout.width, layout.footer);
      const totals = foot.addStack();
      text(totals, "今日 " + compact(todayTokens), 11, colors.text, "medium");
      totals.addSpacer();
      text(totals, "近七日 " + compact(weekTokens), 11, colors.muted);
      foot.addSpacer(4);
      const notes = foot.addStack();
      text(notes, looksLikeToken ? "参数里的令牌已忽略" : "Token 含缓存 · Paseo", 8, looksLikeToken ? colors.warning : colors.muted);
      notes.addSpacer();
      if (!looksLikeToken) text(notes, dirLabel, 8, colors.muted);
    }
  }
}

Script.setWidget(widget);
if (!config.runsInWidget) {
  if (family === "small") await widget.presentSmall();
  else if (family === "large") await widget.presentLarge();
  else await widget.presentMedium();
}
Script.complete();
