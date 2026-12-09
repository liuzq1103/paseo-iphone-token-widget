# iPhone 额度小组件

iPhone 额度小组件将 iOS 端 [Scriptable](https://scriptable.app/) 桌面小组件与 Paseo 宿主连接起来，让你直接在电脑端编排显示内容与排序，并在 iPhone 主屏幕实时查看各订阅配额与本地 Token 用量。

## 工作原理

1. 配额采集读取 Paseo 原生用量源（通过 Paseo 守护进程接口读取，并在强制刷新或异常时调用 `paseo usage ls --refresh --json`），并原生识别多种兼容的多供应商 Paseo UsageSource 插件输出。同时支持在设置中添加多个可命名、可独立启停并分别鉴权的只读外部配额 JSON 源（例如多台网关或可信 HTTPS 端点导出的配额 JSON），并行拉取 Paseo 未直接查询的转发订阅；当同一账号同时存在于 Paseo 原生与外部源时，可在卡片上单独选择「自动 / 仅 Paseo / 仅外部源 / 都保留」。本插件不保存上游模型厂商 API Key，单个厂商偶发 `fetch failed` 时自动保留上一次有效配额窗口并标为缓存状态。
2. 真实 Token 统计以只读方式增量扫描宿主本机编程助手会话日志（仅统计 Token 数值、模型名、时间戳与错误计数，不读取或上传对话原文），计算今日、近 7 日总量、趋势及模型排行，并在缓存与输出前剔除邮箱 `@domain` 后缀。
3. 桌面端远程控制与日常配置全部集中在插件主页面，支持中英文双语界面（默认跟随 Paseo 语言设置，也可在顶部手动切换跟随/中文/EN）：可就地切换连接模式与对应网络/云端地址（局域网网卡、自定义 HTTPS 域名、云端 Gist/Webhook 开关与目标）、设置刷新频率、统一切换全尺寸小组件剩余/已用百分比、指定小号组件单卡、勾选与拖拽排序中/大号组件与移动网页显示的订阅（最多每页 6 张）、重命名卡片且无需重新扫码。右上角「插件设置」仅保留监听端口、恢复默认、本地 `0600` 密文凭据与可选外部配额 JSON 源，与主页面零重复。
4. iPhone 端 Scriptable 脚本来源与安装边界：
   - 两个脚本（`scriptable/UsageWidget.js` 与 `scriptable/SetupUsageWidget.js`）均随本插件仓库直接打包分发。
   - 建议直接从 Paseo 插件界面一键复制内嵌的 `UsageWidget.js` 到 iPhone Scriptable（Tailscale 端到端加密网段或自定义 HTTPS 下也支持扫码下载包内脚本）。
   - `SetupUsageWidget.js` 仅请求 JSON 状态与配对接口（`/api/v1/overview`、`/api/v1/session` 或云端快照 JSON），只把配置与只读令牌写入 iOS Keychain，**绝不会通过网络下载或覆写任何可执行 JavaScript 代码**。
5. 提供两种连接方式：
   - 直连模式（推荐）：仅绑定在所选 Tailscale 虚拟网段 IP、私有局域网 IP 或 `127.0.0.1`（自定义 HTTPS 反代）的 `8792` 端口。Tailscale 与 HTTPS 模式扫码页提供下载或直接复制引导；在明文局域网（LAN）模式下，扫码页**不提供 `.js` 文件下载链接**，仅提供一键唤起本地 `SetupUsageWidget` 将 Keychain 令牌配对写入，并引导从 Paseo 页面复制随包分发的脚本。
   - 无 Tailscale 云端快照兜底：Paseo 官方中转（`relay.paseo.sh`）采用 WebSocket 与 Noise_NK 加密握手，iOS WidgetKit 小组件在后台唤醒期间无法执行长连接加密握手。若按需开启云端快照推送，插件可将已剔除账号名、宿主机名与原始报错的脱敏 JSON 推送到 **GitHub Secret Gist（未列出链接，`public: false`）** 或 **自定义 HTTPS Webhook**。请注意：GitHub Secret Gist 属于**凭链接可访的未列出（unlisted）资源而非严格私有仓库**，任何知晓该 Gist 链接的人均可读取其中的脱敏快照；如需严格鉴权读取，请选用带 Pull Bearer Token 的自定义 HTTPS Webhook。

## 配置与使用

- 运行要求：Paseo `>=0.19.1`、iPhone 免费应用 Scriptable，以及双端 Tailscale、同局域网 Wi-Fi、自建 HTTPS 反向代理，或 GitHub Personal Access Token（`gist` 权限）/ HTTPS Webhook。
- 支持平台：运行 Paseo 的 Windows、macOS 与 Linux 宿主机，以及 iOS / iPadOS 上的 Scriptable。
- 在 Paseo 侧边栏底部或命令中心打开「iPhone 额度小组件」，选择连接模式并编排显示卡片，将包内提供的 `UsageWidget.js` 复制到 iPhone Scriptable，完成配对后添加桌面小组件即可。
- 安装命令、Windows 代理 `NODE_USE_ENV_PROXY=1` 排障、补充配额源配置及 Scriptable 参数说明，请参阅项目 [README](https://github.com/liuzq1103/paseo-iphone-token-widget/blob/main/README.md)。

## 功能范围、数据访问与限制

- 本地文件读取与持久化：
  - 只读扫描日志目录：`~/.claude/projects`、`~/.claude.*/projects`、`~/.codex/sessions`、`~/.gemini/antigravity-cli/conversations`、`~/.antigravity/conversations`、`~/.pi/agent/sessions` 与 `~/.omp/agent/sessions`。
  - 只读读取 `~/.paseo/config.json`（仅检查守护进程监听地址提示）。
  - 数据持久目录（权限 `0600`）：`~/.paseo/plugin-data/iphone-token-widget/`（存放 `state.json`、`snapshot.json` 与 `token-cache.json`，设备令牌仅存 SHA-256 哈希）。
- 网络监听与外发：
  - 直连端口默认为 `8792`（可在 `1024-65535` 间修改），拒绝公网明文 HTTP 地址，所有已配对设备可在 Paseo UI 中随时单台撤销。
  - 云端快照与外部配额 JSON 源默认全部关闭；仅在用户主动开启后访问 `api.github.com` 或用户填写的 HTTPS/内网只读地址。
- 运行期间不会自动下载或安装任何外部软件，也不会干扰 Agent 运行。
- iOS 小组件后台刷新频率受系统 WidgetKit 调度限制。
