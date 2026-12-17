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
<!-- PINNI:END -->
