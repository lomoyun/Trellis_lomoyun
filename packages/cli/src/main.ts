import { Command, CommanderError } from "commander";
import {
  PinniError,
  context,
  contextView,
  knowledgeScope,
  readKnowledgeRefs,
  readSession,
  recallKnowledge,
} from "@pinni/core";
import { adminCommands } from "./admin-commands.js";
import { checkpointCommand, taskCommands } from "./task-commands.js";
import { output, runtime, wrap } from "./runtime.js";

export function cli(argv: string[]): void {
  const program = new Command()
    .name("pinni")
    .description("Pinni (小图钉): lightweight coding-agent knowledge, task & neutral handoff CLI")
    .version("0.1.0")
    .option("--root <directory>", "Project root (default: cwd)")
    .option("--session <uuid>", "Local session UUID")
    .option("--actor <human>", "Human identity (default: registered user, then Git user.name)")
    .option("--platform <id>", "Host platform", "generic")
    .option("--read-only", "Disallow persistence in native plan mode")
    .option("--json", "Versioned JSON output (the default)")
    .option("--text", "Human-readable Chinese text output");

  program.exitOverride();
  adminCommands(program);
  taskCommands(program);
  checkpointCommand(program, "checkpoint");
  checkpointCommand(program, "handoff", "handoff");

  program
    .command("context [id]")
    .description("Assemble budgeted project/task context (execute | verify | full)")
    .option("--view <mode>", "Context view: execute | verify | full")
    .option("--budget <bytes>")
    .option("--spec <paths...>")
    .action((id: string | undefined, options) =>
      wrap(program, () => {
        const env = runtime(program);
        const envView = process.env.PINNI_CONTEXT_VIEW;
        const view = options.view ? contextView(options.view) : envView ? contextView(envView) : undefined;
        return context(env.root, {
          id,
          session: env.session && !id ? readSession(env.root, env.session) : undefined,
          budget: options.budget === undefined ? undefined : Number(options.budget),
          specs: options.spec,
          view,
        });
      }),
    );

  program
    .command("recall <query>")
    .description("Search local project knowledge (.pinni/spec, project.md, README, docs)")
    .option("--scope <scope>", "all | spec | docs", "all")
    .option("--limit <n>", "Max hits to return")
    .option("--max-chars <n>", "Output excerpt budget")
    .action((query: string, options) =>
      wrap(program, () =>
        recallKnowledge(runtime(program).root, query, {
          scope: knowledgeScope(options.scope),
          limit: options.limit === undefined ? undefined : Number(options.limit),
          maxChars: options.maxChars === undefined ? undefined : Number(options.maxChars),
        }),
      ),
    );

  program
    .command("read <refs...>")
    .description("Expand full sections from pinni recall references")
    .option("--max-chars <n>", "Total character budget")
    .action((refs: string[], options) =>
      wrap(program, () =>
        readKnowledgeRefs(runtime(program).root, refs, {
          maxChars: options.maxChars === undefined ? undefined : Number(options.maxChars),
        }),
      ),
    );

  try {
    program.parse(argv);
  } catch (error) {
    if (error instanceof CommanderError && error.exitCode === 0) return;
    const textMode = argv.includes("--text") && !argv.includes("--json");
    output(
      {
        schemaVersion: 1,
        error: {
          code: error instanceof PinniError ? error.code : "COMMAND_FAILED",
          message: error instanceof Error ? error.message : String(error),
        },
      },
      textMode,
    );
    process.exitCode = 1;
  }
}
