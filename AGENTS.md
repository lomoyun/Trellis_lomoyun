# Pinni development

This repository implements Pinni on the Lite fork. See docs/contracts.md.
Use one main agent by default. No prescribed thinking method, workflow phases,
raw-chat retrieval, subprocess workers or public publishing.

- Core owns task/storage/context/knowledge contracts; CLI owns args/templates/Git.
- Read docs/contracts.md before changing persistence or integration contracts.
- Retain unknown task metadata and all user attachments during migration.
- Use relative POSIX paths and LF-normalized content revisions.
- Never overwrite user edits silently. Mutations use atomic writes and a lock.
- Read-only/native plan mode must have no persistence or Git side effects.
- Run pnpm lint, pnpm typecheck, pnpm test and the packed CLI smoke test.
- Distinguish test evidence, live-host acceptance, task done, commit and push.
- Preserve LICENSE, COPYRIGHT and upstream commit provenance.

Use the shared Task / PRD / Plan / per-session Trace model for project history.
Record decisions and verification outcomes, not private reasoning or raw chats.

<!-- PINNI:START -->
# Pinni 协作约定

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
<!-- PINNI:END -->
