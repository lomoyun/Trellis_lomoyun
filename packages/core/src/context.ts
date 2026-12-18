import fs from "node:fs";
import { hash, readText, relativeKey, specFile } from "./files.js";
import { stringify } from "yaml";
import { LiteError, resolveContextView, type ContextView, type Session, type Task, type TraceEvent } from "./model.js";
import { unfenced } from "./knowledge.js";
import { listTasks, readTask, TASK_ROOT } from "./tasks.js";
import { readTaskTrace, reportedEvidence, summarizeSessionTrace } from "./trace.js";
import { contextBudget } from "./config.js";

export const CONTEXT_BUDGET = 16 * 1024;
const TASK_BRIEF_WARNING_BYTES = 8 * 1024;
const OMITTED_CONTENT = "Budget exceeded: read this complete file at the recorded revision when needed; acceptance criteria were not partially truncated";
const INDEX = ".pinni/spec/index.md";
const TRACE_REF = /\.jsonl#\d+$/;
const RULE = /^\s*(?:(?:[-+*]|\d+[.)])\s+)?规则\s*[:：]\s*(.*)$/;
const LEGACY_MENTION = /\.pinni\/spec\/[A-Za-z0-9._/-]+\.md\b/;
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
  let linked: string[] = [];
  if (!id) {
    const listed = listTasks(root);
    result.candidates = listed.tasks.filter((task) => task.meta.status !== "done" && task.meta.status !== "cancelled")
      .map((task) => ({ id: task.meta.id, title: task.meta.title, directory: task.directory }));
    result.warnings = listed.warnings;
  } else linked = addTask(root, id, result);
  if (view === "verify") result.warnings.push("请独立核对验收标准和实际改动，运行必要的检查。");
  const project = readText(root, ".pinni/project.md");
  if (project !== null) result.sections.push({ path: ".pinni/project.md", revision: hash(project), content: project });
  const explicitIndex = addSpecs(root, result, linked, options.specs ?? []);
  result.sections.sort((a, b) => sectionPriority(a, explicitIndex) - sectionPriority(b, explicitIndex));
  return fitBudget(result, budget);
}

/** @internal 仅独立的“规则：路径”建立依赖；旧式提及只提示一次。 */
export function prdSpecs(prd: string, warnings: string[] = [], archived = false): string[] {
  const lines = verificationPrd({ prd }).split(/\r?\n/);
  const found = new Set<string>();
  let legacy = false;
  for (const i of unfenced(lines)) {
    const rule = RULE.exec(lines[i]);
    if (!rule) {
      if (LEGACY_MENTION.test(lines[i])) legacy = true;
      continue;
    }
    const path = rule[1].trim().replaceAll("\\", "/");
    if (path) found.add(path);
    else warnings.push(`PRD 第 ${i + 1} 行的“规则：”后缺少 .pinni/spec/ 下的 Markdown 文件路径。`);
  }
  if (legacy) warnings.push(archived
    ? "普通路径不再自动加载。归档任务只读，请用 context --spec <路径> 临时加载。"
    : "普通路径不再自动加载。请在 PRD 中单独写一行“规则：路径”，或用 context --spec <路径> 临时加载。");
  return [...found];
}

/** 写任务时只提示、不拦截：PRD 点名但不存在或路径不安全的规范。 */
export function missingPrdSpecs(root: string, prd: string): string[] {
  const warnings: string[] = [];
  for (const key of prdSpecs(prd, warnings)) {
    try {
      if (specFile(root, key) === null) warnings.push(`PRD 点名的规范不存在：${key}`);
    } catch (error) {
      warnings.push(`PRD 点名的规范路径无效：${key}（${error instanceof Error ? error.message : String(error)}）`);
    }
  }
  return warnings;
}

function addSpecs(root: string, result: ContextResult, linked: string[], temporary: string[]): boolean {
  const seen = new Set<string>();
  function add(path: string, source: "prd" | "temporary" | "index"): void {
    let content: string | null;
    let key: string;
    try {
      key = relativeKey(path);
      if (seen.has(key)) return;
      seen.add(key);
      const file = specFile(root, key);
      content = file === null ? null : fs.readFileSync(file, "utf8");
    } catch (error) {
      // PRD 点名失效或可选索引缺失不应阻断接力；本次调用传入的非法路径仍是参数错误。
      if (source === "temporary") throw error;
      result.warnings.push(`跳过 spec ${path}：${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (content === null) {
      if (source !== "index") result.warnings.push(`Spec missing: ${key}`);
      return;
    }
    if (key === INDEX && Buffer.byteLength(content) > 1200) result.warnings.push(`${INDEX} 超过 1200 字节，请精简索引。`);
    result.sections.push({ path: key, revision: hash(content), content });
  }
  for (const path of linked) add(path, "prd");
  for (const path of temporary) add(path, "temporary");
  const explicitIndex = seen.has(INDEX);
  if (!explicitIndex) add(INDEX, "index");
  return explicitIndex;
}

/** 盲审只略去验收后连续附在文末的“完成情况 / 当前状态”列表或独立的“当前检查：”单行，不改原文。 */
export function verificationPrd(task: Pick<Task, "prd">): string {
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

function addTask(root: string, id: string, result: ContextResult): string[] {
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
  const events = selectTrace(readTaskTrace(root, id, task.directory), result.view);
  for (const event of events) {
    result.sections.push({ path: `${task.directory}/trace/${event.session}.jsonl#${event.seq}`,
      revision: event.revision, content: traceSummary(event, result.view) });
  }
  if (events.length && result.view !== "verify") result.warnings.push("Trace summaries are reported outcomes only; read referenced events for full evidence and snapshots when needed.");
  const linked = prdSpecs(task.prd, result.warnings, task.directory.startsWith(`${TASK_ROOT}/archive/`));
  const bound = task.meta.specs;
  if (bound === undefined) return linked;
  if (!Array.isArray(bound)) {
    result.warnings.push("跳过无效的任务 specs：应为路径数组。");
    return linked;
  }
  for (const path of bound) {
    if (typeof path === "string") linked.push(path);
    else result.warnings.push("跳过无效的任务 specs 条目：路径应为字符串。");
  }
  return linked;
}

function latestReviewHints(events: TraceEvent[]): Map<string, TraceEvent> {
  const hints = new Map<string, TraceEvent>();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.type === "handoff" || !event.evidence || hints.has(event.session)) continue;
    const { files, blockers, unverified } = reportedEvidence(event.evidence);
    if ([files, blockers, unverified].some((items) => Array.isArray(items) && items.length > 0)) {
      hints.set(event.session, event);
    }
  }
  return hints;
}

function selectTrace(events: TraceEvent[], view: ContextView): TraceEvent[] {
  if (view === "full") return events;
  const groups = summarizeSessionTrace(events);
  const hints = view === "verify" ? latestReviewHints(events) : undefined;
  return [...groups].flatMap(([session, group]) => {
    // 没有可见线索的历史会话仍保留原证据事件的版本和基线。
    const selected = new Set([group.latestStatus, hints?.get(session) ?? group.latestEvidence]);
    if (view === "execute") {
      selected.add(group.latestHandoff);
      selected.add(group.latestTried);
    }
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
  if (TRACE_REF.test(section.path)) return 5;
  if (section.path === INDEX && !explicitIndex) return 4;
  if (section.path.startsWith(".pinni/spec/")) return 3;
  if (section.path.endsWith("/prd.md") || section.path.endsWith("/task.md")) return 0;
  return 1;
}

/** 按已排定的优先级装入完整内容。CLI 补充必要警告时沿用同一预算。 */
export function fitBudget(result: ContextResult, budget: number): ContextResult {
  let used = Buffer.byteLength(JSON.stringify(result));
  if (used <= budget) return result;
  // 先预留全部引用及短于省略提示的正文，按 JSON 转义后的字节差计算余量。
  const pending = [];
  const history = [];
  for (const section of result.sections) {
    const content = section.content;
    if (content === undefined) continue;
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
