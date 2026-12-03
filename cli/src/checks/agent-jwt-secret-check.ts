import {
  ensureAgentJwtSecret,
  readAgentJwtSecretFromEnv,
  readAgentJwtSecretFromEnvFile,
  resolveAgentJwtEnvFile,
} from "../config/env.js";
import type { CheckResult } from "./index.js";

export function agentJwtSecretCheck(configPath?: string): CheckResult {
  if (readAgentJwtSecretFromEnv(configPath)) {
    return {
      name: "Agent JWT secret",
      status: "pass",
      message: "Bostan agent JWT secret is available from BOSTAN_AGENT_JWT_SECRET (legacy PAPERCLIP_AGENT_JWT_SECRET is supported)",
    };
  }

  const envPath = resolveAgentJwtEnvFile(configPath);
  const fileSecret = readAgentJwtSecretFromEnvFile(envPath);

  if (fileSecret) {
    return {
      name: "Agent JWT secret",
      status: "warn",
      message: `Bostan agent JWT secret is present in ${envPath} but not loaded into the process environment`,
      repairHint: `Set the value from ${envPath} in your shell before starting the Bostan server`,
    };
  }

  return {
    name: "Agent JWT secret",
    status: "fail",
    message: `Bostan agent JWT secret is missing from the environment and ${envPath}`,
    canRepair: true,
    repair: () => {
      ensureAgentJwtSecret(configPath);
    },
    repairHint: `Run with --repair to create ${envPath} containing BOSTAN_AGENT_JWT_SECRET`,
  };
}
