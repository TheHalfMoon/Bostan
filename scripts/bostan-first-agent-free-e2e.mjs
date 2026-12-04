import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { qualifyFreeQaModel, isOpenRouterFreeQaModel } from "./bostan-free-model-policy.mjs";
import { admitOpenRouterZeroCostQa } from "./bostan-openrouter-free-preflight.mjs";
export { qualifyFreeQaModel } from "./bostan-free-model-policy.mjs";
export function syntheticFreeAgentAdapterConfig({ model, workspace, binary, platform = process.platform }) {
  qualifyFreeQaModel(model);
  if (!path.isAbsolute(workspace)) throw new Error("Synthetic agent workspace must be absolute");
  if (platform === "win32" && (!binary || !path.isAbsolute(binary) ||
      !fs.statSync(binary).isFile())) {
    throw new Error("Windows synthetic agent requires an absolute native OpenCode executable");
  }
  return {
    model, cwd: workspace, timeoutSec: 120, maxAgentSteps: 12,
    ...(platform === "win32" ? { command: binary } : {}),
  };
}

const TERMINAL_HEARTBEAT_STATUSES = new Set([
  "succeeded", "failed", "timed_out", "cancelled", "interrupted",
]);

/**
 * Assigning an issue already schedules its heartbeat. Calling heartbeat/invoke
 * again races a second run against the assignment run and makes evidence
 * attribution ambiguous. Admit exactly the auto-assignment run instead.
 */
export function selectSingleAssignmentRun(runs, { agentId, issueId }) {
  if (!Array.isArray(runs) || !UUID_PATTERN.test(agentId) ||
    !UUID_PATTERN.test(issueId)) {
    throw new Error("Invalid Bostan automatic assignment run query");
  }
  const candidates = runs.filter(run => run?.agentId === agentId &&
    run.invocationSource === "assignment" &&
    (run.issueId == null || run.issueId === issueId));
  if (candidates.length > 1 || candidates.some(run => !UUID_PATTERN.test(run.id))) {
    throw new Error("Ambiguous Bostan assignment run; never accept mixed-run evidence");
  }
  return candidates[0] ?? null;
}

export function observeHeartbeatQaStatus(run) {
  if (!run || typeof run !== "object") throw new Error("Invalid heartbeat result");
  const status = run.status;
  if (typeof status !== "string") throw new Error("Missing heartbeat status");
  if (!TERMINAL_HEARTBEAT_STATUSES.has(status)) return { done: false };
  return { done: true, result: run };
}

export function firstAgentLifecycleReadinessTimeoutMs(platform = process.platform, evidenceReview = false) {
  // Existing ordinary source QA stays at the qualified 90-second Mac/Linux
  // deadline. The explicit cross-agent review admits a longer but FINITE
  // second bounded model-harness check during cold local runtime startup.
  // Windows retains its separate 240-second native QA admission.
  return platform === "win32" ? 240_000 : evidenceReview ? 180_000 : 90_000;
}

export function safeAgentLifecycleDiagnostic(agent) {
  // The API may also contain private environment, credentials or tool logs.
  // Only allowlisted enum-like lifecycle states and a public agent status
  // can leave the disposable QA boundary in a controlled test failure.
  const read = (value) => typeof value === "string" &&
    /^[a-z][a-z0-9_]{0,39}$/.test(value) ? value : null;
  const lifecycleError = typeof agent?.lifecycleError === "string"
    ? agent.lifecycleError : "";
  const failureCode = lifecycleError.startsWith(
    "Execution configuration check failed. The selected free provider is rate-limited")
    ? "harness_free_provider_limited"
    : lifecycleError.startsWith("Execution configuration check failed. The OpenCode hello request returned an error response.")
      ? "harness_probe_error_event"
    : lifecycleError.startsWith("Execution configuration check failed. The OpenCode hello process exited before verifying the model response.")
      ? "harness_probe_process_exit"
    : lifecycleError.startsWith("Execution configuration check failed. The execution tool's hello verification could not complete due to a connection or transport error.")
    ? "harness_probe_transport_unavailable"
    : lifecycleError.startsWith("Execution configuration check failed. The execution tool launched, but its hello verification request failed.")
    ? "harness_probe_failed"
    : lifecycleError.startsWith("Execution configuration check failed.")
    ? "harness_test_failed"
    : lifecycleError.startsWith("Agent lifecycle verification failed.")
      ? "lifecycle_verification_failed" : null;
  return { lifecycleState: read(agent?.lifecycleState), status: read(agent?.status),
    ...(failureCode ? { failureCode } : {}) };
}

export function safeFreeProviderFailureSignal(run) {
  // Only classify already-failed adapter heartbeats. Never return raw model
  // output, URLs, provider errors or credentials in a public QA receipt.
  if (run?.status !== "failed" || run?.errorCode !== "adapter_failed") return null;
  const evidence = [run.error, run.stderrExcerpt, run.stdoutExcerpt]
    .filter(value => typeof value === "string")
    .join("\n");
  if (/(?:\b429\b|TooManyRequests|rate[ -]?limit(?:ed|ing)?|free (?:usage|tier) (?:limit|quota))/i.test(evidence)) {
    return "adapter_rate_limit_signaled";
  }
  if (/(?:\b503\b|\b502\b|service unavailable|provider unavailable|bad gateway)/i.test(evidence)) {
    return "adapter_provider_unavailable_signaled";
  }
  if (/(?:ETIMEDOUT|request timed out|connection timeout|timeout after)/i.test(evidence)) {
    return "adapter_timeout_signaled";
  }
  return null;
}

export function safeHeartbeatQaDiagnostic(run) {
  const code = run?.errorCode;
  const stage = run?.executionStage;
  const status = TERMINAL_HEARTBEAT_STATUSES.has(run?.status) ? run.status : null;
  const errorCode = typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : null;
  const executionStage = typeof stage === "string" && /^(preparing|dispatching|executing|settled)$/.test(stage)
    ? stage : null;
  const providerSignal = safeFreeProviderFailureSignal(run);
  const error = typeof run?.error === "string" ? run.error.slice(0, 8192) : "";
  const nativeSignal = run?.errorCode === "native_session_interrupted"
    ? /native_finalization_missing: session returned no semantic result/i.test(error)
      ? "native_semantic_result_missing"
      : /native_finalization_missing: session returned no terminal event/i.test(error)
        ? "native_terminal_event_missing"
        : /provider_process_exited/i.test(error) ? "native_provider_process_exited"
          : /provider_initialize_timeout/i.test(error) ? "native_provider_initialize_timeout"
            : null
    : null;
  const genericFailureClass = run?.errorCode === "native_session_interrupted"
    ? safeNativePreparationFailureClass(error)
    : null;
  const safeSignal = providerSignal ?? nativeSignal;
  return { status, errorCode, executionStage, ...(safeSignal ? { safeSignal } : {}),
    ...(genericFailureClass ? { failureClass: genericFailureClass } : {}) };
}

function safeNativePreparationFailureClass(error) {
  // The raw run error can contain task text, credentials, paths, or provider
  // output. Emit only fixed classes that help separate pre-provider failures.
  const knownPreparationCodes = [
    "native_session_supervisor_busy", "native_instruction_materialization_handoff_unavailable",
    "native_instruction_materialization_handoff_mismatch", "native_state_file_changed",
    "native_runner_warm_transition_recovery_unproven", "native_session_supervisor_checkpoint_mismatch",
    "native_finalization_coordinator_missing", "native_execution_binding_changed",
    "native_cancellation_intent_conflict", "native_run_already_committed",
    "native_restart_recovery_claim_changed", "native_replacement_lineage_invalid",
    "native_session_retry_exhausted", "native_session_lease_lost", "native_workspace_required",
    "native_instruction_preparation_configuration_changed", "native_instruction_materialization_not_claimed",
    "native_instruction_preparation_copy_changed", "native_cleanup_maintenance_unproven",
    "native_session_tool_authority_unavailable", "native_tool_authority_epoch_revoked",
    "paperclip_runner_provider_unsupported",
  ];
  const normalized = error.trim();
  for (const code of knownPreparationCodes) {
    if (normalized === code || normalized.startsWith(code + ":")) return code;
  }
  const classes = [
    [/native_session_lease_lost/i, "native_session_lease_lost"],
    [/native_session_cancelled|native_retry_cancelled/i, "native_session_cancelled"],
    [/database (?:connection|pool)|connection pool|ECONNREFUSED|ECONNRESET/i, "database_transport_failure"],
    [/deadlock detected|could not serialize access|SQLSTATE.?40P01|SQLSTATE.?40001/i, "database_transaction_conflict"],
    [/statement timeout|lock timeout|SQLSTATE.?57014/i, "database_statement_timeout"],
    [/permission denied|not authorized|authorization failed/i, "authorization_failure"],
    [/workspace.*(?:missing|unavailable)|(?:missing|unavailable).*workspace/i, "workspace_unavailable"],
    [/ENOENT|file not found|no such file/i, "runtime_file_missing"],
    [/EACCES|access is denied/i, "runtime_access_denied"],
    [/out of memory|allocation failed|heap out of memory/i, "memory_pressure"],
  ];
  for (const [pattern, value] of classes) if (pattern.test(error)) return value;
  return error ? "unclassified_native_failure" : null;
}

export function safeHeartbeatQaEventDiagnostic(events) {
  const counts = {
    harnessReady: 0, sessionStarted: 0, sessionResumed: 0,
    turnStarted: 0, turnCompleted: 0, turnFailed: 0,
    turnCancelled: 0, turnInterrupted: 0, providerEvents: 0, providerRpcResults: 0,
  };
  const failureCodes = new Set([
    "native_permission_declined", "native_provider_terminal_failed", "native_provider_approval_required",
    "native_provider_usage_limit", "native_session_cleanup_quarantined", "native_adopted_runner_authentication_timeout",
    "runner_remote_provider_artifact_incompatible", "runner_remote_provider_verification_unavailable",
    "provider_process_exited", "provider_stdout_closed", "provider_process_output_closed",
    "provider_process_status_failed", "provider_initialize_timeout", "provider_initialize_protocol_error",
    "provider_request_timeout", "provider_request_protocol_error", "provider_frame_too_large",
    "provider_transport_failed", "native_runner_process_exited", "planning_mode_unsupported",
    "native_event_replay_conflict", "native_provider_runtime_missing", "native_provider_model_rejected",
    "native_current_wake_comments_unread", "native_current_wake_comments_changed_after_read",
    "native_session_interrupted",
  ]);
  const recoveryModes = new Set(["bootstrap_retry", "exact_checkpoint_resume", "ambiguous_state"]);
  const failureTypes = new Set(["AbortError", "Error", "FetchError", "NativeCancellationPendingRecoveryError",
    "NativeControllerDetachedForRestartError", "NativePermissionDeclinedError", "NativeProviderTerminalFailure",
    "NativeResultPendingFinalizationError", "NativeSessionCleanupQuarantinedError", "NativeSessionProtocolIntegrityError",
    "PostgresError", "RangeError", "ReferenceError", "RemoteRunnerRecoveryError", "SyntaxError", "TypeError"]);
  const failureStages = new Set(["attachment_prompt", "attachment_prompt_validation", "attachment_scope", "attachment_staging",
    "controller_identity", "coordinator_claim", "native_session_execute", "provider_setup", "remote_session_recovery",
    "result_finalize", "runner_backend_setup", "runner_environment", "runtime_admission", "warm_session_retirement",
    "warm_session_wait", "wake_context", "workspace_validation"]);
  const nativeErrorCodes = new Set(["08001", "08006", "22P02", "23502", "23503", "23505", "23514", "40001", "40P01",
    "57014", "EACCES", "EADDRINUSE", "ECONNREFUSED", "ECONNRESET", "EPIPE", "ENOENT", "ERR_SOCKET_CLOSED", "ETIMEDOUT"]);
  // The server emits only these fixed diagnostic signals. Never surface the
  // provider's raw error message in qualification receipts.
  const nativeFailureSignals = new Set([
    "connection_refused", "connection_reset", "operation_timeout", "model_unavailable",
    "provider_unavailable", "runtime_dependency_missing", "provider_authentication_failed",
    "provider_configuration_invalid", "runtime_process_missing",
  ]);
  const signalForFailureCode = new Map([
    ["native_permission_declined", "native_permission_declined"],
    ["native_provider_terminal_failed", "native_provider_terminal_failed"],
    ["native_provider_approval_required", "native_provider_approval_required"],
    ["native_provider_usage_limit", "native_provider_usage_limit"],
    ["native_adopted_runner_authentication_timeout", "native_provider_auth_rejected"],
    ["provider_process_exited", "native_provider_process_exited"],
    ["provider_stdout_closed", "native_provider_output_closed"],
    ["provider_process_output_closed", "native_provider_output_closed"],
    ["provider_process_status_failed", "native_provider_process_exited"],
    ["provider_initialize_timeout", "native_provider_initialize_timeout"],
    ["provider_initialize_protocol_error", "native_provider_initialize_protocol_error"],
    ["provider_request_timeout", "native_provider_request_timeout"],
    ["provider_request_protocol_error", "native_provider_request_protocol_error"],
    ["provider_transport_failed", "native_provider_transport_failed"],
    ["native_runner_process_exited", "native_provider_process_exited"],
    ["native_provider_runtime_missing", "native_provider_runtime_missing"],
    ["native_provider_model_rejected", "native_provider_model_rejected"],
  ]);
  const safeStartupPhases = (value) => {
    if (!Array.isArray(value)) return null;
    const phases = new Set(["provider_resolution", "provider_session_opening", "run_intent_admission",
      "run_admission", "run_identity_assignment", "initial_checkpoint_persistence", "start_turn"]);
    const outcomes = new Set(["started", "completed", "failed"]);
    const failureClasses = new Set(["timeout", "process_exit", "protocol_error", "storage_failure",
      "permission_denied", "resource_exhaustion", "cancelled", "unknown"]);
    const receipts = value.slice(-32).flatMap(receipt => {
      if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) ||
          !phases.has(receipt.phase) || !outcomes.has(receipt.outcome)) return [];
      const elapsedMs = receipt.elapsedMs;
      if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs > 3_600_000) return [];
      const correlationId = typeof receipt.correlationId === "string" && receipt.correlationId.length <= 256
        ? createHash("sha256").update(receipt.correlationId).digest("hex").slice(0, 16) : null;
      return [{ phase: receipt.phase, outcome: receipt.outcome, elapsedMs: Math.trunc(elapsedMs),
        cancelled: receipt.cancelled === true,
        ...(failureClasses.has(receipt.failureClass) ? { failureClass: receipt.failureClass } : {}),
        ...(correlationId ? { correlationId } : {}) }];
    });
    if (!receipts.length) return null;
    const completed = receipts.filter(receipt => receipt.outcome === "completed");
    const failed = receipts.find(receipt => receipt.outcome === "failed");
    const unfinished = receipts.find(receipt => receipt.outcome === "started" &&
      !receipts.some(later => later.phase === receipt.phase && later.outcome !== "started"));
    return { phases: receipts,
      lastSuccessfulPhase: completed.at(-1)?.phase ?? null,
      firstFailingPhase: failed?.phase ?? unfinished?.phase ?? null };
  };
  let nativeFailure = null;
  const fields = new Map([
    ["harness.ready", "harnessReady"], ["session.started", "sessionStarted"],
    ["session.resumed", "sessionResumed"], ["turn.started", "turnStarted"],
    ["turn.completed", "turnCompleted"], ["turn.failed", "turnFailed"],
    ["turn.cancelled", "turnCancelled"], ["turn.interrupted", "turnInterrupted"],
    ["provider.event", "providerEvents"], ["provider.rpc_result", "providerRpcResults"],
  ]);
  if (!Array.isArray(events)) return { available: false, ...counts, nativeFailure };
  for (const event of events.slice(0, 2_000)) {
    const key = fields.get(event?.eventType);
    if (key) counts[key]++;
    const detail = event?.payload?.failureDetail;
    if (!["lifecycle", "native.failure_diagnostic"].includes(event?.eventType) || !detail || typeof detail !== "object" || Array.isArray(detail)) continue;
    const rawCode = detail.originalFailureCode;
    const rawMode = detail.recoveryMode;
    const rawMessage = typeof detail.message === "string" ? detail.message.slice(0, 2_000) : "";
    const messageSignal = rawMessage ? safeHeartbeatQaLogDiagnostic(rawMessage).safeSignal : null;
    const detailSignal = typeof detail.safeSignal === "string" && nativeFailureSignals.has(detail.safeSignal)
      ? detail.safeSignal : null;
    const sourceFailureCode = typeof rawCode === "string" && failureCodes.has(rawCode) ? rawCode : null;
    nativeFailure = {
      sourceFailureCode,
      recoveryMode: typeof rawMode === "string" && recoveryModes.has(rawMode) ? rawMode : null,
      providerSessionEstablished: typeof detail.providerSessionEstablished === "boolean" ? detail.providerSessionEstablished : null,
      providerEventsExist: typeof detail.providerEventsExist === "boolean" ? detail.providerEventsExist : null,
      checkpointExists: typeof detail.checkpointExists === "boolean" ? detail.checkpointExists : null,
      safeSignal: messageSignal ?? detailSignal ?? signalForFailureCode.get(sourceFailureCode) ?? null,
      ...(event.eventType === "native.failure_diagnostic" ? {
        failureStage: failureStages.has(detail.failureStage) ? detail.failureStage : null,
        failureType: failureTypes.has(detail.failureType) ? detail.failureType : null,
        nativeErrorCode: typeof detail.nativeErrorCode === "string" && nativeErrorCodes.has(detail.nativeErrorCode)
          ? detail.nativeErrorCode : null,
      } : {}),
    };
    const startup = safeStartupPhases(detail.startupPhases);
    if (startup) nativeFailure.startup = startup;
  }
  return { available: true, ...counts, nativeFailure };
}

export function safeHeartbeatQaLogDiagnostic(content) {
  if (typeof content !== "string") return { available: false, bytes: 0, safeSignal: null };
  const bounded = content.slice(0, 65_536);
  let jsonLines = 0;
  let errorRecords = 0;
  let recordsWithErrorField = 0;
  let recordsWithCodeField = 0;
  for (const line of bounded.split(/\r?\n/).slice(0, 200)) {
    try {
      const record = JSON.parse(line);
      if (!record || typeof record !== "object" || Array.isArray(record)) continue;
      jsonLines++;
      if (record.level === "error" || record.level === 50 || record.level === "fatal" || record.level === 60) errorRecords++;
      if (Object.hasOwn(record, "error") || Object.hasOwn(record, "err")) recordsWithErrorField++;
      const error = record.error ?? record.err;
      if (error && typeof error === "object" && (Object.hasOwn(error, "code") || Object.hasOwn(error, "errorCode"))) {
        recordsWithCodeField++;
      }
    } catch { /* The bounded content may be a non-JSON progress log. */ }
  }
  const signals = [
    [/native_finalization_missing: session returned no semantic result/i, "native_semantic_result_missing"],
    [/native_finalization_missing: session returned no terminal event/i, "native_terminal_event_missing"],
    [/native_permission_declined/i, "native_permission_declined"],
    [/native_provider_model_rejected/i, "native_provider_model_rejected"],
    [/native_provider_approval_required/i, "native_provider_approval_required"],
    [/native_provider_usage_limit/i, "native_provider_usage_limit"],
    [/provider_initialize_timeout/i, "native_provider_initialize_timeout"],
    [/provider_initialize_protocol_error/i, "native_provider_initialize_protocol_error"],
    [/provider_request_timeout/i, "native_provider_request_timeout"],
    [/provider_request_protocol_error/i, "native_provider_request_protocol_error"],
    [/provider_process_output_closed/i, "native_provider_output_closed"],
    [/provider_stdout_closed/i, "native_provider_output_closed"],
    [/provider_process_exited/i, "native_provider_process_exited"],
    [/provider_transport_failed/i, "native_provider_transport_failed"],
    [/native_provider_runtime_missing/i, "native_provider_runtime_missing"],
    [/native_provider_terminal_failed/i, "native_provider_terminal_failed"],
    [/ENOENT.*spawn|spawn.*ENOENT/i, "native_provider_executable_missing"],
    [/EACCES.*spawn|spawn.*EACCES/i, "native_provider_executable_denied"],
    [/\b429\b|TooManyRequests|rate[ -]?limit|free (?:usage|tier) (?:limit|quota)/i, "adapter_rate_limit_signaled"],
    [/\b401\b|\b403\b|unauthorized|authentication required/i, "native_provider_auth_rejected"],
    [/\b502\b|\b503\b|service unavailable|provider unavailable|bad gateway/i, "adapter_provider_unavailable_signaled"],
    [/ETIMEDOUT|request timed out|connection timeout/i, "native_provider_timeout"],
    [/ECONNREFUSED|connection refused/i, "native_provider_connection_refused"],
    [/model (?:not found|rejected|unsupported)|unknown model/i, "native_provider_model_rejected"],
    [/permission (?:was )?declined|approval required/i, "native_provider_approval_required"],
  ];
  const safeSignal = signals.find(([pattern]) => pattern.test(bounded))?.[1] ?? null;
  return { available: true, bytes: Buffer.byteLength(bounded), safeSignal,
    jsonLines, errorRecords, recordsWithErrorField, recordsWithCodeField };
}

export function assertHeartbeatQaSucceeded(run) {
  if (run?.status === "succeeded") return;
  // The provider may never have been called. Persisted interruption is
  // terminal and must not be mistaken for a 175-second provider timeout.
  throw new Error("Bostan synthetic heartbeat ended without success: " + JSON.stringify(safeHeartbeatQaDiagnostic(run)));
}

const MARKER = "BOSTAN_CLEAN_RUN_PASS";
const SECOND_MARKER = "BOSTAN_SECOND_AGENT_PASS";

const REVIEW_EVIDENCE_LABEL = "BOSTAN_REVIEW_SOURCE_COMMENT_ID:";

/**
 * Do not ask a small model to infer how a final message changes Bostan state.
 * The model must use actual authenticated task tools, then read the persisted
 * result back. This wording never authorizes effects beyond the synthetic task.
 */
export function buildFirstWorkerTask() {
  return [
    "Isolated synthetic Bostan source QA; this is the ONLY task to change.",
    "Use the provided Bostan issue/comment API tools to POST one comment on THIS assigned task.",
    "The comment body must contain the following EXACT uppercase ASCII string:",
    MARKER,
    "Copy that token character for character. It starts BOSTAN, NOT BOSTON.",
    "After the comment is saved, use the authenticated Bostan issue API tool to set THIS task status to done.",
    "Read the task back through the API and verify that its persisted status equals done.",
    "A final natural-language answer is not a comment API write or a status update.",
    "Do not say the task is done if API readback still shows todo or in_progress.",
    "Do not access other tasks, external accounts, real data, unrelated files or shell commands.",
    "Only after both the saved comment and done status are confirmed, give a brief final response.",
  ].join(" ");
}

export function buildSecondWorkerTask() {
  return [
    "Isolated synthetic Bostan second-worker QA in the same company; this is the ONLY task to change.",
    "Use the Bostan issue/comment API tools to POST exactly one comment on THIS task.",
    "Its body must contain the EXACT uppercase ASCII token:",
    SECOND_MARKER,
    "Copy exactly BOSTAN, NOT BOSTON; an ordinary final answer is not a saved comment.",
    "Use the authenticated Bostan API tool to change THIS task status to done.",
    "GET this issue again and verify its persisted status really equals done before claiming completion.",
    "If a tool is unavailable, describe that failure; do not invent successful tool calls.",
    "Do not access unrelated tasks, files, shell commands, real accounts or external services.",
  ].join(" ");
}
const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

/**
 * A marker alone is NOT a successful model-driven task receipt. Only a
 * persisted, attributed comment created by this exact successful heartbeat
 * run is eligible; stale model output and board comments never count.
 */
function hasStandaloneEvidenceMarker(body, marker) {
  // Callers validate markers against the static, punctuation-free allowlist.
  // Refuse misleading strings such as NOT_BOSTAN_CLEAN_RUN_PASS.
  const re = new RegExp("(^|[^A-Za-z0-9_])" + marker + "(?=$|[^A-Za-z0-9_])");
  return re.test(String(body ?? ""));
}

function persistedRunComments({ comments, agentId, runId, marker }) {
  if (!Array.isArray(comments) || !UUID_PATTERN.test(agentId) ||
      !UUID_PATTERN.test(runId) || ![MARKER, SECOND_MARKER].includes(marker)) {
    throw new Error("Synthetic Bostan QA requires a valid agent/run and allowlisted marker");
  }
  return comments.filter(entry =>
    UUID_PATTERN.test(entry?.id ?? "") && entry.authorAgentId === agentId &&
    entry.createdByRunId === runId &&
    hasStandaloneEvidenceMarker(entry.body ?? entry.content, marker));
}

export function requirePersistedRunComment(input) {
  const comment = persistedRunComments(input)[0];
  if (!comment) {
    throw new Error("No persisted comment from the exact expected agent and heartbeat run");
  }
  return { commentId: comment.id };
}


/**
 * Only actual persisted source comments qualify; never trust a reviewer's
 * unsupported "verified" prose, a marker copied from the task description,
 * or a guessed/hallucinated comment reference.
 */
export function requirePersistedReviewCitation({
  sourceComments, reviewerComments, sourceAgentId, reviewerAgentId, sourceRunId, reviewerRunId,
  firstMarker = MARKER, secondMarker = SECOND_MARKER,
}) {
  if (!UUID_PATTERN.test(sourceAgentId) || !UUID_PATTERN.test(reviewerAgentId) ||
      !UUID_PATTERN.test(sourceRunId) || !UUID_PATTERN.test(reviewerRunId) ||
      sourceAgentId === reviewerAgentId || sourceRunId === reviewerRunId) {
    throw new Error("Review requires distinct authenticated agents and completed run IDs");
  }
  let sources;
  try {
    sources = persistedRunComments({
      comments: sourceComments, agentId: sourceAgentId, runId: sourceRunId,
      marker: firstMarker,
    });
  } catch {
    sources = [];
  }
  if (!sources.length) {
    throw new Error("Review cannot qualify without an actual persisted first-agent source comment");
  }
  // An agent may save several correct comments in the SAME authenticated run.
  // The reviewer may cite any of those, never a comment from another run.
  const review = reviewerComments.find(c => UUID_PATTERN.test(c?.id ?? "") &&
    c.authorAgentId === reviewerAgentId && c.createdByRunId === reviewerRunId &&
    hasStandaloneEvidenceMarker(c.body ?? c.content, secondMarker) &&
    sources.some(source => c.id !== source.id &&
      String(c.body ?? c.content ?? "").includes(REVIEW_EVIDENCE_LABEL + source.id)));
  if (!review) throw new Error("Second agent did not cite the actual persisted source comment ID");
  const source = sources.find(item =>
    String(review.body ?? review.content ?? "").includes(REVIEW_EVIDENCE_LABEL + item.id));
  return { sourceCommentId: source.id, reviewCommentId: review.id ?? null };
}

export function buildEvidenceReviewTask({ sourceIssueId }) {
  if (!UUID_PATTERN.test(sourceIssueId)) throw new Error("Evidence review requires a persisted source issue UUID");
  return "Synthetic private Bostan cross-agent review QA. Use the provided authenticated Bostan API tools, not a final answer, to inspect the PREVIOUS worker issue " +
    sourceIssueId + " with the available Bostan issue/comment API tools. " +
    "GET the saved comments on that OTHER issue. Confirm that a real persisted comment " +
    "includes the text BOSTAN_CLEAN_RUN_PASS. The current task does not reveal " +
    "the saved comment ID: you must read the previous issue's comments and use the actual returned ID. " +
    "Only if confirmed, post ONE comment on THIS assigned review task containing " +
    SECOND_MARKER + " and exactly " + REVIEW_EVIDENCE_LABEL +
    "<actual source comment UUID>. Then mark ONLY THIS review task done and stop. " +
    "Read THIS review task back to confirm persisted status done. " +
    "Exact token starts BOSTAN, NOT BOSTON. A final answer is not a saved comment or status write. " +
    "If you cannot retrieve the real source comment or do the actual API writes, report that and do NOT mark done. " +
    "Do not inspect unrelated files, make external side effects, or invent IDs.";
}

const MANAGED = "bostan-managed-source-runtime-v1";

function tempRoots() {
  return [os.tmpdir(), "/tmp"].flatMap((p) => {
    try { return [fs.realpathSync(p)]; } catch { return []; }
  });
}
export function qualifyDisposableFirstAgentScope({
  url, home, confirmed, onlineModelApproved,
}) {
  if (confirmed !== "1" || onlineModelApproved !== "1") {
    throw new Error("Explicit disposable-data confirmation and free online-model opt-in are required");
  }
  if (!url || !home) throw new Error("Explicit localhost URL and disposable HOME are required");
  const base = new URL(url);
  if (base.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(base.hostname)
    || !base.port || Number(base.port) < 1024
    || base.pathname !== "/" || base.search || base.hash || base.username || base.password) {
    throw new Error("Refusing non-local or ambiguous Bostan test URL");
  }
  if (!path.isAbsolute(home) || path.normalize(home) !== home) {
    throw new Error("Bostan QA requires a normalized absolute disposable HOME");
  }
  const homeReal = fs.realpathSync(home);
  if (!tempRoots().some((root) => homeReal.startsWith(root + path.sep))) {
    throw new Error("Refusing a non-temporary HOME for Bostan first-agent QA");
  }
  const app = path.join(homeReal, ".bostan", "app");
  const configFile = path.join(app, "state", "instances", "local", "config.json");
  const lockFile = path.join(app, "run.lock");
  const stat = fs.lstatSync(configFile);
  const lockStat = fs.lstatSync(lockFile);
  if (!stat.isFile() || stat.isSymbolicLink() || !lockStat.isFile() || lockStat.isSymbolicLink()) {
    throw new Error("Unsafe Bostan QA configuration or runtime lock");
  }
  const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
  if (config.bostanManagedLocalRuntime !== MANAGED
    || config.server?.host !== "127.0.0.1" || config.server?.bind !== "loopback"
    || config.server?.exposure !== "private" || config.server?.port !== Number(base.port)
    || config.telemetry?.enabled !== false) {
    throw new Error("Target is not an explicitly isolated Bostan source-only instance");
  }
  if (!fs.readFileSync(lockFile, "utf8").startsWith(MANAGED + ":")) {
    throw new Error("Target has no known Bostan runtime ownership lock");
  }
  return { base, home: homeReal };
}

/**
 * API errors can contain provider messages, credentials, synthetic user data,
 * and one-off task IDs. Never include an untrusted response body or route IDs
 * in a QA diagnostic (including on HTTP 4xx/5xx and invalid JSON).
 */
export function safeFirstAgentQaEndpointClass(endpoint) {
  if (typeof endpoint !== "string" || endpoint.length > 256) return "unknown";
  const segments = endpoint.split("/");
  if (endpoint === "health") return "health";
  if (endpoint === "companies") return "companies";
  if (segments[0] === "companies" && UUID_PATTERN.test(segments[1] ?? "") &&
      segments.length === 3 && ["agents", "issues", "heartbeat-runs"].includes(segments[2])) {
    return "company_" + segments[2].replaceAll("-", "_");
  }
  if (segments[0] === "agents" && UUID_PATTERN.test(segments[1] ?? "") &&
      segments.length === 2) return "agent";
  if (segments[0] === "heartbeat-runs" && UUID_PATTERN.test(segments[1] ?? "") &&
      segments.length === 2) return "heartbeat_run";
  if (segments[0] === "issues" && UUID_PATTERN.test(segments[1] ?? "")) {
    if (segments.length === 2) return "issue";
    if (segments.length === 3 && segments[2] === "comments") return "issue_comments";
  }
  return "unknown";
}
export function safeFirstAgentQaHttpError(endpoint, status, malformed = false) {
  const kind = safeFirstAgentQaEndpointClass(endpoint);
  const code = Number.isInteger(status) && status >= 100 && status <= 599
    ? String(status) : "unknown";
  const reason = malformed ? "malformed_json" : "http_rejected";
  return new Error("Bostan private synthetic QA " + kind + " " + reason +
    " status=" + code);
}

async function requestJson(base, endpoint, body) {
  const response = await fetch(new URL("/api/" + endpoint, base), {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined ? {} : {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    // Do not parse or expose arbitrary API error JSON. The HTTP status and
    // allowlisted route class suffice to diagnose this synthetic fixture.
    throw safeFirstAgentQaHttpError(endpoint, response.status);
  }
  try {
    return await response.json();
  } catch {
    throw safeFirstAgentQaHttpError(endpoint, response.status, true);
  }
}
async function waitFor(check, { timeoutMs, intervalMs = 3_000, label, diagnostic }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value.done) return value.result;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error("Bostan QA timed out waiting for " + label +
    (diagnostic ? ": " + JSON.stringify(diagnostic()) : ""));
}
async function waitForAssignedAgentRun(base, companyId, agentId, issueId) {
  return await waitFor(async () => {
    const runs = await requestJson(base,
      "companies/" + companyId + "/heartbeat-runs?agentId=" + agentId + "&limit=50");
    const selected = selectSingleAssignmentRun(runs, { agentId, issueId });
    return selected ? { done: true, result: selected } : { done: false };
  }, { timeoutMs: 60_000, intervalMs: 1_000,
    label: "automatically scheduled assignment heartbeat" });
}

export async function runFirstAgentFreeE2e(env = process.env) {
  const { base, home } = qualifyDisposableFirstAgentScope({
    url: env.BOSTAN_E2E_URL,
    home: env.BOSTAN_E2E_DISPOSABLE_HOME,
    confirmed: env.BOSTAN_E2E_CONFIRM_TEMP_DATA,
    onlineModelApproved: env.BOSTAN_E2E_ALLOW_FREE_REMOTE_MODEL,
  });
  const model = qualifyFreeQaModel(env.BOSTAN_E2E_FREE_MODEL);
  // A direct caller must independently verify the live free-only catalog too.
  // The outer source runtime already performs this before any temp data exists.
  if (isOpenRouterFreeQaModel(model)) {
    await admitOpenRouterZeroCostQa({ model, env });
  }
  // Windows native admission happens before creating any Bostan organization
  // or agent. A model catalog listing is not proof of working inference.
  if (process.platform === "win32") {
    const { admitFreeOpenCodeModel } = await import("./bostan-opencode-free-admission.mjs");
    await admitFreeOpenCodeModel({
      parent: home, model, executable: env.BOSTAN_E2E_OPENCODE_EXE, env,
    });
  }
  const health = await requestJson(base, "health");
  if (health.status !== "ok" || health.deploymentMode !== "local_trusted"
    || health.deploymentExposure !== "private") {
    throw new Error("Refusing a non-private or unhealthy Bostan instance");
  }
  const id = randomUUID();
  const company = await requestJson(base, "companies", { name: "Bostan Synthetic Free QA " + id });
  if (!company?.id) throw new Error("Bostan did not create a synthetic organization");
  const workspace = path.join(home, ".bostan", "agent-free-e2e-workspace");
  fs.mkdirSync(workspace, { recursive: true, mode: 0o700 });
  const agent = await requestJson(base, "companies/" + company.id + "/agents", {
    name: "Bostan Clean Free QA Worker",
    role: "general",
    adapterType: "opencode_local",
    runner: "legacy",
    adapterConfig: syntheticFreeAgentAdapterConfig({
      model, workspace, binary: env.BOSTAN_E2E_OPENCODE_EXE,
    }),
    budgetMonthlyCents: 0,
  });
  if (agent.adapterType !== "opencode_local") throw new Error("Wrong Bostan agent adapter");
  let firstLifecycle = null;
  await waitFor(async () => {
    const current = await requestJson(base, "agents/" + agent.id);
    firstLifecycle = safeAgentLifecycleDiagnostic(current);
    if (firstLifecycle.failureCode) throw new Error("Bostan first agent admission blocked: " +
      JSON.stringify(firstLifecycle));
    if (current.lifecycleState === "ready") return { done: true, result: current };
    if (["failed", "terminated"].includes(current.lifecycleState)) {
      throw new Error("Bostan first agent lifecycle failed: " + JSON.stringify(firstLifecycle));
    }
    return { done: false };
  }, { timeoutMs: firstAgentLifecycleReadinessTimeoutMs(process.platform, env.BOSTAN_E2E_REVIEW_FIRST_AGENT === "1"),
    label: "first-agent readiness", diagnostic: () => firstLifecycle });
  const issue = await requestJson(base, "companies/" + company.id + "/issues", {
    title: "Synthetic Bostan free agent execution QA " + id,
    description: buildFirstWorkerTask(),
    status: "todo", assigneeAgentId: agent.id,
  });
  const started = await waitForAssignedAgentRun(base, company.id, agent.id, issue.id);
  const run = await waitFor(async () => {
    const current = await requestJson(base, "heartbeat-runs/" + started.id);
    return observeHeartbeatQaStatus(current);
  }, { timeoutMs: 175_000, label: "agent heartbeat terminal status" });
  assertHeartbeatQaSucceeded(run);
  const finalIssue = await requestJson(base, "issues/" + issue.id);
  const commentResult = await requestJson(base, "issues/" + issue.id + "/comments");
  const comments = Array.isArray(commentResult) ? commentResult : commentResult.comments ?? [];
  // Surface the exact persisted status even if the model hallucinated a
  // comment marker. Never mark a synthetic run passed on status alone.
  if (finalIssue.status !== "done") {
    throw new Error("Bostan worker did not persist issue Done: " +
      JSON.stringify({ issueStatus: finalIssue.status,
        commentCount: comments.length,
        runAttributedComments: comments.filter(c =>
          c.authorAgentId === agent.id && c.createdByRunId === run.id).length,
        exactMarkerPresent: comments.some(c =>
          c.authorAgentId === agent.id && c.createdByRunId === run.id &&
          hasStandaloneEvidenceMarker(c.body ?? c.content, MARKER)),
      }));
  }
  const sourceReceipt = requirePersistedRunComment({
    comments, agentId: agent.id, runId: run.id, marker: MARKER,
  });
  const clean = run.status === "succeeded" && run.exitCode === 0
    && run.errorCode == null;
  if (!clean) {
    throw new Error("Bostan first agent did not qualify clean completion: " +
      JSON.stringify({ runStatus: run.status, exitCode: run.exitCode,
        errorCode: run.errorCode, issueStatus: finalIssue.status,
        attributedCommentId: sourceReceipt.commentId }));
  }
  console.log("Bostan first real free agent E2E PASS: " +
    JSON.stringify({ model, companyId: company.id, agentId: agent.id, issueId: issue.id,
      runId: run.id, runStatus: run.status, exitCode: run.exitCode,
      issueStatus: finalIssue.status, exactMarkerFound: true,
      attributedCommentId: sourceReceipt.commentId,
      reportedCostUsd: run.usageJson?.costUsd ?? null }));

  // B5-18: a strictly opt-in second actual free-model worker on another task
  // within the SAME synthetic company. This is sequential multi-agent
  // execution, NOT independent factual verification or canonical B5 review.
  if (env.BOSTAN_E2E_TWO_AGENT_TEAM === "1") {
    const secondWorkspace = path.join(home, ".bostan", "second-agent-e2e-workspace");
    fs.mkdirSync(secondWorkspace, { recursive: true, mode: 0o700 });
    const secondAgent = await requestJson(base, "companies/" + company.id + "/agents", {
      name: "Bostan Synthetic Second Free QA Worker",
      role: "engineer",
      adapterType: "opencode_local",
      runner: "legacy",
      adapterConfig: syntheticFreeAgentAdapterConfig({
        model, workspace: secondWorkspace, binary: env.BOSTAN_E2E_OPENCODE_EXE,
      }),
      budgetMonthlyCents: 0,
    });
    if (!secondAgent?.id || secondAgent.id === agent.id ||
        secondAgent.adapterType !== "opencode_local") {
      throw new Error("Bostan second QA worker did not have an independent agent identity");
    }
    let secondLifecycle = null;
    await waitFor(async () => {
      const current = await requestJson(base, "agents/" + secondAgent.id);
      secondLifecycle = safeAgentLifecycleDiagnostic(current);
      if (secondLifecycle.failureCode) throw new Error("Bostan second agent admission blocked: " +
        JSON.stringify(secondLifecycle));
      if (current.lifecycleState === "ready") return { done: true, result: current };
      if (["failed", "terminated"].includes(current.lifecycleState)) {
        throw new Error("Bostan second agent lifecycle failed: " + JSON.stringify(secondLifecycle));
      }
      return { done: false };
    }, { timeoutMs: firstAgentLifecycleReadinessTimeoutMs(process.platform, env.BOSTAN_E2E_REVIEW_FIRST_AGENT === "1"),
      label: "second-agent readiness", diagnostic: () => secondLifecycle });
    const reviewMode = env.BOSTAN_E2E_REVIEW_FIRST_AGENT === "1";
    const reviewDescription = reviewMode
      ? buildEvidenceReviewTask({ sourceIssueId: issue.id })
      : buildSecondWorkerTask();
    const secondIssue = await requestJson(base, "companies/" + company.id + "/issues", {
      title: (reviewMode ? "Source-citing second worker review QA " :
        "Independent second worker synthetic execution QA ") + id,
      description: reviewDescription, status: "todo", assigneeAgentId: secondAgent.id,
    });
    if (!secondIssue?.id || secondIssue.id === issue.id) {
      throw new Error("Bostan second QA issue must be independent of the first task");
    }
    const invoked = await waitForAssignedAgentRun(base, company.id, secondAgent.id, secondIssue.id);
    const secondRun = await waitFor(async () => {
      const current = await requestJson(base, "heartbeat-runs/" + invoked.id);
      return observeHeartbeatQaStatus(current);
    }, { timeoutMs: 175_000, label: "second agent heartbeat terminal status" });
    assertHeartbeatQaSucceeded(secondRun);
    const secondResult = await requestJson(base, "issues/" + secondIssue.id);
    const secondCommentsResponse = await requestJson(base, "issues/" + secondIssue.id + "/comments");
    const secondComments = Array.isArray(secondCommentsResponse) ? secondCommentsResponse
      : secondCommentsResponse.comments ?? [];
    if (secondResult.status !== "done") {
      throw new Error("Bostan second worker did not persist issue Done: " +
        JSON.stringify({ issueStatus: secondResult.status,
          commentCount: secondComments.length,
          runAttributedComments: secondComments.filter(c =>
            c.authorAgentId === secondAgent.id &&
            c.createdByRunId === secondRun.id).length,
          exactMarkerPresent: secondComments.some(c =>
            c.authorAgentId === secondAgent.id &&
            c.createdByRunId === secondRun.id &&
            hasStandaloneEvidenceMarker(c.body ?? c.content, SECOND_MARKER)),
        }));
    }
    const secondReceipt = requirePersistedRunComment({
      comments: secondComments, agentId: secondAgent.id,
      runId: secondRun.id, marker: SECOND_MARKER,
    });
    const citation = reviewMode
      ? requirePersistedReviewCitation({ sourceComments: comments, reviewerComments: secondComments,
        sourceAgentId: agent.id, reviewerAgentId: secondAgent.id,
        sourceRunId: run.id, reviewerRunId: secondRun.id })
      : null;
    if (secondRun.id === run.id || secondRun.status !== "succeeded" ||
        secondRun.exitCode !== 0 || secondRun.errorCode != null ||
        secondResult.status !== "done") {
      throw new Error("Second actual Bostan worker did not qualify the distinct completion " +
        JSON.stringify({ status: secondRun.status, exitCode: secondRun.exitCode,
          issueStatus: secondResult.status, attributedCommentId: secondReceipt.commentId }));
    }
    console.log("Bostan B5-18 distinct second real free agent E2E PASS: " +
      JSON.stringify({ model, companyId: company.id, firstAgentId: agent.id,
        secondAgentId: secondAgent.id, firstIssueId: issue.id,
        secondIssueId: secondIssue.id, firstRunId: run.id, secondRunId: secondRun.id,
        secondRunStatus: secondRun.status, secondExitCode: secondRun.exitCode,
        secondIssueStatus: secondResult.status, secondExactMarkerFound: true,
        secondAttributedCommentId: secondReceipt.commentId,
        ...(citation ? { persistedSourceCommentCited: true,
          sourceCommentId: citation.sourceCommentId,
          reviewerCommentId: citation.reviewCommentId } : {}),
        reportedCostUsd: secondRun.usageJson?.costUsd ?? null }));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runFirstAgentFreeE2e();
}
