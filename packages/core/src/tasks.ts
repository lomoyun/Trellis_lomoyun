import { randomUUID } from "node:crypto";
import { parse, stringify } from "yaml";
import { canonicalJson, entries, hash, json, normalize, readText, relativeKey, safeName, withLock } from "./files.js";
import { LiteError, metadata, requiredText, type Task, type TaskMeta, type JsonObject } from "./model.js";
import { changesFor, transact } from "./transactions.js";

export const TASK_ROOT = ".pinni/tasks";
const PLAN_MARKER = "\n<!-- pinni:plan -->\n";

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
  const boundary = /\n<!-- (?:pinni|tll):plan -->\n/.exec(match[2]);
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
}

export function createTask(root: string, input: NewTask): Task {
  return withLock(root, "project", () => {
    const id = safeName(input.id ?? randomUUID());
    const directory = taskDirectory(id);
    if (listTasks(root, true).tasks.some((task) => task.meta.id.toLowerCase() === id.toLowerCase())) throw new LiteError("CONFLICT", `Task ID already exists: ${id}`);
    if (entries(root, directory).length) throw new LiteError("CONFLICT", `Directory is not empty: ${directory}`);
    const now = new Date().toISOString();
    const meta: TaskMeta = { schemaVersion: 1, id, title: requiredText(input.title, "title"), creator: requiredText(input.actor, "actor"), owner: input.actor, status: "draft", createdAt: now, updatedAt: now };
    const data = {
      directory, meta, format: input.format ?? "quick",
      prd: input.prd ?? `# ${input.title}\n\n## 目标\n\n## 范围（做 / 不做）\n\n## 硬约束\n\n## 验收标准\n\n## 参考资料\n`,
      plan: input.plan ?? "- [ ] S1: 实现并验证\n",
    };
    transact(root, changesFor(root, taskFiles(data)));
    return readTask(root, id);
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
}

export function updateTask(root: string, id: string, input: TaskUpdate): Task {
  return withLock(root, "project", () => {
    const task = readTask(root, id);
    assertRevision(task, input.expectedRevision);
    const patch = input.metadata ?? {};
    for (const field of ["id", "schemaVersion", "creator", "createdAt"]) {
      if (field in patch && patch[field] !== task.meta[field]) throw new LiteError("IMMUTABLE_FIELD", field);
    }
    task.meta = metadata({ ...task.meta, ...patch, updatedAt: new Date().toISOString() });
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
