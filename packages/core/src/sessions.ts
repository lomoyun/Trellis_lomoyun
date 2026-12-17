import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { entries, filePath, hash, json, readText, safeName, withLock, writeAtomic } from "./files.js";
import { contextView, type ContextView, LiteError, object, requiredText, resolveContextView, type Actor, type Task, type Session } from "./model.js";
import { changesFor, transact } from "./transactions.js";
import { assertRevision, assertTaskBrief, prepareNewTask, readTask, readTaskDirectory, TASK_ROOT, taskFiles, type NewTask } from "./tasks.js";

export function sessionPath(id: string): string {
  return `.pinni/.local/sessions/${safeName(id)}.json`;
}

export function readSession(root: string, id: string): Session {
  const raw = readText(root, sessionPath(id));
  if (raw === null) throw new LiteError("SESSION_NOT_FOUND", "Create a local session on this device first");
  let value;
  try { value = object(JSON.parse(raw)); }
  catch { throw new LiteError("INVALID_SESSION", `会话记录无法解析：${sessionPath(id)}`); }
  const actor = object(value.actor);
  if (value.schemaVersion !== 1 || value.id !== id) throw new LiteError("INVALID_SESSION", "Invalid session record");
  requiredText(actor.human, "human");
  requiredText(actor.platform, "platform");
  if (value.task !== undefined) safeName(requiredText(value.task, "task"));
  if (value.view !== undefined) contextView(value.view);
  if (value.updatedAt !== undefined && !Number.isFinite(Date.parse(requiredText(value.updatedAt, "updatedAt")))) {
    throw new LiteError("INVALID_SESSION", "无效的会话更新时间");
  }
  return value as unknown as Session;
}

export function createSession(root: string, actor: Actor, nativeId?: string, view: ContextView = "execute"): Session {
  requiredText(actor.human, "human");
  requiredText(actor.platform, "platform");
  if (nativeId !== undefined) requiredText(nativeId, "nativeId");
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
  const session = readSession(root, requiredText(object(JSON.parse(raw)).session, "session"));
  if (session.actor.platform !== platform) throw new LiteError("SESSION_MISMATCH", "会话与宿主平台不匹配");
  return session;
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

/** 只有诊断调用传入 warnings；身份推断和提交授权不得跳过损坏的绑定。 */
export function listSessions(root: string, warnings?: string[]): Session[] {
  const sessions: (Session & { updatedAt: string })[] = [];
  for (const entry of entries(root, ".pinni/.local/sessions")) {
    if (!entry.name.endsWith(".json")) continue;
    try {
      const session = readSession(root, entry.name.slice(0, -5));
      const updatedAt = session.updatedAt ?? fs.statSync(filePath(root, sessionPath(session.id))).mtime.toISOString();
      sessions.push({ ...session, view: session.view ?? "execute", updatedAt });
    } catch (error) {
      if (!warnings) throw error;
      warnings.push(`无法读取会话 ${entry.name}：${String(error)}`);
    }
  }
  return sessions.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.id.localeCompare(b.id));
}

interface SessionOptions { explicitSession?: string; platform?: string; nativeId?: string }
type SelectedSource = "explicit" | "native";

function selectedSource(options: SessionOptions): SelectedSource {
  return (options.explicitSession ?? process.env.PINNI_SESSION) !== undefined ? "explicit" : "native";
}

export function selectedSession(root: string, options: SessionOptions): Session | undefined {
  const id = options.explicitSession ?? process.env.PINNI_SESSION;
  if (id !== undefined) return readSession(root, requiredText(id, "session"));
  if (options.nativeId !== undefined) return nativeSession(root, options.platform ?? "generic", requiredText(options.nativeId, "nativeId"));
}

export function resolveTaskSession(root: string, options: SessionOptions & { taskId: string }): { session: Session; autoResolved: boolean; sessionSource: SelectedSource | "task-bound" } {
  const selected = selectedSession(root, options);
  if (selected) return { session: selected, autoResolved: false, sessionSource: selectedSource(options) };
  if (options.nativeId) throw new LiteError("SESSION_REQUIRED", "此宿主窗口尚未绑定，请先启动任务或指定 --session");
  const matches = listSessions(root).filter((item) => item.task === options.taskId);
  if (!matches.length) throw new LiteError("SESSION_REQUIRED", `请先运行 pinni task start ${options.taskId} --expect <revision>`);
  if (matches.length > 1) {
    const candidates = matches.map((item) => item.id);
    throw new LiteError("SESSION_AMBIGUOUS", `同一任务有多个会话，请用 --session 指定：${candidates.join(", ")}`, { candidates });
  }
  return { session: matches[0], autoResolved: true, sessionSource: "task-bound" };
}

interface StartedTask { task: Task; session: Session; sessionSource: SelectedSource | "new"; view: ContextView }

/** 调用方持有项目锁。任务、会话和新窗口映射只写一次事务。 */
function persistStart(root: string, task: Pick<Task, "format" | "meta" | "prd" | "plan" | "directory">, selected: Session | undefined,
  options: SessionOptions & { actor: Actor; view?: ContextView }): StartedTask {
  const session: Session = selected ?? {
    schemaVersion: 1, id: randomUUID(), actor: options.actor, view: "execute",
  };
  requiredText(session.actor.human, "human");
  requiredText(session.actor.platform, "platform");
  const view = resolveContextView(session, options.view);
  if (options.view !== undefined) session.view = view;
  session.task = task.meta.id;
  session.updatedAt = new Date().toISOString();
  task.meta.status = "doing";
  task.meta.updatedAt = session.updatedAt;
  const desired = { ...taskFiles(task), [sessionPath(session.id)]: json(session) };
  if (!selected && options.nativeId) desired[nativePath(session.actor.platform, options.nativeId)] = json({ session: session.id });
  transact(root, changesFor(root, desired));
  return { task: readTask(root, task.meta.id), session, sessionSource: selected ? selectedSource(options) : "new", view };
}

function assertReusableBinding(root: string, taskId: string): void {
  let previous: Task;
  try {
    try { previous = readTask(root, taskId); }
    catch (error) {
      if (!(error instanceof LiteError) || error.code !== "NOT_FOUND") throw error;
      previous = readTaskDirectory(root, `${TASK_ROOT}/archive/${safeName(taskId)}`);
    }
    // 普通读取兼容缺失的 Standard 正文；自动换绑必须确认原任务完整。
    if (previous.format === "standard") {
      const names = entries(root, previous.directory).map((entry) => entry.name);
      if (!names.includes("prd.md") || !names.includes("plan.md")) throw new LiteError("INVALID_TASK", "缺少 prd.md 或 plan.md");
    }
  } catch (error) {
    const reason = error instanceof LiteError ? error.code : "无法读取";
    throw new LiteError("INVALID_TASK", `请先检查并恢复此会话绑定的任务 ${taskId}（${reason}）`, { taskId });
  }
  if (previous.meta.status !== "done" && previous.meta.status !== "cancelled") {
    throw new LiteError("SESSION_BUSY", `此会话已绑定未结束的任务 ${taskId}。请先处理原任务，另开会话，或分步创建后用 task start 主动切换。`, { taskId });
  }
}

/** 先检查版本，再在同一个事务里启动任务并绑定窗口。 */
export function startTaskSession(root: string, id: string, options: SessionOptions & { expectedRevision: string; actor: Actor; view?: ContextView }): StartedTask {
  return withLock(root, "project", () => {
    const task = readTask(root, id);
    assertRevision(task, options.expectedRevision);
    return persistStart(root, task, selectedSession(root, options), options);
  });
}

/** 在同一个锁和事务内建任务、置为 doing 并绑定本机会话，避免中途失败留下孤儿任务。 */
export function createAndStartTaskSession(root: string, options: NewTask & SessionOptions & { actorInfo: Actor; actorOverride?: string; view?: ContextView }): StartedTask {
  assertTaskBrief(options);
  return withLock(root, "project", () => {
    const selected = selectedSession(root, options);
    if (selected?.task) assertReusableBinding(root, selected.task);
    const sessionActor = selected?.actor ?? options.actorInfo;
    requiredText(sessionActor.human, "human");
    requiredText(sessionActor.platform, "platform");
    resolveContextView(selected, options.view);
    const creator = options.actorOverride !== undefined
      ? requiredText(options.actorOverride, "actor")
      : (selected?.actor.human ?? requiredText(options.actor, "actor"));
    const { data } = prepareNewTask(root, { ...options, actor: creator }, "doing");
    return persistStart(root, data, selected, { ...options, actor: options.actorInfo });
  });
}
