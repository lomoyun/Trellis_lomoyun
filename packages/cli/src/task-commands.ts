import { randomUUID } from "node:crypto";
import { Command } from "commander";
import { archiveTask, assertTaskBrief, cancelTask, checkpoint, checkpointInput, createAndStartTaskSession, createTask, expandTask, LiteError, listTasks, readTask, requiredText, resolveTaskSession, selectedSession, startTaskSession, updateTask, verificationPrd, type ContextView, type EventType, type JsonObject, type Session, type Task } from "@pinni/core";
import { autoCommit, attributeFiles } from "./autocommit.js";
import { gitHead } from "./git.js";
import { actor, collect, inputFile, prdTextInput, runtime, textInput, wrap, writable, type Runtime } from "./runtime.js";

function formatStarted(started: { task: Task; session: Session; sessionSource: string; view: ContextView }): JsonObject {
  const { view } = started;
  const { meta, revision } = started.task;
  const session = view === "full" ? started.session : { ...started.session, actor: { human: started.session.actor.human } };
  return {
    task: view === "verify" ? { meta, revision, prd: verificationPrd(started.task) } : started.task,
    session, sessionSource: started.sessionSource, autoResolved: false, view,
  };
}

export function taskCommands(program: Command): void {
  const tasks = program.command("task").description("Task, PRD and Plan lifecycle");
  tasks.command("list").option("--archive", "Include archive").option("--active", "仅列出未结束任务").action((options) => wrap(tasks, () => {
    if (options.archive && options.active) throw new LiteError("CONFLICT", "--archive 与 --active 不能同时使用");
    const listed = listTasks(runtime(tasks).root, options.archive);
    if (!options.active) return listed;
    return { ...listed, tasks: listed.tasks.filter((task) => !["done", "cancelled"].includes(task.meta.status)) };
  }));
  tasks.command("show <id>").action((id: string) => wrap(tasks, () => readTask(runtime(tasks).root, id)));
  tasks.command("new <title>").option("--id <id>").option("--standard")
    .option("--prd <file>").option("--prd-text <markdown>", "内联 PRD 文本")
    .option("--brief <markdown>", "内联任务正文（--prd-text 的简写别名）")
    .option("--plan <file>").option("--plan-text <markdown>", "内联 Plan 文本")
    .option("--start", "建任务后在同一事务内启动并绑定本机会话（需提供非空正文）")
    .option("--view <view>", "配合 --start 设置会话视图：execute | verify | full")
    .option("--files <path>", "配合 --start 声明代码文件归属，可重复", collect)
    .action((title: string, options) => wrap(tasks, () => {
      const env = runtime(tasks); writable(env);
      const format = options.standard ? "standard" : "quick";
      const prd = prdTextInput(options.prd, options.prdText, options.brief);
      const plan = textInput(options.plan, options.planText, "plan");
      if (!options.start) {
        if (options.view !== undefined || options.files !== undefined) {
          throw new LiteError("INVALID_ARGUMENT", "--view 和 --files 仅可与 --start 配合使用");
        }
        return createTask(env.root, { title, actor: actor(env), id: options.id, format, prd, plan });
      }
      assertTaskBrief({ prd, format });
      const identity = { explicitSession: env.session, platform: env.platform, nativeId: env.nativeId };
      const selected = selectedSession(env.root, identity);
      const human = selected?.actor.human ?? actor(env);
      const started = createAndStartTaskSession(env.root, {
        ...identity, title, actor: human, actorOverride: env.actor,
        actorInfo: selected?.actor ?? { human, platform: env.platform },
        id: options.id, format, prd, plan, view: options.view,
      });
      if (options.files !== undefined || selected?.task !== undefined) attributeFiles(env.root, started.session, options.files ?? []);
      const { meta, revision, format: taskFormat, directory } = started.task;
      const session = started.view === "full" ? started.session : { ...started.session, actor: { human: started.session.actor.human } };
      return { task: { meta, revision, format: taskFormat, directory }, session, sessionSource: started.sessionSource, autoResolved: false, view: started.view };
    }));
  tasks.command("update <id>").requiredOption("--expect <revision>").option("--input <file>", "Metadata patch JSON")
    .option("--prd <file>").option("--prd-text <markdown>", "内联 PRD 文本")
    .option("--brief <markdown>", "内联任务正文（--prd-text 的简写别名）")
    .option("--plan <file>").option("--plan-text <markdown>", "内联 Plan 文本")
    .action((id: string, options) => wrap(tasks, () => {
      const env = runtime(tasks); writable(env);
      return updateTask(env.root, id, {
        expectedRevision: options.expect, metadata: options.input ? inputFile(options.input) : undefined,
        prd: prdTextInput(options.prd, options.prdText, options.brief), plan: textInput(options.plan, options.planText, "plan"),
      });
    }));
  tasks.command("expand <id>").requiredOption("--expect <revision>").action((id: string, options) => wrap(tasks, () => {
    const env = runtime(tasks); writable(env);
    return expandTask(env.root, id, options.expect);
  }));
  tasks.command("start <id>").requiredOption("--expect <revision>")
    .option("--view <view>", "设置会话视图：execute | verify | full")
    .option("--files <path>", "声明代码文件归属，可重复；已修改的文件不能自动提交", collect)
    .action((id: string, options) => wrap(tasks, () => startTask(runtime(tasks), id, options)));
  tasks.command("cancel <id>").requiredOption("--expect <revision>").option("--reason <text>", "取消原因").action((id: string, options) => wrap(tasks, () => {
    const env = runtime(tasks); writable(env);
    return cancelTask(env.root, id, { expectedRevision: options.expect, reason: options.reason });
  }));
  tasks.command("archive <id>").action((id: string) => wrap(tasks, () => {
    const env = runtime(tasks); writable(env);
    return { archived: true, ...archiveTask(env.root, id) };
  }));
  checkpointCommand(tasks, "finish", "done");
}

function startTask(env: Runtime, id: string, options: { expect: string; files?: string[]; view?: ContextView }): unknown {
  writable(env);
  const identity = { explicitSession: env.session, platform: env.platform, nativeId: env.nativeId };
  const selected = selectedSession(env.root, identity);
  const started = startTaskSession(env.root, id, {
    ...identity, expectedRevision: options.expect, view: options.view,
    actor: selected?.actor ?? { human: actor(env), platform: env.platform },
  });
  if (options.files || selected?.task) attributeFiles(env.root, started.session, options.files ?? []);
  return formatStarted(started);
}

export function checkpointCommand(parent: Command, name: string, type?: EventType): void {
  const command = parent.command(`${name} <id>`)
    .option("--input <file>", "包含稳定重试键的 JSON 记录")
    .option("--summary <text>").option("--key <key>").option("--expect <revision>")
    .option("--check <check>", "已运行的检查与结果，可重复", collect)
    .option("--tried <fact>", "已尝试方案与实测结果（客观事实），可重复", collect)
    .option("--unverified <item>", "未验证项，可重复", collect)
    .option("--blocker <item>", "硬约束与阻塞，可重复", collect)
    .option("--next <item>", "前任建议下一步（非硬约束），可重复", collect)
    .option("--changed <path>", "仅记录改动，不授予提交权限，可重复", collect)
    .option("--files <path>", "有授权时选择启动阶段已声明的提交文件，可重复", collect);
  if (!type) command.option("--type <type>", "checkpoint | verify | decision | milestone | block | native-goal");
  command.action((id: string, options) => wrap(parent, () => {
    const env = runtime(parent);
    writable(env);
    const evidence: JsonObject = {};
    for (const [flag, key] of Object.entries({ check: "checks", tried: "tried", unverified: "unverified", blocker: "blockers", next: "next", changed: "files" })) {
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
    const { session, sessionSource, autoResolved } = resolveTaskSession(env.root, {
      explicitSession: env.session, platform: env.platform, nativeId: env.nativeId, taskId: id,
    });
    const event = checkpoint(env.root, id, { session, input, autoResolved, collected: {
      baseCommit: gitHead(env.root), verification: "not-run-by-checkpoint",
    } });
    const git = autoCommit(env.root, event, { session, files: options.files, autoResolved, explicit: !!env.session });
    return { event, git, sessionSource, autoResolved };
  }));
}
