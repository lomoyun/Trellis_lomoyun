import { Command, CommanderError } from "commander";
import { context, LiteError, object, readKnowledgeRefs, recallKnowledge, selectedSession, type Session } from "@pinni/core";
import { adminCommands } from "./admin-commands.js";
import { gitDiffSummary } from "./git.js";
import { checkpointCommand, taskCommands } from "./task-commands.js";
import { collect, output, runtime, wrap } from "./runtime.js";

export function cli(argv: string[]): void {
  const program = new Command().name("pinni").description("Pinni（小图钉）：任务、上下文与验证记录").version("0.1.0")
    .option("--root <directory>", "Project root (default: cwd)").option("--session <uuid>", "Local session UUID")
    .option("--native-session <id>", "本机宿主会话标识").option("--text", "输出简洁中文文本")
    .option("--actor <human>", "Human identity (default: Git user.name)").option("--platform <id>", "Host platform", "generic")
    .option("--read-only", "Disallow persistence in native plan mode").option("--json", "Versioned JSON output (the default)");
  program.exitOverride();
  adminCommands(program);
  taskCommands(program);
  checkpointCommand(program, "checkpoint");
  checkpointCommand(program, "handoff", "handoff");
  program.command("recall <query>").option("--scope <scope>", "all | spec | docs").option("--limit <n>", "结果数", Number)
    .option("--max-chars <n>", "正文总字符数", Number).action((query: string, options) =>
      wrap(program, () => recallKnowledge(runtime(program).root, query, options)));
  program.command("read <refs...>").option("--max-chars <n>", "正文总字符数", Number)
    .action((refs: string[], options) => wrap(program, () => readKnowledgeRefs(runtime(program).root, refs, options)));
  program.command("context [id]").option("--view <view>", "execute | verify | full").option("--budget <bytes>")
    .option("--spec <path>", "本次临时附加规范，可重复，不修改任务", collect)
    .option("--base <commit>", "verify 视图覆盖 Git 对比基线")
    .option("--no-git-diff", "verify 视图不附带现场 Git 改动摘要")
    .action((id: string | undefined, options) => wrap(program, () => {
      const env = runtime(program);
      let session: Session | undefined;
      try { session = selectedSession(env.root, { ...env, explicitSession: env.session }); }
      catch (error) {
        // 独立指定任务时，不要求旧机器的本地会话仍然存在。
        if (!id || !(error instanceof LiteError) || error.code !== "SESSION_NOT_FOUND") throw error;
      }
      const result = context(env.root, { id, session, view: options.view, budget: options.budget === undefined ? undefined : Number(options.budget), specs: options.spec });
      if (result.view !== "verify" || !result.task || options.gitDiff === false) return result;
      let base: string | undefined = typeof options.base === "string" ? options.base : undefined;
      if (!base) {
        for (const section of [...result.sections].reverse()) {
          if (!section.content || !/\.jsonl#\d+$/.test(section.path)) continue;
          const trace = object(JSON.parse(section.content));
          const commit = trace.collected && typeof trace.collected === "object" ? object(trace.collected).baseCommit : undefined;
          if (typeof commit === "string" && commit.trim()) { base = commit; break; }
        }
      }
      if (!base) return result;
      const gitDiff = gitDiffSummary(env.root, base);
      if (gitDiff) return { ...result, gitDiff };
      if (options.base !== undefined) result.warnings.push(`无法从基线 ${String(options.base)} 读取 Git 改动范围。`);
      return result;
    }));
  try { program.parse(argv); }
  catch (error) {
    if (error instanceof CommanderError && error.exitCode === 0) return;
    output({ schemaVersion: 1, error: { code: error instanceof LiteError ? error.code : "COMMAND_FAILED", message: error instanceof Error ? error.message : String(error), ...(error instanceof LiteError ? error.details : {}) } }, program.opts().text);
    process.exitCode = 1;
  }
}
