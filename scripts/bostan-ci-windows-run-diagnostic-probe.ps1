$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'bostan-ci-windows-run-diagnostic.ps1')

$events = [ordered]@{
  available = $true; harnessReady = 1; sessionStarted = 1; sessionResumed = 0
  turnStarted = 1; turnCompleted = 0; turnFailed = 1; turnCancelled = 0
  turnInterrupted = 0; providerEvents = 3; providerRpcResults = 2
  nativeFailure = [ordered]@{
    sourceFailureCode = 'provider_process_exited'; recoveryMode = 'bootstrap_retry'
    providerSessionEstablished = $false; providerEventsExist = $false; checkpointExists = $false
    safeSignal = 'native_provider_process_exited'
  }
}
$log = [ordered]@{
  available = $true; bytes = 4096L; safeSignal = 'native_provider_timeout'
  jsonLines = 6; errorRecords = 1; recordsWithErrorField = 1; recordsWithCodeField = 1
}
$diagnostic = [ordered]@{
  status = 'failed'; errorCode = 'adapter_failed'; executionStage = 'settled'
  safeSignal = 'native_provider_timeout'; failureClass = 'database_statement_timeout'; events = $events; log = $log
}
$prefix = 'BOSTAN_PACKAGED_FIRST_AGENT_RUN_DIAGNOSTIC '
$valid = Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $diagnostic -Compress -Depth 5))
if ($valid -isnot [string] -or -not $valid.StartsWith($prefix, [StringComparison]::Ordinal)) {
  throw 'valid sanitized first-agent diagnostic was rejected'
}
$roundTrip = ConvertFrom-Json -InputObject $valid.Substring($prefix.Length)
if ($roundTrip.status -ne 'failed' -or $roundTrip.errorCode -ne 'adapter_failed' -or
  $roundTrip.executionStage -ne 'settled' -or $roundTrip.safeSignal -ne 'native_provider_timeout' -or
  $roundTrip.failureClass -ne 'database_statement_timeout' -or
  $roundTrip.events.turnFailed -ne 1 -or $roundTrip.log.errorRecords -ne 1 -or
  $roundTrip.events.nativeFailure.sourceFailureCode -ne 'provider_process_exited' -or
  $roundTrip.events.nativeFailure.recoveryMode -ne 'bootstrap_retry' -or
  $roundTrip.events.nativeFailure.safeSignal -ne 'native_provider_process_exited') {
  throw 'bounded first-agent diagnostic fields were not preserved'
}
$knownFailureCode = [ordered]@{}
foreach ($property in $diagnostic.GetEnumerator()) { $knownFailureCode[$property.Key] = $property.Value }
$knownFailureCode['failureClass'] = 'native_finalization_coordinator_missing'
$knownFailureReceipt = Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $knownFailureCode -Compress -Depth 5))
if ($knownFailureReceipt -isnot [string] -or
  (ConvertFrom-Json -InputObject $knownFailureReceipt.Substring($prefix.Length)).failureClass -ne 'native_finalization_coordinator_missing') {
  throw 'fixed native preparation failure code was not preserved'
}
if ($valid -match 'C:\\Users|password|token=|secret|private') {
  throw 'first-agent diagnostic exposed sensitive fixture text'
}

$detailed = [ordered]@{}
foreach ($property in $diagnostic.GetEnumerator()) { $detailed[$property.Key] = $property.Value }
$detailedEvents = [ordered]@{}
foreach ($property in $events.GetEnumerator()) { $detailedEvents[$property.Key] = $property.Value }
$detailedFailure = [ordered]@{}
foreach ($property in $events.nativeFailure.GetEnumerator()) { $detailedFailure[$property.Key] = $property.Value }
$detailedFailure['failureStage'] = 'runner_backend_setup'
$detailedFailure['failureType'] = 'TypeError'
$detailedFailure['nativeErrorCode'] = 'ECONNRESET'
$detailedEvents['nativeFailure'] = $detailedFailure
$detailed['events'] = $detailedEvents
$detailedReceipt = Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $detailed -Compress -Depth 6))
if ($detailedReceipt -isnot [string]) { throw 'valid detailed native failure diagnostic was rejected' }
$detailedRoundTrip = ConvertFrom-Json -InputObject $detailedReceipt.Substring($prefix.Length)
if ($detailedRoundTrip.events.nativeFailure.failureStage -ne 'runner_backend_setup' -or
  $detailedRoundTrip.events.nativeFailure.failureType -ne 'TypeError' -or
  $detailedRoundTrip.events.nativeFailure.nativeErrorCode -ne 'ECONNRESET') {
  throw 'safe detailed native failure fields were not preserved'
}

$badDetailedCases = @(
  @{ field = 'failureStage'; value = 'private_path' },
  @{ field = 'failureType'; value = 'PrivateError' },
  @{ field = 'nativeErrorCode'; value = 'E_PRIVATE' }
)
$detailedFailure['startup'] = [ordered]@{
  phases = @(
    @{ phase = 'provider_resolution'; outcome = 'completed'; elapsedMs = 15; cancelled = $false }
    @{ phase = 'provider_session_opening'; outcome = 'failed'; elapsedMs = 32; cancelled = $false;
       failureClass = 'protocol_error'; correlationId = '5abdad253b371c84' }
  )
  lastSuccessfulPhase = 'provider_resolution'
  firstFailingPhase = 'provider_session_opening'
}
$startupReceipt = Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $detailed -Compress -Depth 8))
if ($startupReceipt -isnot [string]) { throw 'valid startup phase diagnostic was rejected' }
$startupRoundTrip = (ConvertFrom-Json -InputObject $startupReceipt.Substring($prefix.Length)).events.nativeFailure.startup
if ($startupRoundTrip.phases.Count -ne 2 -or $startupRoundTrip.phases[1].elapsedMs -ne 32 -or
  $startupRoundTrip.phases[1].failureClass -ne 'protocol_error' -or $startupRoundTrip.phases[1].correlationId -ne '5abdad253b371c84' -or
  $startupRoundTrip.lastSuccessfulPhase -ne 'provider_resolution' -or $startupRoundTrip.firstFailingPhase -ne 'provider_session_opening') {
  throw 'startup phase fields were not preserved'
}
$detailedFailure.startup.phases[1]['message'] = 'private path and token'
if (Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $detailed -Compress -Depth 8))) {
  throw 'unexpected startup phase field was accepted'
}
$detailedFailure.startup.phases[1].Remove('message')
$detailedFailure.startup.phases[1]['correlationId'] = 'private-run-id'
if (Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $detailed -Compress -Depth 8))) {
  throw 'raw startup correlation ID was accepted'
}
$detailedFailure.startup.phases = @(@{
  phase = 'initial_checkpoint_persistence'; outcome = 'failed'; elapsedMs = 3600000; cancelled = $false
  failureClass = 'resource_exhaustion'; correlationId = '5abdad253b371c84'
}) * 32
$maxStartupReceipt = Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $detailed -Compress -Depth 8))
if ($maxStartupReceipt -isnot [string] -or $maxStartupReceipt.Length -le 4096 -or
  (ConvertFrom-Json -InputObject $maxStartupReceipt.Substring($prefix.Length)).events.nativeFailure.startup.phases.Count -ne 32) {
  throw 'maximum supported startup receipt did not round trip'
}
$detailedFailure.startup.phases += $detailedFailure.startup.phases[0]
if (Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $detailed -Compress -Depth 8))) {
  throw 'unbounded startup phase count was accepted'
}
$detailedFailure.Remove('startup')
foreach ($badCase in $badDetailedCases) {
  $badDetailed = [ordered]@{}
  foreach ($property in $detailed.GetEnumerator()) { $badDetailed[$property.Key] = $property.Value }
  $badDetailedEvents = [ordered]@{}
  foreach ($property in $detailedEvents.GetEnumerator()) { $badDetailedEvents[$property.Key] = $property.Value }
  $badDetailedFailure = [ordered]@{}
  foreach ($property in $detailedFailure.GetEnumerator()) { $badDetailedFailure[$property.Key] = $property.Value }
  $badDetailedFailure[$badCase.field] = $badCase.value
  $badDetailedEvents['nativeFailure'] = $badDetailedFailure
  $badDetailed['events'] = $badDetailedEvents
  if (Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $badDetailed -Compress -Depth 6))) {
    throw ('unsafe detailed native field was accepted: ' + $badCase.field)
  }
}

$partialDetailed = [ordered]@{}
foreach ($property in $detailed.GetEnumerator()) { $partialDetailed[$property.Key] = $property.Value }
$partialEvents = [ordered]@{}
foreach ($property in $detailedEvents.GetEnumerator()) { $partialEvents[$property.Key] = $property.Value }
$partialFailure = [ordered]@{}
foreach ($property in $detailedFailure.GetEnumerator()) { $partialFailure[$property.Key] = $property.Value }
$partialFailure.Remove('failureType')
$partialEvents['nativeFailure'] = $partialFailure
$partialDetailed['events'] = $partialEvents
if (Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $partialDetailed -Compress -Depth 6))) {
  throw 'partial detailed native failure shape was accepted'
}

$unavailable = [ordered]@{}
foreach ($property in $diagnostic.GetEnumerator()) { $unavailable[$property.Key] = $property.Value }
$unavailable['log'] = [ordered]@{ available = $false; bytes = 0L; safeSignal = $null }
$unavailableReceipt = Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $unavailable -Compress -Depth 5))
if ($unavailableReceipt -isnot [string]) { throw 'minimal unavailable-log diagnostic was rejected' }
$unavailableRoundTrip = ConvertFrom-Json -InputObject $unavailableReceipt.Substring($prefix.Length)
if ($unavailableRoundTrip.events.turnFailed -ne 1 -or $unavailableRoundTrip.log.available -or
  $unavailableRoundTrip.log.bytes -ne 0 -or $unavailableRoundTrip.log.jsonLines -ne 0 -or
  $unavailableRoundTrip.log.errorRecords -ne 0) {
  throw 'unavailable-log diagnostic was not normalized with zero counts'
}

$withSecret = [ordered]@{}
foreach ($property in $diagnostic.GetEnumerator()) { $withSecret[$property.Key] = $property.Value }
$withSecret['providerOutput'] = 'private token=must-not-escape'
if (Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $withSecret -Compress -Depth 5))) {
  throw 'unexpected diagnostic fields were accepted'
}

$badSignal = [ordered]@{}
foreach ($property in $diagnostic.GetEnumerator()) { $badSignal[$property.Key] = $property.Value }
$badSignal['safeSignal'] = 'provider_private_secret'
if (Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $badSignal -Compress -Depth 5))) {
  throw 'unknown safe signal was accepted'
}

$badNativeFailure = [ordered]@{}
foreach ($property in $diagnostic.GetEnumerator()) { $badNativeFailure[$property.Key] = $property.Value }
$badNativeFailure['events'] = [ordered]@{}
foreach ($property in $events.GetEnumerator()) { $badNativeFailure['events'][$property.Key] = $property.Value }
$badNativeFailure['events']['nativeFailure'] = [ordered]@{
  sourceFailureCode = 'private_provider_failure'; recoveryMode = 'bootstrap_retry'
  providerSessionEstablished = $false; providerEventsExist = $false; checkpointExists = $false
  safeSignal = 'native_provider_process_exited'
}
if (Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $badNativeFailure -Compress -Depth 6))) {
  throw 'unknown native failure source code was accepted'
}

$badStage = [ordered]@{}
foreach ($property in $diagnostic.GetEnumerator()) { $badStage[$property.Key] = $property.Value }
$badStage['executionStage'] = @('settled','private')
if (Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $badStage -Compress -Depth 5))) {
  throw 'non-scalar execution stage was accepted'
}

$badFailureClass = [ordered]@{}
foreach ($property in $diagnostic.GetEnumerator()) { $badFailureClass[$property.Key] = $property.Value }
$badFailureClass['failureClass'] = 'private error text'
if (Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $badFailureClass -Compress -Depth 5))) {
  throw 'unknown first-agent failure class was accepted'
}

$badCount = [ordered]@{}
foreach ($property in $diagnostic.GetEnumerator()) { $badCount[$property.Key] = $property.Value }
$badEvents = [ordered]@{}
foreach ($property in $events.GetEnumerator()) { $badEvents[$property.Key] = $property.Value }
$badEvents['turnFailed'] = 201
$badCount['events'] = $badEvents
if (Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + (ConvertTo-Json -InputObject $badCount -Compress -Depth 5))) {
  throw 'unbounded event count was accepted'
}

if (Get-BostanAllowedFirstAgentRunDiagnostic ($prefix + ('x' * 8200))) {
  throw 'oversized diagnostic line was accepted'
}

$resourcePrefix = 'BOSTAN_NATIVE_WINDOWS_RESOURCES_AFTER_MODEL_SETUP '
$resourceLine = $resourcePrefix + '{"totalMemoryGiB":16,"freeMemoryGiB":3.25,"tempFreeGiB":12.5}'
$resourceReceipt = Get-BostanAllowedNativeResourceDiagnostic $resourceLine
if ($resourceReceipt -isnot [string] -or -not $resourceReceipt.StartsWith($resourcePrefix, [StringComparison]::Ordinal)) {
  throw 'valid native resource receipt was rejected'
}
$resourceValues = ConvertFrom-Json -InputObject $resourceReceipt.Substring($resourcePrefix.Length)
if ($resourceValues.totalMemoryGiB -ne 16 -or $resourceValues.freeMemoryGiB -ne 3.25 -or $resourceValues.tempFreeGiB -ne 12.5) {
  throw 'native resource receipt did not preserve bounded numeric measurements'
}
if (Get-BostanAllowedNativeResourceDiagnostic ($resourcePrefix + '{"totalMemoryGiB":16,"freeMemoryGiB":3,"tempFreeGiB":12,"path":"C:\\Users\\private"}')) {
  throw 'native resource receipt accepted an unexpected field'
}

Write-Output 'BOSTAN_CI_FIRST_AGENT_RUN_DIAGNOSTIC_PROBE_PASS cases=valid,detailed_native_failure,known_native_code,unavailable_log,extra_field,unsafe_signal,unsafe_native_failure,unsafe_native_stage,unsafe_native_type,unsafe_native_error_code,partial_native_failure,non_scalar_stage,unsafe_failure_class,bounded_counts,oversized_line,resources,unsafe_resource'
