import {
  PINNI_DIR,
  handoffPath,
  hash,
  json,
  object,
  readText,
  relativeKey,
  safeName,
  withLock,
  writeAtomic,
  type Session,
  type TraceEvent,
} from "@pinni/core";
import { git, gitHead, stagedPaths } from "./git.js";
import { policyApplies, readPolicy } from "./policy.js";

interface Attribution {
  task: string;
  baseHead: string | null;
  files: Record<string, { clean: boolean }>;
}

export interface CommitResult {
  status: "off" | "skipped" | "committed" | "failed";
  reason?: string;
  commit?: string;
  files?: string[];
}

export function attributeFiles(root: string, session: Session, taskId: string, files: string[]): void {
  const attribution: Attribution = { task: taskId, baseHead: gitHead(root), files: {} };
  for (const name of files) {
    const key = relativeKey(name);
    if (key.startsWith(`${PINNI_DIR}/`)) continue;
    attribution.files[key] = { clean: git(root, ["status", "--porcelain", "--", key]) === "" || readText(root, key) === null };
  }
  withLock(root, "project", () => writeAtomic(root, attributionPath(session.id), json(attribution)));
}

function attributionPath(session: string): string {
  return `${PINNI_DIR}/.local/attribution/${safeName(session)}.json`;
}

function codeFiles(root: string, session: Session, taskId: string, requested: string[]): string[] | null {
  if (!requested.length) return [];
  const text = readText(root, attributionPath(session.id));
  if (text === null) return null;
  const data = object(JSON.parse(text));
  if (data.task !== taskId || data.baseHead !== gitHead(root)) return null;
  const files = object(data.files);
  const keys = requested.map(relativeKey);
  return keys.every((key) => !key.startsWith(`${PINNI_DIR}/`) && object(files[key]).clean === true) ? keys : null;
}

function snapshotMatches(root: string, event: TraceEvent): boolean {
  return Object.entries(event.snapshots).every(([key, content]) => {
    const current = readText(root, key);
    return current !== null && hash(current) === hash(content);
  });
}

function commitFiles(root: string, files: string[], event: TraceEvent): CommitResult {
  const before = Object.fromEntries(files.map((key) => [key, readText(root, key)]));
  git(root, ["add", "--", ...files]);
  if (!files.every((key) => readText(root, key) === before[key])) {
    return { status: "skipped", reason: "Files changed during staging; review the index", files };
  }
  if (!stagedPaths(root).length) return { status: "skipped", reason: "No changes to commit" };
  try {
    git(root, ["commit", "--only", "-m", `chore(trace): 记录${event.type}检查点`, "--", ...files]);
    return { status: "committed", commit: gitHead(root) ?? undefined, files };
  } catch (error) {
    writeAtomic(root, `${PINNI_DIR}/.local/commit-retries/${event.id}.json`, json({ files: before }));
    return { status: "failed", reason: String(error), files };
  }
}

function retryOwnIndex(root: string, event: TraceEvent, staged: string[]): boolean {
  const raw = readText(root, `${PINNI_DIR}/.local/commit-retries/${event.id}.json`);
  if (raw === null) return false;
  const files = object(object(JSON.parse(raw)).files);
  return staged.every((key) => key in files && readText(root, key) === files[key] && git(root, ["diff", "--name-only", "--", key]) === "");
}

export function autoCommit(
  root: string,
  event: TraceEvent,
  options: { session: Session; sessionSource?: "explicit" | "native" | "task-bound"; files?: string[] },
): CommitResult {
  try {
    const policy = readPolicy(root);
    if (!policy || !policyApplies(policy, options.session, event.task)) return { status: "off" };
    if (policy.duration === "session" && options.sessionSource === "task-bound") {
      return { status: "skipped", reason: "Session-scoped auto-commit requires explicit --session" };
    }
    return withLock(root, "project", () => {
      if (git(root, ["diff", "--name-only", "--diff-filter=U"])) return { status: "skipped", reason: "Merge conflicts exist" };
      const staged = stagedPaths(root);
      if (staged.length && !retryOwnIndex(root, event, staged)) {
        return { status: "skipped", reason: "Pre-existing staged changes; index left untouched" };
      }
      if (!snapshotMatches(root, event)) return { status: "skipped", reason: "Task changed after checkpoint" };
      const code = policy.scope === "task" ? codeFiles(root, options.session, event.task, options.files ?? []) : [];
      if (code === null) return { status: "skipped", reason: "Code ownership is ambiguous, task switched, or base HEAD changed" };
      const trace = `${PINNI_DIR}/tasks/${event.task}/trace/${event.session}.jsonl`;
      const files = [...Object.keys(event.snapshots), trace, ...code];
      if (event.type === "handoff") files.push(handoffPath(event));
      return commitFiles(root, files, event);
    });
  } catch (error) {
    return { status: "failed", reason: String(error) };
  }
}
