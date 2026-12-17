import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { bindSession, checkpoint, createSession, createTask, hash, json, readText, writeAtomic } from "@pinni/core";
import { COLLABORATION_GUIDE, ENTRY, HOOK_PLATFORMS, hookOutput } from "../src/platforms.js";
import { install } from "../src/templates.js";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-entry-")); });
afterEach(async () => { await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10 }); });

function snapshot(directory = root): Record<string, string> {
  return Object.fromEntries(fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? Object.entries(snapshot(full)) : [[path.relative(root, full), fs.readFileSync(full).toString("base64")]];
  }));
}

it("keeps a short Chinese entry and loads collaboration guidance on demand", () => {
  install(root, { platforms: ["codex"] });
  const entry = readText(root, "AGENTS.md") ?? "";
  expect(Buffer.byteLength(ENTRY)).toBeLessThanOrEqual(1800);
  for (const rule of ["什么时候不用 Pinni", "什么时候建 Task", "--start --brief", "pinni task finish", "中立接力", "--view verify", "pinni guide collaboration", "禁止递归派发", "不主动 push"]) {
    expect(entry).toContain(rule);
  }
  expect(entry).not.toContain("六要素");
  expect(entry).toContain("next 仅供参考");
  expect(entry).toContain("按需在 .pinni/spec/ 记录代码看不出的业务规则与关键决策，不抄代码或目录结构。");
  expect(entry).not.toMatch(/index\.md|--spec|--tried/);
  expect(readText(root, ".pinni/project.md")).toBe("# 项目说明\n\n只记录项目背景、验证命令，以及代码表面看不出的全局开发要求与硬约束；\n不重复抄写代码或目录结构。\n");
  for (const rule of ["同级主力模型", "次一级主力代码模型", "轻量模型", "六要素", "连续 2 次返工失败"]) {
    expect(COLLABORATION_GUIDE).toContain(rule);
  }
  expect(fs.existsSync(path.join(root, ".pinni/spec"))).toBe(false);
});

it("upgrades a hash-matching previous entry without replacing local or user content", () => {
  install(root, { user: "alice", platforms: ["codex"] });
  const oldBlock = "<!-- PINNI:START -->\n# PINNI\n\nUse one main agent. PINNI stores shared project intent and evidence; it does\nnot prescribe thinking methods, spawn workers, read raw chats or run a daemon.\n<!-- PINNI:END -->";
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
  expect(install(root).changed).toEqual([]);
});

it("preserves a user-edited subagent model and all state on an update conflict", () => {
  install(root);
  const customized = (readText(root, "AGENTS.md") ?? "").replace("子 Agent 禁改", "子 Agent 使用 custom-model，禁改");
  expect(customized).toContain("custom-model");
  writeAtomic(root, "AGENTS.md", customized);
  const before = snapshot();
  expect(() => install(root, { dryRun: true })).toThrow("Modified managed block");
  expect(snapshot()).toEqual(before);
  expect(() => install(root)).toThrow("Modified managed block");
  expect(snapshot()).toEqual(before);
});

it.each(HOOK_PLATFORMS)("shares explicit dependencies across mapped %s views without writing or leaking review history", (platform) => {
  const spec = ".pinni/spec/limits.md";
  writeAtomic(root, spec, "LIMIT_RULE");
  const task = createTask(root, { id: "limits", title: "Limits", actor: "Alice", prd: "验收：保留边界", plan: "PRIVATE_PLAN", specs: [spec] });
  const writer = bindSession(root, createSession(root, { human: "Alice", platform }).id, "limits");
  checkpoint(root, "limits", { session: writer, input: {
    schemaVersion: 1, expectedRevision: task.revision, key: "a", type: "handoff", summary: "PRIVATE_SUMMARY",
    evidence: { tried: ["PRIVATE_TRIED"], next: ["PRIVATE_NEXT"] },
  } });
  for (const view of ["execute", "verify", "full"] as const) {
    bindSession(root, createSession(root, { human: "Bob", platform }, view, view).id, "limits");
    const before = snapshot();
    const output = JSON.stringify(hookOutput(root, platform, { session_id: view }));
    expect(output).toContain("LIMIT_RULE");
    expect(output).toContain("保留边界");
    if (view === "verify") expect(output).not.toMatch(/PRIVATE_|tried|rawEvidence|jsonl#/);
    else expect(output).toContain("PRIVATE_TRIED");
    expect(snapshot()).toEqual(before);
  }
});

it.each(HOOK_PLATFORMS)("keeps earlier review hints in the read-only %s hook after hidden advice", (platform) => {
  const task = createTask(root, { id: "review", title: "Review", actor: "Alice", prd: "验收条件", plan: "PRIVATE_PLAN" });
  const session = bindSession(root, createSession(root, { human: "Alice", platform }).id, "review");
  const input = { schemaVersion: 1 as const, expectedRevision: task.revision, summary: "PRIVATE_SUMMARY" };
  checkpoint(root, "review", { session, input: { ...input, key: "proof", type: "verify",
    evidence: { files: ["src/a.ts"], blockers: ["VPN"], unverified: ["mobile"], checks: ["PRIVATE_CHECK"] } } });
  checkpoint(root, "review", { session, input: { ...input, key: "status", type: "checkpoint",
    evidence: { tried: ["PRIVATE_TRIED"], next: ["PRIVATE_NEXT"] } } });
  checkpoint(root, "review", { session, input: { ...input, key: "relay", type: "handoff", evidence: { files: ["PRIVATE_FILE"] } } });
  bindSession(root, createSession(root, { human: "Bob", platform }, "reader", "verify").id, "review");
  const before = snapshot();
  const output = JSON.stringify(hookOutput(root, platform, { session_id: "reader" }));
  for (const hint of ["验收条件", "src/a.ts", "VPN", "mobile", ".jsonl#1", ".jsonl#2"]) expect(output).toContain(hint);
  expect(output).not.toMatch(/PRIVATE_|reportedChecks|rawEvidence|\.jsonl#3/);
  expect(snapshot()).toEqual(before);
});

it.each(HOOK_PLATFORMS)("shares the generated entry with the read-only %s hook", (platform) => {
  const output = hookOutput(root, platform, {});
  const hook = output.hookSpecificOutput as { additionalContext: string } | undefined;
  const text = platform === "cursor" ? output.additional_context : hook?.additionalContext;
  expect(text).toBeTypeOf("string");
  expect(String(text).startsWith(ENTRY)).toBe(true);
  expect(fs.readdirSync(root)).toEqual([]);
});
