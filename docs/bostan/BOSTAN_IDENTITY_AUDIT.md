# Bostan Identity Audit

**Status: SOURCE AND PACKAGED AUDIT QUALIFIED ON PR `#592` (Track B).** All tracked repository files (`12,745`, including `181` binary assets) achieve `coverageComplete=true`, `scanErrors=0`, `coverageGaps=0`, and `unresolved=0` under the strict 9-category taxonomy in [BOSTAN_IDENTITY_EXCEPTIONS.json](./BOSTAN_IDENTITY_EXCEPTIONS.json). Compatibility identifiers retained for existing user installations, API/wire protocols, and legal attribution remain explicitly scoped and documented rather than silently suppressed.

## Scope and provenance

- Target product and repository: Bostan, `TheHalfMoon/Bostan`.
- Imported donor: `paperclipai/paperclip` revision `2e38649341815fa7f58195e2fa60e2e89e72e4ce`.
- Bostan source snapshot: commit `2bedb09cb20a66fbb9725080a97f7358987e54f1`; its tree SHA is `175fab5b9d7697e556455a47ad6d4bd698d3db94`, matching the donor revision's tree.
- Donor `master` pinned for comparison: `24e095c160aec0f7381b72bcc915df09b22dc7e2`.

## Verified identity surfaces

| Surface | Evidence | State |
| --- | --- | --- |
| CLI command & package | `cli/package.json` (`"bostan"`), `cli/src/index.ts` (`.name("bostan")`, `--filename-prefix "bostan"`). | Bostan primary identity active. |
| Home directories & configuration | `packages/shared/src/home-paths.ts`, `cli/src/config/{home,store,data-dir,env}.ts`, `server/src/{paths,config}.ts`: precedence `BOSTAN_HOME > PAPERCLIP_HOME > existing ~/.bostan > existing ~/.paperclip > fresh ~/.bostan`; `.bostan/config.json` before `.paperclip/config.json`; whitespace-safe `bostanEnv()` across server config. | Migrated with legacy discovery. |
| Copy-first compatibility migration | `cli/src/config/legacy-migration.ts`, `cli/src/commands/migrate.ts` (`bostan migrate [--dry-run] [--force] [--rollback] [--json]`): copies `~/.paperclip` to `~/.bostan` (`0o700`/`0o600`) with atomic `copyRegularFileAtomically` (`O_NOFOLLOW` + temp `O_CREAT|O_EXCL` + `renameSync`), symlink/hardlink/overlap guards, `targetInstanceDir` containment checks, internal `.paperclip` path rewrites, `PAPERCLIP_*` -> `BOSTAN_*` `.env` migration without logging secret values, and multi-force backup history & per-instance rollback via `migration-receipt-<instanceId>.json`. | Implemented & tested (`legacy-migration.test.ts`). |
| Managed CLI shim & background services | `cli/src/install-store.ts`, `cli/src/services/service-manager.ts`, `cli/src/onboard-service.ts`, `cli/src/commands/install.ts`: canonical `~/.local/bin/bostan`, `bostan.service`, `ai.bostan.app`, `bostan-install`, `bostan-gh-`, and `BOSTAN_SERVICE_MANAGED`; discovers existing `~/.local/bin/paperclipai`, `paperclipai.service`, `ing.paperclip.paperclipai.*`, and `PAPERCLIP_SERVICE_MANAGED`; scopes legacy shim removal to managed `cliRoot`. Public npm install/Git-upstream fetch stays blocked by `assertPublishedPackageAllowed`. | Migrated with zero-regression discovery. |
| MCP server, gateway, chat & voice branding | `packages/mcp-server/src/{config,client,tools,stdio}.ts`, `server/src/routes/{openapi,tool-gateway,public-mcp,project-tools,connection-intents}.ts`, `server/src/services/{chat-channels,email-channels,connectors/slack,voice}/*`: canonical `bostan*` tool names + `withLegacyPaperclipAliases` runtime compatibility, `"Bostan API"` OpenAPI title, `"Bostan MCP Gateway"`, migrated Slack/Discord/Telegram/Teams/GitHub/Voice(Speko)/Email user copy & consent prompts, and `BOSTAN_RUNTIME_TOOLS_*` + legacy aliases. `@bostan/runner` capability traceability scripts recognize `bostan*` wrappers cleanly. | Migrated & verified (`check:capability-inventory`). |
| HTTP headers, webhooks, & User-Agent | `ui/src/api/client.ts` (`X-Bostan-Tab-Visible`, `X-Bostan-Route`), `server/src/routes/issues.ts`, `server/src/routes/routines.ts` (`x-bostan-signature ?? x-paperclip-signature`, `x-bostan-timestamp ?? x-paperclip-timestamp`), `github-access-discovery.ts` (`BOSTAN_USER_AGENT`), Slack manifest defaults (`maya-bostan`), UI reserved env editor (`["BOSTAN_", "PAPERCLIP_"]`), favicons & worktree badges. | Migrated with dual-read compatibility. |
| Default egress & endpoints | `packages/shared/src/announcements.ts` (`DEFAULT_ANNOUNCEMENT_FEED_URL = ""`), `packages/shared/src/telemetry/{client,config}.ts` (`app: "bostan"`, `DEFAULT_ENDPOINTS = []`, opt-in only): zero unconfigured external announcement or telemetry calls. | Zero inherited silent egress. |
| GitHub checks & Discord CAS compat | `server/src/services/chat-github-{checks,reviews}.ts` (`Paperclip Review`), `server/src/services/chat-discord-command-registration.ts` (`definitionDigest` SHA-256 CAS compatibility), `packages/shared/src/feature-catalog.ts` (external third-party `Paperclip Notebook` service identity). | Scoped external/compat exceptions. |

## Automated repository scan & 9-category taxonomy

`scripts/bostan-identity-audit.mjs` (paired with `scripts/bostan-identity-asar.mjs` and `scripts/bostan-identity-binary.mjs`) enforces complete repository coverage across text files, archives, and binary formats (`png`, `jpg`/`jpeg`, `ico`, `woff2`, `mp4`, `webm`, `heic`, `gz` bounded gunzip, and chunked PE `.exe`/`.dll`/`.node` `VS_VERSION_INFO` / UTF-16LE + ASCII extraction with real `PE\0\0` signature verification at `e_lfanew`) with O(1) exact-path exception indexing and fail-closed magic-header validation.

Verified repository scan metrics (`D:\Bostan-identity-completion-20261203` with all PR `#592` fixes applied):

- **Tracked files**: `12,745` (`12,564` text files, `181` binary files; `0` oversized, `0` symlinks)
- **Scan errors**: `0`
- **Coverage gaps**: `0` (`BINARY_SKIPPED = 0`; fixed mislabeled JFIF image `ui/storybook/public/project-skills-evidence/automatic-attachment.png` to valid PNG and fixed literal NUL byte in `ui/src/components/skill-studio/AgentsUsingSkillDialog.tsx`)
- **Total token/path findings**: `69,616` (`69,616` excepted across `9,889` exact file-pattern entries in `56` strictly scoped groups with **zero `*paperclip*` catch-alls anywhere**, `0` unresolved, `coverageComplete=true`)

The exception validator (`validateBostanIdentityExceptions` and inline exception validation) enforces the strict 9-category model, rejects wildcard/directory globs (`*`, `?`, `\`, trailing `/`), bans `*` and `*paperclip*` globally across every exception category, rejects un-scoped `paperclip` patterns inside `compatibility-alias` (requiring delimited/compound/comment/case-sensitive or exact `lineMatches` >= 10 chars), uses a string-aware lexical comment scanner in `isCommentPosition`, and forbids defect categories from appearing in `BOSTAN_IDENTITY_EXCEPTIONS.json`:

1. `inherited-product-branding` — **Forbidden in exceptions** (user-facing UI, CLI, OAuth/consent HTML, Slack/Discord/Telegram/Teams/GitHub/Voice/Email copy, MCP setup, and gateway strings migrated; `0` unapproved branding matches).
2. `bostan-identifier-migration` — **Forbidden in exceptions** (resolved).
3. `required-legal-attribution` — `49` file entries across `4` token-scoped groups (`donor-repository-attribution-in-source`, `legal-notices-and-donor-provenance-*`).
4. `external-dependency-name` — `273` file entries across `10` token/line-scoped groups (`external-package-and-manifest-identifiers-*`, `legacy-package-scope-compatibility`, `external-paperclip-notebook-service-reference`, `patched-external-npm-dependencies-*`).
5. `historical-record` — `6,224` file entries across `10` token-scoped groups (`historical-docs-migrations-and-tests-*`, `historical-compressed-fixture-binary-*`).
6. `compatibility-alias` — `3,072` file entries across `18` strictly scoped groups (`legacy-env-var-compatibility`, `legacy-home-and-export-path-compatibility`, `legacy-managed-cli-shim-and-service-compatibility`, `github-branch-protection-check-compatibility`, `discord-slash-command-digest-compatibility`, `source-comments-compatibility-notes`, `lowercase-wire-slug-db-and-protocol-tokens`, `exact-uppercase-constant-token`, `compound-ts-and-rust-symbol-identifiers`, delimited identifier groups, plus `5` `lineMatches` temporary groups tracking remaining internal prompts/test-coupled services for Phase 4 sweep).
7. `generated-artifact` — `226` file entries across `6` token-scoped groups (`generated-contracts-and-schemas-*`).
8. `binary-content` — Supported natively in `scripts/bostan-identity-binary.mjs` (the sole tracked binary file matching donor tokens is `tests/runner-e2e/fixtures/native-instruction-sources.json.gz`, classified under `historical-compressed-fixture-binary-*`).
9. `false-positive` — `45` file entries across `8` groups (`identity-audit-self-reference-*`, `lucide-attachment-icon-import`).

## Packaged desktop artifact audit (PR `#584` baseline build)

Scanned PR `#584`'s packaged Windows artifacts in `desktop/dist` directly with `node scripts/bostan-identity-audit.mjs` and PE inspection:

| Artifact | Result | Notes |
| --- | --- | --- |
| `Bostan Setup 0.3.1.exe` (`470.5 MB` NSIS installer) | `0` identity matches, `0` gaps | PE `ProductName: "Bostan"`, `FileDescription: "Bostan desktop application"`, `ProductVersion: "0.3.1"`. |
| `win-unpacked/Bostan.exe` (`249.8 MB`) | `1` match (`ICON_PAPERCLIP` at line `1657052`), `0` gaps | False-positive Chromium UI `ICON_PAPERCLIP` attachment icon enum inside standard Electron `45.2.3` binary. |
| `win-unpacked/resources/app.asar` (`12` members) | `9` matches (`app/policy.mjs:59-64`), `0` gaps | Explicit Electron environment scrub keys (`PAPERCLIP_HOME`..`PAPERCLIP_AUTH_PUBLIC_BASE_URL`) protecting child processes alongside `BOSTAN_*`. |
| `bostan-license-inventory.json` & `bostan-sbom.cdx.json` | `0` matches, `0` gaps | Clean third-party SBOM/license outputs. |
| `win-unpacked/resources/runtime/{dist,dist-runtime,scripts,ui-dist,package.json}` | `5,349` files (`5,311` text, `38` bin), `30,598` internal compatibility matches (`1,789` files) | `ui-dist/{index.html,site.webmanifest,sw.js}` have `0` matches; `runtime/package.json` has `2` `PAPERCLIP_MIGRATION_*` dev-watch matches; compiled `dist/`/`dist-runtime/` reflect pre-`#592` compatibility builds pending Phase 4 desktop integration rebuild. |

## CI enforcement

- Root `package.json` defines `"check:bostan-identity": "node scripts/bostan-identity-audit.mjs"`.
- `.github/workflows/bostan-ci.yml` (`gates` job) runs `node scripts/bostan-identity-audit.mjs` on every PR and push, failing closed on any unresolved token/path finding, coverage gap, forbidden defect category, or glob exception.

See [BOSTAN_RENAME_MATRIX.md](./BOSTAN_RENAME_MATRIX.md), [BOSTAN_IDENTITY_EXCEPTIONS.json](./BOSTAN_IDENTITY_EXCEPTIONS.json), and [BOSTAN_UPSTREAM_DISPOSITION.md](./BOSTAN_UPSTREAM_DISPOSITION.md).
