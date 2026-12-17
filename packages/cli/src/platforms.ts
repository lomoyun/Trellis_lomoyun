import { context, json, nativeSession, object, type JsonObject } from "@pinni/core";

export const PLATFORMS = ["claude", "codex", "cursor", "opencode", "kilo", "kiro", "gemini", "antigravity", "devin", "qoder", "codebuddy", "copilot", "droid", "dsh", "pi", "reasonix", "zcode", "trae", "omp", "grok", "kimi", "snow"] as const;
export const HOOK_PLATFORMS = ["claude", "codex", "cursor"];

export const ENTRY = `# Pinni 协作约定

默认用简明中文，跟随用户语言。先说结果，再说依据和下一步。

## 什么时候不用 Pinni
问答、排查、审阅、讨论、单独验证或已授权 Git 操作，及可一次改完并验证的低风险小修，直接做。只读或计划阶段不写状态、不动 Git，用 --read-only。代码看不出的业务规则与关键决策按需写入 .pinni/spec/；PRD 写出其路径，接手时自动带入。

## 什么时候建 Task
独立交付、跨模块或重要契约变更、接力或独立验收时建任务。仅复用范围和验收一致的未结束任务。普通任务两次调用：
1. pinni task new "标题" --id <id> --start --brief "目标、范围、验收标准"
2. 实施并验证后，pinni task finish <id> --expect <task.revision> --summary "结果" --check "实跑检查及结果" --changed <路径> --text

预审计划、指定视图或声明代码归属时分步 new → start。复用已有上下文、创建或更新返回的 revision 和仍有效的验证证据；手改文档或冲突后用 task show 核对。列表用 pinni task list --text。
主 Agent 按风险验证，不默认专审、全测或派发。随改随清本次冗余，不扩大重构。

## 中立接力
用 pinni context <id> 接手，next 仅供参考；独立验收加 --view verify，对照验收标准与实际 diff。只记目标、约束、改动、实测结果、阻塞和待办，不写私密思考、原始聊天、个人偏好或密钥。
复杂协作按需看 pinni guide collaboration --text。子 Agent 禁改 .pinni/、禁止提交推送、禁止递归派发。
保留用户修改，仅按授权提交，不自行授予自动提交权限，未经明确要求不主动 push。分开报告验证、任务状态、提交和推送。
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
