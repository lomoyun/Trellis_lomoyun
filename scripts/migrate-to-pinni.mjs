#!/usr/bin/env node
/**
 * 独立个人维护脚本：将旧 `.tll/` 或 `.trellis/` 项目安全迁移为 `.pinni/`。
 * 本脚本不打包进 @pinni/core 或 @pinni/cli，仅供仓库维护者按需手动执行。
 *
 * 用法：
 *   node scripts/migrate-to-pinni.mjs [project-dir] [--dry-run] [--apply] [--user <name>] [--platforms <csv>] [--no-root-gitignore]
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const pinniBin = path.join(repoRoot, "packages/cli/bin/pinni.js");

function parseArgs(argv) {
  const args = { target: process.cwd(), apply: false, user: undefined, platforms: undefined, rootGitignore: true };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") args.apply = true;
    else if (arg === "--dry-run") args.apply = false;
    else if (arg === "--no-root-gitignore") args.rootGitignore = false;
    else if (arg === "--user" || arg === "-u") args.user = argv[++i];
    else if (arg === "--platforms") args.platforms = argv[++i];
    else if (arg === "--help" || arg === "-h") {
      console.log("用法: node scripts/migrate-to-pinni.mjs [project-dir] [--dry-run | --apply] [--user <name>] [--platforms <csv>] [--no-root-gitignore]");
      process.exit(0);
    } else if (arg.startsWith("-")) {
      throw new Error(`未知参数: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional[0]) args.target = path.resolve(positional[0]);
  return args;
}

function readOptional(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

function checkNoSymlinks(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`拒绝迁移包含符号链接的路径: ${full}`);
    if (entry.isDirectory()) checkNoSymlinks(full);
    else if (!entry.isFile()) throw new Error(`不支持的文件类型: ${full}`);
  }
}

function checkCleanLocalState(sourcePath) {
  const lockDir = path.join(sourcePath, ".local", "locks");
  if (fs.existsSync(lockDir) && fs.readdirSync(lockDir).length > 0) {
    throw new Error(`发现旧锁文件（${lockDir}），请确认旧 Agent 已停止并手动检查后再迁移`);
  }
  const txDir = path.join(sourcePath, ".local", "transactions");
  if (fs.existsSync(txDir)) {
    for (const file of fs.readdirSync(txDir)) {
      if (!file.endsWith(".json")) continue;
      const data = JSON.parse(fs.readFileSync(path.join(txDir, file), "utf8"));
      if (!["applied", "rolled-back"].includes(String(data.state))) {
        throw new Error(`发现未完成旧事务（${file}），请先用旧工具恢复或回滚`);
      }
    }
  }
}

function detectSource(root) {
  const hasPinni = fs.existsSync(path.join(root, ".pinni"));
  const hasTll = fs.existsSync(path.join(root, ".tll"));
  const hasTrellis = fs.existsSync(path.join(root, ".trellis"));
  if (hasPinni) throw new Error("目标目录已存在 .pinni/，拒绝覆盖；请人工核对后处理");
  if (hasTll && hasTrellis) throw new Error("目标目录同时存在 .tll/ 和 .trellis/，请先人工合并清理后再迁移");
  if (!hasTll && !hasTrellis) throw new Error("未找到 .tll/ 或 .trellis/，新项目请直接运行 pinni init");
  return hasTll ? ".tll" : ".trellis";
}

function stripLegacyBlocks(text) {
  return text
    .replace(/<!-- TLL:START -->[\s\S]*?<!-- TLL:END -->\r?\n?/g, "")
    .replace(/<!-- TRELLIS-LITE:START -->[\s\S]*?<!-- TRELLIS-LITE:END -->\r?\n?/g, "")
    .replace(/<!-- TRELLIS:START -->[\s\S]*?<!-- TRELLIS:END -->\r?\n?/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd() + "\n";
}

function cleanHookEntry(item) {
  if (!item || typeof item !== "object") return item;
  if (Array.isArray(item.hooks)) {
    const kept = item.hooks.map(cleanHookEntry).filter(Boolean);
    return kept.length ? { ...item, hooks: kept } : null;
  }
  if (typeof item.command !== "string") return item;
  const isLegacyHook =
    /^\s*(?:tll|trellis-lite)\s+hook\b/.test(item.command) ||
    /(?:\.\/)?\.(?:claude|codex|cursor)\/hooks\/(?:session-start|inject-workflow-state|inject-subagent-context|inject-shell-session-context)\.py/.test(item.command);
  return isLegacyHook ? null : item;
}

function scrubHookFile(root, relPath, apply, actions) {
  const full = path.join(root, relPath);
  const raw = readOptional(full);
  if (raw === null) return;
  const data = JSON.parse(raw);
  if (!data || typeof data !== "object" || !data.hooks || typeof data.hooks !== "object") return;
  let changed = false;
  for (const [event, list] of Object.entries(data.hooks)) {
    if (!Array.isArray(list)) continue;
    const cleaned = list.map(cleanHookEntry).filter(Boolean);
    if (JSON.stringify(cleaned) !== JSON.stringify(list)) {
      data.hooks[event] = cleaned;
      changed = true;
    }
  }
  if (changed) {
    actions.push(`clean-hooks:${relPath}`);
    if (apply) fs.writeFileSync(full, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  }
}

function convertLegacyTasks(pinniDir, apply, actions) {
  const tasksDir = path.join(pinniDir, "tasks");
  if (!fs.existsSync(tasksDir)) return;
  for (const entry of fs.readdirSync(tasksDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "archive") continue;
    const dir = path.join(tasksDir, entry.name);
    const jsonFile = path.join(dir, "task.json");
    if (!fs.existsSync(jsonFile)) continue;
    const raw = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
    if (raw.schemaVersion === 1) continue;
    const planFile = path.join(dir, "plan.md");
    const implFile = path.join(dir, "implement.md");
    if (fs.existsSync(planFile) && fs.existsSync(implFile)) {
      const a = fs.readFileSync(planFile, "utf8").replace(/\r\n/g, "\n");
      const b = fs.readFileSync(implFile, "utf8").replace(/\r\n/g, "\n");
      if (a !== b) throw new Error(`任务 ${entry.name} 的 plan.md 与 implement.md 内容冲突，请先人工合并`);
    }
    const statusMap = {
      planning: "draft",
      in_progress: "doing",
      "in-progress": "doing",
      review: "doing",
      completed: "done",
      archived: "done",
      blocked: "blocked",
      cancelled: "cancelled",
    };
    const creator = typeof raw.creator === "string" && raw.creator ? raw.creator : "legacy-unknown";
    const meta = {
      ...raw,
      schemaVersion: 1,
      id: entry.name,
      title: String(raw.title ?? raw.name ?? entry.name),
      creator,
      owner: String(raw.owner ?? raw.assignee ?? creator),
      status: statusMap[String(raw.status)] ?? "draft",
      createdAt: String(raw.createdAt ?? raw.created_at ?? "unknown"),
      updatedAt: String(raw.updatedAt ?? raw.updated_at ?? "unknown"),
      legacy: raw,
    };
    actions.push(`convert-legacy-task:${entry.name}`);
    if (apply) {
      fs.writeFileSync(jsonFile, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
      if (!fs.existsSync(planFile)) {
        fs.writeFileSync(planFile, fs.existsSync(implFile) ? fs.readFileSync(implFile, "utf8") : "# 实施计划\n", "utf8");
      }
      if (!fs.existsSync(path.join(dir, "prd.md"))) {
        fs.writeFileSync(path.join(dir, "prd.md"), `# ${meta.title}\n`, "utf8");
      }
    }
  }
}

export function migrateProject(root, options = {}) {
  const apply = options.apply === true;
  const sourceName = detectSource(root);
  const sourcePath = path.join(root, sourceName);
  const destPath = path.join(root, ".pinni");

  checkNoSymlinks(sourcePath);
  checkCleanLocalState(sourcePath);

  const actions = [`rename:${sourceName}->.pinni`];
  const warnings = [
    "历史任务文档、附件和 Trace 字节将原样保留。",
    "旧自动提交授权不会继承；迁移后请按需重新建会话并用 pinni status --text 核对。",
  ];

  // 预读旧平台列表（如果有）
  let detectedPlatforms = [];
  const oldManifest = readOptional(path.join(sourcePath, ".lite-templates.json"));
  if (oldManifest) {
    try {
      const parsed = JSON.parse(oldManifest);
      if (Array.isArray(parsed.platforms)) detectedPlatforms = parsed.platforms.filter((p) => typeof p === "string");
    } catch {
      warnings.push("旧 .lite-templates.json 无法解析，将重新初始化模板清单。");
    }
  }
  const platforms = options.platforms
    ? options.platforms.split(",").filter(Boolean)
    : detectedPlatforms;

  // 预检旧任务转换是否冲突（不写入）
  convertLegacyTasks(sourcePath, false, []);

  // 预检 markdown 受管块
  for (const rel of ["AGENTS.md", "CLAUDE.md"]) {
    const content = readOptional(path.join(root, rel));
    if (content && /<!-- (?:TLL|TRELLIS-LITE|TRELLIS):START -->/.test(content)) {
      actions.push(`strip-legacy-block:${rel}`);
    }
  }
  for (const rel of [".cursor/rules/tll.mdc", ".cursor/rules/trellis-lite.mdc"]) {
    if (fs.existsSync(path.join(root, rel))) actions.push(`remove-legacy-rule:${rel}`);
  }
  for (const rel of [".claude/settings.json", ".codex/hooks.json", ".cursor/hooks.json"]) {
    scrubHookFile(root, rel, false, actions);
  }
  if (fs.existsSync(path.join(sourcePath, "config.yaml"))) actions.push("upgrade-config:.pinni/config.yaml");
  if (oldManifest !== null) actions.push("remove-old-manifest:.pinni/.lite-templates.json");
  actions.push("run-pinni-init");

  if (!apply) {
    return { schemaVersion: 1, mode: "dry-run", root, source: sourceName, destination: ".pinni", platforms, actions, warnings };
  }

  // 1. 原子同级重命名目录
  fs.renameSync(sourcePath, destPath);

  // 2. 转换旧版未带 schemaVersion 的任务（如有）
  convertLegacyTasks(destPath, true, actions);

  // 3. 备份并升级 config.yaml
  const cfgPath = path.join(destPath, "config.yaml");
  const oldCfg = readOptional(cfgPath);
  if (oldCfg !== null) {
    const historyDir = path.join(destPath, "history");
    fs.mkdirSync(historyDir, { recursive: true });
    const backupName = sourceName === ".tll" ? "legacy-tll-config.yaml" : "legacy-trellis-config.yaml";
    const backupPath = path.join(historyDir, backupName);
    if (!fs.existsSync(backupPath)) fs.writeFileSync(backupPath, oldCfg, "utf8");
    const budgetMatch = /^contextBudget:\s*(\d+)/m.exec(oldCfg);
    const budget = budgetMatch ? Number(budgetMatch[1]) : 16384;
    fs.writeFileSync(cfgPath, `schemaVersion: 1\nproduct: pinni\ncontextBudget: ${budget}\nautoCommit: off\n`, "utf8");
  }

  // 4. 移除旧模板清单
  fs.rmSync(path.join(destPath, ".lite-templates.json"), { force: true });
  fs.rmSync(path.join(destPath, ".template-hashes.json"), { force: true });

  // 5. 清理旧 Markdown 块、旧 Cursor 规则与旧 Hooks
  for (const rel of ["AGENTS.md", "CLAUDE.md"]) {
    const full = path.join(root, rel);
    const content = readOptional(full);
    if (content && /<!-- (?:TLL|TRELLIS-LITE|TRELLIS):START -->/.test(content)) {
      fs.writeFileSync(full, stripLegacyBlocks(content), "utf8");
    }
  }
  for (const rel of [".cursor/rules/tll.mdc", ".cursor/rules/trellis-lite.mdc"]) {
    fs.rmSync(path.join(root, rel), { force: true });
  }
  for (const rel of [".claude/settings.json", ".codex/hooks.json", ".cursor/hooks.json"]) {
    scrubHookFile(root, rel, true, []);
  }

  // 6. 调用 pinni init 写入最新受管入口与根 .gitignore 受管块
  const initArgs = [pinniBin, "--root", root, "init"];
  if (options.user) initArgs.push("-u", options.user);
  if (platforms.length) initArgs.push("--platforms", platforms.join(","));
  if (options.rootGitignore === false) initArgs.push("--no-root-gitignore");
  const initRes = spawnSync(process.execPath, initArgs, { cwd: root, encoding: "utf8", windowsHide: true });
  if (initRes.status !== 0) {
    throw new Error(`pinni init 失败:\n${initRes.stdout}\n${initRes.stderr}`);
  }

  return {
    schemaVersion: 1,
    mode: "applied",
    root,
    source: sourceName,
    destination: ".pinni",
    platforms,
    actions,
    init: JSON.parse(initRes.stdout),
    warnings,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = migrateProject(args.target, args);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ schemaVersion: 1, error: error instanceof Error ? error.message : String(error) }, null, 2)}\n`);
    process.exit(1);
  }
}
