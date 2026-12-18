import { randomUUID } from "node:crypto";
import { canonicalJson, entries, hash, readText, withLock } from "./files.js";
import { checkpointInput, LiteError, object, requiredText, type CheckpointInput, type JsonObject, type Session, type TraceEvent } from "./model.js";
import { assertRevision, locateTaskDirectory, readWritableTask, revision, taskDirectory, taskFiles } from "./tasks.js";
import { readSession, resolveTaskSession } from "./sessions.js";
import { changesFor, transact } from "./transactions.js";

function decodeEvent(value: unknown): TraceEvent {
  checkpointInput(value);
  const data = object(value);
  for (const field of ["id", "task", "session", "at", "revision", "requestHash"]) requiredText(data[field], field);
  if (!Number.isSafeInteger(data.seq) || Number(data.seq) < 1) throw new LiteError("INVALID_TRACE", "Invalid sequence");
  const actor = object(data.actor);
  requiredText(actor.human, "actor.human");
  requiredText(actor.platform, "actor.platform");
  if (!Object.values(object(data.snapshots)).every((text) => typeof text === "string")) throw new LiteError("INVALID_TRACE", "Invalid snapshots");
  return data as unknown as TraceEvent;
}

export function readTrace(root: string, id: string): TraceEvent[] {
  return readTaskTrace(root, id, locateTaskDirectory(root, id));
}

/** @internal 使用读取任务时已定位的目录，保证事件路径与任务文档一致。 */
export function readTaskTrace(root: string, id: string, directory: string): TraceEvent[] {
  const dir = `${directory}/trace`;
  const result: TraceEvent[] = [];
  for (const entry of entries(root, dir).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    const lines = (readText(root, `${dir}/${entry.name}`) ?? "").split(/\r?\n/).filter(Boolean);
    const events = lines.map((line) => decodeEvent(JSON.parse(line)));
    events.forEach((event, index) => {
      if (event.seq !== index + 1 || `${event.session}.jsonl` !== entry.name || event.task !== id) throw new LiteError("INVALID_TRACE", `Broken trace sequence: ${entry.name}`);
    });
    result.push(...events);
  }
  return result;
}

export function checkpoint(root: string, id: string, options: { session: Session; input: CheckpointInput; autoResolved?: boolean; collected?: JsonObject }): TraceEvent {
  return withLock(root, "project", () => {
    const input = checkpointInput(options.input);
    const session = options.autoResolved
      ? resolveTaskSession(root, { taskId: id }).session
      : readSession(root, options.session.id);
    if (session.id !== options.session.id || session.task !== id) throw new LiteError("SESSION_MISMATCH", "Bind this session to the task first");
    const task = readWritableTask(root, id);
    const events = readTaskTrace(root, id, task.directory);
    const requestHash = hash(canonicalJson({ input, actor: session.actor }));
    const previous = events.find((event) => event.key === input.key);
    if (previous) {
      if (previous.requestHash !== requestHash) throw new LiteError("IDEMPOTENCY_CONFLICT", "This key was used for a different request");
      return previous;
    }
    assertRevision(task, input.expectedRevision);
    if (input.type === "done") { task.meta.status = "done"; task.meta.updatedAt = new Date().toISOString(); }
    const snapshots = input.type === "done" ? taskFiles(task) : task.files;
    const own = events.filter((event) => event.session === session.id);
    const event: TraceEvent = { ...input, id: randomUUID(), task: id, session: session.id, seq: own.length + 1, at: new Date().toISOString(), actor: session.actor, revision: revision(snapshots), snapshots, requestHash, collected: options.collected };
    const traceKey = `${task.directory}/trace/${session.id}.jsonl`;
    const desired: Record<string, string> = { ...snapshots, [traceKey]: [...own, event].map((item) => JSON.stringify(item)).join("\n") + "\n" };
    if (input.type === "handoff") desired[handoffPath(event)] = handoffText(event);
    transact(root, changesFor(root, desired));
    return event;
  });
}

export function handoffPath(event: TraceEvent): string {
  return `.pinni/workspace/${hash(event.actor.human).slice(0, 16)}/${event.session}/${event.id}.md`;
}

interface SessionTrace {
  latestStatus?: TraceEvent;
  latestEvidence?: TraceEvent;
  latestHandoff?: TraceEvent;
  latestTried?: TraceEvent;
}

export function summarizeSessionTrace(events: TraceEvent[]): Map<string, SessionTrace> {
  const sessions = new Map<string, SessionTrace>();
  for (const event of events) {
    const latest = sessions.get(event.session) ?? {};
    if (textItems(event.evidence?.tried)?.length) latest.latestTried = event;
    if (event.type === "handoff") latest.latestHandoff = event;
    else {
      latest.latestStatus = event;
      // 仅记录尝试和交接时，不覆盖此前用于验收的证据。
      if (event.evidence && Object.keys(event.evidence).some((key) => key !== "tried")) latest.latestEvidence = event;
    }
    sessions.set(event.session, latest);
  }
  return sessions;
}

function textItems(...values: unknown[]): string[] | undefined {
  const lists = values.filter((value) => typeof value === "string" || Array.isArray(value));
  if (!lists.length) return undefined;
  return [...new Set(lists.flat().filter((item): item is string => typeof item === "string" && !!item.trim()))];
}

/** @internal 两套 CLI 的字段和旧 Trace 在读取时归一，不改写原始证据。 */
export function reportedEvidence(evidence: JsonObject): JsonObject {
  const raw = evidence.checks ?? evidence.verification ?? evidence.commands
    ?? (typeof evidence.command === "string" ? [evidence] : undefined);
  const checks = raw === undefined
    ? Object.entries(evidence).flatMap(([command, value]) =>
      value && typeof value === "object" && "exitCode" in value ? [{ command, exitCode: value.exitCode }] : [])
    : Array.isArray(raw) ? raw : [raw];
  const reportedChecks = checks.map((check) => {
    if (typeof check === "string") return check;
    if (!check || typeof check !== "object") return undefined;
    const fields = Object.entries(check).filter(([key, value]) =>
      ["command", "name", "result", "status", "exitCode", "passed", "failed", "skipped"].includes(key)
      && ["string", "number", "boolean"].includes(typeof value));
    return fields.length ? Object.fromEntries(fields) : undefined;
  }).filter(Boolean);
  const unrun = evidence.unrunChecks;
  const commands = unrun && typeof unrun === "object" && "commands" in unrun ? unrun.commands : unrun;
  return {
    files: textItems(evidence.files, evidence.changed),
    blockers: textItems(evidence.blockers, evidence.blocker),
    unverified: textItems(evidence.unverified, commands, evidence.unfinished, evidence.limitations, evidence.limits),
    tried: textItems(evidence.tried),
    next: textItems(evidence.next),
    reportedOnly: true, reportedChecks,
  };
}

export function handoffText(event: TraceEvent): string {
  const evidence = reportedEvidence(event.evidence ?? {});
  const blocks = [
    ["当前进展", event.summary],
    ["硬约束与阻塞", evidence.blockers],
    ...(evidence.tried ? [["已试方案与结果", evidence.tried]] : []),
    ["已改文件", evidence.files],
    ["报告的验证结果", evidence.reportedChecks],
    ["未验证项", evidence.unverified],
    ["前任建议下一步（非硬约束）", evidence.next],
  ];
  const content = blocks.map(([title, value]) => {
    const body = Array.isArray(value) ? value : [value ?? "未记录"];
    return `## ${title}\n\n${body.map((item) => typeof item === "string" ? item : JSON.stringify(item)).join("\n") || "未记录"}`;
  });
  return `# 交接：${event.task}\n\n仅记录客观事实与约束，请结合当前代码独立判断。\n\n${content.join("\n\n")}\n\n版本：${event.revision}\n记录：${taskDirectory(event.task)}/trace/${event.session}.jsonl#${event.seq}\n`;
}
