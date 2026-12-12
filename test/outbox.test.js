import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OutboxStore } from '../lib/sync/outbox.js';
import { MessageBridge } from '../lib/sync/message-bridge.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outbox-test-'));
  return path.join(dir, 'outbox.json');
}

describe('OutboxStore', () => {
  it('adds, persists, reloads and removes items', () => {
    const file = tmpFile();
    const store = new OutboxStore({ filePath: file });
    store.load();
    const a = store.add({ kind: 'schedule', markdown: 'hello' });
    assert.ok(a && a.id);
    assert.equal(store.size, 1);

    const reloaded = new OutboxStore({ filePath: file });
    reloaded.load();
    assert.equal(reloaded.size, 1);
    assert.equal(reloaded.list()[0].markdown, 'hello');

    assert.equal(reloaded.remove(a.id), true);
    assert.equal(reloaded.size, 0);
  });

  it('bounds the queue, dropping the oldest', () => {
    const store = new OutboxStore({ filePath: tmpFile(), max: 3 });
    store.load();
    for (let i = 0; i < 5; i += 1) store.add({ markdown: `m${i}` });
    assert.equal(store.size, 3);
    assert.deepEqual(store.list().map((x) => x.markdown), ['m2', 'm3', 'm4']);
  });

  it('ignores empty markdown', () => {
    const store = new OutboxStore({ filePath: tmpFile() });
    store.load();
    assert.equal(store.add({ markdown: '' }), null);
    assert.equal(store.size, 0);
  });
});

function makeBridge({ sendC2CMessage }) {
  const bridge = new MessageBridge({
    ctx: { get: () => undefined, on: () => () => {} },
    apiClient: { sendC2CMessage },
    gateway: { on: () => {}, off: () => {} },
    sessionManager: {},
    approvalHandler: {},
    getConfig: () => ({ userOpenid: 'u1' }),
    updateConfig: () => {},
    logger: { info() {}, warn() {}, error() {} },
  });
  return bridge;
}

describe('MessageBridge notification outbox', () => {
  it('queues a failed notification and drains it on flush', async () => {
    const file = tmpFile();
    const outbox = new OutboxStore({ filePath: file });
    outbox.load();
    let fail = true;
    const sent = [];
    const bridge = makeBridge({
      sendC2CMessage: async (o, m) => {
        if (fail) throw new Error('gateway down');
        sent.push(m.markdown);
        return { id: 'x' };
      },
    });
    bridge.outboxStore = outbox;

    await assert.rejects(() => bridge.sendNotification('u1', { markdown: '报告完成' }, 'schedule'));
    assert.equal(outbox.size, 1, 'failed notification queued');

    fail = false;
    const delivered = await bridge.flushOutbox();
    assert.equal(delivered, 1);
    assert.equal(outbox.size, 0);
    assert.deepEqual(sent, ['报告完成']);
  });

  it('flushOutbox stops at the first failure and keeps items', async () => {
    const outbox = new OutboxStore({ filePath: tmpFile() });
    outbox.load();
    outbox.add({ markdown: 'a' });
    outbox.add({ markdown: 'b' });
    const bridge = makeBridge({ sendC2CMessage: async () => { throw new Error('down'); } });
    bridge.outboxStore = outbox;
    const delivered = await bridge.flushOutbox();
    assert.equal(delivered, 0);
    assert.equal(outbox.size, 2);
  });
});
