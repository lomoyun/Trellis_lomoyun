import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readText, writeAtomic } from "@pinni/core";
import { git } from "../src/git.js";

const bin = fileURLToPath(new URL("../bin/pinni.js", import.meta.url));
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-init-user-"));
  git(root, ["init", "-q"]);
  git(root, ["config", "user.name", "Git User"]);
  git(root, ["config", "user.email", "fixture@example.test"]);
});
afterEach(async () => {
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function run(args: string[]): { status: number | null; data: Record<string, unknown> } {
  const result = spawnSync(process.execPath, [bin, "--root", root, ...args], { encoding: "utf8", windowsHide: true });
  return { status: result.status, data: JSON.parse(result.stdout || "{}") };
}

it("registers the Git username locally without creating sessions or granting permissions", () => {
  expect(run(["init", "--platforms", "codex"]).status).toBe(0);
  expect(JSON.parse(readText(root, ".pinni/.local/user.json") ?? "null")).toEqual({ schemaVersion: 1, name: "Git User" });
  expect(fs.existsSync(path.join(root, ".pinni/.local/sessions"))).toBe(false);
  expect(run(["policy", "show"]).data.policy).toBeNull();
  expect(git(root, ["status", "--porcelain", "--ignored", "--untracked-files=all", "--", ".pinni/.local/user.json"])).toBe(
    "!! .pinni/.local/user.json",
  );
  expect(readText(root, ".pinni/config.yaml")).not.toContain("Git User");
});

it("supports -u and --user, preserves registration on repeat init and update", () => {
  expect(run(["init", "-u", "lomoyun"]).status).toBe(0);
  expect(run(["init"]).data.changed).toEqual([]);
  expect(run(["update"]).status).toBe(0);
  expect(readText(root, ".pinni/.local/user.json")).toContain("lomoyun");
  expect(run(["init", "--user", "张 三"]).status).toBe(0);
  expect(readText(root, ".pinni/.local/user.json")).toContain("张 三");
  expect(git(root, ["config", "user.name"])).toBe("Git User");
});

it("uses registered users for new tasks and sessions with temporary and session overrides", () => {
  expect(run(["init", "-u", "Alice"]).status).toBe(0);
  expect((run(["task", "new", "One", "--id", "one"]).data.meta as Record<string, unknown>).creator).toBe("Alice");
  const session = run(["--platform", "codex", "session", "new"]).data;
  expect(session.actor).toEqual({ human: "Alice", platform: "codex" });
  expect(run(["init", "-u", "Bob"]).status).toBe(0);
  expect((run(["--session", String(session.id), "task", "new", "Two", "--id", "two"]).data.meta as Record<string, unknown>).creator).toBe(
    "Alice",
  );
  expect(
    (run(["--session", String(session.id), "--actor", "Carol", "task", "new", "Three", "--id", "three"]).data.meta as Record<string, unknown>)
      .creator,
  ).toBe("Carol");
  expect((run(["session", "new"]).data.actor as Record<string, unknown>).human).toBe("Bob");
});

it("does not write identity during previews, read-only mode or template conflicts", () => {
  expect(run(["init", "-u", "Alice", "--dry-run"]).status).toBe(0);
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
  expect((run(["--read-only", "init", "-u", "Alice"]).data.error as Record<string, unknown>).code).toBe("READ_ONLY");
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
  expect(run(["init", "-u", "Alice"]).status).toBe(0);
  writeAtomic(root, "AGENTS.md", (readText(root, "AGENTS.md") ?? "").replace("说人话", "自定义冲突"));
  expect(run(["init", "-u", "Bob"]).status).toBe(1);
  expect(readText(root, ".pinni/.local/user.json")).toContain("Alice");
});

it("reports missing Git identity and rejects blank explicit names without initializing", () => {
  git(root, ["config", "user.name", ""]);
  expect((run(["init"]).data.error as Record<string, unknown>).code).toBe("USER_REQUIRED");
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
  expect(run(["init", "-u", "   "]).status).toBe(1);
  expect(run(["init", "-u", "Explicit"]).status).toBe(0);
});
