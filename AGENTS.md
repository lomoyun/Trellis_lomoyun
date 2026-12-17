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
问答、排查、审阅、讨论、单独验证、已授权 Git 操作及低风险小修，直接做。只读或计划阶段不写状态、不动 Git，用 --read-only。
不要求开发前通读规范、开发后总结或维护索引；仅决策或业务约束变化时写入 .pinni/spec/。

## 什么时候建 Task
独立交付、跨模块或重要契约变更、接力或独立验收时建任务。仅复用范围和验收一致的未结束任务。普通任务两次调用：
1. pinni task new "标题" --id <id> --start --brief "目标、范围、验收标准"
2. 验证后 pinni task finish <id> --expect <task.revision> --summary "结果" --check "实跑检查" --changed <路径> --text

预审计划、指定视图或声明归属时分步 new → start。复用已有上下文、revision 与有效证据；冲突后用 task show 核对。列表用 pinni task list --text。
主 Agent 自主判断方案与验证，不强制分阶段、专审或派发。随改随清冗余，不扩大重构。

## 中立接力
pinni context <id> 接手（自动带入相关知识与目录），按需 pinni recall 查原文。独立验收加 --view verify，对照验收与实际 diff。
只记目标、硬约束、改动、已尝试实测（--tried）、阻塞和未验证项；未锁定前任思路非硬约束。不写私密思考、聊天、偏好或密钥。
复杂协作看 pinni guide collaboration --text。子 Agent 禁改 .pinni/、禁提交推送、禁止递归派发。
保留用户修改，仅按授权提交，不自授自动提交，未经要求不主动 push。分开报告验证、状态、提交和推送。
<!-- PINNI:END -->
