import path from "node:path";
import * as p from "@clack/prompts";
import pc from "picocolors";
import { formatDatabaseBackupResult, runDatabaseBackup } from "@bostan/db";
import {
  expandHomePrefix,
  resolveDefaultBackupDir,
  resolveBostanInstanceId,
} from "../config/home.js";
import { readConfig, resolveConfigPath } from "../config/store.js";
import { printPaperclipCliBanner } from "../utils/banner.js";

type DbBackupOptions = {
  config?: string;
  dir?: string;
  retentionDays?: number;
  filenamePrefix?: string;
  json?: boolean;
};

export function resolveConnectionString(
  configPath?: string,
  config: ReturnType<typeof readConfig> = readConfig(configPath),
): { value: string; source: string } {
  const envUrl = process.env.DATABASE_URL?.trim();
  if (envUrl) return { value: envUrl, source: "DATABASE_URL" };

  if (config?.database.mode === "postgres" && config.database.connectionString?.trim()) {
    return { value: config.database.connectionString.trim(), source: "config.database.connectionString" };
  }

  // An explicitly configured external database must never silently fall back to
  // the embedded instance: doing so can produce a successful but wrong backup.
  if (config?.database.mode === "postgres") {
    throw new Error("Postgres backup requires a configured database connection string or DATABASE_URL.");
  }

  const port = config?.database.embeddedPostgresPort ?? 54329;
  return {
    value: `postgres://paperclip:paperclip@127.0.0.1:${port}/paperclip`,
    source: `embedded-postgres@${port}`,
  };
}

function normalizeRetentionDays(value: number | undefined, fallback: number): number {
  const candidate = value ?? fallback;
  if (!Number.isInteger(candidate) || candidate < 1) {
    throw new Error(`Invalid retention days '${String(candidate)}'. Use a positive integer.`);
  }
  return candidate;
}

function resolveBackupDir(raw: string): string {
  return path.resolve(expandHomePrefix(raw.trim()));
}

export async function dbBackupCommand(opts: DbBackupOptions): Promise<void> {
  printPaperclipCliBanner();
  p.intro(pc.bgCyan(pc.black(" bostan db:backup ")));

  const configPath = resolveConfigPath(opts.config);
  const config = readConfig(opts.config);
  const connection = resolveConnectionString(opts.config, config);
  const defaultDir = resolveDefaultBackupDir(resolveBostanInstanceId());
  // An explicitly supplied empty destination is an error, not permission to
  // silently write a backup to the default directory or process.cwd().
  if (opts.dir !== undefined && !opts.dir.trim()) {
    throw new Error("Backup directory must not be empty.");
  }
  if (opts.dir === undefined && config?.database.backup.dir !== undefined && !config.database.backup.dir.trim()) {
    throw new Error("Invalid backup directory in config.");
  }
  const configuredDir = opts.dir?.trim() ?? config?.database.backup.dir?.trim() ?? defaultDir;
  const backupDir = resolveBackupDir(configuredDir);
  const retentionDays = normalizeRetentionDays(
    opts.retentionDays,
    config?.database.backup.retentionDays ?? 30,
  );
  // A prefix becomes part of a filesystem path and the retention-pruning selector.
  // Never allow separators, traversal, or an empty explicit prefix.
  if (opts.filenamePrefix !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(opts.filenamePrefix)) {
    throw new Error("Invalid backup filename prefix. Use letters, numbers, underscores or hyphens.");
  }
  const filenamePrefix = opts.filenamePrefix ?? "bostan";

  p.log.message(pc.dim(`Config: ${configPath}`));
  p.log.message(pc.dim(`Connection source: ${connection.source}`));
  p.log.message(pc.dim(`Backup dir: ${backupDir}`));
  p.log.message(pc.dim(`Retention: ${retentionDays} day(s)`));

  const spinner = p.spinner();
  spinner.start("Creating database backup...");
  try {
    const result = await runDatabaseBackup({
      connectionString: connection.value,
      backupDir,
      retention: { dailyDays: retentionDays, weeklyWeeks: 4, monthlyMonths: 1 },
      filenamePrefix,
    });
    spinner.stop(`Backup saved: ${formatDatabaseBackupResult(result)}`);

    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            backupFile: result.backupFile,
            sizeBytes: result.sizeBytes,
            prunedCount: result.prunedCount,
            backupDir,
            retentionDays,
            connectionSource: connection.source,
          },
          null,
          2,
        ),
      );
    }
    p.outro(pc.green("Backup completed."));
  } catch (err) {
    spinner.stop(pc.red("Backup failed."));
    throw err;
  }
}
