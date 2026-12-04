import { accessSync, constants, existsSync, lstatSync, readFileSync } from "node:fs";
import { isAbsolute, normalize, parse, resolve, sep } from "node:path";

/** Native binary headers bind the packaged executable to its actual target. */
export function runnerBinaryTarget(bytes: Buffer): string | null {
  if (bytes.length < 20) return null;
  if (bytes.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) && bytes[4] === 2 && bytes[5] === 1) {
    const machine = bytes.readUInt16LE(18);
    return machine === 62 ? "linux-x64" : machine === 183 ? "linux-arm64" : null;
  }
  if (bytes.readUInt32LE(0) === 0xfeedfacf) {
    const cpu = bytes.readUInt32LE(4);
    return cpu === 0x01000007 ? "darwin-x64" : cpu === 0x0100000c ? "darwin-arm64" : null;
  }
  if (bytes.length >= 64 && bytes[0] === 0x4d && bytes[1] === 0x5a) {
    const offset = bytes.readUInt32LE(60);
    if (offset <= bytes.length - 6 && bytes.readUInt32LE(offset) === 0x00004550) {
      const machine = bytes.readUInt16LE(offset + 4);
      return machine === 0x8664 ? "win32-x64" : machine === 0xaa64 ? "win32-arm64" : null;
    }
  }
  return null;
}

export function resolvePackagedRunnerBinary(outputRoot: string, platform = process.platform, architecture = process.arch): string | null {
  const target = `${platform}-${architecture}`, executable = platform === "win32" ? "paperclip-runnerd.exe" : "paperclip-runnerd";
  for (const binary of [resolve(outputRoot, "bin", target, executable), resolve(outputRoot, "bin", executable)]) {
    if (!existsSync(binary)) continue;
    if (runnerBinaryTarget(readFileSync(binary)) !== target) {
      throw new Error(`runner_runtime_incompatible: packaged daemon does not match ${target}; install the matching Paperclip release`);
    }
    return binary;
  }
  return null;
}

function installedEntry(path: string) {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch {
    throw new Error("runner_runtime_incompatible: cannot inspect the installed Bostan runner");
  }
}

/** Shared build-owned desktop CLI artifacts staged inside the packaged server vendor tree. */
export type InstalledDesktopCliArtifact =
  | "acpx-runtime-sidecar.cjs"
  | "opencode-app-server-proxy.cjs";

const INSTALLED_RUNNER_VENDOR_SEGMENTS = ["dist", "vendor", "paperclip-runner"] as const;

export function validateInstalledRuntimeRoot(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.BOSTAN_DESKTOP_PACKAGED !== "1") return null;
  const root = env.BOSTAN_DESKTOP_SERVER_ROOT;
  if (!root || !isAbsolute(root) || (process.platform === "win32" && parse(normalize(root)).root === sep)) {
    throw new Error("runner_runtime_incompatible: missing or invalid installed Bostan runtime root");
  }
  return root;
}

function resolveInstalledRuntimeSubdirectory(
  root: string,
  segments: readonly string[],
): string {
  let dir = resolve(root);
  for (const segment of ["", ...segments]) {
    dir = resolve(dir, segment);
    const stats = installedEntry(dir);
    if (!stats?.isDirectory() || stats.isSymbolicLink()) {
      throw new Error("runner_runtime_incompatible: invalid installed Bostan runtime directory");
    }
  }
  return dir;
}

/** Resolves a build-owned CLI wrapper/sidecar inside the packaged desktop runtime tree. */
export function resolveInstalledDesktopCliArtifact(
  artifact: InstalledDesktopCliArtifact,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const root = validateInstalledRuntimeRoot(env);
  if (!root) return null;
  const cliRoot = resolveInstalledRuntimeSubdirectory(
    root,
    [...INSTALLED_RUNNER_VENDOR_SEGMENTS, "cli"],
  );
  const candidate = resolve(cliRoot, artifact);
  const stats = installedEntry(candidate);
  if (!stats) {
    throw new Error(
      `runner_runtime_incompatible: installed Bostan runner artifact is missing (${artifact})`,
    );
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error(
      `runner_runtime_incompatible: invalid installed Bostan runner artifact (${artifact})`,
    );
  }
  try {
    accessSync(candidate, constants.R_OK);
  } catch {
    throw new Error(
      `runner_runtime_incompatible: cannot read the installed Bostan runner artifact (${artifact})`,
    );
  }
  return candidate;
}

/** The desktop main process supplies this root from Electron's resourcesPath. */
export function resolveInstalledDesktopRunnerBinary(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  architecture = process.arch,
): string | null {
  const root = validateInstalledRuntimeRoot(env);
  if (!root) return null;
  if (!/^[a-z0-9]+$/.test(platform) || !/^[a-z0-9]+$/.test(architecture)) {
    throw new Error("runner_runtime_incompatible: invalid Bostan runner platform");
  }
  const target = `${platform}-${architecture}`;
  const executable = platform === "win32" ? "paperclip-runnerd.exe" : "paperclip-runnerd";
  const binaryRoot = resolveInstalledRuntimeSubdirectory(
    root,
    [...INSTALLED_RUNNER_VENDOR_SEGMENTS, "bin"],
  );
  const targetRoot = resolve(binaryRoot, target);
  const targetStats = installedEntry(targetRoot);
  if (targetStats && (!targetStats.isDirectory() || targetStats.isSymbolicLink())) {
    throw new Error("runner_runtime_incompatible: invalid installed Bostan runner target directory");
  }
  for (const binary of [resolve(targetRoot, executable), resolve(binaryRoot, executable)]) {
    const stats = installedEntry(binary);
    if (!stats) continue;
    if (!stats.isFile() || stats.isSymbolicLink()) {
      throw new Error("runner_runtime_incompatible: invalid installed Bostan daemon");
    }
    try {
      accessSync(binary, constants.R_OK | (process.platform === "win32" ? 0 : constants.X_OK));
      if (runnerBinaryTarget(readFileSync(binary)) === target) return binary;
    } catch {
      throw new Error("runner_runtime_incompatible: cannot read or execute the installed Bostan daemon");
    }
    throw new Error(`runner_runtime_incompatible: installed Bostan daemon does not match ${target}`);
  }
  throw new Error(`runner_runtime_incompatible: installed Bostan daemon is missing for ${target}`);
}
