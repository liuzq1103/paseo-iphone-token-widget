# iPhone 额度小组件

iPhone 额度小组件将 iOS 端 [Scriptable](https://scriptable.app/) 桌面小组件与 Paseo 宿主连接起来，让你无需打开桌面客户端即可在 iPhone 锁屏或主屏幕上实时查看各订阅配额与本地 Token 用量。

## 工作原理

1. 配额采集复用 Paseo 原生用量源（通过 Paseo 守护进程接口读取，并在冷启动时自动回退到 `paseo usage ls --json`），在缓存和输出前自动剔除邮箱域名后缀。
2. 真实 Token 统计按增量缓存扫描宿主本机的编程助手会话日志（支持 Claude Code、Codex CLI、Antigravity、Pi 与 OMP），汇总今日、近 7 日消耗、7 日趋势以及模型/提供商排行。
3. 提供两种适配不同网络环境的 iPhone 连接模式：
   - 直连模式（推荐）：插件在 Tailscale 虚拟网卡 IP、局域网私有 IP 或本机回环地址（配合自定义 HTTPS 反向代理）启动轻量 HTTP JSON 服务（默认端口 `8792`）。使用 iPhone 相机扫码或运行安装脚本，会通过 10 分钟一次性配对码为该手机签发独立的只读 Bearer 令牌（宿主机仅保存 SHA-256 哈希）。
   - 无 Tailscale 云端快照兜底：Paseo 官方中转服务（`relay.paseo.sh`）基于 WebSocket 与 Noise_NK 加密握手传输数据，iOS Scriptable 桌面小组件在 WidgetKit 后台刷新阶段无法稳定完成长连接加密握手。若你的 iPhone 不便安装 Tailscale，可按需开启云端快照推送：插件会按设定间隔（默认 180 秒，10 分钟内数据未变化则跳过请求）将严格脱敏的 JSON 推送至你的 GitHub Private Gist 或自定义 HTTPS Webhook，供 iPhone 通过标准 HTTPS GET 刷新小组件。

## 配置与使用

- 运行要求：Paseo `>=0.19.1`、iPhone 上的 Scriptable 应用，以及以下任意一种网络条件：双端 Tailscale、同一局域网 Wi-Fi、自建 HTTPS 反向代理，或配置 GitHub Personal Access Token（勾选 `gist` 权限）/ HTTPS Webhook 接收端。
- 支持平台：运行 Paseo 的 Windows、macOS 与 Linux 宿主机，以及 iOS / iPadOS 上的 Scriptable。
- 在 Paseo 侧边栏底部或命令中心打开「iPhone 额度小组件」，选择连接模式，扫码配对或一键复制 `UsageWidget.js` / `SetupUsageWidget.js` 到 Scriptable，再将 Scriptable 小组件添加到 iPhone 桌面即可。
- 完整安装命令、小组件参数（如切换单一厂商、显示已用/剩余、分页 `page=2`）与排查说明，请参阅项目 [README](https://github.com/liuzq1103/paseo-iphone-token-widget/blob/main/README.md)。

## 功能范围、数据访问与限制

- 本地文件访问：插件只读扫描本机 `~/.claude`、`~/.codex`、`~/.gemini/antigravity-cli`、`~/.antigravity`、`~/.pi` 与 `~/.omp` 中的会话日志，并将插件状态保存在 `~/.paseo/plugin-data/iphone-token-widget`。
- 网络监听与外发：
  - 直连模式仅监听你所选的 Tailscale IP、私有局域网 IP 或 `127.0.0.1`（默认端口 `8792`，可在设置中调整 `1024-65535`）；拒绝公网明文 HTTP 地址；所有已配对设备可在 Paseo UI 中随时单独撤销。
  - 云端快照推送默认关闭；仅在你主动配置后，将已剔除邮箱账号名、主机名与错误详情的脱敏摘要通过 HTTPS 发送至 `api.github.com`（私有 Gist）或你指定的 HTTPS Webhook。
- 运行期间不会自动下载或安装任何外部软件，也不会干扰正在运行的 Agent 会话。
- 显示的配额取决于当前 Paseo 中已配置的订阅源，iOS 小组件后台刷新频率受系统 WidgetKit 调度限制。
