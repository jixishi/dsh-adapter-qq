# dsh-adapter-qq 0.3.0（适配 DSH 0.3.0-rc.1）自审报告

- 生成时间：2026-12-13
- 运行环境：DSH 0.3.0-rc.1 · Electron 44.11.5 · Node 24.22.3 · Windows
- 验证方式：`node test/all.js` 全量单测 + Host `apply()` 烟雾测试 + 通过 `cordis_inspect` 对齐真实 0.3.0-rc.1 插槽/服务目录

---

## 一、需求完成情况

### 1. 兼容性更新：适配 DSH 0.3.0-rc.1 ✅
- `package.json`：`engines.dsh` 由 `>=0.2.1-rc.3 <0.3.0` 改为 `^0.3.0-rc.1`；`engines.node` 改为 `>=24.22.3`（与运行环境一致）。
- 客户端设置页：DSH 0.3.0-rc.1 已移除 `settings.plugins.tab` 插槽，改为在官方 `settings.section` 插槽注册（与官方 `dsh-client-ui-settings`、第三方 `dsh-magpie` 的做法一致）。
- `dsh.client.inject`：移除已不存在的 `@deepseek-ai/dsh-client-ui-settings-plugins`，仅保留 `dsh-client-locale` 与 `dsh-client-ui-settings`。
- 客户端服务注入 `slots` / `remote` / `remote.settings` 经核对与官方 `dsh-client-ui-settings` 完全一致（`ctx.remote.settings.describe/mutate`、`ctx.remote.$on('settings/document-updated')` 均存在）。
- Host 端注入的 11 个服务（sessionController、sessions、settings、sessionProjections、agentDefaultModel、agents、agentPresets、permissionPresets、workspaceRegistry、attachments、tools）均在 0.3.0-rc.1 服务目录中存在。

### 2. 功能修正
- **新建工作区分页 + 路径树形** ✅：`buildNewSessionWorkspacesBoard` 支持分页（每页 6 个），新增 `buildWorkspaceTreeLines` 按路径公共前缀画出目录树；新增 `/new ws-page <n>` 翻页。
- **MCP 管理适配官方、去除第三方** ✅：`lib/sync/inventory.js` 彻底移除第三方 `@xxxyz/dsh-mcp-manager` HTTP API，改用官方 `ctx.mcpManager`（`list`/`probe`/`restart`）与 `ctx.connectors`（`watchServers`+`setServerEnabled` 启停）；技能列表改读官方核心 `skills` 服务（只读）。同步删除 `mcpManagerToken` 配置项与设置行。
- **会话列表页标识符 → 快捷跳页卡** ✅：分页行「📄 x/y 页」按钮改为 `/sessions jump <页>`，点击弹出 `buildPageJumpBoard` 网格页码卡（≤15 页全展示，>15 页窗口 + 首页/上一组/下一组/末页）。
- **任务管理菜单优化** ✅：`/tasks` 在图片加入“推送开启 N 个”统计；`/tasks`、`/jobs` 图片后追加操作按键行（刷新、推送管理、后台任务、代理状态、当前会话）。

### 3. 功能新增：订阅菜单 + 自动化推送 QQ 管理 ✅
- QQ 底部新增「订阅」子菜单：一键订阅当前会话、取消当前订阅、订阅列表、自动推送管理。
- 新增 `/push`（推送管理）菜单：列出会话订阅概览 + 逐个开关定时任务的自动推送（`/push on|off <taskId>`），支持分页；新增 `/flush`（立即推送）强制下发缓冲消息。
- `/subscriptions` 增补「订阅当前 / 取消当前 / 推送管理」快捷按键。

---

## 二、验证结果

| 项目 | 结果 |
| --- | --- |
| 单元测试 `test/all.js` | **601 用例 / 600 通过 / 0 失败 / 1 跳过** |
| 新增测试 | `test/boards-features.test.js`（跳页卡、工作区分页、树形、`/push`、菜单订阅入口）；重写 `test/inventory.test.js`（官方 mcpManager/connectors/skills） |
| Host `apply()` 烟雾测试 | 通过：注册 3 条 HTTP 路由、2 个 Agent 工具、7 个清理器，无异常 |
| 客户端 bundle | 测试中以真实 `__ModuleLoader__` 载入并成功注册 `settings.section` / `sidebar.panellist` / `main` |
| 残留第三方引用 | `lib/` 中已无 `dsh-mcp-manager` / `xxxyz` / `mcpm-*` / `mcpManagerToken`（仅保留说明性注释） |

> 说明：本次未把插件实际安装进运行中的 desktop profile 做整机加载（避免改动用户正在使用的组合），因此“真实 QQ 全链路”仍需一次实机回归，见下方 P0。

---

## 三、改动文件

- `package.json`（engines、client.inject、版本 0.3.0）
- `lib/client.js`（settings.section 插槽、移除 MCP token 设置行）
- `lib/config.js`（移除 mcpManagerToken）
- `lib/ui/keyboard.js`（会话跳页数据、工作区分页板、跳页卡）
- `lib/sync/message-bridge.js`（工作区树形/分页、跳页路由、`/push`、`/flush`、订阅按钮、任务/后台任务操作卡）
- `lib/sync/inventory.js`（官方 MCP/技能适配，整体重写）
- `lib/qq/client.js`（底部「订阅」子菜单）
- `test/*`、`CHANGELOG.md`、`README.md`

---

## 四、自审发现的可优化点

### P0（建议尽快确认，影响“真实可用”）
1. **尚未整机加载**：建议把插件 `link:` 进一个临时 profile，在真实 0.3.0-rc.1 下跑通一次 QQ 连接 → 设置页显示 → 新建会话 → 订阅/推送 全链路，再宣布发布。
2. **设置页 Remote 结构依赖**：设置页按 `describe().value.namespaces[]` 读取配置；与官方同源实现一致，但 DSH 大版本升级时该结构若变动需再适配（建议加兜底或降级提示）。
3. **MCP 启停 revision 并发**：`connectors.watchServers` 一次性取 revision，遇 `connectors/conflict` 目前只回执错误、不自动重取重试；高频操作时可加一次自动重试。

### P1（体验优化）
4. **工作区树形按页建树**：跨页时公共路径前缀会在每页重复出现，观感不连续。建议“整棵树一次渲染 + 仅对叶子分页”，或明确页内说明。
5. **订阅菜单缺少间隔调整入口**：菜单只暴露订阅/取消/列表/推送管理，未给“修改汇聚间隔”的快捷按钮（仍需 `/subscribe <会话> <分钟>`）。
6. **`/flush` 粒度**：目前只能全量立即推送，缺“仅当前/单个会话”；`/push` 可增加“全部开启/全部关闭”批量开关。
7. **任务/后台任务双消息**：图片卡与紧跟的按键卡是两条消息；若渲染通道可直接携带键盘，可合并为一条减少刷屏。
8. **跳页卡超大页数**：>15 页用分组窗口；QQ 无输入回调，建议文案提示可直接发 `/sessions <页码>` 直达。

### P2（代码/工程）
9. `buildWorkspaceTreeLines` 对“无路径/根级 leaf”“路径互为前缀”的边界用例建议补单测（逻辑已实现，覆盖不足）。
10. MCP 详情里 `phase` 直接显示官方状态机英文（connected/connecting/reconnecting/failed…），建议本地化为中文。
11. 移除 `mcpManagerToken` 后，旧 settings 文档若残留该键，建议确认被忽略且不触发校验失败（一般 settings 会忽略未知键）。
12. 版本已升 `0.3.0`：发布前需 `pnpm pack` 复核 `files` 白名单并在干净环境 `pnpm test` 复跑；README/CHANGELOG 已同步。
13. `/mcp on|off` 会触发 profile 重载，可能造成 QQ 短暂断线，建议回执注明“重启期间可能短暂不可用”。
14. `engines.node` 已按 DSH 对齐为 `>=24.22.3`；如希望插件可独立于 DSH 运行，可评估放宽（非必须）。

---

## 五、建议后续动作
1. 用临时 profile 做一次真实整机加载回归（P0-1）。
2. 按 P1 逐项打磨订阅/任务/工作区交互。
3. 发布前跑 `pnpm test` + `pnpm pack`，确认 `files` 与版本徽章一致。
