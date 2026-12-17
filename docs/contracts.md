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
Hooks are opt-in and read-only.

## Task and document versions

- Task statuses: draft, doing, blocked, done, cancelled. They do not imply tests.
- Quick: YAML frontmatter plus PRD and Plan separated by `<!-- pinni:plan -->`.
  Accept `<!-- tll:plan -->` when reading and emit the new separator on edits.
- Standard: task.json, prd.md and plan.md in the same stable directory.
- Unknown metadata survives writes. Identity/creator/creation time are immutable.
- Explicit expand only. Reject competing formats and existing expansion targets.
- Document revision is SHA-256 over sorted relative paths and LF-normalized text.
- Update/expand/checkpoint require an expected revision. A stale writer fails.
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
An explicit binding to another task fails with SESSION_MISMATCH.

## Context and native tools

Small local fixes, read-only work and standalone documentation of knowledge do
not require a task. New deliverables and cross-session work do. The embedded
collaboration guide covers host delegation. Shared records travel through
authorized Git operations; .pinni/.local stays on this device.

Selection: explicit ID, then local session binding, otherwise active candidates only
(draft/doing/blocked). Closed tasks remain accessible by explicit ID or task list.
Read paths never create local state. Default budget is 16 KiB of compact JSON;
the shared YAML contextBudget or explicit --budget can change it. Under pressure,
reserve all references, then pack complete content by priority: project, task files,
explicit specs, the optional spec/index.md, trace summaries. Skip oversized content without evicting later small
items. The index warns above 1200 bytes. Other specs require explicit paths; task attachments and other tasks'
bodies are not auto-loaded. Oversized documents are omitted in full with path/hash,
not silently truncated through acceptance criteria. References alone may exceed a
tiny budget, in which case the command reports an error. JSON escaping and UTF-8
bytes count toward the budget; it is not a token count or a limit on the hook preamble.

Context warns when combined PRD/Plan text exceeds 8 KiB, independent of output
budget. This is advisory, not a size rejection or proof of multiple deliverables.
Keep briefs concise; link designs/logs and related IDs without copying history.
No automatic split, attachment move or historical trace rewrite is performed.

Per session, retain the latest non-handoff event, latest nonempty evidence
and latest handoff, deduplicated by event. JSONL references identify the exact
sequence, including verification preceding a bare done event. No cross-session
causality is inferred. Priority: explicit view, PINNI_CONTEXT_VIEW, session
view, execute. Execute includes the plan but omits platform and agent. Verify
uses metadata and PRD only; trace hints contain revisions, base commits, files,
unverified items and reported checks, never event narratives or actor data.
Full adds the complete actor and an evidence field index. Raw snapshots remain
in the trace. None of these views is an authorization boundary.

Recall reads only project.md under .pinni, Markdown specs, root README*.md
and Markdown/MDX in docs/ or doc/. No index files are persisted. References
use POSIX path, inclusive 1-based line range and eight hex digits of the
LF-normalized document revision. A stale read never returns replacement text.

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
requires manual commit. No git add ., force-add, auto-push or arbitrary shell.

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
Template updates protect edited blocks and retain external rules. The CLI
does not convert old projects or ship migration code.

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
