import { parse } from "yaml";
import { readText } from "./files.js";
import { LiteError, object, type JsonObject } from "./model.js";

export function readConfig(root: string): JsonObject | null {
  const text = readText(root, ".pinni/config.yaml");
  if (text === null) return null;
  const config = object(parse(text));
  if (config.product !== "pinni") throw new LiteError("INVALID_CONFIG", "配置 product 必须为 pinni（旧 .tll/.trellis 仓库请使用维护脚本 scripts/migrate-to-pinni.mjs 迁移）");
  return config;
}

export function contextBudget(root: string, fallback: number): number {
  const config = readConfig(root);
  if (!config) return fallback;
  const budget = config.contextBudget ?? fallback;
  if (!Number.isSafeInteger(budget) || Number(budget) < 1024) throw new LiteError("INVALID_CONFIG", "contextBudget must be an integer >= 1024");
  return Number(budget);
}
