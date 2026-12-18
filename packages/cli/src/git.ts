import { spawnSync } from "node:child_process";
import { fitBudget, LiteError, type ContextResult } from "@pinni/core";

export function git(root: string, args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") || key === "GIT_EXEC_PATH"));
  const checkIgnore = args[0] === "check-ignore";
  const flags = checkIgnore ? [] : ["--literal-pathspecs"];
  const result = spawnSync("git", [...flags, "-c", "core.quotepath=false", "-c", "i18n.logOutputEncoding=UTF-8", ...args], { cwd: root, env, encoding: "utf8", windowsHide: true, timeout: 30_000 });
  if (checkIgnore && result.status === 1) return "";
  if (result.error || result.status !== 0) throw new LiteError("GIT_FAILED", result.error?.message ?? result.stderr.trim());
  return result.stdout.trimEnd();
}

export function gitIdentity(root: string): string {
  const name = git(root, ["config", "user.name"]);
  const email = git(root, ["config", "user.email"]);
  if (!name || !email) throw new LiteError("GIT_IDENTITY", "Configure local Git user.name and user.email first");
  return `${name} <${email}>`;
}

export function gitHead(root: string): string | null {
  try { return git(root, ["rev-parse", "--verify", "HEAD"]); }
  catch { return null; }
}

export function stagedPaths(root: string): string[] {
  return git(root, ["diff", "--cached", "--name-only", "-z"]).split("\0").filter(Boolean);
}

export interface GitDiffFile {
  path: string;
  added: number | null;
  deleted: number | null;
}

export interface GitDiffSummary {
  baseCommit: string;
  headCommit: string | null;
  changedFiles: GitDiffFile[];
  untrackedFiles: string[];
  truncated: boolean;
}

function isPinniPath(file: string): boolean {
  return file === ".pinni" || file.startsWith(".pinni/");
}

/** 只读：从基线到当前工作区的业务文件改动（排除 .pinni/），供独立验收核对，不依赖前任自报。 */
export function gitDiffSummary(root: string, baseCommit: string, maxFiles = 50): GitDiffSummary | null {
  const ref = baseCommit.trim();
  if (!ref || ref.startsWith("-")) return null;
  let resolvedBase: string;
  try { resolvedBase = git(root, ["rev-parse", "--verify", `${ref}^{commit}`]); }
  catch { return null; }
  const headCommit = gitHead(root);
  let rawDiff: string;
  let rawUntracked: string;
  try {
    rawDiff = git(root, ["diff", "--find-renames", "--numstat", "-z", resolvedBase, "--"]);
    rawUntracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  } catch { return null; }
  const changed: GitDiffFile[] = [];
  const tokens = rawDiff.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(token);
    if (!match) continue;
    const [, addRaw, delRaw, rest] = match;
    const added = addRaw === "-" ? null : Number(addRaw);
    const deleted = delRaw === "-" ? null : Number(delRaw);
    if (rest === "") {
      const from = tokens[++i] ?? "";
      const to = tokens[++i] ?? "";
      if (isPinniPath(from) && isPinniPath(to)) continue;
      changed.push({ path: `${from} -> ${to}`, added, deleted });
    } else if (!isPinniPath(rest)) {
      changed.push({ path: rest, added, deleted });
    }
  }
  const untracked = rawUntracked.split("\0").filter((item) => item && !isPinniPath(item));
  const truncated = changed.length + untracked.length > maxFiles;
  const changedFiles = changed.slice(0, maxFiles);
  const remaining = Math.max(0, maxFiles - changedFiles.length);
  const untrackedFiles = untracked.slice(0, remaining);
  return { baseCommit: resolvedBase, headCommit, changedFiles, untrackedFiles, truncated };
}

/** Git 最后装入，按返回顺序保留完整文件项，不能把省略误报成没有改动。 */
export function withGitDiff(root: string, result: ContextResult, base: string, budget: number): ContextResult & { gitDiff?: GitDiffSummary } {
  const gitDiff = gitDiffSummary(root, base);
  if (!gitDiff) {
    result.warnings.push(`无法从基线 ${base} 读取 Git 改动范围。`);
  } else {
    const combined = { ...result, gitDiff };
    const { changedFiles, untrackedFiles } = gitDiff;
    do {
      if (Buffer.byteLength(JSON.stringify(combined)) <= budget) return combined;
      gitDiff.truncated = true;
      if (untrackedFiles.length) untrackedFiles.pop();
      else changedFiles.pop();
    } while (changedFiles.length || untrackedFiles.length);
    result.warnings.push("预算不足，已省略 Git 改动摘要。请提高 --budget。");
  }
  return fitBudget(result, budget);
}
