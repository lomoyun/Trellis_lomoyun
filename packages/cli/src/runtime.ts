import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { PinniError, json, object, readLocalUser, readSession, requiredText, type JsonObject, type Session } from "@pinni/core";
import { git } from "./git.js";

export interface Runtime {
  root: string;
  session?: string;
  actor?: string;
  platform: string;
  readOnly: boolean;
  text: boolean;
}

export function runtime(command: Command): Runtime {
  const options = command.optsWithGlobals();
  return {
    root: path.resolve(String(options.root ?? process.cwd())),
    session: options.session ?? process.env.PINNI_SESSION,
    actor: options.actor,
    platform: String(options.platform ?? "generic"),
    readOnly: options.readOnly === true || process.env.PINNI_READ_ONLY === "1",
    text: options.text === true && options.json !== true,
  };
}

export function writable(env: Runtime): void {
  if (env.readOnly) throw new PinniError("READ_ONLY", "Native plan/read-only mode forbids persistence and Git writes");
}

export function session(env: Runtime): Session {
  return readSession(env.root, requiredText(env.session, "--session or PINNI_SESSION"));
}

export function actor(env: Runtime): string {
  return env.actor ?? (env.session ? session(env).actor.human : defaultUser(env.root));
}

export function defaultUser(root: string): string {
  const registered = readLocalUser(root);
  if (registered !== undefined) return registered;
  try {
    return requiredText(git(root, ["config", "user.name"]), "Git user.name").trim();
  } catch {
    throw new PinniError("USER_REQUIRED", "Set a user with pinni init -u <name> or configure git config user.name");
  }
}

export function inputFile(file: string): JsonObject {
  return object(JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")));
}

export function optionalText(file: unknown): string | undefined {
  return typeof file === "string" ? fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "") : undefined;
}

function formatText(data: JsonObject): string {
  if (data.error && typeof data.error === "object") {
    const err = object(data.error);
    return `错误 [${String(err.code ?? "ERROR")}]: ${String(err.message ?? "")}\n`;
  }
  if (typeof data.topic === "string" && typeof data.content === "string") {
    return `${data.content.trimEnd()}\n`;
  }
  if (Array.isArray(data.hits) && typeof data.query === "string") {
    const lines = [`知识检索：“${data.query}”（范围：${String(data.scope ?? "all")}，扫描 ${String(data.scanned ?? 0)} 篇）`];
    if (!data.hits.length) lines.push("未命中相关知识文档。");
    for (const raw of data.hits) {
      const hit = object(raw);
      const sup = hit.superseded === true ? ` [已废弃${hit.supersededBy ? ` -> ${String(hit.supersededBy)}` : ""}]` : "";
      lines.push("", `- ${String(hit.path)}:${String(hit.startLine)}-${String(hit.endLine)} § ${String(hit.section)}${sup}`);
      lines.push(`  ref: ${String(hit.ref)}`);
      lines.push(`  ${String(hit.excerpt).replace(/\n/g, "\n  ")}`);
    }
    if (Array.isArray(data.warnings) && data.warnings.length) lines.push("", ...data.warnings.map((w) => `提示：${String(w)}`));
    return `${lines.join("\n")}\n`;
  }
  if (Array.isArray(data.items) && typeof data.truncated === "boolean") {
    const lines: string[] = [];
    for (const raw of data.items) {
      const item = object(raw);
      const flags = [
        item.stale === true ? "内容已变化" : "",
        item.superseded === true ? `已废弃${item.supersededBy ? ` -> ${String(item.supersededBy)}` : ""}` : "",
        item.truncated === true ? "已截断" : "",
      ].filter(Boolean);
      lines.push(`=== ${String(item.path)}:${String(item.startLine)}-${String(item.endLine)}${flags.length ? ` (${flags.join("，")})` : ""} ===`);
      if (typeof item.content === "string") lines.push(item.content);
      lines.push("");
    }
    if (Array.isArray(data.warnings) && data.warnings.length) lines.push(...data.warnings.map((w) => `提示：${String(w)}`));
    return `${lines.join("\n").trimEnd()}\n`;
  }
  if (typeof data.initialized === "boolean" && Array.isArray(data.activeTasks)) {
    const ignore = data.gitignore && typeof data.gitignore === "object" ? object(data.gitignore) : {};
    const lines = [
      `Pinni 状态（${data.initialized ? "已初始化" : "未初始化"}）`,
      `- 本机用户：${String(data.user ?? "未登记")}`,
      `- 平台入口：${Array.isArray(data.platforms) && data.platforms.length ? data.platforms.join(", ") : "仅共享 AGENTS.md"}`,
      `- 活动任务：${data.activeTasks.length} 个`,
      ...data.activeTasks.map((raw) => {
        const task = object(raw);
        return `  · ${String(task.id)} [${String(task.status)}] ${String(task.title)}`;
      }),
      `- 本机会话：${Array.isArray(data.sessions) ? data.sessions.length : 0} 个`,
      `- 自动提交授权：${data.policy ? "已开启" : "关闭"}`,
      `- Git 忽略 .pinni/.local/：${ignore.checked ? (ignore.ignored ? "已生效" : "未忽略（请检查 .gitignore）") : "未检测到 Git 仓库"}`,
      `- 残留锁：${Array.isArray(data.locks) ? data.locks.length : 0}，待恢复事务：${Array.isArray(data.pendingTransactions) ? data.pendingTransactions.length : 0}`,
      `- 受管模板待更新：${String(data.templateUpdatesNeeded ?? 0)} 项`,
    ];
    if (Array.isArray(data.warnings) && data.warnings.length) lines.push("", ...data.warnings.map((w) => `警告：${String(w)}`));
    return `${lines.join("\n")}\n`;
  }
  if (typeof data.view === "string" && Array.isArray(data.sections)) {
    const lines = [`上下文视图：${data.view}`];
    if (data.task && typeof data.task === "object") {
      const task = object(data.task);
      lines.push(`任务：${String(task.id)} [${String(task.status)}] ${String(task.title)} (rev: ${String(task.revision).slice(0, 12)})`);
    }
    if (Array.isArray(data.candidates)) {
      lines.push(`候选任务：${data.candidates.length} 个`);
      for (const raw of data.candidates) {
        const c = object(raw);
        lines.push(`  · ${String(c.id)}: ${String(c.title)}`);
      }
    }
    for (const raw of data.sections) {
      const sec = object(raw);
      lines.push("", `--- ${String(sec.path)} ---`);
      lines.push(typeof sec.content === "string" ? sec.content : `[已省略] ${String(sec.omitted ?? "")}`);
    }
    if (Array.isArray(data.warnings) && data.warnings.length) lines.push("", ...data.warnings.map((w) => `提示：${String(w)}`));
    return `${lines.join("\n")}\n`;
  }
  if (Array.isArray(data.sessions) && !("initialized" in data)) {
    const lines = [`本机会话（共 ${data.sessions.length} 个）：`];
    for (const raw of data.sessions) {
      const rec = object(raw);
      const sess = object(rec.session);
      const act = object(sess.actor);
      lines.push(`- ${String(sess.id)} | 任务：${String(sess.task ?? "未绑定")} | 视图：${String(sess.view ?? "execute")} | 用户：${String(act.human)} (${String(act.platform)})`);
    }
    return `${lines.join("\n")}\n`;
  }
  if (Array.isArray(data.tasks)) {
    const lines = [`任务列表（共 ${data.tasks.length} 个）：`];
    for (const raw of data.tasks) {
      const t = object(raw);
      const meta = object(t.meta);
      lines.push(`- ${String(meta.id)} [${String(meta.status)}] ${String(meta.title)} (${String(t.format)}, rev: ${String(t.revision).slice(0, 12)})`);
    }
    return `${lines.join("\n")}\n`;
  }
  return json(data);
}

export function output(value: unknown, textMode = false): void {
  const data = value && typeof value === "object" && !Array.isArray(value) ? object(value) : { result: value };
  if ("hookSpecificOutput" in data || "additional_context" in data) {
    process.stdout.write(json(data));
    return;
  }
  const payload: JsonObject = { schemaVersion: 1, ...data };
  process.stdout.write(textMode ? formatText(payload) : json(payload));
}

export function wrap(command: Command, action: () => unknown): void {
  output(action(), runtime(command).text);
}
