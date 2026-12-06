# Paseo iPhone Token Widget

将 **Paseo** 宿主采集到的各 AI 订阅剩余配额与本地真实 Token 用量，实时同步到 **iPhone Scriptable 桌面小组件** 的轻量插件。

不同于在桌面端堆叠复杂图表大盘，本插件专注于移动端高频看数体验：**手机相机扫码即配对、原生支持 Tailscale/局域网直连，并为未安装 Tailscale 的 iPhone 提供可选的私有云端 HTTPS 快照兜底**。

![Paseo iPhone Token Widget 预览](assets/preview.png)

## 核心特性

- **100% Paseo 原生配额源**：直接读取 Paseo 内置订阅配额接口（`paseo.providers.listUsage()` + `paseo usage ls --json` 自动回退），自动兼容 Claude、Codex、Antigravity、MiniMax、GLM 等各订阅源，自动剔除账号邮箱域名后缀。
- **本地真实 Token 增量统计**：带缓存扫描本机 Claude Code、Codex CLI、Antigravity、Pi 与 OMP 的会话日志，精确去重流式分片与累计计数，输出今日/近 7 日 Token 总量、缓存命中率、7 日趋势与模型排行。
- **双模式安全连接（兼顾有/无 Tailscale 用户）**：
  - **主模式 · 直连模式（Tailscale / 局域网 / 自定义 HTTPS）**：在 Daemon 宿主机暴露轻量 HTTP JSON 服务（默认端口 `8792`），提供 10 分钟一次性扫码配对链路 `/p/<code>` 与按设备隔离的 SHA-256 只读 Bearer 令牌。
  - **兜底模式 · 云端快照推送（无需 Tailscale）**：Paseo 官方中转（`relay.paseo.sh`）基于 WebSocket + `Noise_NK` 端到端加密握手通信，iOS WidgetKit 桌面小组件在后台短暂唤醒时无法稳定执行长连接 Noise 握手。因此本插件额外提供**可选、默认关闭的云端快照推送**：将严格脱敏的只读 JSON（剔除邮箱、主机名、报错详情）定时推送到你自己的 **GitHub Private Gist** 或 **自定义 HTTPS Webhook / Worker**，让不装 Tailscale 的 iPhone 也能通过标准 HTTPS GET 流畅刷新桌面小组件。
- **轻量 Paseo 客户端页面**：聚焦于连接模式切换、内嵌 SVG 一键配对二维码、Scriptable 脚本与配对参数一键复制、实时额度摘要与连接探活，完整适配 Paseo 深色/浅色主题及移动端紧凑布局。

## 安装插件

通过 Git 安装指定版本（推荐）：

```bash
paseo plugin add git:liuzq1103/paseo-iphone-token-widget --ref v1.0.0
```

或在本地开发调试时直接安装工作区目录：

```bash
paseo plugin install /path/to/paseo-iphone-token-widget
```

> 中文概览与英文说明分别见 [OVERVIEW.zh-CN.md](OVERVIEW.zh-CN.md) 与 [OVERVIEW.md](OVERVIEW.md)；English documentation is available in [README.en.md](README.en.md).

## 快速配对 iPhone 桌面小组件

### 方案 A：直连模式（Tailscale / 同局域网 / 自定义 HTTPS）

1. 在 Paseo 侧边栏底部点击 **「iPhone 额度小组件」**（或在命令中心搜索打开）。
2. 在页面顶部选择 **Tailscale 直连**（推荐）或 **局域网直连**。
   - 如宿主机已登录 Tailscale，插件会自动识别 `100.x.y.z` 尾网地址与在线 iOS 设备，并仅监听该尾网接口，不暴露给公网。
3. 使用 iPhone 原生相机扫描页面中的二维码（`/p/<code>`），浏览器会打开一键安装页面：
   - 点击 **下载 `UsageWidget.js`** -> 在「文件」中分享 -> 用 **Scriptable** 打开保存为 `UsageWidget`。
   - 或在插件页点击 **复制 `UsageWidget.js`**，在 Scriptable 新建名为 `UsageWidget` 的脚本粘贴保存后运行一次。
4. 首次运行会自动使用脚本中内嵌的一次性配对码向 `/api/v1/session` 换取只读 Bearer 令牌并安全存入 iOS **Keychain**。
5. 回到 iPhone 主屏幕长按空白处 -> **+** -> 搜索 **Scriptable** -> 选择小/中/大尺寸 -> Script 选择 `UsageWidget`。

> 直连模式同样支持点开 Scriptable 小组件直接跳转到内置的轻量移动网页视图（`/`），查看完整 7 日趋势与模型消耗明细。

### 方案 B：无 Tailscale 兜底（GitHub Private Gist / 自定义 HTTPS Webhook）

1. 打开插件右上角 **「插件设置」**：
   - 将连接模式切换为 **云端快照（无 Tailscale）** 并开启 **云端快照推送**。
   - **GitHub Private Gist（零自建成本）**：填入具有 `gist` 权限的 GitHub Personal Access Token（首次推送可留空 Gist ID，插件会自动创建**私有** Gist 并记住 ID）。
   - **自定义 HTTPS Webhook / Worker**：填入支持接收 `POST`/`PUT` 快照的 HTTPS 推送地址与只读 `GET` 拉取地址（如 Cloudflare Worker + KV），可分别配置 Bearer 鉴权令牌。
2. 点击 **立即推送一次** 并执行 **测试云端拉取**，确认返回绿色的 `schemaVersion: 1` 校验通过。
3. 回到插件主界面选择以下任一方式配置 iPhone：
   - 在插件页点击 **「复制 `UsageWidget.js`」**（脚本内已安全写入云端读取配置），粘贴进 iPhone 的 Scriptable，或
   - 若已在 iPhone 上安装 `UsageWidget`，用相机扫描「云端配置更新二维码」，通过 `scriptable:///run?scriptName=SetupUsageWidget&cfg=...` 一键更新 Keychain。

## Scriptable 小组件参数指南

长按桌面小组件 -> **编辑小组件** -> **Parameter**：

| 小组件尺寸 | Parameter 示例 | 效果 |
| --- | --- | --- |
| 小号（Small） | `claude` / `codex` / `antigravity` | 显示对应订阅的主配额窗口与今日 Token |
| 小号多账号 | `antigravity@work` | 指定同一服务商下的某个账号卡片 |
| 显示已用比例 | `codex\|used` 或 `used` | 切换为显示「已用 %」（默认显示「剩余 %」） |
| 恢复剩余比例 | `remaining` | 强制以「剩余 %」展示（覆盖插件默认设置） |
| 中/大号翻页 | `page=2` 或 `page=2\|used` | 当订阅卡片超过 6 张时切换到第 2 页 |

## 安全边界与隐私设计

- **一次性扫码配对码**：默认 10 分钟过期，一旦被手机消费或超过尝试次数即失效并自动轮换。
- **只读最小权限令牌**：每台已配对设备分配独立的 256-bit 随机 Bearer 令牌，宿主机只以 SHA-256 哈希落盘（`~/.paseo/plugin-data/iphone-token-widget/state.json`，权限 `0600`），可在 Paseo UI 随时单台撤销。
- **Host / Origin 校验与限流**：直连服务拒绝伪造 `Host` 与跨站浏览器请求，并限制公网明文 HTTP（自定义外部地址必须为 `https://` 或私有/Tailscale 网段）。
- **云端严格脱敏**：`sanitizeForCloud()` 会强制剔除邮箱本地部分（如将 `Antigravity · work` 转为 `Antigravity #1`）、宿主机名与原始错误字符串，防止敏感信息出现在第三方云端存储。

## 本地开发与验证

```bash
npm install
npm run build   # 依次运行 TypeScript 类型检查、跨端审计 Lint 与全部单元/集成测试
```

## 开源许可与致谢

- [MIT License](LICENSE)
- 部分移动端页面与 Scriptable 排版/配对交互参考并致谢上游开源项目 `magpie-page-token-widget`（MIT），详见 [NOTICE](NOTICE)；数据采集、Paseo 集成架构与无 Tailscale 云端快照兜底逻辑已全部基于 Paseo 插件规范独立重写实现。
