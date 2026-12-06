export const MOBILE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#f7f7f5">
  <title>Paseo · 用量总览</title>
  <link rel="stylesheet" href="/style.css">
  <script src="/app.js" defer></script>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <a class="brand" href="/" aria-label="Paseo 用量首页"><span class="brand-mark">◒</span> paseo<span class="brand-dot">.</span></a>
      <div class="top-actions"><span class="connection"><span class="status-dot" id="status-dot"></span><span id="connection">正在连接</span></span><button class="forget" id="forget" title="抹掉这台手机上的令牌">断开</button><button class="theme-toggle" id="theme" aria-label="切换深浅色" title="切换深浅色">◐</button></div>
    </header>
    <main>
      <div class="page-heading">
        <div><p class="eyebrow">PASEO · IPHONE TOKEN WIDGET</p><h1>用量总览</h1><p class="intro">各订阅配额余量与本地真实 Token 用量。</p></div>
        <button class="refresh" id="refresh" aria-label="刷新数据"><span aria-hidden="true">↻</span><span>刷新</span></button>
      </div>
      <div class="notice" id="notice" role="status" hidden></div>
      <section aria-labelledby="quota-heading">
        <div class="section-heading"><h2 id="quota-heading">订阅额度</h2><div class="segmented" role="group" aria-label="额度视图"><button type="button" id="mode-remaining" aria-pressed="true">剩余</button><button type="button" id="mode-used" aria-pressed="false">已用</button></div><span class="muted">来自 Paseo Usage</span></div>
        <div class="quota-grid" id="quotas"><div class="empty panel">正在读取套餐额度…</div></div>
      </section>
      <section class="activity-grid" aria-label="Token 用量">
        <article class="panel today-card">
          <div class="section-heading"><h2>今日 Token</h2><span class="tag">含缓存</span></div>
          <div class="daily-number" id="today-total">—</div>
          <p class="metric-caption" id="today-caption">正在读取用量</p>
          <div class="breakdown" id="breakdown"></div>
          <p class="reasoning" id="reasoning">推理用量尚未读取</p>
          <div class="card-foot"><span id="requests">— 次请求</span><span id="cache-hit">— 缓存命中</span></div>
        </article>
        <article class="panel trend-card">
          <div class="section-heading"><h2>近七日节奏</h2><span class="muted" id="tz-label">Local</span></div>
          <div class="week-heading"><strong id="week-total">—</strong><span class="metric-caption">累计 Token，含缓存</span></div>
          <div class="chart" id="chart" aria-label="近七日 Token 柱状图"></div>
          <div class="card-foot"><span>本地 CLI / Agent 会话统计</span><span id="week-requests">— 次请求</span></div>
        </article>
      </section>
      <section aria-label="近七日分布">
        <div class="section-heading"><h2>近七日分布</h2><div class="segmented" role="group" aria-label="分布维度"><button type="button" id="tab-models" aria-pressed="true">模型</button><button type="button" id="tab-providers" aria-pressed="false">厂商</button><button type="button" id="tab-agents" aria-pressed="false">客户端</button></div></div>
        <article class="panel detail-panel"><div id="rank-body"></div><p class="muted rank-note" id="rank-note"></p></article>
      </section>
      <details class="install">
        <summary>添加到 iPhone 桌面 <span aria-hidden="true">↗</span></summary>
        <ol><li>在 iPhone 安装 Scriptable。</li><li>新建脚本，粘贴 <a href="/scriptable/SetupUsageWidget.js">SetupUsageWidget.js</a> 并运行（或直接从 Paseo 扫码下载组件脚本）。</li><li>输入服务地址与只读令牌，或使用无 Tailscale 云端快照配置。</li><li>长按桌面添加 Scriptable 小组件，选择 UsageWidget（推荐中号）。</li></ol>
        <p>小号参数：<code>codex</code>、<code>claude</code>、<code>antigravity</code>、<code>minimax</code> 或 <code>glm</code>；追加 <code>|used</code> 改显已用，中号填 <code>page=2|used</code> 翻页并切换视图。</p>
      </details>
      <footer><span>OBSERVED BY PASEO <span class="footer-separator">/</span> MADE FOR YOUR IPHONE</span><span id="updated">尚未更新</span></footer>
      <p class="method">Token = 输入 + 输出 + 缓存读取 + 缓存写入；推理用量已包含在输出中，不重复相加。订阅配额来自 Paseo 原生 Usage Sources，与本地日志统计独立。</p>
    </main>
  </div>
  <dialog id="auth">
    <form id="auth-form">
      <span class="brand-mark">◒</span><h2>连接你的用量</h2><p>输入 Paseo 插件页签发的只读访问令牌。</p>
      <label for="token">只读访问令牌</label><input id="token" type="password" autocomplete="off" required placeholder="粘贴只读令牌">
      <button type="submit">连接</button><p class="auth-error" id="auth-error" role="alert"></p>
    </form>
  </dialog>
</body>
</html>`;

export const MOBILE_CSS = `@font-face{font-family:UsageSystem;src:local("SF Pro Display"),local("Segoe UI")}
:root{color-scheme:light dark;--bg:#f7f7f5;--panel:#fff;--text:#232523;--muted:#888c86;--line:#e9ebe5;--track:#eef0eb;--fill:#4c544a;--accent:#6d8067;--warn:#b77c36;--bad:#b35447;--soft:#f2f4ef;--shadow:0 3px 18px #22270503}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:UsageSystem,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}button,input{font:inherit}a{color:inherit;text-underline-offset:4px}.shell{max-width:1120px;margin:auto;padding:0 44px}.topbar{height:84px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line)}.brand{display:flex;align-items:center;gap:10px;font-size:23px;font-weight:650;letter-spacing:-1.4px;text-decoration:none}.brand-mark{display:inline-block;font-size:27px;line-height:1;transform:rotate(-35deg)}.brand-dot{margin-left:-9px;color:var(--accent)}.top-actions{display:flex;align-items:center;gap:13px}.theme-toggle{border:0;background:transparent;color:var(--muted);font-size:20px;padding:5px;line-height:1}.forget{border:0;background:transparent;color:var(--muted);font-size:11px;padding:5px 1px;line-height:1;text-decoration:underline;text-underline-offset:3px}.forget:hover{color:var(--text)}.connection{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted)}.status-dot{height:6px;width:6px;background:var(--muted);border-radius:50%}.status-dot.ok{background:var(--accent)}.status-dot.warn{background:var(--warn)}main{padding:38px 0 24px}.page-heading{display:flex;align-items:center;justify-content:space-between;margin-bottom:40px}.eyebrow{font-size:9px;font-weight:600;letter-spacing:2.8px;color:var(--muted);margin:0 0 13px}h1{font-size:27px;letter-spacing:-1px;font-weight:600;margin:0 0 12px}.intro{margin:0;font-size:13px;color:var(--muted);letter-spacing:.3px}button{cursor:pointer}.refresh{display:flex;align-items:center;gap:8px;border:1px solid var(--line);background:var(--panel);border-radius:24px;padding:9px 15px;color:var(--text);font-size:12px}.refresh>span:first-child{font-size:20px;line-height:1}.refresh:disabled{opacity:.45;cursor:wait}.section-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:20px}.section-heading h2{font-size:13px;font-weight:550;letter-spacing:.3px;margin:0}.muted{font-size:10px;color:var(--muted)}.quota-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin-bottom:26px}.panel{border:1px solid var(--line);background:var(--panel);border-radius:16px;padding:20px;box-shadow:var(--shadow);min-width:0}.quota-card{padding:18px 20px}.provider-heading{display:flex;align-items:center;gap:10px;margin-bottom:25px}.provider-monogram{border:1px solid var(--line);border-radius:9px;width:31px;height:31px;display:grid;place-items:center;font-size:14px;font-weight:650}.provider-name{font-size:15px;font-weight:600;letter-spacing:-.4px}.tag{padding:4px 7px;background:var(--soft);color:var(--muted);font-size:9px;border-radius:4px;text-transform:uppercase;letter-spacing:.7px}.provider-heading .tag{margin-left:auto;max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.window{margin:17px 0 0}.window.primary{margin-top:0}.window-heading{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:8px}.window-name{font-size:11px;color:var(--muted)}.window-value{font-size:13px;font-weight:600;font-variant-numeric:tabular-nums}.primary .window-value{font-size:28px;font-weight:500;letter-spacing:-1.2px}.primary .window-value small{font-size:13px;letter-spacing:0;margin-left:3px;color:var(--muted)}progress{width:100%;height:4px;display:block;border:0;border-radius:3px;overflow:hidden;background:var(--track);color:var(--fill);accent-color:var(--fill)}progress::-webkit-progress-bar{background:var(--track);border-radius:3px}progress::-webkit-progress-value{background:var(--fill);border-radius:3px}progress::-moz-progress-bar{background:var(--fill);border-radius:3px}.low{--fill:var(--warn)}.critical{--fill:var(--bad)}.window-reset{font-size:10px;color:var(--muted);margin:8px 0 0}.stale-label{font-size:10px;color:var(--warn);margin:14px 0 0}.activity-grid{display:grid;grid-template-columns:1fr 1.15fr;gap:20px;margin:0 0 20px}.daily-number{font-size:42px;line-height:1.1;letter-spacing:-2px;font-weight:450;font-variant-numeric:tabular-nums;margin:22px 0 8px}.metric-caption{font-size:10px;color:var(--muted);margin:0}.breakdown{display:grid;grid-template-columns:repeat(2,1fr);gap:18px 16px;margin:27px 0 24px}.breakdown-item{display:flex;align-items:baseline;justify-content:space-between;font-size:10px;gap:6px;color:var(--muted)}.breakdown-item strong{font-size:12px;font-weight:500;color:var(--text);font-variant-numeric:tabular-nums}.reasoning{font-size:9px;color:var(--muted);margin:-8px 0 18px}.card-foot{border-top:1px solid var(--line);padding-top:15px;display:flex;justify-content:space-between;gap:8px;font-size:10px;color:var(--muted)}.week-heading{display:flex;align-items:baseline;gap:10px;margin:27px 0 0}.week-heading strong{font-size:23px;letter-spacing:-1px;font-weight:500}.chart{height:145px;margin:6px 0 12px}.chart svg{width:100%;height:100%;overflow:visible}.chart rect{fill:#cfd5ca}.chart rect.last{fill:var(--fill)}.chart text{fill:var(--muted);font-size:9px;font-family:inherit}.chart .gridline{stroke:var(--line);stroke-width:1}.ranking-row{padding:13px 0;border-bottom:1px solid var(--line)}.ranking-row:last-child{border-bottom:0}.ranking-heading{display:flex;justify-content:space-between;align-items:center;gap:12px;font-size:12px;margin-bottom:9px}.ranking-heading span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ranking-heading strong{font-size:11px;font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap}.ranking-row progress{height:3px;--fill:#c7cec2}.fine-print{font-size:10px;line-height:1.9;color:var(--muted);margin:22px 0 0}.empty{color:var(--muted);font-size:12px;padding:24px 0}.quota-grid>.empty{padding:30px;grid-column:1/-1}.install{border-top:1px solid var(--line);margin-top:35px;padding-top:22px;font-size:11px;color:var(--muted);line-height:2}.install summary{cursor:pointer;list-style:none;color:var(--text);display:flex;justify-content:space-between;font-size:12px}.install li{padding:3px 0}.install code{color:var(--text)}footer{display:flex;justify-content:space-between;align-items:center;gap:20px;margin:30px 0 12px;font-size:8px;color:var(--muted);letter-spacing:1px}.footer-separator{margin:0 8px;color:#c5c9bf}.method{font-size:9px;color:var(--muted);line-height:1.9;margin:0}.notice{border:1px solid var(--line);background:var(--soft);font-size:11px;padding:12px 16px;border-radius:9px;margin-bottom:24px;line-height:1.7}.notice[hidden]{display:none}dialog{border:1px solid var(--line);border-radius:18px;padding:30px;background:var(--panel);color:var(--text);width:min(400px,calc(100% - 32px));box-shadow:0 20px 100px #0002}dialog::backdrop{background:#272b2777;backdrop-filter:blur(5px)}dialog h2{font-size:22px;font-weight:550;margin:22px 0 12px}dialog p{font-size:12px;color:var(--muted);line-height:1.8}dialog label{display:block;font-size:11px;margin:22px 0 9px}dialog input{width:100%;padding:12px;border:1px solid var(--line);background:var(--bg);color:var(--text);border-radius:8px;font-size:13px}dialog button{width:100%;margin-top:13px;padding:12px;border:0;border-radius:8px;background:var(--text);color:var(--panel);font-size:13px}.auth-error{color:var(--bad);min-height:18px;margin-bottom:0}:focus-visible{outline:2px solid var(--accent);outline-offset:4px}
@media(prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#171916;--panel:#1f221e;--text:#ebeee7;--muted:#92998d;--line:#31362e;--track:#30362d;--fill:#8b9384;--accent:#a6bb9a;--warn:#d2a061;--bad:#e09c88;--soft:#292e26}:root:not([data-theme="light"]) .chart rect{fill:#525f4b}:root:not([data-theme="light"]) .ranking-row progress{--fill:#66765c}}
@media(max-width:860px){.shell{padding:0 18px}.topbar{height:66px}main{padding-top:24px}.page-heading{margin-bottom:22px}h1{font-size:23px}.eyebrow{font-size:8px;letter-spacing:2px}.intro{font-size:10.5px}.quota-grid{grid-template-columns:1fr;gap:10px;margin-bottom:14px}.quota-card{padding:15px 16px}.provider-heading{margin-bottom:12px}.quota-card .windows{display:grid;grid-template-columns:1fr 1fr;gap:18px}.quota-card .window{margin:0}.quota-card .window-value,.quota-card .primary .window-value{font-size:19px;letter-spacing:-.5px}.quota-card .primary .window-value small{font-size:10.5px}.quota-card .window-heading{flex-wrap:wrap;gap:3px}.quota-card .window-name{order:2;width:100%;font-size:9.5px}.quota-card .window-reset{font-size:8.5px}.activity-grid{grid-template-columns:1fr;gap:12px}.panel{border-radius:12px}.today-card,.trend-card,.detail-panel{padding:16px}.daily-number{font-size:34px;margin-top:16px}.breakdown{margin-top:18px}.chart{height:118px}.section-heading{margin-bottom:11px}.section-heading>.muted{font-size:9px}footer{align-items:flex-start;line-height:1.8;flex-direction:column;gap:8px}.connection{font-size:9.5px}.brand{font-size:21px}.refresh{padding:8px 10px}.refresh>span:last-child{display:none}.method{font-size:8px}.install{margin-top:20px}.week-heading{margin-top:16px}.week-heading strong{font-size:21px}}
:root[data-theme="dark"]{--bg:#171916;--panel:#1f221e;--text:#ebeee7;--muted:#92998d;--line:#31362e;--track:#30362d;--fill:#8b9384;--accent:#a6bb9a;--warn:#d2a061;--bad:#e09c88;--soft:#292e26}:root[data-theme="dark"] .chart rect{fill:#525f4b}:root[data-theme="dark"] .ranking-row progress{--fill:#66765c}
:root[data-theme="dark"] .chart rect.last{fill:var(--fill)}@media(prefers-color-scheme:dark){:root:not([data-theme="light"]) .chart rect.last{fill:var(--fill)}}
.segmented{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--panel)}.segmented button{border:0;background:transparent;color:var(--muted);font-size:11px;padding:6px 12px;letter-spacing:.3px;cursor:pointer}.segmented button+button{border-left:1px solid var(--line)}.segmented button.active{background:var(--soft);color:var(--text);font-weight:550}.rank-note{margin:16px 0 0;font-size:10px}.ranking-value{display:inline-flex;align-items:baseline;gap:8px}@media(max-width:860px){.segmented button{padding:5px 9px;font-size:10px}.rank-note{font-size:9px}}`;

export const MOBILE_JS = `const $ = id => document.getElementById(id);
const store = {
  get(k){ try{return localStorage.getItem(k)}catch{} try{return sessionStorage.getItem(k)}catch{return null} },
  set(k,v){ try{localStorage.setItem(k,v);return}catch{} try{sessionStorage.setItem(k,v)}catch{} },
  drop(k){ try{localStorage.removeItem(k)}catch{} try{sessionStorage.removeItem(k)}catch{} }
};
const savedTheme = store.get('paseo-usage-theme');
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
$('theme').addEventListener('click', () => {
  const dark = document.documentElement.dataset.theme === 'dark' || !document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = dark ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  store.set('paseo-usage-theme', theme);
});
const compact = v => v == null ? '—' : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 }).format(v);
const exact = v => new Intl.NumberFormat('en').format(v);
const time = v => v ? new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(v)) : '未知';
const node = (tag, cls, txt) => { const el = document.createElement(tag); if (cls) el.className = cls; if (txt != null) el.textContent = txt; return el; };
let token = new URLSearchParams(location.hash.slice(1)).get('token');
history.replaceState(null, '', location.pathname);
const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
const remember = v => store.set('paseo-usage-token', JSON.stringify({ token: v, at: Date.now() }));
const recall = () => {
  try {
    const s = JSON.parse(store.get('paseo-usage-token'));
    if (s && typeof s.token === 'string') {
      if (Date.now() - Number(s.at || 0) < REMEMBER_MS) return s.token;
      store.drop('paseo-usage-token');
    }
  } catch {}
  return null;
};
if (token) remember(token);
token ||= recall();
let last = null;
try { last = JSON.parse(store.get('paseo-usage-overview')); } catch {}
let quotaMode = store.get('paseo-usage-mode') === 'used' ? 'used' : 'remaining';
const RANK_TABS = ['models', 'providers', 'agents'];
let rankTab = RANK_TABS.includes(store.get('paseo-usage-rank')) ? store.get('paseo-usage-rank') : 'models';
function syncToggles() {
  for (const m of ['remaining', 'used']) {
    const b = $('mode-' + m); b.classList.toggle('active', quotaMode === m); b.setAttribute('aria-pressed', String(quotaMode === m));
  }
  for (const t of RANK_TABS) {
    const b = $('tab-' + t); b.classList.toggle('active', rankTab === t); b.setAttribute('aria-pressed', String(rankTab === t));
  }
}
for (const m of ['remaining', 'used']) $('mode-' + m).addEventListener('click', () => { quotaMode = m; store.set('paseo-usage-mode', m); syncToggles(); if (last) renderQuotas(last.subscriptions); });
for (const t of RANK_TABS) $('tab-' + t).addEventListener('click', () => { rankTab = t; store.set('paseo-usage-rank', t); syncToggles(); if (last) renderRankings(last); });
syncToggles();
function resetLabel(w) {
  if (w.expired) return '窗口已到期 · 等待更新';
  if (!w.resetsAt) return '重置时间未提供';
  const m = Math.ceil((Date.parse(w.resetsAt) - Date.now()) / 60000);
  if (m <= 0) return '窗口已到期 · 等待更新';
  const d = m < 60 ? m + ' 分钟' : m < 1440 ? Math.floor(m / 60) + ' 小时 ' + m % 60 + ' 分钟' : Math.floor(m / 1440) + ' 天 ' + Math.floor(m % 1440 / 60) + ' 小时';
  return d + '后重置';
}
function progress(val, cls, lbl) {
  const b = node('progress', cls); b.max = 100; b.value = val || 0;
  b.setAttribute('aria-label', (lbl || '剩余') + ' ' + (val == null ? '未知' : Math.round(val) + '%'));
  return b;
}
function renderQuotas(cards) {
  const parent = $('quotas'); parent.replaceChildren();
  if (!cards || !cards.length) { parent.append(node('div', 'empty panel', '尚未读取到有效套餐。请确认 Paseo 已配置订阅或 Usage Sources。')); return; }
  for (const card of cards) {
    const article = node('article', 'panel quota-card');
    const heading = node('div', 'provider-heading');
    heading.append(node('span', 'provider-monogram', (card.label || 'P')[0]), node('span', 'provider-name', card.label));
    if (card.plan) heading.append(node('span', 'tag', card.plan));
    article.append(heading);
    const windows = node('div', 'windows');
    (card.windows || []).forEach((w, i) => {
      const val = w.expired ? null : quotaMode === 'used' ? w.usedPercent : w.remainingPercent;
      const consumed = val == null ? 0 : (quotaMode === 'used' ? val : 100 - val);
      const state = val == null ? '' : consumed >= 90 ? 'critical' : consumed >= 75 ? 'low' : '';
      const block = node('div', 'window ' + (i ? '' : 'primary ') + state);
      const row = node('div', 'window-heading');
      const vNode = node('span', 'window-value', val == null ? '—' : String(Math.round(val)));
      if (val != null) vNode.append(node('small', '', '%'));
      row.append(node('span', 'window-name', w.label + (quotaMode === 'used' ? ' 已用' : ' 剩余')), vNode);
      block.append(row, progress(val, state, quotaMode === 'used' ? '已用' : '剩余'), node('p', 'window-reset', resetLabel(w)));
      windows.append(block);
    });
    article.append(windows);
    if (!card.windows || !card.windows.length) article.append(node('p', 'fine-print', card.error || '此套餐未提供额度窗口'));
    if (card.usage && card.usage.today) {
      article.append(node('p', 'fine-print', '今日 ' + compact(card.usage.today.totalTokens) + ' Token · ' + card.usage.today.requests + ' 次请求'));
    } else {
      article.append(node('p', 'fine-print', '今日用量未知'));
    }
    if (card.stale) article.append(node('p', 'stale-label', '缓存额度 · ' + (card.updatedAt ? time(card.updatedAt) : '未知')));
    parent.append(article);
  }
}
const RANK_NOTES = { models: '按本地会话日志实际模型聚合', providers: '按厂商家族聚合', agents: '按本地 CLI / Agent 客户端聚合' };
function renderRankings(data) {
  const rows = (data.rankings && data.rankings[rankTab]) || [];
  const total = data.usage && data.usage.week ? data.usage.week.totalTokens : 0;
  const parent = $('rank-body'); parent.replaceChildren();
  if (!rows.length) { parent.append(node('p', 'empty', '此周期暂无记录')); }
  else for (const item of rows) {
    const row = node('div', 'ranking-row'), heading = node('div', 'ranking-heading');
    const val = node('span', 'ranking-value'); val.append(node('strong', '', compact(item.totalTokens)));
    heading.append(node('span', '', item.label), val);
    const bar = progress(total ? item.totalTokens / total * 100 : 0);
    row.append(heading, bar); parent.append(row);
  }
  $('rank-note').textContent = RANK_NOTES[rankTab] || '';
}
const NS = 'http://www.w3.org/2000/svg';
function svgNode(tag, attrs, txt) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (txt != null) el.textContent = txt;
  return el;
}
function renderChart(rows) {
  const parent = $('chart'); parent.replaceChildren();
  if (!rows || !rows.length) { parent.append(node('p', 'empty', '暂无趋势数据')); return; }
  const svg = svgNode('svg', { viewBox: '0 0 420 175', role: 'img', 'aria-label': '近七日 Token 用量' });
  const max = Math.max(1, ...rows.map(r => r.totalTokens));
  for (const y of [35, 80, 125]) svg.append(svgNode('line', { x1: 0, x2: 420, y1: y, y2: y, class: 'gridline' }));
  rows.forEach((r, i) => {
    const x = 420 / rows.length * (i + .5), h = r.totalTokens / max * 100;
    const rect = svgNode('rect', { x: x - 12, y: 139 - h, width: 24, height: Math.max(2, h), rx: 3, class: i === rows.length - 1 ? 'last' : '' });
    rect.append(svgNode('title', {}, r.label + '：' + exact(r.totalTokens) + ' Token'));
    svg.append(rect, svgNode('text', { x, y: 159, 'text-anchor': 'middle' }, r.label));
  });
  parent.append(svg);
}
function render(data, offline = false) {
  const stale = offline || Object.values(data.sources || {}).some(s => s && s.state !== 'ok');
  $('connection').textContent = offline ? '离线 · 显示缓存' : stale ? '部分数据待更新' : '已连接';
  $('status-dot').className = 'status-dot ' + (stale ? 'warn' : 'ok');
  $('notice').hidden = !stale;
  if (stale) $('notice').textContent = '当前显示最后成功的统计，未获取到的数据以 — 表示。';
  $('tz-label').textContent = data.timezone || 'Local';
  renderQuotas(data.subscriptions);
  const today = data.usage && data.usage.today;
  const week = data.usage && data.usage.week;
  $('today-total').textContent = compact(today && today.totalTokens);
  $('today-caption').textContent = today ? exact(today.totalTokens) + ' Token · 今日累计' : '尚未读取到今日用量';
  const breakdown = $('breakdown'); breakdown.replaceChildren();
  for (const [label, field] of [['输入', 'inputTokens'], ['输出', 'outputTokens'], ['缓存读取', 'cacheReadTokens'], ['缓存写入', 'cacheWriteTokens']]) {
    const item = node('div', 'breakdown-item');
    item.append(node('span', '', label), node('strong', '', compact(today && today[field])));
    breakdown.append(item);
  }
  $('reasoning').textContent = '推理 ' + (today ? compact(today.reasoningTokens) : '—') + ' Token · 已包含在输出中';
  $('requests').textContent = (today ? exact(today.requests) : '—') + ' 次请求';
  $('cache-hit').textContent = (today && today.cacheHitPercent != null ? today.cacheHitPercent.toFixed(1) + '%' : '—') + ' 缓存命中';
  $('week-total').textContent = compact(week && week.totalTokens);
  $('week-requests').textContent = (week ? exact(week.requests) : '—') + ' 次请求';
  renderChart(data.trend);
  renderRankings(data);
  const obs = Object.values(data.sources || {}).map(s => s && s.observedAt).filter(Boolean).sort();
  $('updated').textContent = '汇总更新于 ' + time(obs[0] || data.generatedAt);
}
function auth(msg = '') { $('auth-error').textContent = msg; if (!$('auth').open) $('auth').showModal(); }
async function forget(dying) {
  try {
    const r = await fetch('/api/v1/device/forget', { method: 'POST', headers: { Authorization: 'Bearer ' + dying, 'Content-Type': 'application/json' }, body: '{}' });
    if (!r.ok) return false;
    const ans = await r.json(); return !!(ans && ans.forgotten);
  } catch { return false; }
}
async function load() {
  if (!token) { auth(); return; }
  $('refresh').disabled = true;
  try {
    const r = await fetch('/api/v1/overview', { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (r.status === 401) {
      if (r.headers.get('x-token-widget-service') === 'paseo-iphone-token-widget') {
        const dying = token; token = null; store.drop('paseo-usage-token');
        if (dying) void forget(dying);
        auth('令牌无效，请重新输入。');
      } else auth('服务返回 401：非本插件服务。');
      return;
    }
    if (!r.ok) throw new Error('Unavailable');
    const data = await r.json();
    if (data.schemaVersion !== 1) throw new Error('Unsupported');
    last = data; store.set('paseo-usage-overview', JSON.stringify(data));
    $('auth').close(); render(data);
  } catch {
    if (last) render(last, true);
    else { $('connection').textContent = '连接失败'; $('notice').hidden = false; $('notice').textContent = '无法连接 Paseo 插件服务，请检查 Tailscale 或内网连接。'; }
  } finally { $('refresh').disabled = false; }
}
$('auth-form').addEventListener('submit', e => { e.preventDefault(); token = $('token').value.trim(); remember(token); void load(); });
let forgetArmed = 0;
$('forget').addEventListener('click', () => {
  if (Date.now() > forgetArmed) {
    forgetArmed = Date.now() + 4000; $('forget').textContent = '确定断开？';
    setTimeout(() => { forgetArmed = 0; $('forget').textContent = '断开'; }, 4000); return;
  }
  forgetArmed = 0; $('forget').textContent = '断开';
  const dying = token; token = null; store.drop('paseo-usage-token'); last = null; store.drop('paseo-usage-overview');
  if (dying) void forget(dying);
  $('connection').textContent = '已断开'; auth('已经断开连接。');
});
$('auth').addEventListener('cancel', e => e.preventDefault());
$('refresh').addEventListener('click', () => void load());
document.addEventListener('visibilitychange', () => { if (!document.hidden) void load(); });
if (last) render(last, true);
void load();
setInterval(() => { if (!document.hidden && token) void load(); }, 60000);`;
