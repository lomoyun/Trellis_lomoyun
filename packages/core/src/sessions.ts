import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { PINNI_DIR, entries, filePath, hash, json, readText, safeName, withLock, writeAtomic } from "./files.js";
import { PinniError, contextView, object, requiredText, type Actor, type ContextView, type Session } from "./model.js";
import { readTask } from "./tasks.js";

const SESSION_DIR = `${PINNI_DIR}/.local/sessions`;

export interface SessionRecord {
  session: Session;
  updatedAt: string;
}

export interface ResolvedSession {
  session: Session;
  source: "explicit" | "native" | "task-bound";
}

export function sessionPath(id: string): string {
  return `${SESSION_DIR}/${safeName(id)}.json`;
}

export function readSession(root: string, id: string): Session {
  const raw = readText(root, sessionPath(id));
  if (raw === null) throw new PinniError("SESSION_NOT_FOUND", "Create a local session on this device first");
  const value = object(JSON.parse(raw));
  const actor = object(value.actor);
  if (value.schemaVersion !== 1 || value.id !== id) throw new PinniError("INVALID_SESSION", "Invalid session record");
  requiredText(actor.human, "human");
  requiredText(actor.platform, "platform");
  if (value.task !== undefined) safeName(requiredText(value.task, "task"));
  if (value.view !== undefined) contextView(value.view);
  return value as unknown as Session;
}

export function listSessions(root: string): { sessions: SessionRecord[]; warnings: string[] } {
  const sessions: SessionRecord[] = [];
  const warnings: string[] = [];
  for (const entry of entries(root, SESSION_DIR)) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const id = entry.name.slice(0, -".json".length);
    try {
      const session = readSession(root, id);
      const stat = fs.statSync(filePath(root, `${SESSION_DIR}/${entry.name}`));
      sessions.push({ session, updatedAt: stat.mtime.toISOString() });
    } catch (error) {
      warnings.push(`${entry.name}: ${String(error)}`);
    }
  }
  sessions.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return { sessions, warnings };
}

export function createSession(
  root: string,
  actor: Actor,
  options?: string | { nativeId?: string; view?: ContextView },
): Session {
  requiredText(actor.human, "human");
  requiredText(actor.platform, "platform");
  const opts = typeof options === "string" ? { nativeId: options } : (options ?? {});
  if (opts.view !== undefined) contextView(opts.view);
  return withLock(root, "project", () => {
    const session: Session = {
      schemaVersion: 1,
      id: randomUUID(),
      actor,
      ...(opts.view === undefined ? {} : { view: opts.view }),
    };
    writeAtomic(root, sessionPath(session.id), json(session));
    if (opts.nativeId) writeAtomic(root, nativePath(actor.platform, opts.nativeId), json({ session: session.id }));
    return session;
  });
}

function nativePath(platform: string, nativeId: string): string {
  return `${PINNI_DIR}/.local/native/${hash(`${platform}:${nativeId}`)}.json`;
}

export function nativeSession(root: string, platform: string, nativeId: string): Session | undefined {
  const raw = readText(root, nativePath(platform, nativeId));
  if (raw === null) return undefined;
  return readSession(root, requiredText(object(JSON.parse(raw)).session, "session"));
}

export function bindSession(root: string, sessionId: string, task: string): Session {
  return withLock(root, "project", () => {
    readTask(root, task);
    const session = readSession(root, sessionId);
    session.task = task;
    writeAtomic(root, sessionPath(session.id), json(session));
    return session;
  });
}

/**
 * 安全解析任务写操作会话：
 * 1) 显式 --session / PINNI_SESSION；
 * 2) 已验证的宿主原生会话映射；
 * 3) 仅当本机恰好只有 1 个会话绑定在目标 taskId 上时自动续用；
 *    绝不按“全机仅有一个历史会话”跨任务借用身份。
 */
export function resolveTaskSession(
  root: string,
  options: { explicitSession?: string; platform?: string; nativeId?: string; taskId: string },
): ResolvedSession {
  if (options.explicitSession) {
    return { session: readSession(root, options.explicitSession), source: "explicit" };
  }
  if (options.platform && options.nativeId) {
    const mapped = nativeSession(root, options.platform, options.nativeId);
    if (mapped) return { session: mapped, source: "native" };
  }
  const bound = listSessions(root).sessions.filter((item) => item.session.task === options.taskId);
  if (bound.length === 1) return { session: bound[0].session, source: "task-bound" };
  if (bound.length > 1) {
    const ids = bound.map((item) => item.session.id).join(", ");
    throw new PinniError(
      "SESSION_AMBIGUOUS",
      `Multiple local sessions are bound to task '${options.taskId}' (${ids}); pass --session explicitly`,
    );
  }
  throw new PinniError(
    "SESSION_REQUIRED",
    `No local session bound to task '${options.taskId}'; run 'pinni task start ${options.taskId} --expect <revision>' or pass --session`,
  );
}
