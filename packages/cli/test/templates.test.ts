import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it } from "vitest";
import { readText, writeAtomic } from "@pinni/core";
import { install } from "../src/templates.js";

let root: string;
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
  const manifestBefore = readText(root, ".pinni/.pinni-templates.json");
  const preview = install(root, { dryRun: true });
  expect(preview.conflicts).toEqual([]);
  expect(readText(root, ".pinni/.gitignore")).toBe(custom);
  expect(readText(root, ".pinni/.pinni-templates.json")).toBe(manifestBefore);
  install(root);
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
  expect(install(root, { rootGitignore: false }).changed).toEqual([]);
});

it("does not duplicate explicit outside rules or create a root file when opted out", () => {
  install(root, { rootGitignore: false });
  expect(readText(root, ".gitignore")).toBeNull();
  expect(readText(root, ".pinni/.gitignore")).toBe("/.local/\n");
  const custom = "# local\r\n/.pinni/.local/\r\n";
  writeAtomic(root, ".gitignore", custom);
  install(root);
  expect(readText(root, ".gitignore")).toBe(custom);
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
