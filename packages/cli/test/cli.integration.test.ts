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
  expect(readText(root, ".gitignore")).toContain("PINNI:START");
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
  const current = String((first.task as { revision: string }).revision);
  record[3] = current;
  const sent = run([...record, "--type", "verify", "--check", "test OK", "--unverified", "host", "--changed", "src/a", "--blocker", "none", "--next", "review"]);
  expect(sent.data.autoResolved).toBe(true);
  expect(sent.data).toHaveProperty("event.evidence", { checks: ["test OK"], unverified: ["host"], files: ["src/a"], blockers: ["none"], next: ["review"] });
  expect(run([...record, "--input", "no-such-file"]).data).toHaveProperty("error.code", "CONFLICT");
  for (const type of ["handoff", "done"]) expect(run([...record, "--type", type]).data).toHaveProperty("error.code", "INVALID_EVENT");
  expect(run([...start, "old"]).data).toHaveProperty("error.currentRevision", current);
  expect(run([...start, current]).status).toBe(0);
  expect(run(["session", "list"]).data.sessions).toHaveLength(2);
  const ambiguous = run(record).data;
  expect(ambiguous).toHaveProperty("error.code", "SESSION_AMBIGUOUS");
  expect(ambiguous).toHaveProperty("error.candidates", expect.arrayContaining([(first.session as { id: string }).id]));
}, 45000);

it("maps verify sessions into read-only hooks without leaking a plan at startup", () => {
  run(["init"]);
  writeAtomic(root, "plan.md", "PRIVATE_PLAN");
  const task = run(["task", "new", "Goal", "--plan", path.join(root, "plan.md"), "--id", "demo"]).data;
  const mapped = ["--platform", "codex", "--native-session", "original"];
  const local = run(["session", "new", "--view", "verify", ...mapped]).data;
  expect(local.view).toBe("verify");
  const started = run(["task", "start", "demo", "--expect", String(task.revision), ...mapped]);
  expect(started.data).toHaveProperty("session.id", local.id);
  expect(started.output).not.toContain("PRIVATE_PLAN");
  const hook = ["hook", "--platform", "codex"];
  const bound = run(hook, { session_id: "original" });
  expect(bound.status).toBe(0);
  expect(bound.output).toContain("独立核对");
  expect(bound.output).not.toContain("PRIVATE_PLAN");
  const fresh = run(hook, { session_id: "another" });
  expect(fresh.output).toContain("candidates");
  expect(fresh.output).not.toContain("PRIVATE_PLAN");
  expect(run(["context", "demo", "--session", String(local.id)]).output).not.toContain("PRIVATE_PLAN");
  expect(run(["context", "demo", "--view", "full", ...mapped]).output).toContain("PRIVATE_PLAN");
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
