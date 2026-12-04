# Bostan MCP Server

Model Context Protocol server for Bostan.

This package is a thin MCP wrapper over the existing Bostan REST API. It does
not talk to the database directly and it does not reimplement business logic.

## Authentication

The server reads its configuration from environment variables (`BOSTAN_*` takes priority over legacy `PAPERCLIP_*` compatibility aliases):

- `BOSTAN_API_URL` (legacy: `PAPERCLIP_API_URL`) - Bostan base URL, for example `http://localhost:3100`
- `BOSTAN_API_KEY` (legacy: `PAPERCLIP_API_KEY`) - bearer token used for `/api` requests
- `BOSTAN_COMPANY_ID` (legacy: `PAPERCLIP_COMPANY_ID`) - optional default company for company-scoped tools
- `BOSTAN_AGENT_ID` (legacy: `PAPERCLIP_AGENT_ID`) - optional default agent for checkout helpers
- `BOSTAN_RUN_ID` (legacy: `PAPERCLIP_RUN_ID`) - optional run id forwarded on mutating requests

Inside an active heartbeat, Bostan injects `BOSTAN_RUNTIME_TOOLS_*` alongside the compatible `PAPERCLIP_RUNTIME_TOOLS_*` variables. They enable the run-scoped `connections_search` and `connection_request` tools and expire with the run.

## Usage

This Bostan workspace package is private and has no published npm binary.
Build and start its stdio entrypoint from the repository root:

```sh
pnpm --filter @bostan/mcp-server build
node packages/mcp-server/dist/stdio.js
```

## Tool Surface

Canonical Bostan tools are registered under `bostan*` names (with `paperclip*` compatibility aliases delegating to the same handlers):

Run-scoped connection tools:

- `connections_search`
- `connection_request`

Read tools:

- `bostanMe`
- `bostanInboxLite`
- `bostanListAgents`
- `bostanListSkills`
- `bostanGetAgent`
- `bostanListIssues`
- `bostanGetIssue`
- `bostanGetHeartbeatContext`
- `bostanListComments`
- `bostanGetComment`
- `bostanListIssueApprovals`
- `bostanListDocuments`
- `bostanGetDocument`
- `bostanListDocumentRevisions`
- `bostanListProjects`
- `bostanGetProject`
- `bostanGetIssueWorkspaceRuntime`
- `bostanWaitForIssueWorkspaceService`
- `bostanListGoals`
- `bostanGetGoal`
- `bostanListApprovals`
- `bostanGetApproval`
- `bostanGetApprovalIssues`
- `bostanListApprovalComments`

Write tools:

- `bostanCreateIssue`
- `bostanUpdateIssue`
- `bostanCheckoutIssue`
- `bostanReleaseIssue`
- `bostanAddComment`
- `bostanSuggestTasks`
- `bostanAskUserQuestions`
- `bostanRequestConfirmation`
- `bostanRequestCheckboxConfirmation`
- `bostanUpsertIssueDocument`
- `bostanRestoreIssueDocumentRevision`
- `bostanControlIssueWorkspaceServices`
- `bostanCreateApproval`
- `bostanLinkIssueApproval`
- `bostanUnlinkIssueApproval`
- `bostanApprovalDecision`
- `bostanAddApprovalComment`

Escape hatch:

- `bostanApiRequest`

`bostanApiRequest` is limited to paths under `/api` and JSON bodies. It is
meant for endpoints that do not yet have a dedicated MCP tool.
