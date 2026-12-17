import { context, json, nativeSession, object, type JsonObject } from "@pinni/core";

export const PLATFORMS = ["claude", "codex", "cursor", "opencode", "kilo", "kiro", "gemini", "antigravity", "devin", "qoder", "codebuddy", "copilot", "droid", "dsh", "pi", "reasonix", "zcode", "trae", "omp", "grok", "kimi", "snow"] as const;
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

export const COLLABORATION_GUIDE = `# 大任务协作指南

能独立完成并验证的常规任务，由主 Agent 直接做。跨模块、风险高或有多条独立交付线时，先确定验收方法，再按依赖拆分。只并行安排能独立验收、写入范围互斥的工作。

## 主 Agent 的职责
主 Agent 默认专职思考、拆解、冻结接口、调度和独立验收。只写必要的共享接口骨架，不同时实现子模块。每个状态机、共享文件和契约只有一个写入者；接口变动先停受影响的工作，由主 Agent 统一协调。子 Agent 用独立干净的上下文，自行实现和自测，不写 .pinni/、不提交或推送、不递归派发。

## 按难度和风险定档
难度与风险 | 模型档位 | 思考强度
高：并发锁、状态机、核心算法 | 同级主力模型 | 高
中：常规模块和集成 | 次一级主力代码模型 | 中
低：样板、机械测试或文档同步 | 次一级或轻量模型 | 低
按实际风险调整，关键测试不因是测试就降档。宿主不支持指定模型或强度时，说明限制，使用允许的能力并缩小任务；不支持派发时由主 Agent 串行完成，不模拟子进程。

## 中立派发单（六要素）
1. 任务 ID、步骤和交付目标。
2. 允许修改的范围、禁止项和唯一写入者。
3. 已冻结的输入、输出、接口与前置依赖。
4. 代码基线、必要参考资料和环境。
5. 可执行的验收标准与需返回的证据。
6. 交接方式、未验证项、阻塞或冲突时的停止条件。

## 验收与熔断
先用 pinni context <id> --view verify 对照目标、代码 diff 和真实测试独立判断，再看实现说明。子 Agent 返回不等于通过。缺陷附复现证据退回原负责人；连续 2 次返工失败，停止派发该项，由主 Agent 接管实现并重新验证。主 Agent 统一记录结果和未验证项，是否提交或推送另按用户授权执行。
`;

export function platformReport(): JsonObject {
  return { schemaVersion: 1, platforms: PLATFORMS.map((id) => ({ id, fallback: "shared-entry/manual-context", hooks: HOOK_PLATFORMS.includes(id) ? "opt-in-session-start" : "not-installed", liveHostVerified: false })) };
}

export function hookConfig(platform: string): { path: string; event: string; item: JsonObject } {
  const command = `pinni hook --platform ${platform}`;
  if (platform === "cursor") return { path: ".cursor/hooks.json", event: "sessionStart", item: { command } };
  return { path: platform === "claude" ? ".claude/settings.json" : ".codex/hooks.json", event: "SessionStart", item: { hooks: [{ type: "command", command, timeout: 10 }] } };
}

/** 只读：宿主模式未知时也不创建会话、不持久化 native ID。 */
export function hookOutput(root: string, platform: string, input: unknown): JsonObject {
  const data = object(input);
  const nativeId = typeof data.session_id === "string" ? data.session_id : undefined;
  const session = nativeId ? nativeSession(root, platform, nativeId) : undefined;
  const content = `${ENTRY}\n${json(context(root, { session }))}`;
  if (platform === "cursor") return { additional_context: content };
  return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: content } };
}
