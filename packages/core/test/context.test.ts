import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindSession, checkpoint, context, createSession, createTask, handoffPath, hash, readTask, readText, readTrace, resolveContextView, startTaskSession, updateTask, verificationPrd, writeAtomic } from "../src/index.js";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-context-")); });
afterEach(async () => { await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10 }); });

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
  const prd = "## Acceptance\n" + "完整验收条件".repeat(2000);
  const task = createTask(root, { id: "large", title: "Large", actor: "alice", format, prd, plan: "- [ ] S1: Verify\n" });
  writeAtomic(root, ".pinni/project.md", "# Project\nRun the tests.\n");
  writeAtomic(root, ".pinni/spec/testing.md", "# Tests\nKeep evidence.\n");
  const session = bindSession(root, createSession(root, { human: "alice", platform: "codex" }).id, "large");
  checkpoint(root, "large", { session, input: { schemaVersion: 1, key: "start", type: "checkpoint", summary: "Started", expectedRevision: task.revision } });
  const result = context(root, { id: "large", budget: 4096, specs: [".pinni/spec/testing.md"] });
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(4096);
  expect(result.sections.find((part) => part.path === ".pinni/project.md")?.content).toContain("Run the tests");
  expect(result.sections.find((part) => part.path.endsWith("testing.md"))?.content).toContain("Keep evidence");
  expect(result.sections.find((part) => part.path.includes(".jsonl#"))?.content).toContain("Started");
  const largePath = `${task.directory}/${format === "quick" ? "task.md" : "prd.md"}`;
  expect(result.sections.find((part) => part.path === largePath)).toMatchObject({ revision: hash(task.files[largePath]), omitted: expect.stringContaining("acceptance") });
  expect(result.warnings.join(" ")).toContain("independent deliverables");
  if (format === "standard") expect(result.sections.find((part) => part.path.endsWith("plan.md"))?.content).toContain("S1");
  expect(readTask(root, "large").prd).toBe(prd);
});

it("projects only structured checks, not raw evidence, snapshots or collection payloads", () => {
  const task = createTask(root, { id: "trace", title: "Trace", actor: "alice" });
  const session = bindSession(root, createSession(root, { human: "alice", platform: "codex" }).id, "trace");
  const event = checkpoint(root, "trace", {
    session, input: { schemaVersion: 1, key: "verify", type: "verify", summary: "Reported test result", expectedRevision: task.revision, evidence: { log: "evidence-only".repeat(3000) } },
    collected: { log: "collection-only".repeat(3000) },
  });
  const result = context(root, { id: "trace" });
  const section = result.sections.find((part) => part.path.includes(".jsonl#"));
  expect(section?.content).toBeDefined();
  const summary = JSON.parse(section?.content ?? "{}");
  expect(summary).toMatchObject({ type: "verify", summary: event.summary, actor: { human: event.actor.human }, seq: 1 });
  expect(summary.actor).not.toHaveProperty("platform");
  expect(summary.evidence).not.toHaveProperty("log");
  expect(summary.collected).toBeUndefined();
  expect(summary.snapshots).toBeUndefined();
  expect(result.warnings.join(" ")).toContain("full evidence");
  expect(readTrace(root, "trace")[0]).toEqual(event);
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

it("creates a brief scaffold for one deliverable without changing supplied documents", () => {
  const brief = createTask(root, { title: "Brief", actor: "alice" });
  expect(brief.prd).toContain("## 目标");
  expect(brief.prd).toContain("范围（做 / 不做）");
  expect(brief.prd).toContain("## 参考资料");
  const supplied = createTask(root, { title: "Supplied", actor: "alice", prd: "Keep exact PRD", plan: "- [ ] S99: Keep exact plan" });
  expect(supplied.prd).toBe("Keep exact PRD");
  expect(supplied.plan).toBe("- [ ] S99: Keep exact plan");
});

it("prioritizes complete project and task documents over a large historical summary", () => {
  const task = createTask(root, { id: "priority", title: "Priority", actor: "alice", prd: "## Acceptance\n" + "a".repeat(700) });
  const project = "# Project\n" + "p".repeat(300);
  writeAtomic(root, ".pinni/project.md", project);
  const session = bindSession(root, createSession(root, { human: "alice", platform: "codex" }).id, "priority");
  checkpoint(root, "priority", { session, input: { schemaVersion: 1, key: "large-summary", type: "checkpoint", summary: "s".repeat(2500), expectedRevision: task.revision } });
  const result = context(root, { id: "priority", budget: 4096 });
  expect(result.sections.find((part) => part.path.endsWith("task.md"))?.content).toBe(task.files[`${task.directory}/task.md`]);
  expect(result.sections.find((part) => part.path === ".pinni/project.md")?.content).toBe(project);
  expect(result.sections.find((part) => part.path.includes(".jsonl#"))?.omitted).toContain("Budget");
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(4096);
});

it("reserves the acceptance body before project text and retains precise audit references under pressure", () => {
  const task = createTask(root, { id: "priority", title: "Priority", actor: "alice", format: "standard", prd: "验收".repeat(210) });
  writeAtomic(root, ".pinni/project.md", "p".repeat(1900));
  const session = bindSession(root, createSession(root, { human: "alice", platform: "host" }).id, "priority");
  const event = checkpoint(root, "priority", { session, input: {
    schemaVersion: 1, key: "v", type: "verify", expectedRevision: task.revision, summary: "Report",
    evidence: { checks: ["test"], log: "huge".repeat(5000) },
  } });
  const result = context(root, { session, view: "full", budget: 3400 });
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(3400);
  expect(result.sections.find((part) => part.path.endsWith("prd.md"))?.content).toBe(task.prd);
  expect(result.sections.find((part) => part.path.endsWith("project.md"))?.omitted).toBeDefined();
  const trace = result.sections.find((part) => part.path.includes("jsonl"));
  expect(trace).toEqual({ path: `${task.directory}/trace/${session.id}.jsonl#1`, revision: event.revision, omitted: expect.stringContaining("Budget") });
});

it("retains the latest checkpoint and handoff per session without copying full history", () => {
  const task = createTask(root, { id: "sessions", title: "Sessions", actor: "alice" });
  for (const human of ["alice", "bob"]) {
    const session = bindSession(root, createSession(root, { human, platform: "codex" }).id, "sessions");
    for (const [key, type] of [["old", "checkpoint"], ["handoff", "handoff"], ["latest", "verify"]] as const) {
      checkpoint(root, "sessions", { session, input: { schemaVersion: 1, key: `${human}-${key}`, type, summary: `${human}-${key}`, expectedRevision: task.revision } });
    }
  }
  const summaries = context(root, { id: "sessions" }).sections.filter((part) => part.path.includes(".jsonl#")).map((part) => JSON.parse(part.content ?? "{}"));
  expect(summaries.map((item) => item.summary).sort()).toEqual(["alice-handoff", "alice-latest", "bob-handoff", "bob-latest"]);
  expect(readTrace(root, "sessions")).toHaveLength(6);
});

it("uses UTF-8 bytes for advisory size checks, without a hard task size limit", () => {
  const prd = "字".repeat(2800);
  const task = createTask(root, { id: "utf8", title: "Unicode", actor: "alice", prd, plan: "" });
  const result = context(root, { id: "utf8", budget: 16384 });
  expect(result.warnings.join(" ")).toContain("8192 bytes");
  expect(result.sections[0].content).toBe(task.files[`${task.directory}/task.md`]);
  expect(result.sections[0].omitted).toBeUndefined();
});

it("counts JSON escaping and restores tiny content even when omission text is larger", () => {
  const project = '"\\\n'.repeat(600);
  writeAtomic(root, ".pinni/project.md", project);
  const result = context(root, { budget: 2048 });
  expect(result.sections[0].content).toBeUndefined();
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(2048);
  writeAtomic(root, ".pinni/project.md", "");
  createTask(root, { title: "Large", actor: "alice", prd: "x".repeat(20000) });
  const small = context(root, { id: context(root).candidates?.[0].id, budget: 1024 });
  expect(small.sections.find((part) => part.path === ".pinni/project.md")?.content).toBe("");
  expect(Buffer.byteLength(JSON.stringify(small))).toBeLessThanOrEqual(1024);
});

it("reports an error when references alone cannot fit the requested budget", () => {
  for (let index = 0; index < 12; index++) createTask(root, { id: `task-${index}`, title: "Candidate ".repeat(15), actor: "alice" });
  expect(() => context(root, { budget: 1024 })).toThrow("References exceed budget");
});

it.each(["quick", "standard"] as const)("isolates %s verification without losing a previous evidence event", (format) => {
  const task = createTask(root, { title: "Verify", id: "proof", actor: "owner", format, prd: "完整验收条件", plan: "PRIVATE_PLAN" });
  const local = createSession(root, { human: "previous", platform: "HOST_A", agent: "AGENT_B" }, undefined, "verify");
  const session = bindSession(root, local.id, "proof");
  const input = { schemaVersion: 1 as const, expectedRevision: task.revision, summary: "PRIVATE_SUMMARY" };
  const evidence = {
    checks: [{ command: "pnpm test", exitCode: 0, actor: "SECRET" }], files: ["a.ts"], changed: ["a.ts", "b.ts"],
    unverified: ["live"], blocker: "VPN", next: "PRIVATE_NEXT", summary: "SECRET", "SECRET command": { exitCode: 0 },
  };
  const collected = { baseCommit: "abcdef", log: "SECRET collection" };
  checkpoint(root, "proof", { session, input: { ...input, type: "verify", key: "v", evidence }, collected });
  checkpoint(root, "proof", { session, input: {
    ...input, type: "handoff", key: "h", summary: "PRIVATE_HANDOFF",
    evidence: { changed: ["handoff.ts"], blockers: ["handoff blocker"], checks: ["handoff passed"], next: ["handoff next"] },
  }, collected: { baseCommit: "handoff base" } });
  checkpoint(root, "proof", { session, input: { ...input, type: "done", key: "d" } });
  const verify = context(root, { session });
  expect(verify.task?.status).toBe("done");
  const tracePath = `${task.directory}/trace/${session.id}.jsonl`;
  expect(verify.sections.filter((part) => part.path.includes("jsonl")).map((part) => part.path)).toEqual([`${tracePath}#1`, `${tracePath}#3`]);
  expect(JSON.stringify(verify)).not.toMatch(/PRIVATE_|previous|HOST_A|AGENT_B|SECRET|plan\.md|handoff|reportedChecks|pnpm test|exitCode/);
  expect(JSON.stringify(verify)).toContain("完整验收条件");
  const reported = verify.sections.find((part) => part.path.endsWith("#1"));
  expect(JSON.parse(reported?.content ?? "{}")).toEqual({
    revision: task.revision, collected: { baseCommit: "abcdef" }, reportedOnly: true, files: ["a.ts", "b.ts"], blockers: ["VPN"], unverified: ["live"],
  });
  const execute = context(root, { session, view: "execute" });
  const execution = JSON.stringify(execute);
  expect(execution).toContain("PRIVATE_PLAN");
  expect(execution).toContain("PRIVATE_SUMMARY");
  expect(execution).toContain("PRIVATE_HANDOFF");
  expect(execution).not.toMatch(/HOST_A|AGENT_B|SECRET|rawEvidence/);
  const summaries = execute.sections.filter((part) => part.path.includes("jsonl")).map((part) => JSON.parse(part.content ?? "{}"));
  expect(summaries[0].evidence).toEqual({
    files: ["a.ts", "b.ts"], blockers: ["VPN"], unverified: ["live"], next: ["PRIVATE_NEXT"],
    reportedOnly: true, reportedChecks: [{ command: "pnpm test", exitCode: 0 }],
  });
  expect(summaries[1].evidence).toMatchObject({ files: ["handoff.ts"], next: ["handoff next"], blockers: ["handoff blocker"] });
  const audit = context(root, { session, view: "full" }).sections.find((part) => part.path.endsWith("#1"));
  const event = JSON.parse(audit?.content ?? "{}");
  expect(event.actor).toEqual(local.actor);
  expect(event.collected).toEqual(collected);
  expect(event.rawEvidence).toEqual(evidence);
  expect(event.evidence.reportedChecks).toEqual(summaries[0].evidence.reportedChecks);
  expect(event.evidence.fields).toEqual(Object.keys(evidence));
});

it.each([
  ["agent-entry-core-rules", "## 完成情况"],
  ["simple-subagent-delegation", "## 当前状态"],
  ["readme-origin-upstream-review", "当前检查："],
])("hides only the trailing report from %s before and after a Quick task start", (id, marker) => {
  const project = fileURLToPath(new URL("../../../", import.meta.url));
  const original = readTask(project, id);
  const key = `${original.directory}/task.md`;
  const cut = original.prd.indexOf(marker);
  expect(cut).toBeGreaterThan(0);
  const requirements = original.prd.slice(0, cut);
  const verify = context(project, { id, view: "verify" });
  const text = verify.sections.find((part) => part.path === key)?.content;
  expect(text?.endsWith(requirements)).toBe(true);
  expect(text).not.toContain(marker);
  for (const view of ["execute", "full"] as const) {
    const result = context(project, { id, view });
    expect(result.sections.find((part) => part.path === key)?.content).toBe(original.files[key]);
  }

  // 启动只作用于临时副本；旧分隔符和任务状态都会变，报告边界不变。
  writeAtomic(root, key, original.files[key]);
  const started = startTaskSession(root, id, {
    actor: { human: "reviewer", platform: "test" }, expectedRevision: original.revision, view: "verify",
  });
  expect(started.task.files[key]).toContain("<!-- pinni:plan -->");
  expect(started.task.prd).toBe(original.prd);
  expect(verificationPrd(started.task)).toBe(requirements);
  expect(context(root, { session: started.session, view: "verify" }).sections[0].content?.endsWith(requirements)).toBe(true);
});

it.each([
  ["验收：\n- 能启动\n\n", "## 当前状态\n- pnpm test passed"],
  ["## 验收\n- OK\n\n", "## 完成情况\n- 上次测试通过\n\n当前检查：OK"],
  ["验收：保留条件\n\n## 当前状态\n- 需求\n~~~md\n## 完成情况\n- 示例\n~~~\n\n",
    "## 当前状态\n- S1：通过\n\n## 完成情况\n- S2：通过\n\n当前检查：OK\n"],
  ["## 验收标准\n- OK\n\n## 完成情况\n必须保留这条要求。\n\n", "当前检查：通过"],
])("projects only the consecutive trailing reports after %s", (prefix, reports) => {
  const task = createTask(root, { id: "review", title: "Review", actor: "alice", prd: prefix + reports });
  expect(verificationPrd(task)).toBe(prefix);
  const verify = context(root, { id: "review", view: "verify" });
  expect(verify.sections[0].content?.endsWith(prefix)).toBe(true);
  expect(verify.sections[0].content).not.toContain(reports);
});

it("preserves requirements, examples, other headings and ordinary mentions when projecting a PRD", () => {
  const prefix = "## 验收标准\r\n显示当前检查：未开始，保留完成情况字段。\r\n\r\n";
  const prd = prefix + "## 当前状态\r\n- S1：PRIVATE_RESULT\r\n";
  const task = createTask(root, { id: "new", title: "New", actor: "alice", format: "standard", prd });
  expect(context(root, { id: "new", view: "verify" }).sections[0].content).toBe(prefix);
  expect(readTask(root, "new").prd).toBe(prd);
  for (const source of [
    "## 当前状态\n- 初始为空",
    "~~~md\n## 验收\n~~~\n## 完成情况\n- 展示进度",
    prefix + "## 当前状态\n- 显示状态\n## 边界\n保留更多要求",
    prefix + "## 完成情况\n必须支持手动更新。",
    prefix + "## 完成情况示例\n- 只显示部分数据",
    prefix + "当前检查：进行中\n仍需支持取消。",
    prefix + "## 当前状态\n- 需要支持以下行为\n\n当前检查：进行中\n仍需支持取消。",
    prefix + "    ## 当前状态\n    - 示例",
    prefix + "\x60\x60\x60md\n## 当前状态\n- 示例",
    prefix + "~~~md\n\n当前检查：示例",
  ]) expect(verificationPrd({ ...task, prd: source })).toBe(source);
});

it("keeps an evidence-bearing handoff out of blind review even when it is the only event", () => {
  const task = createTask(root, { id: "handover", title: "Relay", actor: "owner" });
  const session = bindSession(root, createSession(root, { human: "alice", platform: "HOST_A", agent: "AGENT_B" }).id, "handover");
  const event = checkpoint(root, "handover", { session, input: {
    schemaVersion: 1, expectedRevision: task.revision, key: "relay", type: "handoff", summary: "Started",
    evidence: {
      changed: ["a.ts"], files: ["b.ts"], blocker: "VPN", next: "Review",
      verification: [{ command: "lint", exitCode: 0, agent: "AGENT_B" }],
      unrunChecks: { commands: ["smoke"], reason: "SECRET" }, limits: ["host"], notes: "SECRET",
    },
  } });
  const text = readText(root, handoffPath(event));
  for (const item of ["Started", "a.ts", "b.ts", "VPN", "Review", "lint", "smoke", "host", task.revision, `${session.id}.jsonl#1`]) {
    expect(text).toContain(item);
  }
  expect(text).not.toMatch(/HOST_A|AGENT_B|SECRET/);
  const review = context(root, { session, view: "verify" });
  expect(JSON.stringify(review)).not.toContain(session.id);
  expect(review.sections.some((part) => part.path.includes(".jsonl"))).toBe(false);
});

it("preserves the 58 latest reported checks across 11 migrated tasks and exposes earlier evidence in full", () => {
  const project = fileURLToPath(new URL("../../../", import.meta.url));
  const historical = {
    "agent-entry-core-rules": 9, "agent-entry-minimal-lifecycle": 10, "default-agent-entry": 5,
    "fork-main-tll-branch": 7, "init-user": 2, "lite-implementation": 2, "migration-init-gitignore": 5,
    "readme-origin-upstream-review": 6, "simple-subagent-delegation": 6, "task-deliverable-context": 4, "tll-namespace": 2,
  };
  let latestChecks = 0;
  let allChecks = 0;
  for (const [id, count] of Object.entries(historical)) {
    const events = readTrace(project, id);
    const latest = events.filter((event) => event.type === "verify").at(-1);
    const standardBudget = context(project, { id, view: "full", budget: 16 * 1024 });
    const full = context(project, { id, view: "full", budget: 128 * 1024 });
    const traces = full.sections.filter((part) => part.path.includes(".jsonl#"));
    expect(traces).toHaveLength(events.length);
    for (const [index, event] of events.entries()) {
      const part = traces[index];
      expect(part.path).toBe(`.pinni/tasks/${id}/trace/${event.session}.jsonl#${event.seq}`);
      expect(part.revision).toBe(event.revision);
      const audit = JSON.parse(part.content ?? "{}");
      expect(audit.actor).toEqual(event.actor);
      expect(audit.rawEvidence).toEqual(event.evidence);
      const checks = audit.evidence?.reportedChecks ?? [];
      allChecks += checks.length;
      if (event === latest) {
        expect(checks, id).toHaveLength(count);
        const recent = standardBudget.sections.find((item) => item.path === part.path);
        expect(JSON.parse(recent?.content ?? "{}").evidence?.reportedChecks, id).toEqual(checks);
        latestChecks += checks.length;
      }
    }
  }
  expect(latestChecks).toBe(58);
  expect(allChecks).toBe(64);
});

it("keeps explicit specs ahead of the optional UTF-8 index and deduplicates it", () => {
  const index = ".pinni/spec/index.md";
  const spec = ".pinni/spec/important.md";
  expect(context(root).sections).toEqual([]);
  writeAtomic(root, index, "知".repeat(500));
  writeAtomic(root, spec, "a".repeat(900));
  const result = context(root, { budget: 2000, specs: [spec] });
  expect(result.sections[0].content).toHaveLength(900);
  expect(result.sections[1].omitted).toBeDefined();
  expect(result.warnings.join()).toContain("1200");
  expect(context(root, { specs: [index] }).sections).toHaveLength(1);
});

it("honors explicit view over environment and environment over session", () => {
  const session = createSession(root, { human: "alice", platform: "host" });
  try {
    vi.stubEnv("PINNI_CONTEXT_VIEW", undefined);
    expect(resolveContextView()).toBe("execute");
    expect(resolveContextView({ ...session, view: "full" })).toBe("full");
    vi.stubEnv("PINNI_CONTEXT_VIEW", "verify");
    expect(context(root, { session }).view).toBe("verify");
    expect(context(root, { session, view: "full" }).view).toBe("full");
    vi.stubEnv("PINNI_CONTEXT_VIEW", "invalid");
    expect(resolveContextView(session, "verify")).toBe("verify");
    expect(() => context(root, { session })).toThrow("execute");
  } finally { vi.unstubAllEnvs(); }
});

it("auto-assembles PRD-linked specs, high-confidence matches and a 1-line catalog across 50 specs without index.md", () => {
  writeAtomic(root, ".pinni/spec/linked.md", "# 显式关联决策\n\n必须使用单线程计算队列，禁止跨线程共享句柄。\n");
  writeAtomic(root, ".pinni/spec/tube-length.md", "# 扁管总长与有效长度\n\n## 业务定义\n总长与有效长度不可混用，计算换热面积必须取有效长度。\n");
  writeAtomic(root, ".pinni/spec/dll-pool.md", "# 共享 DLL 计算池\n\n描述共享池并发上限与释放顺序。\n");
  for (let i = 1; i <= 3; i++) {
    writeAtomic(root, `.pinni/spec/old-${i}.md`, `status: superseded\n# 扁管有效长度旧版 ${i}\n\n已废弃旧公式。\n`);
  }
  for (let i = 1; i <= 44; i++) {
    const id = String(i).padStart(2, "0");
    writeAtomic(root, `.pinni/spec/topic-${id}.md`, `# 业务主题 ${id}\n\n无关的历史专题说明 ${id}。\n`);
  }
  createTask(root, {
    id: "mche", title: "修正扁管有效长度计算", actor: "alice",
    prd: "## 目标\n计算换热器扁管的有效长度，区分总长和有效长度。\n\n## 参考资料\n- .pinni/spec/linked.md\n",
  });
  const result = context(root, { id: "mche", budget: 16384 });
  const serialized = JSON.stringify(result);
  expect(Buffer.byteLength(serialized)).toBeLessThanOrEqual(16384);
  expect(result.sections.find((part) => part.path === ".pinni/spec/linked.md")?.content).toContain("单线程计算队列");
  const matched = result.sections.find((part) => part.path.startsWith(".pinni/spec/tube-length.md:"));
  expect(matched?.content).toContain("总长与有效长度不可混用");
  const catalog = result.sections.find((part) => part.path === ".pinni/spec");
  expect(catalog?.content).toContain("- .pinni/spec/dll-pool.md：共享 DLL 计算池");
  expect(catalog?.content).not.toContain("linked.md");
  expect(catalog?.content).not.toContain("tube-length.md");
  for (let i = 1; i <= 3; i++) expect(serialized).not.toContain(`old-${i}.md`);
});

it("does not falsely auto-expand unrelated specs on generic scaffold words", () => {
  writeAtomic(root, ".pinni/spec/deploy-config.md", "# 部署配置说明\n\n## 目标\n完成测试配置与验证流程，确保符合验收标准。\n");
  createTask(root, {
    id: "generic", title: "常规修改", actor: "alice",
    prd: "## 目标\n更新测试配置并验证\n\n## 验收标准\n- 测试通过\n",
  });
  const result = context(root, { id: "generic" });
  expect(result.sections.some((part) => part.path.startsWith(".pinni/spec/deploy-config.md:"))).toBe(false);
  expect(result.sections.find((part) => part.path === ".pinni/spec")?.content).toContain("- .pinni/spec/deploy-config.md：部署配置说明");
});
