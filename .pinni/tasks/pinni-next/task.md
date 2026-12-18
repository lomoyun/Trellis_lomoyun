---
schemaVersion: 1
id: pinni-next
title: Pinni Next 收口
creator: lomoyun
owner: lomoyun
status: done
createdAt: 2026-12-17T09:58:50.036Z
updatedAt: 2026-12-17T10:11:58.316Z
---
以 fusion 封版为底子收口。
## 目标
- PRD 写出 .pinni/spec 路径即在接手时带入；其余有效知识只提示数量。
- 删除 --spec、--clear-specs、TaskMeta.specs。
- 移植 verify 现场 Git 改动摘要、task cancel、task archive 和归档后换绑。
- README 加零调用习惯写法。
## 不做
自动关键词匹配、知识目录、锁进程探测、list --active。
## 验收标准
- pnpm check、pnpm smoke:pack、git diff --check 串行通过；ENTRY <= 1800 字节且不含 index.md、--spec、--tried。
- 300 篇无关规范时上下文 <= 3 KB 且交接完整；只有 tried 的记录不冲掉验收证据。
- 独立临时项目验证：两次调用闭环、PRD 点名带入与缺失提示、verify 发现漏报改动、取消归档后换绑。
- 本地提交，不推送；不改动其他 worktree。
<!-- pinni:plan -->
- [ ] S1: 实现并验证
