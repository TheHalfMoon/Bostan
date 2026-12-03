import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { auditBostanIdentityFiles, scanBostanIdentityCheckout } from "./bostan-identity-audit.mjs";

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

test("checkout scan enforces size and binary limits and fails closed on missing artifacts", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bostan-identity-scan-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "docs", "bostan"), { recursive: true });
  fs.writeFileSync(path.join(root, "docs", "bostan", "BOSTAN_IDENTITY_EXCEPTIONS.json"),
    JSON.stringify({ schemaVersion: 1, exceptions: [] }));
  fs.writeFileSync(path.join(root, "source.ts"), "export const name = 'Paperclip';\n");
  fs.writeFileSync(path.join(root, "binary.dat"), Buffer.from([0, 80, 97, 112, 101, 114, 99, 108, 105, 112]));
  fs.writeFileSync(path.join(root, "oversized-paperclip.txt"), Buffer.alloc(8 * 1024 * 1024 + 1, 65));
  fs.mkdirSync(path.join(root, "artifact-directory"));
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  execFileSync("git", ["add", "."], { cwd: root });

  const report = scanBostanIdentityCheckout(root, ["missing-artifact.bin", "artifact-directory"]);
  assert.equal(report.trackedFileCount, 4);
  assert.equal(report.textFileCount, 2);
  assert.equal(report.binaryFileCount, 1);
  assert.equal(report.oversizedFileCount, 1);
  assert.equal(report.coverageComplete, false);
  assert.deepEqual(report.coverageGaps.map(({ path: findingPath, code }) => [findingPath, code]), [
    ["binary.dat", "BINARY_SKIPPED"],
    ["oversized-paperclip.txt", "OVERSIZED_SKIPPED"],
  ]);
  assert.deepEqual(report.scanErrors.map(({ path: findingPath, code }) => [findingPath, code]), [
    ["missing-artifact.bin", "ENOENT"],
    ["artifact-directory", "NOT_REGULAR_FILE"],
  ]);
  assert.deepEqual(report.findings.map(({ path: findingPath, source }) => [findingPath, source]), [
    ["oversized-paperclip.txt", "path"],
    ["source.ts", "content"],
  ]);
});

function asarHeader(files) {
  const json = Buffer.from(JSON.stringify({ files }));
  const aligned = Math.ceil(json.length / 4) * 4;
  const header = Buffer.alloc(16 + aligned);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(8 + aligned, 4);
  header.writeUInt32LE(4 + aligned, 8);
  header.writeUInt32LE(json.length, 12);
  json.copy(header, 16);
  return header;
}

function artifactCheckout(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bostan-identity-asar-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "docs", "bostan"), { recursive: true });
  fs.writeFileSync(path.join(root, "docs", "bostan", "BOSTAN_IDENTITY_EXCEPTIONS.json"),
    JSON.stringify({ schemaVersion: 1, exceptions: [] }));
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  return root;
}

test("scans explicitly selected ASAR member names and UTF-8 contents without extracting", (t) => {
  const root = artifactCheckout(t);
  const text = Buffer.from("Bostan\r\nPaperclip\n");
  const header = asarHeader({ app: { files: { "paperclip.html": { size: text.length, offset: "0" } } } });
  fs.writeFileSync(path.join(root, "app.asar"), Buffer.concat([header, text]));
  execFileSync("git", ["add", "app.asar"], { cwd: root });
  const ordinary = scanBostanIdentityCheckout(root);
  assert.deepEqual(ordinary.coverageGaps, [{ path: "app.asar", code: "BINARY_SKIPPED" }]);
  const report = scanBostanIdentityCheckout(root, ["app.asar"]);
  assert.equal(report.coverageComplete, true);
  assert.equal(report.textFileCount, 1);
  assert.deepEqual(report.findings.map(({ path, line, token }) => [path, line, token]), [
    ["app.asar!/app/paperclip.html", 0, "paperclip"],
    ["app.asar!/app/paperclip.html", 2, "Paperclip"],
  ]);
  assert.equal(fs.existsSync(path.join(root, "app")), false);
});

test("rejects malformed ASAR pickle lengths without allocating their requested size", (t) => {
  const root = artifactCheckout(t);
  const header = asarHeader({});
  header.writeUInt32LE(0xffffffff, 4);
  fs.writeFileSync(path.join(root, "app.asar"), header);
  assert.deepEqual(scanBostanIdentityCheckout(root, ["app.asar"]).coverageGaps,
    [{ path: "app.asar", code: "ASAR_INVALID_HEADER" }]);
});

test("records unsafe names, links, unpacked members, overlapping and truncated ranges as gaps", (t) => {
  const root = artifactCheckout(t);
  const files = {
    "../paperclip": { size: 2, offset: "0" },
    "paperclip\nforged": { size: 2, offset: "0" },
    "link.html": { link: "../secret" },
    unpacked: { unpacked: true, files: { "outside.html": { size: 7 } } },
    "good.html": { size: 2, offset: "0" },
    "overlapping.html": { size: 2, offset: "1" },
    "truncated.html": { size: 9, offset: "0" },
    "bad-offset.html": { size: 1, offset: "-1" },
  };
  fs.writeFileSync(path.join(root, "app.ASAR"), Buffer.concat([asarHeader(files), Buffer.from("abc")]));
  const report = scanBostanIdentityCheckout(root, ["app.ASAR"]);
  assert.equal(report.coverageComplete, false);
  assert.equal(report.findings.length, 0);
  assert.equal(report.textFileCount, 1);
  assert.deepEqual(report.coverageGaps.map(({ code }) => code), [
    "ASAR_UNSAFE_MEMBER_NAME", "ASAR_UNSAFE_MEMBER_NAME", "ASAR_LINK_NOT_FOLLOWED",
    "ASAR_UNPACKED_NOT_SCANNED", "ASAR_INVALID_RANGE", "ASAR_INVALID_RANGE",
    "ASAR_OVERLAPPING_RANGE", "ASAR_UNINDEXED_BYTES",
  ]);
  assert.doesNotMatch(JSON.stringify(report), /secret|forged/);
});

test("bounds cumulative ASAR reads independently of the size of each member", (t) => {
  const root = artifactCheckout(t);
  const memberBytes = 8 * 1024 * 1024;
  const files = Object.fromEntries(Array.from({ length: 5 }, (_, index) => [
    `file-${index}.txt`, { size: memberBytes, offset: String(index * memberBytes) },
  ]));
  const header = asarHeader(files);
  const filename = path.join(root, "app.asar");
  fs.writeFileSync(filename, header);
  fs.truncateSync(filename, header.length + 5 * memberBytes);
  const report = scanBostanIdentityCheckout(root, ["app.asar"]);
  assert.equal(report.binaryFileCount, 4);
  assert.deepEqual(report.coverageGaps.at(-1), { path: "app.asar!/file-4.txt", code: "ASAR_COPY_BUDGET" });
});
