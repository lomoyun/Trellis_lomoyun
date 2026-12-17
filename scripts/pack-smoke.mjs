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
    assert(
      !report.files.some(
        (file) => file.path.endsWith(".py") || /(?:channel|mem|subagent|migration|migrate-to-pinni)/.test(file.path),
      ),
    );
    packed.push(report);
  }
  const app = path.join(temp, "app");
  const project = path.join(temp, "project");
  fs.mkdirSync(app);
  fs.mkdirSync(project);
  const tarballs = fs.readdirSync(temp).filter((name) => name.endsWith(".tgz")).map((name) => path.join(temp, name));
  const coreTarball = tarballs.find((file) => path.basename(file).includes("-core-"));
  assert(coreTarball);
  fs.writeFileSync(
    path.join(app, "package.json"),
    JSON.stringify({ private: true, pnpm: { overrides: { "@pinni/core": `file:${coreTarball.replace(/\\/g, "/")}` } } }),
  );
  node([pnpm, "add", "--prefer-offline", "--prod", "--ignore-scripts", ...tarballs], app);
  const installed = path.join(app, "node_modules/@pinni/cli");
  const bin = path.join(installed, "bin/pinni.js");
  function pinni(args) {
    return JSON.parse(node([bin, "--root", project, ...args], app));
  }

  const init = pinni(["init", "-u", "smoke"]);
  assert.equal(init.user, "smoke");
  const innerShared = fs.readdirSync(path.join(project, ".pinni")).filter((name) => name !== ".local").length;
  assert.equal(innerShared, 4);
  assert(fs.existsSync(path.join(project, "AGENTS.md")));
  assert(fs.existsSync(path.join(project, ".gitignore")));
  assert(fs.readFileSync(path.join(project, ".gitignore"), "utf8").includes(".pinni/.local/"));

  const entry = fs.readFileSync(path.join(project, "AGENTS.md"), "utf8");
  for (const phrase of [
    "说人话",
    "什么时候不用 Pinni",
    "什么时候建 Task",
    "中立接力",
    "pinni context <id> --view verify",
    "pinni guide collaboration --text",
    "绝不主动 push",
  ]) {
    assert(entry.includes(phrase), `Packed entry missing: ${phrase}`);
  }
  assert(!entry.includes("gpt-5.6-sol"));

  const ignorePath = path.join(project, ".pinni/.gitignore");
  const customIgnore = "/.local/\n# Retained custom rules\n*.tmp\n";
  fs.writeFileSync(ignorePath, customIgnore);
  assert.deepEqual(pinni(["update", "--dry-run"]).conflicts, []);
  pinni(["update"]);
  assert.equal(fs.readFileSync(ignorePath, "utf8"), customIgnore);

  // 精简任务流：start 自动建会话，checkpoint / finish 免 --session 免 JSON 文件
  const task = pinni(["task", "new", "Packed task", "--id", "packed"]);
  assert.equal(task.meta.id, "packed");
  assert.equal(task.meta.creator, "smoke");
  const started = pinni(["task", "start", "packed", "--expect", task.revision]);
  assert.equal(started.sessionCreated, true);
  const verified = pinni([
    "checkpoint",
    "packed",
    "--type",
    "verify",
    "--expect",
    started.task.revision,
    "--summary",
    "Packed CLI works",
    "--key",
    "packed-verify",
    "--check",
    "smoke: passed",
  ]);
  assert.equal(verified.git.status, "off");
  assert.equal(verified.sessionSource, "task-bound");

  // verify 视图隐藏 Plan 与前任 summary
  const verifyCtx = pinni(["context", "packed", "--view", "verify"]);
  assert.equal(verifyCtx.view, "verify");
  assert(!JSON.stringify(verifyCtx).includes("Packed CLI works"));
  assert(JSON.stringify(verifyCtx).includes("smoke: passed"));

  // 知识检索与内置指南
  fs.mkdirSync(path.join(project, ".pinni/spec"), { recursive: true });
  fs.writeFileSync(path.join(project, ".pinni/spec/rule.md"), "# 规则\n\n## 重试\n最多 2 次。\n");
  const recalled = pinni(["recall", "重试"]);
  assert.equal(recalled.hits[0].path, ".pinni/spec/rule.md");
  assert(pinni(["read", recalled.hits[0].ref]).items[0].content.includes("最多 2 次"));
  assert(pinni(["guide", "collaboration"]).content.includes("同级主力模型"));

  // status 健康检查
  assert.equal(pinni(["status"]).initialized, true);

  pinni(["task", "finish", "packed", "--expect", started.task.revision, "--summary", "Packed delivery verified", "--key", "packed-finish"]);
  assert.deepEqual(pinni(["context"]).candidates, []);
  assert.equal(pinni(["context", "packed"]).task.status, "done");
  assert.deepEqual(pinni(["update", "--dry-run"]).changes, []);

  const manifest = JSON.parse(fs.readFileSync(path.join(installed, "package.json"), "utf8"));
  assert.equal(manifest.dependencies["@pinni/core"], "0.1.0");
  console.log(
    JSON.stringify(
      { ok: true, packages: packed.map((item) => ({ name: item.name, files: item.files.length })), sharedFiles: innerShared + 2 },
      null,
      2,
    ),
  );
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
