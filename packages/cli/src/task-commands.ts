import { randomUUID } from "node:crypto";
import { Command } from "commander";
import { checkpoint, checkpointInput, createTask, expandTask, LiteError, listTasks, readTask, requiredText, resolveTaskSession, selectedSession, startTaskSession, updateTask, type EventType, type JsonObject } from "@pinni/core";
import { autoCommit, attributeFiles } from "./autocommit.js";
import { gitHead } from "./git.js";
import { actor, inputFile, optionalText, runtime, wrap, writable, type Runtime } from "./runtime.js";

export function taskCommands(program: Command): void {
  const tasks = program.command("task").description("Task, PRD and Plan lifecycle");
  tasks.command("list").option("--archive", "Include archive").action((options) => wrap(tasks, () => listTasks(runtime(tasks).root, options.archive)));
  tasks.command("show <id>").action((id: string) => wrap(tasks, () => readTask(runtime(tasks).root, id)));
  tasks.command("new <title>").option("--id <id>").option("--standard").option("--prd <file>").option("--plan <file>").action((title: string, options) => wrap(tasks, () => {
    const env = runtime(tasks); writable(env);
    return createTask(env.root, { title, actor: actor(env), id: options.id, format: options.standard ? "standard" : "quick", prd: optionalText(options.prd), plan: optionalText(options.plan) });
  }));
  tasks.command("update <id>").requiredOption("--expect <revision>").option("--input <file>", "Metadata patch JSON").option("--prd <file>").option("--plan <file>").action((id: string, options) => wrap(tasks, () => {
    const env = runtime(tasks); writable(env);
    return updateTask(env.root, id, { expectedRevision: options.expect, metadata: options.input ? inputFile(options.input) : undefined, prd: optionalText(options.prd), plan: optionalText(options.plan) });
  }));
  tasks.command("expand <id>").requiredOption("--expect <revision>").action((id: string, options) => wrap(tasks, () => {
    const env = runtime(tasks); writable(env);
    return expandTask(env.root, id, options.expect);
  }));
  tasks.command("start <id>").requiredOption("--expect <revision>").option("--files <paths...>", "Explicitly attributed code files; initially dirty files cannot auto-commit").action((id: string, options) => wrap(tasks, () => startTask(runtime(tasks), id, options)));
  checkpointCommand(tasks, "finish", "done");
}

function startTask(env: Runtime, id: string, options: { expect: string; files?: string[] }): unknown {
  writable(env);
  const identity = { explicitSession: env.session, platform: env.platform, nativeId: env.nativeId };
  const selected = selectedSession(env.root, identity);
  const started = startTaskSession(env.root, id, {
    ...identity, expectedRevision: options.expect,
    actor: selected?.actor ?? { human: actor(env), platform: env.platform },
  });
  if (options.files || selected?.task) attributeFiles(env.root, started.session, options.files ?? []);
  if ((process.env.PINNI_CONTEXT_VIEW ?? started.session.view) === "verify") {
    const { meta, revision, prd } = started.task;
    return { task: { meta, revision, prd }, session: started.session };
  }
  return started;
}

export function checkpointCommand(parent: Command, name: string, type?: EventType): void {
  const command = parent.command(`${name} <id>`)
    .option("--input <file>", "包含稳定重试键的 JSON 记录")
    .option("--summary <text>").option("--key <key>").option("--expect <revision>")
    .option("--check <checks...>", "已运行的检查与结果")
    .option("--unverified <items...>", "未验证项")
    .option("--blocker <items...>", "硬约束与阻塞")
    .option("--next <items...>", "下一步")
    .option("--changed <paths...>", "仅记录改动，不授予提交权限")
    .option("--files <paths...>", "有授权时选择启动阶段已声明的提交文件");
  if (!type) command.option("--type <type>", "checkpoint | verify | decision | milestone | block | native-goal");
  command.action((id: string, options) => wrap(parent, () => {
    const env = runtime(parent);
    writable(env);
    const evidence: JsonObject = {};
    for (const [flag, key] of Object.entries({ check: "checks", unverified: "unverified", blocker: "blockers", next: "next", changed: "files" })) {
      if (options[flag]) evidence[key] = options[flag];
    }
    const hasEvidence = Object.keys(evidence).length > 0;
    if (options.input && (hasEvidence || options.type || options.summary || options.expect || options.key)) {
      throw new LiteError("CONFLICT", "--input 不能与命令行记录字段混用");
    }
    const input = checkpointInput(options.input ? inputFile(options.input) : {
      schemaVersion: 1, key: options.key ?? randomUUID(), type: type ?? options.type ?? "checkpoint",
      summary: requiredText(options.summary, "--summary or --input"),
      expectedRevision: requiredText(options.expect, "--expect or --input"),
      ...(hasEvidence ? { evidence } : {}),
    });
    if (type) input.type = type;
    else if (input.type === "done" || input.type === "handoff") {
      throw new LiteError("INVALID_EVENT", "请使用 task finish 或 handoff");
    }
    const { session, autoResolved } = resolveTaskSession(env.root, {
      explicitSession: env.session, platform: env.platform, nativeId: env.nativeId, taskId: id,
    });
    const event = checkpoint(env.root, id, { session, input, autoResolved, collected: {
      baseCommit: gitHead(env.root), verification: "not-run-by-checkpoint",
    } });
    const git = autoCommit(env.root, event, { session, files: options.files, autoResolved, explicit: !!env.session });
    return { event, git, autoResolved };
  }));
}
