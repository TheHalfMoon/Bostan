import test from "node:test";
import assert from "node:assert/strict";
import { auditBostanIdentityFiles } from "./bostan-identity-audit.mjs";

test("finds donor names in source and configuration content", () => {
  const report = auditBostanIdentityFiles([
    { path: "ui/Home.tsx", contents: "<h1>Paperclip</h1>" },
    { path: "cli/env.ts", contents: "PAPERCLIP_AGENT_JWT_SECRET" },
    { path: "pkg/package.json", contents: "@paperclipai/server" },
  ]);
  assert.equal(report.matchCount, 3);
  assert.equal(report.unresolvedCount, 3);
  assert.deepEqual(report.findings.map((finding) => finding.path), ["ui/Home.tsx", "cli/env.ts", "pkg/package.json"]);
});

test("audits path names as well as file content", () => {
  const report = auditBostanIdentityFiles([
    { path: "skills/paperclip-operations/SKILL.md", contents: "Bostan skill" },
  ]);
  assert.equal(report.matchCount, 1);
  assert.equal(report.findings[0].source, "path");
  assert.equal(report.findings[0].line, 0);
});

test("allows only the exact documented compatibility path and token", () => {
  const exceptions = [{
    id: "github-review-compat",
    match: "Paperclip Review",
    paths: ["ui/setup.ts"],
    category: "external-integration-compatibility",
  }];
  const report = auditBostanIdentityFiles([
    { path: "ui/setup.ts", contents: "Require Paperclip Review on the protected branch." },
    { path: "ui/other.ts", contents: "Require Paperclip Review." },
  ], exceptions);
  assert.equal(report.exceptedCount, 1);
  assert.equal(report.unresolvedCount, 1);
  assert.equal(report.findings[0].exceptionId, "github-review-compat");
  assert.equal(report.findings[1].exceptionId, null);
});

test("supports a scoped legacy namespace pattern without allowing other paths", () => {
  const exceptions = [{
    id: "legacy-env",
    match: "PAPERCLIP_*",
    paths: ["cli/env.ts"],
    category: "user-configuration-compatibility",
  }];
  const report = auditBostanIdentityFiles([
    { path: "cli/env.ts", contents: "PAPERCLIP_AGENT_JWT_SECRET" },
    { path: "server/config.ts", contents: "PAPERCLIP_TOOL_ACTION_SIGNING_SECRET" },
  ], exceptions);
  assert.equal(report.exceptedCount, 1);
  assert.equal(report.unresolvedCount, 1);
});

test("skips binary and oversized artifacts instead of decoding them as text", () => {
  const report = auditBostanIdentityFiles([
    { path: "icons/logo.bin", contents: Buffer.from([0, 1, 2]) },
    { path: "cache/bundle.txt", contents: Buffer.alloc(8 * 1024 * 1024 + 1, 65) },
  ]);
  assert.equal(report.binaryFileCount, 1);
  assert.equal(report.oversizedFileCount, 1);
  assert.equal(report.textFileCount, 0);
});
