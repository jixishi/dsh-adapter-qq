import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { resolveAllowedPath, isWithin } from '../lib/sync/safe-path.js';
import { MessageBridge } from '../lib/sync/message-bridge.js';

function makeBridge(config) {
  return new MessageBridge({
    ctx: { get: () => undefined, on: () => () => {} },
    apiClient: { ackInteraction: () => {}, sendC2CMessage: async () => ({ id: 'm1' }) },
    gateway: {},
    sessionManager: { getActiveSessionId: async () => null },
    approvalHandler: {},
    getConfig: () => config,
    updateConfig: () => {},
    logger: { info() {}, warn() {}, error() {} },
  });
}

describe('safe-path containment', () => {
  const cwd = process.platform === 'win32' ? 'C:\\work' : '/work';

  it('allows paths inside cwd / temp and rejects outside paths', () => {
    assert.ok(resolveAllowedPath('sub/a.txt', { cwd }), 'relative inside cwd');
    assert.ok(resolveAllowedPath(resolve(tmpdir(), 'x.txt')), 'temp dir');
    const outside =
      process.platform === 'win32' ? 'C:\\Users\\victim\\.ssh\\id_rsa' : '/home/victim/.ssh/id_rsa';
    assert.equal(resolveAllowedPath(outside, { cwd }), null, 'outside path denied');
    assert.equal(resolveAllowedPath('../../etc/passwd', { cwd }), null, '../ escape denied');
    assert.equal(resolveAllowedPath('', { cwd }), null, 'empty denied');
  });

  it('recognises nesting with isWithin', () => {
    assert.ok(isWithin(cwd, resolve(cwd, 'a', 'b')));
    assert.ok(!isWithin(resolve(cwd, 'a'), cwd));
  });
});

describe('MessageBridge access control', () => {
  it('owner allowed, stranger denied by default, allow-list and wildcard honoured', () => {
    assert.equal(makeBridge({ userOpenid: 'owner', allowFrom: [] }).isAuthorized('owner'), true);
    assert.equal(makeBridge({ userOpenid: 'owner', allowFrom: [] }).isAuthorized('stranger'), false);
    assert.equal(makeBridge({ userOpenid: 'owner', allowFrom: ['friend'] }).isAuthorized('friend'), true);
    assert.equal(makeBridge({ userOpenid: 'owner', allowFrom: ['*'] }).isAuthorized('anyone'), true);
    assert.equal(makeBridge({ userOpenid: 'owner', allowFrom: [] }).isAuthorized(''), false);
  });

  it('blocks an unauthorized button interaction before it runs any command', async () => {
    const sent = [];
    const bridge = new MessageBridge({
      ctx: { get: () => undefined, on: () => () => {} },
      apiClient: { ackInteraction: () => {}, sendC2CMessage: async (o, m) => sent.push(m) },
      gateway: {},
      sessionManager: { getActiveSessionId: async () => null },
      approvalHandler: {},
      getConfig: () => ({ userOpenid: 'owner', allowFrom: [] }),
      updateConfig: () => {},
      logger: { info() {}, warn() {}, error() {} },
    });
    await bridge.handleInteraction({ id: 'int-1', user_openid: 'stranger', data: { resolved: { button_data: '/sessions' } } });
    assert.equal(sent.length, 0, 'no reply for an unauthorized press');
  });

  it('markProcessed dedupes and stays bounded', () => {
    const bridge = makeBridge({ userOpenid: 'owner' });
    assert.equal(bridge.markProcessed('m1'), true);
    assert.equal(bridge.markProcessed('m1'), false, 'duplicate dropped');
    assert.equal(bridge.markProcessed(''), true, 'empty id is not treated as duplicate');
  });
});
