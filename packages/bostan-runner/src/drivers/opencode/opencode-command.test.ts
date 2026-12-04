import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { resolvePinnedOpenCodeCommand } from "./opencode-server-driver.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function installed(layout: "source" | "standalone" | "vendored", platform: string, architecture: string, name: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "paperclip-opencode-install-")));
  roots.push(root);
  const issuer = join(root, layout === "vendored" ? "dist/vendor/paperclip-runner/drivers/opencode/driver.js"
    : layout === "source" ? "src/drivers/opencode/driver.ts" : "dist/drivers/opencode/driver.js");
  const wrapper = join(root, "node_modules/opencode-ai");
  const artifact = join(root, "node_modules", name);
  const executable = join(artifact, "bin", platform === "win32" ? "opencode.exe" : "opencode");
  await mkdir(dirname(issuer), { recursive: true });
  await mkdir(join(wrapper, "bin"), { recursive: true });
  await mkdir(dirname(executable), { recursive: true });
  await writeFile(join(wrapper, "package.json"), JSON.stringify({ name: "opencode-ai", version: "1.18.34", optionalDependencies: { [name]: "1.18.34" } }));
  const placeholder = 'echo "postinstall was not run" >&2\nexit 1\n';
  await writeFile(join(wrapper, "bin/opencode.exe"), placeholder, { mode: 0o755 });
  await writeFile(join(artifact, "package.json"), JSON.stringify({ name, version: "1.18.34", os: [platform], cpu: [architecture] }));
  await writeFile(executable, "#!/bin/sh\necho 1.18.34\n", { mode: 0o755 });
  return { issuer: pathToFileURL(issuer), wrapper, artifact, executable, root, placeholder };
}

it.each(["source", "standalone", "vendored"] as const)("resolves the platform binary in a %s install with postinstall skipped", async layout => {
  for (const [platform, architecture, name] of [
    ["darwin", "arm64", "opencode-darwin-arm64"],
    ["darwin", "x64", "opencode-darwin-x64-baseline"],
    ["linux", "x64", "opencode-linux-x64-baseline"],
    ["win32", "x64", "opencode-windows-x64-baseline"],
  ] as const) {
    const install = await installed(layout, platform, architecture, name);
    expect(resolvePinnedOpenCodeCommand(install.issuer, { platform, architecture })).toBe(install.executable);
    expect(await readFile(join(install.wrapper, "bin/opencode.exe"), "utf8")).toBe(install.placeholder);
  }
});

it("rejects missing or mismatched qualified dependencies", async () => {
  const install = await installed("vendored", "darwin", "arm64", "opencode-darwin-arm64");
  await writeFile(join(install.artifact, "package.json"), JSON.stringify({ name: "opencode-darwin-arm64", version: "1.18.17", os: ["darwin"], cpu: ["arm64"] }));
  expect(() => resolvePinnedOpenCodeCommand(install.issuer, { platform: "darwin", architecture: "arm64" })).toThrow("identity mismatch");
  await rm(install.artifact, { recursive: true });
  expect(() => resolvePinnedOpenCodeCommand(install.issuer, { platform: "darwin", architecture: "arm64" })).toThrow("qualified platform dependency is missing");
  expect(() => resolvePinnedOpenCodeCommand(install.issuer, { platform: "win32", architecture: "ia32" })).toThrow("not qualified");
});

it("rejects executables outside the platform package or without POSIX execute permission", async () => {
  const install = await installed("source", "darwin", "arm64", "opencode-darwin-arm64");
  if (process.platform !== "win32") {
    await chmod(install.executable, 0o644);
    expect(() => resolvePinnedOpenCodeCommand(install.issuer, { platform: "darwin", architecture: "arm64" })).toThrow("Pinned OpenCode runtime unavailable");
  }
  if (process.platform !== "win32") {
    await rm(install.executable);
  const outside = join(install.root, "outside");
  await writeFile(outside, "#!/bin/sh\n", { mode: 0o755 });
  await symlink(outside, install.executable);
    expect(() => resolvePinnedOpenCodeCommand(install.issuer, { platform: "darwin", architecture: "arm64" })).toThrow("escapes its qualified platform package");
  }
});

it("anchors default OpenCode resolution to BOSTAN_DESKTOP_SERVER_ROOT when packaged", async () => {
  const install = await installed("vendored", process.platform, process.arch,
    process.platform === "win32" ? "opencode-windows-x64-baseline"
      : process.platform === "darwin" ? (process.arch === "arm64" ? "opencode-darwin-arm64" : "opencode-darwin-x64-baseline")
      : "opencode-linux-x64-baseline");
  await writeFile(join(install.root, "package.json"), JSON.stringify({ name: "@bostan/server", type: "module" }));
  const previousPackaged = process.env.BOSTAN_DESKTOP_PACKAGED;
  const previousRoot = process.env.BOSTAN_DESKTOP_SERVER_ROOT;
  try {
    process.env.BOSTAN_DESKTOP_PACKAGED = "1";
    process.env.BOSTAN_DESKTOP_SERVER_ROOT = install.root;
    expect(resolvePinnedOpenCodeCommand(undefined, { platform: process.platform, architecture: process.arch }))
      .toBe(install.executable);
    process.env.BOSTAN_DESKTOP_SERVER_ROOT = "relative/runtime";
    expect(() => resolvePinnedOpenCodeCommand()).toThrow("missing or invalid installed Bostan runtime root");
  } finally {
    if (previousPackaged === undefined) delete process.env.BOSTAN_DESKTOP_PACKAGED;
    else process.env.BOSTAN_DESKTOP_PACKAGED = previousPackaged;
    if (previousRoot === undefined) delete process.env.BOSTAN_DESKTOP_SERVER_ROOT;
    else process.env.BOSTAN_DESKTOP_SERVER_ROOT = previousRoot;
  }
});

it("rejects OpenCode packages symlinked outside BOSTAN_DESKTOP_SERVER_ROOT when packaged", async () => {
  const pkgName = process.platform === "win32" ? "opencode-windows-x64-baseline"
    : process.platform === "darwin" ? (process.arch === "arm64" ? "opencode-darwin-arm64" : "opencode-darwin-x64-baseline")
    : "opencode-linux-x64-baseline";
  const outsideInstall = await installed("vendored", process.platform, process.arch, pkgName);
  const serverRoot = await realpath(await mkdtemp(join(tmpdir(), "bostan-opencode-packaged-escape-")));
  roots.push(serverRoot);
  await writeFile(join(serverRoot, "package.json"), JSON.stringify({ name: "@bostan/server", type: "module" }));
  await mkdir(join(serverRoot, "node_modules"), { recursive: true });
  await symlink(
    join(outsideInstall.root, "node_modules", "opencode-ai"),
    join(serverRoot, "node_modules", "opencode-ai"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const previousPackaged = process.env.BOSTAN_DESKTOP_PACKAGED;
  const previousRoot = process.env.BOSTAN_DESKTOP_SERVER_ROOT;
  try {
    process.env.BOSTAN_DESKTOP_PACKAGED = "1";
    process.env.BOSTAN_DESKTOP_SERVER_ROOT = serverRoot;
    expect(() => resolvePinnedOpenCodeCommand(undefined, { platform: process.platform, architecture: process.arch }))
      .toThrow("escapes the installed Bostan runtime root");
  } finally {
    if (previousPackaged === undefined) delete process.env.BOSTAN_DESKTOP_PACKAGED;
    else process.env.BOSTAN_DESKTOP_PACKAGED = previousPackaged;
    if (previousRoot === undefined) delete process.env.BOSTAN_DESKTOP_SERVER_ROOT;
    else process.env.BOSTAN_DESKTOP_SERVER_ROOT = previousRoot;
  }
});
