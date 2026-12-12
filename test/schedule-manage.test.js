import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MessageBridge } from '../lib/sync/message-bridge.js';

function buttons(kb) {
  return (kb?.content?.rows || []).flatMap((row) => row.buttons || []);
}

function makeBridge(schedule, overrides = {}) {
  const sent = [];
  const calls = [];
  const ctx = {
    get: (id) => (id === 'schedule' ? schedule : undefined),
  };
  const bridge = new MessageBridge({
    ctx,
    apiClient: { sendC2CMessage: async (o, m) => sent.push(m) },
    gateway: {},
    sessionManager: {
      getActiveSessionId: async () => 'sess-1',
      getActiveSessionInfo: async () => ({ sessionId: 'sess-1', title: 'S' }),
    },
    approvalHandler: {},
    getConfig: () => ({}),
    updateConfig: () => {},
    logger: { info() {}, warn() {}, error() {} },
  });
  return { bridge, sent, calls, ...overrides };
}

const TASKS = [
  { id: 't1', title: '每日报告', kind: 'daily', time: '09:00', status: 'active', scheduledAt: '2026-12-14T01:00:00Z' },
  { id: 't2', title: '周报', kind: 'weekly', time: '10:00', weekdays: [1], status: 'paused', scheduledAt: '2026-12-15T02:00:00Z' },
];

describe('automation task management (/tasks manage)', () => {
  it('renders per-task run / pause-resume / delete buttons', async () => {
    const calls = [];
    const schedule = {
      catalog: async () => TASKS,
      run: async (r) => calls.push(['run', r]),
      edit: async (r) => calls.push(['edit', r]),
      create: async (r) => {
        calls.push(['create', r]);
        return { id: 't-new', title: r.title, kind: r.timing.kind, status: 'active' };
      },
    };
    const { bridge, sent } = makeBridge(schedule);
    await bridge.cmdTasks('u1', undefined, ['manage']);
    assert.equal(sent.length, 1);
    const btns = buttons(sent[0].keyboard);
    assert.ok(btns.some((b) => b.action.data === '/tasks run t1'), 'run button');
    assert.ok(btns.some((b) => b.action.data === '/tasks pause t1'), 'pause button for active');
    assert.ok(btns.some((b) => b.action.data === '/tasks resume t2'), 'resume button for paused');
    assert.ok(btns.some((b) => b.action.data === '/tasks delete t2'), 'delete button');
  });

  it('runs / deletes through the official schedule service', async () => {
    const calls = [];
    const schedule = {
      catalog: async () => TASKS,
      run: async (r) => calls.push(['run', r]),
      edit: async (r) => calls.push(['edit', r]),
      create: async () => ({ id: 'x', title: 'x', kind: 'daily', status: 'active' }),
    };
    const { bridge } = makeBridge(schedule);

    await bridge.cmdTasks('u1', undefined, ['run', 't1']);
    await bridge.cmdTasks('u1', undefined, ['delete', 't2']);
    await bridge.cmdTasks('u1', undefined, ['pause', 't1']);
    await bridge.cmdTasks('u1', undefined, ['resume', 't2']);

    assert.deepEqual(calls[0], ['run', { id: 't1' }]);
    assert.deepEqual(calls[1], ['edit', { id: 't2', action: 'delete' }]);
    assert.deepEqual(calls[2], ['edit', { id: 't1', action: 'update', patch: { active: false } }]);
    assert.deepEqual(calls[3], ['edit', { id: 't2', action: 'update', patch: { active: true } }]);
  });

  it('creates a daily task delivering to the active session', async () => {
    const calls = [];
    const schedule = {
      catalog: async () => [],
      run: async () => {},
      edit: async () => {},
      create: async (r) => {
        calls.push(r);
        return { id: 't-new', title: r.title, kind: r.timing.kind, status: 'active' };
      },
    };
    const { bridge, sent } = makeBridge(schedule);
    await bridge.cmdTasks('u1', undefined, ['add', 'daily', '09:30', '写', '日报']);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].timing.kind, 'daily');
    assert.equal(calls[0].timing.daily.time, '09:30');
    assert.equal(calls[0].prompt, '写 日报');
    assert.deepEqual(calls[0].target, { kind: 'session', sessionId: 'sess-1' });
    assert.match(sent[0].markdown, /已创建自动化任务/);
  });

  it('shows usage when add form is incomplete', async () => {
    const schedule = { catalog: async () => [], run: async () => {}, edit: async () => {}, create: async () => ({}) };
    const { bridge, sent } = makeBridge(schedule);
    await bridge.cmdTasks('u1', undefined, ['add', 'daily']);
    assert.match(sent[0].markdown, /用法/);
  });
});
