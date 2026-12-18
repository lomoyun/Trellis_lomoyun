---
schemaVersion: 1
id: migration-init-gitignore
title: 修复迁移后 gitignore 导致 init 冲突
creator: lomoyun
owner: lomoyun
status: done
createdAt: 2026-09-14T09:09:08.195Z
updatedAt: 2026-09-14T09:16:20.085Z
---
# 修复迁移后 gitignore 导致 init 冲突

目标：旧 Trellis 迁移保留的 .tll/.gitignore 能通过 TLL init，原有忽略规则不被默认模板替换。

范围：CLI 模板规划、必要回归与打包验证、相关契约说明；构建本机已链接的 CLI 后，预览并完成用户正在进行的 E:/projects/ai_platform 初始化，保留该项目已有规则和迁移记录。保留 TLL 仓库既有 README 改动及其他项目业务改动，不提交或推送，不改全局配置/依赖/持久化 schema。

验收：无 manifest 的迁移旧规则及已有初始化后的自定义规则均保留；dry-run 不写入，重复 init/update 幂等；真正的 AGENTS 受管块冲突仍被拒绝；顺序 lint/typecheck/test/smoke:pack 通过；真实目标 init 成功且 .gitignore/既有任务附件保持，Git 忽略 .local；主 Agent 记录实际证据并 finish。

<!-- tll:plan -->
# Plan

- S1：修复 gitignore 模板误判并补充回归和说明，完成软件验证及目标项目初始化检查，记录验收后结束 Task。
