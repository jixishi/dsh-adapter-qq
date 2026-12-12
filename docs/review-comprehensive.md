# dsh-adapter-qq 全面评审报告（优化与增强）

- 版本：0.3.0（已适配 DSH 0.3.0-rc.1）
- 评审方式：4 个子系统并行静态审查（Host 同步核心 / QQ 网络层 / 渲染与统计 / 客户端与工程）+ 交叉扫描；实测 `node test/all.js` = 603 用例 / 602 通过 / 1 跳过 / 0 失败
- 结论：工程成熟度较高（网关心跳+重连+退避、token 并发去重、订阅发送退避、原子写盘、渲染多级回退、600+ 测试都在）。主要短板集中在 **①准入/权限边界 ②本机文件与目录逃逸 ③网络请求超时与重连退避漏洞 ④若干状态清理与通知一致性**。

严重度：P0=安全/可导致严重后果，建议尽快修；P1=明显缺陷，影响正确性/可靠性/安全；P2=性能/可维护性/工程化。

---

## 一、P0 安全（建议尽快修复）

1. **准入控制缺失/过宽**（`lib/sync/message-bridge.js:331`、`:365`）
   - `handleInboundC2C` 中 `allowList = config.allowFrom || ['*']`，默认 `['*']` 放行任意 QQ 用户；且首个发消息者被自动绑定为 owner，之后其他人仍按 `['*']` 放行。`handleInteraction`（按钮回调）完全没有白名单校验就 `handleCommand`，可绕过私聊消息中的检查。任意能给机器人发消息/按按钮的用户即可驱动本机 Agent（执行命令、读写/外发文件）。
   - 修复：默认改为“仅绑定的 openid 放行”，必须显式配置白名单；按钮回调入口做同样的 openid 校验；首绑后可认定为 owner 并拒绝其他用户。

2. **`/send` 可外发任意本机文件**（`lib/sync/message-bridge.js:3172`、`lib/tools/qq-send-file.js:108`）
   - 路径用 `resolve(cwd, rawPath)` 且接受绝对路径与 `../`，可将任意本机文件（如 `.ssh/id_rsa`、凭据）读出发到 QQ。
   - 修复：限制在会话工作区/允许根目录内并拒绝逃逸路径；`/send` 与 `qq_send_file` 工具都要加同一校验。

---

## 二、P1 安全 / 正确性 / 可靠性

**准入与路由安全**
- `lib/qq/onboard.js:356`、`lib/qq/onboard.js:365`、`lib/qq/subscription-route.js:68`、`lib/qq/update-route.js:102`：HTTP 路由仅比对可猜测静态头 `x-dsh-plugin`，未校验 Host/Origin；`update-check` 甚至无鉴权；请求体上限按 UTF-16 字符数（中文可超 64KiB），分块解码可能截断多字节；`onboard.js:385` 失败也恒返回 200。→ 统一鉴权中间件（Origin/Host 白名单 + 不可猜测令牌）、按 `Buffer.byteLength` 限流并 destroy 超限流、按错误码返回真实状态码。
- `lib/sync/message-bridge.js:998`：目录浏览 `enter-dir` 用 `join(currentPath, decodeURIComponent(arg))` 且 `browseDirectory` 无根限制，`../` 可逐层逃逸到任意目录。→ 拒绝含分隔符/`..` 的目录名并夹在允许根内。

**网络**
- `lib/qq/client.js:144`（token 端点 `:94` 同理）：裸 `fetch` 无 `AbortController`/超时，QQ 或令牌端点卡住会永久挂起且阻塞所有请求。→ 统一 `fetchWithTimeout`。
- `lib/qq/client.js:278`：带 `msg_id` 发送失败时无条件去掉 `msg_id` 重发，把被动回复降级为主动消息，触发 C2C 主动消息频控并可能重复投递。→ 仅当错误码明确为 msg_id 失效/过期时才降级。
- `lib/qq/client.js:156`：429/503 重试忽略 `Retry-After`，且对非幂等 POST 重试最多 3 次、失败响应体未消费。→ 尊重 Retry-After，仅幂等请求重试或 msg_seq 去重并 drain 响应体。
- `lib/qq/client.js:409`、`:462`：≤5MB 小文件走 `file_data` base64（膨胀约 1/3 再被 JSON 复制），分片路径整体驻留内存算 md5；`part.url` 直接裸 PUT 未校验 scheme/host。→ 设最大上传体积、分片改流式读盘、PUT 前校验 https 且主机白名单。

**网关 / 连接**
- `lib/qq/gateway.js:345`：`reconnect()` 直接 `connect()`，绕过 `scheduleReconnect` 的退避且不累加 attempts；服务端反复 OpCode7、心跳丢 ACK、identify/resume 失败会背靠背重连。`connect()` 也仅有 `reconnectTimer` 守卫、无单飞(in-flight)保护，可能并发创建多个 WebSocket 泄漏监听。→ 所有被动重连统一走退避、加 connect 单飞标志、给 getGatewayUrl 设超时、退避加 jitter（首轮应为 1s，现为 2^1=2s）。

**消息一致性 / 状态**
- `lib/sync/message-bridge.js:312`：入站 C2C 消息与按钮交互均未按 msgId 去重，网关 RESUME/重投会重复执行命令或重复提问。→ 有界 `processed` Set（按 msgId）。
- `lib/sync/message-bridge.js:4203`：streamReply 用原始缓冲长度作 `state.sent`，而 `fullText` 已剥离 think/system-reminder → `fullText.slice(streamedChars)` 错位丢字；截断发送超 3800 字仍把 `state.sent` 记为整段 → 超出部分永久丢失。→ 按“清洗后文本”维护已发送偏移，只累计实际发送长度。
- `lib/sync/message-bridge.js:3127`：`findSessionForSubscription` 只用第 1 页解析 emoji，而每页 emoji 按槽位复用，第 2+ 页用 `/subscribe|/reply|/unsubscribe <emoji>` 会命中第 1 页同名槽会话。→ 改用 `userSessionPageState` 记录的当前页解析。
- `lib/sync/approval-handler.js:276`：提问竞速 `next().then(...)` 无 reject 处理，Web 应答器抛错会让 `Promise.race` reject 抛穿，Agent 提问失败。→ 补 `.catch` 归为 web-abstained。
- `lib/sync/session-manager.js:72`：`getActiveSessionId` 命中 `cachedActiveSessionId` 直接返回、不校验存在性，会话被删后所有命令指向死 id。→ 返回前用 `sessionExists` 复核。
- `lib/sync/message-bridge.js:4518`：`notifyScheduleRun` 先 `store.claim()`（标记已发送并落盘）再发送，发送抛错时 claim 保留 → 通知永久丢失。→ 发送成功后 claim，或 catch 释放。
- `lib/qq/subscription-route.js:253`：`flush` 直接 `scheduler.flushAll()` 与定时 `runDue` 无互斥，`digestFor` 提交前不消费，同一缓冲可能被并发投递两次。→ 给 `flushSessions` 加单飞/串行锁。

**渲染正确性**
- `lib/render/index.js:178`：主输出目录 `DEFAULT_OUTPUT_DIR` 从不清理（`pruneOldRenders` 只对插件内回退目录调用），每次渲染/订阅摘要图永久堆积，磁盘无限增长。→ 对主输出目录按保留期/配额定期清理。
- `lib/tools/qq-send-file.js:257`、`:267`：`readFile` 与 `decodeBase64` 都无大小上限，超大文件/超长 base64 整体读入内存叠加发送缓冲，存在 OOM；`Buffer.from(str,'base64')` 对非法字符宽容会静默截断成垃圾。→ 先 `stat` 校验大小并设硬上限、发送前 re-encode 一致性校验。
- `lib/render/typst.js:393`：`--ppi 192` + `page height:auto` 无高度/像素上限，长文本可解码出数百 MB PNG 撑爆内存。`lib/render/browser.js:210`：视口高度硬限 12000px，超长内容静默裁切且无提示（Pillow/SVG 有标注）。→ 限制内容长度/最大页高，触顶时追加“内容已截断”。
- `lib/sync/stats-card.js:122`：`.filter(line => line !== '')` 把分隔两张表的空行也删了，导致指标表与 Token 表被拼成一张并吞掉表头。`stats-card.js:102`：Markdown 回退路径对纯 Markdown 套用 `typstEscape()`，把 `*`/反引号转义坏掉。→ 保留有意分段空行；Markdown 分支改用 Markdown/HTML 安全转义。
- `lib/sync/usage.js:90`（同见 `:126/:169`、`token-metrics.js:121`）：超时定时器在拿到响应头后即清理，`await response.json()` 读 body 阶段无超时，挂起的 loopback 流可无限阻塞。→ 超时覆盖到 body 解析完成。
- `lib/render/process.js:78-92`：超时分支在子进程树真正退出前就 resolve 并关 fd（taskkill fire-and-forget），调用方 finally 删 tmpDir 与残留写盘竞态、遗留 renderer 子进程。→ SIGKILL 后 await 有界 `close` 再 resolve。

---

## 三、P2 性能 / 可维护性 / 工程化

**UI 键盘（QQ 5×5 与 10 字上限）**
- `lib/ui/keyboard.js:51`：`button()` 把 label 截到 20 码点，而常量 `MAX_LABEL_CODEPOINTS=10` 声明 QQ 上限 10；预设/思考等级/模型等未预截断的按钮会发出 11–20 字被 QQ 截断。→ `button()` 按 10 截断或调用方统一预截断。
- `lib/ui/keyboard.js:73`：`keyboard()` 对行数/每行数静默 `slice(0,5)`，超出 5×5 的板会悄悄丢按钮、无报错。`buildPermissionsBoard:703`：权限全塞一行，≥6 个自定义权限会被丢弃。`buildSessionsBoard:157`：硬编码 `slice(0,6)`，而 `sessionPageSize` 无上限（`Math.max(1,…)`），设为 >6 时多出的会话无按键。→ 开发态断言/校验行预算；权限按 ≤5/行分页；`sessionPageSize` 在 schema 限 ≤6 或板按该值布局。

**客户端（React 19 / 维护性 / 无障碍）**
- `lib/client.js:1`：单文件 2353 行，混装约 600 行 CSS 模板串、设置页、扫码面板、订阅面板与插槽注册，难维护难单测。→ 拆分 styles / settings / subscription / registration 模块。
- `lib/client.js:1226`：`setTimeout(()=>setSaveStatus(""),3000)` 卸载未清除，`checkUpdate` fetch 无中止 → 卸载后 setState。
- `lib/client.js:1753`：SubscriptionPane 20s 轮询与手动刷新并发执行 `refresh()`，无在途去重/序号，慢的旧响应可能覆盖新状态。
- `lib/client.js:678`：`<label>` 无 `htmlFor/id` 关联；`Switch` 仅 `role="switch"` 无无障碍名称。→ 加 id/htmlFor/aria-label。
- `package.json:63` 注入 `@deepseek-ai/dsh-client-locale` 但 `client.js` 从未使用，所有文案硬编码中文。→ 接入 locale 或删除无用 inject；引入轻量 i18n 文案层。

**状态清理 / 内存**
- `lib/sync/message-bridge.js:4701`：`stop()` 未清理 `userPushPageState`/`turnState`/`scheduleRuns`/`qqCancelledSessions`/`lastTypingTime`，stop→start 后残留旧状态。
- `lib/sync/message-bridge.js:4409`：`scheduleRuns` 仅在事件到达时按 TTL 剪枝，会话此后无事件则过期 run 永远残留。→ 在入队/定时路径独立 TTL 清理。
- `lib/sync/turn-ledger.js:160`：`pendingRecoveries` 对空 `userOpenid` 条目直接 `continue` 跳过老化判断，永不淘汰、无限累积。→ 先按 `updatedAt` 老化删除再跳过通知。

**渲染/依赖细节**
- `lib/render/index.js:2`：顶部契约注释与返回类型仍写 browser→Pillow→SVG 且 engine 联合类型漏 `'typst'`，与代码（先 Typst）不符。→ 同步文档/类型。
- `lib/render/browser.js:158`：`buildCommonArgs` 已加 `--headless=new`，`268-271` 每个 variant 又追加 `--headless=new/--headless` 重复冲突。`lib/render/pillow.js:158`：`pythonProbe` 永久缓存“无 Python”否定结果，之后装好 Python 也不恢复。→ 去重 headless 标志；否定缓存加 TTL。
- `lib/render/markdown.js:36-57`：未处理 `![alt](url)`，会渲染成多余 `!` + 链接。→ 剥离前导 `!` 或实现图片分支。
- `lib/qq/gateway.js:295`：每条入站 C2C 明文记录 `user_openid`（可关联 PII）。→ 哈希/截断后再记录。

**文档 / 测试**
- README 曾残留 `mcpManagerToken`、测试计数 599/598、更新摘要标题仍 0.2.5（本次已修正为 0.3.0 / 603/602 并删除该字段）。
- 测试缺口：`test/smoke-host-apply.mjs` 未被 `test/all.js` 引入（npm test 不跑 Host apply 烟雾）；`gateway.test.js` 只直接调 `handlePayload`，未覆盖真实重连/心跳/退避；客户端用桩 React，`settings.mutate` revision 与扫码轮询无运行时测试。→ 补假 WS、react-dom+jsdom 渲染，并把烟雾脚本纳入 npm test。

---

## 四、增强建议（新功能 / 结构）

1. **统一“入站准入中间件”**：鉴权（openid 白名单/绑定）+ msgId 去重 + 主动/被动判定集中一处，替代十几处散落入口，避免再次出现“按钮绕过白名单”。
2. **出站消息串行队列**：被动回复计数、主动消息配额、`msg_seq` 去重、`userId/openid` 脱敏记账；统一 `fetchWithTimeout`（AbortController + 退避 + 尊重 Retry-After）。
3. **通知改 outbox 模型**：待发消息先持久化，发送成功即确认、失败按退避重试，替换“先 claim 后发送”，做到不丢不重（覆盖定时任务通知与订阅摘要）。
4. **渲染结果缓存 + 配额治理**：按 `hash(text,title,theme,width)` 缓存；所有渲染目录集中配额清理；大图解码下沉 `worker_threads`/异步 zlib，避免阻塞事件循环。
5. **Host 查询快照/短期缓存**：把每个命令里反复重算的 `listSessions/listWorkspaces/getActiveSessionInfo` 聚合成一次快照，降低每交互 I/O。
6. **分页交互统一**：`/sessions`、`/new` 工作区已有“x/y 页 → 快捷跳页卡”，建议把 `/skills`、`/mcp`、`/model` 也统一到同一个分页+跳页组件，减少重复代码并保持一致体验。
7. **客户端拆分 + i18n + 无障碍**：`client.js` 拆模块，接入 locale 文案层，设置页行/开关/两个 Tab 补 aria 与键盘可达。
8. **真实环境 CI**：假 WebSocket 覆盖 reconnect/resume/心跳、react-dom+jsdom 覆盖设置页与订阅面板、烟雾脚本纳入 `npm test`。

---

## 五、建议修复顺序

1. **P0（先做）**：准入控制（allowFrom 默认拒绝 + 按钮回调校验）→ `/send` 与 `qq_send_file` 路径限制。
2. **P1（其次）**：统一 fetchWithTimeout、网关重连统一退避+单飞、msgId 去重、streamReply 偏移修复、通知先发后 claim、路由鉴权与字节限流。
3. **P2**：渲染目录清理/大小上限、键盘 5×5+10 字约束、client.js 拆分与 i18n/无障碍、状态清理与文档/测试补全。
