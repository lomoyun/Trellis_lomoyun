import fs from "node:fs";
import { Command } from "commander";
import { createSession, entries, LiteError, listSessions, listTasks, nativeAdvice, readLocalUser, readText, recover, requiredText, type JsonObject } from "@pinni/core";
import { grantPolicy, readPolicy, revokePolicy } from "./policy.js";
import { actor, defaultUser, inputFile, runtime, wrap, writable } from "./runtime.js";
import { git } from "./git.js";
import { COLLABORATION_GUIDE, hookOutput, platformReport } from "./platforms.js";
import { install } from "./templates.js";

export function adminCommands(program: Command): void {
  for (const name of ["init", "update"]) {
    const command = program.command(name).option("--platforms <ids>", "Comma-separated platform IDs").option("--hooks", "Install opt-in session-start hooks").option("--no-root-gitignore", "不维护根 .gitignore").option("--dry-run");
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

function projectStatus(root: string): JsonObject {
  const local = ".pinni/.local";
  const tasks = listTasks(root);
  const pendingTransactions = entries(root, `${local}/transactions`).filter((entry) => {
    const tx = JSON.parse(readText(root, `${local}/transactions/${entry.name}`) ?? "null");
    return tx.state === "pending";
  }).map((entry) => entry.name.replace(/\.json$/, ""));
  let localIgnored: boolean | null = null;
  try { localIgnored = git(root, ["check-ignore", "--", `${local}/`]) !== ""; }
  catch (error) { tasks.warnings.push(`无法核验 Git 忽略规则：${String(error)}`); }
  return {
    user: readLocalUser(root) ?? null, sessions: listSessions(root), localIgnored,
    activeTasks: tasks.tasks.map((task) => task.meta).filter((meta) => !["done", "cancelled"].includes(meta.status)),
    policy: readPolicy(root), locks: entries(root, `${local}/locks`).map((entry) => entry.name),
    pendingTransactions, warnings: tasks.warnings,
  };
}

function sessionCommands(program: Command): void {
  const command = program.command("session");
  command.command("list").action(() => wrap(program, () => ({ sessions: listSessions(runtime(program).root) })));
  command.command("new").option("--view <view>", "execute | verify", "execute").action((options) => wrap(program, () => {
    const env = runtime(program); writable(env);
    if (!["execute", "verify"].includes(options.view)) throw new LiteError("INVALID_VIEW", "新会话视图请选择 execute 或 verify");
    return createSession(env.root, { human: actor(env), platform: env.platform }, env.nativeId, options.view);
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
