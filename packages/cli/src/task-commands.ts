import { randomUUID } from "node:crypto";
import { Command } from "commander";
import {
  PinniError,
  bindSession,
  checkpoint,
  checkpointInput,
  contextView,
  createSession,
  createTask,
  expandTask,
  listTasks,
  readSession,
  readTask,
  requiredText,
  resolveTaskSession,
  updateTask,
  type EventType,
  type JsonObject,
  type TraceEvent,
} from "@pinni/core";
import { autoCommit, attributeFiles } from "./autocommit.js";
import { gitHead } from "./git.js";
import { actor, inputFile, optionalText, runtime, wrap, writable, type Runtime } from "./runtime.js";

function collectList(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function taskCommands(program: Command): void {
  const tasks = program.command("task").description("Task, PRD and Plan lifecycle");
  tasks.command("list").option("--archive", "Include archived tasks").action((options) =>
    wrap(tasks, () => listTasks(runtime(tasks).root, options.archive === true)),
  );
  tasks.command("show <id>").action((id: string) => wrap(tasks, () => readTask(runtime(tasks).root, id)));
  tasks
    .command("new <title>")
    .option("--id <id>")
    .option("--standard")
    .option("--prd <file>")
    .option("--plan <file>")
    .action((title: string, options) =>
      wrap(tasks, () => {
        const env = runtime(tasks);
        writable(env);
        return createTask(env.root, {
          title,
          actor: actor(env),
          id: options.id,
          format: options.standard ? "standard" : "quick",
          prd: optionalText(options.prd),
          plan: optionalText(options.plan),
        });
      }),
    );
  tasks
    .command("update <id>")
    .requiredOption("--expect <revision>")
    .option("--input <file>", "Metadata patch JSON")
    .option("--prd <file>")
    .option("--plan <file>")
    .action((id: string, options) =>
      wrap(tasks, () => {
        const env = runtime(tasks);
        writable(env);
        return updateTask(env.root, id, {
          expectedRevision: options.expect,
          metadata: options.input ? inputFile(options.input) : undefined,
          prd: optionalText(options.prd),
          plan: optionalText(options.plan),
        });
      }),
    );
  tasks.command("expand <id>").requiredOption("--expect <revision>").action((id: string, options) =>
    wrap(tasks, () => {
      const env = runtime(tasks);
      writable(env);
      return expandTask(env.root, id, options.expect);
    }),
  );
  tasks
    .command("start <id>")
    .requiredOption("--expect <revision>")
    .option("--files <paths...>", "Explicitly attributed code files; initially dirty files cannot auto-commit")
    .option("--view <mode>", "Default context view if a new session is created: execute | verify")
    .action((id: string, options) => wrap(tasks, () => startTask(runtime(tasks), id, options)));
  checkpointCommand(tasks, "finish", "done");
}

function startTask(env: Runtime, id: string, options: { expect: string; files?: string[]; view?: string }): unknown {
  writable(env);
  const local = env.session
    ? readSession(env.root, env.session)
    : createSession(env.root, { human: actor(env), platform: env.platform }, { view: options.view ? contextView(options.view) : undefined });
  const task = updateTask(env.root, id, { expectedRevision: options.expect, metadata: { status: "doing" } });
  const bound = bindSession(env.root, local.id, id);
  if (options.files) attributeFiles(env.root, bound, id, options.files);
  return { schemaVersion: 1, task, session: bound, sessionCreated: !env.session };
}

interface CheckpointFlags {
  input?: string;
  type?: string;
  summary?: string;
  key?: string;
  expect?: string;
  check: string[];
  unverified: string[];
  blocker: string[];
  next?: string;
  changed?: string[];
  files?: string[];
}

function buildEvidenceFromFlags(options: CheckpointFlags): JsonObject | undefined {
  const evidence: JsonObject = {};
  if (options.check.length) evidence.checks = options.check;
  if (options.unverified.length) evidence.unverified = options.unverified;
  if (options.blocker.length) evidence.blockers = options.blocker;
  if (options.next?.trim()) evidence.next = options.next.trim();
  if (options.changed?.length) evidence.changed = options.changed;
  return Object.keys(evidence).length ? evidence : undefined;
}

export function checkpointCommand(parent: Command, name: string, fixedType?: EventType): void {
  const cmd = parent
    .command(`${name} <id>`)
    .option("--input <file>", "Versioned checkpoint JSON with stable retry key")
    .option("--summary <text>")
    .option("--key <key>")
    .option("--expect <revision>")
    .option("--check <result>", "Recorded verification command and outcome (repeatable)", collectList, [] as string[])
    .option("--unverified <item>", "Unverified item or scope gap (repeatable)", collectList, [] as string[])
    .option("--blocker <item>", "Current blocker (repeatable)", collectList, [] as string[])
    .option("--next <text>", "Next concrete action")
    .option("--changed <paths...>", "Recorded modified files (for evidence only; does not authorize auto-commit)")
    .option("--files <paths...>", "Explicit whole-file attribution for an authorized task-scope commit");

  if (!fixedType) {
    cmd.option("--type <eventType>", "Event type: checkpoint | decision | milestone | block | verify | native-goal");
  }

  cmd.action((id: string, raw: Record<string, unknown>) =>
    wrap(parent, () => {
      const options = raw as unknown as CheckpointFlags;
      const env = runtime(parent);
      writable(env);
      const hasInlineEvidence =
        options.check.length > 0 ||
        options.unverified.length > 0 ||
        options.blocker.length > 0 ||
        options.next !== undefined ||
        (options.changed?.length ?? 0) > 0;
      if (options.input && (hasInlineEvidence || options.type !== undefined)) {
        throw new PinniError("INVALID_DATA", "Do not mix --input with inline evidence/type flags");
      }
      if (!fixedType && (options.type === "done" || options.type === "handoff")) {
        throw new PinniError("INVALID_EVENT", `Use 'pinni ${options.type === "done" ? "task finish" : "handoff"}' instead of checkpoint --type ${options.type}`);
      }
      const resolved = resolveTaskSession(env.root, { explicitSession: env.session, platform: env.platform, taskId: id });
      const evidence = options.input ? undefined : buildEvidenceFromFlags(options);
      const input = options.input
        ? checkpointInput(inputFile(options.input))
        : checkpointInput({
            schemaVersion: 1,
            key: options.key ?? randomUUID(),
            type: (fixedType ?? options.type ?? "checkpoint") as EventType,
            summary: requiredText(options.summary, "--summary or --input"),
            expectedRevision: requiredText(options.expect, "--expect or --input"),
            ...(evidence ? { evidence } : {}),
          });
      if (fixedType) input.type = fixedType;
      const event: TraceEvent = checkpoint(env.root, id, {
        session: resolved.session,
        input,
        collected: { baseCommit: gitHead(env.root), verification: "not-run-by-checkpoint" },
      });
      return {
        schemaVersion: 1,
        event,
        sessionSource: resolved.source,
        git: autoCommit(env.root, event, { session: resolved.session, sessionSource: resolved.source, files: options.files }),
      };
    }),
  );
}
