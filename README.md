# Pinni（小图钉）

跨窗口交接时，执行者可以接着计划做，验收者则只看目标、验收条件和可核对的证据。简单问答或小修不用建任务。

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

默认共享 6 个文件：`AGENTS.md`、根 `.gitignore` 和 `.pinni/` 中的 `config.yaml`、`project.md`、`.gitignore`、`.pinni-templates.json`。根忽略文件只维护 PINNI 区块，已有显式规则时不重复添加；`init` 和 `update` 可传 `--no-root-gitignore`。`status` 用 Git 核验实际忽略结果。

首次不传 `-u` 时读取目标项目的 `git config user.name`；未配置则提示指定用户。
姓名保存在 `.pinni/.local/user.json`，由 Git 忽略，不修改 Git 配置。重复 `init`
保留已登记姓名，显式 `-u` 才更换；`update` 不改变用户，`--dry-run` 不写入。
初始化不自动创建会话、不授权自动提交。

后续 `task new` / `session new` 的身份优先级为：`--actor` → 显式选择的会话身份
→ 本项目本机登记用户 → Git 用户名。`--actor` 是临时覆盖，不改已登记姓名；
已有会话和历史 Trace 的身份也不会随重新登记而改变。不同设备需各自登记并创建会话。

## 启动任务并留下验证结果

```powershell
$task = pinni task new "实现登录" --id login | ConvertFrom-Json
# 编辑任务中的目标、范围、验收标准及计划；编辑后重新读取版本。
$task = pinni task show login | ConvertFrom-Json
$start = pinni task start login --expect $task.revision | ConvertFrom-Json
pinni context login --text
# 实际执行验证后再填写结果。
pinni checkpoint login --expect $start.task.revision --type verify --summary "登录测试" --check "pnpm test: 通过" --changed src/login.ts
pinni task finish login --expect $start.task.revision --summary "登录交付" --unverified "生产环境"
```

未给身份时，`task start` 新建独立的本机会话。`checkpoint`、`handoff`、`task finish` 只自动续用当前任务唯一的绑定。无绑定先启动；有多个窗口时运行 `pinni session list --text`，再用 `--session <uuid>` 指定。可用 `PINNI_SESSION`，也可用 `--platform codex --native-session <id>` 映射宿主窗口。

上述记录命令都接受 `--check`、`--changed`、`--unverified`、`--blocker`、`--next`。也可用 `--input <file>` 传完整 JSON，不混用记录字段。`--changed` 只描述改动，不能代替授权文件列表 `--files`。`done` 和 `handoff` 必须使用对应专用命令。

复用 show/update/start 等成功命令返回的 revision；只有所需版本不可用时才补读 show。
update、expand 和 checkpoint 保留并发检查；冲突或已知并发修改时刷新、协调，不盲目重试。
JSON 输入文件路径相对命令当前目录；--root 指定项目，不改变输入文件解析目录。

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
  "expectedRevision": "<show 返回的 revision>",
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

- `pinni context login --view execute`：默认包含 PRD 和 Plan，事件身份仅展示人员。
- `pinni context login --view verify`：仅给元数据、PRD 和核查线索；不提供 Plan、前任叙述或事件身份。`reportedChecks` 是申报结果，不代替独立验证。
- `pinni context login --view full`：审计时查看事件身份、状态、摘要与证据索引。每个会话分别保留最近状态、非空证据、交接，完整快照按引用查 JSONL。
- `pinni session new --platform codex --native-session <id> --view verify` 创建验收窗口，随后用返回的 UUID 绑定任务。显式 `--view` 优先于 `PINNI_CONTEXT_VIEW`、会话视图和默认值。未映射的只读 Hook 不猜任务。
- `pinni guide collaboration --text` 查看大任务的派发边界、按难度选择模型和思考强度的建议，以及独立验收与返工规则。派发由宿主执行。

```powershell
$hits = pinni recall "并发写入" --scope all --limit 5 | ConvertFrom-Json
if ($hits.results.Count) { pinni read $hits.results[0].ref --text }
```

`spec` 搜索项目说明和 `.pinni/spec/**/*.md`；`docs` 搜索根 README、doc 和 docs 下的 Markdown/MDX。默认合并两者。单篇上限 256 KiB，最多扫描 300 篇；遇到 `incomplete` 表示未扫全。召回和读取分别默认最多 3000、4000 个正文字符。引用包含路径、行号和版本，`stale` 时重新检索。旧规范可在前 30 行写 `status: superseded` 和 `superseded_by: .pinni/spec/new.md`，最多跟踪三跳。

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

## 旧项目迁移

先停止目标项目中的旧写入者并保留备份。在构建好的 Pinni 源码仓库执行：

```powershell
node scripts/migrate-to-pinni.mjs E:/your/project --dry-run
node scripts/migrate-to-pinni.mjs E:/your/project --apply
node packages/cli/bin/pinni.js --root E:/your/project status --text
```

迁移脚本不随 CLI 分发。只允许一个旧目录（`.tll` 或 `.trellis`），有链接、锁、未完成事务或目标冲突时停止。脚本重命名目录，备份旧配置至 `.pinni/history/`，清理旧入口，转换旧任务格式并安装 Pinni 模板。旧授权不继承，旧事务移入本地备份目录。历史 Trace 和附件保持原字节；当前路径改变后须重新读取 revision，并使用新的重试键。

目录重命名不属于内容事务。若迁移或其他写入提示未完成事务，运行 `pinni recover <id>` 继续，或加 `--rollback` 回滚内容；后续人工修改冲突不会被覆盖。清理遗留锁前先确认对应写入进程已退出。

## 验证和边界

```text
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
项目说明、任务正文、显式 specs、按需创建的 .pinni/spec/index.md（超过 1200 字节提示）、事件摘要。大文档放不下时保留完整引用与版本，
继续尝试装入其他小项，不静默截断验收条件。
PRD + Plan 超过 8 KiB 时提醒检查交付边界和外置细节，不拒绝保存或自动拆任务。
选定任务的完整目标、范围、验收与 Plan 仍需在实施前读完；不能把省略视为不存在。
跨设备传递靠显式 Git commit/push/pull；本机授权和会话不传递。
实时宿主验收与模拟 hooks 测试分开报告，旧版记录见 docs/verification.md。
