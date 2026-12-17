import { hash, readText, relativeKey } from "./files.js";
import { stringify } from "yaml";
import { contextView, LiteError, type ContextView, type JsonObject, type Session, type TraceEvent } from "./model.js";
import { listTasks, readTask } from "./tasks.js";
import { readTrace, summarizeSessionTrace } from "./trace.js";
import { contextBudget } from "./config.js";

export const CONTEXT_BUDGET = 16 * 1024;
const TASK_BRIEF_WARNING_BYTES = 8 * 1024;
const OMITTED_CONTENT = "Budget exceeded: read this complete file at the recorded revision when needed; acceptance criteria were not partially truncated";
const INDEX = ".pinni/spec/index.md";
interface ContextSection { path: string; revision: string; content?: string; omitted?: string }
export interface ContextResult {
  schemaVersion: 1;
  view: ContextView;
  task?: { id: string; title: string; status: string; revision: string };
  candidates?: { id: string; title: string; directory: string }[];
  sections: ContextSection[];
  warnings: string[];
}

export function context(root: string, options: { id?: string; session?: Session; view?: ContextView; budget?: number; specs?: string[] } = {}): ContextResult {
  const budget = options.budget ?? contextBudget(root, CONTEXT_BUDGET);
  if (!Number.isSafeInteger(budget) || budget < 1024) throw new LiteError("INVALID_BUDGET", "Context budget must be at least 1024 bytes");
  const view = contextView(options.view ?? process.env.PINNI_CONTEXT_VIEW ?? options.session?.view ?? "execute");
  const result: ContextResult = { schemaVersion: 1, view, sections: [], warnings: [] };
  const id = options.id ?? options.session?.task;
  if (!id) {
    const listed = listTasks(root);
    result.candidates = listed.tasks.filter((task) => task.meta.status !== "done" && task.meta.status !== "cancelled")
      .map((task) => ({ id: task.meta.id, title: task.meta.title, directory: task.directory }));
    result.warnings = listed.warnings;
  } else addTask(root, id, result);
  if (view === "verify") result.warnings.push("请独立核对验收标准、实际改动和测试。报告的检查仅供定位，不能代替独立验收。");
  const project = readText(root, ".pinni/project.md");
  if (project !== null) result.sections.push({ path: ".pinni/project.md", revision: hash(project), content: project });
  for (const spec of options.specs ?? []) {
    const key = relativeKey(spec);
    if (!key.startsWith(".pinni/spec/")) throw new LiteError("UNSAFE_PATH", "Explicit spec references must be inside .pinni/spec");
    if (result.sections.some((part) => part.path === key)) continue;
    const content = readText(root, key);
    if (content === null) result.warnings.push(`Spec missing: ${key}`);
    else result.sections.push({ path: key, revision: hash(content), content });
  }
  const index = result.sections.find((part) => part.path === INDEX)?.content ?? readText(root, INDEX);
  if (index !== null) {
    if (Buffer.byteLength(index) > 1200) result.warnings.push(`${INDEX} 超过 1200 字节，请精简索引。`);
    if (!result.sections.some((part) => part.path === INDEX)) result.sections.push({ path: INDEX, revision: hash(index), content: index });
  }
  return fitBudget(result, budget, options.specs?.some((key) => relativeKey(key) === INDEX) ?? false);
}

function addTask(root: string, id: string, result: ContextResult): void {
  const task = readTask(root, id);
  result.task = { id, title: task.meta.title, status: task.meta.status, revision: task.revision };
  for (const [path, file] of Object.entries(task.files)) {
    if (result.view === "verify" && path.endsWith("/plan.md")) continue;
    const content = result.view === "verify" && task.format === "quick"
      ? `---\n${stringify(task.meta)}---\n${task.prd}` : file;
    result.sections.push({ path, revision: hash(file), content });
  }
  if (Buffer.byteLength(task.prd) + Buffer.byteLength(task.plan) > TASK_BRIEF_WARNING_BYTES) {
    result.warnings.push(`Task brief exceeds ${TASK_BRIEF_WARNING_BYTES} bytes: review independent deliverables; keep goal/scope/acceptance/steps concise and link details. No automatic split or truncation.`);
  }
  const latest = summarizeSessionTrace(readTrace(root, id));
  for (const group of latest.values()) {
    for (const event of new Set([group.latestStatus, group.latestEvidence, group.latestHandoff])) {
      if (!event) continue;
      result.sections.push({ path: `${task.directory}/trace/${event.session}.jsonl#${event.seq}`,
        revision: event.revision, content: traceSummary(event, result.view) });
    }
  }
  if (latest.size && result.view !== "verify") result.warnings.push("Trace summaries are reported outcomes only; read referenced events for full evidence and snapshots when needed.");
}

// 只投影核查字段；历史事件也有以命令为键、以 verification 或 commands 存放的格式。
function reportedEvidence(evidence: JsonObject): JsonObject {
  const raw = evidence.checks ?? evidence.verification ?? evidence.commands
    ?? (typeof evidence.command === "string" ? [evidence] : undefined);
  const checks = raw === undefined
    ? Object.entries(evidence).flatMap(([command, value]) =>
      value && typeof value === "object" && "exitCode" in value ? [{ command, exitCode: value.exitCode }] : [])
    : Array.isArray(raw) ? raw : [raw];
  const reportedChecks = checks.map((check) => {
    if (typeof check === "string") return check;
    if (!check || typeof check !== "object") return undefined;
    return Object.fromEntries(Object.entries(check).filter(([key, value]) =>
      ["command", "name", "result", "status", "exitCode", "passed", "failed", "skipped"].includes(key)
      && ["string", "number", "boolean"].includes(typeof value)));
  }).filter(Boolean);
  const strings = (input: unknown): string[] | undefined => typeof input === "string" ? [input]
    : Array.isArray(input) ? input.filter((item) => typeof item === "string") : undefined;
  return {
    files: strings(evidence.files),
    unverified: strings(evidence.unverified ?? evidence.unrunChecks ?? evidence.unfinished ?? evidence.limitations),
    reportedOnly: true, reportedChecks,
  };
}

function traceSummary(event: TraceEvent, view: ContextView): string {
  const { id, task, session, seq, at, type, actor, revision, summary, evidence } = event;
  const baseCommit = event.collected?.baseCommit;
  const collected = typeof baseCommit === "string" || baseCommit === null ? { baseCommit } : undefined;
  const report = evidence && Object.keys(evidence).length ? reportedEvidence(evidence) : undefined;
  if (view === "verify") return JSON.stringify({ revision, collected, ...report });
  return JSON.stringify({
    id, task, session, seq, at, type, revision, summary, collected,
    actor: view === "full" ? actor : { human: actor.human },
    evidence: view === "full" && report ? { ...report, fields: Object.keys(evidence ?? {}) } : report,
  });
}

function sectionPriority(section: ContextSection, explicitIndex: boolean): number {
  if (section.path === ".pinni/project.md") return 0;
  if (/\.jsonl#\d+$/.test(section.path)) return 4;
  if (section.path === INDEX && !explicitIndex) return 3;
  if (section.path.startsWith(".pinni/spec/")) return 2;
  return 1;
}

function fitBudget(result: ContextResult, budget: number, explicitIndex: boolean): ContextResult {
  result.sections.sort((a, b) => sectionPriority(a, explicitIndex) - sectionPriority(b, explicitIndex));
  if (Buffer.byteLength(JSON.stringify(result)) <= budget) return result;
  // 先预留全部引用，再逐项装入完整正文；超大项不能挤掉之后的小项。
  const omission = result.view === "verify" ? "预算不足，请提高 --budget 后继续使用 --view verify。" : OMITTED_CONTENT;
  const pending = result.sections.map((section) => {
    const content = section.content;
    delete section.content;
    section.omitted = omission;
    return { section, content };
  });
  let used = Buffer.byteLength(JSON.stringify(result));
  for (const { section, content } of pending) {
    section.content = content;
    delete section.omitted;
    const candidate = Buffer.byteLength(JSON.stringify(result));
    if (candidate <= budget || candidate <= used) { used = candidate; continue; }
    delete section.content;
    section.omitted = omission;
  }
  if (used > budget) throw new LiteError("CONTEXT_BUDGET", "References exceed budget; select a task or increase --budget");
  return result;
}
