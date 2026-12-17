import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it } from "vitest";
import { readText, writeAtomic } from "@pinni/core";
import { install } from "../src/templates.js";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-templates-"));
});
afterEach(async () => {
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10 });
});

it("initializes the Pinni namespace, root .gitignore managed block, and platform pointers", () => {
  install(root, { platforms: ["codex", "claude", "cursor"] });
  expect(fs.existsSync(path.join(root, ".trellis"))).toBe(false);
  expect(fs.existsSync(path.join(root, ".tll"))).toBe(false);
  expect(readText(root, ".pinni/config.yaml")).toContain("product: pinni");
  expect(readText(root, "AGENTS.md")).toContain("<!-- PINNI:START -->");
  expect(readText(root, "CLAUDE.md")).toContain("<!-- PINNI:START -->");
  expect(readText(root, ".cursor/rules/pinni.mdc")).toContain("AGENTS.md");
  expect(readText(root, ".gitignore")).toContain("# >>> PINNI:START >>>");
  expect(readText(root, ".gitignore")).toContain(".pinni/.local/");
  expect(install(root).changed).toEqual([]);
});

it("appends to existing root .gitignore without losing user rules and skips if already ignored", () => {
  writeAtomic(root, ".gitignore", "node_modules/\ndist/\n");
  install(root);
  const content = readText(root, ".gitignore") ?? "";
  expect(content).toContain("node_modules/");
  expect(content).toContain("# >>> PINNI:START >>>");
  expect(content).toContain(".pinni/.local/");

  // 如果用户已在区块外显式忽略了 .pinni/.local/，不重复添加受管块
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-gitignore-existing-"));
  try {
    writeAtomic(other, ".gitignore", "node_modules/\n.pinni/.local/\n");
    install(other);
    expect(readText(other, ".gitignore")).toBe("node_modules/\n.pinni/.local/\n");
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
  }
});

it("supports --no-root-gitignore option", () => {
  install(root, { rootGitignore: false });
  expect(readText(root, ".gitignore")).toBeNull();
  expect(readText(root, ".pinni/.gitignore")).toBe("/.local/\n");
});

it("does not overwrite user edits inside managed AGENTS.md or .gitignore blocks", () => {
  install(root);
  const customAgents = (readText(root, "AGENTS.md") ?? "").replace("说人话", "自定义团队风格");
  writeAtomic(root, "AGENTS.md", customAgents);
  expect(() => install(root)).toThrow("Modified managed block");
  expect(readText(root, "AGENTS.md")).toBe(customAgents);

  const other = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-gitignore-conflict-"));
  try {
    install(other);
    const customIgnore = (readText(other, ".gitignore") ?? "").replace(".pinni/.local/", ".pinni/.local/\n*.bak");
    writeAtomic(other, ".gitignore", customIgnore);
    expect(() => install(other)).toThrow("Modified managed block");
    expect(readText(other, ".gitignore")).toBe(customIgnore);
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
  }
});

it("accepts quoted YAML product values and preserves custom project knowledge and inner .gitignore", () => {
  install(root);
  writeAtomic(root, ".pinni/config.yaml", 'schemaVersion: 1\nproduct: "pinni"\ncontextBudget: 2048\n');
  writeAtomic(root, ".pinni/project.md", "# Our conventions\nKeep me.\n");
  const custom = "/.local/\r\n# Keep project-specific rules\r\n*.tmp";
  writeAtomic(root, ".pinni/.gitignore", custom);
  expect(install(root).changed).toEqual([]);
  expect(readText(root, ".pinni/project.md")).toContain("Keep me");
  expect(readText(root, ".pinni/.gitignore")).toBe(custom);
});
