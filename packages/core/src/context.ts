import { PINNI_DIR, hash, readText, relativeKey } from "./files.js";
import { PinniError, contextView, type ContextView, type JsonObject, type Session, type TraceEvent } from "./model.js";
import { listTasks, quickPrdOnly, readTask } from "./tasks.js";
import { readTrace, selectSessionEvents, uniqueSelectedEvents } from "./trace.js";
import { contextBudget } from "./config.js";

export const CONTEXT_BUDGET = 16 * 1024;
export const SPEC_INDEX_PATH = `${PINNI_DIR}/spec/index.md`;
const SPEC_INDEX_WARNING_BYTES = 1200;
const TASK_BRIEF_WARNING_BYTES = 8 * 1024;
const OMITTED_CONTENT = "Budget exceeded: read this complete file at the recorded revision when needed; acceptance criteria were not partially truncated";
const PRIORITY = { project: 0, task: 1, spec: 2, specIndex: 3, trace: 4 } as const;

export interface ContextSection {
  path: string;
  revision: string;
  content?: string;
  omitted?: string;
}

export interface ContextResult {
  schemaVersion: 1;
  view: ContextView;
  task?: { id: string; title: string; status: string; revision: string };
  candidates?: { id: string; title: string; directory: string }[];
  sections: ContextSection[];
  warnings: string[];
}

export function context(
  root: string,
  options: { id?: string; session?: Session; budget?: number; specs?: string[]; view?: ContextView } = {},
): ContextResult {
  const budget = options.budget ?? contextBudget(root, CONTEXT_BUDGET);
  if (!Number.isSafeInteger(budget) || budget < 1024) {
    throw new PinniError("INVALID_BUDGET", "Context budget must be at least 1024 bytes");
  }
  const view = contextView(options.view ?? options.session?.view ?? "execute");
  const result: ContextResult = { schemaVersion: 1, view, sections: [], warnings: [] };
  const id = options.id ?? options.session?.task;
  if (!id) {
    const listed = listTasks(root);
    result.candidates = listed.tasks
      .filter((task) => task.meta.status !== "done" && task.meta.status !== "cancelled")
      .map((task) => ({ id: task.meta.id, title: task.meta.title, directory: task.directory }));
    result.warnings = listed.warnings;
  } else {
    addTask(root, id, view, result);
  }
  const project = readText(root, `${PINNI_DIR}/project.md`);
  if (project !== null) result.sections.push({ path: `${PINNI_DIR}/project.md`, revision: hash(project), content: project });
  for (const spec of options.specs ?? []) {
    const key = relativeKey(spec);
    if (!key.startsWith(`${PINNI_DIR}/spec/`)) {
      throw new PinniError("UNSAFE_PATH", `Explicit spec references must be inside ${PINNI_DIR}/spec`);
    }
    const content = readText(root, key);
    if (content === null) result.warnings.push(`Spec missing: ${key}`);
    else result.sections.push({ path: key, revision: hash(content), content });
  }
  const specIndex = readText(root, SPEC_INDEX_PATH);
  if (specIndex !== null && !result.sections.some((section) => section.path === SPEC_INDEX_PATH)) {
    if (Buffer.byteLength(specIndex) > SPEC_INDEX_WARNING_BYTES) {
      result.warnings.push(`${SPEC_INDEX_PATH} exceeds ${SPEC_INDEX_WARNING_BYTES} bytes: keep the knowledge index concise.`);
    }
    result.sections.push({ path: SPEC_INDEX_PATH, revision: hash(specIndex), content: specIndex });
  }
  return fitBudget(result, budget);
}

function addTask(root: string, id: string, view: ContextView, result: ContextResult): void {
  const task = readTask(root, id);
  result.task = { id, title: task.meta.title, status: task.meta.status, revision: task.revision };
  if (view === "verify") {
    if (task.format === "quick") {
      const prdDoc = quickPrdOnly(task);
      result.sections.push({ path: `${task.directory}/task.md#prd`, revision: hash(prdDoc), content: prdDoc });
    } else {
      for (const name of ["task.json", "prd.md"]) {
        const key = `${task.directory}/${name}`;
        const content = task.files[key];
        if (content !== undefined) result.sections.push({ path: key, revision: hash(content), content });
      }
    }
    result.warnings.push(
      "独立验收视图：已隐藏前序实现计划（Plan）、自由过程叙述与前任工具信息；前任自报检查项未独立核实，请对照真实代码 diff 与验收标准独立判断。",
    );
  } else {
    result.sections.push(...Object.entries(task.files).map(([path, content]) => ({ path, revision: hash(content), content })));
    if (Buffer.byteLength(task.prd) + Buffer.byteLength(task.plan) > TASK_BRIEF_WARNING_BYTES) {
      result.warnings.push(
        `Task brief exceeds ${TASK_BRIEF_WARNING_BYTES} bytes: review independent deliverables; keep goal/scope/acceptance/steps concise and link details. No automatic split or truncation.`,
      );
    }
  }
  const events = readTrace(root, id);
  const groups = selectSessionEvents(events);
  let addedTrace = 0;
  for (const group of groups) {
    if (view === "verify") {
      const verifyEvents = [group.latestEvidence, group.latestStatus].filter((item): item is TraceEvent => item !== undefined);
      const seen = new Set<string>();
      for (const event of verifyEvents.sort((a, b) => a.seq - b.seq)) {
        if (seen.has(event.id)) continue;
        seen.add(event.id);
        const projected = verifyTraceSummary(event);
        if (projected === null) continue;
        result.sections.push({
          path: `${task.directory}/trace/${event.session}.jsonl#${event.seq}`,
          revision: event.revision,
          content: JSON.stringify(projected),
        });
        addedTrace += 1;
      }
      continue;
    }
    for (const event of uniqueSelectedEvents(group)) {
      result.sections.push({
        path: `${task.directory}/trace/${event.session}.jsonl#${event.seq}`,
        revision: event.revision,
        content: view === "full" ? fullTraceSummary(event) : executeTraceSummary(event),
      });
      addedTrace += 1;
    }
  }
  if (addedTrace > 0 && view !== "verify") {
    result.warnings.push("Trace summaries are reported outcomes only; read referenced events for full evidence and snapshots when needed.");
  }
}

function objectiveFacts(evidence: JsonObject | undefined): JsonObject | undefined {
  if (!evidence) return undefined;
  const facts: JsonObject = {};
  for (const key of ["files", "changed", "checks", "unverified", "blockers", "next"]) {
    if (evidence[key] !== undefined) facts[key] = evidence[key];
  }
  return Object.keys(facts).length ? facts : undefined;
}

/** 执行视图中立投影：隐去前任工具/平台身份，保留状态、事实摘要与完整证据存在标记。 */
function executeTraceSummary(event: TraceEvent): string {
  const facts = objectiveFacts(event.evidence);
  const hasEvidence = event.evidence !== undefined && Object.keys(event.evidence).length > 0;
  return JSON.stringify({
    id: event.id,
    task: event.task,
    session: event.session,
    seq: event.seq,
    at: event.at,
    type: event.type,
    revision: event.revision,
    summary: event.summary,
    ...(facts ? { facts } : {}),
    ...(hasEvidence ? { hasEvidence: true } : {}),
  });
}

/** 独立验收视图投影：剥离前任自由叙述 summary 与 actor，仅保留客观核查锚点。 */
function verifyTraceSummary(event: TraceEvent): JsonObject | null {
  const ev = event.evidence;
  const baseCommit = event.collected?.baseCommit;
  const changed = ev?.changed ?? ev?.files;
  const unverified = ev?.unverified;
  const blockers = ev?.blockers;
  const checks = ev?.checks;
  const evidenceKeys = ev ? Object.keys(ev) : [];
  if (baseCommit === undefined && evidenceKeys.length === 0) return null;
  return {
    type: event.type,
    seq: event.seq,
    at: event.at,
    revision: event.revision,
    ...(baseCommit === undefined ? {} : { baseCommit }),
    ...(changed === undefined ? {} : { changedFiles: changed }),
    ...(unverified === undefined ? {} : { unverified }),
    ...(blockers === undefined ? {} : { blockers }),
    ...(checks === undefined ? {} : { reportedChecks: checks, reportedOnly: true }),
    ...(evidenceKeys.length ? { evidenceKeys, reportedOnly: true } : {}),
  };
}

/** 完整审计视图：保留人员、平台与证据概要。 */
function fullTraceSummary(event: TraceEvent): string {
  const hasEvidence = event.evidence !== undefined && Object.keys(event.evidence).length > 0;
  return JSON.stringify({
    id: event.id,
    task: event.task,
    session: event.session,
    seq: event.seq,
    at: event.at,
    type: event.type,
    actor: event.actor,
    revision: event.revision,
    summary: event.summary,
    ...(event.collected ? { collected: event.collected } : {}),
    ...(hasEvidence ? { evidence: event.evidence } : {}),
  });
}

function sectionPriority(section: ContextSection): number {
  if (section.path === `${PINNI_DIR}/project.md`) return PRIORITY.project;
  if (section.path === SPEC_INDEX_PATH) return PRIORITY.specIndex;
  if (/\.jsonl#\d+$/.test(section.path)) return PRIORITY.trace;
  if (section.path.startsWith(`${PINNI_DIR}/spec/`)) return PRIORITY.spec;
  return PRIORITY.task;
}

function fitBudget(result: ContextResult, budget: number): ContextResult {
  if (Buffer.byteLength(JSON.stringify(result)) <= budget) return result;
  const pending = result.sections
    .map((section) => {
      const content = section.content;
      delete section.content;
      section.omitted = OMITTED_CONTENT;
      return { section, content };
    })
    .sort((a, b) => sectionPriority(a.section) - sectionPriority(b.section));
  let used = Buffer.byteLength(JSON.stringify(result));
  for (const { section, content } of pending) {
    section.content = content;
    delete section.omitted;
    const candidate = Buffer.byteLength(JSON.stringify(result));
    if (candidate <= budget || candidate <= used) {
      used = candidate;
      continue;
    }
    delete section.content;
    section.omitted = OMITTED_CONTENT;
  }
  if (used > budget) throw new PinniError("CONTEXT_BUDGET", "References exceed budget; select a task or increase --budget");
  return result;
}
