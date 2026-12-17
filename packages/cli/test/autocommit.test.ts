import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it } from "vitest";
import { bindSession, checkpoint, createSession, createTask, hash, json, readTrace, writeAtomic, type Session, type TraceEvent } from "@pinni/core";
import { autoCommit, attributeFiles } from "../src/autocommit.js";
import { git, gitHead, gitIdentity, stagedPaths } from "../src/git.js";
import { grantPolicy, revokePolicy } from "../src/policy.js";
import { install } from "../src/templates.js";

let root: string;
let session: Session;
let event: TraceEvent;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-commit-"));
  git(root, ["init", "-q"]);
  git(root, ["config", "user.name", "Alice"]);
  git(root, ["config", "user.email", "alice@example.test"]);
  install(root);
  const task = createTask(root, { id: "demo", title: "Task", actor: "Alice" });
  session = bindSession(root, createSession(root, { human: "Alice", platform: "codex" }).id, "demo");
  git(root, ["add", "--", "AGENTS.md", ".gitignore", ".pinni"]);
  git(root, ["commit", "-qm", "fixture"]);
  event = checkpoint(root, "demo", {
    session,
    input: { schemaVersion: 1, key: "first", type: "checkpoint", summary: "First checkpoint", expectedRevision: task.revision },
  });
});
afterEach(async () => {
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function authorize(scope = "records"): void {
  grantPolicy(root, { scope, duration: "session", session: session.id, ack: "allow-local-commits" });
}

it("is off by default and revocation disables commits", () => {
  const head = gitHead(root);
  expect(autoCommit(root, event, { session }).status).toBe("off");
  authorize();
  revokePolicy(root);
  expect(autoCommit(root, event, { session }).status).toBe("off");
  expect(gitHead(root)).toBe(head);
});

it("does not inherit pre-Pinni auto-commit grants", () => {
  writeAtomic(
    root,
    `.pinni/.local/policies/${hash(gitIdentity(root))}.json`,
    json({ schemaVersion: 1, product: "tll", identity: gitIdentity(root), scope: "task", duration: "repo-user", grantedAt: "before" }),
  );
  expect(autoCommit(root, event, { session }).status).toBe("off");
  expect(stagedPaths(root)).toEqual([]);
});

it("skips session-scoped auto-commit when session was auto-resolved without explicit --session", () => {
  authorize();
  const res = autoCommit(root, event, { session, sessionSource: "task-bound" });
  expect(res.status).toBe("skipped");
  expect(res.reason).toContain("explicit --session");
});

it("commits only this task's records, never unrelated work or local permissions", () => {
  authorize();
  writeAtomic(root, "unrelated.txt", "user work");
  expect(autoCommit(root, event, { session, sessionSource: "explicit" }).status).toBe("committed");
  expect(git(root, ["show", "--pretty=format:", "--name-only", "HEAD"])).toBe(`.pinni/tasks/demo/trace/${session.id}.jsonl`);
  expect(git(root, ["ls-files", ".pinni/.local"])).toBe("");
  expect(git(root, ["status", "--porcelain"])).toContain("unrelated.txt");
});

it("does not touch pre-existing staged changes", () => {
  authorize();
  writeAtomic(root, "user.txt", "staged user work");
  git(root, ["add", "--", "user.txt"]);
  const before = git(root, ["diff", "--cached"]);
  expect(autoCommit(root, event, { session, sessionSource: "explicit" }).status).toBe("skipped");
  expect(git(root, ["diff", "--cached"])).toBe(before);
});

it("skips initially dirty/mixed code files and refuses attribution from a different task", () => {
  authorize("task");
  writeAtomic(root, "code.ts", "user edit before task");
  attributeFiles(root, session, "demo", ["code.ts"]);
  writeAtomic(root, "code.ts", "user and agent edits");
  expect(autoCommit(root, event, { session, sessionSource: "explicit", files: ["code.ts"] }).status).toBe("skipped");
  expect(stagedPaths(root)).toEqual([]);

  // 切换任务后不能继承旧任务归属
  attributeFiles(root, session, "other-task", ["clean-new.ts"]);
  writeAtomic(root, "clean-new.ts", "export const a = 1;\n");
  expect(autoCommit(root, event, { session, sessionSource: "explicit", files: ["clean-new.ts"] }).status).toBe("skipped");
});

it("commits explicitly attributed files that were absent at task start", () => {
  authorize("task");
  attributeFiles(root, session, "demo", ["new-code.ts"]);
  writeAtomic(root, "new-code.ts", "export const value = 1;\n");
  expect(autoCommit(root, event, { session, sessionSource: "explicit", files: ["new-code.ts"] }).status).toBe("committed");
  expect(git(root, ["show", "--pretty=format:", "--name-only", "HEAD"])).toContain("new-code.ts");
});

it("preserves checkpoint and allows retry after commit-hook failure", () => {
  authorize();
  const hookDir = path.join(root, "test-hooks");
  fs.mkdirSync(hookDir);
  fs.writeFileSync(path.join(hookDir, "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  git(root, ["config", "core.hooksPath", hookDir]);
  const head = gitHead(root);
  expect(autoCommit(root, event, { session, sessionSource: "explicit" }).status).toBe("failed");
  expect(readTrace(root, "demo")).toHaveLength(1);
  expect(gitHead(root)).toBe(head);
  git(root, ["config", "--unset", "core.hooksPath"]);
  expect(autoCommit(root, event, { session, sessionSource: "explicit" }).status).toBe("committed");
});
