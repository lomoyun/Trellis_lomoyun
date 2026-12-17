import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readText, readTrace, writeAtomic } from "@pinni/core";
import { git } from "../src/git.js";

const migrateScript = fileURLToPath(new URL("../../../scripts/migrate-to-pinni.mjs", import.meta.url));
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-migrate-script-"));
  git(root, ["init", "-q"]);
  git(root, ["config", "user.name", "Alice"]);
  git(root, ["config", "user.email", "alice@example.test"]);
});
afterEach(async () => {
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it("previews without writing and cleanly migrates a .tll project to .pinni preserving trace bytes", () => {
  const traceLine = JSON.stringify({
    schemaVersion: 1,
    key: "k1",
    type: "verify",
    summary: "ok",
    expectedRevision: "r1",
    evidence: { checks: ["passed"] },
    id: "ev-1",
    task: "demo",
    session: "sess-1",
    seq: 1,
    at: "2026-09-11T00:00:00.000Z",
    actor: { human: "Alice", platform: "codex" },
    revision: "r1",
    snapshots: { ".tll/tasks/demo/task.md": "old" },
    requestHash: "h1",
  });
  writeAtomic(root, ".tll/config.yaml", "schemaVersion: 1\nproduct: tll\ncontextBudget: 8192\nautoCommit: off\n");
  writeAtomic(root, ".tll/.gitignore", "/.local/\n*.custom-tmp\n");
  writeAtomic(root, ".tll/.lite-templates.json", JSON.stringify({ schemaVersion: 1, hashes: {}, platforms: ["codex", "cursor"], hooks: [] }));
  writeAtomic(
    root,
    ".tll/tasks/demo/task.md",
    "---\nschemaVersion: 1\nid: demo\ntitle: Demo\ncreator: Alice\nowner: Alice\nstatus: done\ncreatedAt: 2026-09-11T00:00:00.000Z\nupdatedAt: 2026-09-11T00:00:00.000Z\n---\n# Demo\n\n<!-- tll:plan -->\n- [x] S1\n",
  );
  writeAtomic(root, ".tll/tasks/demo/trace/sess-1.jsonl", `${traceLine}\n`);
  writeAtomic(root, "AGENTS.md", "# My Custom Team Header\n\n<!-- TLL:START -->\nold tll\n<!-- TLL:END -->\n");
  writeAtomic(root, ".cursor/rules/tll.mdc", "old rule\n");

  const dry = spawnSync(process.execPath, [migrateScript, root, "--dry-run"], { encoding: "utf8", windowsHide: true });
  expect(dry.status, dry.stderr).toBe(0);
  expect(fs.existsSync(path.join(root, ".tll"))).toBe(true);
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);

  const applied = spawnSync(process.execPath, [migrateScript, root, "--apply", "-u", "Alice"], { encoding: "utf8", windowsHide: true });
  expect(applied.status, applied.stderr).toBe(0);
  expect(fs.existsSync(path.join(root, ".tll"))).toBe(false);
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(true);
  expect(readText(root, ".pinni/config.yaml")).toContain("product: pinni");
  expect(readText(root, ".pinni/config.yaml")).toContain("contextBudget: 8192");
  expect(readText(root, ".pinni/.gitignore")).toContain("*.custom-tmp");
  expect(readText(root, ".gitignore")).toContain(".pinni/.local/");
  expect(readText(root, "AGENTS.md")).toContain("My Custom Team Header");
  expect(readText(root, "AGENTS.md")).toContain("<!-- PINNI:START -->");
  expect(readText(root, "AGENTS.md")).not.toContain("<!-- TLL:START -->");
  expect(fs.existsSync(path.join(root, ".cursor/rules/tll.mdc"))).toBe(false);
  expect(fs.existsSync(path.join(root, ".cursor/rules/pinni.mdc"))).toBe(true);
  expect(readTrace(root, "demo")).toHaveLength(1);
});

it("refuses migration when .pinni already exists or old locks remain", () => {
  writeAtomic(root, ".tll/config.yaml", "schemaVersion: 1\nproduct: tll\n");
  writeAtomic(root, ".tll/.local/locks/project.lock", "{}");
  const locked = spawnSync(process.execPath, [migrateScript, root, "--dry-run"], { encoding: "utf8", windowsHide: true });
  expect(locked.status).toBe(1);
  expect(locked.stderr).toContain("旧锁文件");
});
