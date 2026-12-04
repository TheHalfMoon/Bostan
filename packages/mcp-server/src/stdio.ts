#!/usr/bin/env node
import { runServer } from "./index.js";

void runServer().catch((error) => {
  console.error("Failed to start Bostan MCP server:", error);
  process.exit(1);
});
