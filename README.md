# Pinni（小图钉）

跨 Agent 或窗口接手时，一次 `pinni context <id>` 就能读到目标、计划、PRD 里写到的业务规则和最近进展。独立验收加 `--view verify`，保留约束和核验线索，附带现场 Git 实际改动，隐藏前任的方案和判断。问答、分析、审阅和简单修改直接做。

这是从 [Trellis](https://github.com/mindfold-ai/trellis) 独立维护的轻量版本，基于 `tll-lite@560e2840`。上游来源与授权见 [UPSTREAM.md](UPSTREAM.md)、[LICENSE](LICENSE) 和 [COPYRIGHT](COPYRIGHT)。

## 从源码运行

需要 Node.js 20+、Git 和 pnpm 10。在本仓库构建后，可直接对目标项目运行：

```powershell
pnpm install
pnpm build
node packages/cli/bin/pinni.js --root E:/your/project init -u lomoyun --platforms codex
node packages/cli/bin/pinni.js --root E:/your/project status --text
```

下文用 `pinni` 表示上述命令入口。在本仓库内可用 `pnpm pinni`。如已有 `.tll/` 或 `.trellis/`，先看[旧项目迁移](#旧项目迁移)，不要在旧目录旁直接初始化。

默认共享 6 个文件：`AGENTS.md`、根 `.gitignore` 和 `.pinni/` 中的 `config.yaml`、`project.md`、`.gitignore`、`.pinni-templates.json`。根忽略文件只维护 PINNI 区块，已有显式规则时不重复添加。

想自己维护根忽略规则时，运行 `pinni init --no-root-gitignore` 或 `pinni update --no-root-gitignore`。选择会保存，现有内容不会删除。要恢复管理，运行 `pinni update --root-gitignore`。`.pinni/.gitignore` 仍保留自定义规则并补齐 `/.local/`。

`pinni status --text` 显示初始化、平台与 Hook、规范索引、模板更新、活动任务和本地会话，并用 Git 核验实际忽略结果。遇到损坏的会话、事务或模板清单时，按提示检查对应文件；诊断能继续不代表可以安全写入。先检查 `pinni update --dry-run` 的变更和冲突，再更新模板。

首次不传 `-u` 时读取目标项目的 `git config user.name`；未配置则提示指定用户。
姓名保存在 `.pinni/.local/user.json`，由 Git 忽略，不修改 Git 配置。重复 `init`
保留已登记姓名，显式 `-u` 才更换；`update` 不改变用户，`--dry-run` 不写入。
初始化不自动创建会话、不授权自动提交。

后续 `task new` / `session new` 的身份优先级为：`--actor` → 显式选择的会话身份
→ 本项目本机登记用户 → Git 用户名。`--actor` 是临时覆盖，不改已登记姓名；
已有会话和历史 Trace 的身份也不会随重新登记而改变。不同设备需各自登记并创建会话。

## 启动任务并留下验证结果

低风险小修直接做。普通独立任务只需两次管理调用：把目标和验收条件写进正文，完成开发和验证后，用回执里的版本记录结果。

```powershell
$task = pinni task new "修复分页异常" --id pagination --start `
  --brief "切换筛选条件后重置到第一页。验收：切换后正确显示第一页，原有翻页功能正常。" |
  ConvertFrom-Json

# 实际修改并跑过回归测试后，填写真实结果和改动路径。
pinni task finish pagination --expect $task.task.revision `
  --summary "修复筛选后分页位置异常" --check "分页回归测试通过" `
  --changed src/pagination.ts --text
```

- `--brief` 接受中文、多行文本和 Markdown，也可以改用 `--prd <file>`，两者不能同时传。`--start` 要求正文非空。已有计划用 `--plan <file>`，否则默认 S1「实现并验证」。默认 Quick；正文中要演示计划分隔符时，用 `--standard` 分文件保存。
- `--start` 直接返回进行中的任务元数据、版本、格式、目录和会话信息，不重复输出正文和计划。需要解析回执时保留默认 JSON；浏览列表用 `pinni task list --text`。完成后的完整快照和检查记录仍保存在 Trace。
- 文档没变就复用返回的版本，无需再调 `show`、`context` 或 `checkpoint`。更新文档后用 `task update` 返回的 `.revision`；手工编辑或发生版本冲突时，再用 `pinni task show pagination` 核对差异，不直接拿新版本覆盖。

### 需要预审计划、设置启动视图或声明文件归属时

先建草稿，确认计划后再启动。以下示例假定已有两份 Markdown 文件；也可以省略文件参数，编辑生成的模板后用 `task show` 读取新版本。

```powershell
$draft = pinni task new "实现登录" --id login --prd requirements.md --plan plan.md | ConvertFrom-Json
# 计划获确认且文档未再改动
$start = pinni task start login --expect $draft.revision --files src/login.ts | ConvertFrom-Json
# 实际验证后再记录
pinni task finish login --expect $start.task.revision --summary "登录交付" `
  --check "登录回归测试通过" --changed src/login.ts --unverified "生产环境" --text
```

不传 `--start` 时，`task new` 仍返回完整草稿，版本在 `.revision`。需要验收窗口时用 `task start ... --view verify`。快捷入口不声明或继承代码归属，不授予 Git 权限。

### 窗口已绑定其他任务怎么办？

`task new --start` 和 `task start` 会按顺序查找 `--session <uuid>`、`PINNI_SESSION` 或 `--platform codex --native-session <id>` 对应的会话。没有指定会话且没有已有映射时，新建本机会话。快捷入口只复用未绑定的会话，或原任务已完成、已取消的会话。

- 遇到 `SESSION_BUSY`，先核对提示中的原任务。可以继续处理原任务、另开会话，或分步创建后用 `task start` 主动切换。原任务记录缺失或损坏时先恢复记录。
- `checkpoint`、`handoff`、`task finish` 只自动续用当前任务唯一的绑定。无绑定先启动；有多个窗口时用 `pinni session list --text` 找到对应会话，再用 `--session <uuid>` 指定。
- 会话按最近更新排序。`sessionSource` 区分新建（`new`）、显式指定（`explicit`）、宿主映射（`native`）和任务自动续用（`task-bound`）。仅最后一种的 `autoResolved` 为真。

需要中途记录或交接时，在上例的 `task finish` 之前复用当前版本：

```powershell
pinni checkpoint login --expect $start.task.revision --type verify --summary "登录测试" --check "pnpm test: 通过" --changed src/login.ts --text
pinni handoff login --expect $start.task.revision --summary "登录测试已记录" --unverified "生产环境" --next "核对部署配置" --text
```

有值得接手人知道的尝试时，可在 `checkpoint`、`handoff` 或 `task finish` 上加 `--tried`。例如 `--tried "同一批 100 个样本，并发从 4 提至 8，耗时由 12s 增至 19s"`。写条件、实测结果和适用范围，不记录思考过程，也不把单次失败当成项目禁令。`--next` 只是前任建议，不是硬约束。

`--check`、`--changed`、`--unverified`、`--blocker`、`--tried`、`--next`、`--files` 和 `context --spec` 每次只接收一个值，多项重复写参数名。任务 ID 可以放最后。也可用 `--input <file>` 传完整 JSON，不混用记录字段。`--changed` 只描述改动，不能代替授权文件列表 `--files`。`done` 和 `handoff` 必须使用对应专用命令。

输入文件路径相对命令当前目录；`--root` 指定项目，不改变输入文件解析目录。

不再需要的任务用 `pinni task cancel <id> --expect <revision> --reason "原因"` 取消；已完成或已取消的任务可用 `pinni task archive <id>` 原样移入 `.pinni/tasks/archive/`，Trace 不改写。原窗口之后仍可直接开新任务。

## 任务和追溯

一个 Task 对应一个可独立验收、交付和结束的目标，不是项目的长期总账。
新功能、跨模块变更、重要契约调整、接力或独立验收时建 Task；只读、独立 Git 操作和低风险微调直接做。
只有新工作属于原范围和验收标准，才复用任务；同项目、同模块或同会话不等于同任务。
实现、测试和达到原验收所需的修复是 Plan 步骤；独立新功能用新的 Task ID。
例如扁管选型、翅片选型、冷媒选择可分别建任务，通过 References 关联，不复制历史。
任务完成后新增需求另建任务，已有记录不自动拆分或搬动。

```text
.pinni/
  config.yaml
  project.md
  tasks/<id>/
    task.md                  # quick: 元数据 + PRD + Plan
    trace/<session>.jsonl     # 每会话一个文件
  spec/                      # 可选项目知识
  workspace/<actor>/<session>/  # handoff
  .local/                    # Git 忽略：会话、授权、恢复日志
```

quick 使用 YAML frontmatter 和 `<!-- pinni:plan -->` 分隔标记，兼容读取旧分隔符。
PRD 至少说明目标、边界、验收；Plan 使用稳定步骤编号，例如 S1、S2。
默认使用 quick；小任务可以只有 S1 implement and verify。复用足够的已有 brief/Plan，
不为走流程重写。登记、创建 Task、创建会话和绑定仅在对应状态缺失或切换时执行。
不强制分阶段思考、每轮检查或独立设计文档；主 Agent 和原生委派规则见下文。
task.md 只保留当前目标、范围、验收、步骤和简短状态；必要的详细设计/日志作为附件
按需读，历史结果留在 Trace。体积提醒不能替代 Agent 对独立交付边界的判断。

显式执行 `pinni task expand <id> --expect <revision>` 后，标准任务分为
task.json、prd.md、plan.md；ID、目录、附件和 Trace 不变，不按文件大小自动升级。

checkpoint.json 示例：

```json
{
  "schemaVersion": 1,
  "key": "login-milestone-1",
  "type": "checkpoint",
  "summary": "已实现接口；集成验证待执行",
  "expectedRevision": "<当前任务文档的 revision>",
  "evidence": {
    "source": "reported",
    "command": "pnpm test",
    "result": "not-run"
  }
}
```

事件类型：checkpoint、decision、milestone、block、verify、handoff、done、
native-goal。同一 key 的相同请求返回原事件，不重复写入；不同请求复用 key 被拒绝。
checkpoint 只记录结果，不执行检查或独立核验 evidence；finish 标记 done，尚无强制验收门禁，
由主 Agent 在完成验收后调用。记录不等于已 commit，commit 不等于已 push。
手动编辑在下个 checkpoint 生成完整快照，不承诺逐次编辑历史。
跨会话时间戳仅用于显示，不能推断因果；同一会话按 seq 排序。
常规任务可在 finish 时直接填报证据，无需为同一结果重复写 checkpoint。
重要决策、范围变化、阻塞和影响恢复的里程碑增加中间记录；相关结果合并记录，但不延误关键恢复信息。

## 选择上下文与知识

独立验收先用 `pinni context login --view verify --text`，对照实际改动和验收条件运行检查。需要查前任记录时再切换到 `full`。

| 视图 | 可见内容 |
| --- | --- |
| `execute`（默认） | 任务与 Plan、各会话最近状态、证据摘要、交接、阻塞、最近一条已试记录和前任建议；事件身份只显示人员。 |
| `verify` | 任务元数据、验收正文、PRD 写到的规范、版本、基线提交、改动文件、阻塞、未验证项和证据引用，以及 CLI 现场从基线读取的真实 Git 改动（可用 `--base <commit>` 指定基线，`--no-git-diff` 关闭）。排除 Plan、交接、已试方案、前任叙述、事件身份、下一步和自报检查。 |
| `full` | 任务全文、逐条事件、平台和 Agent 身份、申报检查与原始证据。完整快照或超预算内容按 `文件.jsonl#序号` 查阅。 |

- 用 `pinni task start login --expect <revision> --view verify --platform codex --native-session <id>` 新建并绑定验收窗口。已完成的任务用只读 `context` 即可，不要重新启动。
- 也可用 `pinni session new --platform codex --native-session <id> --view verify` 先建验收窗口，再用返回的 UUID 启动任务。显式 `--view` 优先于 `PINNI_CONTEXT_VIEW`、会话视图和默认值。未映射的只读 Hook 不猜任务。
- 正文里只写目标、范围、约束和验收条件。完成总结和自报结果放在 Trace；`verify` 只额外识别[旧任务末尾有明确标记的报告](docs/contracts.md#context-and-native-tools)，无法区分混入普通需求段落的结论。
- `pinni guide collaboration --text` 查看大任务的派发边界、按难度选择模型和思考强度的建议，以及独立验收与返工规则。派发由宿主执行。

### 让接手人直接看到必要的业务规则

项目背景、验证命令和全局硬约束放在 `.pinni/project.md`。代码看不出的业务规则、兼容要求或关键决策按需写在 `.pinni/spec/`。初始化不创建这个目录，也不要求维护索引或额外参数。开发要求沿用项目的 `AGENTS.md` 等规则。

**在 PRD 里写出规范路径，就是告诉接手人“必须看”。** 例如，这次重构必须遵守历史计算结果的兼容要求：

```powershell
$calc = pinni task new "重构计算模块" --id calc --start `
  --brief "重构计算逻辑。验收：历史样本结果保持兼容。规则见 .pinni/spec/calculation-compatibility.md" | ConvertFrom-Json

# 接手和独立验收各用一条命令
pinni context calc --text
pinni context calc --view verify --text
```

- 三个视图和已映射的只读 Hook 都会带入 PRD 写到的规范（代码块里的路径不算）。只按路径读取当前工作区的正文和版本；文件缺失或路径不安全时看 `warnings`，其他内容仍可读。跨设备时要一起同步所引用的文档。
- 写错路径不必等到接手才发现：`task new` 和 `task update` 会在回执里提示不存在或不安全的路径，但不拦截保存。
- 其他有效规范不加载正文，只显示一行“另有 N 篇项目知识未加载”，需要时用 `pinni recall` 查找；已废弃的文档不计入。所以知识库变大，上下文也不会膨胀。
- 只想本次多看一份资料时用 `pinni context calc --spec .pinni/spec/units.md`，不修改任务。

### 查找规范并读取原文

```powershell
$hits = pinni recall "CLI" --scope docs --limit 5 | ConvertFrom-Json
if ($hits.results.Count) { pinni read $hits.results[0].ref --text }
pinni recall "并发写入" --scope all --text
```

`docs` 搜索根 README、`doc/` 和 `docs/` 下的 Markdown/MDX；`spec` 搜索项目说明和 `.pinni/spec/**/*.md`，默认 `all` 合并两者。搜 `CLI` 可找到 `@pinni/cli` 和 `CLI_OPTIONS`，不会匹配 `client` 或 `click`。英文不区分大小写，`_`、`-`、`.`、`/` 可分词，完整标识符和路径优先。中文连续词和相邻双字都参与检索，完整短语和标题加权。

每次最多扫描 300 篇正文，单篇上限 256 KiB，每篇最多返回两个章节。摘要围绕命中位置，超长单行也能定位。`recall` 和 `read` 的正文总预算默认分别为 3000、4000 个字符。两者都返回 `results` 和 `warnings`；检索出现 `incomplete: true` 时查看告警，区分正文跳过和后继关联异常。

### 引用过期或规范已废弃怎么办？

`read` 按引用行校验内容，兼容旧整文档引用。`stale: true` 表示文件缺失（`missing`）、范围越界（`out_of_range`）或内容变化（`modified`），不会返回错位正文。请重新运行 `recall` 获取引用。

`superseded: true` 表示原文档已废弃。有效引用仍读原文。只要能从原文档找到现行规范，`superseded_by` 就会返回它的路径，即使引用已过期。下面在本仓库找到历史记录，再按后继路径筛选新引用：

```powershell
$hits = pinni recall "Verification record" --scope docs | ConvertFrom-Json
$old = $hits.results | Where-Object path -eq "docs/verification.md" | Select-Object -First 1
if ($old) {
  $item = (pinni read $old.ref | ConvertFrom-Json).results[0]
  if ($item.superseded_by) {
    $hits = pinni recall "Knowledge search and references" | ConvertFrom-Json
    $current = $hits.results | Where-Object path -eq $item.superseded_by | Select-Object -First 1
    if ($current) { pinni read $current.ref --text }
  }
}
```

维护旧规范时，在文件前 30 行、代码围栏外写 `status: superseded` 和 `superseded_by: docs/contracts.md`。旧文档会降权。两个命令都可跨范围追踪最多三跳，按需分块补读目标前 30 行，不计入 `scanned`、排序或正文预算。路径非法、目标缺失、循环或超过三跳时保留原文档并告警，不返回错误目标。

### 宿主集成

默认不安装 Hook；加 `--hooks` 为 Codex、Claude 或 Cursor 注册入口，宿主仍需批准且 PATH 上需有 pinni。参见 [平台说明](docs/platforms.md)。

## 原生 plan / goal

原生 plan 是当前执行界面，Pinni Plan 是可携带的持久记录，不重复规划。
只读阶段不创建任务、会话或检查点；恢复写模式后导入确认过的 Plan 原文。
可用 --read-only 或 PINNI_READ_ONLY=1 显式防止 CLI 写入；宿主模式仍由主代理遵守。

只在用户明确要求时由主代理调用宿主 goal 工具。Pinni 不模拟 slash 命令，
不扫描宿主对话库、不自动创建目标，也不覆盖已有目标。
原生目标完成只记 native-goal 事件，不自动关闭 Task。pinni native --input
可返回机器可读适配建议，不执行宿主工具。

## 自动提交（默认关闭）

共享 config 不构成许可。只有用户主动授权本机 Git 身份后才允许提交：

```text
pinni --session <uuid> policy grant --scope records --duration session --ack allow-local-commits
pinni policy show
pinni policy revoke
```

授权必须显式提供会话。会话级授权或同任务多窗口下，自动推断不能取得提交权限。
切换任务不继承文件归属。scope 为 records 或 task；duration 为 session、task（加 --task <id>）或 repo-user。
只在 checkpoint / handoff / finish 时尝试，不在读取或对话回调时提交。
records 仅提交当前任务文档、当前会话 Trace 和本次 handoff。
task 还可提交 start --files 预先归属、且 checkpoint --files 再次显式指定的代码。
起始已脏文件、无法确认归属、已有暂存修改或冲突会跳过提交，记录仍保留。
同一文件开始后被其他工具修改无法可靠识别作者；不要给共享编辑文件授权自动提交。
Git hooks 正常运行；失败保留记录及本次暂存内容，可用同一 checkpoint key 重试。
产品没有自动 push 功能。

## 项目专属习惯（零调用生效）

每次开发都希望 Agent 自动遵守的团队习惯（如 Git 提交规范、提交前清理、编码红线），不需要额外命令或后台进程。直接写在 `AGENTS.md` 中 `<!-- PINNI:START --> ... <!-- PINNI:END -->` 受管块**外部**即可：所有工具在不调用 Pinni 的小改动里也会读取，`pinni update` 不会覆盖。

```markdown
## 本项目开发与提交习惯
- Commit 标题用中文简短描述，格式：`feat(模块): 说明` / `fix(模块): 说明`。
- 提交前先运行项目的格式化与检查命令，清理未用导入。
- 只在本次已改文件内顺手清理；跨模块重构先列建议，确认后再改。
```

需要强约束时，把格式检查和提交信息校验挂进仓库的 Git hooks（如 `pre-commit` / `commit-msg`），交给机械校验。

## 旧项目迁移

先停止目标项目中的旧写入者并保留备份。在构建好的 Pinni 源码仓库执行：

```powershell
node scripts/migrate-to-pinni.mjs E:/your/project --dry-run
node scripts/migrate-to-pinni.mjs E:/your/project --apply
node packages/cli/bin/pinni.js --root E:/your/project status --text
```

迁移脚本不随 CLI 分发。只允许一个旧目录（`.tll` 或 `.trellis`），有链接、锁、未完成事务或目标冲突时停止。遇到自定义规则冲突或混合命令，请先手动合并规则或把旧 Hook 与自定义命令拆开。脚本识别独立的 `tll hook` 和 `trellis-lite hook`，保留其他 Hook。目录改名后，旧配置备份至 `.pinni/history/`，转换旧任务格式并安装 Pinni 模板。旧授权不继承，旧事务移入本地备份目录。历史 Trace 和附件保持原字节；当前路径改变后须重新读取 revision，并使用新的重试键。

旧受管区块缺少版本记录或已被编辑时，先将自定义内容移到区块外，再手动移除旧区块和标记。若要保留自定义脚本，请调整对应的 Hook 路径并重新预览。

目录重命名不属于内容事务。若迁移或其他写入提示未完成事务，运行 `pinni recover <id>` 继续，或加 `--rollback` 回滚内容；后续人工修改冲突不会被覆盖。清理遗留锁前先确认对应写入进程已退出。

## 验证和边界

```text
pnpm build
pnpm lint
pnpm typecheck
pnpm test
pnpm smoke:pack
```

两个包均为 private，未配置公开发布。模板与 core 使用同一实现源。
本地开发直接使用 pnpm pinni。若安装打包产物，需将 CLI 的 core 依赖映射到
配套 core tar 包或自己的私有 registry；pnpm smoke:pack 验证了这条安装路径。
context 默认只列 draft/doing/blocked 候选；task list 和显式 ID 仍可读取已结束任务。
context 默认预算 16 KiB（紧凑 JSON 的 UTF-8 字节，不是 token 数）；超限时优先装入
需求和验收正文、其他可见任务文件、项目说明、PRD 写到的及临时附加的规范、已有的可选 `.pinni/spec/index.md`（超过 1200 字节提示）、事件摘要，最后是一行未加载规范数量。大文档放不下时保留路径、版本和 `omitted` 提示，
继续尝试装入其他小项，不截断验收条件。如果连引用都放不下，会返回 `CONTEXT_BUDGET`，可用 `--budget` 显式指定更大的字节数。
PRD + Plan 超过 8 KiB 时提醒检查交付边界和外置细节，不拒绝保存或自动拆任务。
选定任务的完整目标、范围、验收与 Plan 仍需在实施前读完；不能把省略视为不存在。
跨设备传递靠显式 Git commit/push/pull；本机授权和会话不传递。

Pinni Next 以 Fusion 封版为底子：PRD 写出路径即带入规范、其余知识只给数量、验收附现场 Git 改动、支持取消和归档。
在本仓库运行 `pnpm pinni context pinni-next --view full --text` 查看本轮验证记录，Fusion 封版记录见 `pinni-fusion-freeze`。
模拟 Hook 测试与真实宿主验收分开报告。旧版记录见 [docs/verification.md](docs/verification.md)。
