import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readKnowledgeRefs, recallKnowledge, writeAtomic } from "../src/index.js";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-knowledge-"));
});
afterEach(async () => {
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10 });
});

it("recalls Chinese and English knowledge across spec, project, README and docs while ignoring tasks and local state", () => {
  writeAtomic(root, ".pinni/project.md", "# 项目说明\n使用 pnpm check 做全量验证。\n");
  writeAtomic(
    root,
    ".pinni/spec/retry.md",
    "# 回调重试规范\n\n## 幂等规则\n只有上游保证幂等时，transient 回调失败最多尝试 2 次；permanent 失败禁止重试。\n",
  );
  writeAtomic(root, "README.md", "# Pinni\n## Quick Start\nRun pinni status to inspect health.\n");
  writeAtomic(root, "docs/architecture.md", "# Architecture\n## Storage\nAtomic fsync rename under .pinni/.\n");
  writeAtomic(root, ".pinni/tasks/secret/task.md", "回调重试 幂等 TASK_BODY_SHOULD_NOT_APPEAR\n");
  writeAtomic(root, ".pinni/.local/user.json", '{"name":"回调重试"}');

  const zh = recallKnowledge(root, "回调 幂等");
  expect(zh.hits.length).toBeGreaterThan(0);
  expect(zh.hits[0].path).toBe(".pinni/spec/retry.md");
  expect(zh.hits[0].section).toBe("幂等规则");
  expect(zh.hits[0].startLine).toBe(3);
  expect(JSON.stringify(zh)).not.toContain("TASK_BODY_SHOULD_NOT_APPEAR");

  const en = recallKnowledge(root, "fsync rename", { scope: "docs" });
  expect(en.hits).toHaveLength(1);
  expect(en.hits[0].path).toBe("docs/architecture.md");
});

it("reads refs accurately and detects stale refs after source modification", () => {
  writeAtomic(root, ".pinni/spec/api.md", "# API\n\n## 超时策略\n默认超时 5000ms。\n");
  const recalled = recallKnowledge(root, "超时策略");
  expect(recalled.hits).toHaveLength(1);
  const ref = recalled.hits[0].ref;

  const fresh = readKnowledgeRefs(root, [ref]);
  expect(fresh.items[0].stale).toBe(false);
  expect(fresh.items[0].content).toContain("默认超时 5000ms");

  writeAtomic(root, ".pinni/spec/api.md", "# API\n\n## 超时策略\n默认超时 8000ms。\n");
  const stale = readKnowledgeRefs(root, [ref]);
  expect(stale.items[0].stale).toBe(true);
  expect(stale.warnings.join(" ")).toContain("stale");
});

it("tracks superseded_by lineage safely and handles cycles without infinite recursion", () => {
  writeAtomic(
    root,
    ".pinni/spec/old-retry.md",
    "---\nstatus: superseded\nsuperseded_by: .pinni/spec/new-retry.md\n---\n# 旧重试规则\n回调失败最多重试 2 次。\n",
  );
  writeAtomic(root, ".pinni/spec/new-retry.md", "# 新重试规则\n回调失败最多重试 4 次。\n");

  const recalled = recallKnowledge(root, "重试规则");
  const oldHit = recalled.hits.find((h) => h.path === ".pinni/spec/old-retry.md");
  const newHit = recalled.hits.find((h) => h.path === ".pinni/spec/new-retry.md");
  expect(newHit).toBeDefined();
  expect(oldHit?.superseded).toBe(true);
  expect(oldHit?.supersededBy).toBe(".pinni/spec/new-retry.md");
  // 未废弃文档排在废弃文档之前
  expect(recalled.hits[0].path).toBe(".pinni/spec/new-retry.md");

  // 防环测试
  writeAtomic(root, ".pinni/spec/cycle-a.md", "status: superseded\nsuperseded_by: .pinni/spec/cycle-b.md\n# 环A\n测试防环\n");
  writeAtomic(root, ".pinni/spec/cycle-b.md", "status: superseded\nsuperseded_by: .pinni/spec/cycle-a.md\n# 环B\n测试防环\n");
  const cyc = recallKnowledge(root, "测试防环");
  expect(cyc.hits.length).toBe(2);
});

it("rejects refs outside allowed knowledge scope and skips symlinks", () => {
  writeAtomic(root, ".pinni/.local/secret.md", "secret");
  expect(() => readKnowledgeRefs(root, [".pinni/.local/secret.md"])).toThrow("outside allowed knowledge scope");
  expect(() => readKnowledgeRefs(root, ["../escape.md"])).toThrow();

  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-kb-out-"));
  try {
    writeAtomic(outside, "leak.md", "# Leak\nsecret keyword\n");
    fs.mkdirSync(path.join(root, ".pinni/spec"), { recursive: true });
    fs.symlinkSync(outside, path.join(root, ".pinni/spec/linked"), "junction");
    const res = recallKnowledge(root, "secret keyword");
    expect(res.hits).toEqual([]);
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
