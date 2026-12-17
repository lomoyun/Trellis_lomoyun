import {
  PINNI_DIR,
  PinniError,
  changesFor,
  hash,
  json,
  localUserFiles,
  normalize,
  object,
  readConfig,
  readText,
  transact,
  withLock,
  type Change,
  type JsonObject,
} from "@pinni/core";
import { ENTRY, HOOK_PLATFORMS, PLATFORMS, hookConfig } from "./platforms.js";

const MANIFEST = `${PINNI_DIR}/.pinni-templates.json`;
const START = "<!-- PINNI:START -->";
const END = "<!-- PINNI:END -->";
const POINTER = `${START}\n${ENTRY}${END}`;
const CLAUDE_BLOCK = `${START}\n请先阅读 AGENTS.md，按其中的 Pinni 约定用简洁人话协作，并以客观事实与验收标准推进。\n${END}`;
const CURSOR_RULE = "---\nalwaysApply: true\n---\n请先阅读 AGENTS.md，按其中的 Pinni 约定用简洁人话协作，并以客观事实与验收标准推进。\n";
const GITIGNORE_START = "# >>> PINNI:START >>>";
const GITIGNORE_END = "# <<< PINNI:END <<<";
const GITIGNORE_BLOCK = `${GITIGNORE_START}\n${PINNI_DIR}/.local/\n${GITIGNORE_END}`;

const BASE: Record<string, string> = {
  [`${PINNI_DIR}/config.yaml`]: "schemaVersion: 1\nproduct: pinni\ncontextBudget: 16384\nautoCommit: off\n",
  [`${PINNI_DIR}/project.md`]: "# 项目说明\n\n简明记录项目目标、目录结构、核心约定与常用验证命令。\n",
  [`${PINNI_DIR}/.gitignore`]: "/.local/\n",
};

interface TemplateManifest {
  schemaVersion: 1;
  hashes: Record<string, string>;
  platforms: string[];
  hooks: string[];
  rootGitignore?: boolean;
}

export interface InstallPlan {
  changes: Change[];
  conflicts: string[];
  warnings: string[];
}

export function readTemplateManifest(root: string): TemplateManifest {
  const text = readText(root, MANIFEST);
  if (text === null) return { schemaVersion: 1, hashes: {}, platforms: [], hooks: [] };
  const data = object(JSON.parse(text));
  if (data.schemaVersion !== 1 || !Array.isArray(data.platforms) || !Array.isArray(data.hooks)) {
    throw new PinniError("INVALID_MANIFEST", "Unknown template manifest");
  }
  if (!Object.values(object(data.hashes)).every((item) => typeof item === "string")) {
    throw new PinniError("INVALID_MANIFEST", "Invalid hashes");
  }
  return data as unknown as TemplateManifest;
}

function mergeManagedBlock(text: string, startMarker: string, endMarker: string, block: string, expectedHash?: string): string {
  const start = text.indexOf(startMarker);
  const end = text.indexOf(endMarker);
  if (start < 0 && end < 0) return `${text.trimEnd()}\n\n${block}\n`.trimStart();
  if (start < 0 || end < start || text.indexOf(startMarker, start + startMarker.length) >= 0) {
    throw new PinniError("CONFLICT", `Malformed managed block (${startMarker})`);
  }
  const current = text.slice(start, end + endMarker.length);
  if (current !== block && hash(current) !== expectedHash) {
    throw new PinniError("TEMPLATE_CONFLICT", `Modified managed block (${startMarker}); preserve or merge local changes before update`);
  }
  return text.slice(0, start) + block + text.slice(end + endMarker.length);
}

function hasExplicitLocalIgnore(text: string): boolean {
  const lines = normalize(text)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  return lines.some((line) => [".pinni/.local/", ".pinni/.local", "/.pinni/.local/", "/.pinni/.local", ".pinni/", "/.pinni/"].includes(line));
}

function mergeRootGitignore(existing: string | null, expectedHash?: string): string {
  if (existing === null) return `${GITIGNORE_BLOCK}\n`;
  const hasStart = existing.includes(GITIGNORE_START);
  const hasEnd = existing.includes(GITIGNORE_END);
  if (!hasStart && !hasEnd) {
    if (hasExplicitLocalIgnore(existing)) return existing;
    return `${existing.trimEnd()}\n\n${GITIGNORE_BLOCK}\n`.trimStart();
  }
  return mergeManagedBlock(existing, GITIGNORE_START, GITIGNORE_END, GITIGNORE_BLOCK, expectedHash);
}

function mergeHooks(root: string, platform: string): { path: string; text: string } {
  const config = hookConfig(platform);
  const old = readText(root, config.path);
  const data = old === null ? {} : object(JSON.parse(old));
  const hooks = data.hooks === undefined ? {} : object(data.hooks);
  const list = hooks[config.event] ?? [];
  if (!Array.isArray(list)) throw new PinniError("CONFLICT", `${config.path}: invalid hook list`);
  const duplicate = list.some((entry: unknown) => JSON.stringify(entry) === JSON.stringify(config.item));
  if (!duplicate) list.push(config.item);
  hooks[config.event] = list;
  data.hooks = hooks;
  if (platform === "cursor" && data.version === undefined) data.version = 1;
  return { path: config.path, text: json(data) };
}

export function planInstall(
  root: string,
  options: { platforms?: string[]; hooks?: boolean; user?: string; rootGitignore?: boolean } = {},
): InstallPlan {
  const manifest = readTemplateManifest(root);
  const platforms = [...new Set([...manifest.platforms, ...(options.platforms ?? [])])];
  for (const item of platforms) {
    if (!PLATFORMS.some((id) => id === item)) throw new PinniError("INVALID_PLATFORM", item);
  }
  const plan: InstallPlan = { changes: [], conflicts: [], warnings: [] };
  const desired: Record<string, string> = {};
  for (const [key, template] of Object.entries(BASE)) {
    const old = readText(root, key);
    if (key === `${PINNI_DIR}/.gitignore` && old !== null) continue;
    if (old !== null && old !== template && manifest.hashes[key] !== hash(old)) {
      if (!key.endsWith("project.md") && !key.endsWith("config.yaml")) plan.conflicts.push(`Modified template: ${key}`);
      continue;
    }
    desired[key] = template;
    manifest.hashes[key] = hash(template);
  }
  desired["AGENTS.md"] = mergeManagedBlock(readText(root, "AGENTS.md") ?? "", START, END, POINTER, manifest.hashes["AGENTS.md#block"]);
  manifest.hashes["AGENTS.md#block"] = hash(POINTER);

  const manageRootGitignore = options.rootGitignore ?? manifest.rootGitignore ?? true;
  manifest.rootGitignore = manageRootGitignore;
  if (manageRootGitignore) {
    const existingGitignore = readText(root, ".gitignore");
    const nextGitignore = mergeRootGitignore(existingGitignore, manifest.hashes[".gitignore#block"]);
    desired[".gitignore"] = nextGitignore;
    if (nextGitignore.includes(GITIGNORE_START)) manifest.hashes[".gitignore#block"] = hash(GITIGNORE_BLOCK);
  }

  for (const platform of platforms) {
    addPlatform(root, platform, {
      desired,
      plan,
      hashes: manifest.hashes,
      hooks: options.hooks === true || manifest.hooks.includes(platform),
    });
  }
  manifest.platforms = platforms;
  if (options.hooks) {
    manifest.hooks = [...new Set([...manifest.hooks, ...platforms.filter((item) => HOOK_PLATFORMS.includes(item))])];
  }
  desired[MANIFEST] = json(manifest);
  if (options.user !== undefined) Object.assign(desired, localUserFiles(options.user));
  plan.changes.push(...changesFor(root, desired));
  return plan;
}

function addPlatform(
  root: string,
  platform: string,
  state: { desired: Record<string, string>; plan: InstallPlan; hashes: Record<string, string>; hooks: boolean },
): void {
  if (platform === "claude") {
    state.desired["CLAUDE.md"] = mergeManagedBlock(
      readText(root, "CLAUDE.md") ?? "",
      START,
      END,
      CLAUDE_BLOCK,
      state.hashes["CLAUDE.md#block"],
    );
    state.hashes["CLAUDE.md#block"] = hash(CLAUDE_BLOCK);
  }
  if (platform === "cursor") {
    const key = ".cursor/rules/pinni.mdc";
    const old = readText(root, key);
    if (old === null || old === CURSOR_RULE || state.hashes[key] === hash(old)) {
      state.desired[key] = CURSOR_RULE;
      state.hashes[key] = hash(CURSOR_RULE);
    } else {
      state.plan.conflicts.push(`Custom platform rule: ${key}`);
    }
  }
  if (!state.hooks || !HOOK_PLATFORMS.includes(platform)) return;
  const config = mergeHooks(root, platform);
  state.desired[config.path] = config.text;
  state.plan.warnings.push(
    `${platform}: hook needs pinni on the host PATH and host approval; shared-entry fallback remains available. Live host not verified.`,
  );
}

export function install(
  root: string,
  options: { platforms?: string[]; hooks?: boolean; dryRun?: boolean; user?: string; rootGitignore?: boolean } = {},
): JsonObject {
  const config = readConfig(root);
  if (config !== null && config.product !== "pinni") {
    throw new PinniError("INVALID_CONFIG", "Existing .pinni/config.yaml is not product: pinni; run scripts/migrate-to-pinni.mjs first");
  }
  if (options.dryRun) return { schemaVersion: 1, ...planInstall(root, options) };
  return withLock(root, "project", () => {
    const plan = planInstall(root, options);
    if (plan.conflicts.length) throw new PinniError("TEMPLATE_CONFLICT", plan.conflicts.join("\n"));
    const tx = transact(root, plan.changes);
    return {
      schemaVersion: 1,
      changed: plan.changes.map((item) => item.path),
      warnings: plan.warnings,
      transaction: tx.id,
      ...(options.user === undefined ? {} : { user: options.user }),
    };
  });
}
