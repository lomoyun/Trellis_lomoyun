import fs from "node:fs";
import { Command } from "commander";
import {
  PINNI_DIR,
  contextView,
  createSession,
  listLocks,
  listPendingTransactions,
  listSessions,
  listTasks,
  nativeAdvice,
  readConfig,
  readLocalUser,
  readText,
  recover,
  requiredText,
  type JsonObject,
} from "@pinni/core";
import { checkGitIgnored } from "./git.js";
import { grantPolicy, readPolicy, revokePolicy } from "./policy.js";
import { actor, defaultUser, inputFile, runtime, wrap, writable } from "./runtime.js";
import { guideDocument, hookOutput, platformReport } from "./platforms.js";
import { install, planInstall, readTemplateManifest } from "./templates.js";

export function adminCommands(program: Command): void {
  for (const name of ["init", "update"]) {
    const command = program
      .command(name)
      .option("--platforms <ids>", "Comma-separated platform IDs")
      .option("--hooks", "Install opt-in session-start hooks")
      .option("--no-root-gitignore", "Skip managing the Pinni block in root .gitignore")
      .option("--dry-run");
    if (name === "init") {
      command.option("-u, --user <name>", "Register local user (default: existing registration, then Git user.name)");
    }
    command.action((options) =>
      wrap(program, () => {
        const env = runtime(program);
        if (!options.dryRun) writable(env);
        const user = name === "init" ? requiredText(options.user ?? defaultUser(env.root), "--user").trim() : undefined;
        return install(env.root, {
          platforms: options.platforms ? String(options.platforms).split(",").filter(Boolean) : undefined,
          hooks: options.hooks === true,
          dryRun: options.dryRun === true,
          rootGitignore: options.rootGitignore === false ? false : undefined,
          user,
        });
      }),
    );
  }

  program.command("status").description("Inspect project Pinni health, active tasks, sessions and Git ignore").action(() =>
    wrap(program, () => projectStatus(runtime(program).root)),
  );

  program
    .command("guide [topic]")
    .description("Read built-in on-demand guidance (default: collaboration)")
    .action((topic?: string) => wrap(program, () => guideDocument(topic ?? "collaboration")));

  program.command("platforms").action(() => wrap(program, platformReport));

  program.command("native").requiredOption("--input <file>").action((options) =>
    wrap(program, () => nativeAdvice(inputFile(options.input))),
  );

  program.command("hook").action(() =>
    wrap(program, () => {
      const env = runtime(program);
      const payload: unknown = JSON.parse(fs.readFileSync(0, "utf8"));
      return hookOutput(env.root, env.platform, payload);
    }),
  );

  program.command("recover <transaction>").option("--rollback").action((id: string, options) =>
    wrap(program, () => {
      const env = runtime(program);
      writable(env);
      return recover(env.root, id, options.rollback === true);
    }),
  );

  sessionCommands(program);
  policyCommands(program);
}

function projectStatus(root: string): JsonObject {
  const config = readConfig(root);
  const initialized = config?.product === "pinni";
  const warnings: string[] = [];
  let user: string | null = null;
  try {
    user = readLocalUser(root) ?? null;
  } catch (error) {
    warnings.push(String(error));
  }
  const manifest = initialized ? readTemplateManifest(root) : { platforms: [], hooks: [] };
  const listedTasks = listTasks(root);
  warnings.push(...listedTasks.warnings);
  const activeTasks = listedTasks.tasks
    .filter((task) => task.meta.status !== "done" && task.meta.status !== "cancelled")
    .map((task) => ({ id: task.meta.id, title: task.meta.title, status: task.meta.status, format: task.format, revision: task.revision }));
  const listedSessions = listSessions(root);
  warnings.push(...listedSessions.warnings);
  let policy: unknown = null;
  try {
    policy = readPolicy(root);
  } catch (error) {
    warnings.push(`Policy check: ${String(error)}`);
  }
  const gitignore = checkGitIgnored(root, `${PINNI_DIR}/.local/probe`);
  if (gitignore.checked && !gitignore.ignored) {
    warnings.push(`${PINNI_DIR}/.local/ is not ignored by Git; run 'pinni update' or check .gitignore`);
  }
  const locks = listLocks(root);
  const pendingTransactions = listPendingTransactions(root);
  if (locks.length) warnings.push(`Stale or active locks detected: ${locks.join(", ")}`);
  if (pendingTransactions.length) warnings.push(`Pending transactions need recovery: ${pendingTransactions.join(", ")}`);

  let templateUpdatesNeeded = 0;
  if (initialized) {
    try {
      const plan = planInstall(root);
      templateUpdatesNeeded = plan.changes.length;
      warnings.push(...plan.conflicts.map((item) => `Template conflict: ${item}`));
    } catch (error) {
      warnings.push(`Template check: ${String(error)}`);
    }
  }

  return {
    schemaVersion: 1,
    initialized,
    user,
    platforms: manifest.platforms,
    hooks: manifest.hooks,
    hasSpecIndex: readText(root, `${PINNI_DIR}/spec/index.md`) !== null,
    activeTasks,
    sessions: listedSessions.sessions,
    policy,
    gitignore,
    locks,
    pendingTransactions,
    templateUpdatesNeeded,
    warnings,
  };
}

function sessionCommands(program: Command): void {
  const command = program.command("session").description("Manage local sessions");
  command
    .command("new")
    .option("--native-session <id>", "Map host session locally; never written to shared trace")
    .option("--view <mode>", "Default context view for this session: execute | verify | full")
    .action((options) =>
      wrap(program, () => {
        const env = runtime(program);
        writable(env);
        const view = options.view ? contextView(options.view) : undefined;
        return createSession(env.root, { human: actor(env), platform: env.platform }, { nativeId: options.nativeSession, view });
      }),
    );
  command.command("list").description("List local sessions and task bindings").action(() =>
    wrap(program, () => listSessions(runtime(program).root)),
  );
}

function policyCommands(program: Command): void {
  const policy = program.command("policy").description("Manage explicit local auto-commit authorization");
  policy.command("show").action(() => wrap(program, () => ({ schemaVersion: 1, policy: readPolicy(runtime(program).root) })));
  policy
    .command("grant")
    .requiredOption("--scope <scope>", "records or task")
    .requiredOption("--duration <duration>", "session, task or repo-user")
    .option("--task <id>")
    .requiredOption("--ack <consent>", "Human authorization: allow-local-commits")
    .action((options) =>
      wrap(program, () => {
        const env = runtime(program);
        writable(env);
        return grantPolicy(env.root, { ...options, session: env.session });
      }),
    );
  policy.command("revoke").action(() =>
    wrap(program, () => {
      const env = runtime(program);
      writable(env);
      revokePolicy(env.root);
      return { schemaVersion: 1, revoked: true };
    }),
  );
}
