---
schemaVersion: 1
id: pinni-fusion-lightweight
title: Pinni Fusion 轻量化优化
creator: lomoyun
owner: lomoyun
status: done
createdAt: 2026-12-15T06:56:03.289Z
updatedAt: 2026-12-15T07:11:42.478Z
---
目标：降低常规开发的管理调用、重复输入和常驻上下文开销。仅改 lomoyun/pinni-fusion 现有工作区；保留历史、用户改动、Trace、只读与 Git 授权边界，不增加依赖、配置、索引、服务或持久化字段，不提交、推送或合并。
## 验收标准
- 小修零管理调用；普通任务通过 task new --start --brief 或 --prd 与 task finish 两次完成。中文多行、文件计划、Quick/Standard 正确；原分步流程和 JSON 不变。
- 单锁单事务创建、绑定和宿主映射；拒绝空正文、冲突、重复 ID、损坏或未结束绑定。恢复不覆盖后续编辑；过期版本被拒；不继承代码归属。
- 常规回执 ≤1024 字节，受管正文 ≤1800 字节。保留 6 个共享文件、外部规则与 Hook，按需加载协作指南。
- 保留 152 项回归覆盖，安装包验证新旧流程、检索和独立验收；11 个历史任务最近 58 条、全部 64 条检查可追溯。对比调用次数和 UTF-8 字节。

<!-- pinni:plan -->
- S1 核对基线与上游影响，复用任务构造和绑定逻辑，接入快捷参数、精简回执与测试。
- S2 更新受管规则、README、契约和安装包验证。
- S3 依次运行 pnpm build、lint、typecheck、test、smoke:pack；使用 Fusion CLI 验证模板、三视图、历史审计和闭环。
