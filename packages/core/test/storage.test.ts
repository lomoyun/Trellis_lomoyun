import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listSessions, resolveTaskSession, startTaskSession, bindSession, checkpoint, context, createAndStartTask, createSession, createTask, expandTask, hash, nativeSession, readSession, readTask, readText, readTrace, readTransaction, recover, sessionPath, updateTask, writeAtomic, type CheckpointInput } from "../src/index.js";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-core-")); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

describe("task storage", () => {
  it.each(["pinni", "tll"])("guards Quick drafts and updates against %s boundaries before any transaction", (marker) => {
    const line = `<!-- ${marker}:plan -->`;
    const input = { id: "example", actor: "Alice", title: "Example" };
    const conflict = expect.objectContaining({ code: "INVALID_DATA", message: expect.stringContaining("--standard") });
    const invalid = [`Goal\n${line}\nAcceptance`, `Goal\r\n${line}\r\nAcceptance`, `Goal\n${line}`, `Goal\r\n${line}`];
    for (const prd of invalid) {
      expect(() => createTask(root, { ...input, prd })).toThrow(conflict);
      expect(() => createAndStartTask(root, { ...input, prd }, { nativeId: "window", defaultActor: () => "Alice" })).toThrow(conflict);
    }
    expect(() => createTask(root, { ...input, title: invalid[0] })).toThrow(conflict);
    expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
    expect(listSessions(root)).toEqual([]);
    expect(nativeSession(root, "generic", "window")).toBeUndefined();

    const task = createTask(root, { ...input, prd: "Original", plan: "Keep plan" });
    const transactions = path.join(root, ".pinni/.local/transactions");
    const before = fs.readdirSync(transactions);
    for (const prd of invalid) {
      expect(() => updateTask(root, input.id, { expectedRevision: task.revision, prd, plan: "Replacement", metadata: { owner: "Bob" } }))
        .toThrow(expect.objectContaining({ code: "INVALID_DATA", message: expect.stringMatching(/task expand.*revision/) }));
    }
    expect(() => updateTask(root, input.id, { expectedRevision: "stale", prd: invalid[0] }))
      .toThrow(expect.objectContaining({ code: "REVISION_CONFLICT" }));
    expect(readTask(root, input.id)).toEqual(task);
    expect(readTrace(root, input.id)).toEqual([]);
    expect(fs.readdirSync(transactions)).toEqual(before);
  });

  it("allows examples that round-trip through the Quick parser, including a marker on the first line", () => {
    const prd = "<!-- pinni:plan -->\nUse <!-- tll:plan --> here\n <!-- pinni:plan -->\n<!-- tll:plan --> ";
    const plan = "Plan\n<!-- pinni:plan -->\nPlan example";
    const task = createTask(root, { id: "safe", actor: "Alice", title: "Example", prd, plan });
    expect(task).toMatchObject({ prd, plan });
    const next = "<!-- tll:plan -->\nAcceptance: keep <!-- pinni:plan -->";
    expect(updateTask(root, "safe", { expectedRevision: task.revision, prd: next })).toMatchObject({ prd: next, plan });
  });

  it.each(["quick", "standard"] as const)("binds, replaces and clears ordered specs in %s without changing the schema", (format) => {
    const a = ".pinni/spec/规则/计算.md";
    const b = ".pinni/spec/legacy.MD";
    for (const key of [a, b]) writeAtomic(root, key, "SPEC_BODY");
    const task = createTask(root, { id: "rules", title: "Calculation", actor: "Alice", format, specs: [b, a.replaceAll("/", "\\"), a] });
    expect(task.meta).toMatchObject({ schemaVersion: 1, specs: [b, a] });
    expect(JSON.stringify(task.files)).not.toContain("SPEC_BODY");
    const saved = updateTask(root, "rules", { expectedRevision: task.revision, metadata: { custom: 42 } });
    expect(saved.meta.specs).toEqual([b, a]);
    const next = updateTask(root, "rules", { expectedRevision: saved.revision, specs: [a] });
    expect(next.meta.specs).toEqual([a]);
    expect(() => updateTask(root, "rules", { expectedRevision: saved.revision, specs: [] })).toThrow(expect.objectContaining({ code: "REVISION_CONFLICT" }));
    expect(readTask(root, "rules")).toEqual(next);
    const cleared = updateTask(root, "rules", { expectedRevision: next.revision, metadata: { specs: [] } });
    expect(cleared.meta).not.toHaveProperty("specs");
    expect(cleared.meta.custom).toBe(42);
  });

  it("rejects invalid spec writes from drafts, shortcuts and metadata before persisting any changes", () => {
    const input = { id: "bad", actor: "Alice", title: "Bad", prd: "Acceptance" };
    const task = createTask(root, { ...input, id: "original", specs: [] });
    expect(task.meta).not.toHaveProperty("specs");
    writeAtomic(root, ".pinni/spec/file.txt", "text");
    fs.mkdirSync(path.join(root, ".pinni/spec/dir.md"));
    for (const key of ["C:\\rules.md", "/rules.md", ".pinni/spec/../project.md", ".pinni/spec/file.txt",
      ".pinni/spec/dir.md", ".pinni/project.md", ".pinni/spec/file.txt/child.md", ".pinni/spec/missing.md"]) {
      const error = expect.objectContaining({ code: key.endsWith("missing.md") ? "NOT_FOUND" : "UNSAFE_PATH" });
      const specs = [key];
      expect(() => createTask(root, { ...input, specs })).toThrow(error);
      expect(() => createAndStartTask(root, { ...input, specs }, { nativeId: "window", defaultActor: () => "Alice" })).toThrow(error);
      expect(() => updateTask(root, "original", { expectedRevision: task.revision, metadata: { specs, owner: "Bob" } })).toThrow(error);
    }
    for (const specs of [null, "string", [1]]) {
      expect(() => updateTask(root, "original", { expectedRevision: task.revision, metadata: { specs } })).toThrow(expect.objectContaining({ code: "INVALID_DATA" }));
    }
    expect(readTask(root, "original")).toEqual(task);
    expect(fs.existsSync(path.join(root, ".pinni/tasks/bad"))).toBe(false);
    expect(listSessions(root)).toEqual([]);
    expect(nativeSession(root, "generic", "window")).toBeUndefined();
  });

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

describe("create and start", () => {
  const input = { id: "next", title: "下一项", prd: "验收：可恢复" };
  const actor = { human: "Alice", platform: "codex" };
  const window = { platform: "codex", nativeId: "window", defaultActor: () => "Bob" };

  it("never mistakes Markdown in a brief for the Quick plan boundary", () => {
    for (const prd of ["\n<!-- pinni:plan -->\n验收条件", "文档示例\r\n<!-- tll:plan -->"]) {
      expect(() => createAndStartTask(root, { ...input, prd }, window)).toThrow(/--standard/);
    }
    expect(listSessions(root)).toEqual([]);
    const prd = "\n<!-- pinni:plan -->\n验收条件";
    const started = createAndStartTask(root, { ...input, prd, format: "standard" }, window);
    expect(started.task.prd).toBe(prd);
  });

  it.each(["draft", "doing", "blocked"])("protects a %s binding but allows an explicit switch", (status) => {
    const old = createTask(root, { id: "old", title: "Old", actor: "Alice" });
    const previous = updateTask(root, "old", { expectedRevision: old.revision, metadata: { status } });
    const bound = bindSession(root, createSession(root, actor, "window").id, "old");
    expect(() => createAndStartTask(root, input, window)).toThrow(expect.objectContaining({
      code: "SESSION_BUSY", message: expect.stringMatching(/old.*task start/), details: { taskId: "old" },
    }));
    expect(readTask(root, "old")).toEqual(previous);
    expect(nativeSession(root, "codex", "window")).toEqual(bound);
    expect(readText(root, ".pinni/tasks/next/task.md")).toBeNull();
    const next = createTask(root, { ...input, actor: "Alice" });
    const switched = startTaskSession(root, "next", { actor, explicitSession: bound.id, expectedRevision: next.revision });
    expect(switched.session.task).toBe("next");
  });

  it("reuses an unbound window and cancelled binding without replacing the actor or view", () => {
    const local = createSession(root, actor, "window", "verify");
    const first = createAndStartTask(root, input, window);
    expect(first).toMatchObject({ sessionSource: "native", view: "verify", session: { id: local.id, actor }, task: { meta: { creator: "Alice" } } });
    const cancelled = updateTask(root, "next", { expectedRevision: first.task.revision, metadata: { status: "cancelled" } });
    const second = createAndStartTask(root, { ...input, id: "later" }, { ...window, explicitSession: local.id, actor: "Carol" });
    expect(second).toMatchObject({ sessionSource: "explicit", session: { id: local.id, actor, view: "verify", task: "later" }, task: { meta: { creator: "Carol" } } });
    expect(readTask(root, "next")).toEqual(cancelled);
  });

  it("stops on missing, unreadable and incomplete bound task records", () => {
    const local = createSession(root, actor, "window");
    const bound = { ...local, task: "lost" };
    writeAtomic(root, sessionPath(local.id), JSON.stringify(bound));
    const start = () => createAndStartTask(root, input, window);
    expect(start).toThrow(/lost/);
    const key = ".pinni/tasks/lost/task.json";
    writeAtomic(root, key, "{");
    expect(start).toThrow(/lost/);
    writeAtomic(root, key, JSON.stringify({ schemaVersion: 1, id: "lost", title: "Lost", status: "done", creator: "a", owner: "a", createdAt: "t", updatedAt: "t" }));
    expect(start).toThrow(/lost/);
    expect(readSession(root, local.id)).toEqual(bound);
    expect(readText(root, ".pinni/tasks/next/task.md")).toBeNull();
  });

  it("checks identity and view before writing a task, binding or transaction", () => {
    for (const options of [{ actor: " " }, { platform: "" }, { explicitSession: "missing" }, { nativeId: " " }]) {
      expect(() => createAndStartTask(root, input, { ...window, ...options })).toThrow();
    }
    vi.stubEnv("PINNI_CONTEXT_VIEW", "wrong");
    try {
      expect(() => createAndStartTask(root, input, window)).toThrow(/视图/);
    } finally { vi.unstubAllEnvs(); }
    expect(listSessions(root)).toEqual([]);
    expect(nativeSession(root, "codex", "window")).toBeUndefined();
    expect(fs.existsSync(path.join(root, ".pinni/tasks"))).toBe(false);
    expect(fs.existsSync(path.join(root, ".pinni/.local/transactions"))).toBe(false);
  });

  it.each([true, false])("recovers the single interrupted task/session/native transaction (rollback=%s)", (rollback) => {
    const original = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (path.basename(path.dirname(String(to))) === "native") throw new Error("interrupted mapping");
      original(from, to);
    });
    expect(() => createAndStartTask(root, { ...input, format: "standard" }, window)).toThrow(/interrupted mapping/);
    vi.restoreAllMocks();
    const logs = fs.readdirSync(path.join(root, ".pinni/.local/transactions"));
    expect(logs).toHaveLength(1);
    const tx = readTransaction(root, path.parse(logs[0]).name);
    expect(tx.state).toBe("pending");
    expect(tx.changes).toHaveLength(5);
    expect(tx.changes.every((item) => item.before === null)).toBe(true);
    const [session] = listSessions(root);
    expect(session.task).toBe(input.id);
    expect(nativeSession(root, "codex", "window")).toBeUndefined();
    recover(root, tx.id, rollback);
    if (rollback) {
      for (const change of tx.changes) expect(readText(root, change.path)).toBeNull();
    } else {
      expect(nativeSession(root, "codex", "window")).toEqual(session);
      expect(readTask(root, input.id)).toMatchObject({ meta: { status: "doing" }, prd: input.prd });
      const key = ".pinni/tasks/next/prd.md";
      writeAtomic(root, key, "later edit");
      expect(() => recover(root, tx.id, true)).toThrow(/Changed since planning/);
      expect(readText(root, key)).toBe("later edit");
      expect(nativeSession(root, "codex", "window")).toEqual(session);
    }
  });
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
