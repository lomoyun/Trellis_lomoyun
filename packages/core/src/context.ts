import { hash, readText, relativeKey } from "./files.js";
import { stringify } from "yaml";
import { LiteError, resolveContextView, type ContextView, type Session, type Task, type TraceEvent } from "./model.js";
import { selectProjectSpecs, unfenced } from "./knowledge.js";
import { listTasks, readTask } from "./tasks.js";
import { readTrace, reportedEvidence, summarizeSessionTrace } from "./trace.js";
import { contextBudget } from "./config.js";

export const CONTEXT_BUDGET = 16 * 1024;
const TASK_BRIEF_WARNING_BYTES = 8 * 1024;
const OMITTED_CONTENT = "Budget exceeded: read this complete file at the recorded revision when needed; acceptance criteria were not partially truncated";
const INDEX = ".pinni/spec/index.md";
const TRACE_REF = /\.jsonl#\d+$/;
const AUTO_SPEC_REF = /^\.pinni\/spec\/.+:\d+-\d+(?:@\d+)?#[0-9a-f]{8}$/;
const PRD_SPEC_LINK = /\.pinni\/spec\/[a-zA-Z0-9._/-]+\.md\b/g;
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
  const view = resolveContextView(options.session, options.view);
  const result: ContextResult = { schemaVersion: 1, view, sections: [], warnings: [] };
  const id = options.id ?? options.session?.task;
  let loadedTask: LoadedTask | undefined;
  if (!id) {
    const listed = listTasks(root);
    result.candidates = listed.tasks.filter((task) => task.meta.status !== "done" && task.meta.status !== "cancelled")
      .map((task) => ({ id: task.meta.id, title: task.meta.title, directory: task.directory }));
    result.warnings = listed.warnings;
  } else loadedTask = addTask(root, id, result);
  if (view === "verify") result.warnings.push("请独立核对验收标准和实际改动，运行必要的检查。");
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
  if (loadedTask) {
    for (const key of loadedTask.prdSpecs) {
      if (result.sections.some((part) => part.path === key)) continue;
      const content = readText(root, key);
      if (content === null) result.warnings.push(`Spec missing: ${key}`);
      else result.sections.push({ path: key, revision: hash(content), content });
    }
    const excludePaths = new Set(result.sections.filter((part) => part.path.startsWith(".pinni/spec/")).map((part) => part.path));
    const queryText = [loadedTask.task.meta.title, verificationPrd(loadedTask.task), ...loadedTask.touchedFiles].join("\n");
    const auto = selectProjectSpecs(root, { queryText, excludePaths });
    result.warnings.push(...auto.warnings);
    for (const item of auto.matched) {
      result.sections.push({ path: item.ref, revision: item.revision, content: item.content });
    }
    if (auto.catalog) result.sections.push(auto.catalog);
  }
  const index = result.sections.find((part) => part.path === INDEX)?.content ?? readText(root, INDEX);
  if (index !== null) {
    if (Buffer.byteLength(index) > 1200) result.warnings.push(`${INDEX} 超过 1200 字节，请精简索引。`);
    if (!result.sections.some((part) => part.path === INDEX)) result.sections.push({ path: INDEX, revision: hash(index), content: index });
  }
  return fitBudget(result, budget, options.specs?.some((key) => relativeKey(key) === INDEX) ?? false);
}

/** 盲审只略去验收后连续附在文末的“完成情况 / 当前状态”列表或独立的“当前检查：”单行，不改原文。 */
export function verificationPrd(task: Task): string {
  const lines = task.prd.split("\n");
  let afterAcceptance = false;
  const reports: number[] = [];
  for (const i of unfenced(lines)) {
    const line = lines[i].trimEnd();
    if (/^## 验收(?:标准)?$|^验收：/.test(line)) afterAcceptance = true;
    if (!afterAcceptance) continue;
    if (/^## (?:完成情况|当前状态)$/.test(line) || (/^当前检查：\s*\S/.test(line) && !lines[i - 1]?.trim())) reports.push(i);
  }
  let end = lines.length;
  for (const report of reports.reverse()) {
    const body = lines.slice(report + 1, end).filter((line) => line.trim());
    if (lines[report].startsWith("##")) {
      if (!body.length || !body.every((line) => /^- +\S/.test(line))) break;
    } else if (body.length) break;
    end = report;
  }
  return end === lines.length ? task.prd : lines.slice(0, end).join("\n") + "\n";
}

interface LoadedTask { task: Task; prdSpecs: string[]; touchedFiles: string[] }

function extractPrdSpecs(prd: string): string[] {
  const lines = prd.split(/\r?\n/);
  const found = new Set<string>();
  for (const i of unfenced(lines)) {
    for (const match of lines[i].matchAll(PRD_SPEC_LINK)) {
      try {
        const key = relativeKey(match[0]);
        if (key.startsWith(".pinni/spec/") && key !== INDEX) found.add(key);
      } catch { /* 忽略非法路径文本 */ }
    }
  }
  return [...found];
}

function addTask(root: string, id: string, result: ContextResult): LoadedTask {
  const task = readTask(root, id);
  result.task = { id, title: task.meta.title, status: task.meta.status, revision: task.revision };
  for (const [path, file] of Object.entries(task.files)) {
    let content = file;
    if (result.view === "verify") {
      if (path.endsWith("/plan.md")) continue;
      if (task.format === "quick") content = `---\n${stringify(task.meta)}---\n${verificationPrd(task)}`;
      else if (path.endsWith("/prd.md")) content = verificationPrd(task);
    }
    result.sections.push({ path, revision: hash(file), content });
  }
  if (Buffer.byteLength(task.prd) + Buffer.byteLength(task.plan) > TASK_BRIEF_WARNING_BYTES) {
    result.warnings.push(`Task brief exceeds ${TASK_BRIEF_WARNING_BYTES} bytes: review independent deliverables; keep goal/scope/acceptance/steps concise and link details. No automatic split or truncation.`);
  }
  const events = selectTrace(readTrace(root, id), result.view);
  const touched = new Set<string>();
  for (const event of events) {
    result.sections.push({ path: `${task.directory}/trace/${event.session}.jsonl#${event.seq}`,
      revision: event.revision, content: traceSummary(event, result.view) });
    if (event.evidence && Object.keys(event.evidence).length) {
      const files = reportedEvidence(event.evidence).files;
      if (Array.isArray(files)) {
        for (const file of files) if (typeof file === "string") touched.add(file);
      }
    }
  }
  if (events.length && result.view !== "verify") result.warnings.push("Trace summaries are reported outcomes only; read referenced events for full evidence and snapshots when needed.");
  return { task, prdSpecs: extractPrdSpecs(verificationPrd(task)), touchedFiles: [...touched] };
}

function selectTrace(events: TraceEvent[], view: ContextView): TraceEvent[] {
  if (view === "full") return events;
  const groups = summarizeSessionTrace(events);
  return [...groups.values()].flatMap((group) => {
    const selected = new Set([group.latestStatus, group.latestEvidence]);
    if (view === "execute") selected.add(group.latestHandoff);
    return [...selected].filter((event) => event !== undefined).sort((a, b) => a.seq - b.seq);
  });
}

function traceSummary(event: TraceEvent, view: ContextView): string {
  const { id, task, session, seq, at, type, actor, revision, summary, evidence } = event;
  const baseCommit = event.collected?.baseCommit;
  const collected = typeof baseCommit === "string" || baseCommit === null ? { baseCommit } : undefined;
  const report = evidence && Object.keys(evidence).length ? reportedEvidence(evidence) : undefined;
  if (view === "verify") return JSON.stringify({
    revision, collected, reportedOnly: report?.reportedOnly,
    files: report?.files, blockers: report?.blockers, unverified: report?.unverified,
  });
  return JSON.stringify({
    id, task, session, seq, at, type, revision, summary,
    collected: view === "full" ? event.collected : collected,
    actor: view === "full" ? actor : { human: actor.human },
    evidence: view === "full" && report ? { ...report, fields: Object.keys(evidence ?? {}) } : report,
    rawEvidence: view === "full" ? evidence : undefined,
  });
}

function sectionPriority(section: ContextSection, explicitIndex: boolean): number {
  if (section.path === ".pinni/project.md") return 2;
  if (TRACE_REF.test(section.path)) return 6;
  if (section.path === ".pinni/spec" || (section.path === INDEX && !explicitIndex)) return 5;
  if (AUTO_SPEC_REF.test(section.path)) return 4;
  if (section.path.startsWith(".pinni/spec/")) return 3;
  if (section.path.endsWith("/prd.md")) return 0;
  return 1;
}

function fitBudget(result: ContextResult, budget: number, explicitIndex: boolean): ContextResult {
  result.sections.sort((a, b) => sectionPriority(a, explicitIndex) - sectionPriority(b, explicitIndex));
  let used = Buffer.byteLength(JSON.stringify(result));
  if (used <= budget) return result;
  // 先预留全部引用及短于省略提示的正文，按 JSON 转义后的字节差计算余量。
  const pending = [];
  const history = [];
  for (const section of result.sections) {
    const content = section.content;
    const trace = TRACE_REF.test(section.path);
    const omitted = result.view === "verify" ? "预算不足，请提高 --budget 后继续使用 --view verify。"
      : trace ? "Budget exceeded: read this event at the referenced sequence." : OMITTED_CONTENT;
    const cost = Buffer.byteLength(JSON.stringify({ content })) - Buffer.byteLength(JSON.stringify({ omitted }));
    if (cost <= 0) continue;
    delete section.content;
    section.omitted = omitted;
    used -= cost;
    const item = { section, content, cost };
    if (trace && result.view === "full") history.push(item);
    else pending.push(item);
  }
  if (used > budget) throw new LiteError("CONTEXT_BUDGET", "References exceed budget; select a task or increase --budget");
  // 审计视图优先装入会话末尾的证据，输出仍按原始序号排列。
  for (const { section, content, cost } of [...pending, ...history.reverse()]) {
    if (used + cost > budget) continue;
    used += cost;
    section.content = content;
    delete section.omitted;
  }
  return result;
}
