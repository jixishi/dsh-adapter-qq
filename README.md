# dsh-adapter-qq

[![npm version](https://img.shields.io/npm/v/dsh-adapter-qq.svg)](https://www.npmjs.com/package/dsh-adapter-qq)
[![npm downloads](https://img.shields.io/npm/dm/dsh-adapter-qq.svg)](https://www.npmjs.com/package/dsh-adapter-qq)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A524-brightgreen.svg)](package.json)
[![DSH](https://img.shields.io/badge/dsh-0.3.0--rc.1-blue.svg)](package.json)

在 **QQ 里直接使用 DeepSeek Harness（DSH）**：把手机/桌面 QQ 变成 DSH Agent 的聊天窗口，享受完整的编码与执行能力（读写文件、执行命令、跑代码、子代理、多步规划、工作流），并与 DSH Web UI 实时双向同步。

> 当前版本 **0.3.1**，适配 DSH **0.3.0-rc.1**（`engines.dsh: ^0.3.0-rc.1`，Node ≥ 24.22.3）。完整变更见 [CHANGELOG.md](./CHANGELOG.md)。

---

## 它能做什么

- **像聊天一样用 DSH**：在 QQ 单聊里发文字、图片或文件，DSH Agent 照常读写文件、跑命令、执行工具，过程与结果实时回到 QQ。
- **和 Web UI 同屏**：QQ 里的提问会出现在 Web UI，Web UI 的提问与执行也会推到 QQ；遇到需要授权的操作，两端同时弹审批卡，点哪边都生效。
- **移动端更好点**：会话列表、工作区、预设、模型、权限、任务都有分页操作板，点按钮即可切换，不必记命令。
- **后台也不打扰**：慢任务可订阅后合并推送；定时任务完成后把结果推给你；夜间可静默，失败的通知会自动排队重投。

---

## 快速开始（真的很快）

1. **安装插件**

   ```bash
   # <profile> 换成你的 profile 名，桌面版默认通常是 desktop
   dsh plugin --profile <profile> add dsh-adapter-qq
   ```

2. **扫码绑定**：打开 DSH Web UI（`dsh web` 启动时打印地址，端口不固定）→ **设置 → 插件 → QQ 机器人** → 点「生成绑定二维码」，用手机 QQ 扫码确认。AppID / AppSecret / 绑定 OpenID 会**自动填好**（二维码约 2 分钟有效）。

3. **私聊开聊**：保存后即时生效，直接在 QQ 给机器人发消息即可。

> 不想扫码也可在该页手工填写 AppID/AppSecret。升级/卸载：`dsh plugin --profile <profile> update` / `remove dsh-adapter-qq`。

> 📖 各功能实际长什么样？见 **[功能图解 FEATURES.md](./FEATURES.md)**。

---

## 核心功能

### 会话与工作区
- **新建会话向导**：`/new` 四步走——**工作区 → 预设 → 权限 → 模型**，每一步都有操作板可点，也可用文本等价命令推进；工作区按路径树形展示、超过 6 个自动分页。
- **工作区管理**：`/ws` 列表 / `new <路径> [标题]` 新建 / `rename <序号> <标题>` 重命名 / `delete <序号> confirm` 删除（只移除注册，保留目录与历史）。
- **分页会话列表**：每页会话带互不重复的 emoji，点按键或 `/switch <序号|emoji|关键字>` 切换。

### 对话与执行
- **实时执行同步**：工具调用、思考与最终回复实时推到 QQ，长文本自动分段，被动回复过期自动降级为主动消息。
- **双向审批**：审批卡同时推 QQ 与 Web UI，点「允许/拒绝」任一端即结算，不悬挂。
- **多问题/多选提问**：按「第 1/3 题」逐题作答后一次提交；多选题可反复点选或 `/answer <ID> A,B`。

### 通知与后台
- **会话订阅**：`/subscribe` 订阅非活跃会话，后台消息按间隔合并成一条摘要推送（1/5/15/30/60 分钟）。
- **订阅降噪**：支持**关键词过滤**（只推含指定关键词的消息）与**静默时段**（如 23:00-08:00，夜间攒到结束后再推），配置项见下表。
- **定时任务结果推送**：官方定时任务执行完把结果推送到 QQ，长结果自动渲染成图片。
- **通知 outbox**：发送失败的通知写入持久化待发队列，网关重连或巡检时自动补发，不丢消息。
- **后台任务可操作**：`/jobs` 查看运行中的后台任务，`/jobs show <id>` 看尾部输出、`/jobs stop <id>` 停止。

### 管理与自检
- **技能 / MCP**：`/skills`、`/mcp` 分页查看并按需启停/重启（走官方能力，缺失自动降级为只读）。
- **一键自检**：`/diag` 检查凭证、网关、会话、MCP、订阅、渲染引擎等并给修复建议。
- **文本/文件收发**：`/render` 把文本渲染成图片；`/send <路径>` 发文件；Agent 回复里的图片/文件自动转 QQ 富媒体。
- **用量费用（可选）**：安装 `dsh-token-metrics` 或 `@kenz1117/dsh-ui-usage-billing` 后可用 `/usage` 查看费用/Token/缓存/热力图等。

---

## 常用指令速查

在 QQ 单聊里发指令，或直接点底部菜单/操作板按钮。指令也支持中文别名。

### 会话 / 工作区
| 指令 | 说明 |
| :--- | :--- |
| `/sessions [页码]` | 分页会话列表，点按键切换 |
| `/new` | 四步新建会话向导（工作区→预设→权限→模型） |
| `/ws` 或 `/工作区` | 工作区管理（列表/新建/重命名/删除） |
| `/switch <序号\|emoji\|ID>` / `/current` | 切换 / 查看当前会话 |
| `/status` / `/tasks` / `/jobs` | 状态图 / 自动化任务 / 后台任务 |

### 预设 / 模型 / 权限
| 指令 | 说明 |
| :--- | :--- |
| `/model [名称或序号]` | 查看/切换模型 |
| `/effort [等级]` | 查看/切换思考等级（off…max） |
| `/preset [名称]` | 查看/切换预设 |
| `/permission [模式]` | 查看/切换权限（只读 / 工作区 / 全系统） |
| `/stats` | 当前会话统计卡片 |

### 订阅 / 通知
| 指令 | 说明 |
| :--- | :--- |
| `/subscribe [会话] [分钟]` | 订阅非活跃会话并合并推送 |
| `/subscriptions` / `/unsubscribe` | 订阅列表 / 取消订阅 |
| `/reply <会话> [内容]` | 定向快速回复（不切换当前会话） |
| `/flush [会话]` | 立即推送缓冲的订阅摘要 |
| `/push` | 定时任务自动推送管理 |

### 技能 / MCP / 渲染 / 文件
| 指令 | 说明 |
| :--- | :--- |
| `/skills` / `/skill <名称>` / `/skill on\|off <名称>` | 技能列表 / 详情 / 启停 |
| `/mcp` / `/mcp <ID>` / `/mcp on\|off\|restart <ID>` | MCP 列表 / 详情 / 启停 / 重启 |
| `/render [文本]` / `/send <路径>` | 渲染成图片 / 发送文件 |
| `/diag` | 一键诊断自检 |

### 执行控制
| 指令 | 说明 |
| :--- | :--- |
| `/cancel` 或 `/stop` | 中止当前轮次 |
| `/approve` / `/reject` | 批准 / 拒绝审批 |
| `/answer <ID> <选项>` | 回答提问 |
| `/menu` / `/help` | 重新注册底部菜单 / 使用帮助 |

> Agent 还可调用插件注册的工具 **`qq_render_text_image`** 与 **`qq_send_file`**。

---

## 设置项

在 **设置 → 插件 → QQ 机器人** 中调整（均即时生效，无需重启）。表中为常用项。

| 配置项 | 说明 | 默认 |
| :--- | :--- | :--- |
| `appId` / `clientSecret` | QQ 开放平台凭证（Secret 密文遮罩） | `""` |
| `sandbox` | 连接沙箱环境（上线前保持开启） | `true` |
| `userOpenid` | 绑定用户 OpenID（留空则首条消息自动绑定） | `""` |
| `defaultPreset` / `defaultCwd` | 新建会话默认预设 / 工作目录 | `standard` / `""` |
| `autoRegisterMenu` | 启动后自动注册底部快捷菜单 | `true` |
| `sessionPageSize` / `sessionPathDisplay` | 每页会话数 / 路径显示（`tail`/`full`） | `6` / `tail` |
| `autoSendAttachments` | 自动转发 Agent 回复中的图片/文件 | `true` |
| `streamReply` / `streamIntervalMs` | 流式回复开关 / 间隔 | `false` / `1500` |
| `renderWidth` / `renderTheme` | 文本渲染宽 / 主题 | `900` / `light` |
| `subscriptionSendMode` | 订阅通知形式：`text`/`auto`/`image` | `text` |
| `subscriptionKeywords` | 订阅**关键词过滤**（逗号分隔，留空不过滤） | `""` |
| `subscriptionQuietHours` | 订阅**静默时段**（如 `23:00-08:00`，留空不静默） | `""` |
| `busyDelivery` | 运行中普通文本：`steer` 立即插话 / `queue` 排队 | `steer` |
| `notifyTurnAbnormal` / `notifyRestartRecovery` | 异常结束提示 / 重启补发提示 | `true` / `false` |

---

## 常见问题

1. **收不到回复 / 报错 `11255`**：检查 AppID、AppSecret 是否正确，`sandbox` 与后台环境是否一致。
2. **连不上 `bots.qq.com` / DNS 失败**：若用了带 fake-ip 的代理，请让 `*.qq.com` 直连。
3. **切换预设提示 `agent preset is fixed`**：DSH 约定会话开跑后预设固化，请用 `/new` 新建会话再选预设。
4. **`/skills` 或 `/mcp` 只读**：技能列表走官方核心服务（DSH 无启停接口）；MCP 启停使用官方连接器管理面。
5. **`/render` 慢或回退引擎**：默认内嵌 Typst（无需系统安装），失败才回退浏览器/Pillow/SVG；可用 `QQ_ADAPTER_BROWSER`、`QQ_ADAPTER_PYTHON` 指定。
6. **发大文件失败**：>5MB 自动分片上传，网络中断请重试；图片 >20MB 会降级为文件发送。

---

## 开发与测试

```bash
node test/all.js    # 或 pnpm test
```

本机实测 **650 用例 / 650 通过 / 0 跳过 / 0 失败**。

- **真机回归脚本**：仓库内 `scripts/qq-adb-regression.ps1`，用法见仓库 `docs/adb-regression.md`。
- 开发/评审文档保留在仓库 `docs/`（不随 npm 包发布）；版本变更见 [CHANGELOG.md](./CHANGELOG.md)。

---

## 许可证

本项目基于 [MIT License](./LICENSE) 开源。
