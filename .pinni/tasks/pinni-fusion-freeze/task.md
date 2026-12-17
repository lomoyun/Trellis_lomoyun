---
schemaVersion: 1
id: pinni-fusion-freeze
title: Pinni Fusion 功能封版
creator: lomoyun
owner: lomoyun
status: done
createdAt: 2026-12-17T07:45:33.609Z
updatedAt: 2026-12-17T08:04:46.363Z
---
在 Fusion 现有链路实现可选 spec 绑定、确定性上下文与 tried 交接；保持盲审隔离、六文件初始化、16 KiB 和普通两次调用。验收：核心、CLI、Hook、跨会话和独立项目实测，安全更新入口，串行通过 check、smoke:pack 与 diff 检查。不提交、推送、合并或发布。
<!-- pinni:plan -->
- [x] S1: 核对 Fusion 工作树、上游调用及风险，在原有创建和更新事务中接入可选绑定，保留 schemaVersion 1。
- [x] S2: 共用确定性上下文装配，补充 tried 交接、独立验收投影与核心、CLI、只读 Hook、跨会话测试。
- [x] S3: pnpm build，预览并更新本仓受管入口，复查 update --dry-run。
- [x] S4: 串行验证 pnpm check、pnpm smoke:pack、git diff --check。
- [x] S5: 在独立临时项目核对普通任务、知识绑定接力、盲审和 50 篇无关文档。
- [x] S6: 同步 README、契约与封版验证记录；只在 Fusion 工作树封版。
