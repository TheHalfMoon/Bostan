import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  resolveInstalledDesktopCliArtifact,
  resolveInstalledDesktopRunnerBinary,
} from "../../packages/bostan-runner/src/live/runner-binary.ts";

function withInstall(t, resourcesPath) {
  const profile = mkdtempSync(path.join(os.tmpdir(), "bostan-runner-install-"));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const runtimeRoot = path.join(profile, ...resourcesPath, "runtime");
  const bin = path.join(runtimeRoot, "dist", "vendor", "paperclip-runner", "bin");
  mkdirSync(bin, { recursive: true });
  return { profile, bin, env: { BOSTAN_DESKTOP_PACKAGED: "1", BOSTAN_DESKTOP_SERVER_ROOT: runtimeRoot } };
}

function windowsHeader(machine) {
  const bytes = Buffer.alloc(70);
  bytes.set([0x4d, 0x5a]);
  bytes.writeUInt32LE(64, 60);
  bytes.writeUInt32LE(0x00004550, 64);
  bytes.writeUInt16LE(machine, 68);
  return bytes;
}

function macHeader(cpu) {
  const bytes = Buffer.alloc(32);
  bytes.writeUInt32LE(0xfeedfacf);
  bytes.writeUInt32LE(cpu, 4);
  return bytes;
}

test("selects the installed Windows daemon independently of a checkout or executable override", t => {
  const { profile, bin, env } = withInstall(t, ["Bostan Installed", "resources"]);
  const other = path.join(profile, "developer-runner.exe");
  writeFileSync(other, windowsHeader(0x8664), { mode: 0o755 });
  const installed = path.join(bin, "paperclip-runnerd.exe");
  writeFileSync(installed, windowsHeader(0x8664), { mode: 0o755 });
  assert.equal(resolveInstalledDesktopRunnerBinary({ ...env, PAPERCLIP_RUNNER_BINARY: other }, "win32", "x64"), installed);
});

test("selects a target-specific daemon from installed macOS Resources before the flat host binary", t => {
  const { bin, env } = withInstall(t, ["Bostan.app", "Contents", "Resources"]);
  writeFileSync(path.join(bin, "paperclip-runnerd"), macHeader(0x01000007), { mode: 0o755 });
  const target = path.join(bin, "darwin-arm64");
  mkdirSync(target);
  const installed = path.join(target, "paperclip-runnerd");
  writeFileSync(installed, macHeader(0x0100000c), { mode: 0o755 });
  assert.equal(resolveInstalledDesktopRunnerBinary(env, "darwin", "arm64"), installed);
});

test("refuses to fall back to source or another daemon if the installed target is missing or invalid", t => {
  const { bin, env } = withInstall(t, ["resources"]);
  assert.throws(() => resolveInstalledDesktopRunnerBinary(env, "win32", "x64"), /installed Bostan daemon is missing/);
  const target = path.join(bin, "win32-x64");
  mkdirSync(target);
  writeFileSync(path.join(bin, "paperclip-runnerd.exe"), windowsHeader(0x8664), { mode: 0o755 });
  writeFileSync(path.join(target, "paperclip-runnerd.exe"), windowsHeader(0xaa64), { mode: 0o755 });
  assert.throws(() => resolveInstalledDesktopRunnerBinary(env, "win32", "x64"), /installed Bostan daemon does not match win32-x64/);
});

test("refuses a target directory linked outside the installed runtime", t => {
  const { profile, bin, env } = withInstall(t, ["resources"]);
  const outside = path.join(profile, "outside");
  mkdirSync(outside);
  writeFileSync(path.join(outside, "paperclip-runnerd.exe"), windowsHeader(0x8664), { mode: 0o755 });
  symlinkSync(outside, path.join(bin, "win32-x64"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => resolveInstalledDesktopRunnerBinary(env, "win32", "x64"), /invalid installed Bostan runner target directory/);
});

test("source resolution remains in charge outside a packaged utility process", () => {
  assert.equal(resolveInstalledDesktopRunnerBinary({}), null);
  assert.equal(resolveInstalledDesktopCliArtifact("opencode-app-server-proxy.cjs", {}), null);
  assert.throws(() => resolveInstalledDesktopRunnerBinary({
    BOSTAN_DESKTOP_PACKAGED: "1", BOSTAN_DESKTOP_SERVER_ROOT: "relative/runtime",
  }), /missing or invalid installed Bostan runtime root/);
});

test("resolves installed desktop CLI artifacts and rejects missing or linked paths", t => {
  const { profile, bin, env } = withInstall(t, ["Bostan Installed", "resources"]);
  const cli = path.join(path.dirname(bin), "cli");
  mkdirSync(cli, { recursive: true });
  const proxy = path.join(cli, "opencode-app-server-proxy.cjs");
  const sidecar = path.join(cli, "acpx-runtime-sidecar.cjs");
  writeFileSync(proxy, "// proxy\n");
  writeFileSync(sidecar, "// sidecar\n");
  assert.equal(resolveInstalledDesktopCliArtifact("opencode-app-server-proxy.cjs", env), proxy);
  assert.equal(resolveInstalledDesktopCliArtifact("acpx-runtime-sidecar.cjs", env), sidecar);

  rmSync(sidecar);
  assert.throws(
    () => resolveInstalledDesktopCliArtifact("acpx-runtime-sidecar.cjs", env),
    /installed Bostan runner artifact is missing \(acpx-runtime-sidecar\.cjs\)/,
  );

  const outsideCli = path.join(profile, "outside-cli");
  mkdirSync(outsideCli);
  writeFileSync(path.join(outsideCli, "opencode-app-server-proxy.cjs"), "// escaped\n");
  rmSync(cli, { recursive: true, force: true });
  symlinkSync(outsideCli, cli, process.platform === "win32" ? "junction" : "dir");
  assert.throws(
    () => resolveInstalledDesktopCliArtifact("opencode-app-server-proxy.cjs", env),
    /invalid installed Bostan runtime directory/,
  );
});
