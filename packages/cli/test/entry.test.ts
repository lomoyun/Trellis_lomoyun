import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { bindSession, createSession, createTask, hash, json, readText, writeAtomic } from "@pinni/core";
import { COLLABORATION_GUIDE, ENTRY, HOOK_PLATFORMS, hookOutput } from "../src/platforms.js";
import { install } from "../src/templates.js";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-entry-"));
});
afterEach(async () => {
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10 });
});

function snapshot(directory = root): Record<string, string> {
  return Object.fromEntries(
    fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(directory, entry.name);
      return entry.isDirectory() ? Object.entries(snapshot(full)) : [[path.relative(root, full), fs.readFileSync(full).toString("base64")]];
    }),
  );
}

it("generates a concise plain-Chinese AGENTS.md under 3 KiB with no hardcoded model names", () => {
  install(root, { platforms: ["codex"] });
  const text = readText(root, "AGENTS.md") ?? "";
  expect(Buffer.byteLength(ENTRY)).toBeLessThanOrEqual(3 * 1024);
  expect(text).not.toContain("gpt-5.6-sol");
  expect(text).not.toContain(".trellis");
  for (const phrase of [
    "说人话",
    "什么时候不用 Pinni",
    "什么时候建 Task",
    "中立接力",
    "pinni context <id> --view verify",
    "pinni recall",
    "pinni guide collaboration --text",
    "绝不主动 push",
  ]) {
    expect(text).toContain(phrase);
  }
  expect(COLLABORATION_GUIDE).toContain("同级主力模型");
  expect(COLLABORATION_GUIDE).toContain("次一级主力代码模型");
  expect(COLLABORATION_GUIDE).toContain("熔断");
});

it("upgrades a hash-matching previous Pinni entry without replacing local or user content", () => {
  install(root, { user: "alice", platforms: ["codex"] });
  const oldBlock = "<!-- PINNI:START -->\n# Pinni old\n<!-- PINNI:END -->";
  const previous = `# Team rules\n\n${oldBlock}\n\nKeep this footer.\n`;
  const manifest = JSON.parse(readText(root, ".pinni/.pinni-templates.json") ?? "{}");
  manifest.hashes["AGENTS.md#block"] = hash(oldBlock);
  writeAtomic(root, "AGENTS.md", previous);
  writeAtomic(root, ".pinni/.pinni-templates.json", json(manifest));
  writeAtomic(root, ".pinni/project.md", "# Actual project\nPreserve our commands.\n");
  const localUser = readText(root, ".pinni/.local/user.json");
  const before = snapshot();
  const preview = install(root, { dryRun: true });
  expect(preview.conflicts).toEqual([]);
  expect((preview.changes as { path: string }[]).map((change) => change.path).sort()).toEqual([".pinni/.pinni-templates.json", "AGENTS.md"]);
  expect(snapshot()).toEqual(before);
  install(root);
  expect(readText(root, "AGENTS.md")).toBe(`# Team rules\n\n<!-- PINNI:START -->\n${ENTRY}<!-- PINNI:END -->\n\nKeep this footer.\n`);
  expect(readText(root, ".pinni/.local/user.json")).toBe(localUser);
  expect(readText(root, ".pinni/project.md")).toContain("Preserve our commands.");
  expect(install(root, { dryRun: true }).changes).toEqual([]);
});

it.each(HOOK_PLATFORMS)("shares the generated entry with the read-only %s hook and honors verify session view", (platform) => {
  const output = hookOutput(root, platform, {});
  const hook = output.hookSpecificOutput as { additionalContext: string } | undefined;
  const text = platform === "cursor" ? output.additional_context : hook?.additionalContext;
  expect(text).toBeTypeOf("string");
  expect(String(text).startsWith(ENTRY)).toBe(true);
  expect(fs.readdirSync(root)).toEqual([]);

  // 绑定 verify 视图会话时，首轮 hook 注入即隔离 Plan
  const task = createTask(root, { id: "vcheck", title: "Verify Hook", actor: "alice", prd: "## 验收\nMust pass", plan: "HIDDEN_PLAN_SECRET" });
  const sess = createSession(root, { human: "alice", platform }, { nativeId: "nat-1", view: "verify" });
  bindSession(root, sess.id, task.meta.id);
  const vOut = hookOutput(root, platform, { session_id: "nat-1" });
  const vHook = vOut.hookSpecificOutput as { additionalContext: string } | undefined;
  const vText = String(platform === "cursor" ? vOut.additional_context : vHook?.additionalContext);
  expect(vText).toContain("Must pass");
  expect(vText).not.toContain("HIDDEN_PLAN_SECRET");
});
