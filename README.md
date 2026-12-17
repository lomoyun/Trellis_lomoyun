# Pinni · 小图钉

> **简单的事直接做，重要的事钉下来，独立的事按难度派发，关键的结果单独验。**

Pinni 是我从 [Trellis](https://github.com/mindfold-ai/trellis) 拉取源码后，经历 `tll-lite` 再进一步重构简化、独立维护的轻量级 AI 编程协作工具（纯 TypeScript / Node.js 20+，零 Python，不新增第三方依赖，仅 `yaml` + `commander`）。

原版基线、许可证与版权保留在 [UPSTREAM.md](UPSTREAM.md)、[LICENSE](LICENSE)、[COPYRIGHT](COPYRIGHT)。

---

## 核心特性

1. **精简中文入口，全工具说人话**：`AGENTS.md` 受管块控制在 ~2.1 KiB 内，不写死任何具体模型名，明确“先讲结论、再给依据、不堆套话”。
2. **简单任务零流程负担**：只读查读、跑测试/构建、明确要求的 Git 操作、1~2 文件一次闭环的小微修改、以及纯沉淀规范都**免建 Task**；只有重要功能、跨模块/改契约、跨会话交接或需独立验收时才建 Task。
3. **中立接力与独立验收（`--view verify`）**：
   - `pinni context <id>`（默认 `execute` 视图）剥离前任 `platform/agent` 身份；
   - `pinni context <id> --view verify` 代码级剔除 `Plan` 实现步骤和前任自由叙述 `summary`，只提供 `meta + PRD`（目标/边界/硬约束/验收标准）和客观核查线索；
   - 按会话分别提取最新状态事件与最新含 `evidence` 的验证事件，避免 `done` 事件冲掉先前的验证证据。
4. **本地零依赖知识检索（`recall` / `read`）**：扫描 `.pinni/spec/`、`.pinni/project.md`、根 `README*`、`docs/`、`doc/`，支持中英文词法与 CJK 2-gram、章节行号、内容哈希过期检测（`stale`）和 `superseded_by` 废弃规范追踪；`.pinni/spec/index.md` 存在时才按需注入上下文。
5. **按需大任务多智能体编排（`pinni guide collaboration`）**：内置于 CLI（不向每个业务仓库复制协议文件）。主 Agent 默认专职思考、拆解、接口骨架与独立验收，按子任务难度动态指派**同级主力模型或次一级代码模型 + 低/中/高思考强度**，支持 2 次同类失败熔断接管。
6. **低摩擦 CLI 与安全底线**：
   - `pinni task start <id> --expect <rev>` 未传 `--session` 时自动新建隔离会话；后续同任务操作在仅有唯一绑定会话时自动续用（多窗口冲突立即报 `SESSION_AMBIGUOUS` 拦截）；
   - `checkpoint` / `handoff` / `task finish` 支持 `--check` / `--unverified` / `--blocker` / `--next` / `--changed` 直接传参（免手写 JSON，同时保留 `--input`）；
   - 默认输出确定性 `schemaVersion: 1` JSON，加 `--text` 输出简洁中文文本；
   - `pinni init / update` 默认自动在项目根目录 `.gitignore` 维护 `# >>> PINNI:START/END <<<` 受管块（忽略 `.pinni/.local/`，不覆盖用户原有规则），同时保留 `.pinni/.gitignore` 双保险。

---

## 快速开始

需要 Node.js ≥ 20、Git（开发安装需要 pnpm 10）。

```powershell
pnpm install
pnpm build
pnpm pinni --help

# 在目标项目初始化（默认生成 6 个共享文件，含根目录 .gitignore 受管块）
node packages/cli/bin/pinni.js --root E:/your/project init -u lomoyun --platforms codex

# 检查项目状态与 Git 忽略是否生效
pinni status --text
```

### 日常任务流（极简 3 步）

```powershell
# 1. 新建任务（默认 quick 单文件 .pinni/tasks/<id>/task.md）
pinni task new "实现登录校验" --id login

# 2. 启动任务（未传 --session 时自动创建全新隔离会话并绑定到 login）
pinni task start login --expect <revision>

# 3. 记录验证并结束（免手抄 --session、免手写 JSON 文件）
pinni task finish login --expect <revision> \
  --summary "完成登录校验与单测" \
  --check "pnpm test: 18 passed" \
  --unverified "未测生产网关"
```

### 上下文视图、知识检索与编排指南

```powershell
pinni context login --text                   # 默认中立执行视图
pinni context login --view verify --text     # 独立验收视图（隐去 Plan 与前任过程叙述）
pinni context login --view full              # 人工审计视图

pinni recall "回调 幂等" --text              # 检索本地项目知识
pinni read "<ref>" --text                    # 展开指定引用并检查是否过期

pinni guide collaboration --text             # 按需查看大型任务多智能体编排指南
pinni session list --text                    # 查看本机会话与绑定任务
```

### 自动提交授权（默认关闭，绝不自动 push）

```powershell
pinni --session <uuid> policy grant --scope records --duration session --ack allow-local-commits
pinni policy show
pinni policy revoke
```

---

## 旧项目迁移（独立维护脚本）

产品运行时不再内置历史迁移代码。需要将个人旧 `.tll/` 或 `.trellis/` 项目升级到 `.pinni/` 时，手动运行独立维护脚本：

```powershell
node scripts/migrate-to-pinni.mjs E:/your/project --dry-run
node scripts/migrate-to-pinni.mjs E:/your/project --apply -u lomoyun
```

---

## 开发与验证

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm smoke:pack
```
