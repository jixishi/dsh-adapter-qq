import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MessageBridge } from '../lib/sync/message-bridge.js';

function buttons(kb) {
  return (kb?.content?.rows || []).flatMap((row) => row.buttons || []);
}

function makeBridge() {
  const sent = [];
  const calls = [];
  const sessionManager = {
    listWorkspaces: async () => [{ id: 'w1', title: 'proj', path: 'C:/p', isRemote: false }],
    listPresets: async () => [
      { id: 'standard', name: '标准' },
      { id: 'ptc', name: 'PTC' },
    ],
    listPermissions: () => [
      { id: 'read-only', name: '只读' },
      { id: 'workspace-write', name: '工作区写入' },
    ],
    getModelCatalog: async () => ({ current: { model: 'm0' }, models: [{ id: 'm1', name: 'M1' }, { id: 'm2', name: 'M2' }] }),
    getActiveSessionId: async () => 'sess-new',
    createSession: async (opts) => {
      calls.push(['create', opts]);
      return { sessionId: 'sess-new', agentPreset: opts.preset };
    },
    switchPermission: async (mode) => {
      calls.push(['perm', mode]);
      return mode;
    },
    switchModel: async (token) => {
      calls.push(['model', token]);
      return token;
    },
  };
  const bridge = new MessageBridge({
    ctx: { get: () => undefined, on: () => () => {} },
    apiClient: { sendC2CMessage: async (o, m) => sent.push(m), recallC2CMessage: async () => true },
    gateway: {},
    sessionManager,
    approvalHandler: {},
    getConfig: () => ({}),
    updateConfig: () => {},
    logger: { info() {}, warn() {}, error() {} },
  });
  return { bridge, sent, calls };
}

describe('new-session wizard (workspace -> preset -> permission -> model)', () => {
  it('walks every step and creates with chosen preset/permission/model', async () => {
    const { bridge, sent, calls } = makeBridge();
    await bridge.cmdNewSession('u1', [], undefined); // step 1: workspace list
    await bridge.cmdNewSession('u1', ['select-ws', 'w1'], undefined); // -> preset board
    assert.match(sent.at(-1).markdown, /选择预设/);

    await bridge.cmdNewSession('u1', ['new-preset', 'ptc'], undefined); // -> permission board
    assert.match(sent.at(-1).markdown, /选择权限/);

    await bridge.cmdNewSession('u1', ['new-perm', 'read-only'], undefined); // -> model board
    assert.match(sent.at(-1).markdown, /选择模型/);
    const modelBtns = buttons(sent.at(-1).keyboard);
    assert.ok(modelBtns.some((b) => b.action.data === '/new new-model 2'), 'model index button');

    await bridge.cmdNewSession('u1', ['new-model', '2'], undefined);
    assert.match(sent.at(-1).markdown, /会话创建成功/);

    const created = calls.find(([k]) => k === 'create')[1];
    assert.equal(created.preset, 'ptc');
    assert.equal(created.cwd, 'C:/p');
    assert.ok(calls.some(([k, v]) => k === 'perm' && v === 'read-only'), 'permission applied');
    assert.ok(calls.some(([k, v]) => k === 'model' && v === '2'), 'model applied');
  });

  it('can create directly at the model step with the default model', async () => {
    const { bridge, sent, calls } = makeBridge();
    await bridge.cmdNewSession('u1', [], undefined);
    await bridge.cmdNewSession('u1', ['select-ws', 'w1'], undefined);
    await bridge.cmdNewSession('u1', ['new-preset', '__default__'], undefined);
    await bridge.cmdNewSession('u1', ['new-perm', '__default__'], undefined);
    await bridge.cmdNewSession('u1', ['new-create'], undefined);
    assert.match(sent.at(-1).markdown, /会话创建成功/);
    assert.ok(!calls.some(([k]) => k === 'perm'), 'no permission switch when default');
  });

  it('lets /new select-ws <id> <preset> skip the preset step', async () => {
    const { bridge, sent } = makeBridge();
    await bridge.cmdNewSession('u1', [], undefined);
    await bridge.cmdNewSession('u1', ['select-ws', 'w1', 'ptc'], undefined);
    // Goes straight to permission step.
    assert.match(sent.at(-1).markdown, /选择权限/);
  });
});
