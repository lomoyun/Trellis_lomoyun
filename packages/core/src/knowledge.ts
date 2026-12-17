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
    const info = links.get(key)?.superseded
      ? { superseded: true as const, superseded_by: successor(root, key, links, warnings) }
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

/** @internal 只计数未加载的有效规范：跳过 index.md、已加载项和已废弃文档；只读前 30 行，最多扫描 300 篇。 */
export function countActiveSpecs(root: string, loaded: Set<string>): number {
  const ignored: string[] = [];
  let count = 0;
  let scanned = 0;
  for (const key of walk(root, ".pinni/spec", /\.md$/i, ignored)) {
    if (key === ".pinni/spec/index.md" || loaded.has(key)) continue;
    if (++scanned > MAX_FILES) break;
    const doc = scan(key, ignored, () => load(root, key, "header"));
    if (doc && !lineage(key, doc.lines, ignored).superseded) count++;
  }
  return count;
}
