import path from "node:path";
import {
  expandHomePrefix,
  resolveDefaultConfigPath,
  resolveDefaultContextPath,
  resolveBostanInstanceId,
} from "./home.js";

export interface DataDirOptionLike {
  dataDir?: string;
  config?: string;
  context?: string;
  instance?: string;
}

export interface DataDirCommandSupport {
  hasConfigOption?: boolean;
  hasContextOption?: boolean;
}

export function applyDataDirOverride(
  options: DataDirOptionLike,
  support: DataDirCommandSupport = {},
): string | null {
  const rawDataDir = options.dataDir?.trim();
  if (!rawDataDir) return null;

  const resolvedDataDir = path.resolve(expandHomePrefix(rawDataDir));
  process.env.BOSTAN_HOME = resolvedDataDir;
  process.env.PAPERCLIP_HOME = resolvedDataDir;

  if (support.hasConfigOption) {
    const hasConfigOverride =
      Boolean(options.config?.trim()) ||
      Boolean(process.env.BOSTAN_CONFIG?.trim()) ||
      Boolean(process.env.PAPERCLIP_CONFIG?.trim());
    if (!hasConfigOverride) {
      const instanceId = resolveBostanInstanceId(options.instance);
      const resolvedConfigPath = resolveDefaultConfigPath(instanceId);
      process.env.BOSTAN_INSTANCE_ID = instanceId;
      process.env.PAPERCLIP_INSTANCE_ID = instanceId;
      process.env.BOSTAN_CONFIG = resolvedConfigPath;
      process.env.PAPERCLIP_CONFIG = resolvedConfigPath;
    }
  }

  if (support.hasContextOption) {
    const hasContextOverride =
      Boolean(options.context?.trim()) ||
      Boolean(process.env.BOSTAN_CONTEXT?.trim()) ||
      Boolean(process.env.PAPERCLIP_CONTEXT?.trim());
    if (!hasContextOverride) {
      const resolvedContextPath = resolveDefaultContextPath();
      process.env.BOSTAN_CONTEXT = resolvedContextPath;
      process.env.PAPERCLIP_CONTEXT = resolvedContextPath;
    }
  }

  return resolvedDataDir;
}
