import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { KeyboardBuilder } from '../lib/ui/keyboard.js';
import { buildWorkspaceTreeLines, splitPathSegments, MessageBridge, withinQuietHours } from '../lib/sync/message-bridge.js';
import { QQApiClient } from '../lib/qq/client.js';

function allButtons(kb) {
  return (kb?.content?.rows || []).flatMap((row) => row.buttons || []);
}

describe('buildSessionsBoard page indicator', () => {
  it('turns the x/y indicator into a quick page-jump command', () => {
    const kb = KeyboardBuilder.buildSessionsBoard({
      sessions: [{ sessionId: 'a', title: 'A', index: 1 }],
      activeSessionId: 'a',
      page: 2,
      totalPages: 8,
    });
    const btn = allButtons(kb).find((b) => b.id === 'btn_sess_page');
    assert.ok(btn, 'page indicator button exists');
    assert.equal(btn.action.data, '/sessions jump 2');
  });
});

describe('buildPageJumpBoard', () => {
  it('renders every page for a small page count and a close button', () => {
    const kb = KeyboardBuilder.buildPageJumpBoard({ page: 2, totalPages: 5, pageCommand: '/sessions' });
    const pageData = allButtons(kb)
      .filter((b) => /^pjn_\d+$/.test(b.id))
      .map((b) => b.action.data);
    assert.deepEqual(pageData, [
      '/sessions page 1',
      '/sessions page 2',
      '/sessions page 3',
      '/sessions page 4',
      '/sessions page 5',
    ]);
    assert.ok(allButtons(kb).some((b) => b.id === 'pjn_close'));
    assert.ok(kb.content.rows.length <= 5);
  });

  it('windows a large page count with group navigation', () => {
    const kb = KeyboardBuilder.buildPageJumpBoard({ page: 50, totalPages: 100 });
    const pages = allButtons(kb).filter((b) => /^pjn_\d+$/.test(b.id));
    assert.equal(pages.length, 15);
    assert.ok(allButtons(kb).some((b) => b.id === 'pjn_first'));
    assert.ok(allButtons(kb).some((b) => b.id === 'pjn_last'));
    assert.ok(allButtons(kb).some((b) => b.id === 'pjn_prevwin'));
    assert.ok(kb.content.rows.length <= 5);
  });

  it('honours a custom pageData override (workspace jump)', () => {
    const kb = KeyboardBuilder.buildPageJumpBoard({
      page: 1,
      totalPages: 2,
      pageData: (n) => `/new ws-page ${n}`,
      closeData: '/new ws-page 1',
    });
    const pages = allButtons(kb).filter((b) => /^pjn_\d+$/.test(b.id)).map((b) => b.action.data);
    assert.deepEqual(pages, ['/new ws-page 1', '/new ws-page 2']);
    assert.equal(allButtons(kb).find((b) => b.id === 'pjn_close').action.data, '/new ws-page 1');
  });
});

describe('buildNewSessionWorkspacesBoard pagination', () => {
  it('renders a paging row and selects workspaces by id', () => {
    const kb = KeyboardBuilder.buildNewSessionWorkspacesBoard({
      workspaces: [
        { id: 'w1', title: 'Alpha', path: 'C:\\a', index: 1 },
        { id: 'w2', title: 'Beta', path: 'C:\\b', isRemote: true, index: 2 },
      ],
      page: 2,
      totalPages: 3,
    });
    const btns = allButtons(kb);
    const pick = btns.find((b) => b.id === 'ws_pick_0');
    assert.equal(pick.action.data, '/new select-ws w1');
    assert.ok(btns.some((b) => b.action.data === '/new ws-page 1'));
    assert.ok(btns.some((b) => b.action.data === '/new ws-page 3'));
    // The central "x/y 页" indicator opens the quick jump card (like the session list).
    assert.equal(btns.find((b) => b.id === 'btn_ws_page').action.data, '/new ws-jump 2');
    assert.ok(btns.some((b) => b.id === 'btn_browse_custom'));
    assert.ok(kb.content.rows.length <= 5);
  });

  it('omits the paging row for a single page', () => {
    const kb = KeyboardBuilder.buildNewSessionWorkspacesBoard({
      workspaces: [{ id: 'w1', title: 'Alpha', path: 'C:\\a' }],
      page: 1,
      totalPages: 1,
    });
    const btns = allButtons(kb);
    assert.ok(!btns.some((b) => String(b.action.data || '').startsWith('/new ws-page')));
  });
});

describe('buildWorkspaceTreeLines', () => {
  it('groups shared path prefixes into a single tree', () => {
    const lines = buildWorkspaceTreeLines([
      { title: 'projA', path: 'F:\\dev\\a', index: 1 },
      { title: 'projB', path: 'F:\\dev\\b', index: 2 },
      { title: 'other', path: 'D:\\x', index: 3 },
    ]);
    const text = lines.join('\n');
    assert.equal((text.match(/dev/g) || []).length, 1, 'dev segment is drawn once');
    // The bare Windows drive segment is hidden, matching the DSH sidebar tree.
    assert.doesNotMatch(text, /\bF:\b/);
    assert.match(text, /projA/);
    assert.match(text, /projB/);
    assert.match(text, /other/);
  });

  it('splitPathSegments handles Windows and POSIX paths', () => {
    assert.deepEqual(splitPathSegments('F:\\a\\b'), ['F:', 'a', 'b']);
    assert.deepEqual(splitPathSegments('/x/y/'), ['x', 'y']);
  });

  it('matches the DSH sidebar shape: parent folder node with nested workspace children', () => {
    const lines = buildWorkspaceTreeLines([
      { title: 'dsh-adapter-qq', path: 'W:\\work\\dsh-plugin\\dsh-adapter-qq', index: 1 },
      { title: 'dsh-virtual-control', path: 'W:\\work\\dsh-plugin\\dsh-virtual-control', index: 2 },
      { title: 'dsh-logcat', path: 'W:\\work\\dsh-plugin\\dsh-logcat', index: 3 },
      { title: 'Minesweeper Arbiter', path: 'W:\\work\\Minesweeper Arbiter', index: 4 },
    ]);
    const text = lines.join('\n');
    // The parent folder is one node, the three workspaces hang beneath it.
    assert.equal((text.match(/dsh-plugin/g) || []).length, 1);
    assert.match(text, /📁 dsh-plugin/);
    assert.match(text, /📁 \*\*dsh-adapter-qq\*\*/);
    assert.match(text, /📁 \*\*dsh-logcat\*\*/);
    assert.match(text, /📁 \*\*Minesweeper Arbiter\*\*/);
  });
});

/**
 * Minimal bridge whose dependencies are the only members the push/session-jump
 * commands touch.
 */
function makeBridge(overrides = {}) {
  const sent = [];
  const scheduleTasks = overrides.scheduleTasks ?? [];
  const enabledTasks = new Set((overrides.enabledTasks ?? []).map((t) => t));
  const noticeUpdates = [];
  const ctx = {
    get: (id) => {
      if (id === 'schedule' && overrides.hasSchedule !== false) {
        return { catalog: async () => scheduleTasks };
      }
      return undefined;
    },
  };
  const apiClient = {
    sendC2CMessage: async (openid, msg) => {
      sent.push({ openid, msg });
      return { id: `m${sent.length}` };
    },
  };
  const bridge = new MessageBridge({
    ctx,
    apiClient,
    gateway: {},
    sessionManager: {
      getActiveSessionId: async () => 'sess-1',
      getSessionPage: async (page = 1, pageSize = 6) => {
        const total = 12;
        const totalPages = Math.ceil(total / pageSize);
        const safe = Math.min(Math.max(1, page), totalPages);
        return { page: safe, pageSize, total, totalPages, items: [], groups: [] };
      },
    },
    approvalHandler: {},
    getConfig: () => ({ sessionPageSize: 6 }),
    updateConfig: () => {},
    logger: { info() {}, warn() {}, error() {} },
  });
  bridge.subscriptionStore = {
    snapshot: () => ({ subscriptions: [], intervals: [1, 5, 15, 30, 60], defaultInterval: 5, pending: 0 }),
    pendingCount: () => 0,
  };
  if (overrides.withNoticeStore !== false) {
    bridge.scheduleNoticeStore = {
      isEnabled: (id) => enabledTasks.has(id),
      update: (id, patch) => {
        noticeUpdates.push([id, patch.enabled]);
        if (patch.enabled) enabledTasks.add(id);
        else enabledTasks.delete(id);
        return { id, enabled: Boolean(patch.enabled) };
      },
    };
  }
  return { bridge, sent, noticeUpdates };
}

describe('cmdListSessions page jump routing', () => {
  it('opens the quick jump card for `/sessions jump`', async () => {
    const { bridge, sent } = makeBridge();
    await bridge.cmdListSessions('user-1', undefined, ['jump', '2']);
    assert.equal(sent.length, 1);
    const btns = allButtons(sent[0].msg.keyboard);
    assert.ok(btns.some((b) => b.action.data === '/sessions page 1'));
    assert.ok(btns.some((b) => b.id === 'pjn_close'));
  });
});

describe('cmdPushManage (订阅与自动推送管理)', () => {
  it('renders task toggles plus subscription quick actions', async () => {
    const { bridge, sent } = makeBridge({
      scheduleTasks: [
        { id: 'task-1', title: '每日报告', kind: 'daily', time: '09:00', status: 'active', sessionId: 'sess-1' },
      ],
      enabledTasks: ['task-1'],
    });

    await bridge.cmdPushManage('user-1', [], undefined);

    assert.equal(sent.length, 1);
    const markdown = sent[0].msg.markdown;
    assert.match(markdown, /订阅与自动推送管理/);
    assert.match(markdown, /每日报告/);
    const btns = allButtons(sent[0].msg.keyboard);
    // Enabled task offers a "关闭" toggle.
    assert.ok(btns.some((b) => b.action.data === '/push off task-1'));
    assert.ok(btns.some((b) => b.action.data === '/subscribe'));
    assert.ok(btns.some((b) => b.action.data === '/unsubscribe'));
  });

  it('flips a task off and re-renders', async () => {
    const { bridge, sent, noticeUpdates } = makeBridge({
      scheduleTasks: [{ id: 'task-1', title: '每日报告', kind: 'daily', time: '09:00', status: 'active' }],
      enabledTasks: ['task-1'],
    });

    await bridge.cmdPushManage('user-1', ['off', 'task-1'], undefined);

    assert.deepEqual(noticeUpdates, [['task-1', false]]);
    assert.equal(sent.length, 1, 're-rendered once');
    const btns = allButtons(sent[0].msg.keyboard);
    // Now disabled, the toggle offers to turn it back on.
    assert.ok(btns.some((b) => b.action.data === '/push on task-1'));
  });

  it('explains when the schedule service is absent', async () => {
    const { bridge, sent } = makeBridge({ hasSchedule: false, withNoticeStore: false });
    await bridge.cmdPushManage('user-1', [], undefined);
    assert.match(sent[0].msg.markdown, /未加载官方定时服务/);
  });
});

describe('QQ global menu subscription entries', () => {
  it('exposes a 订阅 submenu with one-click subscribe/unsubscribe and push management', () => {
    const client = new QQApiClient({ appId: 'x', clientSecret: 'y', logger: { info() {}, warn() {}, error() {} } });
    const menu = client.getDefaultMenu({});
    const sub = menu.items.find((item) => item.type === 'menu' && item.name === '订阅');
    assert.ok(sub, '订阅 submenu exists');
    const sends = sub.sub_menu_items.map((item) => item.send_message);
    assert.ok(sends.includes('/subscribe'), 'one-click subscribe');
    assert.ok(sends.includes('/unsubscribe'), 'one-click unsubscribe');
    assert.ok(sends.includes('/push'), 'auto-push management');
    assert.ok(sends.includes('/subscriptions'), 'subscription list');
  });
});

describe('cmdDiag health check', () => {
  it('reports a per-item checklist including gateway reconnect count', async () => {
    const sent = [];
    const bridge = new MessageBridge({
      ctx: { get: () => undefined, on: () => () => {} },
      apiClient: { isConfigured: () => false, sendC2CMessage: async (o, m) => sent.push(m) },
      gateway: { connected: false, reconnectAttempts: 2 },
      sessionManager: { getActiveSessionId: async () => null },
      approvalHandler: {},
      getConfig: () => ({}),
      updateConfig: () => {},
      logger: { info() {}, warn() {}, error() {} },
    });
    await bridge.cmdDiag('u1', undefined);
    assert.equal(sent.length, 1);
    assert.match(sent[0].markdown, /自检/);
    assert.match(sent[0].markdown, /凭据/);
    assert.match(sent[0].markdown, /重连计数 2/);
    assert.ok(sent[0].keyboard, 'has action board');
  });
});

describe('subscription noise controls', () => {
  it('withinQuietHours handles overnight and daytime windows', () => {
    assert.equal(withinQuietHours('23:00-08:00', new Date('2026-01-01T23:30:00')), true);
    assert.equal(withinQuietHours('23:00-08:00', new Date('2026-01-01T07:59:00')), true);
    assert.equal(withinQuietHours('23:00-08:00', new Date('2026-01-01T12:00:00')), false);
    assert.equal(withinQuietHours('', new Date()), false);
    assert.equal(withinQuietHours('bad', new Date()), false);
  });

  it('keyword filter drops non-matching subscription messages', () => {
    const enqueued = [];
    let armed = 0;
    const bridge = new MessageBridge({
      ctx: { get: () => undefined, on: () => () => {} },
      apiClient: { sendC2CMessage: async () => ({}) },
      gateway: {},
      sessionManager: {},
      approvalHandler: {},
      getConfig: () => ({ subscriptionKeywords: '报错,失败', subscriptionQuietHours: '' }),
      updateConfig: () => {},
      logger: { info() {}, warn() {}, error() {} },
    });
    bridge.subscriptionStore = {
      has: () => true,
      enqueue: (id, entry) => {
        enqueued.push(entry);
        return { queued: true, count: enqueued.length, intervalMs: 300000 };
      },
    };
    bridge.subscriptionScheduler = { arm: () => { armed += 1; } };

    bridge.captureSubscribedEvent({ id: 'sess-1' }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '一切正常，输出完成' }] } } });
    assert.equal(enqueued.length, 0, 'no keyword -> filtered');

    bridge.captureSubscribedEvent({ id: 'sess-1' }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '构建报错：xxx' }] } } });
    assert.equal(enqueued.length, 1, 'keyword hit -> queued');
    assert.equal(armed, 1, 'scheduler armed on queue');
  });
});

describe('workspace management (/ws)', () => {
  function makeWs() {
    const created = [];
    const renamed = [];
    const deleted = [];
    const registry = {
      create: async (path, title) => {
        created.push({ path, title });
        return { id: 'ws-new', path, title: title || 'ws' };
      },
      delete: async (id) => {
        deleted.push(id);
        return true;
      },
    };
    const list = [
      { id: 'w1', title: 'alpha', path: 'C:\\a' },
      { id: 'w2', title: 'beta', path: 'C:\\b' },
    ];
    const wsEntities = {
      w1: { id: 'w1', title: 'alpha', path: 'C:\\a', setTitle: async (t) => renamed.push([ 'w1', t ]) },
      w2: { id: 'w2', title: 'beta', path: 'C:\\b', setTitle: async (t) => renamed.push([ 'w2', t ]) },
    };
    const sent = [];
    const bridge = new MessageBridge({
      ctx: { get: () => undefined, on: () => () => {} },
      apiClient: { sendC2CMessage: async (o, m) => sent.push(m) },
      gateway: {},
      sessionManager: {
        workspaceRegistry: registry,
        listWorkspaces: async () => list,
        getActiveSessionId: async () => 'sess-1',
      },
      approvalHandler: {},
      getConfig: () => ({}),
      updateConfig: () => {},
      logger: { info() {}, warn() {}, error() {} },
    });
    // resolveWs uses listWorkspaces; rename needs an entity with setTitle, so patch
    // the list to return entities for rename/delete ids.
    bridge.sessionManager.listWorkspaces = async () => [wsEntities.w1, wsEntities.w2];
    return { bridge, sent, created, renamed, deleted };
  }

  it('lists workspaces as a tree', async () => {
    const { bridge, sent } = makeWs();
    await bridge.cmdWorkspace('u1', [], undefined);
    assert.equal(sent.length, 1);
    assert.match(sent[0].markdown, /【工作区】/);
    assert.match(sent[0].markdown, /alpha/);
  });

  it('creates and deletes workspaces', async () => {
    const { bridge, sent, created, deleted } = makeWs();
    await bridge.cmdWorkspace('u1', ['new', 'C:\\x', '我的', '工作区'], undefined);
    assert.deepEqual(created[0], { path: 'C:\\x', title: '我的 工作区' });

    await bridge.cmdWorkspace('u1', ['delete', '2', 'confirm'], undefined);
    assert.deepEqual(deleted, ['w2']);
    assert.match(sent.at(-1).markdown, /已删除/);
  });

  it('requires confirmation before deleting', async () => {
    const { bridge, sent, deleted } = makeWs();
    await bridge.cmdWorkspace('u1', ['delete', '2'], undefined);
    assert.equal(deleted.length, 0);
    assert.match(sent[0].markdown, /confirm/);
  });

  it('renames a workspace', async () => {
    const { bridge, renamed } = makeWs();
    await bridge.cmdWorkspace('u1', ['rename', '1', '新名字'], undefined);
    assert.deepEqual(renamed, [['w1', '新名字']]);
  });
});
