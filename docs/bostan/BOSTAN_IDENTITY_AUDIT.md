# Bostan Identity Audit

**Status: INCOMPLETE — not release-qualified.** This is an evidence-backed audit in progress, not a claim that all donor identity has been removed.

## Scope and provenance

- Target product and repository: Bostan, `TheHalfMoon/Bostan`.
- Imported donor: `paperclipai/paperclip` revision `2e38649341815fa7f58195e2fa60e2e89e72e4ce`.
- Bostan source snapshot: commit `2bedb09cb20a66fbb9725080a97f7358987e54f1`; its tree SHA is `175fab5b9d7697e556455a47ad6d4bd698d3db94`, matching the donor revision's tree.
- Donor `master` pinned for the current inventory: `24e095c160aec0f7381b72bcc915df09b22dc7e2`.
- Bostan's imported snapshot has no shared Git ancestry with donor master. GitHub's compare response is capped at 250 commits and 300 paths; its output is not a complete upstream disposition.

## Verified identity surfaces

| Surface | Evidence | State |
| --- | --- | --- |
| CLI package and executable | `cli/package.json` is named `bostan` and exposes `bostan`; `cli/src/index.ts` uses `.name("bostan")`. | Bostan primary name exists. |
| Desktop UI metadata | Existing UI brand gate checks Bostan title, web manifest, and canonical status artwork. | Partial surface gate only. |
| GitHub review check | `server/src/services/chat-github-checks.ts` and `chat-github-reviews.ts` currently publish `Paperclip Review`. | Temporary compatibility identifier; branch protections can depend on this exact name. Setup guidance must match it. |
| CLI package installation/update | The inherited npm install/update implementation still contains `paperclipai` registry code, but production entry points call `assertPublishedPackageAllowed` before any command; tests verify refusal before registry access. Explicit Git installs also reject `paperclipai/*`. | No Bostan npm distribution is available. Default CLI install/update are safely refused; remove or replace the dormant donor implementation only when Bostan distribution is designed. |
| Environment and user data | CLI secret helpers now prefer `BOSTAN_AGENT_JWT_SECRET` and `BOSTAN_TOOL_ACTION_SIGNING_SECRET`, retain legacy `PAPERCLIP_*` reads, and dual-write generated secrets for the current server. Other CLI/server environment names and `.paperclip` paths remain inherited. | Secret alias source change requires hosted CLI regression tests. Broader BOSTAN-first mapping and data-path migration remain open; preserve existing secrets and user data. |
| Cloud naming and ownership | Bostan UI copy names Bostan Cloud while configuration uses inherited `PAPERCLIP_CLOUD_API_ORIGIN`. | Operator ownership and endpoint behavior need verification before advertising as Bostan-operated. |
| Built artifacts | The retained Windows installer reports product name Bostan and version 0.3.1. The retained unpacked ASAR reports package `@bostan/desktop` and product Bostan, with no inherited names in its 13 manifest entries. | The app executable still carries Electron PE metadata. The bundled runner executable still has the inherited filename. This sample predates the current qualification candidate. |
| Background service setup | Setup now checks local executables and cached payloads without fetching the inherited npm or Git distribution. The current CLI prefers `BOSTAN_SHIM_PATH` and accepts the old override for existing services. | Canonical service labels and a qualified standalone Bostan service executable are still open. |

## Review findings addressed in this workstream

- GitHub setup instructions now name the check that the service actually publishes and explain why its legacy name is retained.
- The Grok bot Storybook journey now expects the Bostan-facing reply text.
- A focused prompt regression assertion covers the published check name.

The identity scanner and UI prompt tests passed locally. Hosted workflow [47106903804](https://github.com/TheHalfMoon/Bostan/actions/runs/47106903804) passed the CLI workspace shard and typecheck for `abbd71c4d46fba3d494fb01080ad4653ea9748df`. The local service and adapter follow-ups require checks on their own commits. The general install/update, environment, data-path, cloud-ownership, artifact, and full-tree audits remain open.

## Automated identity scan

`scripts/bostan-identity-audit.mjs` scans tracked paths and text content for donor wordmarks, package names, and environment names. It supports explicit artifact paths, reports exact path/line/token findings, applies only path-scoped entries from the JSON exception list, and exits nonzero for unresolved matches or incomplete coverage. It skips tracked symlinks, binary files, and files larger than 8 MiB, records coverage gaps and skip counts, and does not read files above the size bound. A requested missing, unreadable, directory, or symlink artifact is recorded as a scan error and makes coverage incomplete.

A bounded working-tree scan completed on 2026-12-03 before the secret-alias change: 12,738 tracked files; 12,556 text files; 182 binary files skipped; zero oversized files, symlinks, or scan errors; 182 coverage gaps; 68,763 token/path findings; 74 accepted exception matches; and 68,689 unresolved findings. Findings are token/path occurrences, not unique lines or individual code defects. The scan exits nonzero because both unresolved identity debt and binary coverage gaps remain. The 6 scanner tests pass on Node 24.19.0. Repeat the scan against the exact final source commit and disposition every finding before release qualification.

Pass an Electron `app.asar` path explicitly to scan packed text and member names. The report identifies each member as `app.asar!/directory/file`. The reader opens the archive read-only and limits each header to 1 MiB, each member read to 8 MiB, total member reads to 32 MiB, and traversal to 4,096 entries. It marks malformed, unindexed, skipped binary, unpacked, and linked content as gaps. Supply unpacked files individually when their content needs scanning. ASAR coverage does not verify executable resources, archive signatures, or installer metadata.

## Required next gates

1. When Bostan distribution is authorized, add a Bostan-owned install/update source and replace dormant donor npm code; keep old installer/data paths readable until a tested migration exists.
2. Implement Bostan-first environment names with defined precedence and regression coverage for legacy `PAPERCLIP_*` inputs.
3. Review each remaining first-party string and endpoint, classifying it as renamed, necessary compatibility, required legal/provenance, external-provider identity, or unresolved.
4. Inspect packaged bundles and installers, website/docs builds, generated manifests, and runtime defaults.
5. Run independent identity review and all applicable tests on the exact commit.

See [BOSTAN_RENAME_MATRIX.md](./BOSTAN_RENAME_MATRIX.md), [BOSTAN_IDENTITY_EXCEPTIONS.json](./BOSTAN_IDENTITY_EXCEPTIONS.json), and [BOSTAN_UPSTREAM_DISPOSITION.md](./BOSTAN_UPSTREAM_DISPOSITION.md).
