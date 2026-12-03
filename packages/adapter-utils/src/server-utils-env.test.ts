import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveBostanInstanceRoot } from "@bostan/shared/home-paths";
import { resolvePaperclipInstanceRootForAdapter, sanitizeInheritedPaperclipEnv } from "./server-utils.js";

describe("resolvePaperclipInstanceRootForAdapter", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses the process environment when no environment is injected", () => {
    const home = path.resolve("ambient-home");
    vi.stubEnv("PAPERCLIP_HOME", home);
    vi.stubEnv("PAPERCLIP_INSTANCE_ID", "ambient");

    expect(resolvePaperclipInstanceRootForAdapter()).toBe(path.join(home, "instances", "ambient"));
    expect(resolvePaperclipInstanceRootForAdapter()).toBe(resolveBostanInstanceRoot());
  });

  it("keeps injected environments isolated, including when empty", () => {
    const home = path.resolve("isolated-home");
    vi.stubEnv("PAPERCLIP_HOME", path.resolve("ambient-home"));
    vi.stubEnv("PAPERCLIP_INSTANCE_ID", "ambient");

    const input = { env: { PAPERCLIP_HOME: home } };
    expect(resolvePaperclipInstanceRootForAdapter(input)).toBe(path.join(home, "instances", "default"));
    expect(resolvePaperclipInstanceRootForAdapter(input)).toBe(resolveBostanInstanceRoot(input));
    expect(resolvePaperclipInstanceRootForAdapter({ env: {} }))
      .toBe(path.join(os.homedir(), ".paperclip", "instances", "default"));
  });

  it("honors explicit overrides, and expands the legacy home prefix when the override is blank", () => {
    const env = { PAPERCLIP_HOME: " ~/fixture ", PAPERCLIP_INSTANCE_ID: " env-instance " };
    const input = { env, homeDir: " ./explicit-home ", instanceId: " explicit-id " };
    expect(resolvePaperclipInstanceRootForAdapter(input))
      .toBe(path.resolve("explicit-home", "instances", "explicit-id"));
    expect(resolvePaperclipInstanceRootForAdapter(input)).toBe(resolveBostanInstanceRoot(input));
    expect(resolvePaperclipInstanceRootForAdapter({ env, homeDir: " ", instanceId: " " }))
      .toBe(path.join(os.homedir(), "fixture", "instances", "env-instance"));
  });

  it("keeps rejecting an invalid instance ID before resolving the path", () => {
    const input = { env: { PAPERCLIP_INSTANCE_ID: "../outside" } };
    expect(() => resolvePaperclipInstanceRootForAdapter(input))
      .toThrow("Invalid PAPERCLIP_INSTANCE_ID '../outside'.");
  });
});

describe("sanitizeInheritedPaperclipEnv", () => {
  it("drops the host-only Paperclip CLI command pointer", () => {
    expect(sanitizeInheritedPaperclipEnv({
      PAPERCLIPAI_CMD: "node /missing/paperclipai/dist/index.js",
      PAPERCLIP_RUNTIME_API_URL: "http://127.0.0.1:3100",
      PATH: "/usr/bin",
    })).toEqual({
      PAPERCLIP_RUNTIME_API_URL: "http://127.0.0.1:3100",
      PATH: "/usr/bin",
    });
  });
});
