import fs from "node:fs";
import { PINNI_DIR, entries, filePath, hash, normalize, readText, relativeKey } from "./files.js";
import { PinniError, requiredText } from "./model.js";

export type KnowledgeScope = "all" | "spec" | "docs";

const MAX_DOC_BYTES = 256 * 1024;
const MAX_DOCS = 300;
const MAX_EXCERPT_CHARS = 400;
const DEFAULT_LIMIT = 5;
const DEFAULT_RECALL_CHARS = 3000;
const DEFAULT_READ_CHARS = 4000;
const MAX_LINEAGE_HOPS = 3;
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "coverage", ".local", "tasks"]);

export interface DocLineage {
  superseded: boolean;
  supersededBy?: string;
}

export interface KnowledgeHit {
  path: string;
  section: string;
  startLine: number;
  endLine: number;
  ref: string;
  score: number;
  excerpt: string;
  superseded: boolean;
  supersededBy?: string;
}

export interface RecallResult {
  schemaVersion: 1;
  query: string;
  scope: KnowledgeScope;
  scanned: number;
  incomplete: boolean;
  truncated: boolean;
  hits: KnowledgeHit[];
  warnings: string[];
}

export interface KnowledgeReadItem {
  ref: string;
  path: string;
  startLine: number;
  endLine: number;
  stale: boolean;
  superseded: boolean;
  supersededBy?: string;
  content?: string;
  truncated?: boolean;
}

export interface KnowledgeReadResult {
  schemaVersion: 1;
  truncated: boolean;
  items: KnowledgeReadItem[];
  warnings: string[];
}

export function knowledgeScope(value: unknown): KnowledgeScope {
  if (value === undefined) return "all";
  if (value === "all" || value === "spec" || value === "docs") return value;
  throw new PinniError("INVALID_DATA", `Invalid knowledge scope: ${String(value)}`);
}

export function isAllowedKnowledgePath(key: string): boolean {
  const normalized = relativeKey(key);
  if (normalized === `${PINNI_DIR}/project.md`) return true;
  if (normalized.startsWith(`${PINNI_DIR}/spec/`) && normalized.endsWith(".md")) return true;
  if (/^readme[^/]*\.md$/i.test(normalized)) return true;
  if (/^(?:docs|doc)\/.*\.mdx?$/i.test(normalized)) return true;
  return false;
}

function discoverDocs(root: string, scope: KnowledgeScope): { paths: string[]; incomplete: boolean; warnings: string[] } {
  const found = new Set<string>();
  const warnings: string[] = [];
  let incomplete = false;

  function addFile(key: string): void {
    if (found.has(key)) return;
    if (found.size >= MAX_DOCS) {
      incomplete = true;
      return;
    }
    try {
      const target = filePath(root, key);
      const stat = fs.lstatSync(target);
      if (!stat.isFile()) return;
      if (stat.size > MAX_DOC_BYTES) {
        warnings.push(`Skipped oversized doc (>256 KiB): ${key}`);
        return;
      }
      found.add(key);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") warnings.push(`Skipped ${key}: ${String(error)}`);
    }
  }

  function walk(dir: string, allowMdx: boolean): void {
    if (incomplete) return;
    let items: fs.Dirent[];
    try {
      items = entries(root, dir);
    } catch (error) {
      warnings.push(`Skipped directory ${dir}: ${String(error)}`);
      return;
    }
    for (const entry of items.sort((a, b) => a.name.localeCompare(b.name))) {
      if (incomplete) return;
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      const child = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(child, allowMdx);
      } else if (entry.isFile() && (entry.name.endsWith(".md") || (allowMdx && entry.name.endsWith(".mdx")))) {
        addFile(child);
      }
    }
  }

  if (scope === "all" || scope === "spec") {
    addFile(`${PINNI_DIR}/project.md`);
    walk(`${PINNI_DIR}/spec`, false);
  }
  if (scope === "all" || scope === "docs") {
    const rootEntries = fs.readdirSync(fs.realpathSync(root), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of rootEntries) {
      if (entry.isFile() && /^readme.*\.md$/i.test(entry.name)) addFile(entry.name);
    }
    walk("docs", true);
    walk("doc", true);
  }
  if (incomplete) warnings.push(`Scan cap (${MAX_DOCS} documents) reached; results may be incomplete.`);
  return { paths: [...found].sort(), incomplete, warnings };
}

function parseRawLineage(text: string): { superseded: boolean; target?: string } {
  const lines = normalize(text).split("\n").slice(0, 30);
  let superseded = false;
  let target: string | undefined;
  for (const rawLine of lines) {
    if (/^\s/.test(rawLine)) continue;
    const line = rawLine.trim();
    const statusMatch = /^(?:#{1,6}\s+)?status:\s*(.+)$/i.exec(line);
    if (statusMatch?.[1].trim().replace(/^["']|["']$/g, "").toLowerCase() === "superseded") {
      superseded = true;
    }
    const byMatch = /^(?:#{1,6}\s+)?superseded_by:\s*(.+)$/i.exec(line);
    if (byMatch) {
      const cleaned = byMatch[1].trim().replace(/^["']|["']$/g, "");
      if (cleaned) target = cleaned;
    }
  }
  return { superseded: superseded || target !== undefined, target };
}

function resolveLineage(root: string, sourcePath: string, text: string): DocLineage {
  const first = parseRawLineage(text);
  if (!first.superseded) return { superseded: false };
  if (!first.target) return { superseded: true };
  const visited = new Set<string>([sourcePath]);
  let currentTarget: string | undefined = first.target;
  let resolved: string | undefined;
  for (let hop = 0; hop < MAX_LINEAGE_HOPS && currentTarget; hop += 1) {
    let key: string;
    try {
      key = relativeKey(currentTarget);
    } catch {
      break;
    }
    if (visited.has(key) || !isAllowedKnowledgePath(key)) break;
    const nextText = readText(root, key);
    if (nextText === null) break;
    visited.add(key);
    resolved = key;
    const next = parseRawLineage(nextText);
    currentTarget = next.target;
  }
  return { superseded: true, ...(resolved ? { supersededBy: resolved } : {}) };
}

interface Section {
  title: string;
  startLine: number;
  endLine: number;
  lines: string[];
  text: string;
}

function splitSections(text: string): Section[] {
  const lines = normalize(text).split("\n");
  const sections: Section[] = [];
  let title = "(文档开头)";
  let startLine = 1;
  let buffer: string[] = [];

  function flush(endLine: number): void {
    const content = buffer.join("\n");
    if (content.trim()) {
      sections.push({ title, startLine, endLine, lines: buffer, text: content });
    }
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const heading = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (heading) {
      if (buffer.length) flush(index);
      title = heading[1];
      startLine = index + 1;
      buffer = [line];
    } else {
      buffer.push(line);
    }
  }
  if (buffer.length) flush(lines.length);
  return sections;
}

interface QueryTokens {
  ascii: string[];
  cjkRuns: string[];
  cjkBigrams: string[];
  rawLower: string;
}

function tokenizeQuery(query: string): QueryTokens {
  const rawLower = query.trim().toLowerCase();
  const ascii = [...new Set((rawLower.match(/[a-z0-9][a-z0-9._/-]*/g) ?? []).filter((t) => t.length >= 2 || /\d/.test(t)))];
  const cjkRuns = [...new Set(rawLower.match(/[\u4e00-\u9fff]{2,}/g) ?? [])];
  const cjkBigrams = new Set<string>();
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i += 1) cjkBigrams.add(run.slice(i, i + 2));
  }
  return { ascii, cjkRuns, cjkBigrams: [...cjkBigrams], rawLower };
}

function scoreSection(docPath: string, section: Section, tokens: QueryTokens): { score: number; bestLineOffset: number } {
  const titleLower = section.title.toLowerCase();
  const pathLower = docPath.toLowerCase();
  const bodyLower = section.text.toLowerCase();
  let score = 0;

  if (tokens.rawLower.length >= 2 && bodyLower.includes(tokens.rawLower)) score += 12;
  if (tokens.rawLower.length >= 2 && titleLower.includes(tokens.rawLower)) score += 15;

  for (const term of tokens.ascii) {
    const idBoost = /\d/.test(term) ? 2 : 1;
    if (titleLower.includes(term)) score += 6 * idBoost;
    if (pathLower.includes(term)) score += 4 * idBoost;
    if (bodyLower.includes(term)) score += 3 * idBoost;
  }
  for (const run of tokens.cjkRuns) {
    if (titleLower.includes(run)) score += 10;
    if (bodyLower.includes(run)) score += 6;
  }
  for (const bigram of tokens.cjkBigrams) {
    if (titleLower.includes(bigram)) score += 3;
    if (bodyLower.includes(bigram)) score += 1.5;
  }

  if (score <= 0) return { score: 0, bestLineOffset: 0 };

  let bestLineOffset = 0;
  let bestLineScore = -1;
  const lineTerms = [...tokens.ascii, ...tokens.cjkRuns, ...tokens.cjkBigrams];
  for (let i = 0; i < section.lines.length; i += 1) {
    const lineLower = section.lines[i].toLowerCase();
    let lineScore = 0;
    for (const term of lineTerms) {
      if (lineLower.includes(term)) lineScore += term.length;
    }
    if (lineScore > bestLineScore) {
      bestLineScore = lineScore;
      bestLineOffset = i;
    }
  }
  return { score, bestLineOffset };
}

function makeExcerpt(section: Section, bestOffset: number): string {
  const start = Math.max(0, bestOffset - 1);
  const end = Math.min(section.lines.length, bestOffset + 4);
  const joined = section.lines.slice(start, end).join("\n").trim();
  if (joined.length <= MAX_EXCERPT_CHARS) return joined;
  return `${joined.slice(0, MAX_EXCERPT_CHARS - 1)}…`;
}

export function recallKnowledge(
  root: string,
  query: string,
  options: { scope?: KnowledgeScope; limit?: number; maxChars?: number } = {},
): RecallResult {
  const cleanedQuery = requiredText(query, "query").trim();
  const scope = knowledgeScope(options.scope);
  const limit = options.limit ?? DEFAULT_LIMIT;
  const maxChars = options.maxChars ?? DEFAULT_RECALL_CHARS;
  if (!Number.isSafeInteger(limit) || limit < 1) throw new PinniError("INVALID_DATA", "limit must be a positive integer");
  if (!Number.isSafeInteger(maxChars) || maxChars < 200) throw new PinniError("INVALID_DATA", "maxChars must be >= 200");

  const tokens = tokenizeQuery(cleanedQuery);
  const discovered = discoverDocs(root, scope);
  const candidates: KnowledgeHit[] = [];

  for (const docPath of discovered.paths) {
    const text = readText(root, docPath);
    if (text === null) continue;
    const lineage = resolveLineage(root, docPath, text);
    let bestForDoc: KnowledgeHit | undefined;
    for (const section of splitSections(text)) {
      const { score, bestLineOffset } = scoreSection(docPath, section, tokens);
      if (score <= 0) continue;
      const adjusted = lineage.superseded ? score * 0.75 : score;
      if (!bestForDoc || adjusted > bestForDoc.score) {
        bestForDoc = {
          path: docPath,
          section: section.title,
          startLine: section.startLine,
          endLine: section.endLine,
          ref: `${docPath}:${section.startLine}-${section.endLine}#${hash(section.text).slice(0, 8)}`,
          score: Number(adjusted.toFixed(2)),
          excerpt: makeExcerpt(section, bestLineOffset),
          superseded: lineage.superseded,
          ...(lineage.supersededBy ? { supersededBy: lineage.supersededBy } : {}),
        };
      }
    }
    if (bestForDoc) candidates.push(bestForDoc);
  }

  candidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.path.localeCompare(b.path)));

  const hits: KnowledgeHit[] = [];
  let truncated = candidates.length > limit;
  let usedChars = 0;
  for (const hit of candidates.slice(0, limit)) {
    const cost = hit.excerpt.length + hit.ref.length + hit.section.length;
    if (hits.length > 0 && usedChars + cost > maxChars) {
      truncated = true;
      break;
    }
    hits.push(hit);
    usedChars += cost;
  }

  return {
    schemaVersion: 1,
    query: cleanedQuery,
    scope,
    scanned: discovered.paths.length,
    incomplete: discovered.incomplete,
    truncated,
    hits,
    warnings: discovered.warnings,
  };
}

interface ParsedRef {
  path: string;
  startLine?: number;
  endLine?: number;
  expectedHash?: string;
}

function parseRef(raw: string): ParsedRef {
  const text = requiredText(raw, "ref").trim();
  const match = /^(.+?)(?::(\d+)-(\d+))?(?:#([0-9a-f]{8}))?$/i.exec(text);
  if (!match) throw new PinniError("INVALID_REF", `Invalid knowledge ref: ${raw}`);
  const docPath = relativeKey(match[1]);
  const startLine = match[2] ? Number(match[2]) : undefined;
  const endLine = match[3] ? Number(match[3]) : undefined;
  if (startLine !== undefined && endLine !== undefined && (startLine < 1 || endLine < startLine)) {
    throw new PinniError("INVALID_REF", `Invalid line range in ref: ${raw}`);
  }
  return { path: docPath, startLine, endLine, expectedHash: match[4]?.toLowerCase() };
}

export function readKnowledgeRefs(root: string, refs: string[], options: { maxChars?: number } = {}): KnowledgeReadResult {
  if (!refs.length) throw new PinniError("INVALID_DATA", "At least one ref is required");
  const maxChars = options.maxChars ?? DEFAULT_READ_CHARS;
  if (!Number.isSafeInteger(maxChars) || maxChars < 200) throw new PinniError("INVALID_DATA", "maxChars must be >= 200");

  const items: KnowledgeReadItem[] = [];
  const warnings: string[] = [];
  let remaining = maxChars;
  let truncated = false;

  for (const rawRef of refs) {
    const parsed = parseRef(rawRef);
    if (!isAllowedKnowledgePath(parsed.path)) {
      throw new PinniError("UNSAFE_PATH", `Ref path is outside allowed knowledge scope: ${parsed.path}`);
    }
    const text = readText(root, parsed.path);
    if (text === null) {
      warnings.push(`Missing knowledge file: ${parsed.path}`);
      continue;
    }
    const lineage = resolveLineage(root, parsed.path, text);
    const lines = normalize(text).split("\n");
    const startLine = parsed.startLine ?? 1;
    const endLine = Math.min(parsed.endLine ?? lines.length, lines.length);
    const slice = startLine <= lines.length ? lines.slice(startLine - 1, endLine).join("\n") : "";
    const actualHash = hash(slice).slice(0, 8);
    const stale = parsed.expectedHash !== undefined && actualHash !== parsed.expectedHash;
    if (stale) warnings.push(`Ref is stale (source changed): ${rawRef}`);
    if (lineage.superseded) {
      warnings.push(
        lineage.supersededBy
          ? `${parsed.path} is superseded by ${lineage.supersededBy}`
          : `${parsed.path} is marked superseded`,
      );
    }

    if (remaining <= 0) {
      truncated = true;
      items.push({
        ref: rawRef,
        path: parsed.path,
        startLine,
        endLine,
        stale,
        superseded: lineage.superseded,
        ...(lineage.supersededBy ? { supersededBy: lineage.supersededBy } : {}),
        truncated: true,
      });
      continue;
    }

    let content = slice;
    let itemTruncated = false;
    if (content.length > remaining) {
      content = `${content.slice(0, Math.max(0, remaining - 1))}…`;
      itemTruncated = true;
      truncated = true;
    }
    remaining = Math.max(0, remaining - content.length);
    items.push({
      ref: rawRef,
      path: parsed.path,
      startLine,
      endLine,
      stale,
      superseded: lineage.superseded,
      ...(lineage.supersededBy ? { supersededBy: lineage.supersededBy } : {}),
      content,
      ...(itemTruncated ? { truncated: true } : {}),
    });
  }

  return { schemaVersion: 1, truncated, items, warnings };
}
