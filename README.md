# Paseo iPhone Token Widget

将 **Paseo** 宿主采集到的各 AI 订阅剩余配额与本地真实 Token 用量，实时同步到 **iPhone Scriptable 桌面小组件** 的轻量插件。

专注移动端看数体验与桌面端集中控屏：**无需在手机端折腾脚本参数，直接在电脑 Paseo 页面勾选要显示的订阅、拖拽排顺序、指定小号组件卡片、自定义显示别名与刷新频率，保存后手机下一次刷新即同步生效**。

![Paseo iPhone Token Widget 预览](assets/preview.png)

## 核心特性

- **桌面端全量控制手机端展示**（与原小组件配置习惯对齐）：
  - **中/大号订阅编排 vs 小号单卡**：订阅列表中的勾选、拖拽 `⋮⋮` 把手 / `↑` `↓` 排序决定 **中/大号组件** 与移动网页显示的卡片（每页最多 6 张），支持「跟随全部 ✓」与「手动勾选」（保底至少保留 1 张）；**小号组件** 则仅显示上方单独挑选的那 1 张卡片。
  - **自定义别名与双语界面**：点击卡片「改名」即可修改 iPhone 上显示的卡片名称（**无需重新扫码**，系统桌面按 iOS WidgetKit 节奏刷新，或在 Scriptable 点开运行一次立即生效）；插件界面自动跟随 Paseo 语言设置（支持头部 `跟随 / 中文 / EN` 切换）。
  - **更新节奏与数字方向**：一键切换全尺寸小组件显示「剩余 %」或「已用 %」，以及后台采样节奏（智能 / 1m / 2m / 5m）。
- **Paseo 原生配额源 + 多供应商聚合插件兼容 + 异常容错**：
  - 优先读取 Paseo 守护进程配额，点右上角「刷新」强制调用 `paseo usage ls --refresh --json` 重新向各厂商拉取。
  - 原生兼容 [`kogekiplay/paseo-magpie`](https://github.com/kogekiplay/paseo-magpie) 等多供应商 Paseo UsageSource 插件输出的中文时段（`5 小时` / `7 天` / `每周`）与多账号 / 聚合卡（如 `Zhipu GLM`、`ChatGPT · alice`、`ChatGPT · 总额度`），并支持对 Paseo 与外部源重复出现的同账号卡片单独切换「自动 / Paseo / 外部源 / 都保留」。
  - 当某个订阅临时报错（例如 `fetch failed`）时，自动保留该卡片最近一次有效的配额窗口并标灰「上次缓存」，避免手机桌面突然变白。
- **可选外部只读配额 JSON 源（支持多源并行接入，默认关闭）**：
  - 在 **「插件设置 → 外部配额 JSON 源」** 支持添加多个自定义名称、可单独启停的只读配额源，并各自保存 Bearer Token（本机优先使用 `http://127.0.0.1:<端口>/v1`，支持自动发现同源 `/quotas` 接口）。本插件不存储任何上游厂商的私密 API Key。
- **信息丰富的桌面订阅卡片**：每张卡片紧凑展示所有配额窗口进度条（如 5 小时、每周 7d、`Gemini`、`Claude & GPT` 额度）、当前是否正在运行（含实时活跃模型）以及今日 / 近 7 日 Token 用量。
- **本地真实 Token 增量统计**：增量扫描 Claude Code、Codex CLI、Antigravity、Pi 与 OMP 本地会话日志，输出今日 / 近 7 日 Token 总量、缓存命中率与模型排行。
- **安全的 iPhone 双模式连接（兼顾有/无 Tailscale 用户）**：
  - **主模式 · Tailscale / 局域网 / 自定义 HTTPS 直连**：默认端口 `8792`，10 分钟一次性扫码配对链路 `/p/<code>` + 按设备 SHA-256 隔离的只读 Bearer 令牌。两个 Scriptable 脚本均随插件源码直接分发，`SetupUsageWidget.js` 仅验证 JSON 与写入 Keychain，**绝不经局域网明文 HTTP 下载可执行脚本**。
  - **兜底模式 · 无 Tailscale 云端快照推送**：Paseo 官方中转（`relay.paseo.sh`）基于 WebSocket + `Noise_NK` 加密握手，无法由 iOS Scriptable WidgetKit 后台刷新直接轮询。可按需开启 **GitHub Secret Gist（未列出链接，凭 URL 可读脱敏 JSON）** 或 **自定义 HTTPS Webhook（支持 Bearer Token 严格鉴权，推荐用于高敏感场景）**。

## 常见问题排查

### 1. 如何查看通过中转网关（如在 Claude 下接入智谱 GLM）使用的配额？

有两种做法，任选其一：
1. **推荐（Paseo 原生生态联动）**：在 Paseo 中同时安装 [`kogekiplay/paseo-magpie`](https://github.com/kogekiplay/paseo-magpie)，由它向 Paseo 原生注册 `Zhipu GLM`、`MiniMax (China)` 及多账号 ChatGPT 配额并展示每轮真实路由；本插件可自动识别其中文时间窗口、账号卡与「总额度」卡并同步至 iPhone，无需重复配置。
2. **仅使用本插件（只读 JSON 源）**：若网关服务在本机导出了配额 JSON（如本地 `3425` 端口），可在 **「插件设置 → 外部配额 JSON 源」** 填入 `http://127.0.0.1:3425/v1`（插件会自动发现同源 `/quotas` 接口）并点击 **保存并测试**；若填写 Tailscale/局域网 IP 遇到 `HTTP 401`，请改为 `127.0.0.1` 本机地址或填写 Bearer Token。本插件绝不收集模型厂商的私密 API Key。

### 2. 为什么 Codex 等外网订阅有时会在 Paseo 报 `fetch failed`？

在 Windows 上如果开启了本地代理（如 `127.0.0.1:7890`），Paseo 守护进程内的 Node 原生 `fetch()` 只有在设置了环境变量 **`NODE_USE_ENV_PROXY=1`**（或代理客户端开启 TUN 模式）时才会经过代理，否则会直连 `https://chatgpt.com/backend-api/wham/usage` 并超时报错。在系统环境变量添加 `NODE_USE_ENV_PROXY=1` 后重启 Paseo 即可根本解决；同时本插件会自动保留上一次有效配额窗口并触发后台 `--refresh` 重试。

## 安装插件

通过 Git 安装指定版本（推荐）：

```bash
paseo plugin add git:liuzq1103/paseo-iphone-token-widget --ref v1.5.1
```

若已发布至 npm（包名 `paseo-iphone-token-widget`），也可通过 npm 安装：

```bash
paseo plugin add npm:paseo-iphone-token-widget
```

或在本地开发调试时直接安装工作区目录：

```bash
paseo plugin install /path/to/paseo-iphone-token-widget
```

> 中文概览与英文说明分别见 [OVERVIEW.zh-CN.md](OVERVIEW.zh-CN.md) 与 [OVERVIEW.md](OVERVIEW.md)；English documentation is available in [README.en.md](README.en.md).

## 快速配对 iPhone 桌面小组件

### 方案 A：直连模式（Tailscale / 同局域网 / 自定义 HTTPS）

1. 在 Paseo 侧边栏底部点击 **「iPhone 额度小组件」**，在左侧选择 **Tailscale 直连**（推荐）或 **局域网直连**，在右侧配置好要展示的订阅、顺序、名称和小号组件卡片。
2. 在插件页点击 **「复制 `UsageWidget.js` (含当前配置)」** 粘贴到 iPhone **Scriptable** 中新建名为 `UsageWidget` 的脚本并保存；若使用「局域网直连」，也可提前复制 `SetupUsageWidget.js` 至 Scriptable，再用相机扫码一键写入 Keychain 令牌。
3. 在 Scriptable 中运行一次完成配对后，长按 iPhone 主屏幕添加 Scriptable 小组件并选择 `UsageWidget`（Parameter 留空即全权跟随电脑端配置）。

### 方案 B：无 Tailscale 兜底（GitHub Secret Gist 未列出链接 / 自定义 HTTPS Webhook）

1. 在插件主页面左侧直接将连接模式切为 **云端快照**，就地开启定时推送并选择存储方式（**GitHub Secret Gist** 或 **自定义 HTTPS Webhook**），填写 Gist ID / Webhook URL 并保存；再到右上角 **「插件设置 → 云端快照凭据」** 填入 GitHub PAT（`gist` 权限）或 Webhook Bearer Token（仅以 `0600` 保存在本机）。请注意 GitHub Secret Gist 为未列出链接，凭链接即可读脱敏快照 JSON；高敏感场景推荐带 Pull Token 的 Webhook。
2. 回到主页面点击 **立即推送快照** 和 **测试云端拉取** 验证通过，扫码页即自动生成云端配对二维码。
3. 在插件主页点击 **复制 `UsageWidget.js` (含当前配置)** 粘贴到 Scriptable（或运行 `SetupUsageWidget` 写入 Keychain），桌面添加组件即可使用。

## Scriptable 多组件同时使用与参数覆盖（可选）

同一部 iPhone 可以在桌面同时放置 **多个 Scriptable 小组件**，各自独立设置 Parameter 来呈现不同卡片组合。电脑端改名或调序无需重配二维码，只需留空或按如下参数覆盖即可：

| 小组件尺寸 | Parameter 示例 | 效果 |
| --- | --- | --- |
| 小号（Small） | `codex` / `codex@fangzt98` / `glm` | 单独盯某一个订阅或特定账号 |
| 中/大号多卡自选 | `codex,glm` 或 `codex,codex@fangzt98\|used` | 在同一张中/大号组件只展示指定卡片列表（可从插件卡片底部一键复制参数 ID） |
| 显示口径覆盖 | `used` / `remaining` / `codex\|used` | 强制按已用或剩余百分比展示 |
| 中/大号翻页 | `page=2` 或 `page=2\|used` | 卡片超过 6 张时切换到第 2 页 |

## 本地开发与验证

```bash
npm install
npm run typecheck
npm run lint
npm test
```

## 开源许可与致谢

- [MIT License](LICENSE)
- 部分移动端网页与 Scriptable 排版/配对交互参考上游开源项目 `magpie-page-token-widget`（MIT），详见 [NOTICE](NOTICE)。
