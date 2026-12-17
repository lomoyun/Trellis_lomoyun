import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { entries, filePath, hash, json, readText, safeName, withLock, writeAtomic } from "./files.js";
import { contextView, type ContextView, LiteError, object, requiredText, type Actor, type Task, type Session } from "./model.js";
import { changesFor, transact } from "./transactions.js";
import { assertRevision, readTask, taskFiles } from "./tasks.js";

export function sessionPath(id: string): string {
  return `.pinni/.local/sessions/${safeName(id)}.json`;
}

export function readSession(root: string, id: string): Session {
  const raw = readText(root, sessionPath(id));
  if (raw === null) throw new LiteError("SESSION_NOT_FOUND", "Create a local session on this device first");
  const value = object(JSON.parse(raw));
  const actor = object(value.actor);
  if (value.schemaVersion !== 1 || value.id !== id) throw new LiteError("INVALID_SESSION", "Invalid session record");
  requiredText(actor.human, "human");
  requiredText(actor.platform, "platform");
  if (value.task !== undefined) safeName(requiredText(value.task, "task"));
  if (value.view !== undefined) contextView(value.view);
  if (value.updatedAt !== undefined) requiredText(value.updatedAt, "updatedAt");
  return value as unknown as Session;
}

export function createSession(root: string, actor: Actor, nativeId?: string, view: ContextView = "execute"): Session {
  requiredText(actor.human, "human");
  requiredText(actor.platform, "platform");
  return withLock(root, "project", () => {
    const session: Session = { schemaVersion: 1, id: randomUUID(), actor, view: contextView(view), updatedAt: new Date().toISOString() };
    writeAtomic(root, sessionPath(session.id), json(session));
    if (nativeId) writeAtomic(root, nativePath(actor.platform, nativeId), json({ session: session.id }));
    return session;
  });
}

function nativePath(platform: string, nativeId: string): string {
  return `.pinni/.local/native/${hash(`${platform}:${nativeId}`)}.json`;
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
    session.updatedAt = new Date().toISOString();
    writeAtomic(root, sessionPath(session.id), json(session));
    return session;
  });
}

export function listSessions(root: string): Session[] {
  return entries(root, ".pinni/.local/sessions")
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => {
      const session = readSession(root, entry.name.slice(0, -5));
      return { ...session, view: session.view ?? "execute",
        updatedAt: session.updatedAt ?? fs.statSync(filePath(root, sessionPath(session.id))).mtime.toISOString() };
    });
}

interface SessionOptions { explicitSession?: string; platform?: string; nativeId?: string }

export function selectedSession(root: string, options: SessionOptions): Session | undefined {
  const id = options.explicitSession ?? process.env.PINNI_SESSION;
  if (id) return readSession(root, id);
  if (options.nativeId) return nativeSession(root, options.platform ?? "generic", options.nativeId);
}

export function resolveTaskSession(root: string, options: SessionOptions & { taskId: string }): { session: Session; autoResolved: boolean } {
  const selected = selectedSession(root, options);
  if (selected) return { session: selected, autoResolved: false };
  const matches = listSessions(root).filter((item) => item.task === options.taskId);
  if (!matches.length) throw new LiteError("SESSION_REQUIRED", `请先运行 pinni task start ${options.taskId} --expect <revision>`);
  if (matches.length > 1) {
    const candidates = matches.map((item) => item.id);
    throw new LiteError("SESSION_AMBIGUOUS", `同一任务有多个会话，请用 --session 指定：${candidates.join(", ")}`, { candidates });
  }
  return { session: matches[0], autoResolved: true };
}

/** 先检查版本，再在同一个事务里启动任务并绑定窗口。 */
export function startTaskSession(root: string, id: string, options: SessionOptions & { expectedRevision: string; actor: Actor }): { task: Task; session: Session } {
  return withLock(root, "project", () => {
    const task = readTask(root, id);
    assertRevision(task, options.expectedRevision);
    const now = new Date().toISOString();
    const selected = selectedSession(root, options);
    const session: Session = selected ?? {
      schemaVersion: 1, id: randomUUID(), actor: options.actor, view: "execute",
    };
    requiredText(session.actor.human, "human");
    requiredText(session.actor.platform, "platform");
    session.task = id;
    session.updatedAt = now;
    task.meta.status = "doing";
    task.meta.updatedAt = now;
    const desired = { ...taskFiles(task), [sessionPath(session.id)]: json(session) };
    if (!selected && options.nativeId) desired[nativePath(session.actor.platform, options.nativeId)] = json({ session: session.id });
    transact(root, changesFor(root, desired));
    return { task: readTask(root, id), session };
  });
}
