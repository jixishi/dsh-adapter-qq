/**
 * Path containment helpers.
 *
 * QQ is a remote, potentially prompt-injected channel. Commands/tools must not
 * be able to read and exfiltrate arbitrary host files (SSH keys, credentials).
 * These helpers resolve a user/agent-supplied path and only accept it when it
 * stays inside an allowed root: the session working directory, the DSH home
 * directory (render output, storages) or the OS temp directory.
 */

import { resolve, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/** DSH home directory for this process. */
export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh');
}

/** Compare case-insensitively on Windows (paths there are case-insensitive). */
function norm(value) {
  return process.platform === 'win32' ? String(value).toLowerCase() : String(value);
}

/** True when `target` equals a root or sits below it. */
export function isWithin(root, target) {
  if (!root || !target) return false;
  const r = norm(resolve(root));
  const t = norm(resolve(target));
  if (t === r) return true;
  const prefix = r.endsWith(sep) ? r : r + sep;
  return t.startsWith(prefix);
}

/**
 * Resolve `rawPath` against `cwd` and return the absolute path only when it is
 * inside one of the allowed roots; otherwise return `null`.
 *
 * @param {string} rawPath - user/agent supplied path (relative or absolute)
 * @param {Object} [options]
 * @param {string} [options.cwd] - base for a relative path (defaults to process.cwd())
 * @param {string[]} [options.extraRoots] - additional allowed roots
 * @returns {string|null} the resolved absolute path, or null when not allowed
 */
export function resolveAllowedPath(rawPath, { cwd, extraRoots = [] } = {}) {
  const raw = String(rawPath ?? '').trim();
  if (!raw) return null;
  const base = typeof cwd === 'string' && cwd.trim() ? cwd : process.cwd();
  let target;
  try {
    target = resolve(base, raw);
  } catch {
    return null;
  }
  const roots = [base, dshHome(), tmpdir(), ...(Array.isArray(extraRoots) ? extraRoots : [])].filter(
    (root) => typeof root === 'string' && root.trim() !== ''
  );
  for (const root of roots) {
    if (isWithin(root, target)) return target;
  }
  return null;
}
