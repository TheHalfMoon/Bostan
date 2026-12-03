import os from "node:os";
import path from "node:path";

export const DEFAULT_PAPERCLIP_INSTANCE_ID = "default";
export const PAPERCLIP_CONFIG_BASENAME = "config.json";
export const PAPERCLIP_ENV_FILENAME = ".env";

const PATH_SEGMENT_RE = /^[a-zA-Z0-9_-]+$/;

export function expandHomePrefix(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/")) return path.resolve(os.homedir(), value.slice(2));
  return value;
}

export function resolveBostanHomeDir(homeOverride?: string, env: NodeJS.ProcessEnv = process.env): string {
  const raw = homeOverride?.trim() || env.PAPERCLIP_HOME?.trim();
  if (raw) return path.resolve(expandHomePrefix(raw));
  return path.resolve(os.homedir(), ".paperclip");
}

export function resolveBostanInstanceId(instanceIdOverride?: string, env: NodeJS.ProcessEnv = process.env): string {
  const raw = instanceIdOverride?.trim() || env.PAPERCLIP_INSTANCE_ID?.trim() || DEFAULT_PAPERCLIP_INSTANCE_ID;
  if (!PATH_SEGMENT_RE.test(raw)) {
    throw new Error(`Invalid PAPERCLIP_INSTANCE_ID '${raw}'.`);
  }
  return raw;
}

export function resolveBostanInstanceRoot(input: {
  homeDir?: string;
  instanceId?: string;
  env?: NodeJS.ProcessEnv;
} = {}): string {
  return path.resolve(
    resolveBostanHomeDir(input.homeDir, input.env),
    "instances",
    resolveBostanInstanceId(input.instanceId, input.env),
  );
}

export function resolveBostanInstanceConfigPath(input: {
  homeDir?: string;
  instanceId?: string;
} = {}): string {
  return path.resolve(resolveBostanInstanceRoot(input), PAPERCLIP_CONFIG_BASENAME);
}

export function resolveBostanConfigPathForInstance(input: {
  homeDir?: string;
  instanceId?: string;
} = {}): string {
  return resolveBostanInstanceConfigPath(input);
}

export function resolveBostanEnvPathForConfig(configPath: string): string {
  return path.resolve(path.dirname(configPath), PAPERCLIP_ENV_FILENAME);
}

export function resolveDefaultEmbeddedPostgresDir(input: {
  homeDir?: string;
  instanceId?: string;
} = {}): string {
  return path.resolve(resolveBostanInstanceRoot(input), "db");
}

export function resolveDefaultLogsDir(input: {
  homeDir?: string;
  instanceId?: string;
} = {}): string {
  return path.resolve(resolveBostanInstanceRoot(input), "logs");
}

export function resolveDefaultSecretsKeyFilePath(input: {
  homeDir?: string;
  instanceId?: string;
} = {}): string {
  return path.resolve(resolveBostanInstanceRoot(input), "secrets", "master.key");
}

export function resolveDefaultStorageDir(input: {
  homeDir?: string;
  instanceId?: string;
} = {}): string {
  return path.resolve(resolveBostanInstanceRoot(input), "data", "storage");
}

export function resolveDefaultBackupDir(input: {
  homeDir?: string;
  instanceId?: string;
} = {}): string {
  return path.resolve(resolveBostanInstanceRoot(input), "data", "backups");
}

export function resolveHomeAwarePath(value: string): string {
  return path.resolve(expandHomePrefix(value));
}

/** Compatibility exports; these aliases resolve the same existing instance data. */
export {
  resolveBostanHomeDir as resolvePaperclipHomeDir,
  resolveBostanInstanceId as resolvePaperclipInstanceId,
  resolveBostanInstanceRoot as resolvePaperclipInstanceRoot,
  resolveBostanInstanceConfigPath as resolvePaperclipInstanceConfigPath,
  resolveBostanConfigPathForInstance as resolvePaperclipConfigPathForInstance,
  resolveBostanEnvPathForConfig as resolvePaperclipEnvPathForConfig,
};
