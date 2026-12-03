$script:BostanFirstAgentDiagnosticMaxChars = 8192

function Test-BostanRecognizedStartupDiagnostic($startup) {
  if (-not $startup -or $startup -is [System.Array]) { return $false }
  $properties = @($startup.PSObject.Properties.Name)
  $required = @('phases','lastSuccessfulPhase','firstFailingPhase')
  if ($properties.Count -ne $required.Count) { return $false }
  foreach ($field in $required) { if ($properties -cnotcontains $field) { return $false } }
  $phases = @(
    'provider_resolution','provider_session_opening','run_intent_admission','run_admission',
    'run_identity_assignment','initial_checkpoint_persistence','start_turn'
  )
  foreach ($field in @('lastSuccessfulPhase','firstFailingPhase')) {
    $value = $startup.$field
    if ($null -ne $value -and ($value -isnot [string] -or $phases -cnotcontains $value)) { return $false }
  }
  if ($startup.phases -isnot [System.Array] -or $startup.phases.Count -lt 1 -or
    $startup.phases.Count -gt 32) { return $false }
  $requiredPhaseFields = @('phase','outcome','elapsedMs','cancelled')
  $allowedPhaseFields = $requiredPhaseFields + @('failureClass','correlationId')
  $failureClasses = @('timeout','process_exit','protocol_error','storage_failure',
    'permission_denied','resource_exhaustion','cancelled','unknown')
  foreach ($phase in $startup.phases) {
    if (-not $phase -or $phase -is [System.Array]) { return $false }
    $actual = @($phase.PSObject.Properties.Name)
    foreach ($field in $requiredPhaseFields) { if ($actual -cnotcontains $field) { return $false } }
    foreach ($field in $actual) { if ($allowedPhaseFields -cnotcontains $field) { return $false } }
    if ($phase.phase -isnot [string] -or $phases -cnotcontains $phase.phase -or
      $phase.outcome -isnot [string] -or $phase.outcome -cnotin @('started','completed','failed') -or
      (($phase.elapsedMs -isnot [int]) -and ($phase.elapsedMs -isnot [long])) -or
      $phase.elapsedMs -lt 0 -or $phase.elapsedMs -gt 3600000 -or $phase.cancelled -isnot [bool]) { return $false }
    if ($actual -ccontains 'failureClass' -and
      ($phase.failureClass -isnot [string] -or $failureClasses -cnotcontains $phase.failureClass)) { return $false }
    if ($actual -ccontains 'correlationId' -and
      ($phase.correlationId -isnot [string] -or $phase.correlationId -cnotmatch '\A[0-9a-f]{16}\z')) { return $false }
  }
  return $true
}

function Get-BostanAllowedFirstAgentRunDiagnostic([string]$line) {
  $prefix = 'BOSTAN_PACKAGED_FIRST_AGENT_RUN_DIAGNOSTIC '
  if (-not $line.StartsWith($prefix, [StringComparison]::Ordinal)) { return $null }
  if ($line.Length -gt $script:BostanFirstAgentDiagnosticMaxChars) { return $false }
  try {
    $record = ConvertFrom-Json -InputObject $line.Substring($prefix.Length) -ErrorAction Stop
    if (-not $record -or $record -is [System.Array]) { return $false }
    $actual = @($record.PSObject.Properties.Name)
    $allowed = @('status','errorCode','executionStage','safeSignal','failureClass','events','log')
    foreach ($field in $actual) { if ($allowed -cnotcontains [string]$field) { return $false } }
    foreach ($field in @('status','errorCode','executionStage','events','log')) {
      if ($actual -cnotcontains $field) { return $false }
    }

    if ($record.status -isnot [string] -or $record.status -cnotin @('failed','timed_out','cancelled','interrupted')) { return $false }
    if ($null -ne $record.errorCode -and ($record.errorCode -isnot [string] -or $record.errorCode -notmatch '^[a-z][a-z0-9_]{0,63}$')) { return $false }
    if ($null -ne $record.executionStage -and
      ($record.executionStage -isnot [string] -or $record.executionStage -cnotin @('preparing','dispatching','executing','settled'))) { return $false }

    $allowedSignals = @(
      'adapter_rate_limit_signaled','adapter_provider_unavailable_signaled','adapter_timeout_signaled',
      'native_semantic_result_missing','native_terminal_event_missing','native_permission_declined',
      'native_provider_model_rejected','native_provider_approval_required','native_provider_usage_limit',
      'native_provider_initialize_timeout','native_provider_initialize_protocol_error','native_provider_request_timeout',
      'native_provider_request_protocol_error','native_provider_output_closed','native_provider_process_exited',
      'native_provider_transport_failed','native_provider_runtime_missing','native_provider_terminal_failed',
      'native_provider_executable_missing','native_provider_executable_denied','native_provider_auth_rejected',
      'native_provider_timeout','native_provider_connection_refused'
    )
    if ($actual -ccontains 'safeSignal' -and $null -ne $record.safeSignal -and
      ($record.safeSignal -isnot [string] -or $allowedSignals -cnotcontains $record.safeSignal)) { return $false }
    $allowedFailureClasses = @(
      'native_session_supervisor_busy','native_instruction_materialization_handoff_unavailable',
      'native_instruction_materialization_handoff_mismatch','native_state_file_changed',
      'native_runner_warm_transition_recovery_unproven','native_session_supervisor_checkpoint_mismatch',
      'native_finalization_coordinator_missing','native_execution_binding_changed',
      'native_cancellation_intent_conflict','native_run_already_committed',
      'native_restart_recovery_claim_changed','native_replacement_lineage_invalid',
      'native_session_retry_exhausted','native_session_lease_lost','native_workspace_required',
      'native_instruction_preparation_configuration_changed','native_instruction_materialization_not_claimed',
      'native_instruction_preparation_copy_changed','native_cleanup_maintenance_unproven',
      'native_session_tool_authority_unavailable','native_tool_authority_epoch_revoked',
      'paperclip_runner_provider_unsupported','native_session_cancelled','database_transport_failure',
      'database_transaction_conflict','database_statement_timeout','authorization_failure',
      'workspace_unavailable','runtime_file_missing','runtime_access_denied','memory_pressure',
      'unclassified_native_failure'
    )
    if ($actual -ccontains 'failureClass' -and $null -ne $record.failureClass -and
      ($record.failureClass -isnot [string] -or $allowedFailureClasses -cnotcontains $record.failureClass)) { return $false }

    $eventFields = @('available','harnessReady','sessionStarted','sessionResumed','turnStarted','turnCompleted','turnFailed','turnCancelled','turnInterrupted','providerEvents','providerRpcResults','nativeFailure')
    $eventProperties = @($record.events.PSObject.Properties.Name)
    if ($record.events -is [System.Array] -or $eventProperties.Count -ne $eventFields.Count) { return $false }
    foreach ($field in $eventProperties) { if ($eventFields -cnotcontains [string]$field) { return $false } }
    if ($record.events.available -isnot [bool]) { return $false }
    foreach ($field in $eventFields | Where-Object { $_ -ne 'available' }) {
      if ($field -eq 'nativeFailure') { continue }
      $value = $record.events.$field
      if ((($value -isnot [int]) -and ($value -isnot [long])) -or $value -lt 0 -or $value -gt 200) { return $false }
    }
    $nativeFailure = $record.events.nativeFailure
    if ($null -ne $nativeFailure) {
      if ($nativeFailure -is [System.Array]) { return $false }
      $failureFields = @('sourceFailureCode','recoveryMode','providerSessionEstablished','providerEventsExist','checkpointExists','safeSignal')
      $detailedFailureFields = $failureFields + @('failureStage','failureType','nativeErrorCode')
      $nativeProperties = @($nativeFailure.PSObject.Properties.Name)
      $hasStartup = $nativeProperties -ccontains 'startup'
      $failureProperties = @($nativeProperties | Where-Object { $_ -cne 'startup' })
      if ($hasStartup -and -not (Test-BostanRecognizedStartupDiagnostic $nativeFailure.startup)) { return $false }
      if ($failureProperties.Count -ne $failureFields.Count -and $failureProperties.Count -ne $detailedFailureFields.Count) { return $false }
      $hasDetailedFailure = $failureProperties -ccontains 'failureStage' -or
        $failureProperties -ccontains 'failureType' -or $failureProperties -ccontains 'nativeErrorCode'
      if ($hasDetailedFailure -and $failureProperties.Count -ne $detailedFailureFields.Count) { return $false }
      $allowedFailureProperties = if ($hasDetailedFailure) { $detailedFailureFields } else { $failureFields }
      foreach ($field in $failureProperties) { if ($allowedFailureProperties -cnotcontains [string]$field) { return $false } }
      $failureCodes = @(
        'native_permission_declined','native_provider_terminal_failed','native_provider_approval_required',
        'native_provider_usage_limit','native_session_cleanup_quarantined','native_adopted_runner_authentication_timeout',
        'runner_remote_provider_artifact_incompatible','runner_remote_provider_verification_unavailable',
        'provider_process_exited','provider_stdout_closed','provider_process_output_closed','provider_process_status_failed',
        'provider_initialize_timeout','provider_initialize_protocol_error','provider_request_timeout',
        'provider_request_protocol_error','provider_frame_too_large','provider_transport_failed',
        'native_runner_process_exited','planning_mode_unsupported','native_event_replay_conflict',
        'native_provider_runtime_missing','native_provider_model_rejected','native_current_wake_comments_unread',
        'native_current_wake_comments_changed_after_read','native_session_interrupted'
      )
      if ($null -ne $nativeFailure.sourceFailureCode -and
        ($nativeFailure.sourceFailureCode -isnot [string] -or $failureCodes -cnotcontains $nativeFailure.sourceFailureCode)) { return $false }
      if ($null -ne $nativeFailure.recoveryMode -and
        ($nativeFailure.recoveryMode -isnot [string] -or $nativeFailure.recoveryMode -cnotin @('bootstrap_retry','exact_checkpoint_resume','ambiguous_state'))) { return $false }
      foreach ($field in @('providerSessionEstablished','providerEventsExist','checkpointExists')) {
        if ($null -ne $nativeFailure.$field -and $nativeFailure.$field -isnot [bool]) { return $false }
      }
      if ($null -ne $nativeFailure.safeSignal -and
        ($nativeFailure.safeSignal -isnot [string] -or $allowedSignals -cnotcontains $nativeFailure.safeSignal)) { return $false }
      if ($hasDetailedFailure) {
        $allowedFailureStages = @(
          'attachment_prompt','attachment_prompt_validation','attachment_scope','attachment_staging',
          'controller_identity','coordinator_claim','native_session_execute','provider_setup',
          'remote_session_recovery','result_finalize','runner_backend_setup','runner_environment',
          'runtime_admission','warm_session_retirement','warm_session_wait','wake_context','workspace_validation'
        )
        $allowedFailureTypes = @(
          'AbortError','Error','FetchError','NativeCancellationPendingRecoveryError',
          'NativeControllerDetachedForRestartError','NativePermissionDeclinedError','NativeProviderTerminalFailure',
          'NativeResultPendingFinalizationError','NativeSessionCleanupQuarantinedError',
          'NativeSessionProtocolIntegrityError','PostgresError','RangeError','ReferenceError',
          'RemoteRunnerRecoveryError','SyntaxError','TypeError','unknown'
        )
        $allowedNativeErrorCodes = @(
          '08001','08006','22P02','23502','23503','23505','23514','40001','40P01','57014',
          'EACCES','EADDRINUSE','ECONNREFUSED','ECONNRESET','EPIPE','ENOENT','ERR_SOCKET_CLOSED','ETIMEDOUT'
        )
        if ($null -ne $nativeFailure.failureStage -and
          ($nativeFailure.failureStage -isnot [string] -or $allowedFailureStages -cnotcontains $nativeFailure.failureStage)) { return $false }
        if ($null -ne $nativeFailure.failureType -and
          ($nativeFailure.failureType -isnot [string] -or $allowedFailureTypes -cnotcontains $nativeFailure.failureType)) { return $false }
        if ($null -ne $nativeFailure.nativeErrorCode -and
          ($nativeFailure.nativeErrorCode -isnot [string] -or $allowedNativeErrorCodes -cnotcontains $nativeFailure.nativeErrorCode)) { return $false }
      }
    }

    $logFields = @('available','bytes','safeSignal','jsonLines','errorRecords','recordsWithErrorField','recordsWithCodeField')
    if ($record.log -is [System.Array]) { return $false }
    $logProperties = @($record.log.PSObject.Properties.Name)
    if ($logProperties.Count -eq 3) {
      $minimalLogFields = @('available','bytes','safeSignal')
      foreach ($field in $logProperties) { if ($minimalLogFields -cnotcontains [string]$field) { return $false } }
      if ($record.log.available -isnot [bool] -or $record.log.available -or
        (($record.log.bytes -isnot [int]) -and ($record.log.bytes -isnot [long])) -or
        $record.log.bytes -ne 0 -or $null -ne $record.log.safeSignal) { return $false }
      $record.log | Add-Member -NotePropertyName jsonLines -NotePropertyValue 0 -Force
      $record.log | Add-Member -NotePropertyName errorRecords -NotePropertyValue 0 -Force
      $record.log | Add-Member -NotePropertyName recordsWithErrorField -NotePropertyValue 0 -Force
      $record.log | Add-Member -NotePropertyName recordsWithCodeField -NotePropertyValue 0 -Force
      $logProperties = @($record.log.PSObject.Properties.Name)
    }
    if ($logProperties.Count -ne $logFields.Count) { return $false }
    foreach ($field in $logProperties) { if ($logFields -cnotcontains [string]$field) { return $false } }
    if ($record.log.available -isnot [bool]) { return $false }
    if ((($record.log.bytes -isnot [int]) -and ($record.log.bytes -isnot [long])) -or $record.log.bytes -lt 0 -or $record.log.bytes -gt 262144) { return $false }
    if ($null -ne $record.log.safeSignal -and ($record.log.safeSignal -isnot [string] -or $allowedSignals -cnotcontains $record.log.safeSignal)) { return $false }
    foreach ($field in @('jsonLines','errorRecords','recordsWithErrorField','recordsWithCodeField')) {
      $value = $record.log.$field
      if ((($value -isnot [int]) -and ($value -isnot [long])) -or $value -lt 0 -or $value -gt 200) { return $false }
    }

    $safeRecord = [ordered]@{
      status = [string]$record.status
      errorCode = $record.errorCode
      executionStage = $record.executionStage
    }
    if ($actual -ccontains 'safeSignal') { $safeRecord['safeSignal'] = $record.safeSignal }
    if ($actual -ccontains 'failureClass') { $safeRecord['failureClass'] = $record.failureClass }
    $safeNativeFailure = $null
    if ($null -ne $nativeFailure) {
      $safeNativeFailure = [ordered]@{
        sourceFailureCode = $nativeFailure.sourceFailureCode
        recoveryMode = $nativeFailure.recoveryMode
        providerSessionEstablished = $nativeFailure.providerSessionEstablished
        providerEventsExist = $nativeFailure.providerEventsExist
        checkpointExists = $nativeFailure.checkpointExists
        safeSignal = $nativeFailure.safeSignal
      }
      if ($hasDetailedFailure) {
        $safeNativeFailure['failureStage'] = $nativeFailure.failureStage
        $safeNativeFailure['failureType'] = $nativeFailure.failureType
        $safeNativeFailure['nativeErrorCode'] = $nativeFailure.nativeErrorCode
      }
      if ($hasStartup) { $safeNativeFailure['startup'] = $nativeFailure.startup }
    }
    $safeRecord['events'] = [ordered]@{
      available = [bool]$record.events.available
      harnessReady = [int]$record.events.harnessReady
      sessionStarted = [int]$record.events.sessionStarted
      sessionResumed = [int]$record.events.sessionResumed
      turnStarted = [int]$record.events.turnStarted
      turnCompleted = [int]$record.events.turnCompleted
      turnFailed = [int]$record.events.turnFailed
      turnCancelled = [int]$record.events.turnCancelled
      turnInterrupted = [int]$record.events.turnInterrupted
      providerEvents = [int]$record.events.providerEvents
      providerRpcResults = [int]$record.events.providerRpcResults
      nativeFailure = $safeNativeFailure
    }
    $safeRecord['log'] = [ordered]@{
      available = [bool]$record.log.available
      bytes = [long]$record.log.bytes
      safeSignal = $record.log.safeSignal
      jsonLines = [int]$record.log.jsonLines
      errorRecords = [int]$record.log.errorRecords
      recordsWithErrorField = [int]$record.log.recordsWithErrorField
      recordsWithCodeField = [int]$record.log.recordsWithCodeField
    }
    return $prefix + (ConvertTo-Json -InputObject $safeRecord -Compress -Depth 8)
  } catch { return $false }
}

function Get-BostanAllowedNativeResourceDiagnostic([string]$line) {
  $prefix = 'BOSTAN_NATIVE_WINDOWS_RESOURCES_AFTER_MODEL_SETUP '
  if (-not $line.StartsWith($prefix, [StringComparison]::Ordinal)) { return $null }
  if ($line.Length -gt 512) { return $false }
  try {
    $record = ConvertFrom-Json -InputObject $line.Substring($prefix.Length) -ErrorAction Stop
    if (-not $record -or $record -is [System.Array]) { return $false }
    $fields = @('totalMemoryGiB','freeMemoryGiB','tempFreeGiB')
    $actual = @($record.PSObject.Properties.Name)
    if ($actual.Count -ne $fields.Count) { return $false }
    foreach ($field in $actual) { if ($fields -cnotcontains [string]$field) { return $false } }
    foreach ($field in $fields) {
      $value = $record.$field
      if ((($value -isnot [int]) -and ($value -isnot [long]) -and ($value -isnot [double]) -and ($value -isnot [decimal])) -or
        [double]::IsNaN([double]$value) -or [double]::IsInfinity([double]$value)) { return $false }
    }
    if ($record.totalMemoryGiB -lt 1 -or $record.totalMemoryGiB -gt 512 -or
      $record.freeMemoryGiB -lt 0 -or $record.freeMemoryGiB -gt ($record.totalMemoryGiB + 0.01) -or
      $record.tempFreeGiB -lt 0 -or $record.tempFreeGiB -gt 1000000) { return $false }
    $safeRecord = [ordered]@{
      totalMemoryGiB = [Math]::Round([double]$record.totalMemoryGiB, 2)
      freeMemoryGiB = [Math]::Round([double]$record.freeMemoryGiB, 2)
      tempFreeGiB = [Math]::Round([double]$record.tempFreeGiB, 2)
    }
    return $prefix + (ConvertTo-Json -InputObject $safeRecord -Compress -Depth 2)
  } catch { return $false }
}
