import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  describeLocalInstancePaths,
  expandHomePrefix,
  resolveBostanHomeDir,
  resolveBostanInstanceId,
} from "../config/home.js";

const ORIGINAL_ENV = { ...process.env };

describe("home path resolution", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...ORIGINAL_ENV };
  });

  it("defaults to ~/.bostan on clean systems and discovers ~/.paperclip when present", () => {
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "bostan-cli-user-"));
    try {
      vi.spyOn(os, "homedir").mockReturnValue(fakeHome);
      delete process.env.BOSTAN_HOME;
      delete process.env.PAPERCLIP_HOME;
      delete process.env.BOSTAN_INSTANCE_ID;
      delete process.env.PAPERCLIP_INSTANCE_ID;

      expect(resolveBostanHomeDir()).toBe(path.resolve(fakeHome, ".bostan"));
      fs.mkdirSync(path.join(fakeHome, ".paperclip"), { recursive: true });
      expect(resolveBostanHomeDir()).toBe(path.resolve(fakeHome, ".paperclip"));
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("prefers BOSTAN_HOME over PAPERCLIP_HOME and supports legacy env aliases", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "bostan-home-paths-"));
    process.env.BOSTAN_HOME = home;
    process.env.PAPERCLIP_HOME = path.join(os.tmpdir(), "legacy-ignored");
    delete process.env.BOSTAN_INSTANCE_ID;
    delete process.env.PAPERCLIP_INSTANCE_ID;

    const paths = describeLocalInstancePaths();
    expect(paths.homeDir).toBe(home);
    expect(paths.instanceId).toBe("default");
    expect(paths.configPath).toBe(path.resolve(home, "instances", "default", "config.json"));

    delete process.env.BOSTAN_HOME;
    process.env.PAPERCLIP_HOME = "~/bostan-legacy-home";
    expect(resolveBostanHomeDir()).toBe(path.resolve(os.homedir(), "bostan-legacy-home"));
    expect(resolveBostanInstanceId("dev_1")).toBe("dev_1");
  });

  it("rejects invalid instance ids", () => {
    expect(() => resolveBostanInstanceId("bad/id")).toThrow(/Invalid BOSTAN_INSTANCE_ID/);
    expect(() => resolveBostanInstanceId(undefined, { PAPERCLIP_INSTANCE_ID: "bad/id" })).toThrow(/Invalid PAPERCLIP_INSTANCE_ID/);
  });

  it("expands ~ prefixes", () => {
    expect(expandHomePrefix("~")).toBe(os.homedir());
    expect(expandHomePrefix("~/x/y")).toBe(path.resolve(os.homedir(), "x/y"));
  });
});
