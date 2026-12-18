import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindSession, checkpoint, context, createSession, createTask, writeAtomic } from "@pinni/core";
import { git } from "../src/git.js";
import { cli } from "../src/main.js";

vi.mock("node:child_process", { spy: true });

const bin = fileURLToPath(new URL("../bin/pinni.js", import.meta.url));
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-cli-budget-")); });
afterEach(async () => { await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10 }); });

it("keeps project and event summaries in built context and mapped read-only hooks", () => {
  const task = createTask(root, { id: "large", title: "Large", actor: "alice", prd: "验收".repeat(8000) });
  writeAtomic(root, ".pinni/project.md", "# Project\nUseful project context.\n");
  for (const platform of ["codex", "claude", "cursor"]) {
    const session = bindSession(root, createSession(root, { human: "alice", platform }, "native-fixture").id, "large");
    checkpoint(root, "large", { session, input: { schemaVersion: 1, key: platform, type: "verify", summary: `${platform} verification`, expectedRevision: task.revision, evidence: { log: "FULL_EVIDENCE_ONLY".repeat(2000) } } });
  }
  const before = fs.readdirSync(root, { recursive: true }).sort();
  for (const platform of ["context", "codex", "claude", "cursor"]) {
    const args = platform === "context" ? ["context", "large"] : ["--platform", platform, "hook"];
    const run = spawnSync(process.execPath, [bin, "--root", root, "--read-only", ...args], { encoding: "utf8", windowsHide: true, input: JSON.stringify({ session_id: "native-fixture" }) });
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(run.stdout).toContain("Useful project context");
    expect(run.stdout).toContain("codex verification");
    expect(run.stdout).toContain("independent deliverables");
    expect(run.stdout).not.toContain("FULL_EVIDENCE_ONLY");
    if (platform === "context") expect(Buffer.byteLength(JSON.stringify(JSON.parse(run.stdout)))).toBeLessThanOrEqual(16384);
  }
  expect(fs.readdirSync(root, { recursive: true }).sort()).toEqual(before);
}, 30_000);

it("never invokes Git without a selected verify task and an enabled explicit base, even with a recorded commit", () => {
  const task = createTask(root, { id: "plain", title: "Plain", actor: "Alice" });
  const session = bindSession(root, createSession(root, { human: "Alice", platform: "codex" }, "host", "verify").id, "plain");
  checkpoint(root, "plain", { session, collected: { baseCommit: "abc123" }, input: {
    schemaVersion: 1, expectedRevision: task.revision, type: "checkpoint", key: "note", summary: "note",
  } });
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.mocked(spawnSync).mockClear();
  try {
    for (const args of [
      ["context", "plain", "--view", "verify"], ["context", "--view", "verify", "--base", "HEAD"],
      ["context", "plain", "--view", "full", "--base", "HEAD"], ["context", "plain", "--base", "HEAD"],
      ["context", "--session", session.id, "--base", "HEAD", "--no-git-diff"],
    ]) cli(["node", "pinni", "--root", root, ...args]);
    expect(spawnSync).not.toHaveBeenCalled();
    expect(String(output.mock.calls[0][0])).toContain("abc123");
    vi.stubEnv("PATH", root);
    cli(["node", "pinni", "--root", root, "context", "--session", session.id, "--base", "HEAD"]);
    expect(spawnSync).toHaveBeenCalledOnce();
    const failed = JSON.parse(String(output.mock.calls.at(-1)?.[0]));
    expect(failed).not.toHaveProperty("gitDiff");
    expect(failed.warnings.join()).toContain("无法从基线 HEAD");
  } finally { vi.unstubAllEnvs(); output.mockRestore(); }
});

it("budgets live changes after whole sections, caps both file lists together and warns on omission", () => {
  git(root, ["init", "-q"]);
  writeAtomic(root, "old.txt", "same\n");
  fs.writeFileSync(path.join(root, "image.bin"), Buffer.from([0, 1, 2]));
  git(root, ["add", "--", "old.txt", "image.bin"]);
  git(root, ["-c", "user.name=Alice", "-c", "user.email=a@example.test", "commit", "-qm", "base"]);
  git(root, ["mv", "old.txt", "new.txt"]);
  fs.writeFileSync(path.join(root, "image.bin"), Buffer.from([0, 3]));
  for (let i = 0; i < 55; i++) writeAtomic(root, `unreported-${i}-${"数据".repeat(12)}.ts`, "v1");
  const prd = `验收：${'零值"\\\n'.repeat(90)}\n规则：.pinni/spec/规则.md`;
  writeAtomic(root, ".pinni/spec/规则.md", "Keep zero.");
  const task = createTask(root, { id: "git", actor: "Alice", title: "Git", prd });
  const session = bindSession(root, createSession(root, { human: "Alice", platform: "test" }).id, "git");
  checkpoint(root, "git", { session, input: {
    schemaVersion: 1, expectedRevision: task.revision, key: "proof", type: "verify", summary: "private", evidence: { files: ["image.bin"] },
  } });
  const plain = context(root, { id: "git", view: "verify" });
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  function review(budget?: number, base = "HEAD") {
    const args = [bin, "--root", root, "context", "git", "--view", "verify", "--base", base];
    if (budget) args.push("--budget", String(budget));
    const result = spawnSync(process.execPath, args, { encoding: "utf8", windowsHide: true });
    return JSON.parse(result.stdout);
  }
  const normal = review();
  expect(bytes(normal)).toBeLessThanOrEqual(16384);
  expect(normal.gitDiff.changedFiles).toEqual([
    { path: "image.bin", added: null, deleted: null }, { path: "old.txt -> new.txt", added: 0, deleted: 0 },
  ]);
  expect(normal.gitDiff.untrackedFiles).toHaveLength(48);
  expect(normal.gitDiff.untrackedFiles.join()).not.toContain(".pinni/");
  expect(normal.gitDiff.truncated).toBe(true);
  writeAtomic(root, ".pinni/config.yaml", "product: pinni\ncontextBudget: 4096\n");
  const tight = review();
  expect(tight).toEqual(review(4096));
  expect(bytes(tight)).toBeLessThanOrEqual(4096);
  expect(tight.sections).toEqual(plain.sections);
  expect(tight.gitDiff.truncated).toBe(true);
  const count = tight.gitDiff.untrackedFiles.length;
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThan(48);
  expect(tight.gitDiff.untrackedFiles).toEqual(normal.gitDiff.untrackedFiles.slice(0, count));
  const limit = bytes(plain) + 100;
  const omitted = review(limit);
  expect(bytes(omitted)).toBeLessThanOrEqual(limit);
  expect(omitted).not.toHaveProperty("gitDiff");
  expect(omitted.warnings.join()).toContain("省略 Git");
  expect(omitted.sections).toEqual(plain.sections);
  const smaller = review(bytes(plain));
  expect(bytes(smaller)).toBeLessThanOrEqual(bytes(plain));
  expect(smaller.warnings.join()).toContain("省略 Git");
  expect(smaller.sections[0]).toHaveProperty("omitted");
  expect(smaller.sections[0]).not.toHaveProperty("content");
  expect(review(1024, "invalid".repeat(80))).toHaveProperty("error.code", "CONTEXT_BUDGET");
}, 30_000);
