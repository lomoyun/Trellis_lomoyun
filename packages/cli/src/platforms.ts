import { PinniError, context, contextView, json, nativeSession, object, type ContextView, type JsonObject } from "@pinni/core";

export const PLATFORMS = [
  "claude",
  "codex",
  "cursor",
  "opencode",
  "kilo",
  "kiro",
  "gemini",
  "antigravity",
  "devin",
  "qoder",
  "codebuddy",
  "copilot",
  "droid",
  "dsh",
  "pi",
  "reasonix",
  "zcode",
  "trae",
  "omp",
  "grok",
  "kimi",
  "snow",
] as const;

export const HOOK_PLATFORMS = ["claude", "codex", "cursor"];

export const ENTRY = `# Pinni 协作约定

## 沟通与文档（说人话）
- 默认用简洁自然的中文大白话沟通和写文档（用户使用其他语言时跟随用户）。
- 先说结论，再给依据和下一步；不堆黑话套话，不复述无意义过程，不虚构结果。

## 什么时候不用 Pinni（直接做，零流程负担）
- 只读问答、查代码、看日志排错、代码审阅、方案讨论，或用 pinni recall/read 查资料。
- 跑测试/构建/lint，以及用户明确要求的 Git commit、push、切分支、合并等独立操作。
- 目标明确、1~2 个文件内可一次改完并验证的低风险局部微调（文案/注释/配置/明显小修）。
- 单纯沉淀长期规范或决策：直接写 .pinni/spec/ 并维护 .pinni/spec/index.md，无需建 Task。
- 只读/计划阶段不写项目状态也不动 Git（调用命令加 --read-only）。

## 什么时候建 Task（钉住目标与验收）
- 独立可交付的新功能、跨模块改造，或修改重要业务规则、公共接口、数据结构与核心算法。
- 需要跨会话/跨设备/换智能体接力，或需要独立验收的工作；小改中途扩大时及时补建 Task。
- 已有未结束 Task 范围覆盖当前需求时复用，否则另建新 Task，不续写已结束任务。

## 中立接力（共享事实，不继承前任惯性）
- 写进 .pinni/ 的记录只留客观事实：目标、范围边界、硬约束、可执行验收标准、改动文件、实跑验证结果、阻塞与下一步；严禁写私密思考、原始聊天、密钥或个人风格偏好。
- 接手任务只认已确认的目标、约束与真实代码现状，不盲从前任智能体的写法、套路或自我结论。
- 独立验收优先用 pinni context <id> --view verify，只对照验收标准与真实代码 diff 下结论。

## 执行与多智能体编排
- 按需用 pinni context、pinni recall "<关键词>"、pinni read "<ref>" 获取上下文；改动使用最新 revision，冲突时刷新核对，不盲目重试。
- 常规任务由主 Agent 直接完成，结束时用 pinni task finish 记录实跑验证结果即可。
- 大型或适合并行拆分的复杂任务，先运行 pinni guide collaboration --text：主 Agent 默认专职全局思考、拆解、接口契约与最终验收，按各子任务难度与风险动态指派同级或次一级模型及思考强度，使用独立干净上下文派发；子 Agent 禁改 .pinni/ 状态、禁止提交推送、禁止递归派发。

## Git 与汇报边界
- 未经用户明确要求绝不主动 push，绝不自行授予自动提交权限（policy）。
- 交付时分开说清：改了什么、实跑了哪些验证及结果、Pinni 状态（或免建 Task）、是否已提交/推送；保留用户无关修改。
`;

export const COLLABORATION_GUIDE = `# Pinni 大型任务多智能体编排指南

## 1. 何时升级为编排模式（Super Agent）
- 常规小中任务默认由主 Agent 直接完成，不要为了拆分而拆分。
- 当用户明确要求，或任务涉及多个可独立拆分模块、文件改动面广且写范围可清晰隔离、并且当前宿主支持原生子代理时，主 Agent 升级为编排模式。
- 禁止升级的场景：未定位根因的疑难排查、强耦合单点修改、当前宿主不支持原生子代理（此时直接单主 Agent 分步推进，禁止用 CLI 另起进程模拟子代理）。

## 2. 角色硬边界
- 主 Agent 默认专职：全局思考、方案拆解、公共接口/类型契约冻结、动态定档派发、逐项集成与最终独立验收，以及统一读写 .pinni/ 与授权后的 Git 操作。
- 原则上主 Agent 不亲自下场写各业务子模块的实现代码（仅两类例外：先落公共接口骨架，或某子任务连续 2 次验收失败后的熔断接管），以保护主会话上下文不被刷爆。
- 子 Agent 硬约束：只改分配到的文件白名单并跑局部自测；严禁读写 .pinni/ 状态、严禁 commit/push、严禁再递归派发；发现越界或接口冲突立刻停手上报。

## 3. 按难度动态选择模型与思考强度（不写死具体模型名）
由主 Agent 根据每个子任务的实际复杂度与风险自主定档：
- 高难度 / 高风险（核心算法、并发锁、事务状态机、复杂跨模块契约、或返工疑难问题）：派发当前宿主下的【同级主力模型 + 高思考强度（High）】。
- 常规功能实现（边界清晰的单模块开发、明确根因的修复、常规集成测试）：派发当前宿主下的【次一级主力代码模型 + 中思考强度（Medium）】。
- 低难度 / 机械辅助（样板代码、按现成接口补单测、文档/注释/配置同步、只读检索）：派发当前宿主下的【次一级或轻量快速模型 + 低思考强度（Low）】。
- 降级说明：若当前宿主不支持单独指定子代理模型或思考参数，沿用宿主默认/继承模型，并将思考深度要求写进派发提示中（Low=按接口直出不过度发散；High=先列边界条件与失败路径再动笔），如实说明一次即可，不卡流程。

## 4. 独立干净上下文与中立派发单
优先使用宿主原生的全新上下文派发能力，不把整段主会话历史灌给子 Agent。派发单只给 6 项客观信息：
1. 工作目标：本次对应 Task 与步骤 ID，要交付什么。
2. 修改范围：允许修改的文件白名单与禁止触碰的区域。
3. 已确认约束：必要接口契约、业务规则与通过 pinni recall/read 摘出的规范。
4. 基线与依赖：当前代码基线 commit、已有未提交改动与外部依赖状态。
5. 验收标准：可执行的检查命令与可观察的正确结果。
6. 交付回执：要求只汇报改了哪些文件、实跑检查输出、未完成项与阻塞，不写套话。

## 5. 并发控制、独立验收与熔断机制
- 每个写入范围只允许一个负责人；同一波次建议最多并行 2~3 个写子代理（受宿主更严限制时从严）。
- 依赖满足即可启动，无需机械强制每轮都做 checkpoint 或升级 Standard Task。
- 子 Agent 交差不等于验收通过：主 Agent 必须核对真实 git diff（检查是否越界）并实跑集成验证；关键交付可另开干净上下文用 pinni context <id> --view verify 做独立评审。
- 熔断机制：同一子任务验收失败时，第 1 次仅给客观失败证据打回并允许提升思考强度/模型档位返工；连续 2 次同类实现错误未解决时立即触发熔断，由主 Agent 接管或重新拆分（环境/权限问题不计入实现失败次数）。
`;

export function guideDocument(topic = "collaboration"): { schemaVersion: 1; topic: string; content: string } {
  if (topic === "collaboration") {
    return { schemaVersion: 1, topic, content: COLLABORATION_GUIDE };
  }
  throw new PinniError("NOT_FOUND", `Unknown guide topic: ${topic}. Available topics: collaboration`);
}

export function platformReport(): JsonObject {
  return {
    schemaVersion: 1,
    platforms: PLATFORMS.map((id) => ({
      id,
      fallback: "shared-entry/manual-context",
      hooks: HOOK_PLATFORMS.includes(id) ? "opt-in-session-start" : "not-installed",
      liveHostVerified: false,
    })),
  };
}

export function hookConfig(platform: string): { path: string; event: string; item: JsonObject } {
  const command = `pinni hook --platform ${platform}`;
  if (platform === "cursor") return { path: ".cursor/hooks.json", event: "sessionStart", item: { command } };
  return {
    path: platform === "claude" ? ".claude/settings.json" : ".codex/hooks.json",
    event: "SessionStart",
    item: { hooks: [{ type: "command", command, timeout: 10 }] },
  };
}

/** 只读：宿主模式未知时也不创建会话、不持久化 native ID；支持 PINNI_CONTEXT_VIEW 或会话预设 view。 */
export function hookOutput(root: string, platform: string, input: unknown): JsonObject {
  const data = object(input);
  const nativeId = typeof data.session_id === "string" ? data.session_id : undefined;
  const session = nativeId ? nativeSession(root, platform, nativeId) : undefined;
  const envView = process.env.PINNI_CONTEXT_VIEW;
  const view: ContextView | undefined = envView ? contextView(envView) : session?.view;
  const content = `${ENTRY}\n${json(context(root, { session, view }))}`;
  if (platform === "cursor") return { additional_context: content };
  return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: content } };
}
