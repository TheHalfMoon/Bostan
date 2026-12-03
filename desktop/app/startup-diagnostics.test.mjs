import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import diagnostics from "./startup-diagnostics.cjs";

test("startup sites disclose only a fixed module identity and bounded line numbers", () => {
  const root = path.resolve("synthetic runtime");
  const entry = pathToFileURL(path.join(root, "dist/index.js")).href;
  const error = { stack: `Error: https://user:secret@example.test\n    at privateFunction (${entry}:123:45)` };
  const line = diagnostics.startupFailureSite(error, root);
  assert.equal(line, "BOSTAN_DESKTOP_STARTUP_SITE server:123:45");
  assert.equal(diagnostics.isStartupDiagnosticLine(line), true);
  assert.equal(diagnostics.startupFailureSite({ stack: error.stack.replace("index.js", "private-file.js") }, root), null);
  assert.equal(diagnostics.startupFailureSite(error, path.resolve("different-root")), null);
  assert.equal(diagnostics.startupFailureSite({ get stack() { throw Error("private"); } }, root), null);
  for (const suffix of ["server:123:45 secret", "private:123:45", "server:0:1", "server:1234567:1", "server:1:1\nsecret", "server:1:1\n", "server:1:1\r"]) {
    assert.equal(diagnostics.isStartupDiagnosticLine("BOSTAN_DESKTOP_STARTUP_SITE " + suffix), false);
  }
});

test("startup receipts accept only fixed phases and failure codes", () => {
  assert.equal(diagnostics.startupPhaseLine("importing_server"), "BOSTAN_DESKTOP_STARTUP_PHASE importing_server");
  assert.equal(diagnostics.isStartupDiagnosticLine(diagnostics.startupPhaseLine("importing_server")), true);
  assert.equal(diagnostics.startupFailureLine("ERR_MODULE_NOT_FOUND"), "BOSTAN_DESKTOP_STARTUP_FAILURE ERR_MODULE_NOT_FOUND");
  assert.equal(diagnostics.isStartupDiagnosticLine(diagnostics.startupFailureLine("EPERM")), true);
  assert.equal(diagnostics.startupFailureLine("POSTGRES_START_FAILED"), "BOSTAN_DESKTOP_STARTUP_FAILURE POSTGRES_START_FAILED");
  assert.equal(diagnostics.isStartupDiagnosticLine("BOSTAN_DESKTOP_STARTUP_FAILURE POSTGRES_START_FAILED"), true);
  assert.equal(diagnostics.startupErrorCode(Object.assign(new Error("private database detail"), { code: "POSTGRES_DATABASE_FAILED" })), "POSTGRES_DATABASE_FAILED");
  assert.equal(diagnostics.startupFailureLine("POSTGRES_MIGRATION_FAILED"), "BOSTAN_DESKTOP_STARTUP_FAILURE POSTGRES_MIGRATION_FAILED");
  const migrationLine = diagnostics.startupMigrationLine("0123_safe_name.sql");
  assert.equal(migrationLine, "BOSTAN_DESKTOP_STARTUP_MIGRATION 0123_safe_name.sql");
  assert.equal(diagnostics.isStartupDiagnosticLine(migrationLine), true);
  assert.equal(diagnostics.startupMigrationIssue({ message: 'could not open extension control file "private/path/fuzzystrmatch.control"' }, "0080_company_search_fuzzystrmatch.sql"), "POSTGRES_EXTENSION_CONTROL_FILE_MISSING");
  assert.equal(diagnostics.startupMigrationIssue({ message: 'could not access file "$libdir/fuzzystrmatch": No such file' }, "0080_company_search_fuzzystrmatch.sql"), "POSTGRES_EXTENSION_LIBRARY_MISSING");
  assert.equal(diagnostics.startupMigrationIssue({ message: "private detail" }, "0080_company_search_fuzzystrmatch.sql"), null);
  assert.equal(diagnostics.startupMigrationIssue({ code: "58P01", message: "opaque backend detail" }, "0080_company_search_fuzzystrmatch.sql"), "POSTGRES_EXTENSION_FILE_LOOKUP_FAILED");
  assert.equal(diagnostics.startupMigrationIssue({ message: 'could not open extension control file' }, "other_migration.sql"), null);
  assert.equal(diagnostics.isStartupDiagnosticLine("BOSTAN_DESKTOP_STARTUP_MIGRATION_ISSUE POSTGRES_EXTENSION_LIBRARY_MISSING"), true);
  for (const unsafe of ["../../secret.sql", "0123_name;SECRET.sql", "0123_Name.sql", "0123_name.sql\\nsecret"]) {
    assert.equal(diagnostics.startupMigrationLine(unsafe), null);
  }
  const frozenNativeFailure = Object.freeze({ code: "28P01" });
  assert.equal(diagnostics.startupErrorCode(frozenNativeFailure, "POSTGRES_MIGRATION_FAILED"), "POSTGRES_MIGRATION_AUTH_FAILED");
  assert.equal(diagnostics.startupErrorCode({ code: "08006" }, "POSTGRES_MIGRATION_FAILED"), "POSTGRES_MIGRATION_CONNECTION_FAILED");
  assert.equal(diagnostics.startupErrorCode({ code: "42P01" }, "POSTGRES_MIGRATION_FAILED"), "POSTGRES_MIGRATION_SCHEMA_FAILED");
  assert.equal(diagnostics.startupErrorCode({ code: "42601" }, "POSTGRES_MIGRATION_FAILED"), "POSTGRES_MIGRATION_FAILED");
  assert.equal(diagnostics.startupErrorCode({ code: "0A000" }, "POSTGRES_MIGRATION_FAILED"), "POSTGRES_MIGRATION_FEATURE_UNSUPPORTED");
  assert.equal(diagnostics.startupErrorCode({ code: "58P01" }, "POSTGRES_MIGRATION_FAILED"), "POSTGRES_MIGRATION_FILE_MISSING");
  assert.equal(diagnostics.startupErrorCode({ code: "23505" }, "POSTGRES_MIGRATION_FAILED"), "POSTGRES_MIGRATION_CONSTRAINT_FAILED");
  assert.equal(diagnostics.startupErrorCode({ code: "EACCES" }, "POSTGRES_MIGRATION_FAILED"), "EACCES");
});

test("wrapped PostgreSQL initialization failures disclose only a fixed reason", () => {
  const prefix = "Postgres init script exited with code 1. Recent embedded Postgres logs: ";
  const cases = [
    ["Library not loaded: /private/SECRET/lib.dylib", "POSTGRES_LIBRARY_MISSING"],
    ["code signature invalid in /private/SECRET/lib.dylib", "POSTGRES_SIGNATURE_INVALID"],
    ["invalid locale name: SECRET", "POSTGRES_LOCALE_INVALID"],
    ["cannot be run as root SECRET", "POSTGRES_ROOT_REFUSED"],
    ["Permission denied /private/SECRET", "POSTGRES_PERMISSION_DENIED"],
    ["arbitrary private SECRET diagnostic", "POSTGRES_INIT_FAILED"],
  ];
  for (const [message, expected] of cases) {
    const code = diagnostics.startupErrorCode(new Error(prefix + message));
    assert.equal(code, expected);
    const line = diagnostics.startupFailureLine(code);
    assert.equal(diagnostics.isStartupDiagnosticLine(line), true);
    assert.equal(line.includes("SECRET"), false);
  }
  assert.equal(diagnostics.startupErrorCode(Object.assign(new Error(prefix + "Permission denied /private/SECRET"), { code: "POSTGRES_INIT_FAILED" })), "POSTGRES_PERMISSION_DENIED");
  assert.equal(diagnostics.startupErrorCode(Object.assign(new Error(prefix + "arbitrary private SECRET diagnostic"), { code: "POSTGRES_INIT_FAILED" })), "POSTGRES_INIT_FAILED");
  assert.equal(diagnostics.startupErrorCode(new Error("Library not loaded: private unrelated failure")), "STARTUP_FAILED");
  assert.equal(diagnostics.startupErrorCode(Object.assign(new Error(prefix), { code: "ENOENT" })), "ENOENT");
});
test("arbitrary dependency errors and forged multiline receipts disclose no raw data", () => {
  for (const value of ["https://user:secret@example.test", "C:\\private\\fixture", "ERR_PRIVATE_SECRET", "ready\nsecret"]) {
    assert.equal(diagnostics.startupPhaseLine(value), null);
    assert.equal(diagnostics.startupCode(value), "STARTUP_FAILED");
    assert.equal(diagnostics.startupFailureLine(value).includes(value), false);
    assert.equal(diagnostics.isStartupDiagnosticLine("BOSTAN_DESKTOP_STARTUP_PHASE " + value), false);
    assert.equal(diagnostics.isStartupDiagnosticLine("BOSTAN_DESKTOP_STARTUP_FAILURE " + value), false);
  }
});

test("startup site accepts canonical filesystem paths without disclosing unrelated frames", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bostan-startup-site-"));
  try {
    const canonical = path.join(root, "canonical");
    const alias = path.join(root, "alias");
    fs.mkdirSync(canonical);
    fs.symlinkSync(canonical, alias, process.platform === "win32" ? "junction" : "dir");
    const stack = `Error: private\n    at privateFunction (${pathToFileURL(path.join(canonical, "dist/index.js")).href}:71:9)`;
    assert.equal(diagnostics.startupFailureSite({ stack }, alias), "BOSTAN_DESKTOP_STARTUP_SITE server:71:9");
    assert.equal(diagnostics.startupFailureSite({ stack }, path.join(root, "unrelated")), null);
    assert.equal(diagnostics.startupFailureSite({ stack: stack.replace("index.js", "secret.js") }, alias), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
