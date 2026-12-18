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
  const commands = ["tll hook --platform claude", "trellis-lite hook --platform claude", "python .claude/hooks/session-start.py", "echo custom"].map((command) => ({ command }));
  writeAtomic(root, ".claude/settings.json", json({ theme: "dark", hooks: { SessionStart: [{ matcher: "startup", hooks: commands }] } }));
  const custom = { command: "my-trellis-lite hook --platform cursor", timeout: 20 };
  writeAtomic(root, ".cursor/hooks.json", json({ version: 1, hooks: { sessionStart: [{ command: "trellis-lite hook --platform=cursor" }, custom] } }));
  const legacyIgnore = ".tll/.local/\r\n.trellis/.local/\r\n";
  writeAtomic(root, ".gitignore", legacyIgnore);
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
  expect(readText(root, ".gitignore")).toContain(legacyIgnore);
  expect(readText(root, "AGENTS.md")).toContain("footer");
  expect(readText(root, "AGENTS.md")).not.toContain("TLL:START");
  expect(readText(root, ".cursor/rules/tll.mdc")).toBeNull();
  expect(readText(root, ".cursor/rules/pinni.mdc")).toContain("AGENTS.md");
  expect(JSON.parse(readText(root, ".claude/settings.json") ?? "{}")).toEqual({ theme: "dark", hooks: { SessionStart: [{ matcher: "startup", hooks: [{ command: "echo custom" }] }] } });
  expect(JSON.parse(readText(root, ".cursor/hooks.json") ?? "{}")).toEqual({ version: 1, hooks: { sessionStart: [custom] } });
  expect(install(root, { dryRun: true }).changes).toEqual([]);
});

it("keeps the previous root ignore opt-out and the original template record", () => {
  const legacy = json({ platforms: ["codex"], rootGitignore: false });
  writeAtomic(root, ".trellis/.lite-templates.json", legacy);
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(readText(root, ".pinni/history/lite-templates.json")).toBe(legacy);
  expect(install(root).changed).toEqual([]);
  expect(readText(root, ".gitignore")).toBeNull();
  expect(readText(root, ".pinni/.gitignore")).toBe("/.local/\n");
});

it("accepts legacy Trellis file ownership and preserves text outside the old block", () => {
  const block = "<!-- TRELLIS:START -->\r\nold\r\n<!-- TRELLIS:END -->";
  const claude = `team rules\n${block}\nfooter`;
  writeAtomic(root, ".trellis/.template-hashes.json", json({
    __version: 2, hashes: { "AGENTS.md": hash(`${block}\n`), "CLAUDE.md": hash(claude) },
  }));
  writeAtomic(root, "AGENTS.md", `custom\r\n${block}\r\nextra\r\n`);
  writeAtomic(root, "CLAUDE.md", claude);
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(readText(root, "AGENTS.md")).toContain("custom\r\n\r\nextra\r\n<!-- PINNI:START -->");
  expect(readText(root, "CLAUDE.md")).toContain("team rules\n\nfooter\n<!-- PINNI:START -->");
});

it.each([
  [".codex/hooks.json", json({ hooks: { SessionStart: [{ hooks: [{ command: "trellis-lite hook --platform codex && my-tool" }] }] } }), "混合 Hook"],
  [".cursor/rules/trellis-lite.mdc", "custom legacy Cursor rules\n", "自定义规则"],
  [".cursor/rules/pinni.mdc", "custom Pinni Cursor rules\n", "Custom platform rule"],
  [".tll/history/tll-config.yaml", "unrelated backup\n", "备份冲突"],
  [".tll/.pinni-templates.json", json({ schemaVersion: 1, hashes: {}, platforms: [], hooks: [] }), "清单冲突"],
  ["AGENTS.md", "<!-- TLL:START -->\ncustom\n<!-- TLL:START -->\n<!-- TLL:END -->", "标记"],
  ["AGENTS.md", "header\n<!-- TLL:START -->\ncustom\n<!-- TLL:END -->\nfooter", "自定义内容合并到区块外"],
  ["CLAUDE.md", "<!-- TRELLIS-LITE:START -->\ncustom\n<!-- TRELLIS-LITE:END -->", "自定义内容合并到区块外"],
])("rejects ambiguous or customized %s before moving the source", (key, text, reason) => {
  const config = "product: tll\ncustom: keep\n";
  writeAtomic(root, ".tll/config.yaml", config);
  writeAtomic(root, ".tll/.lite-templates.json", json({ platforms: ["cursor"] }));
  writeAtomic(root, key, text);
  const files = fs.readdirSync(root, { recursive: true });
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(reason);
  expect(fs.readdirSync(root, { recursive: true })).toEqual(files);
  expect(readText(root, key)).toBe(text);
  expect(readText(root, ".tll/config.yaml")).toBe(config);
});

it("refuses an edited legacy Trellis block without changing either external text or hooks", () => {
  const original = "<!-- TRELLIS:START -->\noriginal\n<!-- TRELLIS:END -->\n";
  const edited = `keep\n${original.replace("original", "local rules")}`;
  const hooks = json({ hooks: { sessionStart: [{ command: "trellis-lite hook --platform cursor" }, { command: "custom" }] } });
  writeAtomic(root, ".trellis/.template-hashes.json", json({ __version: 2, hashes: { "AGENTS.md": hash(original) } }));
  writeAtomic(root, "AGENTS.md", edited);
  writeAtomic(root, ".cursor/hooks.json", hooks);
  expect(run().stderr).toContain("AGENTS.md：旧受管段已被修改");
  expect(readText(root, "AGENTS.md")).toBe(edited);
  expect(readText(root, ".cursor/hooks.json")).toBe(hooks);
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
});

it.each([
  [".tll", ".tll/history"], [".trellis", ".trellis/history"],
  [".tll", ".cursor"], [".trellis", ".cursor/rules"],
])("checks internal and platform write parents before moving %s when %s is a file", (source, parent) => {
  const config = "custom: keep\n";
  writeAtomic(root, `${source}/config.yaml`, config);
  writeAtomic(root, `${source}/.lite-templates.json`, json({ platforms: ["cursor"] }));
  writeAtomic(root, parent, "ordinary file");
  const files = fs.readdirSync(root, { recursive: true });
  for (const mode of ["--dry-run", "--apply"]) {
    const result = run(mode);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/不是目录|ENOTDIR/);
    expect(fs.readdirSync(root, { recursive: true })).toEqual(files);
    expect(readText(root, `${source}/config.yaml`)).toBe(config);
    expect(readText(root, parent)).toBe("ordinary file");
  }
});

it.each([
  [".claude/hooks/session-start.py", ".claude/settings.json", json({ hooks: { SessionStart: [{ hooks: [{ command: "python .claude/hooks/session-start.py" }] }] } })],
  [".pi/extensions/trellis/index.ts", ".pi/settings.json", json({ extensions: ["./extensions/trellis/index.ts"] })],
  [".pi/extensions/trellis/custom.ts", ".pi/settings.json", json({ extensions: ["./extensions/trellis"] })],
])("refuses to detach an unowned runtime: %s", (runtime, settings, config) => {
  writeAtomic(root, ".trellis/project.md", "keep");
  writeAtomic(root, settings, config);
  writeAtomic(root, runtime, "custom script\r\n");
  const files = fs.readdirSync(root, { recursive: true });
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("更新注册项");
  expect(fs.readdirSync(root, { recursive: true })).toEqual(files);
  expect(readText(root, runtime)).toBe("custom script\r\n");
  expect(readText(root, settings)).toBe(config);
});

it("detaches verified legacy scripts and keeps separate custom registrations", () => {
  const hook = ".claude/hooks/session-start.py";
  const extension = ".pi/extensions/trellis/index.ts";
  const hashes = { [hook]: hash("old hook\n"), [extension]: hash("old extension") };
  writeAtomic(root, ".trellis/.template-hashes.json", json({ __version: 2, hashes }));
  writeAtomic(root, hook, "old hook\r\n");
  writeAtomic(root, extension, "old extension");
  const custom = { command: "echo custom" };
  writeAtomic(root, ".claude/settings.json", json({ hooks: { SessionStart: [{ command: `python3 ./${hook}` }, custom] } }));
  writeAtomic(root, ".pi/settings.json", json({ extensions: ["./extensions/trellis", "./extensions/custom/index.ts"] }));
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(readText(root, hook)).toBeNull();
  expect(readText(root, extension)).toBeNull();
  expect(readText(root, ".claude/settings.json")).toBe(json({ hooks: { SessionStart: [custom] } }));
  expect(readText(root, ".pi/settings.json")).toBe(json({ extensions: ["./extensions/custom/index.ts"] }));
});

it("detects case-insensitive transaction collisions before directory rename", () => {
  const files = [".tll/scripts/old.py", ".tll/scripts/OLD.py"];
  for (const key of files) writeAtomic(root, key, "old");
  writeAtomic(root, ".tll/.template-hashes.json", json({ hashes: Object.fromEntries(files.map((key) => [key, hash("old")])) }));
  expect(run().stderr).toContain("目标路径冲突");
  for (const key of files) expect(readText(root, key)).toBe("old");
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
});

it("checks both plans even for a task already converted to schema version 1", () => {
  const dir = ".tll/tasks/old";
  writeAtomic(root, `${dir}/task.json`, json({
    schemaVersion: 1, id: "old", title: "Old", creator: "alice", owner: "alice",
    status: "done", createdAt: "unknown", updatedAt: "unknown",
  }));
  writeAtomic(root, `${dir}/plan.md`, "plan");
  writeAtomic(root, `${dir}/implement.md`, "different");
  expect(run().stderr).toContain("plan.md 与 implement.md 冲突");
  expect(readText(root, `${dir}/implement.md`)).toBe("different");
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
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

it("previews and applies a Trellis migration end-to-end via the friendly wrapper script", () => {
  const wrapper = fileURLToPath(new URL("../../../scripts/migrate.mjs", import.meta.url));
  writeAtomic(root, ".trellis/config.yaml", "product: trellis-lite\n");
  writeAtomic(root, ".trellis/spec/rule.md", "# 业务规则\n保留兼容。\n");
  writeAtomic(root, ".trellis/tasks/old/task.json", json({ title: "Legacy", status: "completed", assignee: "alice" }));
  writeAtomic(root, ".trellis/tasks/old/prd.md", "旧需求");
  writeAtomic(root, ".trellis/workflow.md", "legacy workflow");

  const preview = spawnSync(process.execPath, [wrapper, root], { encoding: "utf8", windowsHide: true });
  expect(preview.status, preview.stderr).toBe(0);
  expect(preview.stdout).toContain("检测到旧目录：.trellis");
  expect(preview.stdout).toContain("--apply");
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);

  const applied = spawnSync(process.execPath, [wrapper, root, "--apply", "--user", "alice"], { encoding: "utf8", windowsHide: true });
  expect(applied.status, applied.stderr).toBe(0);
  expect(applied.stdout).toContain("迁移完成");
  expect(applied.stdout).toContain("已初始化：是");
  expect(applied.stdout).toContain("登记用户：alice");
  expect(applied.stdout).toContain(".pinni/workflow.md");
  expect(readText(root, ".pinni/spec/rule.md")).toContain("保留兼容");
  expect(readTask(root, "old").meta.status).toBe("done");
});
