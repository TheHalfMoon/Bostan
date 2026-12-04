import fs from "node:fs";
import path from "node:path";
import { resolveDefaultConfigPath } from "./home-paths.js";

const PAPERCLIP_CONFIG_BASENAME = "config.json";
const PAPERCLIP_ENV_FILENAME = ".env";

function findConfigFileFromAncestors(startDir: string): string | null {
  const absoluteStartDir = path.resolve(startDir);
  let currentDir = absoluteStartDir;

  while (true) {
    for (const dirName of [".bostan", ".paperclip"]) {
      const candidate = path.resolve(currentDir, dirName, PAPERCLIP_CONFIG_BASENAME);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    const nextDir = path.resolve(currentDir, "..");
    if (nextDir === currentDir) break;
    currentDir = nextDir;
  }

  return null;
}

export function resolveBostanConfigPath(overridePath?: string): string {
  if (overridePath) return path.resolve(overridePath);
  const envConfigPath = process.env.BOSTAN_CONFIG?.trim() || process.env.PAPERCLIP_CONFIG?.trim();
  if (envConfigPath) return path.resolve(envConfigPath);
  return findConfigFileFromAncestors(process.cwd()) ?? resolveDefaultConfigPath();
}

export function resolveBostanEnvPath(overrideConfigPath?: string): string {
  return path.resolve(path.dirname(resolveBostanConfigPath(overrideConfigPath)), PAPERCLIP_ENV_FILENAME);
}

/** Compatibility exports; configuration files and precedence remain unchanged. */
export {
  resolveBostanConfigPath as resolvePaperclipConfigPath,
  resolveBostanEnvPath as resolvePaperclipEnvPath,
};
