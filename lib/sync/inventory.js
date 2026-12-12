/**
 * Admin inventory for skills and MCP servers, adapted to the official DSH 0.3.0
 * services (no third-party `dsh-mcp-manager` HTTP API any more).
 *
 * Skills
 *   Read through the core `skills` service (`ctx.skills.snapshot()`), which is
 *   the official catalogue. DSH has no official enable/disable API for skills —
 *   they are provided by plugins and files — so toggling reports a clear,
 *   read-only error instead of calling a non-existent endpoint.
 *
 * MCP
 *   Read status through the official `ctx.mcpManager` service (`list()`), which
 *   reports every configured and registered server with its live connection
 *   state. Enable/disable goes through the official `ctx.connectors` management
 *   surface (the same one the Connectors tab uses: `watchServers` for the
 *   revision + `setServerEnabled`). Restart uses `ctx.mcpManager.restart`.
 *   Tool lists come from `ctx.mcpManager.probe(name)` and fall back to the core
 *   tool registry.
 *
 * Every method resolves a `{ ok:false, … }` / `{ available:false, … }` result
 * rather than throwing into the bridge.
 */

const MCP_TOOL_PREFIX = /^mcp__([A-Za-z0-9_-]+)__/;
const PROBE_TIMEOUT_MS = 2500;
const CONNECTORS_TIMEOUT_MS = 3000;
const SKILL_READONLY_NOTE = '技能由插件/文件提供，DSH 未提供技能启停接口，当前为只读';

/**
 * Normalize a skill row coming from the core skills snapshot into the shape the
 * QQ UI consumes.
 * @param {Object} row
 * @returns {Object}
 */
function normalizeSkill(row) {
  const skill = row && typeof row === 'object' ? row : {};
  const invocation = skill.invocation && typeof skill.invocation === 'object' ? skill.invocation : {};
  const normalized = {
    name: String(skill.name ?? ''),
    description: String(skill.description ?? ''),
    invocation: {
      modelInvocable: invocation.modelInvocable !== false,
      userInvocable: invocation.userInvocable !== false,
    },
    source: String(skill.source ?? ''),
    provider: String(skill.provider ?? ''),
    disabled: skill.disabled === true,
    userLevel:
      skill.userLevel === true || skill.source === 'user-dsh' || skill.source === 'user-agents',
  };
  if (skill.whenToUse) normalized.whenToUse = String(skill.whenToUse);
  if (skill.path) normalized.path = String(skill.path);
  return normalized;
}

/**
 * Map one official `McpManagedServerView` into the flat server row the UI uses.
 * @param {Object} view
 * @returns {Object}
 */
function normalizeMcpView(view) {
  const source = view && typeof view === 'object' ? view : {};
  const name = String(source.name ?? '');
  const status = source.status && typeof source.status === 'object' ? source.status : {};
  const state = String(status.state ?? 'unknown');
  const loadFailed = state === 'failed' && status.reason === 'load';
  const enabled = state !== 'disabled' && !loadFailed;
  const toolCount = state === 'connected' && Number.isFinite(status.toolCount) ? status.toolCount : 0;
  const row = {
    id: name,
    serverName: name,
    transport: '',
    level: source.configured === false ? 'registered' : 'profile',
    // `readOnly` means "no enable/disable through the Connectors surface":
    // registered servers live for their plugin's lifetime.
    readOnly: source.configured === false,
    disabled: !enabled,
    enabled,
    toolCount,
    phase: state === 'disabled' ? '' : state,
  };
  if (!enabled) row.readOnlyReason = state === 'disabled' ? '已在组合中关闭' : '启动失败';
  if (typeof status.lastError === 'string' && status.lastError) row.note = status.lastError;
  return row;
}

/**
 * Read the error message off anything that was thrown.
 * @param {unknown} error
 * @returns {string}
 */
function errorMessage(error) {
  if (error && typeof error === 'object' && typeof error.message === 'string') return error.message;
  return String(error ?? 'unknown error');
}

export class AdminInventory {
  /**
   * @param {Object} options
   * @param {Object} options.ctx - Cordis host context
   * @param {Function} [options.getConfig] - Returns the resolved adapter config
   * @param {Object} [options.logger]
   */
  constructor({ ctx, getConfig, logger = console } = {}) {
    this.ctx = ctx;
    this.getConfig = typeof getConfig === 'function' ? getConfig : () => ({});
    this.logger = logger || console;
  }

  /**
   * Resolve a host service, tolerating both the `ctx.get(id)` accessor form and
   * plain property access.
   * @param {string} id
   * @returns {any}
   */
  service(id) {
    const ctx = this.ctx;
    if (!ctx) return undefined;
    try {
      if (typeof ctx.get === 'function') return ctx.get(id);
      return ctx[id];
    } catch {
      return undefined;
    }
  }

  /**
   * @returns {Object}
   */
  config() {
    try {
      const value = this.getConfig();
      return value && typeof value === 'object' ? value : {};
    } catch {
      return {};
    }
  }

  /** Force a re-read on the next list call (used by the refresh buttons). */
  invalidate() {
    /* No cached API state any more; kept for callers. */
  }

  // ---------------------------------------------------------------- skills --

  /**
   * Read the core skills snapshot, tolerating a missing or failing service.
   * @param {string} [cwd]
   * @returns {Promise<{ skills: Array<Object> } | null>}
   */
  async coreSkillsSnapshot(cwd) {
    const service = this.service('skills');
    if (!service || typeof service.snapshot !== 'function') return null;
    try {
      const result = await service.snapshot(cwd ? { cwd } : {});
      if (!result || !Array.isArray(result.skills)) return null;
      return { skills: result.skills.map((row) => normalizeSkill({ ...row, disabled: false })) };
    } catch (error) {
      this.logger.warn?.(`[AdminInventory] skills.snapshot() failed: ${errorMessage(error)}`);
      return null;
    }
  }

  /**
   * Skills overview via the official core skills service.
   * @param {{ cwd?: string }} [options]
   * @returns {Promise<{ available: boolean, source: 'core', skills: Array<Object>, note?: string }>}
   */
  async listSkills({ cwd } = {}) {
    const snapshot = await this.coreSkillsSnapshot(cwd);
    if (!snapshot) {
      return {
        available: false,
        source: 'core',
        skills: [],
        note: '核心技能服务不可用',
      };
    }
    return {
      available: true,
      source: 'core',
      skills: snapshot.skills,
      note: SKILL_READONLY_NOTE,
    };
  }

  /**
   * Enable or disable one skill. Official DSH exposes no such API; report it
   * clearly instead of pretending to toggle.
   * @param {string} name
   * @param {boolean} enabled
   * @returns {Promise<{ ok: boolean, error?: string }>}
   */
  async toggleSkill(name, enabled) {
    const skillName = String(name ?? '').trim();
    if (!skillName) return { ok: false, error: '技能名称不能为空' };
    if (typeof enabled !== 'boolean') return { ok: false, error: 'enabled 必须是布尔值' };
    return {
      ok: false,
      error: `DSH 未提供技能启停接口（技能由插件/文件提供），无法启停技能 "${skillName}"`,
    };
  }

  // ------------------------------------------------------------------- MCP --

  /**
   * Group MCP tool schemas by server name from the core tool registry. Used as a
   * read-only fallback when the manager is unavailable and to enrich tool lists.
   * @returns {Map<string, Array<{ name: string, description: string }>> | null}
   */
  mcpToolGroups() {
    const service = this.service('tools');
    if (!service || typeof service.schemas !== 'function') return null;
    let schemas;
    try {
      schemas = service.schemas();
    } catch (error) {
      this.logger.warn?.(`[AdminInventory] tools.schemas() failed: ${errorMessage(error)}`);
      return null;
    }
    if (!Array.isArray(schemas)) return null;

    const groups = new Map();
    for (const schema of schemas) {
      const fullName = String(schema?.name || '');
      const match = fullName.match(MCP_TOOL_PREFIX);
      if (!match) continue;
      const serverName = match[1];
      const prefix = `mcp__${serverName}__`;
      if (!groups.has(serverName)) groups.set(serverName, []);
      groups.get(serverName).push({
        name: fullName.slice(prefix.length),
        description: typeof schema?.description === 'string' ? schema.description : '',
      });
    }
    return groups;
  }

  /**
   * MCP servers overview, from the official manager.
   * @returns {Promise<{ available: boolean, source: 'mcp-manager'|'tools', servers: Array<Object>, note?: string }>}
   */
  async listMcpServers() {
    const mcpManager = this.service('mcpManager');
    if (mcpManager && typeof mcpManager.list === 'function') {
      try {
        const views = mcpManager.list();
        const servers = (Array.isArray(views) ? views : [])
          .map(normalizeMcpView)
          .filter((row) => row.serverName);
        return { available: true, source: 'mcp-manager', servers };
      } catch (error) {
        this.logger.warn?.(`[AdminInventory] mcpManager.list() failed: ${errorMessage(error)}`);
      }
    }

    const groups = this.mcpToolGroups();
    if (!groups) {
      return {
        available: false,
        source: 'tools',
        servers: [],
        note: '当前 DSH 未提供官方 MCP 管理器（ctx.mcpManager），核心工具服务也不可用',
      };
    }

    const servers = [...groups.entries()]
      .map(([serverName, tools]) => ({
        id: serverName,
        serverName,
        transport: '',
        level: 'tools',
        disabled: false,
        readOnly: true,
        enabled: true,
        toolCount: tools.length,
      }))
      .sort((a, b) => (a.serverName < b.serverName ? -1 : a.serverName > b.serverName ? 1 : 0));

    return {
      available: true,
      source: 'tools',
      servers,
      note: '当前 DSH 未提供官方 MCP 管理器；MCP 服务列表按已注册工具聚合（只读），无法启停或重启',
    };
  }

  /**
   * List the tools exposed by one MCP server (official probe, with a fallback to
   * the core tool registry).
   * @param {string} serverName
   * @returns {Promise<Array<{ name: string, description: string }>>}
   */
  async mcpTools(serverName) {
    const name = String(serverName ?? '').trim();
    if (!name) return [];

    const mcpManager = this.service('mcpManager');
    if (mcpManager && typeof mcpManager.probe === 'function') {
      try {
        const result = await mcpManager.probe(name, { timeoutMs: PROBE_TIMEOUT_MS });
        if (result && result.ok === true && Array.isArray(result.toolNames)) {
          return result.toolNames.map((toolName) => ({ name: String(toolName), description: '' }));
        }
      } catch (error) {
        this.logger.warn?.(`[AdminInventory] mcpManager.probe("${name}") failed: ${errorMessage(error)}`);
      }
    }

    const groups = this.mcpToolGroups();
    return groups?.get(name) ? groups.get(name).map((tool) => ({ ...tool })) : [];
  }

  /**
   * One-shot read of the official Connectors server list (the management
   * surface). Resolves the current revision needed by the mutation methods.
   * @param {number} [timeoutMs]
   * @returns {Promise<{ revision: string, servers: Array<Object> } | null>}
   */
  async readConnectorsSnapshot(timeoutMs = CONNECTORS_TIMEOUT_MS) {
    const connectors = this.service('connectors');
    if (!connectors || typeof connectors.watchServers !== 'function') return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      for await (const frame of connectors.watchServers(controller.signal)) {
        if (!frame || frame.available === false) return null;
        return { revision: String(frame.revision ?? ''), servers: Array.isArray(frame.servers) ? frame.servers : [] };
      }
    } catch (error) {
      if (error?.name !== 'AbortError') {
        this.logger.warn?.(`[AdminInventory] connectors.watchServers() failed: ${errorMessage(error)}`);
      }
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    return null;
  }

  /**
   * Enable or disable one MCP server through the official Connectors surface.
   * @param {string} id
   * @param {boolean} enabled
   * @returns {Promise<{ ok: boolean, error?: string }>}
   */
  async setMcpEnabled(id, enabled) {
    const entryId = String(id ?? '').trim();
    if (!entryId) return { ok: false, error: 'MCP 服务 ID 不能为空' };
    if (typeof enabled !== 'boolean') return { ok: false, error: 'enabled 必须是布尔值' };

    const connectors = this.service('connectors');
    if (!connectors || typeof connectors.setServerEnabled !== 'function') {
      return {
        ok: false,
        error: `当前 DSH 未提供官方 MCP 启停接口，无法修改 MCP 服务 "${entryId}"；请在 DSH「设置 → 连接器」中开关`,
      };
    }

    const snapshot = await this.readConnectorsSnapshot();
    if (!snapshot) {
      return { ok: false, error: '读取官方 MCP 服务列表失败（连接器不可用或超时）' };
    }
    const row = snapshot.servers.find((server) => server?.id === entryId || server?.name === entryId);
    if (!row) {
      return {
        ok: false,
        error: `未在连接器中找到 MCP 服务 "${entryId}"（可能为插件注册的服务或缺少配置行），请在 DSH「设置 → 连接器」中管理`,
      };
    }
    try {
      await connectors.setServerEnabled(row.id, enabled, snapshot.revision);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: `MCP 服务 "${entryId}" 启停失败：${errorMessage(error)}` };
    }
  }

  /**
   * Restart one MCP server through the official manager.
   * @param {string} id
   * @returns {Promise<{ ok: boolean, error?: string }>}
   */
  async restartMcp(id) {
    const entryId = String(id ?? '').trim();
    if (!entryId) return { ok: false, error: 'MCP 服务 ID 不能为空' };

    const mcpManager = this.service('mcpManager');
    if (!mcpManager || typeof mcpManager.restart !== 'function') {
      return { ok: false, error: '当前 DSH 未提供官方 MCP 管理器，无法重启 MCP 服务' };
    }
    try {
      await mcpManager.restart(entryId);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: `MCP 服务 "${entryId}" 重启失败：${errorMessage(error)}` };
    }
  }
}
