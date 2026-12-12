import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, rmSync } from 'node:fs';
import { MessageBridge, displayWorkspacePath, resolvePermissionLabel, resolvePresetLabel } from '../lib/sync/message-bridge.js';
import { SubscriptionStore } from '../lib/sync/subscriptions.js';

/**
 * Fixture workspace for the mocked session.
 *
 * It must be a real absolute path: the attachment case exercises the bridge's
 * actual save path (join(sessionCwd, 'uploads')), and a Windows-style literal
 * such as F:/dsh-plugin/qq-bot is *relative* on POSIX. That made every Linux
 * test run create a literal "F:" directory inside the repository root, hidden
 * from git status because it landed under the ignored uploads/.
 * A tmpdir()-based path is absolute on every platform, and is removed after
 * this file's tests.
 */
const FIXTURE_ROOT = join(tmpdir(), 'dsh_qq_bridge_' + Date.now());
const FIXTURE_CWD = join(FIXTURE_ROOT, 'qq-bot');
const FIXTURE_REMOTE = join(FIXTURE_ROOT, 'remote-workspaces', '1');

after(() => {
  rmSync(FIXTURE_ROOT, { recursive: true, force: true });
});

describe('MessageBridge', () => {
  function createTestHarness() {
    const mockCtx = new EventEmitter();
    mockCtx.sessionController = {
      prompt: async (req, signal) => {
        signal.throwIfAborted();
        mockCtx.emit('prompt_received', req);
        return { accepted: true };
      },
      list: async () => ({
        items: [
          { sessionId: 'sess-1', title: '开发需求单', cwd: FIXTURE_CWD, agentPreset: 'standard', running: false, updatedAt: 1000 },
        ],
      }),
      cancel: async () => true,
    };
    mockCtx.sessions = {
      get: (id) => ({ id, header: { title: id } }),
      list: () => [{ id: 'sess-1', header: { title: '开发需求单' } }],
    };

    const sentMessages = [];
    const sentImages = [];
    const sentFiles = [];
    const ackedInteractions = [];
    const mockApiClient = {
      sendC2CMessage: async (openid, msg) => {
        sentMessages.push({ openid, msg });
        return { id: `msg_${sentMessages.length}` };
      },
      sendImage: async (openid, payload) => {
        sentImages.push({ openid, payload });
        return { fileInfo: 'IMG_INFO', messageId: `img_${sentImages.length}` };
      },
      sendFile: async (openid, payload) => {
        sentFiles.push({ openid, payload });
        return { fileInfo: 'FILE_INFO', messageId: `file_${sentFiles.length}` };
      },
      sendTyping: async () => true,
      registerDefaultGlobalMenu: async () => ({ version: 1 }),
      ackInteraction: async (id, code) => {
        ackedInteractions.push({ id, code });
        return true;
      },
      recallC2CMessage: async () => true,
    };

    const mockGateway = new EventEmitter();

    let activeSession = 'sess-1';
    const mockWorkspaces = [
      { id: 'ws-1', title: 'qq-bot', path: FIXTURE_CWD, isRemote: false, sessionIds: ['sess-1', 'sess-2'] },
      { id: 'ws-remote', title: '免费:~', path: FIXTURE_REMOTE, isRemote: true, sessionIds: [] },
    ];

    const sessionOne = { sessionId: 'sess-1', title: '开发需求单', cwd: FIXTURE_CWD, agentPreset: 'standard', permission: 'workspace-write', running: false, index: 1 };
    const sessionTwo = { sessionId: 'sess-2', title: '界面重叠分析', cwd: FIXTURE_CWD, agentPreset: 'ptc', permission: 'workspace-write', running: true, index: 2 };
    const allMockSessions = [sessionOne, sessionTwo];
    const EMOJIS = ['🍎', '🍊', '🍋', '🍇', '🍉', '🍓'];

    const mockSessionManager = {
      getActiveSessionId: async () => activeSession,
      setActiveSessionId: async (id) => {
        activeSession = id;
        return true;
      },
      listSessions: async () => allMockSessions,
      listWorkspaces: async () => mockWorkspaces,
      listSessionsGroupedByWorkspace: async () => ({
        groups: [
          { workspace: mockWorkspaces[0], sessions: allMockSessions },
          { workspace: mockWorkspaces[1], sessions: [] },
        ],
        allSessions: allMockSessions,
      }),
      getSessionPage: async (page = 1, pageSize = 6) => {
        const total = allMockSessions.length;
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        const safePage = Math.min(Math.max(1, page), totalPages);
        const items = allMockSessions.slice((safePage - 1) * pageSize, safePage * pageSize).map((s, idx) => ({
          ...s,
          emoji: EMOJIS[idx % EMOJIS.length],
        }));
        return {
          page: safePage,
          pageSize,
          total,
          totalPages,
          items,
          groups: items.length > 0 ? [{ workspace: mockWorkspaces[0], sessions: items }] : [],
        };
      },
      findSessionByIndex: async (index) => allMockSessions.find((s) => s.index === index) || null,
      // /switch reports the session's last user message; without this the call is
      // skipped, which used to hide an undefined-variable crash in that line.
      resolveLastUserMessage: (sid) => (sid ? { text: `关于 ${sid} 的最后一句话`, exact: true } : null),
      browseDirectory: async (dirPath, page = 1) => ({
        currentPath: dirPath || FIXTURE_ROOT,
        subdirs: ['qq-bot', 'sub-folder'],
        allSubdirsCount: 2,
        page,
        totalPages: 1,
        canGoUp: true,
        parentPath: tmpdir(),
      }),
      createDirectory: async (parent, name) => `${parent}/${name}`,
      getActiveSessionInfo: async () => {
        const found = allMockSessions.find((s) => s.sessionId === activeSession) || sessionOne;
        return { ...found, sessionId: activeSession };
      },
      // The bridge resolves a session's cwd through this method when saving QQ
      // attachments. Without it the save path fell back to process.cwd() — the
      // repository root — which is exactly the pollution this fixture removes.
      getSessionInfoById: async (id) => {
        const found = allMockSessions.find((s) => s.sessionId === id) || sessionOne;
        return { ...found, sessionId: id };
      },
      getModelCatalog: async () => ({
        current: { provider: 'cpa', model: 'gemini-3.8-flash' },
        providers: [{ provider: 'cpa', displayName: 'CPA' }],
        models: [
          { id: 'gemini-3.8-flash', name: 'Gemini Flash', provider: 'cpa', providerName: 'CPA' },
          { id: 'gpt-5.6-luna', name: 'GPT Luna', provider: 'cpa', providerName: 'CPA' },
        ],
      }),
      switchModel: async (model) => ({ provider: 'cpa', model }),
      switchReasoningEffort: async (effort) => ({ provider: 'cpa', model: 'gemini-3.8-flash', reasoningEffort: effort }),
      getSessionStats: async () => ({
        sessionId: activeSession,
        title: '开发需求单',
        stats: {
          turns: 12,
          steps: 45,
          llmMs: 65000,
          toolMs: 12000,
          ttftMs: 25000,
          ttftSteps: 40,
          decodeMs: 40000,
          decodeTokens: 6000,
        },
        tokenUsage: {
          totals: {
            uncachedInputTokens: 50000,
            outputTokens: 6000,
            cacheReadTokens: 450000,
            cacheWriteTokens: 0,
          },
        },
        modelSelection: { provider: 'cpa', model: 'gemini-3.8-flash' },
      }),
      createSession: async ({ cwd, preset, workspaceId }) => {
        activeSession = 'sess-new';
        return { sessionId: 'sess-new', cwd, agentPreset: preset || 'standard', workspaceId };
      },
      listPresets: async () => [
        // Realistic Host payload: ids only, no `trust`, no display name for built-ins.
        { id: 'standard' },
        { id: 'ptc' },
      ],
      switchPreset: async (name) => name,
      listPermissions: () => [
        { id: 'read-only', name: '只读' },
        { id: 'workspace-write', name: '工作区写入' },
      ],
      switchPermission: async (mode) => (mode === '只读' ? 'read-only' : 'workspace-write'),
      cancelActiveTurn: async () => true,
    };

    const mockInventory = {
      listSkills: async () => ({
        available: true,
        source: 'mcp-manager',
        skills: [
          { name: 'office', description: 'Office 文档处理', source: 'bundled', provider: 'runtime', invocation: { modelInvocable: true, userInvocable: true }, disabled: false },
          { name: 'pdf-converter', description: 'PDF 转换', source: 'user-dsh', provider: 'runtime', invocation: { modelInvocable: true, userInvocable: true }, disabled: true },
        ],
      }),
      toggleSkill: async (name, enabled) => ({ ok: true, warning: `${name}:${enabled}` }),
      listMcpServers: async () => ({
        available: true,
        source: 'mcp-manager',
        servers: [
          { id: 'mcp-file', serverName: 'file-tools', transport: 'stdio', level: 'profile', disabled: false, readOnly: false, enabled: true, phase: 'active', toolCount: 3 },
        ],
      }),
      mcpTools: async () => [{ name: 'file-tools__read', description: 'read a file' }],
      setMcpEnabled: async (id, enabled) => ({ ok: true, warning: `${id}:${enabled}` }),
      restartMcp: async (id) => ({ ok: true }),
      invalidate: () => {},
    };

    const mockApprovalHandler = {
      handleUserDecision: (id, decision) => true,
    };

    let config = {
      userOpenid: 'user_target',
      allowFrom: ['*'],
      defaultCwd: '',
      defaultPreset: 'standard',
    };

    const bridge = new MessageBridge({
      ctx: mockCtx,
      apiClient: mockApiClient,
      gateway: mockGateway,
      sessionManager: mockSessionManager,
      approvalHandler: mockApprovalHandler,
      inventory: mockInventory,
      getConfig: () => config,
      updateConfig: (patch) => {
        config = { ...config, ...patch };
      },
    });

    bridge.start();

    return {
      ctx: mockCtx,
      apiClient: mockApiClient,
      gateway: mockGateway,
      bridge,
      sentMessages,
      sentImages,
      sentFiles,
      ackedInteractions,
      inventory: mockInventory,
      getConfig: () => config,
    };
  }

  it('should auto-bind userOpenid on first message if unconfigured', async () => {
    const harness = createTestHarness();
    harness.getConfig().userOpenid = '';

    harness.gateway.emit('c2c_message', {
      id: 'msg_init',
      author: { user_openid: 'auto_bound_user' },
      content: '/help',
    });

    await new Promise((r) => setTimeout(r, 10));
    assert.equal(harness.getConfig().userOpenid, 'auto_bound_user');
    harness.bridge.stop();
  });

  it('should handle /sessions command with hierarchical workspace view', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('c2c_message', {
      id: 'msg_1',
      author: { user_openid: 'user_target' },
      content: '/sessions',
    });

    await new Promise((r) => setTimeout(r, 10));

    assert.equal(harness.sentMessages.length, 1);
    const last = harness.sentMessages[0];
    assert.ok(last.msg.markdown.includes('工作区与会话列表'));
    assert.ok(last.msg.markdown.includes('📁 **qq-bot**'));
    assert.ok(last.msg.markdown.includes('开发需求单'));
    // Default path mode is the final folder only
    assert.ok(last.msg.markdown.includes('  └ 路径: `qq-bot`'));
    assert.ok(!last.msg.markdown.includes(FIXTURE_CWD));
    // Sessions are one `>` quote block under the workspace (blank line before it)
    assert.ok(last.msg.markdown.includes('\n\n> 1.'));
    assert.ok(last.msg.markdown.includes('> 2.'));
    // Preset/permission ids are mapped to human labels
    assert.ok(last.msg.markdown.includes('[`标准模式` | `工作区写入`]'));
    assert.ok(last.msg.markdown.includes('[`PTC 模式` | `工作区写入`]'));
    assert.ok(!last.msg.markdown.includes('[`standard` | `workspace-write`]'));
    // Empty workspaces are no longer echoed on a page (output stays compact)
    assert.ok(!last.msg.markdown.includes('暂无会话'));
    assert.ok(last.msg.keyboard);
    harness.bridge.stop();
  });

  it('should show the full workspace path when sessionPathDisplay=full', async () => {
    const harness = createTestHarness();
    harness.getConfig().sessionPathDisplay = 'full';

    harness.gateway.emit('c2c_message', {
      id: 'msg_path_full',
      author: { user_openid: 'user_target' },
      content: '/sessions',
    });
    await new Promise((r) => setTimeout(r, 15));

    const markdown = harness.sentMessages[0].msg.markdown;
    assert.ok(markdown.includes('  └ 路径: `' + FIXTURE_CWD + '`'));
    harness.bridge.stop();
  });

  it('formats path/preset/permission labels with fallbacks', () => {
    assert.equal(displayWorkspacePath('W:\\dsh-plugins\\dsh-adapter-qq'), 'dsh-adapter-qq');
    assert.equal(displayWorkspacePath('W:\\dsh-plugins\\dsh-adapter-qq', 'full'), 'W:\\dsh-plugins\\dsh-adapter-qq');
    assert.equal(displayWorkspacePath('/home/user/project/'), 'project');
    assert.equal(displayWorkspacePath(''), '未指定');
    assert.equal(resolvePresetLabel('standard'), '标准模式');
    assert.equal(resolvePresetLabel('my-preset', [{ id: 'my-preset', name: '我的预设' }]), '我的预设');
    assert.equal(resolvePresetLabel('unknown'), 'unknown');
    assert.equal(resolvePermissionLabel('read-only'), '只读');
    assert.equal(resolvePermissionLabel('unknown'), '未知');
    assert.equal(resolvePermissionLabel('custom-perm', [{ id: 'custom-perm', name: '自定义权限' }]), '自定义权限');
    assert.equal(resolvePermissionLabel(''), '默认');
  });

  it('should render /preset with product labels instead of bare ids', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('c2c_message', {
      id: 'msg_preset',
      author: { user_openid: 'user_target' },
      content: '/preset',
    });

    await new Promise((r) => setTimeout(r, 10));

    const msg = harness.sentMessages.at(-1).msg;
    const markdown = msg.markdown;
    // The current preset is named, not printed as `standard`.
    assert.ok(markdown.includes('当前会话预设: **标准模式**'), markdown);
    // Each entry names the preset, keeps the id as a queryable detail, and is tagged by origin.
    assert.ok(markdown.includes('**标准模式**（`standard`） [内置]'), markdown);
    assert.ok(markdown.includes('**PTC 模式**（`ptc`） [内置]'), markdown);
    // The Host has no `trust` field: the old code tagged every preset as 自定义.
    assert.ok(!markdown.includes('[自定义]'), markdown);
    assert.ok(markdown.includes(': 完整编码 Agent'), markdown);

    // Buttons show the label; the button payload still sends the id.
    const buttons = msg.keyboard.content.rows.flatMap((row) => row.buttons);
    const labels = buttons.map((b) => b.render_data.label);
    assert.ok(
      labels.some((label) => label.includes('标准模式')),
      labels.join(' | ')
    );
    const standardButton = buttons.find((b) => b.action.data === '/preset standard');
    assert.ok(standardButton, 'the command must still carry the preset id');

    harness.bridge.stop();
  });

  it('should name the preset in the /preset switch receipt', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('c2c_message', {
      id: 'msg_preset_switch',
      author: { user_openid: 'user_target' },
      content: '/preset ptc',
    });

    await new Promise((r) => setTimeout(r, 10));

    const markdown = harness.sentMessages.at(-1).msg.markdown;
    assert.ok(markdown.includes('**PTC 模式**'), markdown);
    assert.ok(markdown.includes('`ptc`'), markdown);

    harness.bridge.stop();
  });

  it('should handle /new wizard: Step 1 shows workspace selection with remote support', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('c2c_message', {
      id: 'msg_new',
      author: { user_openid: 'user_target' },
      content: '/new',
    });

    await new Promise((r) => setTimeout(r, 10));

    assert.equal(harness.sentMessages.length, 1);
    const last = harness.sentMessages[0];
    assert.ok(last.msg.markdown.includes('选择工作区'));
    assert.ok(last.msg.markdown.includes('qq-bot'));
    assert.ok(last.msg.markdown.includes('免费:~'));
    assert.ok(last.msg.keyboard);
    harness.bridge.stop();
  });

  it('should advance /new select-ws <workspaceId> into the preset wizard step', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('c2c_message', {
      id: 'msg_sel_ws',
      author: { user_openid: 'user_target' },
      content: '/new select-ws ws-1',
    });

    await new Promise((r) => setTimeout(r, 10));

    assert.equal(harness.sentMessages.length, 1);
    const last = harness.sentMessages[0];
    assert.ok(last.msg.markdown.includes('选择预设'));
    assert.ok(last.msg.markdown.includes('qq-bot'));
    assert.ok(last.msg.keyboard, 'preset board keyboard');
    harness.bridge.stop();
  });

  it('should handle /new browse to enter directory browser', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('c2c_message', {
      id: 'msg_browse',
      author: { user_openid: 'user_target' },
      content: '/new browse',
    });

    await new Promise((r) => setTimeout(r, 10));

    assert.equal(harness.sentMessages.length, 1);
    const last = harness.sentMessages[0];
    assert.ok(last.msg.markdown.includes('目录浏览与选择'));
    assert.ok(last.msg.markdown.includes('qq-bot'));
    assert.ok(last.msg.keyboard);
    harness.bridge.stop();
  });

  it('should ack interaction event immediately when button is clicked (fixes mobile timeout)', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('interaction', {
      id: 'interact_uuid_999',
      user_openid: 'user_target',
      data: {
        resolved: {
          button_data: '/sessions',
        },
      },
    });

    await new Promise((r) => setTimeout(r, 10));

    assert.equal(harness.ackedInteractions.length, 1);
    assert.equal(harness.ackedInteractions[0].id, 'interact_uuid_999');
    assert.equal(harness.ackedInteractions[0].code, 0);

    // And should have executed /sessions command
    assert.equal(harness.sentMessages.length, 1);
    assert.ok(harness.sentMessages[0].msg.markdown.includes('工作区与会话列表'));
    harness.bridge.stop();
  });

  it('should handle custom shortcut menu interaction (type 12) and ack immediately', async () => {
    const harness = createTestHarness();

    // Emulate type 12 callback from custom menu
    harness.gateway.emit('interaction', {
      id: 'interact_menu_12',
      type: 12,
      user_openid: 'user_target',
      data: {
        type: 12,
        resolved: {
          send_message: '/current',
        },
      },
    });

    await new Promise((r) => setTimeout(r, 10));

    assert.equal(harness.ackedInteractions.length, 1);
    assert.equal(harness.ackedInteractions[0].id, 'interact_menu_12');
    assert.equal(harness.ackedInteractions[0].code, 0);

    // And should have executed /current command
    assert.equal(harness.sentMessages.length, 1);
    assert.ok(harness.sentMessages[0].msg.markdown.includes('当前活跃会话详情'));
    harness.bridge.stop();
  });

  it('should handle /switch by index or session ID', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('c2c_message', {
      id: 'msg_sw',
      author: { user_openid: 'user_target' },
      content: '/switch 1',
    });

    await new Promise((r) => setTimeout(r, 10));

    assert.equal(harness.sentMessages.length, 1);
    const last = harness.sentMessages[0];
    assert.ok(last.msg.markdown.includes('已切换活跃会话'));
    assert.ok(last.msg.markdown.includes('开发需求单'));
    // The last-message line used an undeclared identifier, so every real switch
    // died with "targetId is not defined"; the mock without the helper hid it
    // because `obj?.method(arg)` skips evaluating `arg`.
    assert.ok(
      last.msg.markdown.includes('最后一条用户消息'),
      'the switch card reports the session last user message'
    );
    assert.ok(!last.msg.markdown.includes('命令执行出错'));
    harness.bridge.stop();
  });

  it('should NOT push tool execution progress by default (syncToolCalls: false)', async () => {
    const harness = createTestHarness();

    // Trigger tool call event in DSH
    harness.ctx.emit('session/event', { id: 'sess-1' }, {
      type: 'tool/call',
      data: {
        name: 'pwsh',
        arguments: JSON.stringify({ command: 'git status' }),
      },
    });

    await new Promise((r) => setTimeout(r, 10));

    // Default disabled, so no tool message sent
    assert.equal(harness.sentMessages.length, 0);
    harness.bridge.stop();
  });

  it('should aggregate tool execution progress when syncToolCalls is enabled', async () => {
    const harness = createTestHarness();
    harness.getConfig().syncToolCalls = true;
    harness.getConfig().toolCallAggregateWindowMs = 20;

    // Trigger multiple tool call events
    harness.ctx.emit('session/event', { id: 'sess-1' }, {
      type: 'tool/call',
      data: { name: 'pwsh' },
    });
    harness.ctx.emit('session/event', { id: 'sess-1' }, {
      type: 'tool/call',
      data: { name: 'pwsh' },
    });
    harness.ctx.emit('session/event', { id: 'sess-1' }, {
      type: 'tool/call',
      data: { name: 'read' },
    });

    // Wait for aggregation timer to flush
    await new Promise((r) => setTimeout(r, 35));

    assert.equal(harness.sentMessages.length, 1);
    const last = harness.sentMessages[0];
    assert.ok(last.msg.markdown.includes('Agent 执行进展'));
    assert.ok(last.msg.markdown.includes('pwsh (2次)'));
    assert.ok(last.msg.markdown.includes('read'));
    harness.bridge.stop();
  });

  it('should ignore non-human injections like MNEMON memory snapshot from Web UI sync', async () => {
    const harness = createTestHarness();

    // Emit session event from DSH with MNEMON memory injection
    harness.ctx.emit('session/event', { id: 'sess-1' }, {
      type: 'user/message',
      data: {
        message: {
          content: [{ type: 'text', text: 'MNEMON RUNTIME MEMORY SNAPSHOT\nRevision: 8bcae...\nContents of USER.md' }],
          source: { kind: 'plugin', plugin: 'mnemon' },
        },
      },
    });

    await new Promise((r) => setTimeout(r, 10));

    // Should be filtered out completely
    assert.equal(harness.sentMessages.length, 0);
    harness.bridge.stop();
  });

  it('should cleanly extract human text when MNEMON memory snapshot is prepended to prompt', async () => {
    const harness = createTestHarness();
    harness.getConfig().syncWebQuestions = true;

    // User prompt from Web UI prepended with MNEMON snapshot
    const hybridContent = [
      'MNEMON RUNTIME MEMORY SNAPSHOT',
      'Revision: 8bcae181d21321b79e1cee4976a6c9759a0f03769dde64b6f821ab5d22a33921',
      'Contents of USER.md',
      '(empty)',
      '</runtime-memory-file>',
      'MNEMON VIEW TOOLS (available in this View): mnemon_document_search',
      '',
      '而且机器人显示离线状态',
    ].join('\n');

    harness.ctx.emit('session/event', { id: 'sess-1' }, {
      type: 'user/message',
      data: {
        message: {
          content: [{ type: 'text', text: hybridContent }],
          source: { kind: 'user', rpcId: 'web_user_msg_123' },
        },
      },
    });

    await new Promise((r) => setTimeout(r, 30));

    assert.equal(harness.sentMessages.length, 1);
    const last = harness.sentMessages[0];
    assert.ok(last.msg.markdown.includes('Web UI 提问同步'));
    assert.ok(last.msg.markdown.includes('而且机器人显示离线状态'));
    assert.ok(!last.msg.markdown.includes('MNEMON RUNTIME MEMORY SNAPSHOT'));
    harness.bridge.stop();
  });

  it('should handle /stats command and show execution, tokens and cache metrics', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('c2c_message', {
      id: 'msg_stats',
      author: { user_openid: 'user_target' },
      content: '/stats',
    });

    // Rendering the card spawns Typst, so allow more time than a text reply.
    for (let attempt = 0; attempt < 40 && harness.sentImages.length === 0 && harness.sentMessages.length === 0; attempt += 1) {
      await new Promise((r) => setTimeout(r, 100));
    }

    // The metrics are delivered as a rendered card (sendLocalMedia); the
    // Markdown text only appears when rendering or the upload fails.
    const text = harness.sentMessages.map((entry) => entry.msg?.markdown || '').join('\n');
    assert.ok(
      harness.sentImages.length > 0 || text.includes('DSH 会话统计') || text.includes('会话统计'),
      'stats must render a card or report its fallback'
    );
    harness.bridge.stop();
  });

  it('should handle /model command to view and switch models', async () => {
    const harness = createTestHarness();

    // 1. View models
    harness.gateway.emit('c2c_message', {
      id: 'msg_mod_view',
      author: { user_openid: 'user_target' },
      content: '/model',
    });

    await new Promise((r) => setTimeout(r, 30));

    assert.equal(harness.sentMessages.length, 1);
    assert.ok(harness.sentMessages[0].msg.markdown.includes('DSH 模型管理与切换'));
    assert.ok(harness.sentMessages[0].msg.keyboard);

    // 2. Switch model
    harness.gateway.emit('c2c_message', {
      id: 'msg_mod_sw',
      author: { user_openid: 'user_target' },
      content: '/model gpt-5.6-luna',
    });

    await new Promise((r) => setTimeout(r, 30));

    assert.equal(harness.sentMessages.length, 2);
    assert.ok(harness.sentMessages[1].msg.markdown.includes('模型切换成功'));
    assert.ok(harness.sentMessages[1].msg.markdown.includes('gpt-5.6-luna'));
    harness.bridge.stop();
  });

  it('should handle /effort command to view and switch reasoning effort', async () => {
    const harness = createTestHarness();

    // 1. View effort
    harness.gateway.emit('c2c_message', {
      id: 'msg_eff_view',
      author: { user_openid: 'user_target' },
      content: '/effort',
    });

    await new Promise((r) => setTimeout(r, 10));

    assert.equal(harness.sentMessages.length, 1);
    assert.ok(harness.sentMessages[0].msg.markdown.includes('模型思考等级管理'));
    assert.ok(harness.sentMessages[0].msg.keyboard);

    // 2. Switch effort
    harness.gateway.emit('c2c_message', {
      id: 'msg_eff_sw',
      author: { user_openid: 'user_target' },
      content: '/effort high',
    });

    await new Promise((r) => setTimeout(r, 10));

    assert.equal(harness.sentMessages.length, 2);
    assert.ok(harness.sentMessages[1].msg.markdown.includes('思考等级已切换为'));
    assert.ok(harness.sentMessages[1].msg.markdown.includes('high'));
    harness.bridge.stop();
  });

  it('should process image and file attachments from QQ and pass to DSH prompt', async () => {
    const harness = createTestHarness();

    let admittedContent = null;
    harness.ctx.sessionController.prompt = async (req) => {
      admittedContent = req.content;
      return { accepted: true };
    };

    // Mock global fetch for downloading image/file from QQ CDN
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (url.includes('example.com/test.png')) {
        return {
          ok: true,
          arrayBuffer: async () => Buffer.from('FAKE_PNG_BYTES'),
        };
      }
      if (url.includes('example.com/readme.txt')) {
        return {
          ok: true,
          arrayBuffer: async () => Buffer.from('Hello from QQ text file!'),
        };
      }
      return originalFetch(url);
    };

    try {
      harness.gateway.emit('c2c_message', {
        id: 'msg_media',
        author: { user_openid: 'user_target' },
        content: '请分析这张图和文件',
        attachments: [
          {
            content_type: 'image/png',
            filename: 'test.png',
            url: 'https://example.com/test.png',
          },
          {
            content_type: 'text/plain',
            filename: 'readme.txt',
            url: 'https://example.com/readme.txt',
          },
        ],
      });

      await new Promise((r) => setTimeout(r, 60));

      assert.ok(admittedContent);
      // First part is text annotation with file previews
      const textPart = admittedContent.find((p) => p.type === 'text');
      assert.ok(textPart);
      assert.ok(textPart.text.includes('请分析这张图和文件'));
      assert.ok(textPart.text.includes('test.png'));
      assert.ok(textPart.text.includes('Hello from QQ text file!'));

      // Second part is the image part
      const imgPart = admittedContent.find((p) => p.type === 'image');
      assert.ok(imgPart);
      assert.equal(imgPart.mediaType, 'image/png');
      assert.equal(imgPart.data, Buffer.from('FAKE_PNG_BYTES').toString('base64'));

      // Both attachments were written under the session cwd's uploads/, i.e. the
      // fixture's absolute path — never a relative Windows-style literal.
      const uploads = join(FIXTURE_CWD, 'uploads');
      assert.equal(readFileSync(join(uploads, 'test.png'), 'utf8'), 'FAKE_PNG_BYTES');
      assert.equal(readFileSync(join(uploads, 'readme.txt'), 'utf8'), 'Hello from QQ text file!');
    } finally {
      globalThis.fetch = originalFetch;
      harness.bridge.stop();
    }
  });

  it('should push assistant response from active session to QQ', async () => {
    const harness = createTestHarness();

    harness.ctx.emit('session/event', { id: 'sess-1' }, {
      type: 'assistant/message',
      data: {
        message: {
          content: [{ type: 'text', text: '这是 Agent 生成的代码回复\n```js\nconsole.log(1);\n```' }],
        },
      },
    });

    await new Promise((r) => setTimeout(r, 10));

    assert.equal(harness.sentMessages.length, 1);
    const last = harness.sentMessages[0];
    assert.ok(last.msg.markdown.includes('Agent 生成的代码回复'));
    harness.bridge.stop();
  });

  it('should paginate /sessions and mark every session on the page with a distinct emoji', async () => {
    const harness = createTestHarness();
    harness.getConfig().sessionPageSize = 1;

    harness.gateway.emit('c2c_message', {
      id: 'msg_page1',
      author: { user_openid: 'user_target' },
      content: '/sessions',
    });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(harness.sentMessages.length, 1);
    const page1 = harness.sentMessages[0].msg.markdown;
    assert.ok(page1.includes('第 1/2 页'));
    assert.ok(page1.includes('开发需求单'));
    assert.ok(page1.includes('🍎'));
    assert.ok(!page1.includes('界面重叠分析'));

    harness.gateway.emit('c2c_message', {
      id: 'msg_page2',
      author: { user_openid: 'user_target' },
      content: '/sessions 2',
    });
    await new Promise((r) => setTimeout(r, 20));

    const page2 = harness.sentMessages[1].msg.markdown;
    assert.ok(page2.includes('第 2/2 页'));
    assert.ok(page2.includes('界面重叠分析'));
    assert.ok(page2.includes('🍎'));
    assert.ok(!page2.includes('开发需求单'));
    harness.bridge.stop();
  });

  it('should switch session by emoji marker of the current page', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('c2c_message', {
      id: 'msg_emoji',
      author: { user_openid: 'user_target' },
      content: '/switch 🍊',
    });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(harness.sentMessages.length, 1);
    const last = harness.sentMessages[0].msg.markdown;
    assert.ok(last.includes('已切换活跃会话'));
    assert.ok(last.includes('界面重叠分析'));
    assert.equal(harness.bridge.userSessionPageState.get('user_target').page, 1);
    harness.bridge.stop();
  });

  it('should list skills and toggle a skill through the inventory', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('c2c_message', {
      id: 'msg_skills',
      author: { user_openid: 'user_target' },
      content: '/skills',
    });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(harness.sentMessages.length, 1);
    const list = harness.sentMessages[0].msg;
    assert.ok(list.markdown.includes('技能管理'));
    assert.ok(list.markdown.includes('office'));
    assert.ok(list.markdown.includes('pdf-converter'));
    assert.ok(list.keyboard);

    harness.gateway.emit('c2c_message', {
      id: 'msg_skill_off',
      author: { user_openid: 'user_target' },
      content: '/skill off pdf-converter',
    });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(harness.sentMessages.length, 2);
    assert.ok(harness.sentMessages[1].msg.markdown.includes('已停用'));
    assert.ok(harness.sentMessages[1].msg.markdown.includes('pdf-converter'));
    harness.bridge.stop();
  });

  it('should list MCP servers, show details and toggle enable state', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('c2c_message', {
      id: 'msg_mcp',
      author: { user_openid: 'user_target' },
      content: '/mcp',
    });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(harness.sentMessages.length, 1);
    assert.ok(harness.sentMessages[0].msg.markdown.includes('MCP 服务管理'));
    assert.ok(harness.sentMessages[0].msg.markdown.includes('file-tools'));

    harness.gateway.emit('c2c_message', {
      id: 'msg_mcp_detail',
      author: { user_openid: 'user_target' },
      content: '/mcp mcp-file',
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(harness.sentMessages[1].msg.markdown.includes('MCP 服务详情'));
    assert.ok(harness.sentMessages[1].msg.markdown.includes('file-tools__read'));

    harness.gateway.emit('c2c_message', {
      id: 'msg_mcp_off',
      author: { user_openid: 'user_target' },
      content: '/mcp off mcp-file',
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(harness.sentMessages[2].msg.markdown.includes('停用请求已提交'));
    harness.bridge.stop();
  });

  it('should sniff the real image format instead of trusting QQ content_type', async () => {
    const harness = createTestHarness();

    let admittedContent = null;
    harness.ctx.sessionController.prompt = async (req) => {
      admittedContent = req.content;
      return { accepted: true };
    };

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      // Real JPEG magic bytes, but QQ declares image/png
      arrayBuffer: async () => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]),
    });

    try {
      harness.gateway.emit('c2c_message', {
        id: 'msg_jpeg',
        author: { user_openid: 'user_target' },
        content: '看看这张图',
        attachments: [{ content_type: 'image/png', filename: 'photo.png', url: 'https://example.com/photo.png' }],
      });
      await new Promise((r) => setTimeout(r, 60));

      const imgPart = admittedContent.find((p) => p.type === 'image');
      assert.ok(imgPart);
      assert.equal(imgPart.mediaType, 'image/jpeg');
    } finally {
      globalThis.fetch = originalFetch;
      harness.bridge.stop();
    }
  });

  it('should forward assistant image attachments to QQ as rich media', async () => {
    const harness = createTestHarness();
    harness.ctx.attachments = {
      readImage: async () => ({
        ref: { mediaType: 'image/png', name: 'chart.png' },
        data: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      }),
    };

    harness.ctx.emit('session/event', { id: 'sess-1' }, {
      type: 'assistant/message',
      data: {
        message: {
          content: [
            { type: 'text', text: '图表已生成' },
            { type: 'image', attachment: { attachmentId: 'sha256:deadbeef', mediaType: 'image/png' } },
          ],
        },
      },
    });

    await new Promise((r) => setTimeout(r, 20));

    assert.equal(harness.sentMessages.length, 1);
    assert.equal(harness.sentImages.length, 1);
    assert.equal(harness.sentImages[0].payload.filename, 'chart.png');
    harness.bridge.stop();
  });

  it('should show /send usage without a path', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('c2c_message', {
      id: 'msg_send_usage',
      author: { user_openid: 'user_target' },
      content: '/send',
    });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(harness.sentMessages.length, 1);
    assert.ok(harness.sentMessages[0].msg.markdown.includes('发送文件'));
    harness.bridge.stop();
  });

  it('should accept "/sessions page 2" and open skill detail via "/skills <name>"', async () => {
    const harness = createTestHarness();

    harness.gateway.emit('c2c_message', {
      id: 'msg_page_token',
      author: { user_openid: 'user_target' },
      content: '/sessions page 1',
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(harness.sentMessages[0].msg.markdown.includes('第 1/'));

    // Skill button payload is `/skills <name>`: that must open the detail card
    harness.gateway.emit('c2c_message', {
      id: 'msg_skill_btn',
      author: { user_openid: 'user_target' },
      content: '/skills office',
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(harness.sentMessages.length, 2);
    const detail = harness.sentMessages[1].msg.markdown;
    assert.ok(detail.includes('技能详情'));
    assert.ok(detail.includes('office'));
    harness.bridge.stop();
  });

  it('should buffer a subscribed non-active session and push one coalesced digest', async () => {
    const harness = createTestHarness();
    const { bridge, sentMessages } = harness;

    // Wire a store whose clock we control, plus a scheduler that we drive manually.
    const clock = { value: 1_700_000_000_000 };
    const store = new SubscriptionStore({ filePath: '', now: () => clock.value, logger: { warn() {} } });
    await store.subscribe({ sessionId: 'sess-2', title: '界面重叠分析', intervalMinutes: 5 });
    bridge.subscriptionStore = store;
    bridge.subscriptionScheduler = { arm() {} };

    // sess-2 is NOT the active session (sess-1), which is exactly the case the
    // active-session filter used to drop on the floor.
    const event = (text, at) => ({
      type: 'assistant/message',
      data: { message: { content: [{ type: 'text', text }] }, at },
    });

    await bridge.handleDshSessionEvent({ id: 'sess-2' }, event('第一段输出', clock.value));
    clock.value += 40_000;
    await bridge.handleDshSessionEvent({ id: 'sess-2' }, event('第二段输出', clock.value));

    assert.equal(store.buffers.get('sess-2').messages.length, 2);
    // Nothing has been pushed yet: the window has not closed.
    assert.equal(sentMessages.length, 0);

    clock.value += 5 * 60_000;
    assert.deepEqual(store.dueSessionIds(), ['sess-2']);

    const digest = store.digestFor('sess-2');
    await bridge.flushSubscriptionDigest('sess-2', digest);

    assert.equal(sentMessages.length, 1);
    const pushed = sentMessages[0].msg;
    assert.ok(pushed.markdown.includes('第一段输出'));
    assert.ok(pushed.markdown.includes('第二段输出'));
    assert.ok(pushed.markdown.includes('界面重叠分析'));
    // Quick-reply and management affordances must be attached.
    assert.ok(pushed.keyboard, 'digest must carry an inline keyboard');
    const flat = JSON.stringify(pushed.keyboard);
    assert.ok(flat.includes('/reply sess-2'));
    assert.ok(flat.includes('/unsubscribe sess-2'));
    assert.ok(flat.includes('/switch sess-2'));

    harness.bridge.stop();
  });

  it('should ignore background events for sessions that are not subscribed', async () => {
    const harness = createTestHarness();
    const clock = { value: 1_700_000_000_000 };
    const store = new SubscriptionStore({ filePath: '', now: () => clock.value, logger: { warn() {} } });
    harness.bridge.subscriptionStore = store;
    harness.bridge.subscriptionScheduler = { arm() {} };

    await harness.bridge.handleDshSessionEvent(
      { id: 'sess-2' },
      { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '不该被捕获' }] } } }
    );
    assert.equal(store.buffers.size, 0);
    harness.bridge.stop();
  });

  it('should route a quick reply to the target session without switching the active one', async () => {
    const harness = createTestHarness();
    const { bridge } = harness;
    const prompts = [];
    harness.ctx.on('prompt_received', (req) => prompts.push(req));

    // Arm a directed reply to sess-2.
    await bridge.cmdReply('user_target', ['sess-2'], 'msg_reply_arm');
    const armAck = harness.sentMessages.at(-1).msg.markdown;
    assert.ok(armAck.includes('已进入定向回复'));
    assert.ok(armAck.includes('sess-2'));

    // The next free-text message must land on sess-2, not on the active sess-1.
    await bridge.handleUserPrompt('user_target', '看下这个报错', [], 'msg_reply_body');
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].sessionId, 'sess-2');
    // Session focus is untouched.
    assert.equal(await harness.bridge.sessionManager.getActiveSessionId(), 'sess-1');

    // One-shot: the target is consumed, so a further message goes back to sess-1.
    await bridge.handleUserPrompt('user_target', '第二条', [], 'msg_reply_body_2');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(prompts.length, 2);
    assert.equal(prompts[1].sessionId, 'sess-1');

    harness.bridge.stop();
  });

  it('should dispatch an immediate /reply <session> <text> in one command', async () => {
    const harness = createTestHarness();
    const prompts = [];
    harness.ctx.on('prompt_received', (req) => prompts.push(req));

    harness.gateway.emit('c2c_message', {
      id: 'msg_direct',
      author: { user_openid: 'user_target' },
      content: '/reply sess-2 直接发过去',
    });
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].sessionId, 'sess-2');
    const texts = (prompts[0].content || []).filter((p) => p.type === 'text').map((p) => p.text).join('\n');
    assert.ok(texts.includes('直接发过去'));
    // A confirmation is sent back.
    assert.ok(harness.sentMessages.some((m) => String(m.msg.markdown || '').includes('已定向发送到')));
    harness.bridge.stop();
  });

  it('should answer subscription commands and keep the store in sync', async () => {
    const harness = createTestHarness();
    const { bridge } = harness;
    const clock = { value: 1_700_000_000_000 };
    const store = new SubscriptionStore({ filePath: '', now: () => clock.value, logger: { warn() {} } });
    bridge.subscriptionStore = store;
    bridge.subscriptionScheduler = { arm() {} };

    // /subscribe <session> <interval>
    await bridge.cmdSubscribe('user_target', ['sess-2', '15'], 'msg_sub');
    assert.equal(store.has('sess-2'), true);
    assert.equal(store.get('sess-2').intervalMinutes, 15);
    assert.ok(harness.sentMessages.at(-1).msg.markdown.includes('已开启会话订阅'));

    // /subscribe again with a different interval edits it in place
    await bridge.cmdSubscribe('user_target', ['sess-2', '30'], 'msg_sub2');
    assert.equal(store.get('sess-2').intervalMinutes, 30);
    assert.equal(store.list().length, 1);

    // /subscriptions lists it with interval and pending count
    store.enqueue('sess-2', { text: 'pending message', at: clock.value });
    await bridge.cmdSubscriptions('user_target', 'msg_list');
    const listing = harness.sentMessages.at(-1).msg.markdown;
    assert.ok(listing.includes('订阅列表'));
    assert.ok(listing.includes('30 分钟'));
    assert.ok(listing.includes('待推 1'));

    // /unsubscribe removes it
    await bridge.cmdUnsubscribe('user_target', ['sess-2'], 'msg_off');
    assert.equal(store.has('sess-2'), false);
    assert.ok(harness.sentMessages.at(-1).msg.markdown.includes('已取消订阅'));

    harness.bridge.stop();
  });

  it('should resolve a reply-to notification back to its session', async () => {
    const harness = createTestHarness();
    const { bridge } = harness;
    const clock = { value: 1_700_000_000_000 };
    const store = new SubscriptionStore({ filePath: '', now: () => clock.value, logger: { warn() {} } });
    await store.subscribe({ sessionId: 'sess-2', title: '界面重叠分析', intervalMinutes: 5 });
    bridge.subscriptionStore = store;
    bridge.subscriptionScheduler = { arm() {} };

    store.enqueue('sess-2', { text: '后台输出', at: clock.value });
    clock.value += 5 * 60_000;
    // The digest is only committed when the send actually succeeds, so assert on
    // the delivery result rather than on the buffer being drained.
    const delivered = await bridge.flushSubscriptionDigest('sess-2', store.digestFor('sess-2'));
    assert.equal(delivered, true, 'the mock gateway is connected, so delivery succeeds');
    store.commit('sess-2');

    // The mock client returns `msg_1`…`msg_N` ids; the last one is our notice.
    const noticeId = `msg_${harness.sentMessages.length}`;
    assert.equal(bridge.subscriptionNoticeByMsgId.has(noticeId), true);

    const prompts = [];
    harness.ctx.on('prompt_received', (req) => prompts.push(req));
    await bridge.handleUserPrompt('user_target', '就这个问题继续', [], 'msg_follow', noticeId);
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].sessionId, 'sess-2');
    harness.bridge.stop();
  });

  it('should not call getSessionInfoById or sessionController.list for text-only handleUserPrompt', async () => {
    const harness = createTestHarness();
    let getInfoCalls = 0;
    let listCalls = 0;
    const origGetInfo = harness.bridge.sessionManager.getSessionInfoById;
    harness.bridge.sessionManager.getSessionInfoById = async (...args) => {
      getInfoCalls += 1;
      return origGetInfo(...args);
    };
    harness.ctx.sessionController.list = async () => {
      listCalls += 1;
      return { items: [] };
    };

    const prompts = [];
    harness.ctx.on('prompt_received', (req) => prompts.push(req));

    await harness.bridge.handleUserPrompt('user_target', '纯文本消息', [], 'msg_text_only');
    assert.equal(prompts.length, 1);
    assert.equal(getInfoCalls, 0);
    assert.equal(listCalls, 0);
    harness.bridge.stop();
  });

  it('should retain passive msg_id up to 50 minutes and omit it past the window', async () => {
    const harness = createTestHarness();
    const { bridge, sentMessages } = harness;

    // Within 50 min (30 min elapsed) -> retain msg_id
    bridge.lastMsgId = 'passive_30m';
    bridge.lastMsgTime = Date.now() - 30 * 60 * 1000;
    bridge.assistantBuffers.set('sess-1', '流式分片');
    bridge.streamState.set('sess-1', { sent: 0, timer: null, sending: false });
    await bridge.flushStreamChunk('user_target', 'sess-1');
    assert.equal(sentMessages.at(-1).msg.msg_id, 'passive_30m');

    await bridge.onDshAssistantMessage('user_target', 'sess-1', {
      data: { message: { content: [{ type: 'text', text: '30分钟后回复' }] } },
    });
    assert.equal(sentMessages.at(-1).msg.msg_id, 'passive_30m');

    await bridge.onDshTurnEnd('user_target', 'sess-1', {
      data: { turn: 1, reason: { kind: 'error', message: 'boom' } },
    });
    assert.equal(sentMessages.at(-1).msg.msg_id, 'passive_30m');

    // Past 50 min (55 min elapsed) -> omit msg_id
    sentMessages.length = 0;
    bridge.lastMsgId = 'expired_55m';
    bridge.lastMsgTime = Date.now() - 55 * 60 * 1000;
    bridge.assistantBuffers.set('sess-1', '过期后流式分片');
    bridge.streamState.set('sess-1', { sent: 0, timer: null, sending: false });
    await bridge.flushStreamChunk('user_target', 'sess-1');
    assert.equal(sentMessages.at(-1).msg.msg_id, undefined);

    await bridge.onDshAssistantMessage('user_target', 'sess-1', {
      data: { message: { content: [{ type: 'text', text: '55分钟后回复' }] } },
    });
    assert.equal(sentMessages.at(-1).msg.msg_id, undefined);

    await bridge.onDshTurnEnd('user_target', 'sess-1', {
      data: { turn: 2, reason: { kind: 'error', message: 'boom2' } },
    });
    assert.equal(sentMessages.at(-1).msg.msg_id, undefined);

    harness.bridge.stop();
  });

  it('should throttle sendTyping across rapid onDshToolCall events', async () => {
    const harness = createTestHarness();
    let typingCalls = 0;
    harness.apiClient.sendTyping = async () => {
      typingCalls += 1;
      return true;
    };

    // Prompt sends initial typing indicator
    harness.bridge.lastMsgId = 'msg_t1';
    harness.bridge.lastMsgTime = Date.now();
    await harness.bridge.handleUserPrompt('user_target', '开始执行', [], 'msg_t1');
    assert.equal(typingCalls, 1);

    // Back-to-back tool calls within 45s throttle window must not fire sendTyping
    for (let i = 0; i < 10; i += 1) {
      await harness.bridge.onDshToolCall('user_target', { data: { name: 'bash', turn: 1 } }, 'sess-1');
    }
    assert.equal(typingCalls, 1);

    // After throttle expires, 10 back-to-back tool calls fire sendTyping at most once
    harness.bridge.lastTypingTime = Date.now() - 46_000;
    for (let i = 0; i < 10; i += 1) {
      await harness.bridge.onDshToolCall('user_target', { data: { name: 'read', turn: 1 } }, 'sess-1');
    }
    assert.equal(typingCalls, 2);

    harness.bridge.stop();
  });

});
