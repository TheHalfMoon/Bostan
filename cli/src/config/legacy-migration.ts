import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseEnvFileContents } from "dotenv";
import { updateEnvFileContents, writeEnvFileAtomicallyIfChanged } from "@bostan/shared/env-file";
import { resolveBostanInstanceId } from "./home.js";

export type LegacyMigrationOptions = {
  userHomeDir?: string;
  legacyHomeDir?: string;
  targetHomeDir?: string;
  instanceId?: string;
  dryRun?: boolean;
  force?: boolean;
};

export type LegacyInstallationDiscovery = {
  instanceId: string;
  legacyHomeDir: string;
  targetHomeDir: string;
  legacyHomeExists: boolean;
  targetHomeExists: boolean;
  discoveredInstances: string[];
  legacyInstanceDir: string;
  legacyInstanceExists: boolean;
  legacyConfigPath: string | null;
  legacyEnvPath: string | null;
  targetInstanceDir: string;
  targetInstanceExists: boolean;
  targetConfigPath: string | null;
  targetEnvPath: string | null;
  hasConfigConflict: boolean;
};

export type LegacyMigrationBackupEntry = {
  backupDir: string;
  restorableFiles: string[];
};

export type LegacyMigrationReceipt = {
  schemaVersion: 1;
  migratedAt: string;
  instanceId: string;
  legacyHomeDir: string;
  targetHomeDir: string;
  legacyInstanceDir: string;
  targetInstanceDir: string;
  backupDir: string | null;
  backups: LegacyMigrationBackupEntry[];
  createdTargetHome: boolean;
  createdDirs: string[];
  copiedPaths: string[];
  restorableFiles: string[];
  migratedEnvKeys: string[];
  skippedTransientPaths: string[];
};

export type LegacyMigrationResult = {
  dryRun: boolean;
  idempotent: boolean;
  conflictResolvedWithForce: boolean;
  receiptPath: string;
  receipt: LegacyMigrationReceipt;
};

export type LegacyMigrationRollbackResult = {
  rolledBack: boolean;
  instanceId: string;
  targetHomeDir: string;
  removedTargetHome: boolean;
  restoredFiles: string[];
  removedPaths: string[];
  removedReceiptPath: string;
};

const TRANSIENT_FILE_NAMES = new Set([
  "postmaster.pid",
  "postmaster.opts",
  "server.pid",
  "daemon.pid",
  "desktop.pid",
  "bostan.pid",
  "paperclip.pid",
]);

function isTransientRuntimeEntry(name: string): boolean {
  if (TRANSIENT_FILE_NAMES.has(name)) return true;
  if (name.startsWith(".s.PGSQL.")) return true;
  if (name.startsWith(".migration-backup-")) return true;
  return false;
}

function isSensitiveRelativePath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/");
  const base = path.posix.basename(normalized);
  return (
    base === ".env" ||
    base === "config.json" ||
    base === "migration-receipt.json" ||
    normalized.startsWith("secrets/") ||
    normalized.includes("/secrets/") ||
    base.endsWith(".key") ||
    base.endsWith(".pem") ||
    base.endsWith(".json")
  );
}

function ensurePrivateDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // Windows ignores POSIX mode bits cleanly.
  }
}

function normalizeForComparison(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function lstatIfExists(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

function assertNotSymlink(targetPath: string, label: string): fs.Stats | null {
  const stats = lstatIfExists(targetPath);
  if (stats?.isSymbolicLink()) {
    throw new Error(`Refusing symbolic link for ${label}`);
  }
  return stats;
}

function assertSafeDirectoryNode(dirPath: string, label: string): fs.Stats | null {
  const stats = assertNotSymlink(dirPath, label);
  if (stats && !stats.isDirectory()) {
    throw new Error(`Refusing non-directory ${label}`);
  }
  return stats;
}

function assertSafeRegularFile(
  filePath: string,
  label: string,
  options: { rejectMultipleLinks?: boolean } = {},
): fs.Stats | null {
  const stats = assertNotSymlink(filePath, label);
  if (!stats) return null;
  if (!stats.isFile()) {
    throw new Error(`Refusing non-regular file for ${label}`);
  }
  if (options.rejectMultipleLinks !== false && stats.nlink > 1) {
    throw new Error(`Refusing hardlinked file (nlink=${stats.nlink}) for ${label}`);
  }
  return stats;
}

function isPathContained(rootDir: string, candidatePath: string, allowEqual = false): boolean {
  const rel = path.relative(normalizeForComparison(rootDir), normalizeForComparison(candidatePath));
  if (rel === "" || rel === ".") {
    return allowEqual;
  }
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function ensureContainedPath(rootDir: string, candidatePath: string, label: string, allowEqual = false): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  if (!isPathContained(resolvedRoot, resolvedCandidate, allowEqual)) {
    throw new Error(`Refusing unsafe ${label} outside ${resolvedRoot}`);
  }
  return resolvedCandidate;
}

function assertSafeDirectoryChain(
  rootDir: string,
  candidateDir: string,
  label: string,
  allowEqual = false,
): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = ensureContainedPath(resolvedRoot, candidateDir, label, allowEqual);
  const rootStats = assertSafeDirectoryNode(resolvedRoot, label);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  if (rel && rel !== ".") {
    const parts = rel.split(path.sep).filter(Boolean);
    let cursor = resolvedRoot;
    for (const part of parts) {
      cursor = path.join(cursor, part);
      assertSafeDirectoryNode(cursor, label);
    }
  }
  if (rootStats && lstatIfExists(resolvedCandidate)) {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realCandidate = fs.realpathSync(resolvedCandidate);
    if (!isPathContained(realRoot, realCandidate, allowEqual)) {
      throw new Error(`Refusing unsafe ${label} resolving outside ${resolvedRoot}`);
    }
  }
  return resolvedCandidate;
}

function resolveNearestExistingRealpath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const trailing: string[] = [];
  let cursor = resolved;
  while (true) {
    if (lstatIfExists(cursor)) {
      const realBase = fs.realpathSync(cursor);
      return trailing.length > 0 ? path.join(realBase, ...trailing.reverse()) : realBase;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return resolved;
    }
    trailing.push(path.basename(cursor));
    cursor = parent;
  }
}

function assertDisjointHomeDirectories(legacyHomeDir: string, targetHomeDir: string): void {
  assertSafeDirectoryNode(legacyHomeDir, "legacy home directory");
  assertSafeDirectoryNode(targetHomeDir, "target home directory");
  const lexicalOverlap =
    isPathContained(legacyHomeDir, targetHomeDir, true) ||
    isPathContained(targetHomeDir, legacyHomeDir, true);
  if (lexicalOverlap) {
    throw new Error(
      `Refusing overlapping legacy directory (${legacyHomeDir}) and target directory (${targetHomeDir}).`,
    );
  }
  const realLegacy = resolveNearestExistingRealpath(legacyHomeDir);
  const realTarget = resolveNearestExistingRealpath(targetHomeDir);
  const realOverlap =
    isPathContained(realLegacy, realTarget, true) ||
    isPathContained(realTarget, realLegacy, true);
  if (realOverlap) {
    throw new Error(
      `Refusing overlapping legacy directory (${legacyHomeDir}) and target directory (${targetHomeDir}).`,
    );
  }
}

function writePrivateFile(rootDir: string, filePath: string, contents: string, mode = 0o600): void {
  const dirPath = path.dirname(filePath);
  assertSafeDirectoryChain(rootDir, dirPath, "target parent directory", true);
  ensurePrivateDir(dirPath);
  assertSafeRegularFile(filePath, path.basename(filePath) || "target file");
  const tempPath = `${filePath}.${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`;
  try {
    fs.writeFileSync(tempPath, contents, { encoding: "utf8", mode, flag: "wx" });
    try {
      fs.chmodSync(tempPath, mode);
    } catch {
      // Windows ignores POSIX mode bits cleanly.
    }
    fs.renameSync(tempPath, filePath);
  } finally {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Ignore cleanup error.
    }
  }
}

function copyRegularFileAtomically(
  rootDir: string,
  srcPath: string,
  dstPath: string,
  label: string,
  mode?: number,
): void {
  const dirPath = path.dirname(dstPath);
  assertSafeDirectoryChain(rootDir, dirPath, `${label} parent directory`, true);
  ensurePrivateDir(dirPath);
  assertSafeRegularFile(dstPath, label);
  const tempPath = `${dstPath}.${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`;
  const noFollow = fs.constants.O_NOFOLLOW ?? 0;
  let srcFd: number | undefined;
  let dstFd: number | undefined;
  let renamed = false;
  try {
    srcFd = fs.openSync(srcPath, fs.constants.O_RDONLY | noFollow);
    const srcStats = fs.fstatSync(srcFd);
    if (!srcStats.isFile() || srcStats.nlink > 1) {
      throw new Error(`Refusing unsafe source file for ${label}`);
    }
    dstFd = fs.openSync(
      tempPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow,
      mode ?? 0o600,
    );
    const buffer = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const bytesRead = fs.readSync(srcFd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      let offset = 0;
      while (offset < bytesRead) {
        offset += fs.writeSync(dstFd, buffer, offset, bytesRead - offset);
      }
    }
    fs.closeSync(srcFd);
    srcFd = undefined;
    fs.closeSync(dstFd);
    dstFd = undefined;
    if (mode !== undefined) {
      try {
        fs.chmodSync(tempPath, mode);
      } catch {
        // Ignore on Windows.
      }
    }
    fs.renameSync(tempPath, dstPath);
    renamed = true;
  } finally {
    if (srcFd !== undefined) {
      try { fs.closeSync(srcFd); } catch { /* ignore */ }
    }
    if (dstFd !== undefined) {
      try { fs.closeSync(dstFd); } catch { /* ignore */ }
    }
    if (!renamed) {
      try { fs.rmSync(tempPath, { force: true }); } catch { /* ignore */ }
    }
  }
}

function rewriteLegacyStringValue(value: string, legacyHomeDir: string, targetHomeDir: string): string {
  const legacyNative = path.resolve(legacyHomeDir);
  const targetNative = path.resolve(targetHomeDir);
  const variants: Array<[string, string]> = [
    [legacyNative, targetNative],
    [legacyNative.replaceAll("\\", "/"), targetNative.replaceAll("\\", "/")],
    [legacyNative.replaceAll("/", "\\"), targetNative.replaceAll("/", "\\")],
  ];
  let current = value;
  for (const [legacyPrefix, targetPrefix] of variants) {
    if (current === legacyPrefix) {
      return targetPrefix;
    }
    for (const sep of ["/", "\\"]) {
      if (current.startsWith(`${legacyPrefix}${sep}`)) {
        return `${targetPrefix}${current.slice(legacyPrefix.length)}`;
      }
    }
  }
  return current;
}

function rewriteConfigJsonValue(node: unknown, legacyHomeDir: string, targetHomeDir: string): unknown {
  if (typeof node === "string") {
    return rewriteLegacyStringValue(node, legacyHomeDir, targetHomeDir);
  }
  if (Array.isArray(node)) {
    return node.map((item) => rewriteConfigJsonValue(item, legacyHomeDir, targetHomeDir));
  }
  if (node !== null && typeof node === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(node)) {
      output[key] = rewriteConfigJsonValue(val, legacyHomeDir, targetHomeDir);
    }
    return output;
  }
  return node;
}

function renderRewrittenConfigJson(rawConfig: string, legacyHomeDir: string, targetHomeDir: string): string {
  const parsed = JSON.parse(rawConfig) as unknown;
  const rewritten = rewriteConfigJsonValue(parsed, legacyHomeDir, targetHomeDir);
  return `${JSON.stringify(rewritten, null, 2)}\n`;
}

function configsMatchNormalized(rawA: string, rawB: string): boolean {
  try {
    return JSON.stringify(JSON.parse(rawA)) === JSON.stringify(JSON.parse(rawB));
  } catch {
    return rawA === rawB;
  }
}

function parseEnvSafe(raw: string): Record<string, string> {
  try {
    return parseEnvFileContents(raw);
  } catch {
    return {};
  }
}

function computeMigratedEnv(
  legacyRaw: string,
  targetRaw: string | null,
  force: boolean,
): { nextContents: string; migratedKeys: string[]; entriesToWrite: Record<string, string> } {
  const legacyEntries = parseEnvSafe(legacyRaw);
  const targetEntries = targetRaw ? parseEnvSafe(targetRaw) : {};
  const entriesToWrite: Record<string, string> = {};
  const migratedKeys = new Set<string>();
  const legacyBostanValues = new Map<string, string>();
  const legacyPaperclipValues = new Map<string, string>();

  const shouldWrite = (key: string) =>
    force || !(key in targetEntries) || targetEntries[key].trim().length === 0;

  for (const [key, rawValue] of Object.entries(legacyEntries)) {
    if (typeof rawValue !== "string" || rawValue.trim().length === 0) continue;
    const trimmed = rawValue.trim();

    if (key.startsWith("BOSTAN_")) {
      legacyBostanValues.set(key, trimmed);
    } else if (key.startsWith("PAPERCLIP_")) {
      legacyPaperclipValues.set(key, trimmed);
    }

    if (shouldWrite(key)) {
      entriesToWrite[key] = trimmed;
    }
    if (key.startsWith("BOSTAN_")) {
      migratedKeys.add(key);
    }
  }

  // Always derive BOSTAN_<SUFFIX> deterministically so BOSTAN_* in legacy .env
  // wins over PAPERCLIP_<SUFFIX> regardless of line ordering.
  for (const [legacyKey, paperclipValue] of legacyPaperclipValues) {
    const bostanKey = `BOSTAN_${legacyKey.slice("PAPERCLIP_".length)}`;
    const preferredValue = legacyBostanValues.get(bostanKey) ?? paperclipValue;
    if (shouldWrite(bostanKey)) {
      entriesToWrite[bostanKey] = preferredValue;
    }
    migratedKeys.add(bostanKey);
  }

  for (const [bostanKey, bostanValue] of legacyBostanValues) {
    if (shouldWrite(bostanKey)) {
      entriesToWrite[bostanKey] = bostanValue;
    }
    migratedKeys.add(bostanKey);
  }

  const baseContents =
    targetRaw ??
    [
      "# Bostan environment variables",
      "# Migrated from legacy Paperclip installation without logging secret values",
      "",
    ].join("\n");
  const nextContents =
    Object.keys(entriesToWrite).length > 0
      ? updateEnvFileContents(baseContents, entriesToWrite, { valueEncoding: "minimal" })
      : baseContents;

  return {
    nextContents,
    migratedKeys: [...migratedKeys].sort(),
    entriesToWrite,
  };
}

function resolveSafeInstanceId(rawInstanceId?: string): string {
  const instanceId = resolveBostanInstanceId(rawInstanceId);
  if (!/^[a-zA-Z0-9_-]+$/.test(instanceId)) {
    throw new Error(`Refusing unsafe instance id '${instanceId}'.`);
  }
  return instanceId;
}

function resolveScopeDirectories(options: LegacyMigrationOptions = {}) {
  const userHomeDir = options.userHomeDir ? path.resolve(options.userHomeDir) : os.homedir();
  const legacyHomeDir = options.legacyHomeDir
    ? path.resolve(options.legacyHomeDir)
    : path.resolve(userHomeDir, ".paperclip");
  const targetHomeDir = options.targetHomeDir
    ? path.resolve(options.targetHomeDir)
    : path.resolve(userHomeDir, ".bostan");
  const instanceId = resolveSafeInstanceId(options.instanceId);
  assertDisjointHomeDirectories(legacyHomeDir, targetHomeDir);
  return { userHomeDir, legacyHomeDir, targetHomeDir, instanceId };
}

function collectTreeEntries(
  sourceRoot: string,
  currentDir: string,
  files: string[],
  dirs: string[],
  skippedTransientPaths: string[],
): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = path.join(currentDir, entry.name);
    const rel = path.relative(sourceRoot, abs).replaceAll("\\", "/");
    if (entry.isSymbolicLink()) {
      skippedTransientPaths.push(rel);
      continue;
    }
    if (isTransientRuntimeEntry(entry.name)) {
      skippedTransientPaths.push(rel);
      continue;
    }
    if (entry.isDirectory()) {
      dirs.push(rel);
      collectTreeEntries(sourceRoot, abs, files, dirs, skippedTransientPaths);
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
}

export function discoverLegacyPaperclipInstallation(
  options: LegacyMigrationOptions = {},
): LegacyInstallationDiscovery {
  const { legacyHomeDir, targetHomeDir, instanceId } = resolveScopeDirectories(options);
  const legacyHomeExists = Boolean(assertSafeDirectoryNode(legacyHomeDir, "legacy home directory"));
  const targetHomeExists = Boolean(assertSafeDirectoryNode(targetHomeDir, "target home directory"));

  const discoveredInstances: string[] = [];
  const legacyInstancesRoot = ensureContainedPath(legacyHomeDir, path.join(legacyHomeDir, "instances"), "legacy instances directory");
  if (assertSafeDirectoryChain(legacyHomeDir, legacyInstancesRoot, "legacy instances directory")) {
    if (lstatIfExists(legacyInstancesRoot)) {
      for (const entry of fs.readdirSync(legacyInstancesRoot, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.isSymbolicLink()) {
          discoveredInstances.push(entry.name);
        }
      }
      discoveredInstances.sort();
    }
  }

  const legacyInstanceDir = assertSafeDirectoryChain(
    legacyHomeDir,
    path.join(legacyHomeDir, "instances", instanceId),
    "legacy instance directory",
  );
  const targetInstanceDir = assertSafeDirectoryChain(
    targetHomeDir,
    path.join(targetHomeDir, "instances", instanceId),
    "target instance directory",
  );
  const legacyInstanceExists = Boolean(lstatIfExists(legacyInstanceDir));
  const targetInstanceExists = Boolean(lstatIfExists(targetInstanceDir));

  const instanceLegacyConfig = ensureContainedPath(legacyHomeDir, path.join(legacyInstanceDir, "config.json"), "legacy config.json");
  const rootLegacyConfig = ensureContainedPath(legacyHomeDir, path.join(legacyHomeDir, "config.json"), "legacy root config.json");
  const hasInstanceLegacyConfig = Boolean(assertSafeRegularFile(instanceLegacyConfig, "legacy instance config.json"));
  const hasRootLegacyConfig = Boolean(assertSafeRegularFile(rootLegacyConfig, "legacy root config.json"));
  const legacyConfigPath = hasInstanceLegacyConfig
    ? instanceLegacyConfig
    : hasRootLegacyConfig
      ? rootLegacyConfig
      : null;

  const instanceLegacyEnv = ensureContainedPath(legacyHomeDir, path.join(legacyInstanceDir, ".env"), "legacy .env");
  const rootLegacyEnv = ensureContainedPath(legacyHomeDir, path.join(legacyHomeDir, ".env"), "legacy root .env");
  const hasInstanceLegacyEnv = Boolean(assertSafeRegularFile(instanceLegacyEnv, "legacy instance .env"));
  const hasRootLegacyEnv = Boolean(assertSafeRegularFile(rootLegacyEnv, "legacy root .env"));
  const legacyEnvPath = hasInstanceLegacyEnv
    ? instanceLegacyEnv
    : hasRootLegacyEnv
      ? rootLegacyEnv
      : null;

  const instanceTargetConfig = ensureContainedPath(targetHomeDir, path.join(targetInstanceDir, "config.json"), "target config.json");
  const targetConfigPath = assertSafeRegularFile(instanceTargetConfig, "target config.json")
    ? instanceTargetConfig
    : null;
  const instanceTargetEnv = ensureContainedPath(targetHomeDir, path.join(targetInstanceDir, ".env"), "target .env");
  const targetEnvPath = assertSafeRegularFile(instanceTargetEnv, "target .env")
    ? instanceTargetEnv
    : null;

  let hasConfigConflict = false;
  if (legacyConfigPath && targetConfigPath) {
    const rewrittenLegacy = renderRewrittenConfigJson(
      fs.readFileSync(legacyConfigPath, "utf8"),
      legacyHomeDir,
      targetHomeDir,
    );
    const existingTarget = fs.readFileSync(targetConfigPath, "utf8");
    hasConfigConflict = !configsMatchNormalized(rewrittenLegacy, existingTarget);
  }

  return {
    instanceId,
    legacyHomeDir,
    targetHomeDir,
    legacyHomeExists,
    targetHomeExists,
    discoveredInstances,
    legacyInstanceDir,
    legacyInstanceExists,
    legacyConfigPath,
    legacyEnvPath,
    targetInstanceDir,
    targetInstanceExists,
    targetConfigPath,
    targetEnvPath,
    hasConfigConflict,
  };
}

function resolveCanonicalReceiptPath(targetHomeDir: string, instanceId: string): string {
  return ensureContainedPath(
    targetHomeDir,
    path.join(targetHomeDir, `migration-receipt-${instanceId}.json`),
    "migration receipt",
  );
}

function resolveCompatReceiptPath(targetHomeDir: string): string {
  return ensureContainedPath(targetHomeDir, path.join(targetHomeDir, "migration-receipt.json"), "migration receipt");
}

function allocateUniqueBackupDir(targetHomeDir: string, targetInstanceDir: string): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  for (let seq = 0; seq < 1000; seq += 1) {
    const suffix = seq === 0 ? "" : `-${seq}`;
    const candidate = ensureContainedPath(
      targetHomeDir,
      path.join(targetInstanceDir, `.migration-backup-${timestamp}${suffix}`),
      "backup directory",
    );
    if (!lstatIfExists(candidate)) {
      return candidate;
    }
  }
  throw new Error("Could not allocate a unique migration backup directory.");
}

function normalizePreviousBackups(previousReceipt: Partial<LegacyMigrationReceipt> | null): LegacyMigrationBackupEntry[] {
  if (!previousReceipt) return [];
  if (Array.isArray(previousReceipt.backups)) {
    return previousReceipt.backups
      .filter((entry): entry is LegacyMigrationBackupEntry => Boolean(entry && typeof entry.backupDir === "string"))
      .map((entry) => ({
        backupDir: entry.backupDir,
        restorableFiles: Array.isArray(entry.restorableFiles) ? [...entry.restorableFiles] : [],
      }));
  }
  if (typeof previousReceipt.backupDir === "string" && previousReceipt.backupDir.length > 0) {
    return [
      {
        backupDir: previousReceipt.backupDir,
        restorableFiles: Array.isArray(previousReceipt.restorableFiles) ? [...previousReceipt.restorableFiles] : [],
      },
    ];
  }
  return [];
}

export function migrateLegacyPaperclipToBostan(
  options: LegacyMigrationOptions = {},
): LegacyMigrationResult {
  const dryRun = options.dryRun === true;
  const force = options.force === true;
  const { legacyHomeDir, targetHomeDir, instanceId } = resolveScopeDirectories(options);

  const discovery = discoverLegacyPaperclipInstallation({
    userHomeDir: options.userHomeDir,
    legacyHomeDir,
    targetHomeDir,
    instanceId,
  });

  if (!discovery.legacyHomeExists) {
    throw new Error(`No legacy Paperclip directory found at ${legacyHomeDir}.`);
  }
  if (!discovery.legacyInstanceExists && !discovery.legacyConfigPath && !discovery.legacyEnvPath) {
    throw new Error(
      `No legacy installation found for instance '${instanceId}' under ${legacyHomeDir}.`,
    );
  }
  if (discovery.hasConfigConflict && !force) {
    throw new Error(
      `Configuration conflict: ${discovery.targetConfigPath} already exists and differs from migrated ${discovery.legacyConfigPath}. Re-run with --force to back up the target files and overwrite.`,
    );
  }

  const canonicalReceiptPath = resolveCanonicalReceiptPath(targetHomeDir, instanceId);
  const compatReceiptPath = instanceId === "default" ? resolveCompatReceiptPath(targetHomeDir) : null;
  assertSafeRegularFile(canonicalReceiptPath, "migration receipt");
  if (compatReceiptPath) {
    assertSafeRegularFile(compatReceiptPath, "default migration receipt");
  }

  const activePreviousReceiptPath = lstatIfExists(canonicalReceiptPath)
    ? canonicalReceiptPath
    : compatReceiptPath && lstatIfExists(compatReceiptPath)
      ? compatReceiptPath
      : null;

  const parsedReceipt = activePreviousReceiptPath
    ? (JSON.parse(fs.readFileSync(activePreviousReceiptPath, "utf8")) as Partial<LegacyMigrationReceipt>)
    : null;
  const previousReceipt =
    parsedReceipt &&
    parsedReceipt.schemaVersion === 1 &&
    parsedReceipt.instanceId === instanceId &&
    typeof parsedReceipt.targetHomeDir === "string" &&
    normalizeForComparison(parsedReceipt.targetHomeDir) === normalizeForComparison(targetHomeDir)
      ? parsedReceipt
      : null;

  const targetHomeExistedBefore = discovery.targetHomeExists;
  const createdTargetHome =
    previousReceipt && typeof previousReceipt.createdTargetHome === "boolean"
      ? previousReceipt.createdTargetHome
      : !targetHomeExistedBefore;

  const targetInstanceDir = discovery.targetInstanceDir;
  const legacyInstanceDir = discovery.legacyInstanceDir;

  const relFiles: string[] = [];
  const relDirs: string[] = [];
  const skippedTransientPaths: string[] = [];
  if (discovery.legacyInstanceExists) {
    assertSafeDirectoryChain(legacyHomeDir, legacyInstanceDir, "legacy instance directory");
    collectTreeEntries(legacyInstanceDir, legacyInstanceDir, relFiles, relDirs, skippedTransientPaths);
  }
  if (!discovery.legacyInstanceExists) {
    if (discovery.legacyConfigPath) relFiles.push("config.json");
    if (discovery.legacyEnvPath) relFiles.push(".env");
  }

  const plannedCopiedPaths = new Set<string>(
    previousReceipt && Array.isArray(previousReceipt.copiedPaths) ? previousReceipt.copiedPaths : [],
  );
  const plannedCreatedDirs = new Set<string>(
    previousReceipt && Array.isArray(previousReceipt.createdDirs) ? previousReceipt.createdDirs : [],
  );
  const previousBackups = normalizePreviousBackups(previousReceipt);
  const allRestorableFiles = new Set<string>(
    previousBackups.flatMap((entry) => entry.restorableFiles),
  );

  const trackCreatedDirChain = (dirPath: string) => {
    const resolvedDir = assertSafeDirectoryChain(targetHomeDir, dirPath, "target directory");
    const parts: string[] = [];
    let cursor = resolvedDir;
    const root = path.resolve(targetHomeDir);
    while (normalizeForComparison(cursor) !== normalizeForComparison(root) && isPathContained(root, cursor, false)) {
      parts.push(cursor);
      cursor = path.dirname(cursor);
    }
    for (const candidate of parts.reverse()) {
      const existing = assertSafeDirectoryNode(candidate, "target directory");
      if (!existing) {
        const rel = path.relative(root, candidate).replaceAll("\\", "/");
        plannedCreatedDirs.add(rel);
      }
    }
  };

  let currentBackupDir: string | null = null;
  const currentRestorableFiles = new Set<string>();

  const ensureBackupFile = (targetFilePath: string) => {
    assertSafeDirectoryChain(targetHomeDir, path.dirname(targetFilePath), "backup target parent", true);
    const existing = assertSafeRegularFile(targetFilePath, targetFilePath);
    if (!existing) return;
    if (!currentBackupDir) {
      currentBackupDir = allocateUniqueBackupDir(targetHomeDir, targetInstanceDir);
    }
    const relFromInstance = path.relative(targetInstanceDir, targetFilePath).replaceAll("\\", "/");
    const relFromTargetHome = path.relative(targetHomeDir, targetFilePath).replaceAll("\\", "/");
    if (!dryRun) {
      const backupTarget = ensureContainedPath(
        currentBackupDir,
        path.join(currentBackupDir, relFromInstance),
        "backup file target",
      );
      copyRegularFileAtomically(targetHomeDir, targetFilePath, backupTarget, "backup file target", 0o600);
    }
    currentRestorableFiles.add(relFromTargetHome);
    allRestorableFiles.add(relFromTargetHome);
  };

  if (!dryRun) {
    assertSafeDirectoryNode(targetHomeDir, "target home directory");
    ensurePrivateDir(targetHomeDir);
    trackCreatedDirChain(targetInstanceDir);
    ensurePrivateDir(targetInstanceDir);
    for (const relDir of relDirs) {
      const targetSubDir = assertSafeDirectoryChain(
        targetHomeDir,
        path.join(targetInstanceDir, relDir),
        "target subdirectory",
      );
      trackCreatedDirChain(targetSubDir);
      ensurePrivateDir(targetSubDir);
    }
  } else {
    trackCreatedDirChain(targetInstanceDir);
    for (const relDir of relDirs) {
      trackCreatedDirChain(path.join(targetInstanceDir, relDir));
    }
  }

  let migratedEnvKeys: string[] = [];
  let wroteAnything = false;

  for (const relFile of relFiles) {
    if (relFile === ".env" || relFile === "config.json") continue;
    const srcFile = discovery.legacyInstanceExists
      ? ensureContainedPath(legacyInstanceDir, path.join(legacyInstanceDir, relFile), relFile)
      : ensureContainedPath(legacyHomeDir, path.join(legacyHomeDir, relFile), relFile);
    assertSafeDirectoryChain(legacyHomeDir, path.dirname(srcFile), "legacy parent directory", true);
    const dstFile = ensureContainedPath(targetHomeDir, path.join(targetInstanceDir, relFile), relFile);
    assertSafeDirectoryChain(targetHomeDir, path.dirname(dstFile), "target parent directory", true);
    assertSafeRegularFile(srcFile, srcFile);
    const existingDst = assertSafeRegularFile(dstFile, dstFile);
    const relFromTargetHome = path.relative(targetHomeDir, dstFile).replaceAll("\\", "/");
    const dstExisted = Boolean(existingDst);

    if (!dstExisted || force) {
      if (dstExisted && force) {
        ensureBackupFile(dstFile);
      } else if (!dstExisted) {
        plannedCopiedPaths.add(relFromTargetHome);
      }
      if (!dryRun) {
        copyRegularFileAtomically(
          targetHomeDir,
          srcFile,
          dstFile,
          dstFile,
          isSensitiveRelativePath(relFile) ? 0o600 : undefined,
        );
      }
      wroteAnything = true;
    }
  }

  if (discovery.legacyConfigPath) {
    const targetConfigFile = ensureContainedPath(
      targetHomeDir,
      path.join(targetInstanceDir, "config.json"),
      "target config.json",
    );
    assertSafeDirectoryChain(legacyHomeDir, path.dirname(discovery.legacyConfigPath), "legacy config dir", true);
    assertSafeDirectoryChain(targetHomeDir, path.dirname(targetConfigFile), "target config dir", true);
    assertSafeRegularFile(discovery.legacyConfigPath, "legacy config.json");
    const existingConfigStat = assertSafeRegularFile(targetConfigFile, "target config.json");
    const relFromTargetHome = path.relative(targetHomeDir, targetConfigFile).replaceAll("\\", "/");
    const rewrittenConfig = renderRewrittenConfigJson(
      fs.readFileSync(discovery.legacyConfigPath, "utf8"),
      legacyHomeDir,
      targetHomeDir,
    );
    const existed = Boolean(existingConfigStat);
    const existingRaw = existed ? fs.readFileSync(targetConfigFile, "utf8") : null;

    if (!existed) {
      plannedCopiedPaths.add(relFromTargetHome);
      if (!dryRun) writePrivateFile(targetHomeDir, targetConfigFile, rewrittenConfig, 0o600);
      wroteAnything = true;
    } else if (!configsMatchNormalized(existingRaw ?? "", rewrittenConfig)) {
      ensureBackupFile(targetConfigFile);
      if (!dryRun) writePrivateFile(targetHomeDir, targetConfigFile, rewrittenConfig, 0o600);
      wroteAnything = true;
    }
  }

  if (discovery.legacyEnvPath) {
    const targetEnvFile = ensureContainedPath(
      targetHomeDir,
      path.join(targetInstanceDir, ".env"),
      "target .env",
    );
    assertSafeDirectoryChain(legacyHomeDir, path.dirname(discovery.legacyEnvPath), "legacy .env dir", true);
    assertSafeDirectoryChain(targetHomeDir, path.dirname(targetEnvFile), "target .env dir", true);
    assertSafeRegularFile(discovery.legacyEnvPath, "legacy .env");
    const existingEnvStat = assertSafeRegularFile(targetEnvFile, "target .env");
    const relFromTargetHome = path.relative(targetHomeDir, targetEnvFile).replaceAll("\\", "/");
    const legacyEnvRaw = fs.readFileSync(discovery.legacyEnvPath, "utf8");
    const existed = Boolean(existingEnvStat);
    const targetEnvRaw = existed ? fs.readFileSync(targetEnvFile, "utf8") : null;
    const { nextContents, migratedKeys } = computeMigratedEnv(legacyEnvRaw, targetEnvRaw, force);
    migratedEnvKeys = migratedKeys;

    if (!existed) {
      plannedCopiedPaths.add(relFromTargetHome);
      if (!dryRun) writePrivateFile(targetHomeDir, targetEnvFile, nextContents, 0o600);
      wroteAnything = true;
    } else if (nextContents !== targetEnvRaw) {
      ensureBackupFile(targetEnvFile);
      if (!dryRun) {
        assertSafeDirectoryChain(targetHomeDir, path.dirname(targetEnvFile), "target .env dir", true);
        assertSafeRegularFile(targetEnvFile, "target .env");
        writeEnvFileAtomicallyIfChanged(targetEnvFile, targetEnvRaw, nextContents);
        try {
          fs.chmodSync(targetEnvFile, 0o600);
        } catch {
          // Ignore on Windows.
        }
      }
      wroteAnything = true;
    }
  }

  const allBackups =
    currentBackupDir && currentRestorableFiles.size > 0
      ? [
          ...previousBackups,
          {
            backupDir: currentBackupDir,
            restorableFiles: [...currentRestorableFiles].sort(),
          },
        ]
      : previousBackups;

  const receipt: LegacyMigrationReceipt = {
    schemaVersion: 1,
    migratedAt: new Date().toISOString(),
    instanceId,
    legacyHomeDir,
    targetHomeDir,
    legacyInstanceDir,
    targetInstanceDir,
    backupDir: allBackups[allBackups.length - 1]?.backupDir ?? null,
    backups: allBackups,
    createdTargetHome,
    createdDirs: [...plannedCreatedDirs].sort(),
    copiedPaths: [...plannedCopiedPaths].sort(),
    restorableFiles: [...allRestorableFiles].sort(),
    migratedEnvKeys,
    skippedTransientPaths: skippedTransientPaths.sort(),
  };

  if (!dryRun) {
    const serialized = `${JSON.stringify(receipt, null, 2)}\n`;
    writePrivateFile(targetHomeDir, canonicalReceiptPath, serialized, 0o600);
    if (compatReceiptPath) {
      writePrivateFile(targetHomeDir, compatReceiptPath, serialized, 0o600);
    }
  }

  return {
    dryRun,
    idempotent: !wroteAnything && previousReceipt !== null,
    conflictResolvedWithForce: discovery.hasConfigConflict && force,
    receiptPath: canonicalReceiptPath,
    receipt,
  };
}

export function rollbackBostanMigration(options: {
  userHomeDir?: string;
  targetHomeDir?: string;
  instanceId?: string;
  receiptPath?: string;
} = {}): LegacyMigrationRollbackResult {
  const userHomeDir = options.userHomeDir ? path.resolve(options.userHomeDir) : os.homedir();
  const targetHomeDir = options.targetHomeDir
    ? path.resolve(options.targetHomeDir)
    : path.resolve(userHomeDir, ".bostan");
  const requestedInstanceId = options.instanceId ? resolveSafeInstanceId(options.instanceId) : undefined;
  const fallbackInstanceId = requestedInstanceId ?? resolveSafeInstanceId(undefined);

  assertSafeDirectoryNode(targetHomeDir, "target home directory");

  let receiptPath: string;
  if (options.receiptPath) {
    receiptPath = ensureContainedPath(targetHomeDir, options.receiptPath, "migration receipt");
  } else {
    const canonicalPath = resolveCanonicalReceiptPath(targetHomeDir, fallbackInstanceId);
    const compatPath = fallbackInstanceId === "default" ? resolveCompatReceiptPath(targetHomeDir) : null;
    if (lstatIfExists(canonicalPath)) {
      receiptPath = canonicalPath;
    } else if (compatPath && lstatIfExists(compatPath)) {
      receiptPath = compatPath;
    } else {
      receiptPath = canonicalPath;
    }
  }

  const receiptStats = assertSafeRegularFile(receiptPath, "migration receipt");
  if (!receiptStats) {
    throw new Error(`No Bostan migration receipt found at ${receiptPath}.`);
  }

  const receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8")) as LegacyMigrationReceipt;
  if (
    receipt.schemaVersion !== 1 ||
    typeof receipt.targetHomeDir !== "string" ||
    normalizeForComparison(receipt.targetHomeDir) !== normalizeForComparison(targetHomeDir)
  ) {
    throw new Error(`Migration receipt at ${receiptPath} does not match ${targetHomeDir}.`);
  }
  const receiptInstanceId = resolveSafeInstanceId(receipt.instanceId);
  if (requestedInstanceId && receiptInstanceId !== requestedInstanceId) {
    throw new Error(
      `Migration receipt at ${receiptPath} belongs to instance '${receiptInstanceId}', not '${requestedInstanceId}'.`,
    );
  }
  if (typeof receipt.targetInstanceDir !== "string" || receipt.targetInstanceDir.length === 0) {
    throw new Error(`Migration receipt at ${receiptPath} has an invalid targetInstanceDir.`);
  }
  const validatedTargetInstanceDir = assertSafeDirectoryChain(
    targetHomeDir,
    receipt.targetInstanceDir,
    "receipt targetInstanceDir",
  );
  if (normalizeForComparison(validatedTargetInstanceDir) !== normalizeForComparison(receipt.targetInstanceDir)) {
    throw new Error(`Migration receipt at ${receiptPath} targetInstanceDir must resolve inside ${targetHomeDir}.`);
  }

  const removedPaths: string[] = [];
  const restoredSet = new Set<string>();

  for (const relCopied of receipt.copiedPaths) {
    const absCopied = ensureContainedPath(targetHomeDir, path.join(targetHomeDir, relCopied), relCopied);
    assertSafeDirectoryChain(targetHomeDir, path.dirname(absCopied), relCopied, true);
    if (assertSafeRegularFile(absCopied, relCopied)) {
      fs.rmSync(absCopied, { force: true });
      removedPaths.push(relCopied);
    }
  }

  const backupsToRestore = normalizePreviousBackups(receipt);
  const validatedBackupDirs: string[] = [];

  for (const backupEntry of backupsToRestore) {
    const absBackupDir = assertSafeDirectoryChain(targetHomeDir, backupEntry.backupDir, "backup directory");
    validatedBackupDirs.push(absBackupDir);
    if (!lstatIfExists(absBackupDir)) continue;

    for (const relRestorable of backupEntry.restorableFiles) {
      if (restoredSet.has(relRestorable)) {
        continue;
      }
      const absTarget = ensureContainedPath(targetHomeDir, path.join(targetHomeDir, relRestorable), relRestorable);
      if (!isPathContained(receipt.targetInstanceDir, absTarget, false)) {
        throw new Error(`Invalid backup target path: ${relRestorable}`);
      }
      const relFromInstance = path.relative(receipt.targetInstanceDir, absTarget);
      const absBackupFile = ensureContainedPath(
        absBackupDir,
        path.join(absBackupDir, relFromInstance),
        relRestorable,
      );
      assertSafeDirectoryChain(absBackupDir, path.dirname(absBackupFile), "backup file directory", true);
      if (assertSafeRegularFile(absBackupFile, relRestorable)) {
        copyRegularFileAtomically(targetHomeDir, absBackupFile, absTarget, relRestorable, 0o600);
        restoredSet.add(relRestorable);
      }
    }
  }

  for (const absBackupDir of validatedBackupDirs) {
    assertSafeDirectoryChain(targetHomeDir, absBackupDir, "backup directory");
    if (lstatIfExists(absBackupDir)) {
      fs.rmSync(absBackupDir, { recursive: true, force: true });
    }
  }

  const receiptFilesToRemove = new Set<string>([receiptPath]);
  if (receiptInstanceId === "default") {
    receiptFilesToRemove.add(resolveCanonicalReceiptPath(targetHomeDir, "default"));
    receiptFilesToRemove.add(resolveCompatReceiptPath(targetHomeDir));
  }
  for (const targetReceiptPath of receiptFilesToRemove) {
    if (assertSafeRegularFile(targetReceiptPath, "migration receipt")) {
      fs.rmSync(targetReceiptPath, { force: true });
    }
  }

  const sortedDirs = [...receipt.createdDirs].sort((a, b) => b.length - a.length);
  for (const relDir of sortedDirs) {
    const absDir = assertSafeDirectoryChain(targetHomeDir, path.join(targetHomeDir, relDir), relDir);
    if (lstatIfExists(absDir)) {
      const remaining = fs.readdirSync(absDir);
      if (remaining.length === 0) {
        fs.rmdirSync(absDir);
      }
    }
  }

  let removedTargetHome = false;
  if (receipt.createdTargetHome && assertSafeDirectoryNode(targetHomeDir, "target home directory")) {
    const remainingRoot = fs.readdirSync(targetHomeDir);
    if (remainingRoot.length === 0) {
      fs.rmdirSync(targetHomeDir);
      removedTargetHome = true;
    }
  }

  return {
    rolledBack: true,
    instanceId: receiptInstanceId,
    targetHomeDir,
    removedTargetHome,
    restoredFiles: [...restoredSet].sort(),
    removedPaths,
    removedReceiptPath: receiptPath,
  };
}
