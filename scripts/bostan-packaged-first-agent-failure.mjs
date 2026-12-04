const stages = new Set([
  "model_admission",
  "desktop_startup",
  "signup",
  "first_admin",
  "company_create",
  "agent_create",
  "agent_readiness",
  "first_task_create",
  "first_task_assignment",
  "first_task_execution",
  "first_task_persistence",
  "restart_recovery",
  "second_task_create",
  "second_task_assignment",
  "second_task_execution",
  "second_task_persistence",
  "cancellation_create",
  "cancellation_settlement",
  "recovery_task_create",
  "recovery_task_assignment",
  "recovery_task_execution",
  "recovery_task_persistence",
  "shutdown",
  "cleanup",
]);
const safeHttpFailureCode = /^(?:synthetic_signup|synthetic_first_admin_claim|synthetic_company_create|native_agent_create|synthetic_task_create|synthetic_second_task_create|synthetic_cancellation_task_create|synthetic_post_cancellation_recovery_task_create)_failed_http_[1-5][0-9]{2}$/;

export function packagedFirstAgentFailureReceipt(stage, error) {
  const safeStage = stages.has(stage) ? stage : "unclassified";
  const message = typeof error?.message === "string" ? error.message : "unknown";
  const firstLine = message.split(/[\r\n]/, 1)[0];
  const normalized = firstLine.startsWith("qa_failed_") ? firstLine.slice("qa_failed_".length) : firstLine;
  let code = "unclassified";

  if (normalized.startsWith("Bostan synthetic heartbeat ended without success:")) {
    code = "heartbeat_not_succeeded";
  } else if (safeHttpFailureCode.test(normalized)) {
    code = normalized;
  } else if (/^native_agent_setup_(?:harness_free_provider_limited|harness_probe_(?:transport_unavailable|error_event|process_exit|failed)|harness_test_failed|lifecycle_verification_failed)$/.test(normalized)) {
    code = normalized;
  } else if (/^(?:packaged_startup_failure_[A-Z0-9_]{1,145}|desktop_private_health_startup_timeout_[a-z0-9_]{1,80}|desktop_exited_before_owned_process_tree_[a-z0-9_-]{1,32})$/.test(normalized)) {
    code = normalized;
  } else if ([
    "desktop_process_ownership_probe_failed",
    "desktop_exited_before_authenticated_private_health",
    "first_app_process_tree_cleanup_unverified",
    "first_app_process_tree_survived_shutdown",
    "synthetic_user_signin_after_restart_failed",
    "first_agent_records_not_persisted_after_restart",
    "automatic_assignment_run_not_found",
    "native_first_agent_run_timeout",
    "first_agent_usage_cost_not_verified_zero",
    "first_agent_task_not_persisted_done",
    "second_task_automatic_assignment_run_not_found",
    "second_native_agent_run_timeout",
    "second_agent_usage_cost_not_verified_zero",
    "second_agent_task_not_persisted_done",
    "cancellation_task_assignment_run_not_found",
    "cancellation_task_finished_before_native_session_could_be_cancelled",
    "cancellation_task_native_session_start_not_observed",
    "native_cancellation_request_not_persisted",
    "native_cancellation_settlement_not_persisted",
    "native_cancellation_terminal_event_not_persisted",
    "cancelled_native_runner_process_cleanup_unverified",
    "post_cancellation_recovery_assignment_run_not_found",
    "post_cancellation_native_recovery_run_timeout",
    "post_cancellation_recovery_cost_not_verified_zero",
    "post_cancellation_recovery_task_not_done",
    "native_agent_lifecycle_failed",
    "native_agent_readiness_timeout",
    "native_runner_not_selected",
    "desktop_graceful_close_request_failed",
    "desktop_did_not_confirm_graceful_shutdown",
    "desktop_graceful_shutdown_unverified",
    "qa_process_still_owns_temp_profile",
    "process_cleanup_verification_unavailable",
    "refusing_temp_cleanup_outside_system_temp",
    "temporary_profile_cleanup_failed",
    "temporary_profile_cleanup_unverified",
  ].includes(normalized)) {
    code = normalized;
  }

  return `BOSTAN_PACKAGED_FIRST_AGENT_FAIL stage=${safeStage} code=${code}`;
}

export function captureFirstAgentFailure(current, stage, error) {
  if (current) return current;
  return {
    stage: stages.has(stage) ? stage : "unclassified",
    error,
  };
}

export function packagedFirstAgentCleanupReceipt(error) {
  const failure = packagedFirstAgentFailureReceipt("cleanup", error);
  return `BOSTAN_PACKAGED_FIRST_AGENT_CLEANUP_FAILURE code=${failure.slice(failure.indexOf(" code=") + 6)}`;
}
