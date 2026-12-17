import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readText, writeAtomic } from "@pinni/core";
import { git } from "../src/git.js";
import { ENTRY, HOOK_PLATFORMS } from "../src/platforms.js";

const bin = fileURLToPath(new URL("../bin/pinni.js", import.meta.url));
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-cli-"));
  git(root, ["init", "-q"]);
  git(root, ["config", "user.name", "Alice"]);
  git(root, ["config", "user.email", "alice@example.test"]);
});
afterEach(async () => { await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

function run(args: string[], input?: unknown): { status: number | null; data: Record<string, unknown>; output: string } {
  const result = spawnSync(process.execPath, [bin, "--root", root, ...args], { input: input === undefined ? undefined : JSON.stringify(input), encoding: "utf8", windowsHide: true });
  return { status: result.status, data: result.stdout && !args.includes("--text") ? JSON.parse(result.stdout) : {}, output: result.stdout + result.stderr };
}

function files(directory = root, includeLocal = false): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === ".git" || (!includeLocal && entry.name === ".local")) return [];
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? files(full, includeLocal) : [path.relative(root, full).replace(/\\/g, "/")];
  });
}

it("installs six shared files and updates idempotently", () => {
  expect(run(["init"]).status).toBe(0);
  expect(readText(root, "AGENTS.md")).toContain(ENTRY);
  expect(files().length).toBe(6);
  expect(files().reduce((sum, key) => sum + Buffer.byteLength(readText(root, key) ?? ""), 0)).toBeLessThanOrEqual(30 * 1024);
  expect(run(["update", "--dry-run"]).data.changes).toEqual([]);
  expect(run(["update"]).data.changed).toEqual([]);
});

it("preserves custom AGENTS and hook entries without installing subagents", () => {
  writeAtomic(root, "AGENTS.md", "# Team conventions\nNever discard user edits.\n");
  writeAtomic(root, ".claude/settings.json", JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo custom" }] }] }, theme: "dark" }));
  expect(run(["init", "--platforms", "claude,codex,cursor", "--hooks"]).status).toBe(0);
  expect(readText(root, "AGENTS.md")).toContain("Never discard user edits");
  expect(readText(root, ".claude/settings.json")).toContain("echo custom");
  expect(files().some((key) => key.includes("/agents/") || key.endsWith(".py"))).toBe(false);
  expect(run(["update", "--dry-run"]).data.changes).toEqual([]);
  for (const prefix of [".codex/", ".claude/", ".cursor/"]) expect(files().filter((file) => file.startsWith(prefix)).length).toBeLessThanOrEqual(4);
});

it("hooks are read-only and return host-specific context", () => {
  run(["init"]);
  const before = git(root, ["status", "--porcelain", "--untracked-files=all"]);
  const snapshot = () => Object.fromEntries(files(root, true).map((key) => [key, fs.readFileSync(path.join(root, key)).toString("base64")]));
  const state = snapshot();
  for (const platform of HOOK_PLATFORMS) {
    const result = run(["--platform", platform, "hook"], { session_id: "native-session", permission_mode: "plan" });
    expect(result.status).toBe(0);
    const hook = result.data.hookSpecificOutput as { additionalContext: string } | undefined;
    const content = platform === "cursor" ? result.data.additional_context : hook?.additionalContext;
    expect(String(content).startsWith(ENTRY)).toBe(true);
    expect(snapshot()).toEqual(state);
  }
  expect(git(root, ["status", "--porcelain", "--untracked-files=all"])).toBe(before);
});

it("blocks all mutations in plan/read-only mode", () => {
  const before = files();
  expect(run(["--read-only", "init"]).data).toHaveProperty("error.code", "READ_ONLY");
  expect(run(["--read-only", "task", "new", "Must not exist"]).data).toHaveProperty("error.code", "READ_ONLY");
  expect(run(["--read-only", "session", "new"]).data).toHaveProperty("error.code", "READ_ONLY");
  expect(files()).toEqual(before);
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
});

it("uses the real ignore result and supports plain text and explicit opt-out", () => {
  expect(run(["init", "--no-root-gitignore"]).status).toBe(0);
  expect(readText(root, ".gitignore")).toBeNull();
  expect(run(["status"]).data.localIgnored).toBe(true);
  writeAtomic(root, ".pinni/.gitignore", "# not ignored\n");
  expect(run(["status"]).data.localIgnored).toBe(false);
  expect(run(["update", "--no-root-gitignore"]).status).toBe(0);
  expect(readText(root, ".gitignore")).toBeNull();
  expect(run(["update"]).status).toBe(0);
  expect(readText(root, ".gitignore")).toBeNull();
  expect(run(["update", "--root-gitignore"]).status).toBe(0);
  expect(readText(root, ".gitignore")).toContain("PINNI:START");
  expect(run(["update", "--dry-run"]).data.changes).toEqual([]);
  const guide = run(["guide"]).data;
  expect(guide.topic).toBe("collaboration");
  expect(run(["guide", "collaboration", "--text"]).output.trim()).toBe(String(guide.content).trim());
  expect(run(["status", "--text"]).output).toContain("登记用户：Alice");
}, 30000);

it("isolates windows and rejects ambiguous, mixed or unauthorized checkpoint requests", () => {
  run(["init"]);
  const revision = String(run(["task", "new", "Task", "--id", "one"]).data.revision);
  const record = ["checkpoint", "one", "--expect", revision, "--summary", "One"];
  expect(run(record).data).toHaveProperty("error.code", "SESSION_REQUIRED");
  const start = ["task", "start", "one", "--expect"];
  const first = run([...start, revision]).data;
  expect(first.sessionSource).toBe("new");
  const current = String((first.task as { revision: string }).revision);
  record[3] = current;
  for (const flag of ["--session", "--native-session"]) {
    expect(run([...record, flag, ""]).data).toHaveProperty("error.code", "INVALID_DATA");
  }
  const sent = run([...record, "--type", "verify", "--check", "test OK", "--unverified", "host", "--changed", "src/a", "--blocker", "none", "--next", "review"]);
  expect(sent.data.autoResolved).toBe(true);
  expect(sent.data.sessionSource).toBe("task-bound");
  expect(sent.data).toHaveProperty("event.seq", 1);
  expect(sent.data).toHaveProperty("event.evidence", { checks: ["test OK"], unverified: ["host"], files: ["src/a"], blockers: ["none"], next: ["review"] });
  expect(run([...record, "--input", "no-such-file"]).data).toHaveProperty("error.code", "CONFLICT");
  for (const type of ["handoff", "done"]) expect(run([...record, "--type", type]).data).toHaveProperty("error.code", "INVALID_EVENT");
  expect(run([...start, "old"]).data).toHaveProperty("error.currentRevision", current);
  expect(run(["session", "list"]).data.sessions).toHaveLength(1);
  expect(run([...start, current]).status).toBe(0);
  expect(run(["session", "list"]).data.sessions).toHaveLength(2);
  const ambiguous = run(record).data;
  expect(ambiguous).toHaveProperty("error.code", "SESSION_AMBIGUOUS");
  expect(ambiguous).toHaveProperty("error.candidates", expect.arrayContaining([(first.session as { id: string }).id]));
}, 45000);

it("maps verify sessions into read-only hooks without leaking a plan at startup", () => {
  run(["init"]);
  writeAtomic(root, "plan.md", "PRIVATE_PLAN");
  writeAtomic(root, "prd.md", "## 验收\n必须保留验收条件\n\n## 完成情况\n- S1：PRIVATE_RESULT");
  const task = run(["task", "new", "Goal", "--prd", path.join(root, "prd.md"), "--plan", path.join(root, "plan.md"), "--id", "demo"]).data;
  const mapped = ["--platform", "codex", "--native-session", "original"];
  const local = run(["session", "new", "--view", "verify", ...mapped]).data;
  expect(local.view).toBe("verify");
  const started = run(["task", "start", "demo", "--expect", String(task.revision), ...mapped]);
  expect(started.data).toHaveProperty("session.id", local.id);
  expect(started.data.sessionSource).toBe("native");
  expect(started.data).not.toHaveProperty("session.actor.platform");
  expect(started.output).not.toMatch(/PRIVATE_/);
  expect(started.output).toContain("必须保留验收条件");
  const rev = String((started.data.task as { revision: string }).revision);
  const recorded = run(["checkpoint", "demo", ...mapped, "--expect", rev, "--summary", "PRIVATE_SUMMARY", "--check", "PRIVATE_PASS", "--changed", "source.ts"]);
  expect(recorded.data).toMatchObject({ autoResolved: false, sessionSource: "native" });
  const handed = run(["handoff", "--expect", rev, "--summary", "PRIVATE_HANDOFF", "--blocker", "PRIVATE_BLOCK", "--session", String(local.id), "demo"]);
  expect(handed.data.sessionSource).toBe("explicit");
  const hook = ["hook", "--platform", "codex"];
  const bound = run(hook, { session_id: "original" });
  expect(bound.status).toBe(0);
  expect(bound.output).toContain("独立核对");
  expect(bound.output).toContain("source.ts");
  expect(bound.output).not.toMatch(/PRIVATE_|reportedChecks|\.jsonl#2/);
  const fresh = run(hook, { session_id: "another" });
  expect(fresh.output).toContain("candidates");
  expect(fresh.output).not.toContain("PRIVATE_PLAN");
  expect(run(["context", "demo", "--session", String(local.id)]).output).not.toMatch(/PRIVATE_|reportedChecks/);
  expect(run(["context", "demo", "--view", "full", ...mapped]).output).toContain("PRIVATE_PLAN");
  const restart = run(["task", "start", "--view", "verify", "--expect", rev, "demo", "--text"]);
  expect(restart.status).toBe(0);
  expect(restart.output).toContain("必须保留验收条件");
  expect(restart.output).not.toMatch(/PRIVATE_/);
}, 30000);

it("runs task/new/start/import/checkpoint/handoff/finish from built CLI", () => {
  run(["init"]);
  const created = run(["task", "new", "可追溯", "--id", "demo"]);
  expect(created.status).toBe(0);
  expect(created.data.schemaVersion).toBe(1);
  expect(run(["--session", "missing-session", "context", "demo"]).status).toBe(0);
  const local = run(["--actor", "Alice", "--platform", "codex", "session", "new"]);
  const session = String(local.data.id);
  expect(run(["--session", session, "task", "start", "demo", "--expect", String(created.data.revision)]).status).toBe(0);
  const started = run(["task", "show", "demo"]);
  const plan = "# Confirmed native plan\n- [x] S1: 保留原生步骤\n- [ ] S2: Verify\n";
  writeAtomic(root, "confirmed.md", plan);
  expect(run(["task", "update", "demo", "--expect", String(started.data.revision), "--plan", path.join(root, "confirmed.md")]).status).toBe(0);
  const imported = run(["task", "show", "demo"]);
  expect(imported.data.plan).toBe(plan);
  const base = ["--session", session];
  for (const command of ["checkpoint", "handoff"]) {
    const result = run([...base, command, "demo", "--expect", String(imported.data.revision), "--summary", "Imported confirmed plan", "--key", command]);
    expect(result.status).toBe(0);
    expect(result.data).toHaveProperty("git.status", "off");
  }
  expect(run([...base, "task", "finish", "demo", "--expect", String(imported.data.revision), "--summary", "Complete", "--key", "finish"]).status).toBe(0);
  expect(run(["task", "show", "demo"]).data).toHaveProperty("meta.status", "done");
  expect(files().some((file) => file.startsWith(".pinni/workspace/") && file.endsWith(".md"))).toBe(true);
}, 30_000);

it("keeps status and session list readable without treating corrupt bindings as absent on writes", () => {
  expect(run(["status"]).data.initialized).toBe(false);
  run(["init", "--platforms", "codex"]);
  const task = run(["task", "new", "Example", "--id", "one"]).data;
  const start = run(["task", "start", "one", "--expect", String(task.revision)]).data;
  writeAtomic(root, ".pinni/spec/index.md", "# Rules");
  const local = ".pinni/.local";
  writeAtomic(root, `${local}/sessions/broken.json`, "{");
  writeAtomic(root, `${local}/transactions/unreadable.json`, "null");
  writeAtomic(root, `${local}/transactions/pending.json`, JSON.stringify({ schemaVersion: 1, id: "pending", state: "pending", changes: [] }));
  writeAtomic(root, ".pinni/.pinni-templates.json", "{");
  const revision = (start.task as { revision: string }).revision;
  expect(run(["checkpoint", "one", "--expect", revision, "--summary", "must fail"]).data).toHaveProperty("error.code", "INVALID_SESSION");
  expect(run(["update"]).data).toHaveProperty("error.code", "INVALID_MANIFEST");
  writeAtomic(root, `${local}/locks/project.lock`, "{}");
  const status = run(["status"]);
  expect(status.status).toBe(0);
  expect(status.data).toMatchObject({ initialized: true, hasSpecIndex: true, locks: ["project.lock"], pendingTransactions: ["pending"], templateUpdatesNeeded: null });
  expect(status.data.sessions).toHaveLength(1);
  for (const name of ["broken.json", "unreadable.json", ".pinni-templates.json"]) expect(String(status.data.warnings)).toContain(name);
  const listed = run(["session", "list"]).data;
  expect(listed.sessions).toEqual(status.data.sessions);
  expect(String(listed.warnings)).toContain("broken.json");
  expect(run(["status", "--text"]).output).toContain("未完成事务：pending");
}, 30_000);

it("accepts repeated single-value options before a trailing task id and keeps changed paths out of commits", () => {
  run(["init"]);
  const task = run(["task", "new", "Example", "--id", "one"]).data;
  const files = ["--files", "a.ts", "--files", "b.ts"];
  const start = run(["task", "start", "--expect", String(task.revision), ...files, "one"]).data;
  const revision = (start.task as { revision: string }).revision;
  const session = (start.session as { id: string }).id;
  const auth = ["--session", session];
  expect(run([...auth, "policy", "grant", "--scope", "task", "--duration", "session", "--ack", "allow-local-commits"]).status).toBe(0);
  for (const key of ["a.ts", "b.ts", "c.ts", "d.ts"]) writeAtomic(root, key, "export {};");
  const result = run([...auth, "checkpoint", "--expect", revision, "--summary", "checks",
    "--check", "first", "--check", "second", "--unverified", "u1", "--unverified", "u2",
    "--blocker", "b1", "--blocker", "b2", "--next", "n1", "--next", "n2",
    ...files, "--changed", "c.ts", "--changed", "d.ts", "one"]);
  expect(result.data).toHaveProperty("event.evidence", { checks: ["first", "second"], unverified: ["u1", "u2"], blockers: ["b1", "b2"], next: ["n1", "n2"], files: ["c.ts", "d.ts"] });
  expect(result.data).toHaveProperty("git.status", "committed");
  expect(git(root, ["ls-files", "--", "a.ts", "b.ts", "c.ts", "d.ts"])).toBe("a.ts\nb.ts");
  for (const n of [1, 2]) writeAtomic(root, `.pinni/spec/${n}.md`, `SPEC_${n}`);
  const context = run(["context", "--spec", ".pinni/spec/1.md", "--spec", ".pinni/spec/2.md", "one", "--text"]);
  for (const marker of ["SPEC_1", "SPEC_2", "阻塞：b1、b2", "下一步：n1、n2"]) expect(context.output).toContain(marker);
}, 30_000);

it("supports two-step task new --start with inline text, cancel, archive, list --active, verify gitDiff and lock PID diagnosis", () => {
  run(["init"]);
  writeAtomic(root, "src/app.ts", "export const v = 1;\n");
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "init"]);

  // 参数互斥与误用校验
  expect(run(["task", "new", "Bad", "--prd", "a", "--prd-text", "b"]).data).toHaveProperty("error.code", "CONFLICT");
  expect(run(["task", "new", "Bad", "--view", "verify"]).data).toHaveProperty("error.code", "INVALID_ARGUMENT");

  // 一步建任务并启动（内联 PRD/Plan），两步闭环完成
  const started = run([
    "task", "new", "两步闭环", "--id", "fast",
    "--prd-text", "## 验收标准\n- 修改 src/app.ts\n",
    "--plan-text", "- [ ] S1: 私有实现计划\n",
    "--start",
  ]);
  expect(started.status).toBe(0);
  expect(started.data).toMatchObject({ sessionSource: "new", view: "execute" });
  expect(started.data).toHaveProperty("task.meta.status", "doing");
  const rev = String((started.data.task as { revision: string }).revision);

  // 修改已跟踪文件并新增未跟踪文件（含 .pinni/ 外的业务代码）
  writeAtomic(root, "src/app.ts", "export const v = 2;\nexport const extra = true;\n");
  writeAtomic(root, "src/new-file.ts", "export const created = 1;\n");
  expect(run(["task", "finish", "fast", "--expect", rev, "--summary", "done", "--changed", "src/app.ts"]).status).toBe(0);

  // verify 视图自动附带 CLI 现场只读 Git 实测摘要，且排除 .pinni/、隐藏私有计划
  const verify = run(["context", "fast", "--view", "verify"]);
  expect(verify.status).toBe(0);
  expect(verify.output).not.toContain("私有实现计划");
  expect(verify.data).toHaveProperty("gitDiff.changedFiles", [{ path: "src/app.ts", added: 2, deleted: 1 }]);
  expect(verify.data).toHaveProperty("gitDiff.untrackedFiles", ["src/new-file.ts"]);
  const verifyText = run(["context", "fast", "--view", "verify", "--text"]).output;
  expect(verifyText).toContain("CLI 现场 Git 实测");
  expect(verifyText).toContain("src/app.ts");
  expect(verifyText).toContain("[未跟踪]  src/new-file.ts");
  expect(run(["context", "fast", "--view", "verify", "--no-git-diff"]).data).not.toHaveProperty("gitDiff");

  // cancel + list --active + archive
  const draft = run(["task", "new", "可取消任务", "--id", "drop"]).data;
  expect(run(["task", "list", "--active"]).data.tasks).toHaveLength(1);
  expect(run(["task", "list", "--active", "--archive"]).data).toHaveProperty("error.code", "CONFLICT");
  const cancelled = run(["task", "cancel", "drop", "--expect", String(draft.revision), "--reason", "不再需要"]);
  expect(cancelled.status).toBe(0);
  expect(cancelled.data).toMatchObject({ meta: { status: "cancelled", cancelReason: "不再需要" } });
  expect(run(["task", "list", "--active"]).data.tasks).toEqual([]);
  const archived = run(["task", "archive", "fast"]);
  expect(archived.status).toBe(0);
  expect(archived.data).toMatchObject({ archived: true, id: "fast", to: ".pinni/tasks/archive/fast" });
  expect(run(["task", "archive", "drop", "--text"]).output).toContain("已归档 drop");
  expect(run(["task", "list"]).data.tasks).toEqual([]);
  expect(run(["task", "list", "--archive"]).data.tasks).toHaveLength(2);

  // 锁 PID 存活只读诊断（存活进程 + 已退出子进程，均不自动删除锁）
  const exited = spawnSync(process.execPath, ["-e", "process.exit(0)"], { windowsHide: true });
  const deadPid = exited.pid ?? 999999;
  writeAtomic(root, ".pinni/.local/locks/live.lock", JSON.stringify({ pid: process.pid, at: "2026-12-15T00:00:00Z" }));
  writeAtomic(root, ".pinni/.local/locks/stale.lock", JSON.stringify({ pid: deadPid, at: "2026-12-14T00:00:00Z" }));
  const status = run(["status"]);
  expect(status.status).toBe(0);
  expect(status.data.lockDetails).toEqual(expect.arrayContaining([
    { name: "live.lock", pid: process.pid, at: "2026-12-15T00:00:00Z", alive: true },
    { name: "stale.lock", pid: deadPid, at: "2026-12-14T00:00:00Z", alive: false },
  ]));
  expect(String(status.data.warnings)).toContain("残留写锁");
  expect(run(["status", "--text"]).output).toContain("已退出");
  expect(readText(root, ".pinni/.local/locks/stale.lock")).not.toBeNull();
}, 45_000);

it("supports --brief alias, compact receipts without echoing documents, SESSION_BUSY and no code ownership inheritance", () => {
  run(["init"]);
  expect(run(["task", "new", "Bad", "--brief", "A", "--prd-text", "B"]).data).toHaveProperty("error.code", "CONFLICT");
  expect(run(["task", "new", "Bad", "--brief", "A", "--prd", "x.md"]).data).toHaveProperty("error.code", "CONFLICT");
  expect(run(["task", "new", "Bad", "--brief", "   "]).data).toHaveProperty("error.code", "INVALID_DATA");
  expect(run(["task", "new", "Bad", "--start"]).data).toHaveProperty("error.code", "INVALID_DATA");

  // 精简回执 <= 1024 字节，不回显正文，--text 不出现 undefined，无 --files 时不生成 attribution
  const textReceipt = run(["task", "new", "中文短任务", "--id", "brief-one", "--start", "--brief", "正文不回传", "--text"]);
  expect(textReceipt.status).toBe(0);
  expect(textReceipt.output).toMatch(/进行中 {2}中文短任务\n版本：.+\n会话：/);
  expect(textReceipt.output).not.toMatch(/undefined|正文不回传|S1:/);
  expect(files(root, true).some((file) => /\/attribution\//.test(file))).toBe(false);

  const jsonReceipt = run(["task", "new", "精简回执", "--id", "brief-two", "--start", "--brief", "很长的正文".repeat(100)]);
  expect(jsonReceipt.status).toBe(0);
  expect(Buffer.byteLength(jsonReceipt.output)).toBeLessThanOrEqual(1024);
  expect(jsonReceipt.data).not.toHaveProperty("task.prd");
  expect(jsonReceipt.data).not.toHaveProperty("task.plan");

  // task update 支持 --brief 别名
  const twoRev = String((jsonReceipt.data.task as { revision: string }).revision);
  const updated = run(["task", "update", "brief-two", "--expect", twoRev, "--brief", "更新后的正文"]);
  expect(updated.status).toBe(0);
  expect(updated.data.prd).toBe("更新后的正文");

  // SESSION_BUSY 保护与复用已完成会话不继承旧代码归属
  const old = run(["task", "new", "Old", "--id", "old"]).data;
  const started = run(["task", "start", "old", "--expect", String(old.revision), "--files", "old.ts"]).data;
  const auth = ["--session", (started.session as { id: string }).id];
  const nextCmd = ["task", "new", "Next", "--id", "next", ...auth, "--start", "--brief", "验收：不继承文件"];
  expect(run(nextCmd).data).toMatchObject({ error: { code: "SESSION_BUSY", taskId: "old" } });
  expect(run(["task", "finish", "old", "--expect", (started.task as { revision: string }).revision, "--summary", "done"]).status).toBe(0);
  expect(run([...auth, "policy", "grant", "--scope", "task", "--duration", "session", "--ack", "allow-local-commits"]).status).toBe(0);
  const next = run(nextCmd).data;
  expect(next).toMatchObject({ session: { id: auth[1], task: "next" }, sessionSource: "explicit" });
  writeAtomic(root, "old.ts", "user file");
  const finish = run([...auth, "task", "finish", "next", "--expect", (next.task as { revision: string }).revision, "--summary", "done", "--files", "old.ts"]);
  expect(finish.data).toMatchObject({ git: { status: "skipped", reason: expect.stringContaining("ownership") } });
  expect(git(root, ["ls-files", "--", "old.ts"])).toBe("");
}, 45_000);

it("supports fact-only handoff with --tried, non-binding next, blind verify hiding and status specCount", () => {
  run(["init"]);
  expect(run(["status"]).data.specCount).toBe(0);
  writeAtomic(root, ".pinni/spec/alpha.md", "# Alpha 规则\n正文\n");
  writeAtomic(root, ".pinni/spec/nested/beta.md", "# Beta 规则\n正文\n");
  writeAtomic(root, ".pinni/spec/index.md", "# 索引\n");
  expect(run(["status"]).data.specCount).toBe(2);
  expect(run(["status", "--text"]).output).toContain("项目知识：2 篇");

  const started = run(["task", "new", "性能优化", "--id", "perf", "--start", "--brief", "## 验收标准\n- 响应耗时 <= 2s\n"]);
  expect(started.status).toBe(0);
  const rev = String((started.data.task as { revision: string }).revision);
  const handed = run([
    "handoff", "perf", "--expect", rev,
    "--summary", "当前耗时 8s，目标 2s",
    "--tried", "缓存方案：耗时从 8s 降至 7.5s，未达 2s 目标",
    "--next", "尝试预计算索引",
    "--text",
  ]);
  expect(handed.status).toBe(0);
  expect(handed.output).toContain("仅传递客观事实、实测结果与硬约束");
  expect(handed.output).toContain("## 已尝试与实测结果");
  expect(handed.output).toContain("缓存方案：耗时从 8s 降至 7.5s，未达 2s 目标");
  expect(handed.output).toContain("## 前任建议下一步（非硬约束）");
  expect(handed.output).toContain("尝试预计算索引");

  const execText = run(["context", "perf", "--text"]).output;
  expect(execText).toContain("已尝试：缓存方案：耗时从 8s 降至 7.5s，未达 2s 目标");
  expect(execText).toContain("前任建议下一步：尝试预计算索引");

  const verifyOut = run(["context", "perf", "--view", "verify"]).output;
  expect(verifyOut).not.toContain("缓存方案");
  expect(verifyOut).not.toContain("尝试预计算索引");
}, 30_000);
