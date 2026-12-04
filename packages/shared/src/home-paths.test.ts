import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resolveDefaultBackupDir,
  resolveDefaultEmbeddedPostgresDir,
  resolveDefaultLogsDir,
  resolveDefaultSecretsKeyFilePath,
  resolveDefaultStorageDir,
  resolveBostanConfigPathForInstance,
  resolveBostanHomeDir,
  resolveBostanInstanceId,
  resolveBostanInstanceRoot,
} from "./home-paths.js";

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...ORIGINAL_ENV };
});

describe("home path resolution", () => {
  it("resolves config and runtime data directly under the instance root", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "bostan-home-paths-"));
    process.env.BOSTAN_HOME = home;
    delete process.env.PAPERCLIP_HOME;
    delete process.env.BOSTAN_INSTANCE_ID;
    delete process.env.PAPERCLIP_INSTANCE_ID;

    const instanceRoot = path.join(home, "instances", "default");
    expect(resolveBostanInstanceRoot()).toBe(instanceRoot);
    expect(resolveBostanConfigPathForInstance()).toBe(path.join(instanceRoot, "config.json"));
    expect(resolveDefaultEmbeddedPostgresDir()).toBe(path.join(instanceRoot, "db"));
    expect(resolveDefaultBackupDir()).toBe(path.join(instanceRoot, "data", "backups"));
    expect(resolveDefaultLogsDir()).toBe(path.join(instanceRoot, "logs"));
    expect(resolveDefaultStorageDir()).toBe(path.join(instanceRoot, "data", "storage"));
    expect(resolveDefaultSecretsKeyFilePath()).toBe(path.join(instanceRoot, "secrets", "master.key"));
  });

  it("prefers BOSTAN_* env vars, defaults fresh installs to ~/.bostan, and discovers ~/.paperclip", () => {
    const fakeUserHome = fs.mkdtempSync(path.join(os.tmpdir(), "bostan-user-home-"));
    try {
      vi.spyOn(os, "homedir").mockReturnValue(fakeUserHome);
      expect(resolveBostanHomeDir(undefined, {})).toBe(path.resolve(fakeUserHome, ".bostan"));

      const legacyDir = path.join(fakeUserHome, ".paperclip");
      fs.mkdirSync(legacyDir, { recursive: true });
      expect(resolveBostanHomeDir(undefined, {})).toBe(legacyDir);

      fs.mkdirSync(path.join(fakeUserHome, ".bostan"), { recursive: true });
      expect(resolveBostanHomeDir(undefined, {})).toBe(path.resolve(fakeUserHome, ".bostan"));

      expect(resolveBostanHomeDir(undefined, {
        BOSTAN_HOME: path.join(fakeUserHome, "bostan-env"),
        PAPERCLIP_HOME: path.join(fakeUserHome, "paperclip-env"),
      })).toBe(path.resolve(fakeUserHome, "bostan-env"));

      expect(resolveBostanInstanceId(undefined, {
        BOSTAN_INSTANCE_ID: "bostan_inst",
        PAPERCLIP_INSTANCE_ID: "legacy_inst",
      })).toBe("bostan_inst");
    } finally {
      fs.rmSync(fakeUserHome, { recursive: true, force: true });
    }
  });
});
