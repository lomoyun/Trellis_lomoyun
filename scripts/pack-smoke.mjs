import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-pack-"));
const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error("Run through pnpm smoke:pack");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") && !key.startsWith("PINNI_")));

function node(args, cwd = root) {
  const result = spawnSync(process.execPath, args, { cwd, env, encoding: "utf8", windowsHide: true, timeout: 120_000 });
  if (result.status !== 0) throw new Error(`${result.stdout}\n${result.stderr}\n${result.error ?? ""}`);
  return result.stdout;
}

try {
  const packed = [];
  for (const name of ["core", "cli"]) {
    const report = JSON.parse(node([pnpm, "pack", "--json", "--pack-destination", temp], path.join(root, "packages", name)));
    assert(report.files.some((file) => file.path === "LICENSE"));
    assert(report.files.some((file) => file.path === "COPYRIGHT"));
    assert(!report.files.some((file) => file.path.endsWith(".py") || /migrate-to-pinni|dist\/(?:migration|namespace)\./.test(file.path) || /(?:channel|mem|subagent)\//.test(file.path)));
    packed.push(report);
  }
  const app = path.join(temp, "app");
  const project = path.join(temp, "project");
  fs.mkdirSync(app);
  fs.mkdirSync(project);
  const tarballs = fs.readdirSync(temp).filter((name) => name.endsWith(".tgz")).map((name) => path.join(temp, name));
  const coreTarball = tarballs.find((file) => path.basename(file).includes("-core-"));
  assert(coreTarball);
  fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ private: true, pnpm: { overrides: { "@pinni/core": `file:${coreTarball.replace(/\\/g, "/")}` } } }));
  node([pnpm, "add", "--prefer-offline", "--prod", "--ignore-scripts", ...tarballs], app);
  const installed = path.join(app, "node_modules/@pinni/cli");
  const bin = path.join(installed, "bin/pinni.js");
  const run = (...args) => JSON.parse(node([bin, "--root", project, ...args], app));
  const init = run("init", "-u", "smoke");
  assert.equal(init.user, "smoke");
  const sharedFiles = fs.readdirSync(path.join(project, ".pinni")).filter((name) => name !== ".local").length + 2;
  assert.equal(sharedFiles, 6);
  assert.equal(fs.readFileSync(path.join(project, ".gitignore"), "utf8"), "# >>> PINNI:START >>>\n.pinni/.local/\n# <<< PINNI:END <<<\n");
  const entry = fs.readFileSync(path.join(project, "AGENTS.md"), "utf8");
  assert(Buffer.byteLength(entry) <= 1900);
  assert(entry.includes("pinni guide collaboration"));
  assert(run("guide", "collaboration").content.includes("连续 2 次返工失败"));
  const ignorePath = path.join(project, ".pinni/.gitignore");
  const customIgnore = "/.local/\n# Retained legacy rules\n.runtime/\n*.tmp\n";
  fs.writeFileSync(ignorePath, customIgnore);
  const preview = run("update", "--dry-run");
  assert.deepEqual(preview.conflicts, []);
  assert.deepEqual(preview.changes, []);
  assert.deepEqual(run("update").changed, []);
  assert.equal(fs.readFileSync(ignorePath, "utf8"), customIgnore);
  const started = run("task", "new", "Packed task", "--id", "packed", "--brief", "## 目标\n打包冒烟\n## 验收标准\n- 通过冒烟\n", "--plan-text", "- [ ] S1: 冒烟步骤\n", "--start");
  assert.equal(started.task.meta.id, "packed");
  assert.equal(started.task.meta.creator, "smoke");
  assert.equal(started.task.prd, undefined);
  assert(Buffer.byteLength(JSON.stringify(started)) <= 1024);
  assert(run("task", "show", "packed").prd.includes("验收标准"));
  assert.equal(started.session.actor.human, "smoke");
  assert.equal(started.sessionSource, "new");
  const event = run("checkpoint", "--expect", started.task.revision, "--summary", "PRIVATE_SUMMARY", "--type", "verify",
    "--check", "smoke OK", "--check", "lint OK", "--changed", "src/example.ts", "packed");
  assert.equal(event.sessionSource, "task-bound");
  assert.deepEqual(event.event.evidence.checks, ["smoke OK", "lint OK"]);
  assert.equal(event.autoResolved, true);
  assert.equal(event.git.status, "off");
  run("handoff", "--expect", started.task.revision, "--summary", "PRIVATE_HANDOFF", "--next", "PRIVATE_NEXT", "packed");
  run("task", "finish", "packed", "--expect", started.task.revision, "--summary", "Packed delivery verified");
  assert.deepEqual(run("context").candidates, []);
  const verify = run("context", "packed", "--view", "verify");
  assert.equal(verify.task.status, "done");
  assert.doesNotMatch(JSON.stringify(verify), /PRIVATE_|reportedChecks|S1:|smoke OK|lint OK|\.jsonl#2/);
  assert.match(JSON.stringify(verify), /src\/example\.ts/);
  const audit = run("context", "packed", "--view", "full");
  const proof = audit.sections.find((item) => item.path.endsWith(".jsonl#1"));
  assert.deepEqual(JSON.parse(proof.content).evidence.reportedChecks, ["smoke OK", "lint OK"]);
  const archived = run("task", "archive", "packed");
  assert.equal(archived.archived, true);
  assert.equal(run("task", "list", "--active").tasks.length, 0);
  assert.equal(run("task", "list", "--archive").tasks.length, 1);
  const readme = path.join(project, "README.md");
  fs.writeFileSync(readme, "# 验收规则\n" + "第一部分\n".repeat(1500) + "Run smoke\n");
  const recalled = run("recall", "Run smoke");
  assert.equal(recalled.schemaVersion, 1);
  const [hit] = recalled.results;
  assert(hit.content.includes("Run smoke"));
  assert(run("read", hit.ref).results[0].content.includes("Run smoke"));
  fs.writeFileSync(readme, "# New\n");
  assert.equal(run("read", hit.ref).results[0].reason, "out_of_range");
  const status = run("status");
  assert.equal(status.user, "smoke");
  assert.equal(status.initialized, true);
  assert.equal(status.templateUpdatesNeeded, 0);
  assert.deepEqual(run("update", "--dry-run").changes, []);
  const manifest = JSON.parse(fs.readFileSync(path.join(installed, "package.json"), "utf8"));
  assert.equal(manifest.name, "@pinni/cli");
  assert.equal(manifest.bin.pinni.replace(/^\.\//, ""), "bin/pinni.js");
  assert.equal(manifest.dependencies["@pinni/core"], "0.1.0");
  console.log(JSON.stringify({ status: "passed", installMode: "prefer-offline", privateCoreOverride: true, sharedFiles, nativeDelegationGuidance: true, customIgnorePreserved: true, packed: packed.map((item) => ({ name: item.name, files: item.files.length })) }, null, 2));
} finally {
  await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
