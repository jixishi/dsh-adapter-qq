import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { MessageBridge } from '../lib/sync/message-bridge.js';
import { SubscriptionScheduler, SubscriptionStore } from '../lib/sync/subscriptions.js';
import { inferAttachmentMediaType, qqFileTypeFor } from '../lib/qq/media.js';
import { QQGatewayClient } from '../lib/qq/gateway.js';
import { QQApiClient } from '../lib/qq/client.js';

const silent = { warn() {}, info() {}, error() {}, debug() {} };

function makeBridge(overrides = {}) {
  return new MessageBridge({
    ctx: { get: () => undefined, on: () => () => {} },
    apiClient: { sendC2CMessage: async () => ({}), sendTyping: async () => {} },
    gateway: { on: () => {}, off: () => {} },
    sessionManager: {},
    approvalHandler: {},
    getConfig: () => ({ userOpenid: 'u1', markdown: true }),
    updateConfig: () => {},
    logger: silent,
    ...overrides,
  });
}

describe('review regression: subscription batch commit', () => {
  it('keeps messages that arrive while the digest is being sent', async () => {
    const store = new SubscriptionStore({ filePath: '', now: () => 1000, logger: silent });
    await store.subscribe({ sessionId: 's', title: 'S', intervalMinutes: 5 });
    store.enqueue('s', { text: 'A', at: 1000 });
    const digest = store.digestFor('s');
    assert.equal(digest.count, 1);

    // A second message arrives while the digest above is in flight.
    store.enqueue('s', { text: 'B', at: 1001 });
    store.commit('s', digest.messages.length);

    assert.equal(store.pendingCount(), 1, 'B must survive the commit');
    const second = store.digestFor('s');
    assert.equal(second.count, 1);
    assert.match(second.markdown, /B/);
    store.commit('s', second.messages.length);
    assert.equal(store.pendingCount(), 0);
  });
});

describe('review regression: quiet hours defer automatic flushes', () => {
  it('does not flush while quiet and keeps the buffer', async () => {
    const store = new SubscriptionStore({ filePath: '', now: () => 1000, logger: silent });
    await store.subscribe({ sessionId: 's', title: 'S', intervalMinutes: 5 });
    store.enqueue('s', { text: 'A', at: 1000 });

    const flushed = [];
    const scheduler = new SubscriptionScheduler({
      store,
      flush: async (id) => {
        flushed.push(id);
      },
      logger: silent,
      isQuiet: () => true,
      quietRemainingMs: () => 60 * 60_000,
    });

    assert.deepEqual(await scheduler.runDue(), []);
    assert.deepEqual(flushed, []);
    assert.equal(store.pendingCount(), 1);
    scheduler.stop();
  });
});

describe('review regression: session token resolution', () => {
  it('prefers an exact title over a numeric index', async () => {
    const allSessions = [
      { sessionId: 'session-a', title: 'unrelated' },
      { sessionId: 'session-b', title: '1项目' },
    ];
    const bridge = makeBridge({
      sessionManager: {
        listSessionsGroupedByWorkspace: async () => ({ allSessions }),
        findSessionByIndex: async (index) =>
          index === 1 ? { sessionId: 'session-a', title: 'unrelated' } : null,
      },
    });

    const resolved = await bridge.findSessionForSubscription('1项目', 'u1');
    assert.equal(resolved.sessionId, 'session-b');

    const byIndex = await bridge.findSessionForSubscription('1', 'u1');
    assert.equal(byIndex.sessionId, 'session-a');
  });
});

describe('review regression: directed reply result contract', () => {
  it('does not claim success when delivery failed', async () => {
    const sent = [];
    const bridge = makeBridge({
      apiClient: { sendC2CMessage: async (_openid, msg) => sent.push(msg.markdown || msg.content) },
    });
    bridge.findSessionForSubscription = async () => ({ sessionId: 's', title: 'S' });
    bridge.handleUserPrompt = async () => ({ ok: false, error: 'rejected' });

    await bridge.cmdReply('u1', ['S', 'hello'], 'm1');
    assert.equal(sent.length, 0, 'no success receipt after a failed delivery');
  });
});

describe('review regression: long schedule result failure reaches outbox', () => {
  it('queues the markdown instead of pretending it was queued elsewhere', async () => {
    const queued = [];
    const bridge = makeBridge({
      apiClient: { sendC2CMessage: async () => { throw new Error('gateway down'); } },
    });
    bridge.scheduleNoticeStore = {
      isEnabled: () => true,
      claim: () => true,
      release: () => {},
    };
    bridge.outboxStore = { add: (item) => queued.push(item) };
    bridge.sendOverviewImage = async () => {
      throw new Error('render failed');
    };

    const ok = await bridge.notifyScheduleRun(
      'u1',
      'session-1',
      { taskId: 'task-1', at: 1, title: 'T' },
      { lastText: 'x'.repeat(900) },
      'completed'
    );

    assert.equal(ok, true);
    assert.equal(queued.length, 1);
    assert.match(queued[0].markdown, /T/);
    assert.equal(queued[0].kind, 'schedule');
  });
});

describe('review regression: inactive turn cleanup', () => {
  it('clears buffers of a session that is no longer active', async () => {
    let cleared = 0;
    const bridge = makeBridge();
    bridge.sessionManager.cachedActiveSessionId = 'B';
    bridge.subscriptionStore = { has: () => false };
    bridge.assistantBuffers = new Map([['A', 'text']]);
    bridge.turnState = new Map([['A', { sawOutput: true }]]);
    bridge.streamState = new Map([['A', { timer: null }]]);
    bridge.turnLedger = { clear: () => (cleared += 1) };

    await bridge.handleDshSessionEvent({ id: 'A' }, { type: 'turn/end', data: {} });

    assert.equal(bridge.assistantBuffers.has('A'), false);
    assert.equal(bridge.turnState.has('A'), false);
    assert.equal(bridge.streamState.has('A'), false);
    assert.equal(cleared, 1);
  });
});

describe('review regression: media edge cases', () => {
  it('does not treat empty bytes as an image', () => {
    const result = inferAttachmentMediaType({
      contentType: 'image/png',
      filename: 'empty.png',
      bytes: Buffer.alloc(0),
    });
    assert.equal(result.isImage, false);
  });

  it('sends .ts source as a plain file, not a video', () => {
    assert.equal(qqFileTypeFor({ filename: 'index.ts' }), 4);
    assert.equal(qqFileTypeFor({ filename: 'clip.mp4' }), 2);
  });
});

describe('review regression: disabling cancels a pending reconnect', () => {
  it('clears the reconnect timer even when nothing is connected', () => {
    const gw = new QQGatewayClient({
      apiClient: { getGatewayUrl: async () => 'wss://x', getAccessToken: async () => 't' },
      logger: silent,
    });
    gw.scheduleReconnect();
    assert.ok(gw.reconnectTimer, 'a reconnect timer is pending');
    gw.disconnect();
    assert.equal(gw.reconnectTimer, null);
  });
});

function responseOf(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

describe('review regression: passive msg_id fallback', () => {
  it('does not silently resend proactive on an unrelated error', async () => {
    const client = new QQApiClient({ appId: 'a', clientSecret: 's', logger: silent });
    const original = globalThis.fetch;
    let messageCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes('getAppAccessToken')) return responseOf(200, { access_token: 't', expires_in: 7200 });
      messageCalls += 1;
      return responseOf(500, { message: 'internal error' });
    };
    try {
      await assert.rejects(() => client.sendC2CMessage('user', { markdown: 'hi', msg_id: 'm1' }));
      assert.equal(messageCalls, 1, 'unrelated 500 must not be retried as a proactive message');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('retries without msg_id only when the passive id is reported invalid', async () => {
    const client = new QQApiClient({ appId: 'a', clientSecret: 's', logger: silent });
    const original = globalThis.fetch;
    let messageCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes('getAppAccessToken')) return responseOf(200, { access_token: 't', expires_in: 7200 });
      messageCalls += 1;
      if (messageCalls === 1) return responseOf(500, { message: 'msg_id expired' });
      return responseOf(200, { id: 'sent' });
    };
    try {
      const result = await client.sendC2CMessage('user', { markdown: 'hi', msg_id: 'm1' });
      assert.equal(result.id, 'sent');
      assert.equal(messageCalls, 2, 'an invalid msg_id should trigger one proactive retry');
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('review regression: streamed prefix is not duplicated', () => {
  it('waits for the in-flight flush before sending the remainder', async () => {
    const sent = [];
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const bridge = makeBridge({
      apiClient: {
        sendC2CMessage: async (_openid, message) => {
          sent.push(message.content ?? message.markdown);
          if (sent.length === 1) await gate;
          return {};
        },
        sendTyping: async () => {},
      },
      getConfig: () => ({ userOpenid: 'u1', markdown: true, autoSendAttachments: false }),
    });
    bridge.streamState.set('s', { sent: 0, timer: null, sending: false });
    bridge.assistantBuffers.set('s', 'abc');

    const flush = bridge.flushStreamChunk('u1', 's');
    await new Promise((resolve) => setImmediate(resolve));
    const finalMessage = bridge.onDshAssistantMessage('u1', 's', {
      data: { message: { content: [{ type: 'text', text: 'abcdef' }] } },
    });

    release();
    await Promise.all([flush, finalMessage]);
    assert.deepEqual(sent, ['abc', 'def'], 'only the unsent remainder goes out');
  });
});

describe('review regression: markdown setting is honoured', () => {
  it('sends plain content when markdown is disabled', async () => {
    const sent = [];
    const bridge = makeBridge({
      apiClient: {
        sendC2CMessage: async (_openid, message) => sent.push(message),
        sendTyping: async () => {},
      },
      getConfig: () => ({ userOpenid: 'u1', markdown: false, autoSendAttachments: false }),
    });

    await bridge.onDshAssistantMessage('u1', 's', {
      data: { message: { content: [{ type: 'text', text: 'plain reply' }] } },
    });

    assert.equal(sent.length, 1);
    assert.equal(sent[0].content, 'plain reply');
    assert.equal(sent[0].markdown, undefined);
  });
});
