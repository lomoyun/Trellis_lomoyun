---
schemaVersion: 1
id: pinni-fusion-evolution
title: Pinni Fusion 知识检索与引用恢复
creator: lomoyun
owner: lomoyun
status: done
createdAt: 2026-12-15T05:48:34.148Z
updatedAt: 2026-12-15T06:00:12.382Z
---
目标：在 lomoyun/pinni-fusion 上改进知识检索、引用失效恢复及诊断。以 Fusion 为唯一基线，仅参考 Final；不改会话、事务、盲审、Git 授权，不新增依赖、索引、服务或配置，不提交、推送或合并。
## 验收标准
- 英文标识符按词与分隔符匹配，复合词优先；中文、标题、长章节和长行定位以及旧整文档引用兼容。
- recall / read 共用后继追踪。有效与过期引用可见废弃状态和后继，missing 不推测，过期不返正文。跨范围最多三跳，循环和坏目标不误指；非法关联保留原文并告警，危险路径拒绝。
- 正文最多 300 篇、单篇 256 KiB，每篇最多两节，默认预算 3000 / 4000 字符。仅按需分块补查前 30 行，复用同一目标，不计入扫描和排序。
- 同步中文提示、迁移路径、契约和示例；通过五项验证、安装包检索恢复和任务闭环；11 个历史任务的最近 58 条、全部 64 条检查可审计，实测仓库状态、更新预览及三视图。

<!-- pinni:plan -->
- S1 对照 Fusion 与 Final 当前工作区，完成上游分析，保留既有改动。
- S2 实现标识符边界、后继头部查询和引用恢复，更新 CLI、文档与回归用例。
- S3 依次执行 build、lint、typecheck、test、smoke:pack，使用本仓库 CLI 核验检索与历史证据。
