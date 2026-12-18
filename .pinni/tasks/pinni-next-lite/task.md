---
schemaVersion: 1
id: pinni-next-lite
title: Pinni Next Lite 轻量化与历史追溯
creator: lomoyun
owner: lomoyun
status: done
createdAt: 2026-12-17T10:47:05.764Z
updatedAt: 2026-12-17T11:08:51.534Z
---
## 目标
以 Next 6decc9f5 为基线，定向移植 Fusion 的 Quick 正文和独立验收保护，保持普通任务两次调用。
## 范围
统一 PRD 规则声明，兼容历史绑定，移除默认知识扫描；仅显式基线触发现场 Git 核验，纳入统一预算；归档任务按原 ID 只读追溯。同步文档和入口。
## 验收标准
- 校验失败无任务、绑定或 Trace 写入；按会话保留核验线索及原始证据。
- 0、50、300 篇无关规范下上下文一致且不遍历；Hook 只读且隔离盲审。
- 串行通过 pnpm check、pnpm smoke:pack、git diff --check；独立临时项目验证两次调用、六文件初始化、ENTRY ≤ 1800 字节、4096 / 16384 字节预算和历史兼容。
- 仅在独立工作树交付，验收后冻结功能，不提交、不推送、不合并、不发布。
<!-- pinni:plan -->
- [ ] S1: 实现并验证
