import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { archiveTask, bindSession, cancelTask, checkpoint, context, createAndStartTaskSession, createSession, createTask, expandTask, hash, listSessions, listTasks, readSession, readTask, readText, readTrace, recover, resolveTaskSession, sessionPath, startTaskSession, updateTask, writeAtomic, type CheckpointInput } from "../src/index.js";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-core-")); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

describe("task storage", () => {
  it("round trips Unicode PRD, stable steps and extension fields in both formats", () => {
    for (const format of ["quick", "standard"] as const) {
      const task = createTask(root, { title: "跨设备需求", actor: "张三", format, prd: "## Acceptance\n- 保留证据\n", plan: "- [ ] S42: 可追溯\n" });
      const updated = updateTask(root, task.meta.id, { expectedRevision: task.revision, metadata: { custom: { issue: 42 } } });
      expect(updated.prd).toBe(task.prd);
      expect(updated.plan).toBe(task.plan);
      expect(updated.meta.custom).toEqual({ issue: 42 });
    }
  });
  it("rejects stale writes and preserves manual edits", () => {
    const task = createTask(root, { title: "A", actor: "alice" });
    writeAtomic(root, `${task.directory}/task.md`, Object.values(task.files)[0] + "\nmanual\n");
    expect(() => updateTask(root, task.meta.id, { expectedRevision: task.revision, plan: "overwrite" })).toThrow("任务已更新");
    expect(readTask(root, task.meta.id).plan).toContain("manual");
  });
  it("expands explicitly without losing attachments or trace identity", () => {
    const task = createTask(root, { id: "one", title: "A", actor: "alice" });
    writeAtomic(root, `${task.directory}/research/design.md`, "keep");
    const expanded = expandTask(root, "one", task.revision);
    expect(expanded.meta.id).toBe("one");
    expect(expanded.format).toBe("standard");
    expect(expanded.prd).toBe(task.prd);
    expect(readText(root, `${task.directory}/task.md`)).toBeNull();
    expect(readText(root, `${task.directory}/research/design.md`)).toBe("keep");
    expect(expandTask(root, "one", expanded.revision)).toEqual(expanded);
  });
  it("refuses expansion over pre-existing plan", () => {
    const task = createTask(root, { title: "A", actor: "alice" });
    writeAtomic(root, `${task.directory}/plan.md`, "custom");
    expect(() => expandTask(root, task.meta.id, task.revision)).toThrow("overwrite");
    expect(readText(root, `${task.directory}/plan.md`)).toBe("custom");
  });
  it.each(["../escape", "C:\\escape", "CON", "name.", "a/b"])("rejects unsafe task ID %s", (id) => {
    expect(() => createTask(root, { id, title: "A", actor: "alice" })).toThrow();
  });
  it("normalizes LF revisions", () => { expect(hash("a\r\nb")).toBe(hash("a\nb")); });
});

describe("trace and context", () => {
  function fixture(): { id: string; revision: string; session: ReturnType<typeof bindSession>; input: CheckpointInput } {
    const task = createTask(root, { title: "Trace", actor: "alice" });
    const session = bindSession(root, createSession(root, { human: "alice", platform: "codex" }).id, task.meta.id);
    return { id: task.meta.id, revision: task.revision, session, input: { schemaVersion: 1, key: "checkpoint-1", type: "checkpoint", summary: "Milestone", expectedRevision: task.revision } };
  }
  it("retries idempotently and rejects reuse for another payload", () => {
    const f = fixture();
    const first = checkpoint(root, f.id, f);
    expect(checkpoint(root, f.id, f)).toEqual(first);
    expect(readTrace(root, f.id)).toHaveLength(1);
    expect(() => checkpoint(root, f.id, { ...f, input: { ...f.input, summary: "different" } })).toThrow("different request");
  });
  it("finish is separate from verification and preserves its checkpoint on retry", () => {
    const f = fixture();
    f.input.type = "done";
    const event = checkpoint(root, f.id, f);
    expect(readTask(root, f.id).meta.status).toBe("done");
    expect(event.evidence).toBeUndefined();
    expect(checkpoint(root, f.id, f)).toEqual(event);
  });
  it("uses independent trace files and never guesses a task", () => {
    const f = fixture();
    checkpoint(root, f.id, f);
    const second = bindSession(root, createSession(root, { human: "bob", platform: "claude" }).id, f.id);
    checkpoint(root, f.id, { session: second, input: { ...f.input, key: "second" } });
    expect(readTrace(root, f.id).map((event) => event.seq)).toEqual([1, 1]);
    expect(context(root).task).toBeUndefined();
    expect(context(root).candidates).toHaveLength(1);
    expect(context(root, { session: f.session }).task?.id).toBe(f.id);
  });
  it("reports whole-document omissions instead of silently truncating acceptance", () => {
    const task = createTask(root, { title: "Large", actor: "alice", prd: "验收".repeat(10000) });
    const result = context(root, { id: task.meta.id, budget: 1024 });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(1024);
    expect(result.sections[0].omitted).toContain("acceptance");
    expect(result.sections[0].content).toBeUndefined();
  });
});

describe("recovery", () => {
  it("recovers an interrupted expansion and refuses rollback after later edits", () => {
    const task = createTask(root, { title: "A", actor: "alice" });
    const original = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to).endsWith("plan.md")) throw new Error("simulated crash");
      original(from, to);
    });
    expect(() => expandTask(root, task.meta.id, task.revision)).toThrow("simulated crash");
    vi.restoreAllMocks();
    const directory = path.join(root, ".pinni/.local/transactions");
    const pending = fs.readdirSync(directory).map((name) => JSON.parse(fs.readFileSync(path.join(directory, name), "utf8"))).find((tx) => tx.state === "pending");
    expect(pending).toBeDefined();
    recover(root, pending.id);
    expect(readTask(root, task.meta.id).format).toBe("standard");
    writeAtomic(root, `${task.directory}/plan.md`, "later edit");
    expect(() => recover(root, pending.id, true)).toThrow("Changed since planning");
    expect(readText(root, `${task.directory}/plan.md`)).toBe("later edit");
  });
});

it("reads the old separator and writes the new separator only on an update", () => {
  const task = createTask(root, { id: "old", title: "Old", actor: "alice", plan: "SECRET" });
  const key = `${task.directory}/task.md`;
  writeAtomic(root, key, task.files[key].replace("pinni:plan", "tll:plan"));
  const previous = readTask(root, "old");
  expect(previous.plan).toBe("SECRET");
  expect(JSON.stringify(context(root, { id: "old", view: "verify" }))).not.toContain("SECRET");
  const updated = updateTask(root, "old", { expectedRevision: previous.revision, prd: "new" });
  expect(updated.files[key]).toContain("<!-- pinni:plan -->");
});

it("only infers sessions of the requested task, after explicit and native identities", () => {
  const actor = { human: "a", platform: "codex" };
  const task = createTask(root, { id: "one", actor: "a", title: "one" });
  expect(() => startTaskSession(root, "one", { actor, expectedRevision: "stale" })).toThrow();
  expect(listSessions(root)).toHaveLength(0);
  const first = startTaskSession(root, "one", { actor, expectedRevision: task.revision, nativeId: "window" });
  expect(resolveTaskSession(root, { taskId: "one" })).toMatchObject({ autoResolved: true, session: first.session });
  for (const identity of [{ nativeId: "" }, { nativeId: " " }, { explicitSession: "" }, { explicitSession: " " }]) {
    expect(() => resolveTaskSession(root, { ...identity, taskId: "one" })).toThrow(/nonempty/);
    expect(() => startTaskSession(root, "one", { ...identity, actor, expectedRevision: first.task.revision })).toThrow(/nonempty/);
  }
  expect(() => createSession(root, actor, "")).toThrow(/nonempty/);
  expect(() => resolveTaskSession(root, { taskId: "one", nativeId: "fresh", platform: "codex" })).toThrow(/宿主窗口/);
  expect(listSessions(root)).toHaveLength(1);
  expect(() => resolveTaskSession(root, { taskId: "other" })).toThrow(/task start other/);
  const second = startTaskSession(root, "one", { actor, expectedRevision: first.task.revision });
  expect(second.session.id).not.toBe(first.session.id);
  expect(() => resolveTaskSession(root, { taskId: "one" })).toThrow(first.session.id);
  const mapping = { taskId: "one", nativeId: "window", platform: "codex" };
  expect(first.sessionSource).toBe("new");
  expect(resolveTaskSession(root, mapping)).toEqual({ session: first.session, autoResolved: false, sessionSource: "native" });
  expect(resolveTaskSession(root, { ...mapping, explicitSession: second.session.id }).session).toEqual(second.session);
});

it("sorts diagnostic sessions without hiding damaged bindings from writers", () => {
  const actor = { human: "a", platform: "codex" };
  const task = createTask(root, { id: "one", actor: "a", title: "one" });
  const first = startTaskSession(root, "one", { actor, expectedRevision: task.revision });
  const second = createSession(root, actor);
  const dir = ".pinni/.local/sessions";
  writeAtomic(root, `${dir}/${second.id}.json`, JSON.stringify({ ...second, updatedAt: "2020-01-01T00:00:00Z" }));
  writeAtomic(root, `${dir}/invalid.json`, "{");
  const warnings: string[] = [];
  expect(listSessions(root, warnings).map((s) => s.id)).toEqual([first.session.id, second.id]);
  expect(warnings[0]).toContain("invalid.json");
  expect(() => listSessions(root)).toThrow(/invalid.json/);
  expect(() => resolveTaskSession(root, { taskId: "one" })).toThrow(/invalid.json/);
  expect(resolveTaskSession(root, { taskId: "one", explicitSession: first.session.id }).sessionSource).toBe("explicit");
});

it("atomically creates and starts a task without leaving orphan tasks on invalid brief, view, separator or session", () => {
  const actorInfo = { human: "alice", platform: "codex" };
  expect(() => createAndStartTaskSession(root, {
    id: "empty-prd", title: "Empty", actor: "alice", actorInfo,
  })).toThrow(/非空的任务正文/);
  expect(() => createAndStartTaskSession(root, {
    id: "bad-sep", title: "Sep", actor: "alice", actorInfo, prd: "目标\n<!-- pinni:plan -->\n越界",
  })).toThrow(/Quick 计划分隔符/);
  expect(() => createAndStartTaskSession(root, {
    id: "orphan", title: "Orphan", actor: "alice", actorInfo, prd: "目标", view: "invalid" as unknown as "execute",
  })).toThrow(/execute/);
  expect(fs.existsSync(path.join(root, ".pinni/tasks/orphan"))).toBe(false);
  expect(() => createAndStartTaskSession(root, {
    id: "orphan2", title: "Orphan2", actor: "alice", actorInfo, prd: "目标", explicitSession: "missing-session",
  })).toThrow(/Create a local session/);
  expect(fs.existsSync(path.join(root, ".pinni/tasks/orphan2"))).toBe(false);

  // createTask 和 updateTask 同样拦截 Quick 分隔符，Standard 格式允许
  expect(() => createTask(root, { id: "q-sep", title: "Q", actor: "alice", prd: "<!-- tll:plan -->" })).toThrow(/Quick 计划分隔符/);
  const std = createTask(root, { id: "s-sep", title: "S", actor: "alice", format: "standard", prd: "<!-- pinni:plan -->" });
  expect(std.prd).toBe("<!-- pinni:plan -->");
  const started = createAndStartTaskSession(root, {
    id: "one-step", title: "One Step", actor: "alice", actorInfo,
    prd: "## 验收标准\n- 一步到位\n", plan: "- [ ] S1: 做完\n",
  });
  expect(started.task.meta.status).toBe("doing");
  expect(started.session.task).toBe("one-step");
  expect(started.sessionSource).toBe("new");
  expect(readTask(root, "one-step").prd).toContain("一步到位");
  expect(() => updateTask(root, "one-step", { expectedRevision: started.task.revision, prd: "正文\n<!-- pinni:plan -->" })).toThrow(/Quick 计划分隔符/);

  // 活动会话不允许静默换绑（SESSION_BUSY）
  expect(() => createAndStartTaskSession(root, {
    id: "blocked-switch", title: "Blocked", actor: "alice", actorInfo,
    prd: "新目标", explicitSession: started.session.id,
  })).toThrow(/未结束的任务 one-step/);
  expect(fs.existsSync(path.join(root, ".pinni/tasks/blocked-switch"))).toBe(false);

  // 原任务取消后允许换绑，且 actorOverride 仅改变新任务 creator 而不改 session.actor
  cancelTask(root, "one-step", { expectedRevision: started.task.revision, reason: "取消" });
  const reused = createAndStartTaskSession(root, {
    id: "after-cancel", title: "After Cancel", actor: "alice", actorOverride: "Carol", actorInfo,
    prd: "后续任务", explicitSession: started.session.id,
  });
  expect(reused.sessionSource).toBe("explicit");
  expect(reused.session.actor).toEqual(actorInfo);
  expect(reused.task.meta.creator).toBe("Carol");

  // 绑定指向丢失或损坏任务时报错
  const orphanSession = createSession(root, actorInfo);
  writeAtomic(root, sessionPath(orphanSession.id), JSON.stringify({ ...orphanSession, task: "ghost" }));
  expect(() => createAndStartTaskSession(root, {
    id: "ghost-next", title: "Ghost", actor: "alice", actorInfo, prd: "目标", explicitSession: orphanSession.id,
  })).toThrow(/ghost/);
  expect(readSession(root, orphanSession.id).task).toBe("ghost");
});

it("cancels active/draft tasks, archives closed tasks preserving exact bytes and allows reusing archived session bindings", () => {
  const draft = createTask(root, { id: "drop", title: "Drop me", actor: "alice" });
  expect(() => archiveTask(root, "drop")).toThrow(/已完成或已取消/);
  expect(() => cancelTask(root, "drop", { expectedRevision: "stale" })).toThrow(/任务已更新/);
  const cancelled = cancelTask(root, "drop", { expectedRevision: draft.revision, reason: "需求取消" });
  expect(cancelled.meta.status).toBe("cancelled");
  expect(cancelled.meta.cancelReason).toBe("需求取消");
  expect(() => cancelTask(root, "drop", { expectedRevision: cancelled.revision })).toThrow(/不能取消/);

  const active = createAndStartTaskSession(root, {
    id: "ship", title: "Ship", actor: "alice", prd: "## 验收标准\n- 交付\n", actorInfo: { human: "alice", platform: "codex" },
  });
  checkpoint(root, "ship", { session: active.session, input: { schemaVersion: 1, key: "done", type: "done", summary: "shipped", expectedRevision: active.task.revision } });
  const tracePath = `.pinni/tasks/ship/trace/${active.session.id}.jsonl`;
  const beforeTask = hash(readText(root, ".pinni/tasks/ship/task.md") ?? "");
  const beforeTrace = hash(readText(root, tracePath) ?? "");
  const moved = archiveTask(root, "ship");
  expect(moved).toEqual({ id: "ship", from: ".pinni/tasks/ship", to: ".pinni/tasks/archive/ship" });
  expect(hash(readText(root, ".pinni/tasks/archive/ship/task.md") ?? "")).toBe(beforeTask);
  expect(hash(readText(root, `.pinni/tasks/archive/ship/trace/${active.session.id}.jsonl`) ?? "")).toBe(beforeTrace);
  expect(listTasks(root, false).tasks.map((t) => t.meta.id)).toEqual(["drop"]);
  expect(listTasks(root, true).tasks.map((t) => t.meta.id).sort()).toEqual(["drop", "ship"]);
  expect(() => createTask(root, { id: "ship", title: "Reuse", actor: "alice" })).toThrow(/already exists/);

  // 原任务归档后，同一会话仍可平滑换绑新任务
  const nextAfterArchive = createAndStartTaskSession(root, {
    id: "ship-2", title: "Ship 2", actor: "alice", prd: "归档后新任务",
    actorInfo: { human: "alice", platform: "codex" }, explicitSession: active.session.id,
  });
  expect(nextAfterArchive.session.id).toBe(active.session.id);
  expect(nextAfterArchive.session.task).toBe("ship-2");
});
