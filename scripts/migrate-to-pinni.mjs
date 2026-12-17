// 仅供仓库维护，先 pnpm build；迁移前停止旧写入者。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { entries, filePath, hash, json, metadata, normalize, object, readText, safeName, transact } from "../packages/core/dist/index.js";
import { planInstall } from "../packages/cli/dist/templates.js";

const { parse, stringify } = createRequire(new URL("../packages/core/package.json", import.meta.url))("yaml");
const target = ".pinni";
const lock = ".local/locks/project.lock";

function inspect(root, dir) {
  for (const entry of entries(root, dir)) {
    const key = `${dir}/${entry.name}`;
    filePath(root, key);
    if (entry.isDirectory()) inspect(root, key);
    else if (!entry.isFile()) throw new Error(`不支持的文件：${key}`);
  }
}

function preflight(root) {
  const exists = (key) => fs.existsSync(filePath(root, key));
  const old = [".tll", ".trellis"].filter(exists);
  if (old.length !== 1 || exists(target)) throw new Error("需要且只能存在一个 .tll 或 .trellis，目标 .pinni 不得已存在");
  const source = old[0];
  inspect(root, source);
  if ([".tll-migrate.lock", ".trellis-migrate.lock", ".pinni-migrate.lock"].some(exists)
      || entries(root, `${source}/.local/locks`).length) throw new Error("存在旧锁，请先停止旧写入者并检查锁");
  const transactions = `${source}/.local/transactions`;
  for (const entry of entries(root, transactions)) {
    const tx = object(JSON.parse(readText(root, `${transactions}/${entry.name}`)));
    if (!["applied", "rolled-back"].includes(tx.state)) throw new Error(`未完成事务：${entry.name}，请用旧 CLI 恢复`);
  }
  if (exists(`${source}/.local/pre-pinni-transactions`)) throw new Error("旧事务备份目录已存在");
  return source;
}

function convertTasks(root, source, changes, dir = "tasks") {
  for (const entry of entries(root, `${source}/${dir}`)) {
    if (!entry.isDirectory()) continue;
    const folder = `${dir}/${entry.name}`;
    const read = (name) => readText(root, `${source}/${folder}/${name}`);
    const quick = read("task.md");
    const standard = read("task.json");
    if (standard === null && quick === null) {
      convertTasks(root, source, changes, folder);
      continue;
    }
    const id = safeName(entry.name);
    if (quick !== null) {
      const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalize(quick));
      if (standard !== null || !match || metadata(parse(match[1])).id !== id || !/\n<!-- (?:pinni|tll):plan -->\n/.test(match[2])) {
        throw new Error(`任务格式冲突：${folder}`);
      }
      continue;
    }
    const raw = object(JSON.parse(standard));
    if (raw.schemaVersion !== undefined) {
      if (metadata(raw).id !== id) throw new Error(`任务 ID 冲突：${folder}`);
      continue;
    }
    const statuses = { planning: "draft", in_progress: "doing", "in-progress": "doing", doing: "doing",
      review: "doing", completed: "done", done: "done", archived: "done", blocked: "blocked", cancelled: "cancelled" };
    const creator = raw.creator || "legacy-unknown";
    const data = metadata({
      ...raw, schemaVersion: 1, id, title: raw.title || raw.name || id, creator,
      owner: raw.owner || raw.assignee || creator, status: statuses[raw.status] ?? "draft",
      createdAt: raw.createdAt || raw.created_at || "unknown", updatedAt: raw.updatedAt || raw.updated_at || "unknown", legacy: raw,
    });
    const plan = read("plan.md");
    const implement = read("implement.md");
    if (plan !== null && implement !== null && normalize(plan) !== normalize(implement)) throw new Error(`${folder}：plan.md 与 implement.md 冲突`);
    changes.set(`${target}/${folder}/task.json`, json(data));
    if (read("prd.md") === null) changes.set(`${target}/${folder}/prd.md`, "");
    if (plan === null) changes.set(`${target}/${folder}/plan.md`, implement ?? "");
  }
}

function cleanHooks(items, key) {
  if (!Array.isArray(items)) throw new Error(`Hook 格式异常：${key}`);
  return items.flatMap((item) => {
    if (Array.isArray(item.hooks)) {
      const hooks = cleanHooks(item.hooks, key);
      return hooks.length || !item.hooks.length ? [{ ...item, hooks }] : [];
    }
    const command = item.command ?? "";
    if (/^tll hook --platform (?:codex|claude|cursor)$/.test(command)) return [];
    if (/^(?:python(?:3)?(?:\.exe)?|py(?: -3)?)\s+(?:\.\/)?\.(?:claude|codex|cursor)\/hooks\/(?:session-start|inject-workflow-state|inject-subagent-context|inject-shell-session-context)\.py$/.test(command)) return [];
    if (/\btll hook\b|\.(?:claude|codex|cursor)\/hooks\/(?:session-start|inject-[\w-]+)\.py/.test(command)) {
      throw new Error(`请手动拆分混合 Hook：${key}`);
    }
    return [item];
  });
}

function detach(root, source, changes, manifest) {
  for (const key of ["AGENTS.md", "CLAUDE.md"]) {
    const text = readText(root, key);
    if (text === null) continue;
    const cleaned = text.replace(/<!-- (TLL|TRELLIS|TRELLIS-LITE):START -->[\s\S]*?<!-- \1:END -->/g, (block) => {
      const expected = manifest.hashes?.[`${key}#block`];
      if (expected && expected !== hash(block)) throw new Error(`受管段已被修改：${key}`);
      return "";
    });
    if (/<!-- (?:TLL|TRELLIS|TRELLIS-LITE):(?:START|END) -->/.test(cleaned)) throw new Error(`受管标记不完整：${key}`);
    if (text !== cleaned) changes.set(key, cleaned);
  }
  for (const name of ["tll", "trellis-lite"]) {
    const key = `.cursor/rules/${name}.mdc`;
    const text = readText(root, key);
    if (text === null) continue;
    if (normalize(text) !== "---\nalwaysApply: true\n---\nRead AGENTS.md for portable task context and handoff.\n") throw new Error(`请保留或手动合并自定义规则：${key}`);
    changes.set(key, null);
  }
  for (const key of [".claude/settings.json", ".codex/hooks.json", ".cursor/hooks.json", ".pi/settings.json"]) {
    const text = readText(root, key);
    if (!text) continue;
    const data = object(JSON.parse(text));
    const before = json(data);
    if (key === ".pi/settings.json") {
      if (Array.isArray(data.extensions)) data.extensions = data.extensions.filter((value) => !["./extensions/trellis/index.ts", "./extensions/trellis"].includes(value));
    } else if (data.hooks) {
      for (const [event, items] of Object.entries(data.hooks)) data.hooks[event] = cleanHooks(items, key);
    }
    if (before !== json(data)) changes.set(key, json(data));
  }
  const old = readText(root, `${source}/.template-hashes.json`);
  if (!old) return;
  const ownership = object(JSON.parse(old));
  for (const [raw, expected] of Object.entries(ownership.hashes ?? ownership)) {
    const key = raw.replace(/^\.trellis\//, `${source}/`);
    if (typeof expected !== "string" || !/^\.[^/]+\/(?:skills|agents|hooks|commands|plugins|extensions|scripts|workflows|droids|prompts)\//.test(key)) continue;
    const text = readText(root, key);
    if (text === null) continue;
    if (!/^\.(?:tll|trellis|agents|claude|codex|cursor|opencode|pi|omp)\//.test(key) || hash(text) !== expected) throw new Error(`请手动检查旧运行时：${key}`);
    changes.set(key.replace(/^\.(?:trellis|tll)\//, ".pinni/"), null);
  }
}

function plan(root) {
  const source = preflight(root);
  const before = (key) => readText(root, key.replace(/^\.pinni\//, `${source}/`));
  const changes = new Map();
  const save = (name, text) => {
    const key = `.pinni/history/${name}`;
    if (before(key) !== null && before(key) !== text) throw new Error(`备份冲突：${key}`);
    changes.set(key, text);
  };
  convertTasks(root, source, changes);
  const config = before(".pinni/config.yaml");
  if (config !== null) {
    const old = parse(config) ?? {};
    save(`${source.slice(1)}-config.yaml`, config);
    changes.set(".pinni/config.yaml", stringify({ ...object(old), schemaVersion: 1, product: "pinni", contextBudget: old.contextBudget ?? 16384, autoCommit: "off" }));
  }
  const oldManifest = before(".pinni/.lite-templates.json");
  const manifest = oldManifest === null ? {} : object(JSON.parse(oldManifest));
  if (oldManifest !== null) {
    save("lite-templates.json", oldManifest);
    changes.set(".pinni/.lite-templates.json", null);
  }
  detach(root, source, changes, manifest);
  const platforms = new Set(manifest.platforms ?? []);
  if (changes.has("CLAUDE.md")) platforms.add("claude");
  if (changes.has(".cursor/rules/tll.mdc") || changes.has(".cursor/rules/trellis-lite.mdc")) platforms.add("cursor");
  const read = (key) => changes.has(key) ? changes.get(key) : before(key);
  const templates = planInstall(root, { platforms: [...platforms] }, read);
  if (templates.conflicts.length) throw new Error(templates.conflicts.join("\n"));
  for (const change of templates.changes) changes.set(change.path, change.after);
  const edits = [...changes].map(([path, after]) => ({ path, before: before(path), after }))
    .filter((edit) => edit.before !== edit.after);
  const moves = [{ from: source, to: target }];
  if (fs.existsSync(filePath(root, `${source}/.local/transactions`))) {
    moves.push({ from: ".pinni/.local/transactions", to: ".pinni/.local/pre-pinni-transactions" });
  }
  return { source, moves, changes: edits };
}

function apply(root, preview) {
  const { source, moves, changes } = preview;
  let owner = source;
  const file = filePath(root, `${source}/${lock}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, json({ pid: process.pid }), { flag: "wx" });
  try {
    for (const { from, to } of moves) {
      const destination = filePath(root, to);
      if (fs.existsSync(destination)) throw new Error(`目标已存在：${to}`);
      fs.renameSync(filePath(root, from), destination);
      owner = target;
    }
    return transact(root, changes).id;
  } finally {
    fs.unlinkSync(filePath(root, `${owner}/${lock}`));
  }
}

try {
  const [repo, mode = "--dry-run", ...extra] = process.argv.slice(2);
  if (!repo || extra.length || !["--apply", "--dry-run"].includes(mode)) {
    throw new Error("node scripts/migrate-to-pinni.mjs <repo-root> [--dry-run | --apply]");
  }
  const root = fs.realpathSync(repo);
  const preview = plan(root);
  if (mode === "--apply") {
    const transaction = apply(root, preview);
    console.log(json({ applied: true, moves: preview.moves, changed: preview.changes.map((item) => item.path), transaction }));
  } else console.log(json({ applied: false, ...preview }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
