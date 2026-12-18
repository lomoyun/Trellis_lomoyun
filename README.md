# Pinni（小图钉）

轻量级 AI 协作上下文与任务记录工具。只管信息传递，不管模型怎么思考：

> 让 Agent 知道它应该知道的事情。
> 让 Agent 不必重复做已经做过的事情。
> 让 Agent 自由发挥它原本具有的能力。

- **简单工作零存在感**：问答、排查、审阅、单独验证和低风险小修直接做，不建任务。
- **普通任务两次调用**：`task new --start --brief` 开工 → `task finish` 收尾，不强制分阶段或写额外报告。
- **跨窗口接力与独立验收**：一次 `pinni context <id>` 拿到目标、相关业务规则和客观进展；加 `--view verify` 隐藏前任叙述与自报检查，需要现场 Git 改动时再指定 `--base`。
- **零重型依赖**：纯 TypeScript / Node.js 20+，零 Python、零常驻进程、零聊天库扫描。

Pinni 是从 [Trellis](https://github.com/mindfold-ai/trellis) 独立演进的轻量化版本，上游来源与授权见 [UPSTREAM.md](UPSTREAM.md)、[LICENSE](LICENSE) 和 [COPYRIGHT](COPYRIGHT)。

---

## 三类记忆与目录结构

```text
.pinni/
  config.yaml                    # 项目配置（默认 16 KiB 预算，autoCommit: off）
  project.md                     # 【项目记忆】项目背景、验证命令与全局硬约束
  spec/                          # 【项目记忆】按需记录的业务规则与关键决策（无需维护索引）
  tasks/<id>/
    task.md                      # 【任务记忆】目标、范围、验收标准与计划（Quick 单文件）
    trace/<session>.jsonl        # 【历史记忆】改动文件、已试方案、验证证据与快照（每会话一文件）
  workspace/<actor>/<session>/   # handoff 交接文档
  .local/                        # Git 忽略：本机用户、会话绑定、提交授权、恢复日志
```

- **项目记忆**（`project.md`、`spec/*.md`）：长期有效的背景、口径与硬约束；不在初始化时强制建 `spec/`，不要求维护 `index.md`。
- **任务记忆**（`tasks/<id>/`）：一个 Task 对应一个可独立验收交付的目标；需要拆文件时可用 `pinni task expand` 转为 `task.json` + `prd.md` + `plan.md`。
- **历史记忆**（`trace/*.jsonl`）：只记客观事实与验证证据，不记私密思考过程。

---

## 快速上手

环境要求：Node.js 20+、Git、pnpm 10。

```powershell
pnpm install
pnpm build

# 在目标项目初始化（默认生成 6 个共享文件，自动维护根 .gitignore）
node packages/cli/bin/pinni.js --root E:/your/project init -u lomoyun --platforms codex
node packages/cli/bin/pinni.js --root E:/your/project status --text
```

下文用 `pinni` 代指上述命令（本仓库内可用 `pnpm pinni`）。如果目标项目已有 `.trellis/` 或 `.tll/`，请直接看[从 Trellis / TLL 迁移](#从-trellis--tll-迁移)，不要在旧目录旁重复 `init`。

### 初始化会生成什么

默认写入 **6 个共享文件**：`AGENTS.md`（仅维护 `<!-- PINNI:START/END -->` 区块，保留块外自定义内容）、根 `.gitignore`（仅维护 `# >>> PINNI:START/END <<<` 区块，可用 `--no-root-gitignore` 退出）以及 `.pinni/` 下的 `config.yaml`、`project.md`、`.gitignore`、`.pinni-templates.json`。

- 用户名保存在 `.pinni/.local/user.json`（Git 忽略，不改 Git 配置）；首次不传 `-u` 时回退读取 `git config user.name`。
- 初始化**不自动创建会话**、**不安装 Hook**、**不授权自动提交**。
- 升级模板前先用 `pinni update --dry-run` 预览变更与冲突。

---

## 日常使用

### 1. 普通独立任务（两次调用闭环）

```powershell
# 第一步：建任务并绑定当前会话（返回精简回执，不回显长正文）
$task = pinni task new "修复分页异常" --id pagination --start `
  --brief "切换筛选后重置到第一页。验收：切筛选回到第一页，原有翻页正常。" |
  ConvertFrom-Json

# 第二步：完成修改并实际验证后收尾
pinni task finish pagination --expect $task.task.revision `
  --summary "修复筛选后分页位置异常" `
  --check "pnpm test: 通过" `
  --changed src/pagination.ts --text
```

> 需要先审计划、指定视图或声明代码归属时，可分步执行：`pinni task new` → `pinni task start <id> --expect <rev> [--view verify] [--files <path>]`。

Quick 正文要展示独立成行的计划分隔符（`<!-- pinni:plan -->` 或 `<!-- tll:plan -->`）时，新建任务用 `--standard`。已有 Quick 任务先用 `pinni task expand <id> --expect <rev>` 展开，再用返回的新版本执行 `task update --prd`。

### 2. 中途记录、事实交接与清理

```powershell
# 中途记录实测结果或已试但未达标的方案（--tried 记录客观事实，避免后任重踩坑）
pinni checkpoint login --expect $rev --type verify --summary "压测记录" `
  --tried "缓存方案：耗时从 8s 降至 7.5s，未达 2s 目标" `
  --check "pnpm test: 通过" --changed src/login.ts --text

# 跨窗口交接（--next 仅标为「前任建议下一步（非硬约束）」）
pinni handoff login --expect $rev --summary "核心接口已通" `
  --tried "缓存方案：7.5s 未达标" --unverified "生产环境" --next "评估预计算索引" --text

# 取消不再需要的任务 / 归档已结束任务（原字节移入 .pinni/tasks/archive/）
pinni task cancel old-task --expect $rev --reason "需求撤销"
pinni task archive pagination
```

归档后，`task list` 默认隐藏该任务，`task list --archive` 可列出。仍可用原 ID 执行 `pinni task show pagination` 或 `pinni context pagination --view full` 追溯历史。归档任务只读，原窗口可以直接开新任务。

### 常用命令速查

| 场景 | 命令 |
| --- | --- |
| 检查项目状态 | `pinni status --text` |
| 查看任务列表（可选含归档） | `pinni task list [--archive] --text` |
| 一步开工 | `pinni task new "标题" --id <id> --start --brief "..."` |
| 接手上下文 | `pinni context <id> --text` |
| 独立盲审验收 | `pinni context <id> --view verify --text` |
| 对照实际 Git 改动 | `pinni context <id> --view verify --base <commit> --text` |
| 检索项目知识 | `pinni recall "关键词" --scope all --text` |
| 读取引用原文 | `pinni read "<ref>" --text` |
| 大任务协作指南 | `pinni guide collaboration --text` |
| 收尾完成 | `pinni task finish <id> --expect <rev> --summary "..." --check "..."` |

> `--check`、`--tried`、`--changed`、`--unverified`、`--blocker`、`--next`、`--files` 与 `context --spec` 每次传一个值，多项请重复参数名。

---

## 项目知识与独立验收

### 1. 让接手人直接看到必要规则（零索引、无新参数）

把代码看不出的业务规则和关键决策写进 `.pinni/spec/` 下的 Markdown 文件。在 PRD 中**每条规则单独写一行**，例如：

```markdown
## 目标
重构换热面积计算，保留历史计算结果兼容性。

## 硬约束
规则：.pinni/spec/计算兼容性.md
规则：.pinni/spec/车辆项目/历史 数据口径.md

## 验收标准
- 历史样本计算结果保持兼容。
- 零值和单位完整保留。
```

可用 `--prd <文件>` 读取上述正文，短任务也能直接用 `--brief`：

```powershell
$calc = pinni task new "重构计算模块" --id calc --start `
  --brief "重构换热面积计算。验收：历史样本保持兼容。`n规则：.pinni/spec/计算兼容性.md" |
  ConvertFrom-Json
```

- `- 规则: 路径` 也有效。普通提及（如“本次不再使用 .pinni/spec/old-export.md 中的旧规则”）、围栏代码和末尾历史完成报告不建立依赖。缺失或不安全的声明会在创建、更新及读取时提示，任务照常保存。
- 三个视图与已映射的只读 Hook 都按 PRD 声明、历史 Fusion 绑定、临时 `context --spec` 的顺序加载，重复路径只取首次。已有 `project.md` 和可选 `spec/index.md` 仍会读取。普通上下文不扫描或统计其他规范，需要探索时用 `pinni recall`。
- **从 Next 升级**：旧式路径提及不再自动加载，检测到后只提示一次，不改写任务。可补写 `规则：`，也可用 `pinni context calc --spec .pinni/spec/units.md` 临时加载。归档任务用临时方式。

### 2. 按需检索与废弃追踪

```powershell
$hits = pinni recall "并发写入" --scope all --limit 5 | ConvertFrom-Json
if ($hits.results.Count) { pinni read $hits.results[0].ref --text }
```

- `scope` 支持 `spec`（`project.md` 与 `.pinni/spec/**/*.md`）、`docs`（根 `README*.md`、`doc/`、`docs/`）与 `all`。
- 引用格式 `path:start-end#xxxxxxxx` 按行内容校验；文件变动或失效时返回 `stale: true`，不输出错位正文。
- 旧文档在前 30 行写 `status: superseded` 与 `superseded_by: <新路径>` 时自动降权，并在 `recall` / `read` 时跨范围追踪后继文档（最多 3 跳）。

### 3. 三种视图与独立盲审

| 视图 | 适用场景 | 可见内容 |
| --- | --- | --- |
| `execute`（默认） | 接手继续开发 | 任务与 Plan、PRD 点名的规范、各会话最近状态、证据摘要、最近已试方案（`--tried`）、交接与前任建议（非硬约束）；事件身份仅显示人员。 |
| `verify` | 独立盲审验收 | 任务元数据、验收正文、规则、版本，以及每个会话最近的非交接状态和最近一条有效核验线索（申报文件、阻塞、未验证项）。不展示 Plan、交接、已试方案、前任叙述、事件身份、下一步或自报检查。 |
| `full` | 完整审计 | 全部事件、完整身份、申报检查与原始证据。 |

```powershell
pinni context calc --view verify                    # 只读任务和证据，不查询 Git
pinni context calc --view verify --base abc123      # 换成实际比较基线，检查前任漏报的改动
```

每条线索保留当时的版本和基线；历史阻塞是否仍存在，需要独立核对。CLI 不从 Trace 推断任务起点。`--base` 比较指定提交与当前工作区，列出最多 50 个已跟踪及未跟踪文件，排除 `.pinni/`。同时传 `--no-git-diff` 时不查询；基线不可用会警告。

默认预算为 **16 KiB**（紧凑 JSON 的 UTF-8 字节数）。任务文档、项目说明、指定规则、可选索引和 Trace 优先于 Git 摘要。正文放不下时保留引用，整段省略；Git 按完整文件项裁减。可用 `--budget 32768` 提高预算。

---

## 项目专属习惯（零调用生效）

希望 Agent 每次开发都自动遵守的团队习惯（如 Git 提交格式、提交前清理、编码红线），**无需新增命令或后台进程**——直接写在 `AGENTS.md` 中 `<!-- PINNI:START --> ... <!-- PINNI:END -->` 受管块**外部**即可，日常 0 调用小修也会生效，且 `pinni update` 不会覆盖：

```markdown
## 本项目开发与提交习惯
- Commit 标题使用中文简短描述，格式：`feat(模块): 说明` / `fix(模块): 说明`。
- 提交前先运行格式化与静态检查，清理未用导入。
- 只在本次改动文件内顺手清理；跨模块重构先给清单，确认后再改。
```

确定性检查交给脚本、Git hooks（`pre-commit` / `commit-msg`）或 CI；个人长期偏好和 Agent 调度由宿主管理。

---

## 宿主集成与自动提交（均默认关闭）

- **只读 Hook**：默认不安装；传 `--hooks` 可为 Codex、Claude 或 Cursor 注册 `SessionStart` 入口（需宿主批准且 PATH 上有 `pinni`），详见 [docs/platforms.md](docs/platforms.md)。
- **原生 plan / goal**：只读/计划阶段可用 `--read-only` 或 `PINNI_READ_ONLY=1` 阻止写入；确认计划后再导入 Pinni。
- **自动提交**：默认 `off`，且共享配置不能授权；仅在用户显式执行 `pinni --session <uuid> policy grant --scope records|task --duration session|task|repo-user --ack allow-local-commits` 后生效，`pinni policy revoke` 随时撤销。产品**没有自动 push 功能**。

---

## 从 Trellis / TLL 迁移

迁移脚本仅保留在本源码仓库中（不随 CLI 分发），同时支持从完整版 **Trellis**（`.trellis/`）或 **TLL**（`.tll/`）迁移到 `.pinni/`。

### 迁移前准备
1. 停止目标项目中所有正在运行的旧 Trellis / TLL 写入进程。
2. 建议先在目标项目确认 `git status` 干净或保留备份分支。

### 一键执行（先预览，再应用）

在本仓库根目录执行（脚本会自动检测并在需要时运行 `pnpm build`）：

```powershell
# 1. 只读预览：不改目标项目任何文件，列出将移动和更新的清单
pnpm migrate E:/your/project

# 2. 确认无误后执行迁移（可选加 --user 顺手登记本机用户名，完成后自动跑 pinni status 校验）
pnpm migrate E:/your/project --apply --user lomoyun
```

Windows PowerShell 也可直接调用脚本入口：

```powershell
.\scripts\migrate-from-trellis.ps1 E:\your\project
.\scripts\migrate-from-trellis.ps1 E:\your\project --apply --user lomoyun
```

> 如需机器可读 JSON 输出，可加 `--json` 或直接调用底层引擎 `node scripts/migrate-to-pinni.mjs <repo> [--dry-run | --apply]`。

### 脚本会自动做什么
- **安全前置校验**：确认只存在一个 `.trellis/` 或 `.tll/` 且 `.pinni/` 不存在；拒绝软链接/目录联接、遗留锁、未完成事务及目标路径冲突。
- **完整保留数据**：整目录迁移至 `.pinni/`，原字节保留全部 `spec/`、`tasks/`、附件与历史 Trace；将旧 `task.json` 与 `implement.md` 转为标准任务（原对象保存在 `legacy` 字段）。
- **清理旧集成、保护自定义内容**：
  - 备份旧 `config.yaml` 与 `.lite-templates.json` 到 `.pinni/history/`，升级 `config.yaml` 为 `product: pinni` 且 `autoCommit: off`（旧授权不继承，旧事务移入 `.pinni/.local/pre-pinni-transactions/`）；
  - 仅移除哈希核验通过的旧受管区块（`AGENTS.md` / `CLAUDE.md`）、旧 `.cursor/rules/{tll,trellis-lite}.mdc` 与旧 Hook（`tll hook`、`trellis-lite hook` 及已核验的旧 Python Hook），**保留块外自定义规则与其他 Hook**；若检测到用户修改过的旧块或混合 Hook，则停止并给出明确手动合并指引。

### 迁移后人工核对
1. 查看脚本末尾输出的 `pinni status --text`，确认 `已初始化：是`、`本地状态已被 Git 忽略：是`、`待更新模板：0`。
2. 如果原项目是**完整版 Trellis**，脚本会列出不再需要的旧文件提示（如 `.pinni/workflow.md`、`.pinni/.version`、`.pinni/scripts/`、`.pinni/agents/` 以及 `.gitattributes` 中的旧 `.trellis/` 规则），可按需手动清理。
3. 在目标项目执行 `git status` 和 `git diff` 核对变更后，再自行提交。
4. 若中途异常中断提示未完成事务，运行 `pinni recover <transaction-id>` 继续或加 `--rollback` 回滚。

---

## 开发验证与详细契约

```powershell
pnpm build
pnpm lint
pnpm typecheck
pnpm test
pnpm smoke:pack
```

- 完整持久化、并发、上下文预算、视图投影、检索与迁移契约见 [docs/contracts.md](docs/contracts.md)。
- 平台与 Hook 说明见 [docs/platforms.md](docs/platforms.md)，另见 [Next Lite 验收记录](docs/next-lite-verification.md)和[历史验证记录](docs/verification.md)。
- 两个包均为 `private`，未配置公开发布；本地直接用 `pnpm pinni`，打包离线安装路径由 `pnpm smoke:pack` 覆盖。
