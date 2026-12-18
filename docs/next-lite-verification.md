# Pinni Next Lite — 2026-12-17

Baseline: `lomoyun/pinni-next` at `6decc9f5`. Tested on Windows with Node
22.20.0 and pnpm 10.32.1. The worktree was built from the frozen lockfile
using the local pnpm store. The two reliability fixes and their regression
cases were ported selectively from the working Fusion checkout.

## Sequential checks

| Command | Result |
| --- | --- |
| `pnpm check` | Lint, typecheck and build passed. Core: 110 tests in 6 files. CLI: 91 tests in 8 files. Total: 201 passed. |
| `pnpm smoke:pack` | Installed the private tarballs in a separate app using `prefer-offline` and a local Core override. Core: 51 files; CLI: 44 files. Shortcut receipt: 756 bytes. |
| `git diff --check` | Passed. |

The template update preview listed only the managed AGENTS.md block and
manifest. Applying it left no further updates. Tests covered edited blocks,
custom rules, .tll and .trellis migration, and the one-command migration
wrapper's preview and apply paths. Codex, Claude and Cursor were tested with
simulated read-only hook inputs and mapped views. Real host approval, command
discovery and injection into a model session were not exercised.

## Independent built CLI trial

An isolated Git project used `node packages/cli/bin/pinni.js` from the build.
Initialization produced six shared files, no spec directory and a 1,790-byte
ENTRY. One `task new --start --brief` and one `task finish` completed the task.
It declared a nested Markdown rule with Chinese characters and a space, and
reported one changed source file.

The same `context calc` output was byte-identical in all nine reads, including
indentation and the trailing newline. Budget measurements use UTF-8 bytes of
compact JSON. Each timing includes a fresh Node process and an observation
preload that counted directory listings, file opens/reads and Git subprocesses.

| Unrelated specs | Compact bytes | stdout bytes | Spec listings / unrelated reads | Three runs (ms) | Median (ms) |
| ---: | ---: | ---: | ---: | --- | ---: |
| 0 | 1,983 | 2,179 | 0 / 0 | 356.1, 353.9, 391.7 | 356.1 |
| 50 | 1,983 | 2,179 | 0 / 0 | 400.2, 464.2, 387.4 | 400.2 |
| 300 | 1,983 | 2,179 | 0 / 0 | 370.6, 387.1, 411.7 | 387.1 |

With a recorded Trace commit, plain `--view verify` made zero Git calls.
`--base` with `--no-git-diff` returned identical output. For the explicit
comparison, the fixture contained one tracked edit (+2/−1) and 56 untracked
files. Both comparisons exposed an unreported file, excluded .pinni/ and
kept all pre-existing sections intact.

| Verify mode | Budget (bytes) | Compact bytes | Git calls | Files returned | Elapsed (ms) |
| --- | ---: | ---: | ---: | --- | ---: |
| Default | 16,384 | 1,592 | 0 | No summary | 374.7 |
| Explicit base | 4,096 | 4,090 | 4 | 25, truncated by bytes | 917.9 |
| Explicit base | 16,384 | 6,537 | 4 | 50, truncated by file cap | 893.6 |

An oversized acceptance body was omitted whole with a reference (4,086 bytes
including the Git summary under a 4,096-byte limit). The regression suite
also covered binary files, renames, missing Git, invalid bases, omission
warnings, and `CONTEXT_BUDGET` when references and warnings cannot fit.

## Contract changes and historical data

- Quick drafts and updates now reject ambiguous separators, including the
  legacy form. Stale revisions take precedence. Standard preserves examples.
- Review hints are selected per session before projection. Checks or advice
  alone no longer displace earlier file, blocker or unverified evidence.
- A standalone `规则：` line replaces implicit path matching. Two ordinary
  mentions yielded one migration hint. The trial read a Fusion binding and
  added the old Next path via `context --spec` without changing any task file.
  The unloaded-spec count and scan are gone; `recall` remains on demand.
- Explicit `--base` replaces Trace-inferred live diffs. The Git summary uses
  the same budget as documents and evidence.
- After archiving, `task show` and `context` resolved the original ID. Full
  context (2,178 bytes) referenced the archived event with its original revision
  and raw evidence. The 1,143-byte Trace and binary attachment were unchanged.
  The original session started a different task. Both formats have regression
  coverage for read-only enforcement, including retries and duplicate IDs.

GitNexus flagged the shared task reader as critical (11 direct callers) and
task listing, PRD extraction and text rendering as high impact. Indexed
upstream edges were supplemented with direct caller inspection because the
local full-text extension was unavailable and flow enumeration was bounded.
