import { randomUUID } from "node:crypto";
import { parse, stringify } from "yaml";
import { canonicalJson, entries, hash, json, normalize, readText, relativeKey, safeName, specFile, withLock } from "./files.js";
import { LiteError, metadata, requiredText, type Task, type TaskMeta, type JsonObject } from "./model.js";
import { changesFor, transact } from "./transactions.js";

export const TASK_ROOT = ".pinni/tasks";
const PLAN_MARKER = "\n<!-- pinni:plan -->\n";
const PLAN_BOUNDARY = /\n<!-- (?:pinni|tll):plan -->\n/;

export function taskDirectory(id: string): string {
  return `${TASK_ROOT}/${safeName(id)}`;
}

export function taskFiles(task: Pick<Task, "format" | "meta" | "prd" | "plan" | "directory">): Record<string, string> {
  const dir = task.directory;
  if (task.format === "quick") return { [`${dir}/task.md`]: `---\n${stringify(task.meta)}---\n${task.prd}${PLAN_MARKER}${task.plan}` };
  return { [`${dir}/task.json`]: json(task.meta), [`${dir}/prd.md`]: task.prd, [`${dir}/plan.md`]: task.plan };
}

export function revision(files: Record<string, string>): string {
  return hash(canonicalJson(Object.fromEntries(Object.entries(files).map(([key, text]) => [key, normalize(text)]))));
}

function quickTask(text: string): { meta: TaskMeta; prd: string; plan: string } {
  const normalized = normalize(text);
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalized);
  if (!match) throw new LiteError("INVALID_TASK", "Quick task needs YAML frontmatter");
  const boundary = PLAN_BOUNDARY.exec(match[2]);
  if (!boundary) throw new LiteError("INVALID_TASK", "请保留 <!-- pinni:plan --> 分隔符");
  return { meta: metadata(parse(match[1])), prd: match[2].slice(0, boundary.index), plan: match[2].slice(boundary.index + boundary[0].length) };
}

export function readTask(root: string, id: string): Task {
  return readTaskDirectory(root, taskDirectory(id));
}

export function readTaskDirectory(root: string, directory: string): Task {
  const dir = relativeKey(directory);
  if (!dir.startsWith(`${TASK_ROOT}/`)) throw new LiteError("UNSAFE_PATH", "Not a task directory");
  const quick = readText(root, `${dir}/task.md`);
  const standard = readText(root, `${dir}/task.json`);
  if (quick !== null && standard !== null) throw new LiteError("CONFLICT", `Both task formats exist: ${dir}`);
  if (quick !== null) {
    const files = { [`${dir}/task.md`]: quick };
    const data = quickTask(quick);
    assertStoredId(data.meta, dir);
    return { ...data, format: "quick", files, revision: revision(files), directory: dir };
  }
  if (standard === null) throw new LiteError("NOT_FOUND", `Task not found: ${dir}`);
  const meta = metadata(JSON.parse(standard));
  assertStoredId(meta, dir);
  const prd = readText(root, `${dir}/prd.md`) ?? "";
  const plan = readText(root, `${dir}/plan.md`) ?? "";
  const files = { [`${dir}/task.json`]: standard, [`${dir}/prd.md`]: prd, [`${dir}/plan.md`]: plan };
  return { format: "standard", meta, prd, plan, files, revision: revision(files), directory: dir };
}

function assertStoredId(meta: TaskMeta, directory: string): void {
  if (safeName(meta.id) !== directory.split("/").at(-1)) throw new LiteError("INVALID_TASK", "Task identity does not match its stable directory");
}

export function listTasks(root: string, archive = false): { tasks: Task[]; warnings: string[] } {
  const result: { tasks: Task[]; warnings: string[] } = { tasks: [], warnings: [] };
  function visit(dir: string): void {
    for (const entry of entries(root, dir)) {
      if (!entry.isDirectory() || (!archive && entry.name === "archive")) continue;
      const child = `${dir}/${entry.name}`;
      if (readText(root, `${child}/task.json`) === null && readText(root, `${child}/task.md`) === null) { if (archive) visit(child); continue; }
      try { result.tasks.push(readTaskDirectory(root, child)); }
      catch (error) { result.warnings.push(`${child}: ${String(error)}`); }
    }
  }
  visit(TASK_ROOT);
  return result;
}

export interface NewTask {
  title: string;
  actor: string;
  id?: string;
  format?: "quick" | "standard";
  prd?: string;
  plan?: string;
  specs?: string[];
}

function setSpecs(root: string, meta: TaskMeta, value: unknown): void {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new LiteError("INVALID_DATA", "specs must be an array of paths");
  }
  const specs = [...new Set(value.map(relativeKey))];
  for (const key of specs) {
    if (!specFile(root, key)) throw new LiteError("NOT_FOUND", `Spec missing: ${key}`);
  }
  if (specs.length) meta.specs = specs;
  else delete meta.specs;
}

function assertPrdBoundary(prd: string, format: NewTask["format"], operation: "create" | "update"): void {
  // Quick 的分隔符自带前导换行，正文最后一行也可能被误读成计划起点。
  if (format === "standard" || !PLAN_BOUNDARY.test(normalize(prd + "\n"))) return;
  throw new LiteError("INVALID_DATA", operation === "create"
    ? "正文包含 Quick 计划分隔符，请加 --standard 分文件保存"
    : "正文包含 Quick 计划分隔符，请先执行 task expand，再用展开后返回的 revision 更新正文");
}

export function assertTaskBrief(input: Pick<NewTask, "prd" | "format">): void {
  if (!input.prd?.trim()) throw new LiteError("INVALID_DATA", "请用 --brief 或 --prd 提供非空的任务正文");
  assertPrdBoundary(input.prd, input.format, "create");
}

function initialPrd(input: NewTask): string {
  return input.prd ?? `# ${input.title}\n\n## 目标\n\n## 范围（做 / 不做）\n\n## 硬约束\n\n## 验收标准\n\n## 参考资料\n`;
}

/** @internal 调用方持有项目锁，校验并构造文档，不单独落盘。 */
export function prepareTask(root: string, input: NewTask): Omit<Task, "revision" | "files"> {
  const id = safeName(input.id ?? randomUUID());
  const directory = taskDirectory(id);
  if (listTasks(root, true).tasks.some((task) => task.meta.id.toLowerCase() === id.toLowerCase())) throw new LiteError("CONFLICT", `Task ID already exists: ${id}`);
  if (entries(root, directory).length) throw new LiteError("CONFLICT", `Directory is not empty: ${directory}`);
  const now = new Date().toISOString();
  const meta: TaskMeta = { schemaVersion: 1, id, title: requiredText(input.title, "title"), creator: requiredText(input.actor, "actor"), owner: input.actor, status: "draft", createdAt: now, updatedAt: now };
  if (input.specs !== undefined) setSpecs(root, meta, input.specs);
  return {
    directory, meta, format: input.format ?? "quick", prd: initialPrd(input),
    plan: input.plan ?? "- [ ] S1: 实现并验证\n",
  };
}

export function createTask(root: string, input: NewTask): Task {
  // 加锁时会补齐 .pinni/.gitignore，先检查草稿正文（含标题生成的模板）。
  assertPrdBoundary(initialPrd(input), input.format, "create");
  return withLock(root, "project", () => {
    const task = prepareTask(root, input);
    transact(root, changesFor(root, taskFiles(task)));
    return readTask(root, task.meta.id);
  });
}

export function assertRevision(task: Task, expected: string): void {
  if (task.revision !== expected) throw new LiteError("REVISION_CONFLICT", "任务已更新，请核对后再写入", { currentRevision: task.revision });
}

export interface TaskUpdate {
  expectedRevision: string;
  metadata?: JsonObject;
  prd?: string;
  plan?: string;
  specs?: string[];
}

export function updateTask(root: string, id: string, input: TaskUpdate): Task {
  return withLock(root, "project", () => {
    const task = readTask(root, id);
    assertRevision(task, input.expectedRevision);
    if (input.prd !== undefined) assertPrdBoundary(input.prd, task.format, "update");
    const { specs, ...patch } = input.metadata ?? {};
    if (input.specs !== undefined && specs !== undefined) {
      throw new LiteError("CONFLICT", "不能同时通过 --input 和命令行指定 specs");
    }
    for (const field of ["id", "schemaVersion", "creator", "createdAt"]) {
      if (field in patch && patch[field] !== task.meta[field]) throw new LiteError("IMMUTABLE_FIELD", field);
    }
    task.meta = metadata({ ...task.meta, ...patch, updatedAt: new Date().toISOString() });
    if (input.specs !== undefined || specs !== undefined) setSpecs(root, task.meta, input.specs ?? specs);
    task.prd = input.prd ?? task.prd;
    task.plan = input.plan ?? task.plan;
    transact(root, changesFor(root, taskFiles(task)));
    return readTask(root, id);
  });
}

export function expandTask(root: string, id: string, expected: string): Task {
  return withLock(root, "project", () => {
    const task = readTask(root, id);
    assertRevision(task, expected);
    if (task.format === "standard") return task;
    for (const name of ["task.json", "prd.md", "plan.md"]) {
      if (readText(root, `${task.directory}/${name}`) !== null) throw new LiteError("CONFLICT", `Expansion would overwrite ${name}`);
    }
    task.format = "standard";
    transact(root, changesFor(root, { ...taskFiles(task), [`${task.directory}/task.md`]: null }));
    return readTask(root, id);
  });
}
