# 功能图解

本页按功能逐项介绍 `dsh-adapter-qq`，配图均为 **真机 QQ 实拍**（2026-12 最新版本，机器人名 `DSH`）。命令也可在 QQ 底部菜单/操作板中点击触发。

> 返回 [README](./README.md) · 变更记录见 [CHANGELOG](./CHANGELOG.md)。

---

## 1. 总览与底部快捷菜单

安装绑定后，QQ 单聊底部会注册「会话列表 / 当前会话 / 模型与思考 / 权限模式」等快捷入口；发送 `/help` 可查看全部指令与操作板。

![帮助与操作板](docs/images/help.png)

---

## 2. 会话与工作区

### 2.1 会话列表（`/sessions`）

跨工作区分页展示所有会话，每个会话带互不重复的 emoji 标识；点按键即可切换，也可用 `/switch <序号|emoji|标题>`。

![会话列表](docs/images/sessions.png)

### 2.2 新建会话四步向导（`/new`）

一次选完 **工作区 → 预设 → 权限 → 模型**，每步都可点按钮，创建时自动应用所选配置。

| 1/4 选择工作区 | 2/4 选择预设 |
| :---: | :---: |
| ![选择工作区](docs/images/new-1-workspace.png) | ![选择预设](docs/images/new-2-preset.png) |

| 3/4 选择权限 | 4/4 选择模型 |
| :---: | :---: |
| ![选择权限](docs/images/new-3-permission.png) | ![选择模型](docs/images/new-4-model.png) |

### 2.3 工作区管理（`/ws`）

`/ws` 列表（路径树形）；`/ws new <路径> [标题]` 新建；`/ws rename <序号> <标题>` 重命名；`/ws delete <序号> confirm` 删除（只移除注册，保留目录与历史）。

![工作区管理](docs/images/ws.png)

---

## 3. 模型 / 预设 / 权限 / 思考等级

| 功能 | 指令 | 配图 |
| :--- | :--- | :--- |
| 模型切换 | `/model` | ![模型切换](docs/images/model.png) |
| 预设切换 | `/preset` | ![预设切换](docs/images/preset.png) |
| 权限切换 | `/permission` | ![权限切换](docs/images/permission.png) |
| 思考等级 | `/effort` | ![思考等级](docs/images/effort.png) |

> 模型列表来自官方可路由目录，按钮带序号（如 `1.35b-a3b`、`2.v4.1-flash`、`3.gpt-6.3-astra`），长名字也能区分。

---

## 4. 状态、任务与统计

### 4.1 代理与后台任务状态（`/status`）

一张图查看主代理（标题/模型/预设/权限/目录）、团队成员或子代理，以及正在运行的后台任务。

![代理与后台任务状态](docs/images/status.png)

### 4.2 自动化任务（`/tasks`）

查看 DSH「任务」页的定时/自动化任务；`/tasks manage` 可在 QQ 端增删改（add / run / pause / resume / delete）。

![自动化任务](docs/images/tasks.png)

### 4.3 后台任务（`/jobs`）

仅在启用官方持久终端时可用；`/jobs show <id>` 看尾部输出、`/jobs stop <id>` 停止任务。

![后台任务](docs/images/jobs.png)

### 4.4 会话统计（`/stats`）

当前会话的轮次、步数、LLM/工具耗时、首字延迟、生成速度与缓存命中率等。

![会话统计](docs/images/stats.png)

---

## 5. 订阅与自动推送

`/subscribe <会话> [分钟]` 订阅非活跃会话，后台消息按间隔合并成一条摘要推送；`/subscriptions` 查看全部订阅与待推送条数。支持**关键词过滤**与**静默时段**，失败通知自动排队重投。

![订阅列表](docs/images/subscriptions.png)

---

## 6. 技能与 MCP 管理

| 功能 | 指令 | 配图 |
| :--- | :--- | :--- |
| 技能列表/启停 | `/skills`、`/skill on\|off <名称>` | ![技能管理](docs/images/skills.png) |
| MCP 服务/启停/重启 | `/mcp`、`/mcp on\|off\|restart <ID>` | ![MCP 管理](docs/images/mcp.png) |

---

## 7. 文本渲染与富媒体

`/render [文本]` 把文本/Markdown 渲染成图片发回 QQ（内嵌 Typst，中文与全彩 Emoji）；`/send <路径>` 发文件；Agent 回复中的图片/文件也会自动转成 QQ 富媒体。

![文本渲染为图片](docs/images/render.png)

---

## 8. 用量与费用（可选）

安装 `dsh-token-metrics`（推荐）或 `@kenz1117/dsh-ui-usage-billing` 后，`/usage` 自动注册，展示费用/Token/缓存/热力图等；未安装时给出安装引导。

![用量查询](docs/images/usage.png)

---

## 9. 一键自检（`/diag`）

检查凭证、网关连接、会话、自动化任务、MCP、订阅、后台任务与渲染引擎，任一项异常会给出修复建议。

![诊断自检](docs/images/diag.png)

---

## 10. 审批、交互提问与实时同步

### 10.1 双向审批

需要授权的操作会在 QQ 与 Web UI 同时弹审批卡，点任一端「允许/拒绝」即时结算，不悬挂。

![权限审批卡](docs/images/approval.png)

### 10.2 交互提问

Agent 通过 `ask_user_question` 提问时，QQ 端展示主题、问题与选项按钮；单题/多题均支持，可点选或 `/answer <ID> A,B`。

![Agent 提问卡](docs/images/question.png)

### 10.3 实时双向同步

QQ 里的提问与执行会同步到 Web UI，Web UI 的提问与执行也实时推到 QQ；图片/文件在两端都能看到。

---

## 常用指令速查

见 [README 的指令速查表](./README.md#常用指令速查)。
