import { randomUUID } from "node:crypto";
import { Command } from "commander";
import {
  assertTaskBrief, checkpoint, checkpointInput, createAndStartTask, createTask, expandTask, LiteError,
  listTasks, readTask, requiredText, resolveTaskSession, selectedSession, startTaskSession, updateTask,
  verificationPrd, type ContextView, type EventType, type JsonObject, type NewTask,
} from "@pinni/core";
import { autoCommit, attributeFiles } from "./autocommit.js";
import { gitHead } from "./git.js";
import { actor, collect, defaultUser, inputFile, optionalText, runtime, wrap, writable, type Runtime } from "./runtime.js";

export function taskCommands(program: Command): void {
  const tasks = program.command("task").description("Task, PRD and Plan lifecycle");
  tasks.command("list").option("--archive", "Include archive").action((options) => wrap(tasks, () => listTasks(runtime(tasks).root, options.archive)));
  tasks.command("show <id>").action((id: string) => wrap(tasks, () => readTask(runtime(tasks).root, id)));
  tasks.command("new <title>").option("--id <id>").option("--standard").option("--prd <file>").option("--plan <file>")
    .option("--brief <text>", "直接填写任务正文，与 --prd 互斥")
    .option("--spec <path>", "绑定 .pinni/spec/ 下已有的 Markdown 文件，可重复；接手时由 context 加载", collect)
    .option("--start", "创建并绑定会话，需要非空的 --brief 或 --prd")
    .action((title: string, options) => wrap(tasks, () => {
      const env = runtime(tasks); writable(env);
      if (options.brief !== undefined && options.prd !== undefined) throw new LiteError("CONFLICT", "--brief 与 --prd 不能同时使用");
      const input: Omit<NewTask, "actor"> = {
        title, id: options.id, format: options.standard ? "standard" : "quick",
        prd: options.brief ?? optionalText(options.prd), plan: optionalText(options.plan), specs: options.spec,
      };
      if (!options.start) {
        if (options.brief !== undefined) assertTaskBrief(input);
        return createTask(env.root, { ...input, actor: actor(env) });
      }
      const started = createAndStartTask(env.root, input, {
        explicitSession: env.session, platform: env.platform, nativeId: env.nativeId,
        actor: env.actor, defaultActor: () => defaultUser(env.root),
      });
      const { meta, revision, format, directory } = started.task;
      return { task: { meta, revision, format, directory }, ...bindingReceipt(started) };
    }));
  tasks.command("update <id>").requiredOption("--expect <revision>").option("--prd <file>").option("--plan <file>")
    .option("--input <file>", "元数据补丁 JSON；specs 数组与命令行绑定选项互斥，空数组清除绑定")
    .option("--spec <path>", "用 .pinni/spec/ 下已有的 Markdown 文件替换全部绑定，可重复；不传则保留", collect)
    .option("--clear-specs", "清除全部绑定，与 --spec 互斥")
    .action((id: string, options) => wrap(tasks, () => {
      const env = runtime(tasks); writable(env);
      if (options.clearSpecs && options.spec) throw new LiteError("CONFLICT", "--clear-specs 与 --spec 不能同时使用");
      return updateTask(env.root, id, {
        expectedRevision: options.expect, metadata: options.input ? inputFile(options.input) : undefined,
        prd: optionalText(options.prd), plan: optionalText(options.plan), specs: options.clearSpecs ? [] : options.spec,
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
  const { meta, revision } = started.task;
  return {
    task: started.view === "verify" ? { meta, revision, prd: verificationPrd(started.task) } : started.task,
    ...bindingReceipt(started),
  };
}

function bindingReceipt({ session, sessionSource, view }: ReturnType<typeof startTaskSession>): JsonObject {
  return {
    session: view === "full" ? session : { ...session, actor: { human: session.actor.human } },
    sessionSource, autoResolved: false, view,
  };
}

export function checkpointCommand(parent: Command, name: string, type?: EventType): void {
  const command = parent.command(`${name} <id>`)
    .option("--input <file>", "包含稳定重试键的 JSON 记录")
    .option("--summary <text>").option("--key <key>").option("--expect <revision>")
    .option("--check <check>", "已运行的检查与结果，可重复", collect)
    .option("--unverified <item>", "未验证项，可重复", collect)
    .option("--blocker <item>", "硬约束与阻塞，可重复", collect)
    .option("--tried <item>", "已试方案的条件、结果和适用范围，可重复；独立验收不展示", collect)
    .option("--next <item>", "前任建议下一步（非硬约束），可重复", collect)
    .option("--changed <path>", "仅记录改动，不授予提交权限，可重复", collect)
    .option("--files <path>", "有授权时选择启动阶段已声明的提交文件，可重复", collect);
  if (!type) command.option("--type <type>", "checkpoint | verify | decision | milestone | block | native-goal");
  command.action((id: string, options) => wrap(parent, () => {
    const env = runtime(parent);
    writable(env);
    const evidence: JsonObject = {};
    for (const [flag, key] of Object.entries({ check: "checks", unverified: "unverified", blocker: "blockers", tried: "tried", next: "next", changed: "files" })) {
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
