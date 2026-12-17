import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hash, readKnowledgeRefs, recallKnowledge, writeAtomic } from "../src/index.js";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-knowledge-")); });
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

it("matches English identifiers at component boundaries without finding arbitrary substrings", () => {
  writeAtomic(root, "docs/noise.md", "# client click rapid\nxCLI CLI2 preAPI APIs");
  writeAtomic(root, "docs/cli.md", "# CLI\n# @pinni/cli");
  writeAtomic(root, "docs/options.md", "# CLI_OPTIONS\n# 使用cli命令");
  writeAtomic(root, "docs/api.md", "# API\n# api-config");
  const headings = (query: string): string[] => recallKnowledge(root, query).results.map((hit) => hit.heading);
  expect(headings("cli")).toEqual(["CLI", "@pinni/cli", "CLI_OPTIONS", "使用cli命令"]);
  expect(headings("API")).toEqual(["API", "api-config"]);
});

it("ranks complete identifiers and paths above individual parts", () => {
  writeAtomic(root, "docs/parts.md", "# session_identifier\n# worker api config ts");
  writeAtomic(root, "docs/whole.md", "# Full\nSESSION_ID\n# Path\nworker/api-config.ts");
  const [full, partial] = recallKnowledge(root, "session_id").results;
  expect(full.heading).toBe("Full");
  expect(partial.heading).toBe("session_identifier");
  expect(partial.score).toBe(2); // Only the heading component 'session', not 'id' or 'session_id'.
  expect(full.score).toBeGreaterThan(partial.score);
  expect(recallKnowledge(root, "WORKER/api-config.ts").results.map((hit) => hit.heading)).toEqual(["Path", "worker api config ts"]);
});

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
  expect(readKnowledgeRefs(root, [ref]).results[0]).toEqual({ stale: true, ref, reason: "out_of_range" });
});

it("checks the referenced text independently and accepts legacy whole-document revisions", () => {
  const text = "# Alpha\r\nother\r\n# Policy\r\ncheck retry\r\n# Tail\r\nunrelated\r\n";
  writeAtomic(root, "docs/a.md", text);
  const { ref } = recallKnowledge(root, "check retry").results[0];
  const legacy = `docs/a.md:3-4#${hash(text).slice(0, 8)}`;
  expect(ref).toBe(`docs/a.md:3-4#${hash("# Policy\ncheck retry").slice(0, 8)}`);
  expect(readKnowledgeRefs(root, [legacy]).results[0]).toMatchObject({ stale: false, content: "# Policy\ncheck retry" });
  writeAtomic(root, "docs/a.md", text.replace("other", "new").replace("unrelated", "changed").replaceAll("\r\n", "\n"));
  expect(readKnowledgeRefs(root, [ref, legacy]).results).toEqual([
    expect.objectContaining({ ref, stale: false, content: "# Policy\ncheck retry" }),
    { ref: legacy, stale: true, reason: "modified" },
  ]);
  writeAtomic(root, "docs/a.md", text.replace("check retry", "no longer valid"));
  const missing = "docs/gone.md:1-2#12345678";
  expect(readKnowledgeRefs(root, [ref, missing]).results).toEqual([
    { ref, stale: true, reason: "modified" },
    { ref: missing, stale: true, reason: "missing" },
  ]);
});

it("weights phrases and identifiers over scattered matches and keeps the best two sections per document", () => {
  writeAtomic(root, "docs/api.md", [
    "# Examples", "retry then callback", "# Rules", "retry callback", "# Retry Callback",
    "worker/v2.RETRY_CODE", "# 幂等回调", "并发失败后写入",
  ].join("\n"));
  const result = recallKnowledge(root, "retry callback", { limit: 10 });
  expect(result).toMatchObject({ schemaVersion: 1, incomplete: false, warnings: [] });
  expect(result.results.map((item) => item.heading)).toEqual(["Retry Callback", "Rules"]);
  expect(recallKnowledge(root, "worker/v2.retry_code").results[0].heading).toBe("Retry Callback");
  expect(recallKnowledge(root, "worker/v2.retry_code[").results[0].heading).toBe("Retry Callback");
  expect(recallKnowledge(root, "并发写入").results[0].heading).toBe("幂等回调");
});

it("keeps fenced headings and supersession examples inside the containing section", () => {
  writeAtomic(root, "docs/fences.md", [
    "# Example", "````yaml", "status: superseded", "```", "# Fake", "````",
    "~~~", "superseded_by: ../bad.md", "# FakeAgain", "~~~", "## Real", "Done",
  ].join("\n"));
  const result = recallKnowledge(root, "Fake");
  expect(result.warnings).toEqual([]);
  expect(result.results).toHaveLength(1);
  expect(result.results[0]).toMatchObject({ heading: "Example", start: 1, end: 10, superseded: false });
});

it("centres excerpts on late phrase matches with readable line ranges for long sections", () => {
  writeAtomic(root, "docs/late.md", `# 调用\n回调重试\n${"开头的说明\n".repeat(1000)}回调重试 RETRY_ID\n后续文字\n`);
  const [hit] = recallKnowledge(root, "回调重试 RETRY_ID", { maxChars: 16 }).results;
  expect(hit.content).toContain("回调重试 RETRY_ID");
  expect(hit.truncated).toBe(true);
  expect(hit.start).toBeGreaterThan(1000);
  expect(hit.ref).toMatch(/^docs\/late\.md:\d+-\d+#[0-9a-f]{8}$/);
  expect(readKnowledgeRefs(root, [hit.ref]).results[0]).toMatchObject({
    stale: false, content: expect.stringContaining("回调重试 RETRY_ID"),
  });
});

it("anchors both excerpts on the late identifier rather than a substring near the start", () => {
  writeAtomic(root, "docs/cli.md", `# client\n${"click here\n".repeat(800)}use @pinni/cli\n`);
  const [hit] = recallKnowledge(root, "CLI", { maxChars: 22 }).results;
  expect(hit.content).toContain("@pinni/cli");
  expect(readKnowledgeRefs(root, [hit.ref]).results[0]).toMatchObject({
    stale: false, content: expect.stringContaining("@pinni/cli"),
  });
});

it("retains a late match within a single very long line using a Unicode focus offset", () => {
  const prefix = "📌İ".repeat(3000);
  const suffix = "后".repeat(5000);
  writeAtomic(root, "README.md", `# Long\n${prefix}needle${suffix}\n`);
  const [hit] = recallKnowledge(root, "needle").results;
  expect(hit.ref).toMatch(/^README\.md:2-2@6000#[0-9a-f]{8}$/);
  expect(hit.content).toContain("needle");
  expect([...hit.content]).toHaveLength(3000);
  const [read] = readKnowledgeRefs(root, [hit.ref]).results;
  expect(read).toMatchObject({ stale: false, content: expect.stringContaining("needle"), truncated: true });
  if (!read.stale) expect([...read.content]).toHaveLength(4000);
  expect(readKnowledgeRefs(root, [hit.ref], { maxChars: 6 }).results[0]).toMatchObject({ content: "needle" });
  writeAtomic(root, "README.md", `# Long\n${prefix}changed${suffix}\n`);
  expect(readKnowledgeRefs(root, [hit.ref]).results[0]).toEqual({ ref: hit.ref, stale: true, reason: "modified" });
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

it("discounts superseded hits and follows only successor metadata outside the scope", () => {
  const old = ".pinni/spec/a.md";
  writeAtomic(root, old, "status: superseded\nsuperseded_by: docs/new.md\n# contract");
  writeAtomic(root, ".pinni/spec/z.md", "# contract");
  writeAtomic(root, "docs/new.md", "superseded_by: next.mdx\n# contract");
  writeAtomic(root, "docs/next.mdx", "superseded_by: README.md\n# contract");
  writeAtomic(root, "README.md", "# contract");
  const spec = { scope: "spec" } as const;
  const { results, scanned } = recallKnowledge(root, "contract", spec);
  expect(scanned).toBe(2);
  expect(results.map((item) => item.path)).toEqual([".pinni/spec/z.md", old]);
  expect(results[0].score).toBeGreaterThan(results[1].score);
  expect(results[1]).toMatchObject({ superseded: true, superseded_by: "README.md" });
  const ref = results[1].ref;
  const info = { ref, superseded: true, superseded_by: "README.md" };
  expect(readKnowledgeRefs(root, [ref])).toMatchObject({
    schemaVersion: 1, warnings: [], results: [{ ...info, stale: false, content: "# contract" }],
  });
  writeAtomic(root, old, "status: superseded\nsuperseded_by: docs/new.md\n# changed");
  expect(readKnowledgeRefs(root, [ref]).results).toEqual([{ ...info, stale: true, reason: "modified" }]);
  writeAtomic(root, old, "superseded_by: docs/new.md");
  expect(readKnowledgeRefs(root, [ref]).results).toEqual([{ ...info, stale: true, reason: "out_of_range" }]);
  writeAtomic(root, old, "status: superseded\nsuperseded_by: docs/new.md\n# contract");
  writeAtomic(root, "README.md", "superseded_by: doc/current.md");
  writeAtomic(root, "doc/current.md", "# contract");
  expect(recallKnowledge(root, "contract", spec).results[1].superseded_by).toBeUndefined();
  const tooFar = readKnowledgeRefs(root, [ref]);
  expect(tooFar.results[0].superseded_by).toBeUndefined();
  expect(tooFar.warnings.join(" ")).toContain("三跳");
  writeAtomic(root, "docs/new.md", `superseded_by: ${old}`);
  expect(recallKnowledge(root, "contract", spec).results[1].superseded_by).toBeUndefined();
  const cycle = readKnowledgeRefs(root, [ref]);
  expect(cycle.results[0].superseded_by).toBeUndefined();
  expect(cycle.warnings.join(" ")).toContain("循环");
});

it("looks past the 300-body cap without adding the successor to ranking or the excerpt budget", () => {
  writeAtomic(root, ".pinni/spec/old.md", "superseded_by: doc/current.md\n# CapSuccessor");
  fs.mkdirSync(path.join(root, "docs"));
  for (let i = 0; i < 301; i++) fs.writeFileSync(path.join(root, "docs", `${i}.md`), "other");
  writeAtomic(root, "doc/current.md", "# CapSuccessor\nNew body");
  const result = recallKnowledge(root, "CapSuccessor", { maxChars: 14 });
  expect(result).toMatchObject({ scanned: 300, incomplete: true, results: [{
    path: ".pinni/spec/old.md", content: "# CapSuccessor", superseded: true, superseded_by: "doc/current.md",
  }] });
  expect(result.warnings).toEqual([expect.stringContaining("300")]);
});

it("reads shared successor headers once per command and stops at line 30, even across UTF-8 chunks", () => {
  for (const name of ["a", "b"]) {
    writeAtomic(root, `.pinni/spec/${name}.md`, "superseded_by: docs/bridge.md\n# Archive");
  }
  // Split the pin across chunks. The link is on line 30; the rest must not be decoded.
  const header = "x".repeat(4095) + "📌\r\n" + "\r\n".repeat(28) + "superseded_by: final.md\r\n";
  writeAtomic(root, "docs/bridge.md", header);
  fs.appendFileSync(path.join(root, "docs/bridge.md"), Buffer.alloc(128 * 1024, 0xff));
  writeAtomic(root, "docs/final.md", "\n".repeat(30) + "superseded_by: nonexistent.md\n" + "z".repeat(128 * 1024));
  const open = vi.spyOn(fs, "openSync");
  const read = vi.spyOn(fs, "readSync");
  const checkReads = (): void => {
    for (const name of ["bridge.md", "final.md"]) {
      expect(open.mock.calls.filter(([file]) => path.basename(String(file)) === name)).toHaveLength(1);
    }
    const bytes = read.mock.results.reduce((total, call) => total + Number(call.value), 0);
    expect(bytes).toBeGreaterThanOrEqual(Buffer.byteLength(header));
    expect(bytes).toBeLessThan(32 * 1024);
    open.mockClear();
    read.mockClear();
  };
  const found = recallKnowledge(root, "archive", { scope: "spec" });
  expect(found).toMatchObject({ scanned: 2, warnings: [] });
  expect(found.results.map((item) => item.superseded_by)).toEqual(["docs/final.md", "docs/final.md"]);
  checkReads();
  const retrieved = readKnowledgeRefs(root, found.results.map((item) => item.ref));
  expect(retrieved.warnings).toEqual([]);
  expect(retrieved.results.map((item) => item.superseded_by)).toEqual(["docs/final.md", "docs/final.md"]);
  checkReads();
});

it("warns on missing successors only for returned hits and never guesses for a missing source", () => {
  writeAtomic(root, "docs/old.md", "superseded_by: absent.md\n# Archive");
  writeAtomic(root, "docs/other.md", "superseded_by: unused.md\n# Unrelated");
  const found = recallKnowledge(root, "archive");
  expect(found.warnings).toEqual([expect.stringContaining("docs/absent.md")]);
  const ref = found.results[0].ref;
  const read = readKnowledgeRefs(root, [ref, "docs/absent.md:1-1#12345678"]);
  expect(read.warnings).toEqual([expect.stringContaining("docs/absent.md")]);
  expect(read.results[0]).toMatchObject({ stale: false, superseded: true, content: "# Archive" });
  expect(read.results[0].superseded_by).toBeUndefined();
  expect(read.results[1]).toEqual({ ref: "docs/absent.md:1-1#12345678", stale: true, reason: "missing" });
});

it("bounds UTF-8 scan sizes and total Unicode excerpt lengths", () => {
  writeAtomic(root, "README.md", "中".repeat(90000));
  writeAtomic(root, ".pinni/project.md", "📌 规则");
  fs.mkdirSync(path.join(root, "docs"));
  for (let i = 0; i < 301; i++) fs.writeFileSync(path.join(root, "docs", `${i}.md`), "规则");
  const result = recallKnowledge(root, "规则", { maxChars: 7 });
  expect(result.incomplete).toBe(true);
  expect(result.scanned).toBe(300);
  expect(result.warnings.join("\n")).toMatch(/README\.md.*256 KiB[\s\S]*300/);
  expect([...result.results.map((item) => item.content).join("")]).toHaveLength(7);
  const read = readKnowledgeRefs(root, result.results.map((item) => item.ref), { maxChars: 1 });
  expect(read.results[0]).toMatchObject({ content: "📌", truncated: true });
  expect(read.results[1]).toMatchObject({ content: "" });
});

it("warns on malformed or linked sources, continues scanning and rejects unsafe direct reads", () => {
  for (const key of ["../README.md", ".pinni/.local/a.md", ".pinni/tasks/task.md", "docs/node_modules/a.md", "docs/../a.md", ".git/a.md"]) {
    expect(() => readKnowledgeRefs(root, [`${key}:1-2#12345678`])).toThrow();
  }
  writeAtomic(root, "outside/secret.md", "Secret");
  fs.symlinkSync(path.join(root, "outside"), path.join(root, "docs"), "junction");
  writeAtomic(root, "doc/valid.md", "Secret Policy");
  writeAtomic(root, "doc/invalid.md", "superseded_by: ../outside/secret.md\nSecret");
  fs.writeFileSync(path.join(root, "doc", "corrupt.md"), Buffer.from([0xc3, 0x28]));
  fs.symlinkSync(path.join(root, "outside"), path.join(root, "doc", "linked"), "junction");
  const result = recallKnowledge(root, "Secret");
  expect(result.incomplete).toBe(true);
  expect(result.results.map((item) => item.path)).toEqual(["doc/valid.md", "doc/invalid.md"]);
  const invalid = result.results[1];
  expect(invalid.superseded).toBe(true);
  expect(invalid.superseded_by).toBeUndefined();
  expect(invalid.score).toBeLessThan(result.results[0].score);
  const read = readKnowledgeRefs(root, [invalid.ref]);
  expect(read.results[0]).toMatchObject({ stale: false, superseded: true, content: expect.stringContaining("Secret") });
  expect(read.results[0].superseded_by).toBeUndefined();
  expect(read.warnings).toEqual([expect.stringContaining("superseded_by")]);
  for (const key of ["docs", "doc/invalid.md", "doc/corrupt.md", "doc/linked"]) {
    expect(result.warnings.join("\n")).toContain(key);
  }
  expect(() => readKnowledgeRefs(root, ["docs/secret.md:1-1#12345678"])).toThrow("Symlink refused");
  expect(() => readKnowledgeRefs(root, ["doc/linked/secret.md:1-1#12345678"])).toThrow("Symlink refused");
});
