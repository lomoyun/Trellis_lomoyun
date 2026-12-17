import fs from "node:fs";
import { Command } from "commander";
import { createSession, entries, LiteError, listSessions, listTasks, nativeAdvice, object, readConfig, readLocalUser, readText, readTransaction, recover, requiredText, type JsonObject } from "@pinni/core";
import { grantPolicy, readPolicy, revokePolicy } from "./policy.js";
import { actor, defaultUser, inputFile, runtime, wrap, writable } from "./runtime.js";
import { git } from "./git.js";
import { COLLABORATION_GUIDE, hookOutput, platformReport } from "./platforms.js";
import { install, planInstall, readManifest } from "./templates.js";

export function adminCommands(program: Command): void {
  for (const name of ["init", "update"]) {
    const command = program.command(name).option("--platforms <ids>", "Comma-separated platform IDs").option("--hooks", "Install opt-in session-start hooks")
      .option("--root-gitignore", "维护根 .gitignore 中的 PINNI 区块")
      .option("--no-root-gitignore", "停止维护根 .gitignore，保留现有内容").option("--dry-run");
    if (name === "init") command.option("-u, --user <name>", "Register local user (default: existing registration, then Git user.name)");
    command.action((options) => wrap(program, () => {
      const env = runtime(program);
      if (!options.dryRun) writable(env);
      const user = name === "init" ? requiredText(options.user ?? defaultUser(env.root), "--user").trim() : undefined;
      return install(env.root, { platforms: options.platforms?.split(","), hooks: options.hooks, dryRun: options.dryRun, rootGitignore: options.rootGitignore, user });
    }));
  }
  program.command("platforms").action(() => wrap(program, platformReport));
  program.command("native").requiredOption("--input <file>").action((options) => wrap(program, () => nativeAdvice(inputFile(options.input))));
  program.command("hook").action(() => wrap(program, () => {
    const env = runtime(program);
    const payload: unknown = JSON.parse(fs.readFileSync(0, "utf8"));
    return hookOutput(env.root, env.platform, payload);
  }));
  program.command("guide [topic]").action((topic = "collaboration") => wrap(program, () => {
    if (topic !== "collaboration") throw new LiteError("UNKNOWN_TOPIC", "可用指南：collaboration");
    return { topic, content: COLLABORATION_GUIDE };
  }));
  program.command("status").action(() => wrap(program, () => projectStatus(runtime(program).root)));
  sessionCommands(program);
  policyCommands(program);
  program.command("recover <transaction>").option("--rollback").action((id: string, options) => wrap(program, () => {
    const env = runtime(program); writable(env);
    return recover(env.root, id, options.rollback);
  }));
}

function isPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) {
    // 权限不足说明目标进程仍存在，宁可保守判活，绝不误判为死锁。
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function inspectLocks(root: string, local: string): { locks: string[]; lockDetails: JsonObject[] } {
  const names = entries(root, `${local}/locks`).map((entry) => entry.name);
  const lockDetails = names.map((name) => {
    let pid: number | null = null;
    let at: string | null = null;
    let alive: boolean | null = null;
    try {
      const raw = readText(root, `${local}/locks/${name}`);
      if (raw !== null) {
        const data = object(JSON.parse(raw));
        if (typeof data.pid === "number" && Number.isSafeInteger(data.pid)) {
          pid = data.pid;
          alive = isPidAlive(pid);
        }
        if (typeof data.at === "string") at = data.at;
      }
    } catch { /* 非标准锁内容保留为 null，不阻断诊断 */ }
    return { name, pid, at, alive };
  });
  return { locks: names, lockDetails };
}

function countSpecs(root: string, dir = ".pinni/spec"): number {
  let count = 0;
  for (const entry of entries(root, dir)) {
    if (entry.isSymbolicLink()) continue;
    const key = `${dir}/${entry.name}`;
    if (entry.isDirectory()) count += countSpecs(root, key);
    else if (entry.isFile() && /\.md$/i.test(entry.name) && key !== ".pinni/spec/index.md") count++;
  }
  return count;
}

function projectStatus(root: string): JsonObject {
  const local = ".pinni/.local";
  const { tasks, warnings } = listTasks(root);
  function inspect<T>(label: string, read: () => T): T | null {
    try { return read(); }
    catch (error) {
      warnings.push(`${label}：${error instanceof SyntaxError ? "JSON 格式错误" : String(error)}`);
      return null;
    }
  }
  const initialized = inspect("项目配置", () => readConfig(root) !== null);
  const manifest = inspect("模板清单 .pinni/.pinni-templates.json", () => readManifest((key) => readText(root, key)));
  const plan = initialized && manifest ? inspect("模板更新", () => planInstall(root)) : null;
  for (const conflict of plan?.conflicts ?? []) warnings.push(`模板冲突：${conflict}`);
  const { locks, lockDetails } = inspectLocks(root, local);
  const pendingTransactions: string[] = [];
  for (const entry of entries(root, `${local}/transactions`)) {
    if (!entry.name.endsWith(".json")) continue;
    const id = entry.name.slice(0, -5);
    const tx = inspect(`事务 ${entry.name}`, () => readTransaction(root, id));
    if (tx?.state === "pending") pendingTransactions.push(id);
  }
  if (lockDetails.some((item) => item.alive === false)) {
    warnings.push("存在已退出进程的残留写锁，请人工核对后手动清理。");
  }
  if (lockDetails.some((item) => item.alive !== false)) {
    warnings.push("存在写锁，请确认对应进程是否仍在运行。");
  }
  if (pendingTransactions.length) warnings.push("存在未完成事务，请核对后用 pinni recover <id> 恢复。");
  const localIgnored = inspect("Git 忽略规则", () => git(root, ["check-ignore", "--", `${local}/`]) !== "");
  if (initialized && localIgnored === false) warnings.push("Git 未忽略 .pinni/.local/，请检查忽略规则。");
  return {
    initialized, platforms: manifest?.platforms ?? null, hooks: manifest?.hooks ?? null,
    hasSpecIndex: inspect("规范索引", () => readText(root, ".pinni/spec/index.md") !== null),
    specCount: inspect("项目知识", () => countSpecs(root)),
    templateUpdatesNeeded: plan?.changes.length ?? null,
    user: inspect("登记用户", () => readLocalUser(root)) ?? null, sessions: listSessions(root, warnings), localIgnored,
    activeTasks: tasks.map((task) => task.meta).filter((meta) => !["done", "cancelled"].includes(meta.status)),
    policy: inspect("提交授权", () => readPolicy(root)), locks, lockDetails, pendingTransactions, warnings,
  };
}

function sessionCommands(program: Command): void {
  const command = program.command("session");
  command.command("list").action(() => wrap(program, () => {
    const warnings: string[] = [];
    return { sessions: listSessions(runtime(program).root, warnings), warnings };
  }));
  command.command("new").option("--view <view>", "execute | verify", "execute").action((options) => wrap(program, () => {
    const env = runtime(program); writable(env);
    if (!["execute", "verify"].includes(options.view)) throw new LiteError("INVALID_VIEW", "新会话视图请选择 execute 或 verify");
    return { ...createSession(env.root, { human: actor(env), platform: env.platform }, env.nativeId, options.view), sessionSource: "new" };
  }));
}

function policyCommands(program: Command): void {
  const policy = program.command("policy");
  policy.command("show").action(() => wrap(program, () => ({ schemaVersion: 1, policy: readPolicy(runtime(program).root) })));
  policy.command("grant").requiredOption("--scope <scope>", "records or task").requiredOption("--duration <duration>", "session, task or repo-user").option("--task <id>").requiredOption("--ack <consent>", "Human authorization: allow-local-commits").action((options) => wrap(program, () => {
    const env = runtime(program); writable(env);
    return grantPolicy(env.root, { ...options, session: env.session });
  }));
  policy.command("revoke").action(() => wrap(program, () => {
    const env = runtime(program); writable(env);
    revokePolicy(env.root);
    return { schemaVersion: 1, revoked: true };
  }));
}

export function requiredTask(id: unknown): string {
  return requiredText(id, "task");
}
