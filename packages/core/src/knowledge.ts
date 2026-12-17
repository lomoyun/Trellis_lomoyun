import fs from "node:fs";
import path from "node:path";
import { entries, filePath, hash, normalize, relativeKey } from "./files.js";
import { LiteError, requiredText } from "./model.js";

const MAX_FILES = 300;
const MAX_BYTES = 256 * 1024;
const PROJECT = ".pinni/project.md";
const README = /^README[^/]*\.md$/i;
const SKIP = new Set([".git", "node_modules", "dist", ".local", ".pinni"]);
type Scope = "all" | "spec" | "docs";
interface Options { scope?: Scope; limit?: number; maxChars?: number }
interface Section { path: string; heading: string; start: number; end: number; ref: string; content: string }
interface Hit extends Section { score: number; superseded: boolean; superseded_by?: string }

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

function* walk(root: string, dir: string, pattern: RegExp): Generator<string> {
  for (const entry of entries(root, dir).sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIP.has(entry.name.toLowerCase())) continue;
    const key = `${dir}/${entry.name}`;
    if (entry.isSymbolicLink()) throw new LiteError("UNSAFE_PATH", `Symlink refused: ${key}`);
    if (entry.isDirectory()) yield* walk(root, key, pattern);
    else if (entry.isFile() && pattern.test(entry.name)) yield key;
  }
}

function* documents(root: string, scope: Scope): Generator<string> {
  if (scope !== "docs") {
    if (fs.existsSync(filePath(root, PROJECT))) yield PROJECT;
    yield* walk(root, ".pinni/spec", /\.md$/i);
  }
  if (scope !== "spec") {
    for (const name of fs.readdirSync(root).sort()) if (README.test(name)) yield name;
    for (const dir of ["docs", "doc"]) yield* walk(root, dir, /\.mdx?$/i);
  }
}

function load(root: string, key: string): { lines: string[]; version: string } | undefined {
  const file = filePath(root, documentPath(key));
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return;
  if (stat.size > MAX_BYTES) throw new LiteError("DOCUMENT_TOO_LARGE", `${key} 超过 256 KiB`);
  const text = normalize(fs.readFileSync(file, "utf8"));
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return { lines, version: hash(text).slice(0, 8) };
}

function* sections(key: string, lines: string[], version: string): Generator<Section> {
  let heading = "";
  let start = 0;
  let fence = "";
  for (let i = 0; i <= lines.length; i++) {
    const line = lines[i] ?? "";
    const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (marker && !fence) { fence = marker; continue; }
    if (fence && i < lines.length) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      continue;
    }
    const title = /^ {0,3}#{1,6}\s+(.+)/.exec(line);
    if (!title && i < lines.length) continue;
    if (i > start) {
      const ref = `${key}:${start + 1}-${i}#${version}`;
      yield { path: key, heading, start: start + 1, end: i, ref, content: lines.slice(start, i).join("\n") };
    }
    heading = title?.[1].trim() ?? "";
    start = i;
  }
}

function tokens(text: string): Set<string> {
  const result = new Set<string>();
  for (const word of text.toLowerCase().match(/[a-z0-9_]+|\p{Script=Han}+/gu) ?? []) {
    result.add(word);
    if (word.includes("_")) for (const part of word.split("_")) if (part) result.add(part);
    if (/^\p{Script=Han}/u.test(word)) {
      const chars = [...word];
      for (let index = 1; index < chars.length; index++) result.add(chars[index - 1] + chars[index]);
    }
  }
  return result;
}

function score(section: Section, query: Set<string>): number {
  const title = tokens(section.heading);
  const body = tokens(section.content);
  let weight = 0;
  for (const word of query) {
    if (title.has(word)) weight += 4;
    if (body.has(word)) weight++;
  }
  return weight;
}

function lineage(key: string, lines: string[]): { superseded: boolean; next?: string } {
  const header = lines.slice(0, 30).join("\n");
  const target = /^superseded_by:[ \t]*["']?([^"'\n#]+?)["']?[ \t]*$/im.exec(header)?.[1]?.trim();
  const superseded = !!target || /^status:[ \t]*["']?superseded["']?[ \t]*$/im.test(header);
  if (!target) return { superseded };
  const next = target.replace(/^\.\//, "");
  const full = /^(?:\.pinni|docs?)\//.test(next) || README.test(next) ? next : `${path.posix.dirname(key)}/${next}`;
  return { superseded, next: documentPath(full) };
}

function successor(key: string, links: Map<string, ReturnType<typeof lineage>>): string | undefined {
  const visited = new Set([key]);
  for (let hop = 0; hop < 3; hop++) {
    const next = links.get(key)?.next;
    if (!next || visited.has(next) || !links.has(next)) return;
    if (!links.get(next)?.superseded) return next;
    visited.add(next);
    key = next;
  }
}

function excerpt(content: string, maxChars: number): { content: string; truncated: boolean } {
  const chars = [...content];
  return { content: chars.slice(0, maxChars).join(""), truncated: chars.length > maxChars };
}

export function recallKnowledge(root: string, query: string, options: Options = {}): {
  schemaVersion: 1; query: string; scope: Scope; results: (Hit & { truncated: boolean })[]; scanned: number; incomplete: boolean;
} {
  const scope = options.scope ?? "all";
  if (!["all", "spec", "docs"].includes(scope)) throw new LiteError("INVALID_SCOPE", "请选择 all、spec 或 docs");
  const limit = positive(options.limit ?? 5, "--limit");
  let remaining = positive(options.maxChars ?? 3000, "--max-chars");
  const terms = tokens(requiredText(query, "query"));
  const matches: Hit[] = [];
  const links = new Map<string, ReturnType<typeof lineage>>();
  let scanned = 0;
  let incomplete = false;
  for (const key of documents(root, scope)) {
    if (scanned >= MAX_FILES) { incomplete = true; break; }
    scanned++;
    let doc;
    try { doc = load(root, key); }
    catch (error) {
      if (!(error instanceof LiteError && error.code === "DOCUMENT_TOO_LARGE")) throw error;
      incomplete = true;
      continue;
    }
    if (!doc) continue;
    const link = lineage(key, doc.lines);
    links.set(key, link);
    for (const section of sections(key, doc.lines, doc.version)) {
      const weight = score(section, terms);
      if (weight) matches.push({ ...section, score: weight, superseded: link.superseded });
    }
  }
  matches.sort((a, b) => b.score - a.score || Number(a.superseded) - Number(b.superseded)
    || a.path.localeCompare(b.path) || a.start - b.start);
  const results = [];
  for (const hit of matches.slice(0, limit)) {
    if (!remaining) break;
    if (hit.superseded) hit.superseded_by = successor(hit.path, links);
    const slice = excerpt(hit.content, remaining);
    remaining -= [...slice.content].length;
    results.push({ ...hit, ...slice });
  }
  return { schemaVersion: 1, query, scope, results, scanned, incomplete };
}

export function readKnowledgeRefs(root: string, refs: string[], options: Pick<Options, "maxChars"> = {}): {
  schemaVersion: 1; results: ({ ref: string; stale: true } | (Omit<Section, "heading"> & { stale: false; truncated: boolean }))[];
} {
  let remaining = positive(options.maxChars ?? 4000, "--max-chars");
  const results = refs.map((ref) => {
    const match = /^(.+):([1-9]\d*)-([1-9]\d*)#([0-9a-f]{8})$/.exec(ref);
    if (!match) throw new LiteError("INVALID_REF", `无效引用：${ref}`);
    const [, key, from, to, version] = match;
    const start = positive(Number(from), "start");
    const end = positive(Number(to), "end");
    if (end < start) throw new LiteError("INVALID_REF", ref);
    const doc = load(root, key);
    if (doc?.version !== version) return { ref, stale: true as const };
    if (end > doc.lines.length) throw new LiteError("INVALID_REF", ref);
    const slice = excerpt(doc.lines.slice(start - 1, end).join("\n"), remaining);
    remaining -= [...slice.content].length;
    return { ref, path: key, start, end, stale: false as const, ...slice };
  });
  return { schemaVersion: 1, results };
}
