import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { hash, json, readTask, readText, writeAtomic } from "@pinni/core";
import { install } from "../src/templates.js";

let root: string;
const script = fileURLToPath(new URL("../../../scripts/migrate-to-pinni.mjs", import.meta.url));
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-migrate-")); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

function run(mode = "--apply") {
  return spawnSync(process.execPath, [script, root, mode], { encoding: "utf8", windowsHide: true });
}

it.each([".tll", ".trellis"])("previews without writing and preserves history, binary data, hooks and configuration from %s", (source) => {
  const config = "product: tll\ncustom: keep\ncontextBudget: 2048\n";
  const dir = `${source}/tasks/old`;
  writeAtomic(root, `${source}/config.yaml`, config);
  writeAtomic(root, `${source}/.gitignore`, "# Custom\r\n.runtime/");
  writeAtomic(root, `${dir}/task.json`, json({ title: "old", status: "in_progress", assignee: "alice", parent: "other", custom: 42 }));
  writeAtomic(root, `${dir}/prd.md`, "目标");
  writeAtomic(root, `${dir}/implement.md`, "- [ ] S1");
  const trace = '{"snapshotPath":".trellis/tasks/old/prd.md"}\r\n';
  writeAtomic(root, `${dir}/trace/history.jsonl`, trace);
  const bytes = Buffer.from([0, 255, 128, 10, 13]);
  fs.writeFileSync(path.join(root, dir, "asset.bin"), bytes);
  const block = "<!-- TLL:START -->\nold\n<!-- TLL:END -->";
  writeAtomic(root, "AGENTS.md", `custom\n${block}\nfooter`);
  writeAtomic(root, `${source}/.lite-templates.json`, json({ hashes: { "AGENTS.md#block": hash(block) }, platforms: ["cursor"] }));
  writeAtomic(root, ".cursor/rules/tll.mdc", "---\nalwaysApply: true\n---\nRead AGENTS.md for portable task context and handoff.\n");
  const commands = ["tll hook --platform claude", "python .claude/hooks/session-start.py", "echo custom"].map((command) => ({ command }));
  writeAtomic(root, ".claude/settings.json", json({ theme: "dark", hooks: { SessionStart: [{ hooks: commands }] } }));
  writeAtomic(root, `${source}/.local/transactions/one.json`, json({ state: "applied" }));
  const files = fs.readdirSync(root, { recursive: true });
  const preview = run("--dry-run");
  expect(preview.status, preview.stderr).toBe(0);
  expect(fs.readdirSync(root, { recursive: true })).toEqual(files);
  expect(readText(root, `${source}/config.yaml`)).toBe(config);
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).changed).toEqual(JSON.parse(preview.stdout).changes.map((item: { path: string }) => item.path));
  expect(readTask(root, "old")).toMatchObject({ format: "standard", plan: "- [ ] S1", meta: { parent: "other", status: "doing", custom: 42 } });
  expect(readText(root, ".pinni/tasks/old/trace/history.jsonl")).toBe(trace);
  expect(fs.readFileSync(path.join(root, ".pinni/tasks/old/asset.bin"))).toEqual(bytes);
  expect(readText(root, `.pinni/history/${source.slice(1)}-config.yaml`)).toBe(config);
  expect(readText(root, ".pinni/config.yaml")).toContain("custom: keep");
  expect(readText(root, ".pinni/.gitignore")).toBe("# Custom\r\n.runtime/\n/.local/\n");
  expect(readText(root, ".pinni/.local/transactions/one.json")).toBeNull();
  expect(readText(root, ".gitignore")).toContain(".pinni/.local/");
  expect(readText(root, "AGENTS.md")).toContain("footer");
  expect(readText(root, "AGENTS.md")).not.toContain("TLL:START");
  expect(readText(root, ".cursor/rules/tll.mdc")).toBeNull();
  expect(readText(root, ".cursor/rules/pinni.mdc")).toContain("AGENTS.md");
  expect(JSON.parse(readText(root, ".claude/settings.json") ?? "{}")).toEqual({ theme: "dark", hooks: { SessionStart: [{ hooks: [{ command: "echo custom" }] }] } });
  expect(install(root, { dryRun: true }).changes).toEqual([]);
});

it.each([".trellis/a", ".pinni/a", ".tll/.local/locks/project.lock", ".tll/.local/transactions/a.json", ".tll-migrate.lock"])("rejects unsafe state before a rename: %s", (file) => {
  writeAtomic(root, ".tll/project.md", "keep");
  writeAtomic(root, file, json({ state: "pending" }));
  expect(run().status).toBe(1);
  expect(readText(root, ".tll/project.md")).toBe("keep");
  expect(readText(root, ".pinni/project.md")).toBeNull();
});

it("refuses junctions and conflicting plans without moving any data", () => {
  writeAtomic(root, ".trellis/tasks/old/task.json", "{}");
  writeAtomic(root, ".trellis/tasks/old/implement.md", "one");
  writeAtomic(root, ".trellis/tasks/old/plan.md", "two");
  expect(run().stderr).toContain("implement.md");
  writeAtomic(root, "outside/keep.txt", "keep");
  fs.symlinkSync(path.join(root, "outside"), path.join(root, ".trellis/linked"), "junction");
  expect(run().stderr).toContain("Symlink refused");
  expect(readText(root, "outside/keep.txt")).toBe("keep");
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
});
