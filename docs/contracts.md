# Pinni Executable Contracts

## 1. Boundaries & Namespace

- Packages: `@pinni/core` (`yaml` only) and `@pinni/cli` (`commander` only). Both are `private: true`. Zero Python runtime; zero historical migration code inside the runtime packages (legacy `.tll/` and `.trellis/` projects use the standalone `scripts/migrate-to-pinni.mjs`).
- Project state lives under `.pinni/`; binary is `pinni`; env vars are `PINNI_SESSION`, `PINNI_READ_ONLY`, `PINNI_CONTEXT_VIEW`.
- Default `pinni init` writes 6 shared files: `AGENTS.md`, root `.gitignore` (managed `# >>> PINNI:START/END <<<` block, opt-out via `--no-root-gitignore`), `.pinni/config.yaml`, `.pinni/project.md`, `.pinni/.gitignore`, `.pinni/.pinni-templates.json`.
- `.pinni/spec/index.md` is created lazily when project knowledge is added. Multi-agent collaboration guidance is built into CLI (`pinni guide collaboration`) instead of copied into user repos.

## 2. Tasks, Revisions & Trace

- Statuses: `draft`, `doing`, `blocked`, `done`, `cancelled`.
- Formats: `quick` (single `task.md` separated by `<!-- pinni:plan -->`, read-compatible with `<!-- tll:plan -->`) and explicit `standard` (`task.json`, `prd.md`, `plan.md`).
- Revisions: SHA-256 over canonical sorted relative POSIX paths and LF-normalized content. Stale writes fail with `REVISION_CONFLICT` including the current revision.
- Trace: one `.pinni/tasks/<id>/trace/<session>.jsonl` per local session UUID with strictly sequential `seq`, idempotent `key` + `requestHash`, and full document snapshots.
- Per-session event selection tracks `latestStatus`, `latestEvidence` (last event with non-empty `evidence`), and `latestHandoff` independently so a `done` event without `evidence` never hides a preceding `verify` event's evidence.

## 3. Neutral Context Views & Knowledge Recall

- `context` default budget: 16 KiB compact UTF-8 JSON. Priority: `project.md` → `task` → explicit `--spec` → `.pinni/spec/index.md` (if present; advisory warning > 1200 bytes) → `trace` summaries. Oversized sections keep full references and revisions without silently truncating acceptance criteria.
- Views:
  - `execute` (default): full task files + neutral trace summaries (strips `actor.platform` / `actor.agent`).
  - `verify`: `meta + PRD` only (strips `Plan`), strips free-text `summary` and `actor`, exposes only objective verification anchors (`revision`, `baseCommit`, `changedFiles`, `unverified`, `blockers`, `reportedChecks` with `reportedOnly: true`).
  - `full`: complete task files + full `actor` and `evidence` audit view.
- `recall` / `read`: local lexical + CJK 2-gram search over `.pinni/spec/**/*.md`, `.pinni/project.md`, root `README*.md`, `docs/**/*.{md,mdx}`, `doc/**/*.{md,mdx}`. Excludes `.pinni/tasks/`, `.pinni/.local/`, `.git/`, symlinks, files > 256 KiB, capped at 300 docs. Supports `status: superseded` / `superseded_by` (up to 3 hops, cycle-safe) and `ref` content-hash staleness detection.

## 4. Sessions, Git Policy & Safety

- `pinni task start <id>` auto-creates a fresh local session when `--session` is omitted (never borrows an unrelated historical session).
- Subsequent writes for `<id>` (`checkpoint`, `handoff`, `task finish`) resolve session in order: explicit `--session`/`PINNI_SESSION` → native session mapping → unique local session bound to `session.task === <id>`. Zero bound sessions fail with `SESSION_REQUIRED`; multiple bound sessions fail with `SESSION_AMBIGUOUS`.
- Auto-commit is off by default. Policy is keyed by local Git identity (`product: "pinni"`), requires `--ack allow-local-commits`, and never pushes. File attribution binds `{ task, baseHead, files }` so switching tasks never inherits old attribution. Session-scoped auto-commit requires explicit `--session`.
- All multi-file writes use exclusive locks (`.pinni/.local/locks/project.lock`), temp-file `fsync + rename`, and `before/after` transaction logs recoverable via `pinni recover <tx> [--rollback]`. Read-only mode (`--read-only` / `PINNI_READ_ONLY=1`) and `pinni hook` perform zero disk or Git writes.
