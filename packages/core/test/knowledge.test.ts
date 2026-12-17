import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readKnowledgeRefs, recallKnowledge, writeAtomic } from "../src/index.js";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-knowledge-")); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

it("ranks headings, respects scopes, counts section lines and rejects stale refs", () => {
  writeAtomic(root, "docs/a.mdx", "# Read\nabc\n## Session_ID 并发写入\nend\n# Next\nabc\n");
  writeAtomic(root, ".pinni/spec/one.md", "# Other\nsession_id\n");
  writeAtomic(root, ".pinni/tasks/a/task.md", "session_id");
  const all = recallKnowledge(root, "session_ID");
  expect(all.results).toHaveLength(2);
  expect(all.results[0]).toMatchObject({ start: 3, end: 4, path: "docs/a.mdx" });
  const ref = all.results[0].ref;
  expect(ref).toMatch(/^docs\/a.mdx:3-4#[0-9a-f]{8}$/);
  expect(recallKnowledge(root, "发写", { scope: "docs" }).results[0].ref).toBe(ref);
  expect(recallKnowledge(root, "发写", { scope: "spec" }).results).toEqual([]);
  expect(readKnowledgeRefs(root, [ref]).results[0]).toMatchObject({ content: "## Session_ID 并发写入\nend", stale: false });
  writeAtomic(root, "docs/a.mdx", "new");
  expect(readKnowledgeRefs(root, [ref]).results[0]).toEqual({ stale: true, ref });
});

it("follows at most three successor hops and stops at cycles", () => {
  for (const [from, to] of [["a", "b"], ["b", "c"], ["c", "d"]]) {
    writeAtomic(root, `doc/${from}.md`, `---\nstatus: superseded\nsuperseded_by: "${to}.md"\n---\n# key_${from}`);
  }
  writeAtomic(root, "doc/d.md", "# New");
  expect(recallKnowledge(root, "key_a").results[0]).toMatchObject({ superseded: true, superseded_by: "doc/d.md" });
  writeAtomic(root, "doc/d.md", "superseded_by: a.md");
  expect(recallKnowledge(root, "key_a").results[0].superseded_by).toBeUndefined();
});

it("bounds UTF-8 scan sizes and total Unicode excerpt lengths", () => {
  writeAtomic(root, "README.md", "中".repeat(90000));
  writeAtomic(root, ".pinni/project.md", "📌 规则");
  fs.mkdirSync(path.join(root, "docs"));
  for (let i = 0; i < 301; i++) fs.writeFileSync(path.join(root, "docs", `${i}.md`), "规则");
  const result = recallKnowledge(root, "规则", { maxChars: 7 });
  expect(result.incomplete).toBe(true);
  expect(result.scanned).toBe(300);
  expect([...result.results.map((item) => item.content).join("")]).toHaveLength(7);
  const read = readKnowledgeRefs(root, result.results.map((item) => item.ref), { maxChars: 1 });
  expect(read.results[0]).toMatchObject({ content: "📌", truncated: true });
  expect(read.results[1]).toMatchObject({ content: "" });
});

it("refuses traversal, excluded files and linked directories", () => {
  for (const key of ["../README.md", ".pinni/.local/a.md", ".pinni/tasks/task.md", "docs/node_modules/a.md", "docs/../a.md", ".git/a.md"]) {
    expect(() => readKnowledgeRefs(root, [`${key}:1-2#12345678`])).toThrow();
  }
  writeAtomic(root, "outside/secret.md", "Secret");
  fs.symlinkSync(path.join(root, "outside"), path.join(root, "docs"), "junction");
  expect(() => recallKnowledge(root, "Secret")).toThrow("Symlink refused");
  expect(() => readKnowledgeRefs(root, ["docs/secret.md:1-1#12345678"])).toThrow("Symlink refused");
});
