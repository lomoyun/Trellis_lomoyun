---
schemaVersion: 1
id: pinni-fusion
title: Pinni Fusion 最终融合
creator: lomoyun
owner: lomoyun
status: done
createdAt: 2026-12-15T02:30:30.861Z
updatedAt: 2026-12-15T02:54:31.048Z
---
在独立工作树融合 pinni-impl 与 pinni，保留已有事务、并发控制、Git 授权与历史记录。范围：会话与状态、三种上下文视图、知识检索、模板更新、CLI 与迁移、契约和打包验收。
验收：损坏记录可诊断而写入严格；verify 不注入计划、交接或自报结论；11 个历史任务的 58 条检查可审计；长文定位和引用失效可验证；模板更新幂等，迁移冲突无部分写入；build、lint、typecheck、test、smoke:pack 及本仓库自举通过。无新依赖，不提交、推送或合并。
<!-- pinni:plan -->
- S1 同步完整工作区并建立独立基线。
- S2 实现诊断、盲审、检索、模板及迁移；同步 CLI 和文档。
- S3 运行五项验证与自举检查，对照历史数据和原工作区。