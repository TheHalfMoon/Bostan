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
  const checkoutRoot = path.resolve(root);
  const tracked = execFileSync("git", ["ls-files", "-z"], {
    cwd: checkoutRoot,
    encoding: "buffer",
    maxBuffer: 32 * 1024 * 1024,
  }).toString("utf8").split("\0").filter(Boolean);
  const trackedAbsolutePaths = new Set(tracked.map((entry) => path.resolve(checkoutRoot, entry)));
  const extras = [...new Set(extraPaths.map((entry) => path.resolve(checkoutRoot, entry)))]
    .filter((entry) => !trackedAbsolutePaths.has(entry));
  const exceptions = readBostanIdentityExceptions(checkoutRoot);
  const report = {
    trackedFileCount: tracked.length,
    textFileCount: 0,
    binaryFileCount: 0,
    oversizedFileCount: 0,
    symlinkFileCount: 0,
    scanErrors: [],
    coverageGaps: [],
    coverageComplete: true,
    matchCount: 0,
    exceptedCount: 0,
    unresolvedCount: 0,
    findings: [],
  };
  const addFinding = (finding) => {
    report.findings.push(finding);
    report.matchCount += 1;
    if (finding.exceptionId) report.exceptedCount += 1;
    else report.unresolvedCount += 1;
  };

  const addPathFindings = (pathname) => {
    const normalized = pathname.replaceAll("\\", "/");
    for (const found of identityTokens(normalized)) {
      const token = found[0];
      const pattern = patternForToken(token);
      const exception = exceptions.find((entry) => exceptionMatches(entry, normalized, token));
      addFinding({ path: normalized, line: 0, source: "path", pattern: pattern.id, token, exceptionId: exception?.id ?? null, category: exception?.category ?? null });
    }
  };
  const safePath = (absolutePath) => {
    const relative = path.relative(checkoutRoot, absolutePath);
    return relative && relative !== ".." && !relative.startsWith(`..${path.sep}`)
      ? relative.replaceAll("\\", "/")
      : `[external-artifact]/${path.basename(absolutePath)}`;
  };
  const recordScanError = (pathname, code) => {
    report.coverageComplete = false;
    report.scanErrors.push({ path: pathname, code });
  };
  const recordCoverageGap = (pathname, code) => {
    report.coverageComplete = false;
    report.coverageGaps.push({ path: pathname, code });
  };
  const safeFsCode = (error) => {
    const code = error && typeof error === "object" ? error.code : null;
    return ["EACCES", "EISDIR", "ENOENT", "EPERM"].includes(code) ? code : "UNREADABLE";
  };
  const scanFile = (absolutePath, pathname, explicitlyRequested) => {
    addPathFindings(pathname);
    try {
      const stat = lstatSync(absolutePath);
      if (stat.isSymbolicLink()) {
        report.symlinkFileCount += 1;
        recordCoverageGap(pathname, "SYMLINK_NOT_FOLLOWED");
        if (explicitlyRequested) recordScanError(pathname, "SYMLINK_NOT_FOLLOWED");
        return;
      }
      if (!stat.isFile()) {
        recordScanError(pathname, "NOT_REGULAR_FILE");
        return;
      }
      if (stat.size > MAX_TEXT_FILE_BYTES) {
        report.oversizedFileCount += 1;
        recordCoverageGap(pathname, "OVERSIZED_SKIPPED");
        return;
      }
      const contents = readFileSync(absolutePath);
      if (contents.includes(0)) {
        report.binaryFileCount += 1;
        recordCoverageGap(pathname, "BINARY_SKIPPED");
        return;
      }
      report.textFileCount += 1;
      const partial = auditBostanIdentityFiles([{ path: pathname, contents }], exceptions);
      for (const finding of partial.findings) {
        if (finding.source === "path") continue;
        addFinding(finding);
      }
    } catch (error) {
      recordScanError(pathname, safeFsCode(error));
    }
  };

  for (const pathname of tracked) {
    const normalized = pathname.replaceAll("\\", "/");
    scanFile(path.resolve(checkoutRoot, pathname), normalized, false);
  }
  for (const absolutePath of extras) {
    const pathname = safePath(absolutePath);
    scanFile(absolutePath, pathname, true);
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
  process.stdout.write(`BOSTAN_IDENTITY_AUDIT trackedFiles=${report.trackedFileCount} textFiles=${report.textFileCount} binaryFiles=${report.binaryFileCount} oversizedFiles=${report.oversizedFileCount} symlinkFiles=${report.symlinkFileCount} scanErrors=${report.scanErrors.length} coverageGaps=${report.coverageGaps.length} matches=${report.matchCount} excepted=${report.exceptedCount} unresolved=${report.unresolvedCount} coverageComplete=${report.coverageComplete}\n`);
  for (const error of report.scanErrors.slice(0, 40)) {
    process.stdout.write(`BOSTAN_IDENTITY_SCAN_ERROR ${error.path} ${error.code}\n`);
  }
  for (const gap of report.coverageGaps.slice(0, 40)) {
    process.stdout.write(`BOSTAN_IDENTITY_COVERAGE_GAP ${gap.path} ${gap.code}\n`);
  }
  for (const finding of report.findings.filter((entry) => entry.exceptionId === null).slice(0, 40)) {
    process.stdout.write(`BOSTAN_IDENTITY_UNRESOLVED ${finding.path}:${finding.line} ${finding.pattern} ${finding.token}\n`);
  }
  if (report.unresolvedCount > 0 || !report.coverageComplete) process.exitCode = 1;
}
