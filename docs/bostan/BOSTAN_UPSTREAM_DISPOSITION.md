# Bostan Upstream Disposition Ledger

**Status: NOT COMPLETE.** No post-import upstream feature is marked as ported or excluded by this initial comparison.

## Pinned source revisions

| Role | Repository | Revision | Evidence |
| --- | --- | --- | --- |
| Imported donor baseline | `paperclipai/paperclip` | `2e38649341815fa7f58195e2fa60e2e89e72e4ce` | `FOUNDATION_AND_MIGRATION.md`; tree SHA below. |
| Bostan import snapshot | `TheHalfMoon/Bostan` | `2bedb09cb20a66fbb9725080a97f7358987e54f1` | Complete authorized snapshot commit. |
| Latest donor master observed 2026-12-03 | `paperclipai/paperclip` | `9aaeae40bfd39b234a09659fb429cee5f46eb643` | `git ls-remote` / GitHub API. |

The donor baseline and Bostan import commit have identical tree SHA `175fab5b9d7697e556455a47ad6d4bd698d3db94`. Bostan history is a source snapshot and has no shared ancestry with upstream master; a normal merge or broad cherry-pick is not a safe synchronization method.

## Delta size and limits

- Upstream master is 3,248 commits ahead of the imported baseline.
- GitHub compare returns at most 250 commits and 300 changed paths for this request, so it cannot serve as the complete path or commit ledger.
- Recursive tree entries (files and directories) grew from 12,842 at import to 18,107 at current master. Entry deltas include `server` +1,956, `tests` +1,454, `packages` +823, `scripts` +198, `doc` +266, and `ui` +355. These are tree-entry counts, not implementation or file counts.
- The sampled upstream changes include cloud trial/provider setup that may enable a starter inference key. That path must be excluded unless it can be made optional and proven compatible with Bostan's local-first, zero-cost defaults.

## Disposition

| Change set | Classification | Evidence / next action |
| --- | --- | --- |
| Complete imported source snapshot at `2e386493` | Already imported | Exact tree SHA match with Bostan import commit. |
| Upstream commits after `2e386493` through `9aaeae40` | Unreviewed | Generate a complete path/commit diff from an upstream-only checkout pinned to both revisions. Compare features against current Bostan before porting. |
| Cloud trial or starter-key changes | Exclude pending review | Inspect provider, network, authentication, billing, and default-selection behavior; do not port a mandatory hosted/paid dependency. |
| Security fixes, migrations, runtime adapters, UI, tests, docs, and packaging in the remaining delta | Unreviewed | Group by subsystem, review exact source diffs and licenses, then record each feature with a commit/path and one of: already implemented, ported, adapted, independently implemented, justified exclusion, or demonstrated blocker. |

## Reproducible next comparison

Use a disposable upstream-only clone; pin `2e38649341815fa7f58195e2fa60e2e89e72e4ce` and `9aaeae40bfd39b234a09659fb429cee5f46eb643`. Produce `git log --name-status` and `git diff --no-renames --name-status` artifacts there, then compare each path group with Bostan's import baseline and current tree. Keep that inventory immutable and port reviewed changes in a separate Bostan branch. Do not merge the upstream branch into Bostan.
