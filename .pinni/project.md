# Pinni（小图钉）

轻量级 AI 编程协作工具：用纯 TypeScript 保留项目知识、Task / PRD / Plan、每会话 Trace、中立上下文视图与受控交接。

- Core：`packages/core/src`（任务存储、Trace 证据提取、会话解析、execute/verify/full 上下文视图、零依赖知识检索 `knowledge.ts`、原子事务与恢复）
- CLI：`packages/cli/src`（命令面、根目录 `.gitignore` 与入口模板管理、内置多智能体编排指南、显式授权本机自动提交）
- 维护脚本：`scripts/migrate-to-pinni.mjs`（独立迁旧 `.tll/` 或 `.trellis/` 项目，不打包进产品 CLI）
- 关键文档：`README.md`、`docs/contracts.md`、`docs/platforms.md`

验证命令：`pnpm check`（含 lint / typecheck / test），随后运行 `pnpm smoke:pack`（避免并发跑两个构建）。本地调用：`pnpm pinni --help`。
