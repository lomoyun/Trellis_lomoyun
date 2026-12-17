import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it } from "vitest";
import { json, readText, writeAtomic } from "@pinni/core";
import { install, readManifest } from "../src/templates.js";

let root: string;
const manifestPath = ".pinni/.pinni-templates.json";
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-templates-")); });
afterEach(async () => { await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10 }); });

it("initializes only the PINNI namespace and uses PINNI platform entry points", () => {
  install(root, { platforms: ["codex", "claude", "cursor"] });
  expect(fs.existsSync(path.join(root, ".trellis"))).toBe(false);
  expect(readText(root, ".pinni/config.yaml")).toContain("product: pinni");
  expect(readText(root, "AGENTS.md")).toContain("<!-- PINNI:START -->");
  expect(readText(root, "AGENTS.md")).not.toContain(".trellis");
  expect(readText(root, ".cursor/rules/pinni.mdc")).not.toBeNull();
});

it("does not overwrite user edits inside a previously generated managed block", () => {
  install(root);
  const customized = (readText(root, "AGENTS.md") ?? "").replace("Pinni 协作约定", "Use a custom team process.");
  writeAtomic(root, "AGENTS.md", customized);
  expect(() => install(root)).toThrow("Modified managed block");
  expect(readText(root, "AGENTS.md")).toBe(customized);
});

it("accepts quoted YAML product values and preserves custom project knowledge", () => {
  install(root);
  writeAtomic(root, ".pinni/config.yaml", 'schemaVersion: 1\nproduct: "pinni"\ncontextBudget: 2048\n');
  writeAtomic(root, ".pinni/project.md", "# Our conventions\nKeep me.\n");
  expect(install(root).changed).toEqual([]);
  expect(readText(root, ".pinni/project.md")).toContain("Keep me");
});

it("preserves custom ignore rules during preview, init and repeated updates", () => {
  install(root);
  const custom = "/.local/\r\n# Keep project-specific rules\r\n.runtime/\r\n*.tmp";
  writeAtomic(root, ".pinni/.gitignore", custom);
  const manifestBefore = readText(root, manifestPath);
  const preview = install(root, { dryRun: true });
  expect(preview.conflicts).toEqual([]);
  expect(preview.changes).toEqual([]);
  expect(readText(root, ".pinni/.gitignore")).toBe(custom);
  expect(readText(root, manifestPath)).toBe(manifestBefore);
  expect(install(root).changed).toEqual([]);
  expect(readText(root, manifestPath)).toBe(manifestBefore);
  expect(readText(root, ".pinni/.gitignore")).toBe(custom);
  expect(install(root).changed).toEqual([]);
  expect(install(root, { dryRun: true }).changes).toEqual([]);
});

it("maintains the root block without normalizing unrelated rules", () => {
  const rules = "# custom\r\n *.log  \r\n\r\n!important.log";
  writeAtomic(root, ".gitignore", rules);
  install(root);
  const result = readText(root, ".gitignore");
  expect(result).toBe(rules + "\n# >>> PINNI:START >>>\n.pinni/.local/\n# <<< PINNI:END <<<\n");
  writeAtomic(root, ".gitignore", result + "# user suffix  \r\n");
  expect(install(root).changed).toEqual([]);
  const edited = (readText(root, ".gitignore") ?? "").replace(".pinni/.local/", "edited");
  writeAtomic(root, ".gitignore", edited);
  expect(() => install(root)).toThrow("Modified managed block");
  expect(readText(root, ".gitignore")).toBe(edited);
  expect(install(root, { rootGitignore: false }).changed).toEqual([manifestPath]);
  expect(install(root).changed).toEqual([]);
  expect(() => install(root, { rootGitignore: true })).toThrow("Modified managed block");
  expect(readText(root, ".gitignore")).toBe(edited);
});

it("does not duplicate explicit outside rules or create a root file when opted out", () => {
  install(root, { rootGitignore: false });
  expect(readText(root, ".gitignore")).toBeNull();
  expect(readText(root, ".pinni/.gitignore")).toBe("/.local/\n");
  const custom = "# local\r\n/.pinni/.local/\r\n";
  writeAtomic(root, ".gitignore", custom);
  install(root, { rootGitignore: true });
  expect(readText(root, ".gitignore")).toBe(custom);
});

it("uses explicit root ignore options before the saved preference and defaults old records to enabled", () => {
  writeAtomic(root, manifestPath, json({ schemaVersion: 1, hashes: {}, platforms: [], hooks: [] }));
  install(root);
  const manifest = () => readManifest((key) => readText(root, key));
  expect(manifest().rootGitignore).toBe(true);
  expect(readText(root, ".gitignore")).toContain("PINNI:START");
  install(root, { rootGitignore: false });
  writeAtomic(root, ".gitignore", "keep/\r\n");
  expect(install(root).changed).toEqual([]);
  expect(manifest().rootGitignore).toBe(false);
  const preview = install(root, { dryRun: true, rootGitignore: true });
  expect(preview.changes).toContainEqual(expect.objectContaining({ path: ".gitignore" }));
  expect(manifest().rootGitignore).toBe(false);
  expect(readText(root, ".gitignore")).toBe("keep/\r\n");
  install(root, { rootGitignore: true });
  expect(readText(root, ".gitignore")).toContain("keep/\r\n# >>> PINNI:START");
  expect(manifest().rootGitignore).toBe(true);
  expect(install(root).changed).toEqual([]);
});

it("rejects malformed manifests consistently without overwriting them", () => {
  const valid = { schemaVersion: 1, hashes: {}, platforms: ["codex"], hooks: [] };
  for (const text of [
    "{", "null", json({ ...valid, hashes: [] }), json({ ...valid, hashes: { "AGENTS.md#block": "bad" } }),
    json({ ...valid, platforms: [42] }), json({ ...valid, hooks: ["unsupported"] }),
    json({ ...valid, rootGitignore: "false" }),
  ]) {
    writeAtomic(root, manifestPath, text);
    expect(() => readManifest((key) => readText(root, key))).toThrow(expect.objectContaining({ code: "INVALID_MANIFEST" }));
    expect(() => install(root)).toThrow(expect.objectContaining({ code: "INVALID_MANIFEST" }));
    expect(readText(root, manifestPath)).toBe(text);
    expect(readText(root, "AGENTS.md")).toBeNull();
  }
});

it("previews an internal ignore repair without trimming existing rules", () => {
  const custom = "  data \r\n*.tmp  ";
  writeAtomic(root, ".pinni/.gitignore", custom);
  const preview = install(root, { dryRun: true });
  expect(preview.changes).toContainEqual({ path: ".pinni/.gitignore", before: custom, after: custom + "\n/.local/\n" });
  expect(readText(root, ".pinni/.gitignore")).toBe(custom);
  install(root);
  expect(readText(root, ".pinni/.gitignore")).toBe(custom + "\n/.local/\n");
});
