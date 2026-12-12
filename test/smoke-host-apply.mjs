import { pathToFileURL } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Isolate the plugin's on-disk data (subscriptions.json etc.) from the real home.
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'adapter-qq-smoke-'));

const mod = await import(pathToFileURL(process.cwd() + '/lib/index.js').href);

const routes = [];
const registeredTools = [];
const disposers = [];

const services = {
  sessionController: {
    list: async () => ({ items: [] }),
    resolveAgent: async () => ({ error: { code: 'session/not-found' } }),
  },
  sessions: { get: () => undefined, list: () => [] },
  settings: { describe: () => ({}), update: async () => {}, configure: () => {} },
  sessionProjections: { stateOf: () => ({}) },
  agentDefaultModel: { currentSelection: () => ({}) },
  agents: { get: () => undefined, list: () => [] },
  agentPresets: { list: async () => [] },
  permissionPresets: { list: () => [] },
  workspaceRegistry: {
    list: () => [],
    get: () => undefined,
    resolveByPath: async () => undefined,
    create: async () => undefined,
    archivedSessionIds: [],
  },
  attachments: {},
  tools: {
    register: (tool) => {
      registeredTools.push(tool?.name ?? '(unnamed)');
      return () => {};
    },
    get: () => undefined,
    schemas: () => [],
  },
  webServer: {
    register: (route) => {
      routes.push(route?.path ?? '(route)');
      return () => {};
    },
    getOrigin: () => 'http://127.0.0.1:65000',
  },
  schedule: { catalog: async () => [] },
};

const fakeLogger = { info() {}, warn() {}, error() {}, debug() {} };
const ctx = {
  logger: () => fakeLogger,
  get: (id) => services[id],
  on: () => () => {},
  effect: (fn) => {
    const dispose = fn?.();
    if (typeof dispose === 'function') disposers.push(dispose);
    return () => {};
  },
  inject: (_deps, cb) => {
    cb(ctx);
    return () => {};
  },
};

if (typeof mod.apply !== 'function') throw new Error('index.js does not export apply()');
if (!Array.isArray(mod.inject)) throw new Error('index.js does not export inject[]');

mod.apply(ctx, {});

// Tear down any timers/listeners the plugin registered.
for (const dispose of disposers) {
  try {
    dispose();
  } catch {
    /* ignore */
  }
}

console.log(JSON.stringify({
  name: mod.name,
  inject: mod.inject,
  routes,
  registeredTools,
  disposeCount: disposers.length,
}, null, 2));
