# Pinni 架构硬约束

## 模块与安全边界
- `packages/core` 仅放纯 TypeScript/Node 领域逻辑，禁止子进程、终端、网络或 CLI 解析。
- `packages/cli/src/git.ts` 固定启用 `--literal-pathspecs`，禁传 `:(exclude)` 等 pathspec 魔法。
- `context --view verify` 禁暴露原始 `evidence` 任意键名，防历史命令键名泄漏。
- 构建与验证串行执行，禁并发 `pnpm build`（防双包清 `dist/` 竞态）。
