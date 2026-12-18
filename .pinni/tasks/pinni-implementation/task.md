---
schemaVersion: 1
id: pinni-implementation
title: Pinni 最终融合实施
creator: lomoyun
owner: lomoyun
status: done
createdAt: 2026-12-14T10:21:06.346Z
updatedAt: 2026-12-14T10:40:57.230Z
---
# Pinni（小图钉）

目标：在 tll-lite@560e2840 独立工作树交付 Pinni。
范围：私有包、任务与会话、验收视图、检索、模板、CLI、外置迁移和本仓库自举。不新增依赖，不发布。
验收：lint、typecheck、test、smoke:pack 通过；迁移保留 11 个历史任务与证据；隔离多窗口，验证 git 忽略规则。
参考：Pinni 最终融合实施方案（8d489797-a9b4-49f0-adb4-37b01affeb4a）。

<!-- pinni:plan -->
- [x] S1: 切换命名空间，落实任务、会话、Trace 和检索契约。
- [x] S2: 接入命令、协作指南、模板和 Git 保护。
- [x] S3: 外置迁移，验证打包和历史记录。
