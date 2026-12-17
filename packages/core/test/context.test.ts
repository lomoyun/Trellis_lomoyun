import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  bindSession,
  checkpoint,
  context,
  createSession,
  createTask,
  hash,
  readTask,
  readText,
  readTrace,
  updateTask,
  writeAtomic,
} from "../src/index.js";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-context-"));
});
afterEach(async () => {
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10 });
});

it("offers active tasks only but permits explicit historical reads", () => {
  for (const status of ["draft", "doing", "blocked", "done", "cancelled"] as const) {
    const task = createTask(root, { id: status, title: status, actor: "alice" });
    updateTask(root, status, { expectedRevision: task.revision, metadata: { status } });
  }
  expect(context(root).candidates?.map((task) => task.id).sort()).toEqual(["blocked", "doing", "draft"]);
  expect(context(root, { id: "done" }).task?.status).toBe("done");
  expect(context(root, { id: "cancelled" }).task?.status).toBe("cancelled");
});

it.each(["quick", "standard"] as const)("keeps small context around oversized %s task documents", (format) => {
  const prd = "## 验收标准\n" + "完整验收条件".repeat(2000);
  const task = createTask(root, { id: "large", title: "Large", actor: "alice", format, prd, plan: "- [ ] S1: Verify\n" });
  writeAtomic(root, ".pinni/project.md", "# Project\nRun the tests.\n");
  writeAtomic(root, ".pinni/spec/testing.md", "# Tests\nKeep evidence.\n");
  const session = bindSession(root, createSession(root, { human: "alice", platform: "codex" }).id, "large");
  checkpoint(root, "large", {
    session,
    input: { schemaVersion: 1, key: "start", type: "checkpoint", summary: "Started", expectedRevision: task.revision },
  });
  const result = context(root, { id: "large", budget: 4096, specs: [".pinni/spec/testing.md"] });
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(4096);
  expect(result.sections.find((part) => part.path === ".pinni/project.md")?.content).toContain("Run the tests");
  expect(result.sections.find((part) => part.path.endsWith("testing.md"))?.content).toContain("Keep evidence");
  expect(result.sections.find((part) => part.path.includes(".jsonl#"))?.content).toContain("Started");
  const largePath = `${task.directory}/${format === "quick" ? "task.md" : "prd.md"}`;
  expect(result.sections.find((part) => part.path === largePath)).toMatchObject({
    revision: hash(task.files[largePath]),
    omitted: expect.stringContaining("acceptance"),
  });
  expect(result.warnings.join(" ")).toContain("independent deliverables");
  if (format === "standard") expect(result.sections.find((part) => part.path.endsWith("plan.md"))?.content).toContain("S1");
  expect(readTask(root, "large").prd).toBe(prd);
});

it("neutralizes execute view (hides previous platform), isolates verify view (hides plan & narrative), and preserves verify evidence before done", () => {
  const task = createTask(root, {
    id: "neutral",
    title: "中立验收测试",
    actor: "alice",
    prd: "## 目标\n实现登录校验\n\n## 验收标准\n- 密码错误返回 401\n",
    plan: "# 实施计划\n- [ ] SECRET_PLAN_STEP: 前任专属实现套路\n",
  });
  const session = bindSession(root, createSession(root, { human: "alice", platform: "codex" }).id, "neutral");
  checkpoint(root, "neutral", {
    session,
    input: {
      schemaVersion: 1,
      key: "v1",
      type: "verify",
      summary: "前任自夸：我完美通过了全部测试",
      expectedRevision: task.revision,
      evidence: {
        changed: ["src/auth.ts"],
        checks: ["pnpm test: 12 passed"],
        unverified: ["未测生产环境"],
      },
    },
    collected: { baseCommit: "abc1234" },
  });
  // 模拟历史 11 个任务模式：最后一条 done 不含 evidence
  checkpoint(root, "neutral", {
    session,
    input: {
      schemaVersion: 1,
      key: "d1",
      type: "done",
      summary: "已完成收尾",
      expectedRevision: task.revision,
    },
    collected: { baseCommit: "abc1234" },
  });

  // 1) execute 视图：同时保留 verify 证据事件与 done 状态事件，且剥离前任 platform
  const execCtx = context(root, { id: "neutral", view: "execute" });
  const execTraces = execCtx.sections.filter((s) => s.path.includes(".jsonl#")).map((s) => JSON.parse(s.content ?? "{}"));
  expect(execTraces.map((e) => e.type)).toEqual(["verify", "done"]);
  expect(execTraces[0].actor).toBeUndefined();
  expect(execTraces[0].facts).toMatchObject({ checks: ["pnpm test: 12 passed"], changed: ["src/auth.ts"] });
  expect(JSON.stringify(execCtx)).not.toContain('"codex"');

  // 2) verify 视图：剥离 Plan、剥离前任 summary、剥离 actor，但保留 PRD 与客观检查线索
  const verifyCtx = context(root, { id: "neutral", view: "verify" });
  const verifyJson = JSON.stringify(verifyCtx);
  expect(verifyCtx.view).toBe("verify");
  expect(verifyJson).toContain("密码错误返回 401");
  expect(verifyJson).not.toContain("SECRET_PLAN_STEP");
  expect(verifyJson).not.toContain("前任自夸");
  expect(verifyJson).not.toContain("已完成收尾");
  expect(verifyJson).not.toContain('"codex"');
  expect(verifyJson).toContain("src/auth.ts");
  expect(verifyJson).toContain("未测生产环境");
  const verifyTrace = JSON.parse(verifyCtx.sections.find((s) => s.path.includes(".jsonl#1"))?.content ?? "{}");
  expect(verifyTrace.reportedOnly).toBe(true);

  // 3) full 视图：审计时保留完整 actor 和 evidence
  const fullCtx = context(root, { id: "neutral", view: "full" });
  const fullTraces = fullCtx.sections.filter((s) => s.path.includes(".jsonl#")).map((s) => JSON.parse(s.content ?? "{}"));
  expect(fullTraces[0].actor).toEqual({ human: "alice", platform: "codex" });
  expect(fullTraces[0].evidence).toBeDefined();
  expect(readTrace(root, "neutral")).toHaveLength(2);
});

it("lazily injects .pinni/spec/index.md after task and explicit specs in budget priority", () => {
  const task = createTask(root, { id: "prio", title: "Priority", actor: "alice", prd: "## 验收标准\n" + "a".repeat(700) });
  writeAtomic(root, ".pinni/project.md", "# 项目\n核心说明\n");
  // 未创建 spec/index.md 时不注入
  expect(context(root, { id: "prio" }).sections.some((s) => s.path === ".pinni/spec/index.md")).toBe(false);
  // 创建超大 spec/index.md 时发出提醒，且预算紧张时不能挤掉任务正文
  writeAtomic(root, ".pinni/spec/index.md", "# 知识目录\n" + "目录条目\n".repeat(400));
  const res = context(root, { id: "prio", budget: 2048 });
  expect(res.warnings.join(" ")).toContain("1200 bytes");
  expect(res.sections.find((s) => s.path.endsWith("task.md"))?.content).toContain("验收标准");
  expect(res.sections.find((s) => s.path === ".pinni/spec/index.md")?.omitted).toContain("Budget");
  expect(task.meta.id).toBe("prio");
});

it("does not load attachments or another task's documents", () => {
  createTask(root, { id: "selected", title: "Selected", actor: "alice" });
  createTask(root, { id: "other", title: "Other", actor: "alice", prd: "OTHER_TASK_BODY" });
  writeAtomic(root, ".pinni/tasks/selected/research/details.md", "ATTACHMENT_BODY");
  const result = JSON.stringify(context(root, { id: "selected" }));
  expect(result).not.toContain("OTHER_TASK_BODY");
  expect(result).not.toContain("ATTACHMENT_BODY");
  expect(readText(root, ".pinni/tasks/selected/research/details.md")).toBe("ATTACHMENT_BODY");
});

it("creates a concise Chinese neutral scaffold without changing supplied documents", () => {
  const brief = createTask(root, { title: "新功能", actor: "alice" });
  expect(brief.prd).toContain("## 目标");
  expect(brief.prd).toContain("## 硬约束");
  expect(brief.prd).toContain("## 验收标准");
  const supplied = createTask(root, { title: "Supplied", actor: "alice", prd: "Keep exact PRD", plan: "- [ ] S99: Keep exact plan" });
  expect(supplied.prd).toBe("Keep exact PRD");
  expect(supplied.plan).toBe("- [ ] S99: Keep exact plan");
});

it("reports an error when references alone cannot fit the requested budget", () => {
  for (let index = 0; index < 12; index += 1) {
    createTask(root, { id: `task-${index}`, title: "Candidate ".repeat(15), actor: "alice" });
  }
  expect(() => context(root, { budget: 1024 })).toThrow("References exceed budget");
});
