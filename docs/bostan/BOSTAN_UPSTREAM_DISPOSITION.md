# Bostan Upstream Disposition Ledger

**Status: NOT COMPLETE.** The source inventory is complete for this pinned range. Individual changes still need a disposition and verification.

## Pinned source revisions

| Role | Repository | Revision | Evidence |
| --- | --- | --- | --- |
| Imported donor baseline | `paperclipai/paperclip` | `2e38649341815fa7f58195e2fa60e2e89e72e4ce` | `FOUNDATION_AND_MIGRATION.md`; tree SHA below. |
| Bostan import snapshot | `TheHalfMoon/Bostan` | `2bedb09cb20a66fbb9725080a97f7358987e54f1` | Complete authorized snapshot commit. |
| Latest donor master observed 2026-12-03 | `paperclipai/paperclip` | `24e095c160aec0f7381b72bcc915df09b22dc7e2` | Official remote and upstream-only Git history. |

The donor baseline and Bostan import commit have identical tree SHA `175fab5b9d7697e556455a47ad6d4bd698d3db94`. Bostan history is a source snapshot and has no shared ancestry with upstream master; a normal merge or broad cherry-pick is not a safe synchronization method.

## Delta size and limits

- The pinned range contains 3,268 commits and 10,373 changed paths. These were enumerated with Git from the upstream-only clone. A changed path may be added, modified, or removed.
- GitHub compare returns at most 250 commits and 300 changed paths for this request, so it cannot serve as the complete path or commit ledger.
- The earlier snapshot at `9aaeae40` contained 18,107 recursive tree entries, compared with 12,842 at import. That snapshot's entry deltas included `server` +1,956, `tests` +1,454, `packages` +823, `scripts` +198, `doc` +266, and `ui` +355.
- The sampled upstream changes include cloud trial/provider setup that may enable a starter inference key. That path must be excluded unless it can be made optional and proven compatible with Bostan's local-first, zero-cost defaults.

## Disposition

| Change set | Classification | Evidence / next action |
| --- | --- | --- |
| Complete imported source snapshot at `2e386493` | Already imported | Exact tree SHA match with Bostan import commit. |
| Upstream commits after `2e386493` through `24e095c1` | Inventoried, review in progress | Compare each change against Bostan. The inventory alone does not establish feature parity. |
| Task driver default concurrency, donor `cc2e1d9d43ae210a13ee291d8ef9d41643910757` | Adapted locally, awaiting integration | Bostan commit `62b07667703ba9c82b2ff7389e070da6df160976` applies declared driver defaults at agent creation and preserves explicit limits. Focused hiring, validation, runtime selection, UI and portability tests passed. |
| Task workspace API identifiers, donor `4363be6069a355874fb2a52b19b2b980c66bdeef` | Adapted locally, awaiting integration | Bostan commit `c56e15e5b2962942eae436ea87c8097e183463db` accepts case-insensitive issue identifiers and returns 404 for unknown or malformed references. The embedded PostgreSQL API test reproduced the old 500 response and passed after the change, including persistence of the updated selection. |
| Retired remote workspace reservation result, donor `917a38efd77bcec758fb547a032058bb766db620` | Blocked by dependency review | The reservation service changed by the donor is absent from Bostan main. Review the remote workspace storage prerequisite against local-first requirements before adapting the result. |
| Restart of a continued provider session, donor `49165825a003ff8269117f56d11ee51380e799de` | Pending compatibility review | The donor assumes durable authority and remote prepared workspace state. Compare those assumptions with Bostan's independent native restart recovery implementation before adapting it. |
| Cloud trial or starter-key changes | Exclude pending review | Inspect provider, network, authentication, billing, and default-selection behavior; do not port a mandatory hosted/paid dependency. |
| Security fixes, migrations, runtime adapters, UI, tests, docs, and packaging in the remaining delta | Unreviewed | Group by subsystem, review exact source diffs and licenses, then record each feature with a commit/path and one of: already implemented, ported, adapted, independently implemented, justified exclusion, or demonstrated blocker. |

## Reproducible next comparison

Run these commands in a disposable upstream-only clone. Review each subsystem against the current Bostan implementation and port reviewed changes on separate branches.

```sh
git log --topo-order --reverse --format='%H%x09%s' 2e38649341815fa7f58195e2fa60e2e89e72e4ce..24e095c160aec0f7381b72bcc915df09b22dc7e2
git diff --no-ext-diff --no-renames --name-status 2e38649341815fa7f58195e2fa60e2e89e72e4ce..24e095c160aec0f7381b72bcc915df09b22dc7e2
```
