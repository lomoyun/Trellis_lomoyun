---
schemaVersion: 1
id: pinni-fusion-stable
title: Pinni Fusion 稳定版：Quick 正文与盲审核验线索
creator: lomoyun
owner: lomoyun
status: done
createdAt: 2026-12-17T10:12:25.350Z
updatedAt: 2026-12-17T10:25:23.553Z
---
在 Fusion 封版范围内，防止 Quick 创建或更新时误切 PRD，按视图选择会话证据。验收：非法写入无副作用；Standard 完整往返；verify 保留最近可见线索与原事件引用，隔离前任结论；兼容历史、预算及两次调用。同步文档，串行运行 check、smoke:pack、diff 检查及独立临时项目实测。不提交、推送、合并或发布。
<!-- pinni:plan -->
- [ ] S1: 实现并验证
