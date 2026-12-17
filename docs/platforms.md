# Pinni Platform Integration & Multi-Agent Collaboration Boundary

## Shared Entry & No-Pinni Boundaries

Pinni retains 22 platform IDs in `pinni platforms` as metadata. All hosts consume the shared plain-Chinese `AGENTS.md` (≤ 3 KiB, no hardcoded model names) and manual `pinni context` / `pinni recall` / `pinni read`. Claude additionally receives a short `CLAUDE.md` pointer block; Cursor receives `.cursor/rules/pinni.mdc`.

Read-only inquiries, running tests/builds, explicit standalone Git operations, small 1–2 file low-risk edits, and standalone knowledge updates to `.pinni/spec/` bypass the Task lifecycle completely.

## Multi-Agent Orchestration (`pinni guide collaboration`)

Detailed large-task orchestration guidance is built into the CLI (`pinni guide collaboration --text`) rather than duplicated into project repositories:

- For normal tasks, the main agent executes directly.
- For large, modular tasks on subagent-capable hosts, the main agent acts as orchestrator and independent reviewer: it freezes shared interfaces/contracts, dispatches independent clean-context workers with disjoint write scopes, verifies actual diffs and integration tests, and owns all `.pinni/` mutations and authorized Git actions.
- Model tier and reasoning effort are chosen dynamically per subtask risk (same-tier + high effort for high-risk core logic; next-tier code model + medium effort for standard modules; lightweight/next-tier + low effort for mechanical/test/doc work; graceful fallback to host default when unsupported).
- Two consecutive implementation failures on the same subtask trigger circuit-breaker takeover by the main agent.

## Opt-in Read-Only Hooks

`pinni init --hooks` registers read-only `SessionStart` / `sessionStart` hooks invoking `pinni hook --platform <claude|codex|cursor>`. Hooks never write state, never invent sessions, and honor `PINNI_CONTEXT_VIEW` or a bound session's `view` (`execute` | `verify` | `full`). Live-host verification remains separate from automated fixture tests.
