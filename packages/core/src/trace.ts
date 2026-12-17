import { randomUUID } from "node:crypto";
import { PINNI_DIR, canonicalJson, entries, hash, json, readText, safeName, withLock } from "./files.js";
import {
  PinniError,
  checkpointInput,
  object,
  requiredText,
  type CheckpointInput,
  type JsonObject,
  type Session,
  type TraceEvent,
} from "./model.js";
import { assertRevision, readTask, revision, taskDirectory, taskFiles } from "./tasks.js";
import { changesFor, transact } from "./transactions.js";

function decodeEvent(value: unknown): TraceEvent {
  checkpointInput(value);
  const data = object(value);
  for (const field of ["id", "task", "session", "at", "revision", "requestHash"]) requiredText(data[field], field);
  if (!Number.isSafeInteger(data.seq) || Number(data.seq) < 1) throw new PinniError("INVALID_TRACE", "Invalid sequence");
  const actor = object(data.actor);
  requiredText(actor.human, "actor.human");
  requiredText(actor.platform, "actor.platform");
  if (!Object.values(object(data.snapshots)).every((text) => typeof text === "string")) {
    throw new PinniError("INVALID_TRACE", "Invalid snapshots");
  }
  return data as unknown as TraceEvent;
}

export function readTrace(root: string, id: string): TraceEvent[] {
  const dir = `${taskDirectory(id)}/trace`;
  const result: TraceEvent[] = [];
  for (const entry of entries(root, dir).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    const lines = (readText(root, `${dir}/${entry.name}`) ?? "").split(/\r?\n/).filter(Boolean);
    const events = lines.map((line) => decodeEvent(JSON.parse(line)));
    events.forEach((event, index) => {
      if (event.seq !== index + 1 || `${event.session}.jsonl` !== entry.name || event.task !== id) {
        throw new PinniError("INVALID_TRACE", `Broken trace sequence: ${entry.name}`);
      }
    });
    result.push(...events);
  }
  return result;
}

export interface SessionEventGroup {
  session: string;
  latestStatus?: TraceEvent;
  latestEvidence?: TraceEvent;
  latestHandoff?: TraceEvent;
}

function hasEvidence(event: TraceEvent): boolean {
  return event.evidence !== undefined && Object.keys(event.evidence).length > 0;
}

/**
 * 按会话分别提取：最新状态事件、最新含 evidence 的验证/检查点事件、最新交接事件。
 * 解决历史任务以无 evidence 的 done 结尾时验证记录被覆盖的问题；不按跨会话时间戳推断因果。
 */
export function selectSessionEvents(events: TraceEvent[]): SessionEventGroup[] {
  const groups = new Map<string, SessionEventGroup>();
  for (const event of events) {
    let group = groups.get(event.session);
    if (!group) {
      group = { session: event.session };
      groups.set(event.session, group);
    }
    if (event.type === "handoff") group.latestHandoff = event;
    else group.latestStatus = event;
    if (hasEvidence(event)) group.latestEvidence = event;
  }
  return [...groups.values()];
}

export function uniqueSelectedEvents(group: SessionEventGroup): TraceEvent[] {
  const seen = new Set<string>();
  const ordered = [group.latestEvidence, group.latestStatus, group.latestHandoff]
    .filter((item): item is TraceEvent => item !== undefined)
    .sort((a, b) => a.seq - b.seq);
  const result: TraceEvent[] = [];
  for (const event of ordered) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    result.push(event);
  }
  return result;
}

export function checkpoint(
  root: string,
  id: string,
  options: { session: Session; input: CheckpointInput; collected?: JsonObject },
): TraceEvent {
  return withLock(root, "project", () => {
    const input = checkpointInput(options.input);
    const session = options.session;
    safeName(session.id);
    if (session.task !== id) throw new PinniError("SESSION_MISMATCH", "Bind this session to the task first");
    const events = readTrace(root, id);
    const requestHash = hash(canonicalJson({ input, actor: session.actor }));
    const previous = events.find((event) => event.key === input.key);
    if (previous) {
      if (previous.requestHash !== requestHash) {
        throw new PinniError("IDEMPOTENCY_CONFLICT", "This key was used for a different request");
      }
      return previous;
    }
    const task = readTask(root, id);
    assertRevision(task, input.expectedRevision);
    if (input.type === "done") {
      task.meta.status = "done";
      task.meta.updatedAt = new Date().toISOString();
    }
    const snapshots = input.type === "done" ? taskFiles(task) : task.files;
    const own = events.filter((event) => event.session === session.id);
    const event: TraceEvent = {
      ...input,
      id: randomUUID(),
      task: id,
      session: session.id,
      seq: own.length + 1,
      at: new Date().toISOString(),
      actor: session.actor,
      revision: revision(snapshots),
      snapshots,
      requestHash,
      collected: options.collected,
    };
    const traceKey = `${task.directory}/trace/${session.id}.jsonl`;
    const desired: Record<string, string> = {
      ...snapshots,
      [traceKey]: `${[...own, event].map((item) => JSON.stringify(item)).join("\n")}\n`,
    };
    if (input.type === "handoff") desired[handoffPath(event)] = handoffText(event);
    transact(root, changesFor(root, desired));
    return event;
  });
}

export function handoffPath(event: TraceEvent): string {
  return `${PINNI_DIR}/workspace/${hash(event.actor.human).slice(0, 16)}/${event.session}/${event.id}.md`;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

/** 面向下一任智能体的工具中立交接文档：只留客观事实、约束与证据引用。 */
export function handoffText(event: TraceEvent): string {
  const ev = event.evidence ?? {};
  const files = [...stringList(ev.changed), ...stringList(ev.files)];
  const checks = stringList(ev.checks);
  const unverified = stringList(ev.unverified);
  const blockers = stringList(ev.blockers);
  const next = typeof ev.next === "string" && ev.next.trim() ? ev.next.trim() : null;
  const lines = [
    `# 交接：${event.task}`,
    "",
    "> 以下仅记录客观事实、约束与前任自报证据；请结合当前代码与验收标准独立判断，勿沿用前任风格。",
    "",
    `- 任务版本：\`${event.revision}\``,
    `- Trace 引用：\`${taskDirectory(event.task)}/trace/${event.session}.jsonl#${event.seq}\``,
    `- 记录时间：${event.at}`,
    "",
    "## 当前结论",
    "",
    event.summary,
  ];
  if (files.length) lines.push("", "## 已改动文件", "", ...files.map((item) => `- \`${item}\``));
  if (checks.length) lines.push("", "## 已跑验证（前任自报，待独立核实）", "", ...checks.map((item) => `- ${item}`));
  if (unverified.length) lines.push("", "## 未验证项", "", ...unverified.map((item) => `- ${item}`));
  if (blockers.length) lines.push("", "## 当前阻塞", "", ...blockers.map((item) => `- ${item}`));
  if (next) lines.push("", "## 下一步", "", next);
  lines.push("", "## 原始证据（reported，未独立核实）", "", "```json", `${json(ev).trimEnd()}`, "```", "");
  return lines.join("\n");
}
