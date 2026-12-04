import {
  migrateLegacyPaperclipToBostan,
  rollbackBostanMigration,
} from "../config/legacy-migration.js";

export type MigrateCommandOptions = {
  instance?: string;
  dryRun?: boolean;
  force?: boolean;
  rollback?: boolean;
  json?: boolean;
  legacyDir?: string;
  targetDir?: string;
};

export async function migrateCommand(opts: MigrateCommandOptions = {}): Promise<void> {
  if (opts.rollback) {
    const result = rollbackBostanMigration({
      instanceId: opts.instance,
      targetHomeDir: opts.targetDir,
    });
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    process.stdout.write(
      `Rolled back Bostan migration in ${result.targetHomeDir} (removed=${result.removedPaths.length}, restored=${result.restoredFiles.length}).\n`,
    );
    return;
  }

  const result = migrateLegacyPaperclipToBostan({
    instanceId: opts.instance,
    legacyHomeDir: opts.legacyDir,
    targetHomeDir: opts.targetDir,
    dryRun: opts.dryRun === true,
    force: opts.force === true,
  });

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  const mode = result.dryRun ? "Dry run" : result.idempotent ? "Already migrated" : "Migrated";
  process.stdout.write(
    `${mode}: ${result.receipt.legacyInstanceDir} -> ${result.receipt.targetInstanceDir} (copied=${result.receipt.copiedPaths.length}, envKeys=${result.receipt.migratedEnvKeys.length}, receipt=${result.receiptPath}).\n`,
  );
}
