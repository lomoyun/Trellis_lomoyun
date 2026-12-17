---
schemaVersion: 1
id: readme-origin-upstream-review
title: 说明 Trellis 来源并核实主分支同步
creator: lomoyun
owner: lomoyun
status: done
createdAt: 2026-09-11T09:01:58.194Z
updatedAt: 2026-09-11T09:03:57.125Z
---
# 说明 Trellis 来源并核实主分支同步

目标：在 tll-lite 的 README 明确个人从 Trellis 拉取源码后独立简化维护的来源，同时同步检查 upstream/main 与本仓库 main，并说明上游改动。

范围：README 来源和分支说明、本 Task 记录、必要的 main 同步。保持 tll-lite 产品代码及已有改动不变，不把上游完整实现合入精简分支。

验收：README 明确源码来源、个人独立简化、版权/历史出处及分支用途；刷新后确认本地 main、origin/main 与 upstream/main 一致；相对原始基线 88f48344 的上游4项修复以实际提交 diff 为依据说明；检查文本和范围，真实记录未运行的测试。

当前检查：三者均为 6d2008d4d3a53478b4ec328bcb559848991024a2，无新增提交可合并，不人为创建空 merge。README 与任务记录作为本次本地修改交付，提交/推送另按用户授权执行。

<!-- tll:plan -->
# Plan

- S1：补充 README，核对上游提交及分支一致性，验证文档范围并记录验收结果。
