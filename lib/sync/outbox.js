import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export class OutboxStore {
  constructor({ filePath, logger = null, now = () => Date.now(), max = 200 } = {}) {
    this.filePath = filePath;
    this.logger = logger;
    this.now = now;
    this.max = Math.max(1, Number(max) || 200);
    this.items = [];
  }

  load() {
    if (!this.filePath || !existsSync(this.filePath)) return { ok: true, count: 0 };
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8'));
      const list = Array.isArray(raw?.items) ? raw.items : [];
      this.items = list
        .filter((item) => item && typeof item.markdown === 'string' && item.markdown)
        .map((item) => ({
          id: String(item.id || randomUUID()),
          kind: String(item.kind || 'notice'),
          markdown: String(item.markdown),
          msgId: item.msgId ? String(item.msgId) : undefined,
          at: Number(item.at) || 0,
          attempts: Number(item.attempts) || 0,
        }))
        .slice(-this.max);
      return { ok: true, count: this.items.length };
    } catch (err) {
      this.logger?.warn?.(`[OutboxStore] 无法读取（${this.filePath}）：${err?.message ?? err}`);
      this.items = [];
      return { ok: false, count: 0, reason: err?.message ?? String(err) };
    }
  }

  save() {
    if (!this.filePath) return false;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const payload = { version: 1, updatedAt: this.now(), items: this.items };
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      renameSync(tmp, this.filePath);
      return true;
    } catch (err) {
      this.logger?.warn?.(`[OutboxStore] 写入失败：${err?.message ?? err}`);
      return false;
    }
  }

  add({ kind = 'notice', markdown, msgId } = {}) {
    if (!markdown) return null;
    const item = {
      id: randomUUID(),
      kind: String(kind),
      markdown: String(markdown),
      ...(msgId ? { msgId: String(msgId) } : {}),
      at: this.now(),
      attempts: 0,
    };
    this.items.push(item);
    if (this.items.length > this.max) {
      this.items.splice(0, this.items.length - this.max);
    }
    this.save();
    return { ...item };
  }

  list() {
    return this.items.map((item) => ({ ...item }));
  }

  remove(id) {
    const before = this.items.length;
    this.items = this.items.filter((item) => item.id !== id);
    if (this.items.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  markAttempt(id) {
    const item = this.items.find((entry) => entry.id === id);
    if (!item) return false;
    item.attempts += 1;
    this.save();
    return true;
  }

  get size() {
    return this.items.length;
  }
}
