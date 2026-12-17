# Pinni executable contracts

## Boundaries

Core is TypeScript/Node domain logic with no terminal, host-agent tools, network,
Git subprocesses or CLI argument parsing. CLI imports its public package root.
Only the Git wrapper launches a product subprocess. Tests may use isolated Git
remotes and child Node processes. No public npm publishing is configured.

Generic init produces six shared files: AGENTS.md, the root .gitignore,
.pinni/config.yaml, .pinni/project.md, .pinni/.gitignore and .pinni/.pinni-templates.json.
Local transactions are excluded. The root ignore block can be disabled with
--no-root-gitignore; existing explicit ignores are not duplicated. The internal
/.local/ rule is always maintained. Status probes Git rather than inferring the
effective result from file contents. Platform guidance points to AGENTS.md.
Hooks are opt-in and read-only. CLI JSON uses `schemaVersion: 1` and errors
carry `error.code` and `error.message`. Hook payloads keep the host's envelope.
Use `--text` for Chinese terminal output. Each occurrence of `--check`,
`--tried`, `--unverified`, `--blocker`, `--next`, `--changed`, `--files` or `--spec`
consumes one value. Repeat the flag to supply more, e.g.
`pinni context --spec .pinni/spec/a.md --spec .pinni/spec/b.md login`.

## Task and document versions

- Task statuses: draft, doing, blocked, done, cancelled. They do not imply tests.
- Quick: YAML frontmatter plus PRD and Plan separated by `<!-- pinni:plan -->`.
  Accept `<!-- tll:plan -->` when reading and emit the new separator on edits.
- Standard: task.json, prd.md and plan.md in the same stable directory.
- Unknown metadata survives writes. Identity/creator/creation time are immutable.
- Explicit expand only. Reject competing formats and existing expansion targets.
- Document revision is SHA-256 over sorted relative paths and LF-normalized text.
- Update/expand/checkpoint/cancel require an expected revision. A stale writer fails.
- `task new --start` creates the task in `doing` status and binds/creates the session
  atomically in a single locked transaction (zero orphan tasks on invalid view/session),
  requiring a non-empty brief (`--brief` / `--prd-text` or `--prd`) and returning a
  compact receipt (`<= 1024` bytes, omitting PRD/Plan body echo). Reusing an existing
  session checks that its bound task (including archived tasks under `.pinni/tasks/archive/`)
  is valid and already `done` or `cancelled`, refusing active bindings with `SESSION_BUSY`.
  `--brief` (shorthand alias), `--prd-text` and `--prd` are mutually exclusive;
  `--plan-text` and `--plan` are mutually exclusive. Quick task PRD text containing
  `<!-- pinni:plan -->` / `<!-- tll:plan -->` is rejected on both `create` and `update`
  (use `--standard` for separate files).
- Shared `AGENTS.md` managed `ENTRY` stays compact (`<= 1800` bytes).
- `task cancel` transitions `draft`/`doing`/`blocked` to `cancelled` without requiring
  a bound session and optionally stores `cancelReason`; `done`/`cancelled` are refused.
- `task archive` moves a `done` or `cancelled` task directory to `.pinni/tasks/archive/<id>`
  preserving exact bytes (no trace rewrite) and refusing symlinks or target collisions.
- `task list --active` lists only non-closed tasks and is mutually exclusive with `--archive`.
- User Markdown is not parsed into a second plan schema; step IDs are preserved.
- One Task represents one independently deliverable outcome. Default PRD scaffolds
  ask for goal, in/out scope, observable acceptance and linked references. Reuse
  requires the same scope/acceptance, not merely the same project/module/session.
  New deliverables use new IDs; implementation/testing fixes for the same acceptance
  remain Plan steps. This semantic boundary is agent guidance, not a schema validator.
  Existing documents and supplied PRD/Plan text are never rewritten to fit a scaffold.

## Trace

One JSONL file per locally generated session UUID. Sequence is local to that
file, not project-wide. A checkpoint records event UUID, stable retry key, UTC
time, human actor separately from platform/agent, document revision and full
document snapshots. Same-key different requests fail. Snapshot history begins
at an explicit checkpoint; this is not a transcript or keystroke recorder.

CLI checkpoints collect the existing Git HEAD, not a future/self-referencing
commit hash. User evidence remains reported evidence. Checkpoint never runs or
invents verification. Native-goal events do not close tasks. Finish does so
explicitly and writes its state and event together.

## Storage and concurrency

Files are UTF-8. Cross-device paths use POSIX separators; absolute/escaping paths,
Git internals and symlink components are refused. State uses same-directory
temporary files, fsync, then rename. A project-local exclusive lock serializes
cooperating writers. No time-based stealing of a possibly live lock.

A transaction persists exact before/after text before applying changes. Recovery
can resume or roll back only while every file matches one of those states; later
edits cause a conflict instead of data loss. A failed write names the transaction.
Readers can encounter an incomplete multi-file transaction and must recover it;
atomic file replacement does not make arbitrary external editors transactional.

Local state is ignored by Git and is operational state, not an authentication
boundary against another process with the same filesystem privileges. Start without
an explicit session, PINNI_SESSION or an existing native mapping creates a new
UUID and binds it in the same transaction as the status update. Checkpoint,
handoff and finish may infer only one local binding matching this task. Zero
or multiple matches fail with SESSION_REQUIRED or SESSION_AMBIGUOUS.
An explicit binding to another task fails with SESSION_MISMATCH. A requested
native window without a mapping must start first and cannot borrow another
window's binding. Empty session arguments are invalid; omit the option to use
the normal selection order. Task start and recording commands return `sessionSource`:
`new`, `explicit` (--session or PINNI_SESSION), `native`, or `task-bound`.
Only `task-bound` sets `autoResolved: true`. Start checks the revision and view
before writing a session or native mapping. An explicit start `--view` is saved
on the binding; the environment override is temporary.

`session list` and `status` return valid sessions by decreasing updatedAt,
using file mtime for old records without it. Diagnostic reads report corrupt
records in `warnings`. Session inference and commit attribution use strict
reads: skipping a broken binding could make an ambiguous identity appear unique.
Status reports initialized, platforms, hooks, hasSpecIndex, specCount
(count of non-index Markdown files under `.pinni/spec/`, skipping symlinks), localIgnored,
templateUpdatesNeeded (count of planned changes, null if not available), active
tasks, user, policy, locks, lockDetails (read-only PID/timestamp/liveness probe;
`EPERM` is treated as alive and locks are never stolen or deleted), and pending
transaction IDs without attempting repairs.

## Context and native tools

Small local fixes, read-only work and standalone documentation of knowledge do
not require a task. New deliverables and cross-session work do. The embedded
collaboration guide covers host delegation. Shared records travel through
authorized Git operations; .pinni/.local stays on this device.

Selection: explicit ID, then local session binding, otherwise active candidates only
(draft/doing/blocked). Closed tasks remain accessible by explicit ID or task list.
Read paths never create local state. Default budget is 16 KiB of compact JSON;
the shared YAML contextBudget or explicit --budget can change it. Under pressure, reserve all references, then pack complete content by priority:
PRD, other task files, `.pinni/project.md`, explicit or PRD-referenced full
`.pinni/spec/*.md` files, high-confidence auto-matched spec sections
(`.pinni/spec/<path>:start-end#hash`, up to 2 docs), the auto-generated 1-line
`.pinni/spec` catalog of remaining active specs (and optional `spec/index.md`),
then trace summaries. Skip oversized content without evicting later small items.
No `spec/index.md` is required; auto-selection runs only when a task is selected
and excludes `superseded` documents. If `spec/index.md` exists, it warns above
1200 bytes. Task attachments and other tasks' bodies are not auto-loaded. Oversized documents are omitted in full with path/hash,
not silently truncated through acceptance criteria. References alone may exceed a
tiny budget, in which case the command reports an error. JSON escaping and UTF-8
bytes count toward the budget; it is not a token count or a limit on the hook preamble.

Context warns when combined PRD/Plan text exceeds 8 KiB, independent of output
budget. This is advisory, not a size rejection or proof of multiple deliverables.
Keep briefs concise; link designs/logs and related IDs without copying history.
No automatic split, attachment move or historical trace rewrite is performed.

Views use the same precedence for context, task start and hooks: explicit view,
PINNI_CONTEXT_VIEW, session view, execute. Task start returns the selected task
and binding, not historical events. Context and hooks use the following projections:

- **execute**: metadata, PRD and Plan. Per session, select the latest non-handoff
  event, latest nonempty non-handoff evidence and latest handoff, deduplicated by
  event. Include narratives, human name, reportedChecks, files, blockers, tried
  (objective attempted approaches and measured outcomes), unverified and next
  (non-binding advice from predecessor) where available. Omit platform and agent.
- **verify**: metadata and PRD, without Plan or raw Quick files. Exclude handoffs
  before selecting status and evidence, including when a handoff was the only
  event. Trace hints are limited to revision, collected.baseCommit, reportedOnly,
  files, blockers and unverified. Omit narratives, actors, tried, next, reportedChecks
  and arbitrary evidence fields. A bare done event does not hide prior evidence.
  In CLI `context <id> --view verify`, when inside a Git repository with a valid
  base commit (from `--base` or trace `collected.baseCommit`) and `--no-git-diff`
  is not set, CLI attaches a separate read-only `gitDiff` summary (up to 50 files,
  excluding `.pinni/`) computed live from Git so reviewers can compare actual
  changes against acceptance criteria without relying on self-reported file lists.
- **full**: include every event's reference, actor, original collected fields,
  rawEvidence and normalized evidence with a field index. Prefer recent evidence
  when space is tight. Read snapshots and omitted events at the referenced
  `trace/<session>.jsonl#<seq>`. Sequence is local to that session.

Keep reports out of the PRD. In Quick and Standard documents, verify recognizes
consecutive trailing report lists under `## 完成情况` or `## 当前状态`, or a
standalone `当前检查：` line after a blank line, only after an explicit acceptance
marker (`## 验收`, `## 验收标准` or `验收：`). Fenced examples and ordinary requirements
remain intact. This is a read projection; the original revision, document,
and old traces do not change. Views guide independent review, not access control.

Recall reads only project.md under .pinni, Markdown specs, root README*.md
and Markdown/MDX in docs/ or doc/. No index files are persisted. Recall uses
weighted phrases, CJK runs and bigrams, English identifiers (matched at
component boundaries, never arbitrary substrings) and headings;
return at most two sections per document. Fenced headings do not split sections.
Superseded sources rank lower. A `superseded_by` link can cross scopes for
metadata lookup only (chunk-reading only the first 30 lines, not blocked by the
300-document content scan cap); cycles, >3 hops and missing successors emit
warnings. Invalid `superseded_by` targets emit a warning while keeping the
document itself searchable. Scan at most 300 documents, each at most 256 KiB.
Skipped, invalid or linked documents produce warnings and set incomplete. Direct
unsafe reads fail.

Both commands return `results`. Default excerpt budgets are 3000 Unicode code
points for recall and 4000 for read, shared across results. References use
`path:start-end#xxxxxxxx` with POSIX paths, inclusive 1-based lines and the
first eight hex digits of the LF-normalized range hash (join lines with LF).
Long sections reference a window around the match. For an oversized line,
`path:start-end@N#xxxxxxxx` also gives a zero-based Unicode code-point offset
into the range. Readers also accept historical whole-document revisions.
If the file is gone, the range is invalid or the version no longer matches,
return `ref`, `stale: true`, `reason` (`missing`, `out_of_range` or `modified`),
and `superseded` / `superseded_by` when the existing target is superseded—never
replacement text at a shifted location. Rerun recall instead.

Native plan mode is authoritative. Shared guidance and --read-only/PINNI_READ_ONLY
prevent CLI persistence when supplied. Hooks never write regardless of mode.
The main agent imports confirmed Plan text when writes resume. Native goals are
invoked by the main agent only with explicit intent and host capability, never
by a subprocess pretending to execute a slash command.

## Git

Shared settings never grant permission. Policy is keyed by local Git identity,
with records/task scope and session/task/repo-user duration. Grant requires an explicit local session and human consent. Inferred bindings cannot exercise a session grant or resolve concurrent commit identities. An agent must not self-authorize.

Only checkpoint/handoff/finish may attempt a commit. Existing staged changes,
merge conflicts, stale task snapshots or ambiguous code attribution cause a
skip while keeping records. Code files require the same task, unchanged base HEAD, explicit start-time attribution
and explicit checkpoint-time selection. Initially dirty files are ineligible.
This cannot determine who edited the same file after start; shared editing
requires manual commit. `--changed` records evidence only; it never selects files
for a commit. No git add ., force-add, auto-push or arbitrary shell.

Normal Git hooks run. A failed commit leaves a local retry receipt plus its
staged files. Retry is allowed only when the index and file bytes match that
receipt; unrelated staged work still prevents commit.

## Migration and updates

Only the source checkout contains scripts/migrate-to-pinni.mjs. Stop old
writers first. Preview is read-only. Apply refuses collisions, links, old
locks, incomplete transactions and conflicting plans. Directory rename is
separate from the recoverable content transaction. Old transaction logs move
to local backup; old grants cannot authorize Pinni commits. Preserve original
trace bytes and paths, attachments and unknown task metadata. Current document
revisions change with their paths. Configuration is backed up under history.
Migration recognizes standalone `tll hook` and `trellis-lite hook` commands,
keeps unrelated hooks, and rejects mixed commands, unverified managed blocks,
file-valued parent paths, duplicate targets and conflicting custom rules before
renaming. Remove a legacy block manually only after saving any custom text
outside the markers. The CLI does not ship migration code.

Template updates protect edited blocks and retain external rules. Explicit
`--root-gitignore` or `--no-root-gitignore` takes precedence over the manifest's
`rootGitignore` boolean, then the default (true). The chosen value persists on
apply only. Opting out leaves the root file untouched. Custom rules in
`.pinni/.gitignore` are not rehashed as a template; only a missing local ignore
rule is appended.

## Local user registration

CLI init accepts -u/--user. First initialization falls back to Git user.name;
subsequent init preserves the registered name unless -u is explicit. A missing
or blank name fails before initialization with an actionable error. update does
not register or change a user. Global --actor is a temporary task/session override,
not an alternative registration option for init.

The UTF-8 .pinni/.local/user.json stores schemaVersion: 1 and name. Core validates
and serializes it; CLI resolves Git fallback. Registration joins the same locked,
recoverable transaction as template changes, outside the shared template manifest.
Dry-run/native read-only modes cannot persist it. Names do not grant permissions,
change Git config, create sessions or rewrite existing actor/trace history.

Actor precedence for new tasks/sessions: explicit --actor, selected session,
registered project-local name, Git user.name. Invalid stored names fail closed;
an explicit init -u can repair registration. Existing sessions retain their actor.
