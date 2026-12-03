# Bostan Rename and Compatibility Matrix

This matrix distinguishes first-party product names from identifiers that must remain readable for existing data, integrations, or legal attribution. “Open” means the full transformation is not complete.

| Area | Bostan primary identity | Existing donor identifier | Migration / compatibility decision | Status |
| --- | --- | --- | --- | --- |
| CLI command | `bostan` | The inherited managed Git-install code still writes a `paperclipai` shim and resolves `node_modules/paperclipai/dist/index.js`; `.paperclip/cli` remains the managed-store location. | Production npm install/update refuses before registry access. The separate local-source installer uses Bostan names. Do not rename the legacy managed store or shim in place until an idempotent compatibility migration preserves existing services and installs. | Open; old managed Git-install identity is not migrated. |
| CLI package | `bostan` | Dormant npm code still targets `paperclipai` | Default production paths are blocked by `assertPublishedPackageAllowed`; tests verify the guard runs before network access. Replace dormant code only as part of a reviewed Bostan distribution plan. | No distribution channel; safely refused. |
| Workspace packages | `@bostan/*` | Inherited scopes may remain in generated metadata and tools | Rename only packages owned by this repository; preserve third-party package scopes and migration readers. | Open; inventory required. |
| Environment | `BOSTAN_*` | `PAPERCLIP_*` | Bostan-first precedence and a legacy fallback are implemented for the CLI JWT and tool-action secrets; generated values are written under both names until the server stops requiring legacy names. Never log secret values. | Partial; general CLI/server variable mapping and deprecation are still open. |
| Config files | `bostan.config.*` | `.paperclip` and `paperclip.config.*` | New writes use Bostan names; discover and migrate old paths atomically, retaining source data until verification succeeds. | Open. |
| User data paths | `.bostan` | `.paperclip` | Do not rename by moving/deleting the old directory. Add idempotent migration, backup/recovery, permissions, and restart tests first. | Open. |
| GitHub check runs | `Bostan Review` desired future name | `Paperclip Review` currently emitted | Preserve the current check until a dual-publish/branch-protection migration is implemented and verified. Setup guidance must match the emitted name. | Compatibility exception. |
| Database and API | New Bostan identifiers for new schemas/contracts | Existing table names, IDs, API fields, migration history | Preserve persisted identifiers and compatibility readers; introduce forward migrations and stable API aliases only where needed. | Open audit. |
| Desktop identity | Bostan app name, executable, bundle, installer, tray and notification IDs | Historical identifiers may exist in installed data or updater channels | New installs use Bostan metadata; upgrades must find old state and preserve it. | Installed artifact audit open. |
| Hosted services | Local Bostan defaults; configured Bostan-owned service only | Donor domains and inherited endpoint variables | No implicit donor endpoint. Require explicit configuration and verify service ownership before presenting a Bostan brand. | Open. |
| Legal/source provenance | Bostan product identity | Required MIT license/copyright and donor source revision | Keep required notices and accurate provenance; never present upstream work as Bostan-authored. | Required exception. |
| External providers | Provider's actual name | Names such as OpenAI, GitHub, Ollama | Retain technically necessary third-party names and truthful attribution. | Expected. |

No global search-and-replace is approved by this matrix. Each row requires its own migration and regression evidence before closure.
