import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  discoverLegacyPaperclipInstallation,
  migrateLegacyPaperclipToBostan,
  rollbackBostanMigration,
} from "../config/legacy-migration.js";
import { migrateCommand } from "../commands/migrate.js";

const tempDirs: string[] = [];
const INSTANCE_ENV_KEYS = ["BOSTAN_INSTANCE_ID", "PAPERCLIP_INSTANCE_ID"] as const;
let savedInstanceEnv: Partial<Record<(typeof INSTANCE_ENV_KEYS)[number], string | undefined>> = {};

function createTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bostan-legacy-migration-"));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  savedInstanceEnv = {};
  for (const key of INSTANCE_ENV_KEYS) {
    savedInstanceEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of INSTANCE_ENV_KEYS) {
    const previous = savedInstanceEnv[key];
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("legacy Paperclip -> Bostan migration", () => {
  it("performs copy-first migration, rewrites internal .paperclip paths, skips transient runtime files, and keeps legacy home intact", () => {
    const userHome = createTempHome();
    const legacyHome = path.join(userHome, ".paperclip");
    const targetHome = path.join(userHome, ".bostan");
    const legacyInstance = path.join(legacyHome, "instances", "default");
    fs.mkdirSync(path.join(legacyInstance, "data"), { recursive: true });
    fs.mkdirSync(path.join(legacyInstance, "db"), { recursive: true });

    const originalConfig = {
      database: {
        mode: "embedded-postgres",
        embeddedPostgresDataDir: path.join(legacyInstance, "db"),
      },
      storage: {
        localDisk: {
          baseDir: `${legacyInstance.replaceAll("\\", "/")}/data/storage`,
        },
      },
    };
    fs.writeFileSync(path.join(legacyInstance, "config.json"), `${JSON.stringify(originalConfig, null, 2)}\n`);
    fs.writeFileSync(path.join(legacyInstance, "data", "artifact.txt"), "preserved-data\n");
    fs.writeFileSync(path.join(legacyInstance, "db", "postmaster.pid"), "99999\n");

    const result = migrateLegacyPaperclipToBostan({ userHomeDir: userHome, instanceId: "default" });

    expect(result.dryRun).toBe(false);
    expect(result.idempotent).toBe(false);
    expect(fs.existsSync(path.join(legacyInstance, "config.json"))).toBe(true);
    expect(fs.existsSync(path.join(legacyInstance, "db", "postmaster.pid"))).toBe(true);

    const targetInstance = path.join(targetHome, "instances", "default");
    const migratedConfig = JSON.parse(fs.readFileSync(path.join(targetInstance, "config.json"), "utf8"));
    expect(migratedConfig.database.embeddedPostgresDataDir).toBe(path.join(targetInstance, "db"));
    expect(migratedConfig.storage.localDisk.baseDir).toBe(`${targetInstance.replaceAll("\\", "/")}/data/storage`);
    expect(fs.readFileSync(path.join(targetInstance, "data", "artifact.txt"), "utf8")).toBe("preserved-data\n");
    expect(fs.existsSync(path.join(targetInstance, "db", "postmaster.pid"))).toBe(false);
    expect(result.receipt.skippedTransientPaths).toContain("db/postmaster.pid");
    expect(fs.existsSync(result.receiptPath)).toBe(true);
  });

  it("migrates PAPERCLIP_* secrets to BOSTAN_* without ever logging or returning secret values", async () => {
    const userHome = createTempHome();
    const legacyInstance = path.join(userHome, ".paperclip", "instances", "default");
    fs.mkdirSync(legacyInstance, { recursive: true });

    const fakeJwtSecret = "unit-test-non-secret-jwt-token-placeholder-001";
    const fakeToolSecret = "unit-test-non-secret-tool-signing-placeholder-002";
    fs.writeFileSync(
      path.join(legacyInstance, ".env"),
      [
        `PAPERCLIP_AGENT_JWT_SECRET=${fakeJwtSecret}`,
        `PAPERCLIP_TOOL_ACTION_SIGNING_SECRET=${fakeToolSecret}`,
        "",
      ].join("\n"),
    );

    const stdoutWrites: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
      stdoutWrites.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    }) as typeof process.stdout.write);

    await migrateCommand({
      legacyDir: path.join(userHome, ".paperclip"),
      targetDir: path.join(userHome, ".bostan"),
      instance: "default",
      json: true,
    });

    const combinedOutput = stdoutWrites.join("");
    expect(combinedOutput).not.toContain(fakeJwtSecret);
    expect(combinedOutput).not.toContain(fakeToolSecret);
    expect(combinedOutput).toContain("BOSTAN_AGENT_JWT_SECRET");
    expect(combinedOutput).toContain("BOSTAN_TOOL_ACTION_SIGNING_SECRET");

    const receiptRaw = fs.readFileSync(path.join(userHome, ".bostan", "migration-receipt.json"), "utf8");
    expect(receiptRaw).not.toContain(fakeJwtSecret);
    expect(receiptRaw).not.toContain(fakeToolSecret);

    const targetEnvRaw = fs.readFileSync(path.join(userHome, ".bostan", "instances", "default", ".env"), "utf8");
    expect(targetEnvRaw).toContain(`BOSTAN_AGENT_JWT_SECRET=${fakeJwtSecret}`);
    expect(targetEnvRaw).toContain(`PAPERCLIP_AGENT_JWT_SECRET=${fakeJwtSecret}`);
    expect(targetEnvRaw).toContain(`BOSTAN_TOOL_ACTION_SIGNING_SECRET=${fakeToolSecret}`);
    expect(targetEnvRaw).toContain(`PAPERCLIP_TOOL_ACTION_SIGNING_SECRET=${fakeToolSecret}`);
  });

  it("supports idempotent re-run, refuses conflicting config unless --force, and backs up overwritten target", () => {
    const userHome = createTempHome();
    const legacyInstance = path.join(userHome, ".paperclip", "instances", "default");
    const targetInstance = path.join(userHome, ".bostan", "instances", "default");
    fs.mkdirSync(legacyInstance, { recursive: true });
    fs.writeFileSync(path.join(legacyInstance, "config.json"), JSON.stringify({ server: { port: 3100 } }, null, 2));

    const first = migrateLegacyPaperclipToBostan({ userHomeDir: userHome, instanceId: "default" });
    expect(first.idempotent).toBe(false);

    const second = migrateLegacyPaperclipToBostan({ userHomeDir: userHome, instanceId: "default" });
    expect(second.idempotent).toBe(true);

    // Introduce a conflicting config edit at target
    fs.writeFileSync(path.join(targetInstance, "config.json"), JSON.stringify({ server: { port: 4200 } }, null, 2));
    const discovery = discoverLegacyPaperclipInstallation({ userHomeDir: userHome, instanceId: "default" });
    expect(discovery.hasConfigConflict).toBe(true);

    expect(() => migrateLegacyPaperclipToBostan({ userHomeDir: userHome, instanceId: "default" })).toThrow(
      "Configuration conflict",
    );

    const forced = migrateLegacyPaperclipToBostan({
      userHomeDir: userHome,
      instanceId: "default",
      force: true,
    });
    expect(forced.conflictResolvedWithForce).toBe(true);
    expect(forced.receipt.backupDir).toBeTruthy();
    expect(fs.existsSync(path.join(forced.receipt.backupDir!, "config.json"))).toBe(true);
    const currentConfig = JSON.parse(fs.readFileSync(path.join(targetInstance, "config.json"), "utf8"));
    expect(currentConfig.server.port).toBe(3100);

    // Rollback restores pre-force config.json and leaves legacy untouched
    const rollback = rollbackBostanMigration({ userHomeDir: userHome, instanceId: "default" });
    expect(rollback.rolledBack).toBe(true);
    expect(rollback.restoredFiles).toContain("instances/default/config.json");
    expect(JSON.parse(fs.readFileSync(path.join(targetInstance, "config.json"), "utf8")).server.port).toBe(4200);
    expect(fs.existsSync(path.join(legacyInstance, "config.json"))).toBe(true);
  });

  it("performs zero filesystem writes on --dry-run and removes fresh target home on rollback", () => {
    const userHome = createTempHome();
    const legacyInstance = path.join(userHome, ".paperclip", "instances", "default");
    const targetHome = path.join(userHome, ".bostan");
    fs.mkdirSync(legacyInstance, { recursive: true });
    fs.writeFileSync(path.join(legacyInstance, "config.json"), JSON.stringify({ server: { host: "127.0.0.1" } }));

    const dry = migrateLegacyPaperclipToBostan({
      userHomeDir: userHome,
      instanceId: "default",
      dryRun: true,
    });
    expect(dry.dryRun).toBe(true);
    expect(fs.existsSync(targetHome)).toBe(false);

    migrateLegacyPaperclipToBostan({ userHomeDir: userHome, instanceId: "default" });
    expect(fs.existsSync(targetHome)).toBe(true);

    const rolled = rollbackBostanMigration({ userHomeDir: userHome, instanceId: "default" });
    expect(rolled.removedTargetHome).toBe(true);
    expect(fs.existsSync(targetHome)).toBe(false);
    expect(fs.existsSync(path.join(legacyInstance, "config.json"))).toBe(true);
  });

  it("rejects dangling symlinks/junctions, hardlinks, and overlapping home directories", () => {
    const userHome = createTempHome();
    const legacyHome = path.join(userHome, ".paperclip");
    const targetHome = path.join(userHome, ".bostan");
    const legacyInstance = path.join(legacyHome, "instances", "default");
    const targetInstance = path.join(targetHome, "instances", "default");
    fs.mkdirSync(legacyInstance, { recursive: true });
    fs.writeFileSync(path.join(legacyInstance, "config.json"), JSON.stringify({ server: { port: 3100 } }));

    // Overlapping directories must fail.
    expect(() =>
      migrateLegacyPaperclipToBostan({
        legacyHomeDir: legacyHome,
        targetHomeDir: legacyHome,
        instanceId: "default",
      }),
    ).toThrow("Refusing overlapping legacy directory");
    expect(() =>
      migrateLegacyPaperclipToBostan({
        legacyHomeDir: legacyHome,
        targetHomeDir: path.join(legacyHome, "nested"),
        instanceId: "default",
      }),
    ).toThrow("Refusing overlapping legacy directory");

    // Dangling junction/symlink inside target instance chain must be caught even though existsSync is false.
    fs.mkdirSync(path.join(targetHome, "instances"), { recursive: true });
    const missingTarget = path.join(userHome, "nonexistent-escape-dir");
    fs.symlinkSync(missingTarget, targetInstance, process.platform === "win32" ? "junction" : "dir");
    expect(() =>
      migrateLegacyPaperclipToBostan({
        legacyHomeDir: legacyHome,
        targetHomeDir: targetHome,
        instanceId: "default",
      }),
    ).toThrow("Refusing symbolic link");
    fs.rmSync(targetInstance, { force: true });

    // Hardlinked target file (nlink > 1) must be refused before overwriting or backing up.
    fs.mkdirSync(targetInstance, { recursive: true });
    const outsideVictim = path.join(userHome, "victim.json");
    fs.writeFileSync(outsideVictim, JSON.stringify({ untouched: true }));
    fs.linkSync(outsideVictim, path.join(targetInstance, "config.json"));
    expect(() =>
      migrateLegacyPaperclipToBostan({
        legacyHomeDir: legacyHome,
        targetHomeDir: targetHome,
        instanceId: "default",
        force: true,
      }),
    ).toThrow("Refusing hardlinked file");
  });

  it("preserves BOSTAN_* precedence in .env regardless of key ordering", () => {
    const userHome = createTempHome();
    const legacyInstance = path.join(userHome, ".paperclip", "instances", "default");
    fs.mkdirSync(legacyInstance, { recursive: true });
    const bostanFirstSecret = "bostan-explicit-value-wins-regardless-of-order";
    const paperclipLaterSecret = "paperclip-fallback-value-should-not-overwrite";
    fs.writeFileSync(
      path.join(legacyInstance, ".env"),
      [
        `BOSTAN_AGENT_JWT_SECRET=${bostanFirstSecret}`,
        `PAPERCLIP_AGENT_JWT_SECRET=${paperclipLaterSecret}`,
        "PAPERCLIP_ONLY_KEY=from-legacy-only",
        "",
      ].join("\n"),
    );

    migrateLegacyPaperclipToBostan({ userHomeDir: userHome, instanceId: "default" });
    const targetEnvRaw = fs.readFileSync(path.join(userHome, ".bostan", "instances", "default", ".env"), "utf8");
    expect(targetEnvRaw).toContain(`BOSTAN_AGENT_JWT_SECRET=${bostanFirstSecret}`);
    expect(targetEnvRaw).not.toContain(`BOSTAN_AGENT_JWT_SECRET=${paperclipLaterSecret}`);
    expect(targetEnvRaw).toContain("BOSTAN_ONLY_KEY=from-legacy-only");
  });

  it("isolates per-instance receipts, retains multi-force backups across idempotent reruns, and rolls back only the requested instance", async () => {
    const userHome = createTempHome();
    const legacyHome = path.join(userHome, ".paperclip");
    const targetHome = path.join(userHome, ".bostan");
    const defaultLegacy = path.join(legacyHome, "instances", "default");
    const stagingLegacy = path.join(legacyHome, "instances", "staging");
    const stagingTarget = path.join(targetHome, "instances", "staging");
    fs.mkdirSync(defaultLegacy, { recursive: true });
    fs.mkdirSync(stagingLegacy, { recursive: true });
    fs.mkdirSync(stagingTarget, { recursive: true });

    fs.writeFileSync(path.join(defaultLegacy, "config.json"), JSON.stringify({ server: { port: 3100 } }));
    // Pre-existing v0 config at staging target before migration starts.
    fs.writeFileSync(path.join(stagingTarget, "config.json"), JSON.stringify({ server: { port: 9000 } }));
    fs.writeFileSync(path.join(stagingLegacy, "config.json"), JSON.stringify({ server: { port: 5100 } }));

    const defResult = migrateLegacyPaperclipToBostan({
      legacyHomeDir: legacyHome,
      targetHomeDir: targetHome,
      instanceId: "default",
    });
    const force1 = migrateLegacyPaperclipToBostan({
      legacyHomeDir: legacyHome,
      targetHomeDir: targetHome,
      instanceId: "staging",
      force: true,
    });
    fs.writeFileSync(path.join(stagingLegacy, "config.json"), JSON.stringify({ server: { port: 5200 } }));
    const force2 = migrateLegacyPaperclipToBostan({
      legacyHomeDir: legacyHome,
      targetHomeDir: targetHome,
      instanceId: "staging",
      force: true,
    });
    const rerunStaging = migrateLegacyPaperclipToBostan({
      legacyHomeDir: legacyHome,
      targetHomeDir: targetHome,
      instanceId: "staging",
    });

    expect(force1.receipt.backups).toHaveLength(1);
    expect(force2.receipt.backups).toHaveLength(2);
    expect(rerunStaging.idempotent).toBe(true);
    expect(rerunStaging.receipt.backups).toHaveLength(2);
    expect(fs.existsSync(defResult.receiptPath)).toBe(true);
    expect(fs.existsSync(rerunStaging.receiptPath)).toBe(true);

    // Roll back only staging via CLI migrateCommand(--rollback --instance staging).
    await migrateCommand({
      rollback: true,
      instance: "staging",
      targetDir: targetHome,
    });

    // Original v0 (port 9000) is restored, both backup dirs cleaned up, and default instance untouched.
    const restoredStaging = JSON.parse(fs.readFileSync(path.join(stagingTarget, "config.json"), "utf8"));
    expect(restoredStaging.server.port).toBe(9000);
    expect(fs.existsSync(rerunStaging.receiptPath)).toBe(false);
    for (const entry of rerunStaging.receipt.backups) {
      expect(fs.existsSync(entry.backupDir)).toBe(false);
    }
    expect(fs.existsSync(path.join(targetHome, "instances", "default", "config.json"))).toBe(true);
    expect(fs.existsSync(defResult.receiptPath)).toBe(true);
  });

  it("rejects rollback when receipt targetInstanceDir points outside targetHomeDir", () => {
    const tmp = createTempHome();
    const legacyHome = path.join(tmp, ".paperclip");
    const targetHome = path.join(tmp, ".bostan");
    const outsideDir = path.join(tmp, "outside");
    fs.mkdirSync(path.join(legacyHome, "instances", "default"), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(legacyHome, "instances", "default", "config.json"), JSON.stringify({ server: { port: 3100 } }));

    const result = migrateLegacyPaperclipToBostan({
      legacyHomeDir: legacyHome,
      targetHomeDir: targetHome,
      instanceId: "default",
    });
    const raw = JSON.parse(fs.readFileSync(result.receiptPath, "utf8")) as Record<string, unknown>;
    raw.targetInstanceDir = outsideDir;
    fs.writeFileSync(result.receiptPath, JSON.stringify(raw, null, 2));

    expect(() => rollbackBostanMigration({ targetHomeDir: targetHome, instanceId: "default" })).toThrow(
      /targetInstanceDir/,
    );
  });
});
