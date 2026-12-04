import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanBostanIdentityAsar } from "./bostan-identity-asar.mjs";
import {
  inspectBinaryBuffer,
  inspectBinaryFile,
  isKnownBinaryExtension,
} from "./bostan-identity-binary.mjs";

const MAX_TEXT_FILE_BYTES = 8 * 1024 * 1024;
const MAX_ASAR_CONTENT_FINDINGS = 4096;
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

export const ALLOWED_EXCEPTION_CATEGORIES = new Set([
  "required-legal-attribution",
  "external-dependency-name",
  "historical-record",
  "compatibility-alias",
  "generated-artifact",
  "binary-content",
  "false-positive",
]);

export const FORBIDDEN_DEFECT_CATEGORIES = new Set([
  "inherited-product-branding",
  "bostan-identifier-migration",
]);
const IDENTITY_PATTERNS = [
  { id: "paperclip-upstream-repository", expression: /paperclipai\/paperclip/gi },
  { id: "paperclip-package-scope", expression: /@paperclipai\/[a-z0-9._-]+/gi },
  { id: "paperclip-environment-name", expression: /\bPAPERCLIP_[A-Z0-9_]+\b/gi },
  { id: "paperclip-config-path", expression: /\.paperclip\b/gi },
  { id: "paperclip-review-check", expression: /Paperclip Review/gi },
  { id: "paperclipai-name", expression: /paperclipai/gi },
  { id: "paperclip-wordmark", expression: /paperclip/gi },
];
const GIT_GREP_PATTERN = "paperclipai/paperclip|@paperclipai/[a-z0-9._-]+|PAPERCLIP_[A-Z0-9_]+|\\.paperclip\\b|Paperclip Review|paperclipai|paperclip";

function identityTokens(value) {
  return [...value.matchAll(new RegExp(GIT_GREP_PATTERN, "gi"))];
}

function patternForToken(token) {
  return IDENTITY_PATTERNS.find((entry) => new RegExp(entry.expression.source, "i").test(token));
}

const VALID_MATCH_MODES = new Set(["exact", "compound-identifier"]);

function isContextPunctuationBridge(ch) {
  return ch === "." || ch === ":" || ch === "/";
}

function extractContextToken(source, startIndex, tokenLength) {
  let left = startIndex;
  while (left > 0) {
    const ch = source[left - 1];
    if (/[A-Za-z0-9_-]/.test(ch)) {
      left -= 1;
    } else if (ch === "@" && left === startIndex && /[A-Za-z0-9_-]/.test(source[startIndex] ?? "")) {
      left -= 1;
    } else if (
      isContextPunctuationBridge(ch) &&
      left === startIndex &&
      left >= 2 &&
      /[A-Za-z0-9_-]/.test(source[left - 2])
    ) {
      left -= 1;
    } else {
      break;
    }
  }
  let right = startIndex + tokenLength;
  while (right < source.length) {
    const ch = source[right];
    if (/[A-Za-z0-9_-]/.test(ch)) {
      right += 1;
    } else if (
      isContextPunctuationBridge(ch) &&
      right === startIndex + tokenLength &&
      right + 1 < source.length &&
      /[A-Za-z0-9_-]/.test(source[right + 1])
    ) {
      right += 1;
    } else {
      break;
    }
  }
  return source.slice(left, right);
}

function isCommentPosition(content, pathname, index, lineStart, lineText) {
  const offsetInLine = index - lineStart;
  const trimmed = lineText.trimStart();
  const ext = path.extname(pathname).toLowerCase();
  const isMarkdown = ext === ".md" || ext === ".mdx";
  if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
    return true;
  }
  if (!isMarkdown && trimmed.startsWith("#") && !trimmed.startsWith("#!")) {
    return true;
  }
  if (trimmed.startsWith("{/*")) {
    return true;
  }
  // Check single-line //, inline /* ... */, and <!-- ... --> comments without letting
  // quoted string literals (e.g. `const glob = "/*";`) open a comment span.
  let quote = null;
  let inBlockComment = false;
  let inHtmlComment = false;
  for (let i = 0; i < offsetInLine; i += 1) {
    const ch = lineText[i];
    if (inBlockComment) {
      if (ch === "*" && lineText[i + 1] === "/") {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inHtmlComment) {
      if (ch === "-" && lineText.startsWith("-->", i)) {
        inHtmlComment = false;
        i += 2;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\" && quote !== "`") {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "/" && lineText[i + 1] === "/" && (i === 0 || !/[A-Za-z0-9_:]/.test(lineText[i - 1]))) {
      return true;
    }
    if (ch === "/" && lineText[i + 1] === "*") {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "<" && lineText.startsWith("<!--", i)) {
      inHtmlComment = true;
      i += 3;
      continue;
    }
  }
  return inBlockComment || inHtmlComment;
}

function extractLineMeta(content, index, pathname, source) {
  const prevNl = content.lastIndexOf("\n", index - 1);
  const lineStart = prevNl === -1 ? 0 : prevNl + 1;
  const rawEnd = content.indexOf("\n", index);
  const lineEnd = rawEnd === -1 ? content.length : rawEnd;
  const lineText = content.slice(lineStart, lineEnd).replace(/\r$/, "");
  const isComment = source === "content" ? isCommentPosition(content, pathname, index, lineStart, lineText) : false;
  return { lineText, isComment };
}

function compileExceptionIndex(exceptions) {
  const byPath = new Map();
  for (const entry of exceptions) {
    if (!entry || !Array.isArray(entry.paths)) continue;
    const escaped = String(entry.match ?? "").replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
    if (!escaped) continue;
    const compiled = {
      id: entry.id,
      category: entry.category,
      caseSensitive: entry.caseSensitive === true,
      matchContext: entry.matchContext === true,
      matchMode: entry.matchMode === "compound-identifier" ? "compound-identifier" : "exact",
      commentOnly: entry.commentOnly === true,
      lineMatches: Array.isArray(entry.lineMatches) ? entry.lineMatches : null,
      regex: new RegExp(`^${escaped}$`, entry.caseSensitive === true ? "" : "i"),
    };
    for (const pathname of entry.paths) {
      let list = byPath.get(pathname);
      if (!list) {
        list = [];
        byPath.set(pathname, list);
      }
      list.push(compiled);
    }
  }
  return byPath;
}

function findMatchingException(exceptionIndex, pathname, finding) {
  const candidates = exceptionIndex.get(pathname);
  if (!candidates) return null;
  for (const entry of candidates) {
    if (entry.commentOnly && (finding.source !== "content" || !finding.isComment)) {
      continue;
    }
    if (entry.lineMatches) {
      if (finding.source !== "content") continue;
      if (!entry.lineMatches.some((phrase) => finding.lineText.includes(phrase))) {
        continue;
      }
    }
    if (entry.matchMode === "compound-identifier") {
      if (
        !/^[A-Za-z0-9_$]+$/.test(finding.contextToken) ||
        finding.contextToken.length <= finding.token.length
      ) {
        continue;
      }
    }
    const target =
      entry.matchMode === "compound-identifier" || !entry.matchContext
        ? finding.token
        : finding.contextToken;
    if (entry.regex.test(target)) return entry;
  }
  return null;
}

function assertSafeScopedPaths(paths, id) {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error(`Identity exception '${id}' must define a non-empty paths array.`);
  }
  for (const entryPath of paths) {
    if (
      typeof entryPath !== "string" ||
      entryPath.length === 0 ||
      entryPath.startsWith("/") ||
      entryPath.endsWith("/") ||
      entryPath.includes("\\") ||
      entryPath.includes("*") ||
      entryPath.includes("?") ||
      entryPath.split("/").some((segment) => segment === "." || segment === "..")
    ) {
      throw new Error(`Identity exception '${id}' contains invalid or wildcard path '${entryPath}'.`);
    }
  }
}

function assertExceptionShape(exception, label) {
  if (typeof exception.match !== "string" || exception.match.length === 0) {
    throw new Error(`Identity exception '${label}' must define a non-empty match pattern.`);
  }
  if (FORBIDDEN_DEFECT_CATEGORIES.has(exception.category)) {
    throw new Error(
      `Identity exception '${label}' uses defect category '${exception.category}', which cannot be excepted.`,
    );
  }
  if (!ALLOWED_EXCEPTION_CATEGORIES.has(exception.category)) {
    throw new Error(
      `Identity exception '${label}' uses unsupported category '${exception.category}'.`,
    );
  }
  if (exception.matchMode !== undefined && !VALID_MATCH_MODES.has(exception.matchMode)) {
    throw new Error(`Identity exception '${label}' uses unsupported matchMode '${exception.matchMode}'.`);
  }
  if (exception.lineMatches !== undefined) {
    if (
      !Array.isArray(exception.lineMatches) ||
      exception.lineMatches.length === 0 ||
      exception.lineMatches.some((item) => typeof item !== "string" || item.trim().length < 10)
    ) {
      throw new Error(
        `Identity exception '${label}' must define non-empty lineMatches strings of at least 10 characters.`,
      );
    }
  }
  const normalizedMatch = exception.match.toLowerCase();
  if (normalizedMatch === "*" || normalizedMatch === "*paperclip*") {
    throw new Error(
      `Identity exception '${label}' uses catch-all pattern '${exception.match}'. Scope every exception by token, identifier, comment, or exact line.`,
    );
  }
  if (exception.category === "compatibility-alias") {
    const isNarrowed =
      exception.caseSensitive === true ||
      exception.commentOnly === true ||
      exception.matchMode === "compound-identifier" ||
      (Array.isArray(exception.lineMatches) && exception.lineMatches.length > 0);
    if (normalizedMatch === "paperclip" && !isNarrowed) {
      throw new Error(
        `Identity exception '${label}' uses un-scoped case-insensitive match '${exception.match}' on compatibility-alias.`,
      );
    }
  }
  assertSafeScopedPaths(exception.paths, label);
}

export function validateBostanIdentityExceptions(exceptions) {
  if (!Array.isArray(exceptions)) {
    throw new Error("Bostan identity exceptions must be an array.");
  }
  const seenIds = new Set();
  for (const exception of exceptions) {
    if (!exception || typeof exception.id !== "string" || exception.id.trim().length === 0) {
      throw new Error("Each Bostan identity exception must have a non-empty string id.");
    }
    if (seenIds.has(exception.id)) {
      throw new Error(`Duplicate Bostan identity exception id '${exception.id}'.`);
    }
    seenIds.add(exception.id);
    if (typeof exception.reason !== "string" || exception.reason.trim().length === 0) {
      throw new Error(`Identity exception '${exception.id}' must define a non-empty reason.`);
    }
    assertExceptionShape(exception, exception.id);
  }
}

function validateInlineExceptions(exceptions) {
  for (const exception of exceptions) {
    if (!exception) continue;
    assertExceptionShape(exception, exception.id ?? "inline");
  }
}

function* contentFindings(pathname, content, exceptionIndex, source = "content", startLine = 1) {
  let line = startLine;
  let nextLine = content.indexOf("\n");
  for (const found of content.matchAll(new RegExp(GIT_GREP_PATTERN, "gi"))) {
    while (nextLine !== -1 && nextLine < found.index) {
      line += 1;
      nextLine = content.indexOf("\n", nextLine + 1);
    }
    const token = found[0];
    const contextToken = extractContextToken(content, found.index, token.length);
    const { lineText, isComment } = extractLineMeta(content, found.index, pathname, source);
    const exception = findMatchingException(exceptionIndex, pathname, {
      token,
      source,
      contextToken,
      lineText,
      isComment,
    });
    yield { path: pathname, line, source, pattern: patternForToken(token).id, token,
      exceptionId: exception?.id ?? null, category: exception?.category ?? null };
  }
}

export function auditBostanIdentityFiles(files, exceptions = []) {
  validateInlineExceptions(exceptions);
  const exceptionIndex = compileExceptionIndex(exceptions);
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
        const contextToken = extractContextToken(pathExceptionLine, found.index, token.length);
        const exception = findMatchingException(exceptionIndex, pathname, {
          token,
          source: "path",
          contextToken,
          lineText: pathExceptionLine,
          isComment: false,
        });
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
    if (isKnownBinaryExtension(pathname)) {
      binaryFileCount += 1;
      const binaryResult = inspectBinaryBuffer(pathname, bytes);
      if (binaryResult.supported && binaryResult.text) {
        for (const finding of contentFindings(pathname, binaryResult.text, exceptionIndex, "binary-content")) {
          findings.push(finding);
        }
      }
      continue;
    }
    if (bytes.length > MAX_TEXT_FILE_BYTES) {
      oversizedFileCount += 1;
      continue;
    }
    if (bytes.includes(0)) {
      binaryFileCount += 1;
      continue;
    }

    textFileCount += 1;
    for (const finding of contentFindings(pathname, bytes.toString("utf8"), exceptionIndex)) findings.push(finding);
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
  validateBostanIdentityExceptions(parsed.exceptions);
  return parsed.exceptions;
}

const DEFAULT_FS_OPS = {
  lstatSync,
  readFileSync,
  readlinkSync,
  realpathSync,
};

function isSubpathOrEqual(baseDir, candidate) {
  const relative = path.relative(baseDir, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export function readSafeTrackedSymlinkTarget(absolutePath, canonicalRoot, fsOps = DEFAULT_FS_OPS) {
  try {
    const canonicalParent = fsOps.realpathSync(path.dirname(absolutePath));
    if (!isSubpathOrEqual(canonicalRoot, canonicalParent)) return null;
    const rawTarget = fsOps.readlinkSync(absolutePath, "utf8");
    if (!rawTarget || rawTarget.includes("\0") || path.isAbsolute(rawTarget) || rawTarget.startsWith("\\") || /^[A-Za-z]:/.test(rawTarget)) {
      return null;
    }
    const lexicalTarget = path.resolve(canonicalParent, rawTarget);
    if (!isSubpathOrEqual(canonicalRoot, lexicalTarget)) return null;
    const canonicalTarget = fsOps.realpathSync(lexicalTarget);
    if (!isSubpathOrEqual(canonicalRoot, canonicalTarget)) return null;
    return rawTarget;
  } catch {
    return null;
  }
}

export function scanBostanIdentityCheckout(root, extraPaths = [], { fsOps = DEFAULT_FS_OPS } = {}) {
  const checkoutRoot = path.resolve(root);
  const canonicalRoot = fsOps.realpathSync(checkoutRoot);
  const trackedEntries = execFileSync("git", ["ls-files", "-z", "-s"], {
    cwd: checkoutRoot,
    encoding: "buffer",
    maxBuffer: 32 * 1024 * 1024,
  }).toString("utf8").split("\0").filter(Boolean).map((entry) => {
    const tabIndex = entry.indexOf("\t");
    const mode = entry.slice(0, entry.indexOf(" "));
    const pathname = tabIndex === -1 ? entry : entry.slice(tabIndex + 1);
    return { mode, pathname };
  });
  const tracked = trackedEntries.map((entry) => entry.pathname);
  const trackedSymlinkModes = new Set(trackedEntries.filter((entry) => entry.mode === "120000").map((entry) => path.resolve(checkoutRoot, entry.pathname)));
  const trackedAbsolutePaths = new Set(tracked.map((entry) => path.resolve(checkoutRoot, entry)));
  const requestedPaths = new Set(extraPaths.map((entry) => path.resolve(checkoutRoot, entry)));
  const extras = [...new Set(extraPaths.map((entry) => path.resolve(checkoutRoot, entry)))]
    .filter((entry) => !trackedAbsolutePaths.has(entry));
  const exceptions = readBostanIdentityExceptions(checkoutRoot);
  const exceptionIndex = compileExceptionIndex(exceptions);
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
      const contextToken = extractContextToken(normalized, found.index, token.length);
      const exception = findMatchingException(exceptionIndex, normalized, {
        token,
        source: "path",
        contextToken,
        lineText: normalized,
        isComment: false,
      });
      addFinding({ path: normalized, line: 0, source: "path", pattern: pattern.id, token, exceptionId: exception?.id ?? null, category: exception?.category ?? null });
    }
  };
  const safePath = (absolutePath) => {
    const relative = path.relative(checkoutRoot, absolutePath);
    return relative && !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`)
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
  const emitContentFindings = (pathname, text, asarBudget, source = "content", startLine = 1) => {
    for (const finding of contentFindings(pathname, text, exceptionIndex, source, startLine)) {
      if (asarBudget && finding.token.length > 256) {
        recordCoverageGap(pathname, "ASAR_TOKEN_LENGTH_LIMIT");
        break;
      }
      if (asarBudget?.remaining === 0) {
        recordCoverageGap(pathname, "ASAR_FINDING_LIMIT");
        break;
      }
      if (asarBudget) asarBudget.remaining -= 1;
      addFinding(finding);
    }
  };
  const scanContents = (pathname, contents, asarBudget) => {
    if (isKnownBinaryExtension(pathname)) {
      const binaryResult = inspectBinaryBuffer(pathname, contents);
      report.binaryFileCount += 1;
      if (!binaryResult.supported) {
        recordCoverageGap(pathname, binaryResult.gapCode);
        return;
      }
      if (binaryResult.text) {
        emitContentFindings(pathname, binaryResult.text, asarBudget, "binary-content");
      }
      return;
    }
    let text;
    if (!contents.includes(0)) {
      try {
        text = asarBudget ? strictUtf8.decode(contents) : contents.toString("utf8");
      } catch {
        // Non-UTF-8 ASAR content is a coverage gap, not qualified text.
      }
    }
    if (text === undefined) {
      report.binaryFileCount += 1;
      recordCoverageGap(pathname, "BINARY_SKIPPED");
      return;
    }
    report.textFileCount += 1;
    emitContentFindings(pathname, text, asarBudget, "content");
  };
  const scanFile = (absolutePath, pathname, explicitlyRequested) => {
    addPathFindings(pathname);
    try {
      const stat = fsOps.lstatSync(absolutePath);
      if (stat.isSymbolicLink()) {
        report.symlinkFileCount += 1;
        const trackedSymlinkTarget = !explicitlyRequested && trackedSymlinkModes.has(absolutePath)
          ? readSafeTrackedSymlinkTarget(absolutePath, canonicalRoot, fsOps)
          : null;
        if (trackedSymlinkTarget !== null) {
          emitContentFindings(pathname, trackedSymlinkTarget, undefined, "content");
          return;
        }
        recordCoverageGap(pathname, "SYMLINK_NOT_FOLLOWED");
        if (explicitlyRequested) recordScanError(pathname, "SYMLINK_NOT_FOLLOWED");
        return;
      }
      if (!stat.isFile()) {
        recordScanError(pathname, "NOT_REGULAR_FILE");
        return;
      }
      if (explicitlyRequested && path.extname(absolutePath).toLowerCase() === ".asar") {
        const asarBudget = { remaining: MAX_ASAR_CONTENT_FINDINGS };
        const memberPath = (name) => name ? `${pathname}!/${name}` : pathname;
        scanBostanIdentityAsar(absolutePath, stat, {
          onPath: (name) => addPathFindings(memberPath(name)),
          onContent: (name, bytes) => scanContents(memberPath(name), bytes, asarBudget),
          onGap: (name, code) => recordCoverageGap(memberPath(name), code),
        });
        return;
      }
      if (isKnownBinaryExtension(pathname)) {
        let nextLine = 1;
        const binaryOutcome = inspectBinaryFile(
          absolutePath,
          pathname,
          stat,
          { explicitlyRequested },
          (textChunk) => {
            emitContentFindings(pathname, textChunk, undefined, "binary-content", nextLine);
            for (let index = 0; index < textChunk.length; index += 1) {
              if (textChunk.charCodeAt(index) === 10) nextLine += 1;
            }
            nextLine += 1;
          },
        );
        if (binaryOutcome.handled) {
          if (binaryOutcome.gapCode === "OVERSIZED_SKIPPED") {
            report.oversizedFileCount += 1;
            recordCoverageGap(pathname, "OVERSIZED_SKIPPED");
          } else {
            report.binaryFileCount += 1;
            if (binaryOutcome.gapCode) {
              recordCoverageGap(pathname, binaryOutcome.gapCode);
            }
          }
          return;
        }
      }
      if (stat.size > MAX_TEXT_FILE_BYTES) {
        report.oversizedFileCount += 1;
        recordCoverageGap(pathname, "OVERSIZED_SKIPPED");
        return;
      }
      scanContents(pathname, fsOps.readFileSync(absolutePath));
    } catch (error) {
      recordScanError(pathname, safeFsCode(error));
    }
  };

  for (const pathname of tracked) {
    const normalized = pathname.replaceAll("\\", "/");
    const absolutePath = path.resolve(checkoutRoot, pathname);
    scanFile(absolutePath, normalized, requestedPaths.has(absolutePath));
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
