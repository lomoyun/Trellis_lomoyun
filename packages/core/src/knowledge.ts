import { isUtf8 } from "node:buffer";
import fs from "node:fs";
import path from "node:path";
import { entries, filePath, hash, normalize, relativeKey } from "./files.js";
import { LiteError, requiredText } from "./model.js";

const MAX_FILES = 300;
const MAX_BYTES = 256 * 1024;
const HEADER_LINES = 30;
const READ_CHARS = 4000;
const PROJECT = ".pinni/project.md";
const README = /^README[^/]*\.md$/i;
const SKIP = new Set([".git", "node_modules", "dist", ".local", ".pinni"]);
type Scope = "all" | "spec" | "docs";
interface Options { scope?: Scope; limit?: number; maxChars?: number }
interface Section { path: string; heading: string; start: number; end: number; content: string }
interface Term { pattern: RegExp; weight: number }
interface Candidate extends Section { score: number; offset: number; term: string; superseded: boolean }
interface Hit extends Section { ref: string; score: number; superseded: boolean; superseded_by?: string; truncated: boolean }
interface Lineage { superseded: boolean; next?: string }
interface Stale { ref: string; stale: true; reason: "missing" | "out_of_range" | "modified" }
type ReadItem = (Stale | (Omit<Section, "heading"> & { ref: string; stale: false; truncated: boolean })) &
  { superseded?: true; superseded_by?: string };
/** @internal */
export interface ProjectSpecSelection {
  matched: { docPath: string; ref: string; revision: string; content: string }[];
  catalog?: { path: ".pinni/spec"; revision: string; content: string };
  warnings: string[];
}

const AUTO_STOP = new Set([
  "the", "and", "for", "with", "from", "that", "this", "are", "not", "but", "can", "will", "all", "any",
  "has", "have", "was", "were", "into", "only", "when", "what", "where", "which", "while", "about", "after",
  "before", "should", "must", "may", "use", "using", "used", "make", "add", "fix", "update", "remove",
  "delete", "change", "check", "test", "tests", "testing", "verify", "plan", "task", "goal", "scope",
  "acceptance", "references", "reference", "status", "summary", "note", "notes", "todo", "done", "true",
  "false", "null", "undefined", "src", "lib", "dist", "index", "main", "app", "spec", "docs", "doc",
  "pinni", "file", "files", "code", "data", "config", "default", "error", "info", "warn", "type", "name",
  "path", "text", "json", "yaml", "markdown", "md", "ts", "js", "mjs", "cjs", "tsx", "jsx",
]);

const AUTO_STOP_CJK = new Set([
  "目标", "范围", "硬约束", "约束", "验收", "验收标准", "标准", "参考", "参考资料", "任务", "计划", "步骤",
  "实现", "修改", "新增", "删除", "更新", "优化", "修复", "重构", "检查", "测试", "验证", "文档", "说明",
  "配置", "设置", "默认", "支持", "处理", "问题", "功能", "模块", "文件", "代码", "结果", "状态", "内容",
  "信息", "记录", "方式", "要求", "条件", "情况", "需要", "必须", "不要", "不能", "禁止", "可以", "已经",
  "当前", "通过", "完成", "继续", "确认", "项目", "开发", "系统", "服务", "接口", "数据", "使用", "提供",
  "保持", "保证", "确保", "避免", "相关", "其他", "以及", "或者", "如果", "时候", "一个", "每个", "所有",
  "全部", "部分", "进行", "执行", "运行", "输出", "输入", "返回", "调用", "流程", "通用",
]);

const AUTO_STOP_CJK_RE = new RegExp([...AUTO_STOP_CJK].sort((a, b) => b.length - a.length).join("|"), "g");
const SCAFFOLD_HEADING = /^ {0,3}#{1,6}\s+(?:目标|范围(?:（[^）]*）)?|硬约束|验收(?:标准)?|参考资料|References|Acceptance|Goal|Scope|Plan)\s*$/gim;
const SPEC_LINK_RE = /\.pinni\/spec\/[a-zA-Z0-9._/-]+\.md\b/g;

function positive(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new LiteError("INVALID_ARGUMENT", `${label} 必须是正整数`);
  return value;
}

function documentPath(input: string): string {
  const key = relativeKey(input);
  const parts = key.split("/");
  const spec = key.startsWith(".pinni/spec/") && /\.md$/i.test(key);
  const docs = /^docs?\/.+\.mdx?$/i.test(key);
  if (!(spec || docs || key === PROJECT || README.test(key)) ||
      parts.slice(1).some((part) => SKIP.has(part.toLowerCase()))) {
    throw new LiteError("UNSAFE_PATH", `非知识文档：${key}`);
  }
  return key;
}

function scan<T>(key: string, warnings: string[], read: () => T): T | undefined {
  try { return read(); }
  catch (error) {
    warnings.push(`跳过 ${key}：${error instanceof Error ? error.message : String(error)}`);
  }
}

function* walk(root: string, dir: string, pattern: RegExp, warnings: string[]): Generator<string> {
  const children = scan(dir, warnings, () => entries(root, dir)) ?? [];
  for (const entry of children.sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIP.has(entry.name.toLowerCase())) continue;
    const key = `${dir}/${entry.name}`;
    if (entry.isSymbolicLink()) warnings.push(`跳过符号链接：${key}`);
    else if (entry.isDirectory()) yield* walk(root, key, pattern, warnings);
    else if (entry.isFile() && pattern.test(entry.name)) yield key;
  }
}

function* documents(root: string, scope: Scope, warnings: string[]): Generator<string> {
  if (scope !== "docs") {
    if (scan(PROJECT, warnings, () => fs.existsSync(filePath(root, PROJECT)))) yield PROJECT;
    yield* walk(root, ".pinni/spec", /\.md$/i, warnings);
  }
  if (scope !== "spec") {
    const names = scan(".", warnings, () => fs.readdirSync(root)) ?? [];
    for (const name of names.sort()) if (README.test(name)) yield name;
    for (const dir of ["docs", "doc"]) yield* walk(root, dir, /\.mdx?$/i, warnings);
  }
}

function readHeader(file: string): Buffer {
  const chunks: Buffer[] = [];
  const fd = fs.openSync(file, "r");
  try {
    let lines = 0;
    while (true) {
      const chunk = Buffer.allocUnsafe(4096);
      const size = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (!size) break;
      // Count LF bytes before decoding: a UTF-8 character may span two chunks.
      for (let i = 0; i < size; i++) {
        if (chunk[i] === 10 && ++lines === HEADER_LINES) {
          chunks.push(chunk.subarray(0, i + 1));
          return Buffer.concat(chunks);
        }
      }
      chunks.push(chunk.subarray(0, size));
    }
    return Buffer.concat(chunks);
  } finally {
    fs.closeSync(fd);
  }
}

function load(root: string, key: string, mode: "body" | "header" = "body"): { lines: string[]; text: string } | undefined {
  const file = filePath(root, documentPath(key));
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return;
  if (stat.size > MAX_BYTES) throw new LiteError("DOCUMENT_TOO_LARGE", `${key} 超过 256 KiB`);
  const bytes = mode === "header" ? readHeader(file) : fs.readFileSync(file);
  if (!isUtf8(bytes)) throw new LiteError("INVALID_DATA", `${key} 不是有效的 UTF-8 文档`);
  const text = normalize(bytes.toString("utf8"));
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return { lines, text };
}

/** @internal */
export function* unfenced(lines: string[]): Generator<number> {
  let fence = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (marker && !fence) { fence = marker; continue; }
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      continue;
    }
    yield i;
  }
}

function* sections(key: string, lines: string[]): Generator<Section> {
  let heading = "";
  let start = 0;
  for (const i of unfenced(lines)) {
    const title = /^ {0,3}#{1,6}\s+(.+)/.exec(lines[i]);
    if (!title) continue;
    if (i > start) yield { path: key, heading, start: start + 1, end: i, content: lines.slice(start, i).join("\n") };
    heading = title[1].trim();
    start = i;
  }
  if (start < lines.length) yield { path: key, heading, start: start + 1, end: lines.length, content: lines.slice(start).join("\n") };
}

function tokens(text: string): Term[] {
  const phrase = text.trim().toLowerCase();
  const terms = new Map<string, number>();
  const words = phrase.match(/[a-z0-9_]+(?:[./-][a-z0-9_]+)*|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu) ?? [];
  for (const word of words) {
    if (/^[a-z0-9_]/.test(word)) {
      for (const part of word.split(/[._/-]/)) if (part.length > 1 && !terms.has(part)) terms.set(part, 1);
      terms.set(word, /\d/.test(word) ? 6 : 3);
    } else {
      const chars = [...word];
      for (let i = 1; i < chars.length; i++) {
        const pair = chars[i - 1] + chars[i];
        if (!terms.has(pair)) terms.set(pair, 1);
      }
      terms.set(word, 6);
    }
  }
  if (terms.size) terms.set(phrase, 15);
  // Locate literal matches in the original string: lowercasing a document can shift indices.
  return [...terms].map(([word, weight]) => {
    const literal = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Underscores, path separators and adjacent CJK text are identifier boundaries.
    const left = /^[a-z0-9]/.test(word) ? "(?<![a-z0-9])" : "";
    const right = /[a-z0-9]$/.test(word) ? "(?![a-z0-9])" : "";
    return { pattern: new RegExp(left + literal + right, "iu"), weight };
  });
}

function score(section: Section, terms: Term[], superseded: boolean): Candidate | undefined {
  let total = 0;
  let best = 0;
  let term = "";
  let offset = 0;
  for (const { pattern, weight } of terms) {
    const match = pattern.exec(section.content);
    if (!match) continue;
    const points = pattern.test(section.heading) ? weight * 2 : weight;
    total += points;
    if (points > best || (points === best && match[0].length > term.length)) {
      best = points;
      term = match[0];
      offset = match.index;
    }
  }
  if (total) return { ...section, score: superseded ? total * 0.75 : total, superseded, offset, term };
}

function lineage(key: string, lines: string[], warnings: string[]): Lineage {
  const header = [...unfenced(lines.slice(0, HEADER_LINES))].map((i) => lines[i]).join("\n");
  const raw = /^(?:#{1,6}[ \t]+)?superseded_by:[ \t]*(.*)$/im.exec(header)?.[1];
  if (raw === undefined) {
    return { superseded: /^(?:#{1,6}[ \t]+)?status:[ \t]*["']?superseded["']?[ \t]*$/im.test(header) };
  }
  const target = /^(["']?)([^"'#]+)\1$/.exec(raw.trim())?.[2].trim();
  try {
    const next = relativeKey((target ?? "").replace(/^\.\//, ""));
    const full = /^(?:\.pinni|docs?)\//.test(next) || README.test(next) ? next : `${path.posix.dirname(key)}/${next}`;
    return { superseded: true, next: documentPath(full) };
  } catch (error) {
    if (!(error instanceof LiteError) || error.code !== "UNSAFE_PATH") throw error;
    warnings.push(`${key} 的 superseded_by 路径无效：${raw}`);
    return { superseded: true };
  }
}

function successor(root: string, key: string, links: Map<string, Lineage | undefined>, warnings: string[]): string | undefined {
  const visited = new Set([key]);
  let link = links.get(key);
  for (let hops = 0; link?.next; hops++) {
    const next = link.next;
    if (visited.has(next)) {
      warnings.push(`${key} 的后继文档形成循环：${next}`);
      return;
    }
    if (hops === 3) {
      warnings.push(`${key} 的后继文档超过三跳`);
      return;
    }
    visited.add(next);
    if (!links.has(next)) {
      const target = scan(next, warnings, () => {
        const doc = load(root, next, "header");
        if (!doc) throw new LiteError("MISSING_DOCUMENT", "后继文档不存在");
        return lineage(next, doc.lines, warnings);
      });
      links.set(next, target);
    }
    link = links.get(next);
    if (!link) return;
    if (!link.superseded) return next;
  }
}

function excerpt(chars: string[], maxChars: number, focus = 0, width = maxChars): { content: string; truncated: boolean } {
  const before = Math.max(0, Math.floor((maxChars - width) / 2));
  const start = Math.max(0, Math.min(focus - before, chars.length - maxChars));
  return { content: chars.slice(start, start + maxChars).join(""), truncated: chars.length > maxChars };
}

function summarize(candidate: Candidate, maxChars: number): Hit {
  const { path, heading, score, superseded, term } = candidate;
  let { start, end, content, offset } = candidate;
  let chars = [...content];
  if (chars.length > READ_CHARS) {
    // Keep a self-contained line range around the strongest match, not the chapter prefix.
    const lines = content.split("\n");
    const row = content.slice(0, offset).split("\n").length - 1;
    const after = row + term.split("\n").length;
    let first = Math.max(0, row - 1);
    let last = Math.min(lines.length, after + 2);
    if ([...lines.slice(first, last).join("\n")].length > READ_CHARS) {
      first = row;
      last = after;
    }
    offset -= lines.slice(0, first).reduce((size, line) => size + line.length + 1, 0);
    content = lines.slice(first, last).join("\n");
    chars = [...content];
    end = start + last - 1;
    start += first;
  }
  const focus = [...content.slice(0, offset)].length;
  // A single long line needs a code-point offset for a later, stateless read.
  const anchor = chars.length > READ_CHARS ? `@${focus}` : "";
  const ref = `${path}:${start}-${end}${anchor}#${hash(content).slice(0, 8)}`;
  const slice = excerpt(chars, maxChars, focus, [...term].length);
  return {
    path, heading, start, end, ref, score, superseded, content: slice.content,
    truncated: slice.truncated || start !== candidate.start || end !== candidate.end,
  };
}

export function recallKnowledge(root: string, query: string, options: Options = {}): {
  schemaVersion: 1; query: string; scope: Scope; results: Hit[]; scanned: number; incomplete: boolean; warnings: string[];
} {
  const scope = options.scope ?? "all";
  if (!["all", "spec", "docs"].includes(scope)) throw new LiteError("INVALID_SCOPE", "请选择 all、spec 或 docs");
  const limit = positive(options.limit ?? 5, "--limit");
  let remaining = positive(options.maxChars ?? 3000, "--max-chars");
  const terms = tokens(requiredText(query, "query"));
  const matches: Candidate[] = [];
  const links = new Map<string, Lineage | undefined>();
  const warnings: string[] = [];
  let scanned = 0;

  for (const key of documents(root, scope, warnings)) {
    if (scanned === MAX_FILES) {
      warnings.push(`扫描已达 ${MAX_FILES} 篇上限`);
      break;
    }
    scanned++;
    const source = scan(key, warnings, () => {
      const doc = load(root, key);
      if (!doc) throw new LiteError("MISSING_DOCUMENT", "文档不存在");
      return { lines: doc.lines, link: lineage(key, doc.lines, warnings) };
    });
    links.set(key, source?.link);
    if (!source) continue;
    const local: Candidate[] = [];
    for (const section of sections(key, source.lines)) {
      const hit = score(section, terms, source.link.superseded);
      if (hit) local.push(hit);
    }
    local.sort((a, b) => b.score - a.score);
    matches.push(...local.slice(0, 2));
  }
  matches.sort((a, b) => b.score - a.score || Number(a.superseded) - Number(b.superseded)
    || a.path.localeCompare(b.path) || a.start - b.start);
  const results: Hit[] = [];
  for (const match of matches.slice(0, limit)) {
    if (!remaining) break;
    const hit = summarize(match, remaining);
    if (hit.superseded) hit.superseded_by = successor(root, hit.path, links, warnings);
    remaining -= [...hit.content].length;
    results.push(hit);
  }
  return { schemaVersion: 1, query, scope, results, scanned, incomplete: warnings.length > 0, warnings };
}

export function readKnowledgeRefs(root: string, refs: string[], options: Pick<Options, "maxChars"> = {}): {
  schemaVersion: 1; results: ReadItem[]; warnings: string[];
} {
  let remaining = positive(options.maxChars ?? READ_CHARS, "--max-chars");
  const warnings: string[] = [];
  const links = new Map<string, Lineage | undefined>();
  const sources = new Map<string, ReturnType<typeof load>>();
  // A successor can itself be a later direct ref. Load direct sources before following links.
  const requests = refs.map((ref) => {
    const match = /^(.+):([1-9]\d*)-([1-9]\d*)(?:@(0|[1-9]\d*))?#([0-9a-f]{8})$/.exec(ref);
    if (!match) throw new LiteError("INVALID_REF", `无效引用：${ref}`);
    const [, input, from, to, anchor, version] = match;
    const key = documentPath(input);
    const start = positive(Number(from), "start");
    const end = positive(Number(to), "end");
    const focus = Number(anchor ?? 0);
    if (end < start || !Number.isSafeInteger(focus)) throw new LiteError("INVALID_REF", ref);
    if (!sources.has(key)) {
      const doc = load(root, key);
      sources.set(key, doc);
      if (doc) links.set(key, lineage(key, doc.lines, warnings));
    }
    return { ref, key, start, end, anchor, focus, version };
  });
  const results = requests.map(({ ref, key, start, end, anchor, focus, version }): ReadItem => {
    const doc = sources.get(key);
    if (!doc) return { ref, stale: true, reason: "missing" };
    const isSuperseded = Boolean(links.get(key)?.superseded);
    const next = isSuperseded ? successor(root, key, links, warnings) : undefined;
    const info = isSuperseded
      ? { superseded: true as const, ...(next ? { superseded_by: next } : {}) }
      : {};
    if (end > doc.lines.length) return { ref, stale: true, reason: "out_of_range", ...info };
    const content = doc.lines.slice(start - 1, end).join("\n");
    // Earlier refs hash the whole LF-normalized file, including its final newline.
    if (hash(content).slice(0, 8) !== version && hash(doc.text).slice(0, 8) !== version) {
      return { ref, stale: true, reason: "modified", ...info };
    }
    const chars = [...content];
    if (anchor && focus >= chars.length) return { ref, stale: true, reason: "out_of_range", ...info };
    const slice = excerpt(chars, remaining, focus);
    remaining -= [...slice.content].length;
    return { ref, path: key, start, end, stale: false, ...info, ...slice };
  });
  return { schemaVersion: 1, results, warnings };
}

function autoSpecTerms(queryText: string): Term[] {
  const cleaned = queryText.replace(SCAFFOLD_HEADING, "").replace(SPEC_LINK_RE, "").trim().toLowerCase();
  if (!cleaned) return [];
  const terms = new Map<string, number>();
  const words = cleaned.match(/[a-z0-9_]+(?:[./-][a-z0-9_]+)*|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu) ?? [];
  for (const word of words) {
    if (/^[a-z0-9_]/.test(word)) {
      const parts = word.split(/[._/-]/).filter((part) => part.length > 2 && !AUTO_STOP.has(part));
      for (const part of parts) {
        if (!terms.has(part)) terms.set(part, /\d/.test(part) ? 4 : 2);
      }
      if (word.length > 2 && !AUTO_STOP.has(word)) {
        const isCompound = /[._/-]/.test(word);
        if (!isCompound || parts.length > 0) {
          terms.set(word, /\d/.test(word) ? 6 : isCompound ? 4 : 3);
        }
      }
    } else {
      for (const piece of word.split(AUTO_STOP_CJK_RE)) {
        const chars = [...piece];
        if (chars.length < 2) continue;
        for (let i = 1; i < chars.length; i++) {
          const pair = chars[i - 1] + chars[i];
          if (!AUTO_STOP_CJK.has(pair) && !terms.has(pair)) terms.set(pair, 1);
        }
        if (!AUTO_STOP_CJK.has(piece)) terms.set(piece, Math.max(terms.get(piece) ?? 0, 6));
      }
    }
  }
  return [...terms].map(([word, weight]) => {
    const literal = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const left = /^[a-z0-9]/.test(word) ? "(?<![a-z0-9])" : "";
    const right = /[a-z0-9]$/.test(word) ? "(?![a-z0-9])" : "";
    return { pattern: new RegExp(left + literal + right, "iu"), weight };
  });
}

function scoreAuto(section: Section, terms: Term[]): Candidate | undefined {
  let total = 0;
  let top = 0;
  let term = "";
  let offset = 0;
  for (const { pattern, weight } of terms) {
    const match = pattern.exec(section.content);
    if (!match) continue;
    const points = pattern.test(section.heading) ? weight * 2 : weight;
    total += points;
    if (points > top || (points === top && match[0].length > term.length)) {
      top = points;
      term = match[0];
      offset = match.index;
    }
  }
  if ((top >= 6 && total >= 6) || total >= 8) {
    return { ...section, score: total, superseded: false, offset, term };
  }
  return undefined;
}

function docTitle(lines: string[], key: string): string {
  for (const i of unfenced(lines)) {
    const heading = /^ {0,3}#{1,6}\s+(.+)/.exec(lines[i]);
    if (heading) return heading[1].trim();
  }
  return path.posix.basename(key, ".md");
}

function contentSections(key: string, lines: string[]): Section[] {
  const raw = [...sections(key, lines)];
  const merged: Section[] = [];
  for (let i = 0; i < raw.length; i++) {
    const current = raw[i];
    const headingOnly = current.heading !== "" && current.content.split("\n").every((line) => !line.trim() || /^ {0,3}#{1,6}\s+/.test(line));
    if (headingOnly && i + 1 < raw.length) {
      const next = raw[i + 1];
      raw[i + 1] = {
        path: key,
        heading: `${current.heading} ${next.heading}`.trim(),
        start: current.start,
        end: next.end,
        content: lines.slice(current.start - 1, next.end).join("\n"),
      };
      continue;
    }
    merged.push(current);
  }
  return merged;
}

/** @internal 按任务内容自动匹配高置信度项目知识，其余有效知识生成 1 行目录。 */
export function selectProjectSpecs(root: string, options: { queryText: string; excludePaths: Set<string> }): ProjectSpecSelection {
  const warnings: string[] = [];
  const terms = autoSpecTerms(options.queryText);
  const active: { key: string; title: string; revision: string; best?: Candidate }[] = [];
  let scanned = 0;

  for (const key of walk(root, ".pinni/spec", /\.md$/i, warnings)) {
    if (key === ".pinni/spec/index.md" || options.excludePaths.has(key)) continue;
    if (scanned === MAX_FILES) {
      warnings.push(`项目知识扫描已达 ${MAX_FILES} 篇上限`);
      break;
    }
    scanned++;
    const source = scan(key, warnings, () => {
      const doc = load(root, key);
      if (!doc) throw new LiteError("MISSING_DOCUMENT", "文档不存在");
      return { doc, link: lineage(key, doc.lines, warnings) };
    });
    if (!source || source.link.superseded) continue;
    let best: Candidate | undefined;
    if (terms.length) {
      for (const section of contentSections(key, source.doc.lines)) {
        const hit = scoreAuto(section, terms);
        if (hit && (!best || hit.score > best.score)) best = hit;
      }
    }
    active.push({ key, title: docTitle(source.doc.lines, key), revision: hash(source.doc.text), best });
  }

  const matchedDocs = active
    .filter((doc): doc is { key: string; title: string; revision: string; best: Candidate } => doc.best !== undefined)
    .sort((a, b) => b.best.score - a.best.score || a.key.localeCompare(b.key))
    .slice(0, 2);
  const picked = new Set(matchedDocs.map((doc) => doc.key));
  const matched = matchedDocs.map((doc) => {
    const hit = summarize(doc.best, 1200);
    return { docPath: doc.key, ref: hit.ref, revision: doc.revision, content: hit.content };
  });

  const remaining = active.filter((doc) => !picked.has(doc.key)).sort((a, b) => a.key.localeCompare(b.key));
  const catalogContent = remaining.length
    ? `# 项目其他可用知识（按需用 pinni read 或 context --spec 查看）\n${remaining.map((doc) => `- ${doc.key}：${doc.title}`).join("\n")}\n`
    : undefined;
  const catalog = catalogContent === undefined
    ? undefined
    : { path: ".pinni/spec" as const, revision: hash(catalogContent), content: catalogContent };

  return { matched, catalog, warnings };
}
