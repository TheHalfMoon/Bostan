import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_TEXT_FILE_BYTES = 8 * 1024 * 1024;
const IDENTITY_PATTERNS = [
  { id: "paperclip-upstream-repository", expression: /paperclipai\/paperclip/gi },
  { id: "paperclip-package-scope", expression: /@paperclipai\/[a-z0-9._-]+/gi },
  { id: "paperclip-environment-name", expression: /\bPAPERCLIP_[A-Z0-9_]+\b/gi },
  { id: "paperclip-config-path", expression: /\.paperclip\b/gi },
  { id: "paperclip-review-check", expression: /Paperclip Review/gi },
  { id: "paperclipai-name", expression: /paperclipai/gi },
  { id: "paperclip-wordmark", expression: /paperclip/gi },
];
const GIT_GREP_PATTERN = "paperclipai/paperclip|@paperclipai/[a-z0-9._-]+|PAPERCLIP_[A-Z0-9_]+|\\.paperclip|Paperclip Review|paperclipai|paperclip";

function identityTokens(value) {
  return [...value.matchAll(new RegExp(GIT_GREP_PATTERN, "gi"))];
}

function patternForToken(token) {
  return IDENTITY_PATTERNS.find((entry) => new RegExp(entry.expression.source, "i").test(token));
}

function exceptionMatches(exception, pathname, line) {
  if (!exception || !Array.isArray(exception.paths) || !exception.paths.includes(pathname)) return false;
  const escaped = String(exception.match ?? "").replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  if (!escaped) return false;
  return new RegExp(escaped, "i").test(line);
}

export function auditBostanIdentityFiles(files, exceptions = []) {
  const findings = [];
  let textFileCount = 0;
  let binaryFileCount = 0;
  let oversizedFileCount = 0;

  for (const file of files) {
    const pathname = file.path.replaceAll("\\", "/");
    const pathExceptionLine = pathname;
    for (const found of identityTokens(pathExceptionLine)) {
        const token = found[0];
        const pattern = patternForToken(token);
        const exception = exceptions.find((entry) => exceptionMatches(entry, pathname, token));
        findings.push({
          path: pathname,
          line: 0,
          source: "path",
          pattern: pattern.id,
          token,
          exceptionId: exception?.id ?? null,
          category: exception?.category ?? null,
        });
    }
    if (file.oversized === true) {
      oversizedFileCount += 1;
      continue;
    }
    const bytes = Buffer.isBuffer(file.contents) ? file.contents : Buffer.from(file.contents);
    if (bytes.length > MAX_TEXT_FILE_BYTES) {
      oversizedFileCount += 1;
      continue;
    }
    if (bytes.includes(0)) {
      binaryFileCount += 1;
      continue;
    }

    textFileCount += 1;
    const lines = bytes.toString("utf8").split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      for (const found of identityTokens(line)) {
          const token = found[0];
          const pattern = patternForToken(token);
          const exception = exceptions.find((entry) => exceptionMatches(entry, pathname, token));
          findings.push({
            path: pathname,
            line: index + 1,
            source: "content",
            pattern: pattern.id,
            token,
            exceptionId: exception?.id ?? null,
            category: exception?.category ?? null,
          });
      }
    }
  }

  const unresolved = findings.filter((finding) => finding.exceptionId === null);
  return {
    textFileCount,
    binaryFileCount,
    oversizedFileCount,
    matchCount: findings.length,
    exceptedCount: findings.length - unresolved.length,
    unresolvedCount: unresolved.length,
    findings,
  };
}

export function readBostanIdentityExceptions(root) {
  const filePath = path.join(root, "docs/bostan/BOSTAN_IDENTITY_EXCEPTIONS.json");
  const parsed = JSON.parse(readFileSync(filePath, "utf8"));
  if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.exceptions)) {
    throw new Error("Bostan identity exceptions file has an unsupported schema.");
  }
  return parsed.exceptions;
}

export function scanBostanIdentityCheckout(root, extraPaths = []) {
  const tracked = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "buffer",
    maxBuffer: 32 * 1024 * 1024,
  }).toString("utf8").split("\0").filter(Boolean);
  const allPaths = [...new Set([
    ...tracked,
    ...extraPaths.map((entry) => path.relative(root, path.isAbsolute(entry) ? entry : path.resolve(root, entry))),
  ])];
  const exceptions = readBostanIdentityExceptions(root);
  const report = { trackedFileCount: tracked.length, matchCount: 0, exceptedCount: 0, unresolvedCount: 0, findings: [] };
  const addFinding = (finding) => {
    report.findings.push(finding);
    report.matchCount += 1;
    if (finding.exceptionId) report.exceptedCount += 1;
    else report.unresolvedCount += 1;
  };
  for (const pathname of tracked) {
    for (const found of identityTokens(pathname)) {
        const token = found[0];
        const pattern = patternForToken(token);
        const exception = exceptions.find((entry) => exceptionMatches(entry, pathname, token));
        addFinding({ path: pathname, line: 0, source: "path", pattern: pattern.id, token, exceptionId: exception?.id ?? null, category: exception?.category ?? null });
    }
  }
  let grepOutput = "";
  try {
    grepOutput = execFileSync("git", ["grep", "-I", "-n", "-o", "-i", "-E", GIT_GREP_PATTERN], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    if (error?.status !== 1) throw error;
  }
  for (const row of grepOutput.split(/\r?\n/).filter(Boolean)) {
    const firstSeparator = row.indexOf(":");
    const secondSeparator = row.indexOf(":", firstSeparator + 1);
    if (firstSeparator < 0 || secondSeparator < 0) continue;
    const pathname = row.slice(0, firstSeparator).replaceAll("\\", "/");
    const line = Number(row.slice(firstSeparator + 1, secondSeparator));
    const token = row.slice(secondSeparator + 1);
    const pattern = patternForToken(token);
    const exception = exceptions.find((entry) => exceptionMatches(entry, pathname, token));
    addFinding({ path: pathname, line, source: "content", pattern: pattern?.id ?? "paperclip-identity", token, exceptionId: exception?.id ?? null, category: exception?.category ?? null });
  }
  for (const pathname of extraPaths.map((entry) => path.relative(root, path.isAbsolute(entry) ? entry : path.resolve(root, entry)))) {
    try {
      const fullPath = path.join(root, pathname);
      const stat = lstatSync(fullPath);
      if (stat.isSymbolicLink()) continue;
      if (!stat.isFile()) continue;
      const partial = stat.size > MAX_TEXT_FILE_BYTES
        ? auditBostanIdentityFiles([{ path: pathname, oversized: true }], exceptions)
        : auditBostanIdentityFiles([{ path: pathname, contents: readFileSync(fullPath) }], exceptions);
      for (const finding of partial.findings) addFinding(finding);
    } catch {
      // Files deleted between enumeration and reading are reported by Git and reviewed in the diff.
    }
  }
  return report;
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const args = process.argv.slice(2);
  const reportPath = args.find((argument) => argument.startsWith("--report="))?.slice("--report=".length);
  const artifactPaths = args.filter((argument) => !argument.startsWith("--"));
  const report = scanBostanIdentityCheckout(root, artifactPaths);
  if (reportPath) writeFileSync(path.resolve(root, reportPath), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`BOSTAN_IDENTITY_AUDIT trackedFiles=${report.trackedFileCount} matches=${report.matchCount} excepted=${report.exceptedCount} unresolved=${report.unresolvedCount}\n`);
  for (const finding of report.findings.filter((entry) => entry.exceptionId === null).slice(0, 40)) {
    process.stdout.write(`BOSTAN_IDENTITY_UNRESOLVED ${finding.path}:${finding.line} ${finding.pattern} ${finding.token}\n`);
  }
  if (report.unresolvedCount > 0) process.exitCode = 1;
}
