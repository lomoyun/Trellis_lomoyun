# Upstream relationship

This independent fork starts at `88f4834449da9b4f607ec05e322408a0aa66f2ce`
of Trellis (0.6.16). Original history, LICENSE and COPYRIGHT are retained.

Upstream: https://github.com/mindfold-ai/trellis.git

Compare commits after the baseline. Prefer selective, reviewed ports. Record
the upstream commit and its adopted / rewritten / skipped disposition here.
Do not merge workflow, channel or sub-agent machinery automatically.

## Evaluated commits

| Commit | Disposition | Reason |
| --- | --- | --- |
| 88f4834449da9b4f607ec05e322408a0aa66f2ce | Baseline | Trellis 0.6.16 source |

The Lite CLI never fetches upstream. Repository maintenance is a separate,
explicit developer operation. Both packages are private; inherited publishing
workflows and release scripts have been removed from the active tree.

## Independent repository

[lomoyun](https://github.com/lomoyun) maintains Pinni independently in
[Trellis_lomoyun](https://github.com/lomoyun/Trellis_lomoyun). In this fork,
`origin` refers to that repository and `upstream` to Mindfold's Trellis.

## Branch roles

`main` is the Pinni product branch. It integrates `lomoyun/pinni-next-lite`
while retaining the old upstream mirror at `6d2008d4` in its first-parent
history. Use `upstream/main`, not this fork's `main`, for comparisons with
Trellis.

The four upstream commits after the fork point through `6d2008d4` concern
Trellis's active-task fallback, Pi subagent prompts, SQLite memory reader and
task-tree archive handling. Their history is preserved. The Pinni tree omits
those retired modules, their tests and the associated Trellis task records.

`tll-lite` retains the earlier Lite implementation and task history. Future
upstream changes are reviewed individually; no automatic sync or push is
configured.
