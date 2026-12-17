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
afterEach(async () => {
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function run(args: string[], input?: unknown): { status: number | null; data: Record<string, unknown>; stdout: string; output: string } {
  const result = spawnSync(process.execPath, [bin, "--root", root, ...args], {
    input: input === undefined ? undefined : JSON.stringify(input),
    encoding: "utf8",
    windowsHide: true,
  });
  let data: Record<string, unknown> = {};
  if (result.stdout.trim().startsWith("{")) {
    try {
      data = JSON.parse(result.stdout);
    } catch {
      data = {};
    }
  }
  return { status: result.status, data, stdout: result.stdout, output: result.stdout + result.stderr };
}

function files(directory = root, includeLocal = false): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === ".git" || (!includeLocal && entry.name === ".local")) return [];
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? files(full, includeLocal) : [path.relative(root, full).replace(/\\/g, "/")];
  });
}

it("installs six shared files (including root .gitignore block), reports healthy status, and updates idempotently", () => {
  expect(run(["init"]).status).toBe(0);
  expect(readText(root, "AGENTS.md")).toContain(ENTRY);
  expect(readText(root, ".gitignore")).toContain(".pinni/.local/");
  expect(files().length).toBe(6);
  expect(files().reduce((sum, key) => sum + Buffer.byteLength(readText(root, key) ?? ""), 0)).toBeLessThanOrEqual(30 * 1024);
  expect(run(["update", "--dry-run"]).data.changes).toEqual([]);
  expect(run(["update"]).data.changed).toEqual([]);

  const statusJson = run(["status"]);
  expect(statusJson.status).toBe(0);
  expect(statusJson.data.initialized).toBe(true);
  expect((statusJson.data.gitignore as Record<string, unknown>).ignored).toBe(true);

  const statusText = run(["status", "--text"]);
  expect(statusText.status).toBe(0);
  expect(statusText.stdout).toContain("Pinni 状态（已初始化）");
  expect(statusText.stdout).toContain("Git 忽略 .pinni/.local/：已生效");
});

it("preserves custom AGENTS and hook entries without installing subagents", () => {
  writeAtomic(root, "AGENTS.md", "# Team conventions\nNever discard user edits.\n");
  writeAtomic(root, ".claude/settings.json", JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo custom" }] }] }, theme: "dark" }));
  expect(run(["init", "--platforms", "claude,codex,cursor", "--hooks"]).status).toBe(0);
  expect(readText(root, "AGENTS.md")).toContain("Never discard user edits");
  expect(readText(root, ".claude/settings.json")).toContain("echo custom");
  expect(files().some((key) => key.includes("/agents/") || key.endsWith(".py"))).toBe(false);
  expect(run(["update", "--dry-run"]).data.changes).toEqual([]);
});

it("hooks are read-only and return host-specific context", () => {
  run(["init"]);
  const before = git(root, ["status", "--porcelain", "--untracked-files=all"]);
  const snapshot = (): Record<string, string> =>
    Object.fromEntries(files(root, true).map((key) => [key, fs.readFileSync(path.join(root, key)).toString("base64")]));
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

it("supports streamlined task workflow (auto-session on start, inline evidence, verify view, ambiguity guard)", () => {
  run(["init"]);
  const created = run(["task", "new", "登录校验", "--id", "login"]);
  expect(created.status).toBe(0);
  // task start 未传 --session 时自动新建隔离会话
  const started = run(["--platform", "codex", "task", "start", "login", "--expect", String(created.data.revision)]);
  expect(started.status).toBe(0);
  expect(started.data.sessionCreated).toBe(true);
  const rev = String((started.data.task as Record<string, unknown>).revision);

  // 列出本机会话
  const sessions = run(["session", "list"]);
  expect(sessions.status).toBe(0);
  expect((sessions.data.sessions as unknown[]).length).toBe(1);

  // 免手写 JSON、免手抄 --session 直接记录结构化验证证据
  const ck = run([
    "checkpoint",
    "login",
    "--type",
    "verify",
    "--expect",
    rev,
    "--key",
    "verify-1",
    "--summary",
    "核心单测全部通过",
    "--check",
    "pnpm test: 18 passed",
    "--unverified",
    "未测真实生产网关",
    "--changed",
    "src/login.ts",
  ]);
  expect(ck.status).toBe(0);
  expect(ck.data.sessionSource).toBe("task-bound");
  expect(ck.data).toHaveProperty("event.evidence.checks", ["pnpm test: 18 passed"]);

  // 禁止通过 checkpoint --type done 绕过 task finish
  expect(run(["checkpoint", "login", "--type", "done", "--expect", rev, "--summary", "bad"]).status).toBe(1);

  // 禁止混用 --input 与内联证据参数
  writeAtomic(root, "tmp-ck.json", JSON.stringify({ schemaVersion: 1, key: "k", type: "checkpoint", summary: "s", expectedRevision: rev }));
  expect(run(["checkpoint", "login", "--input", path.join(root, "tmp-ck.json"), "--check", "x"]).data).toHaveProperty("error.code", "INVALID_DATA");

  // verify 视图隐藏 Plan 与前任 summary，保留客观检查线索
  const verifyCtx = run(["context", "login", "--view", "verify"]);
  expect(verifyCtx.status).toBe(0);
  expect(verifyCtx.stdout).not.toContain("核心单测全部通过");
  expect(verifyCtx.stdout).not.toContain("实施计划");
  expect(verifyCtx.stdout).toContain("src/login.ts");
  expect(verifyCtx.stdout).toContain("未测真实生产网关");

  // 第二个窗口也绑到同一任务时，无 --session 立即触发 SESSION_AMBIGUOUS
  const s2 = run(["--platform", "claude", "session", "new"]);
  const started2 = run(["--session", String(s2.data.id), "task", "start", "login", "--expect", rev]);
  expect(started2.status).toBe(0);
  const rev2 = String((started2.data.task as Record<string, unknown>).revision);
  expect(run(["checkpoint", "login", "--expect", rev2, "--summary", "ambiguous"]).data).toHaveProperty("error.code", "SESSION_AMBIGUOUS");

  // 显式传 --session 正常结束任务
  expect(
    run(["--session", String(s2.data.id), "task", "finish", "login", "--expect", rev2, "--summary", "验收完成", "--key", "done-1"]).status,
  ).toBe(0);
  expect(run(["task", "show", "login"]).data).toHaveProperty("meta.status", "done");
}, 30_000);

it("supports local recall, read, and built-in collaboration guide", () => {
  run(["init"]);
  writeAtomic(root, ".pinni/spec/index.md", "# 知识目录\n- `.pinni/spec/auth.md`: 鉴权规则\n");
  writeAtomic(root, ".pinni/spec/auth.md", "# 鉴权规则\n\n## Token 过期\n访问令牌有效期 15 分钟。\n");

  const recalled = run(["recall", "令牌 有效期"]);
  expect(recalled.status).toBe(0);
  const hits = recalled.data.hits as { ref: string; path: string }[];
  expect(hits[0].path).toBe(".pinni/spec/auth.md");

  const readRes = run(["read", hits[0].ref, "--text"]);
  expect(readRes.status).toBe(0);
  expect(readRes.stdout).toContain("15 分钟");

  const guide = run(["guide", "collaboration", "--text"]);
  expect(guide.status).toBe(0);
  expect(guide.stdout).toContain("Pinni 大型任务多智能体编排指南");
  expect(guide.stdout).toContain("同级主力模型");
});
