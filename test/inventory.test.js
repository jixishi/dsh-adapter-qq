import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AdminInventory } from '../lib/sync/inventory.js';

/**
 * Build a fake Cordis context with only the requested services. The inventory
 * now talks exclusively to official DSH services (skills / mcpManager /
 * connectors / tools), so no HTTP fetch is involved anywhere.
 * @param {Record<string, any>} services
 */
function makeCtx(services = {}) {
  const registry = new Map(Object.entries(services));
  return { get: (id) => registry.get(id) };
}

const fakeSkills = (skills) => ({
  async snapshot() {
    return { skills, complete: true };
  },
});

const fakeTools = (schemas) => ({
  schemas() {
    return schemas;
  },
});

function fakeMcpManager({ views, probe, restart, listThrows } = {}) {
  return {
    list() {
      if (listThrows) throw new Error(listThrows);
      return views ?? [];
    },
    async probe(name, options) {
      if (probe) return probe(name, options);
      return { ok: false, stage: 'connect', message: 'no probe', durationMs: 0, closeConfirmed: true };
    },
    async restart(name) {
      if (restart) return restart(name);
    },
  };
}

function fakeConnectors({ servers, revision = 'rev-1', setServerEnabled } = {}) {
  return {
    async *watchServers() {
      yield { available: true, revision, servers: servers ?? [] };
    },
    async setServerEnabled(id, enabled, rev) {
      if (setServerEnabled) return setServerEnabled(id, enabled, rev);
    },
  };
}

describe('AdminInventory skills (official core skills)', () => {
  it('lists skills from the core snapshot and derives userLevel', async () => {
    const inventory = new AdminInventory({
      ctx: makeCtx({
        skills: fakeSkills([
          { name: 'personal', description: 'mine', invocation: { modelInvocable: true, userInvocable: false }, source: 'user-dsh', provider: 'core' },
          { name: 'bundled', description: '', invocation: {}, source: 'bundled', provider: 'core' },
        ]),
      }),
      getConfig: () => ({}),
    });

    const result = await inventory.listSkills();
    assert.equal(result.available, true);
    assert.equal(result.source, 'core');
    assert.equal(result.skills.length, 2);
    assert.equal(result.skills.find((row) => row.name === 'personal').userLevel, true);
    assert.equal(result.skills.find((row) => row.name === 'personal').invocation.userInvocable, false);
    assert.equal(result.skills.find((row) => row.name === 'bundled').userLevel, false);
    assert.match(result.note, /只读/);
  });

  it('passes the cwd to the core skills snapshot', async () => {
    const seen = [];
    const skills = {
      async snapshot(options) {
        seen.push(options);
        return { skills: [] };
      },
    };
    const inventory = new AdminInventory({ ctx: makeCtx({ skills }), getConfig: () => ({}) });

    await inventory.listSkills({ cwd: '/tmp/project' });

    assert.deepEqual(seen[0], { cwd: '/tmp/project' });
  });

  it('reports available:false when the core skills service is missing', async () => {
    const inventory = new AdminInventory({ ctx: makeCtx(), getConfig: () => ({}) });

    const result = await inventory.listSkills();

    assert.equal(result.available, false);
    assert.equal(result.source, 'core');
    assert.deepEqual(result.skills, []);
    assert.match(result.note, /不可用/);
  });

  it('toggleSkill reports that DSH has no skill enable/disable API', async () => {
    const inventory = new AdminInventory({ ctx: makeCtx({ skills: fakeSkills([]) }), getConfig: () => ({}) });

    const result = await inventory.toggleSkill('alpha', false);

    assert.equal(result.ok, false);
    assert.match(result.error, /未提供/);
  });

  it('toggleSkill validates its arguments', async () => {
    const inventory = new AdminInventory({ ctx: makeCtx(), getConfig: () => ({}) });

    assert.equal((await inventory.toggleSkill('', true)).ok, false);
    assert.equal((await inventory.toggleSkill('alpha', 'yes')).ok, false);
  });
});

describe('AdminInventory MCP (official mcpManager)', () => {
  it('maps mcpManager views into the unified server shape', async () => {
    const mcpManager = fakeMcpManager({
      views: [
        { name: 'github', configured: true, status: { state: 'connected', toolCount: 3, connectedAt: 1 } },
        { name: 'docs', configured: true, status: { state: 'disabled' } },
        { name: 'srv', configured: false, status: { state: 'connected', toolCount: 1 } },
        { name: 'bad', configured: true, status: { state: 'failed', reason: 'load', lastError: 'boom' } },
      ],
    });
    const inventory = new AdminInventory({ ctx: makeCtx({ mcpManager }), getConfig: () => ({}) });

    const result = await inventory.listMcpServers();

    assert.equal(result.available, true);
    assert.equal(result.source, 'mcp-manager');
    assert.equal(result.servers.length, 4);

    const github = result.servers.find((row) => row.serverName === 'github');
    assert.equal(github.enabled, true);
    assert.equal(github.readOnly, false);
    assert.equal(github.phase, 'connected');
    assert.equal(github.toolCount, 3);

    const docs = result.servers.find((row) => row.serverName === 'docs');
    assert.equal(docs.enabled, false);
    assert.equal(docs.readOnly, false);
    assert.equal(docs.readOnlyReason, '已在组合中关闭');

    const srv = result.servers.find((row) => row.serverName === 'srv');
    assert.equal(srv.enabled, true);
    assert.equal(srv.readOnly, true);
    assert.equal(srv.level, 'registered');

    const bad = result.servers.find((row) => row.serverName === 'bad');
    assert.equal(bad.enabled, false);
    assert.equal(bad.readOnlyReason, '启动失败');
    assert.equal(bad.note, 'boom');
  });

  it('falls back to aggregating tool schemas per MCP server when the manager is missing', async () => {
    const inventory = new AdminInventory({
      ctx: makeCtx({
        tools: fakeTools([
          { name: 'mcp__github__list_repos', description: 'List repos' },
          { name: 'mcp__github__get_issue', description: 'Get issue' },
          { name: 'mcp__files__read', description: 'Read file' },
          { name: 'qq_send_file', description: 'not an mcp tool' },
          { name: 'mcp__bad name__x', description: 'invalid server name' },
        ]),
      }),
      getConfig: () => ({}),
    });

    const result = await inventory.listMcpServers();

    assert.equal(result.available, true);
    assert.equal(result.source, 'tools');
    assert.equal(result.servers.length, 2);
    const github = result.servers.find((row) => row.serverName === 'github');
    assert.equal(github.enabled, true);
    assert.equal(github.readOnly, true);
    assert.equal(github.toolCount, 2);
    assert.equal(result.servers.find((row) => row.serverName === 'files').toolCount, 1);
    assert.match(result.note, /只读/);
  });

  it('reports available:false when neither the manager nor the tools registry is usable', async () => {
    const inventory = new AdminInventory({ ctx: makeCtx(), getConfig: () => ({}) });

    const result = await inventory.listMcpServers();

    assert.equal(result.available, false);
    assert.equal(result.source, 'tools');
    assert.deepEqual(result.servers, []);
  });

  it('lists MCP tools through the official probe and falls back to the tool registry', async () => {
    const viaProbe = new AdminInventory({
      ctx: makeCtx({
        mcpManager: fakeMcpManager({ probe: async () => ({ ok: true, toolNames: ['list_repos'], truncated: false, durationMs: 1, closeConfirmed: true }) }),
      }),
      getConfig: () => ({}),
    });
    assert.deepEqual(await viaProbe.mcpTools('github'), [{ name: 'list_repos', description: '' }]);

    const fallback = new AdminInventory({
      ctx: makeCtx({
        mcpManager: fakeMcpManager({ probe: async () => ({ ok: false, stage: 'connect', message: 'x', durationMs: 0, closeConfirmed: true }) }),
        tools: fakeTools([{ name: 'mcp__github__list_repos', description: 'List repos' }]),
      }),
      getConfig: () => ({}),
    });
    assert.deepEqual(await fallback.mcpTools('github'), [{ name: 'list_repos', description: 'List repos' }]);
    assert.deepEqual(await fallback.mcpTools(''), []);
  });

  it('setMcpEnabled switches the server through the official Connectors surface', async () => {
    const calls = [];
    const connectors = fakeConnectors({
      revision: 'rev-9',
      servers: [{ id: 'mcp-server-docs', name: 'docs', state: 'on' }],
      setServerEnabled: (id, enabled, rev) => {
        calls.push({ id, enabled, rev });
      },
    });
    const inventory = new AdminInventory({ ctx: makeCtx({ connectors }), getConfig: () => ({}) });

    const result = await inventory.setMcpEnabled('docs', false);

    assert.deepEqual(result, { ok: true });
    assert.deepEqual(calls, [{ id: 'mcp-server-docs', enabled: false, rev: 'rev-9' }]);
  });

  it('setMcpEnabled matches by row id too', async () => {
    const calls = [];
    const connectors = fakeConnectors({
      servers: [{ id: 'mcp-server-docs', name: 'docs', state: 'on' }],
      setServerEnabled: (id, enabled, rev) => calls.push({ id, enabled, rev }),
    });
    const inventory = new AdminInventory({ ctx: makeCtx({ connectors }), getConfig: () => ({}) });

    const result = await inventory.setMcpEnabled('mcp-server-docs', true);

    assert.equal(result.ok, true);
    assert.equal(calls[0].id, 'mcp-server-docs');
  });

  it('setMcpEnabled reports official-interface absence instead of throwing', async () => {
    const inventory = new AdminInventory({ ctx: makeCtx({}), getConfig: () => ({}) });

    const result = await inventory.setMcpEnabled('mcp-github', true);

    assert.equal(result.ok, false);
    assert.match(result.error, /官方 MCP 启停接口/);
  });

  it('setMcpEnabled reports a server missing from the Connectors rows', async () => {
    const connectors = fakeConnectors({ servers: [{ id: 'other', name: 'other', state: 'on' }] });
    const inventory = new AdminInventory({ ctx: makeCtx({ connectors }), getConfig: () => ({}) });

    const result = await inventory.setMcpEnabled('docs', true);

    assert.equal(result.ok, false);
    assert.match(result.error, /连接器/);
  });

  it('setMcpEnabled surfaces a Connectors conflict error without throwing', async () => {
    const connectors = fakeConnectors({
      servers: [{ id: 'mcp-server-docs', name: 'docs', state: 'on' }],
      setServerEnabled: async () => {
        throw new Error('connectors/conflict');
      },
    });
    const inventory = new AdminInventory({ ctx: makeCtx({ connectors }), getConfig: () => ({}) });

    const result = await inventory.setMcpEnabled('docs', true);

    assert.equal(result.ok, false);
    assert.match(result.error, /connectors\/conflict/);
  });

  it('restartMcp calls the official manager restart', async () => {
    const seen = [];
    const mcpManager = fakeMcpManager({ restart: async (name) => seen.push(name) });
    const inventory = new AdminInventory({ ctx: makeCtx({ mcpManager }), getConfig: () => ({}) });

    const result = await inventory.restartMcp('github');

    assert.deepEqual(result, { ok: true });
    assert.deepEqual(seen, ['github']);
  });

  it('restartMcp reports errors without throwing', async () => {
    const mcpManager = fakeMcpManager({
      restart: async () => {
        throw new Error('cleanup incomplete');
      },
    });
    const inventory = new AdminInventory({ ctx: makeCtx({ mcpManager }), getConfig: () => ({}) });

    const result = await inventory.restartMcp('github');

    assert.equal(result.ok, false);
    assert.match(result.error, /cleanup incomplete/);
  });

  it('validates MCP mutation arguments', async () => {
    const inventory = new AdminInventory({ ctx: makeCtx(), getConfig: () => ({}) });

    assert.equal((await inventory.setMcpEnabled('', true)).ok, false);
    assert.equal((await inventory.setMcpEnabled('mcp-github', 'on')).ok, false);
    assert.equal((await inventory.restartMcp('  ')).ok, false);
  });
});
