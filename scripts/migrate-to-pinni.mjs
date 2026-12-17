// 仅供仓库维护，先 pnpm build；迁移前停止旧写入者。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { entries, filePath, hash, json, metadata, normalize, object, readText, relativeKey, safeName, transact } from "../packages/core/dist/index.js";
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

// Windows 把普通文件下的路径也报为 ENOENT，不能仅凭 readText 返回 null 就认为可新建。
function checkWriteParents(root, key) {
  let parent = "";
  for (const part of relativeKey(key).split("/").slice(0, -1)) {
    parent = parent ? `${parent}/${part}` : part;
    const stat = fs.lstatSync(filePath(root, parent), { throwIfNoEntry: false });
    if (!stat) break;
    if (!stat.isDirectory()) throw new Error(`无法写入 ${key}：父路径 ${parent} 不是目录，请先移走同名文件`);
  }
}

function preflight(root) {
  const exists = (key) => fs.existsSync(filePath(root, key));
  const old = [".tll", ".trellis"].filter(exists);
  if (old.length !== 1 || exists(target)) throw new Error("需要且只能存在一个 .tll 或 .trellis，目标 .pinni 不得已存在");
  const source = old[0];
  inspect(root, source);
  checkWriteParents(root, `${source}/${lock}`);
  if (exists(`${source}/.pinni-templates.json`)) throw new Error("旧目录中已有 .pinni-templates.json，请先检查目标模板清单冲突");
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
    const plan = read("plan.md");
    const implement = read("implement.md");
    if (plan !== null && implement !== null && normalize(plan) !== normalize(implement)) throw new Error(`${folder}：plan.md 与 implement.md 冲突`);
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
    changes.set(`${target}/${folder}/task.json`, json(data));
    if (read("prd.md") === null) changes.set(`${target}/${folder}/prd.md`, "");
    if (plan === null) changes.set(`${target}/${folder}/plan.md`, implement ?? "");
  }
}

function cleanHooks(items, key, checkRuntime) {
  if (!Array.isArray(items)) throw new Error(`Hook 格式异常：${key}`);
  return items.flatMap((item) => {
    if (Array.isArray(item.hooks)) {
      if (item.command !== undefined) throw new Error(`请手动拆分混合 Hook：${key}`);
      const hooks = cleanHooks(item.hooks, key, checkRuntime);
      return hooks.length || !item.hooks.length ? [{ ...item, hooks }] : [];
    }
    if (typeof item.command !== "string") return [item];
    const command = item.command.trim();
    if (/^(?:tll|trellis-lite)[ \t]+hook(?:[ \t]+--platform(?:=|[ \t]+)(?:codex|claude|cursor))?$/.test(command)) return [];
    const script = /^(?:python(?:3)?(?:\.exe)?|py(?: -3)?)[ \t]+(?:\.\/)?(\.(?:claude|codex|cursor)\/hooks\/(?:session-start|inject-workflow-state|inject-subagent-context|inject-shell-session-context)\.py)$/.exec(command);
    if (script) {
      checkRuntime(script[1]);
      return [];
    }
    if (/(?:^|[^\w.-])(?:tll|trellis-lite)\s+hook(?![\w-])|\.(?:claude|codex|cursor)\/hooks\/(?:session-start|inject-[\w-]+)\.py/.test(command)) {
      throw new Error(`请手动拆分混合 Hook：${key}`);
    }
    return [item];
  });
}

function detach(root, source, changes, manifest) {
  const old = readText(root, `${source}/.template-hashes.json`);
  const ownership = old === null ? {} : object(JSON.parse(old));
  const legacyHashes = object(ownership.hashes ?? ownership);
  for (const key of ["AGENTS.md", "CLAUDE.md"]) {
    const text = readText(root, key);
    if (text === null) continue;
    const markers = [...text.matchAll(/<!-- (TLL|TRELLIS|TRELLIS-LITE):(START|END) -->/g)];
    if (!markers.length) continue;
    const [start, end] = markers;
    if (markers.length !== 2 || start[1] !== end[1] || start[2] !== "START" || end[2] !== "END") {
      throw new Error(`受管标记不完整或重复：${key}`);
    }
    const after = end.index + end[0].length;
    const block = text.slice(start.index, after);
    const expected = manifest.hashes?.[`${key}#block`];
    // Lite 按区块登记；旧 Trellis 按文件登记，原始模板只包含区块和末尾换行。
    const legacy = legacyHashes[key];
    const owned = expected !== undefined ? expected === hash(block)
      : typeof legacy === "string" && (legacy === hash(text) || legacy === hash(`${block}\n`));
    if (!owned) {
      throw new Error(`${key}：旧受管段已被修改或缺少版本记录。请先将自定义内容合并到区块外，移除旧区块及标记后重试。`);
    }
    changes.set(key, text.slice(0, start.index) + text.slice(after));
  }
  for (const name of ["tll", "trellis-lite"]) {
    const key = `.cursor/rules/${name}.mdc`;
    const text = readText(root, key);
    if (text === null) continue;
    if (normalize(text) !== "---\nalwaysApply: true\n---\nRead AGENTS.md for portable task context and handoff.\n") throw new Error(`请保留或手动合并自定义规则：${key}`);
    changes.set(key, null);
  }
  for (const [raw, expected] of Object.entries(legacyHashes)) {
    const key = raw.replace(/^\.trellis\//, `${source}/`);
    if (typeof expected !== "string" || !/^\.[^/]+\/(?:skills|agents|hooks|commands|plugins|extensions|scripts|workflows|droids|prompts)\//.test(key)) continue;
    const text = readText(root, key);
    if (text === null) continue;
    if (!/^\.(?:tll|trellis|agents|claude|codex|cursor|opencode|pi|omp)\//.test(key) || hash(text) !== expected) throw new Error(`请手动检查旧运行时：${key}`);
    changes.set(key.replace(/^\.(?:trellis|tll)\//, ".pinni/"), null);
  }
  // 仅清理失效的注册项或已核验、即将移除的旧运行时，不能仅凭脚本名判断归属。
  const checkRuntime = (key) => {
    const stat = fs.lstatSync(filePath(root, key), { throwIfNoEntry: false });
    if (!stat || changes.get(key) === null) return;
    if (key === ".pi/extensions/trellis" && stat.isDirectory()
        && entries(root, key).every((entry) => changes.get(`${key}/${entry.name}`) === null)) return;
    throw new Error(`${key}：无法确认是旧版受管脚本。请先将自定义 Hook 或扩展移至独立路径并更新注册项，再重试。`);
  };
  for (const key of [".claude/settings.json", ".codex/hooks.json", ".cursor/hooks.json", ".pi/settings.json"]) {
    const text = readText(root, key);
    if (!text) continue;
    const data = object(JSON.parse(text));
    const before = json(data);
    if (key === ".pi/settings.json") {
      if (Array.isArray(data.extensions)) data.extensions = data.extensions.filter((value) => {
        if (value !== "./extensions/trellis/index.ts" && value !== "./extensions/trellis") return true;
        checkRuntime(`.pi/${value.slice(2)}`);
        return false;
      });
    } else if (data.hooks) {
      for (const [event, items] of Object.entries(data.hooks)) data.hooks[event] = cleanHooks(items, key, checkRuntime);
    }
    if (before !== json(data)) changes.set(key, json(data));
  }
}

function plan(root) {
  const source = preflight(root);
  const sourcePath = (key) => key.replace(/^\.pinni\//, `${source}/`);
  const before = (key) => readText(root, sourcePath(key));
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
    if (manifest.hashes !== undefined) object(manifest.hashes);
    if (manifest.platforms !== undefined && !Array.isArray(manifest.platforms)) throw new Error("旧模板清单 platforms 必须为数组");
    if (manifest.rootGitignore !== undefined && typeof manifest.rootGitignore !== "boolean") throw new Error("旧模板清单 rootGitignore 必须为布尔值");
    save("lite-templates.json", oldManifest);
    changes.set(".pinni/.lite-templates.json", null);
  }
  detach(root, source, changes, manifest);
  const platforms = new Set(manifest.platforms ?? []);
  if (changes.has("CLAUDE.md")) platforms.add("claude");
  if (changes.has(".cursor/rules/tll.mdc") || changes.has(".cursor/rules/trellis-lite.mdc")) platforms.add("cursor");
  const read = (key) => changes.has(key) ? changes.get(key) : before(key);
  const templates = planInstall(root, { platforms: [...platforms], rootGitignore: manifest.rootGitignore }, read);
  if (templates.conflicts.length) throw new Error(templates.conflicts.join("\n"));
  for (const change of templates.changes) changes.set(change.path, change.after);
  const edits = [...changes].map(([path, after]) => ({ path, before: before(path), after }))
    .filter((edit) => edit.before !== edit.after);
  // 与事务的跨平台去重规则一致，避免目录已改名才发现目标路径冲突。
  const paths = new Set();
  for (const edit of edits) {
    if (edit.before === null) checkWriteParents(root, sourcePath(edit.path));
    const key = relativeKey(edit.path).toLowerCase();
    if (paths.has(key)) throw new Error(`迁移目标路径冲突：${edit.path}`);
    paths.add(key);
  }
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
