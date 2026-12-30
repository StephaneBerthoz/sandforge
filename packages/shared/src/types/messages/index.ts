/**
 * Domain-split message protocol — public entry point is `../messages.types.ts`.
 *
 * Each `<domain>.messages.ts` file owns the message interfaces for one domain.
 * This index re-exports them all and composes the two directional unions
 * ({@link WebViewToExtensionMessage} / {@link ExtensionToWebViewMessage}).
 *
 * `types/messages/coverage.test.ts` statically verifies that every
 * `type: '...'` literal declared in a domain file is a member of at least one
 * of the two unions — keep both in sync when adding a message.
 * `types/messages/emittedChannels.test.ts` additionally verifies that every
 * channel the extension actually emits is declared here.
 */

export * from './base.messages.js';
export * from './bridge.messages.js';
export * from './file.messages.js';
export * from './reports.messages.js';
export * from './org.messages.js';
export * from './seed.messages.js';
export * from './sync.messages.js';
export * from './monitor.messages.js';
export * from './compare.messages.js';
export * from './dataops.messages.js';
export * from './automation.messages.js';
export * from './autopilot.messages.js';
export * from './forge.messages.js';
export * from './ai.messages.js';
export * from './settings.messages.js';
export * from './operation.messages.js';
export * from './realtime.messages.js';
export * from './smart-action.messages.js';
export * from './frozen.messages.js';
export * from './checkpoint.messages.js';
export * from './recovery.messages.js';
export * from './maskingVerify.messages.js';
export * from './localCopies.messages.js';
export * from './maskingWaiting.messages.js';
export * from './run.messages.js';

import type {
  OrgListRequest,
  OrgConnectRequest,
  OrgDisconnectRequest,
  OrgSelectRequest,
  OrgUpdateRequest,
  OrgConnectCancelRequest,
  OrgOpenInBrowserRequest,
  OrgOpenInBrowserResponse,
  OrgCliStatusRequest,
  OrgCliStatusResponse,
  OrgCliOrgsMessage,
  OrgAssignRightRequest,
  OrgAssignRightResponse,
  OrgListResponse,
  OrgStatusChanged,
  OrgSelected,
  OrgErrorResponse,
  OrgDeviceCodeMessage,
} from './org.messages.js';
import type {
  RunReactionErrorResponse,
  RunReactionRequest,
  RunReactionResponse,
} from './run.messages.js';
import type {
  BridgeErrorMessage,
  BridgeProtocolMismatchMessage,
  BridgeReloadBannerMessage,
  PanelVisibilityMessage,
  PanelRouteMessage,
  PanelReloadRequest,
  NavigationIntentMessage,
  WorkbenchReloadRequest,
  WorkbenchOpenSettingRequest,
  WorkbenchOpenLogRequest,
  ErrorBoundaryReport,
} from './bridge.messages.js';
import type { FileSaveRequest, FileSaveResponse } from './file.messages.js';
import type {
  ReportsListRequest,
  ReportsListResponse,
  ReportsAuditRequest,
  ReportsAuditResponse,
  ReportsLineageRequest,
  ReportsLineageResponse,
  ReportsInventoryRequest,
  ReportsInventoryRecountRequest,
  ReportsInventoryResponse,
  ReportsErrorMessage,
} from './reports.messages.js';
import type {
  SeedExecuteRequest,
  SeedRemovalInfoRequest,
  SeedRemovalListRequest,
  SeedRemoveRequest,
  SeedRemoveSweepRequest,
  SeedRemoveAutomationRequest,
  SeedRemovalInfoResponse,
  SeedRemovalListResponse,
  SeedRemoveResponse,
  SeedRemoveErrorResponse,
  SeedRemoveSweepResponse,
  SeedRemoveSweepErrorResponse,
  SeedRemoveAutomationResponse,
  SeedRemoveAutomationErrorResponse,
  SeedOpenRecordRequest,
  SeedOpenRecordResponse,
  SeedOpenRecordErrorResponse,
  SeedVerifyRequest,
  SeedVerifyResponse,
  SeedVerifyErrorResponse,
  SeedAutomationRequest,
  SeedAutomationResponse,
  SeedAutomationErrorResponse,
  SeedDescribeGlobalRequest,
  SeedOwnObjectsRequest,
  SeedDescribeObjectRequest,
  SeedTemplateSaveRequest,
  SeedTemplateLoadRequest,
  SeedTemplateListRequest,
  SeedTemplateDeleteRequest,
  SeedTemplateSaveResponse,
  SeedTemplateLoadResponse,
  SeedTemplateListResponse,
  SeedTemplateDeleteResponse,
  SeedTemplateImportRequest,
  SeedTemplateImportResponse,
  SeedCsvExecuteRequest,
  SeedCsvValidateRequest,
  SeedCsvValidateResponse,
  SeedCsvExecuteResponse,
  SeedCsvErrorResponse,
  SeedCloneExecuteRequest,
  SeedClonePreviewRequest,
  SeedCloneDescribeSourceRequest,
  SeedClonePreviewResponse,
  SeedCloneDescribeSourceResponse,
  SeedCloneExecuteResponse,
  SeedCloneErrorResponse,
  SeedListPersonasRequest,
  SeedCreatePersonaRequest,
  SeedListPersonasResponse,
  SeedCreatePersonaResponse,
  SeedExecuteResponse,
  SeedDescribeGlobalResponse,
  SeedOwnObjectsResponse,
  SeedDescribeObjectResponse,
  SeedErrorResponse,
  SeedScenarioPacksRequest,
  SeedScenarioPacksResponse,
  SeedScenarioPrepareRequest,
  SeedScenarioPrepareResponse,
  SeedScenarioExecuteRequest,
  SeedScenarioAgentsRequest,
  SeedScenarioAgentsResponse,
  SeedScenarioSaveRequest,
  SeedScenarioSaveResponse,
  SeedScenarioTestFileRequest,
  SeedScenarioTestFileResponse,
} from './seed.messages.js';
import type {
  SyncExecuteRequest,
  SyncSimulateRequest,
  SyncSimulateResponse,
  SyncWriteOrderRequest,
  SyncWriteOrderResponse,
  SyncEarlierCopiesRequest,
  SyncEarlierCopiesResponse,
  SyncVerifyRequest,
  SyncVerifyResponse,
  SyncVerifyErrorResponse,
  SyncPauseRequest,
  SyncPauseResponse,
  SyncResumeRequest,
  SyncResumeResponse,
  SyncDescribeGlobalRequest,
  SyncDescribeFieldsRequest,
  SyncExecuteResponse,
  SyncDescribeGlobalResponse,
  SyncDescribeFieldsResponse,
  SyncErrorResponse,
  SyncConfigSaveRequest,
  SyncConfigLoadRequest,
  SyncConfigListRequest,
  SyncConfigDeleteRequest,
  SyncConfigResetDeltaRequest,
  SyncConfigSaveResponse,
  SyncConfigLoadResponse,
  SyncConfigListResponse,
  SyncConfigDeleteResponse,
  SyncConfigResetDeltaResponse,
  SyncHistoryListRequest,
  SyncHistoryDetailRequest,
  SyncHistoryRerunRequest,
  SyncHistoryExportRequest,
  SyncHistoryListResponse,
  SyncHistoryDetailResponse,
  SyncHistoryExportResponse,
  SyncHistoryErrorResponse,
  SyncRemovalInfoRequest,
  SyncRemovalInfoResponse,
  SyncRemovalListRequest,
  SyncRemovalListResponse,
  SyncRemoveRequest,
  SyncRemoveResponse,
  SyncRemoveErrorResponse,
  SyncRemoveSweepRequest,
  SyncRemoveSweepResponse,
  SyncRemoveSweepErrorResponse,
  SyncRemoveAutomationRequest,
  SyncRemoveAutomationResponse,
  SyncRemoveAutomationErrorResponse,
  SyncRemoveMaskingsRequest,
  SyncRemoveMaskingsResponse,
  SyncRemoveMaskingsErrorResponse,
  SyncScheduleListRequest,
  SyncScheduleUpsertRequest,
  SyncScheduleToggleRequest,
  SyncScheduleDeleteRequest,
  SyncScheduleListResponse,
  SyncScheduleUpsertResponse,
  SyncScheduleToggleResponse,
  SyncScheduleDeleteResponse,
  SyncScheduleErrorResponse,
} from './sync.messages.js';
import type {
  MonitorRefreshRequest,
  MonitorDataMessage,
  MonitorErrorResponse,
  MonitorOpenApexJobsRequest,
  MonitorOpenApexJobsResponse,
  MonitorAlertsRequest,
  MonitorAlertsResultMessage,
  MonitorAlertAcknowledgeRequest,
  MonitorAlertAcknowledgeResponse,
  MonitorAlertDismissRequest,
  MonitorAlertDismissResponse,
  LiveOperationsRequest,
  LiveOperationsResponse,
  LiveOperationsChanged,
  MonitorStorageRequest,
  MonitorStorageResponse,
  MonitorDeploymentsRequest,
  MonitorDeploymentsResponse,
  MonitorApiUsageRequest,
  MonitorApiUsageResponse,
  MonitorErrorLogsRequest,
  MonitorErrorLogsResponse,
  MonitorSandboxRefreshRequest,
  MonitorSandboxRefreshResponse,
} from './monitor.messages.js';
import type {
  CompareExecuteRequest,
  CompareExecuteResponse,
  ComparePermissionsResponse,
  CompareSnapshotsResponse,
  CompareDriftResponse,
  CompareDataResponse,
  CompareValidateDeploymentResponse,
  CompareDeployResponse,
  CompareErrorResponse,
} from './compare.messages.js';
import type {
  ComparePermissionsRequest,
  CompareSnapshotsRequest,
  CompareDriftRequest,
  CompareDataRequest,
  CompareValidateDeploymentRequest,
  CompareDeployRequest,
} from './compare.messages.js';
import type {
  BackupExecuteRequest,
  BackupListRequest,
  BackupListResult,
  BackupObjectsRequest,
  BackupObjectsResponse,
  BackupExportRequest,
  BackupExportResult,
  BackupDeleteRequest,
  BackupDeleteResult,
  AnonymizationTemplatesRequest,
  AnonymizationTemplatesResponse,
  AnonymizationTemplateSaveRequest,
  AnonymizationTemplateSaveResponse,
  AnonymizationTemplateDeleteRequest,
  AnonymizationTemplateDeleteResponse,
  AnonymizationTemplateImportRequest,
  AnonymizationTemplateImportResponse,
  DataOpsAnonymizeGapsRequest,
  DataOpsAnonymizeGapsResponse,
  DataOpsAnonymizeCoverageRequest,
  DataOpsAnonymizeCoverageResponse,
  DataOpsAnonymizePreviewRequest,
  DataOpsAnonymizePreviewResponse,
  PIIScanRequest,
  PIIScanResponse,
  DataOpsRollbackRequest,
  DataOpsAnonymizeRequest,
  DataOpsAutomationRequest,
  DataOpsAutomationResponse,
  DataOpsBackupResponse,
  DataOpsRollbackResponse,
  DataOpsAnonymizeResponse,
  DataOpsPiiInventoryRequest,
  DataOpsPiiInventoryResponse,
  DataOpsSubjectSearchRequest,
  DataOpsSubjectSearchResponse,
  DataOpsSubjectExportRequest,
  DataOpsSubjectExportResponse,
  DataOpsSubjectEraseRequest,
  DataOpsSubjectEraseResponse,
  DataOpsSubjectLogRequest,
  DataOpsSubjectLogResponse,
  DataOpsCleanupScanRequest,
  DataOpsCleanupScanResponse,
  DataOpsCleanupExportRequest,
  DataOpsCleanupExportResponse,
  DataOpsCleanupDeleteRequest,
  DataOpsCleanupDeleteResponse,
  DataOpsEmptyScopeMessage,
  DataOpsEmptyScopeResponse,
  DataOpsEmptyPreviewRequest,
  DataOpsEmptyPreviewResponse,
  DataOpsEmptyRunRequest,
  DataOpsEmptyRunResponse,
  DataOpsEmptyCancelRequest,
  DataOpsEmptyCancelResponse,
  DataOpsEmptyUndoRequest,
  DataOpsEmptyUndoResponse,
  DataOpsEmptyUndoPreviewRequest,
  DataOpsEmptyUndoPreviewResponse,
  DataOpsErrorResponse,
} from './dataops.messages.js';
import type {
  DataOpsAnonymizeVerifyRequest,
  DataOpsAnonymizeVerifyResponse,
  DataOpsAnonymizeVerifyExportRequest,
  DataOpsAnonymizeVerifyExportResponse,
  DataOpsAnonymizeVerifyOpenRequest,
  DataOpsAnonymizeVerifyOpenResponse,
} from './maskingVerify.messages.js';
import type { DataOpsCopiesRequest, DataOpsCopiesResponse } from './localCopies.messages.js';
import type {
  DataOpsMaskingsWaitingRequest,
  DataOpsMaskingsWaitingResponse,
} from './maskingWaiting.messages.js';
import type {
  PipelineRunResponse,
  PipelineStepUpdate,
  PipelineErrorResponse,
  PipelineTemplatesRequest,
  PipelineTemplatesResponse,
  PipelineExecuteRequest,
  PipelineListRequest,
  PipelineListResponse,
  PipelineHistoryRequest,
  PipelineHistoryResponse,
  PipelineSaveRequest,
  PipelineSaveResponse,
  PipelineDeleteRequest,
  PipelineDeleteResponse,
  PipelineApprovalAnswerRequest,
  PipelineSyncConfigsRequest,
  PipelineSyncConfigsResponse,
  PipelineSeedTemplatesRequest,
  PipelineSeedTemplatesResponse,
  PipelineMaskingTemplatesRequest,
  PipelineMaskingTemplatesResponse,
  PipelineRewindStepsRequest,
  PipelineRewindStepsResponse,
  PipelineRewindGrantRequest,
  PipelineRewindGrantResponse,
  PipelineRewindRevokeRequest,
  PipelineRewindRevokeResponse,
  PipelineExportRequest,
  PipelineExportResponse,
  MigrationPickFileRequest,
  MigrationPickFileResponse,
  MigrationImportSfdmuRequest,
  MigrationImportSfdmuResponse,
  MigrationSaveSyncConfigRequest,
  MigrationSaveSyncConfigResponse,
  MigrationErrorResponse,
  MarketplaceListRequest,
  MarketplaceListResponse,
  MarketplaceInstallRequest,
  MarketplaceInstallResponse,
} from './automation.messages.js';
import type {
  AutopilotListObjectsRequest,
  AutopilotCountObjectsRequest,
  AutopilotObjectsListed,
  AutopilotObjectsCounted,
  AutopilotScanSchemaRequest,
  AutopilotGeneratePlanRequest,
  AutopilotFitPlanRequest,
  AutopilotFitUndoRequest,
  AutopilotExecuteRequest,
  AutopilotPauseRequest,
  AutopilotResumeRequest,
  AutopilotSkipNodeRequest,
  AutopilotSchemaResult,
  AutopilotPlanReady,
  AutopilotNodeProgress,
  AutopilotCompleted,
  AutopilotComplianceReportReady,
  AutopilotErrorResponse,
  AutopilotPauseResponse,
  AutopilotResumeResponse,
} from './autopilot.messages.js';
import type {
  ForgePreviewRequest,
  ForgeDiscoverRequest,
  ForgeExecuteRequest,
  ForgePauseRequest,
  ForgeResumeRequest,
  ForgeAbortRequest,
  ForgeTemplatesListRequest,
  ForgeTemplatesSaveRequest,
  ForgeTemplatesDeleteRequest,
  ForgeHistoryListRequest,
  ForgeUndoRequest,
  ForgeResumeRunRequest,
  ForgeOpenRecordRequest,
  ForgeVerifyRequest,
  ForgeVerifyMaskingRequest,
  ForgeExportIdsRequest,
  ForgeRecordAsApexRequest,
  ForgePlanRequest,
  ForgeClassificationRequest,
  ForgeTextsLikeNamesRequest,
  ForgeComplianceRequest,
  ForgeMetadataDiffRequest,
  ForgeRehearseRequest,
  ForgeAutomationRequest,
  ForgeUndoAutomationRequest,
  ForgeUndoBesideRequest,
  ForgeUndoSweepRequest,
  ForgeGapsRequest,
  ForgeUsersRequest,
  ForgeTargetRecordsRequest,
  ForgeSampleBudgetRequest,
  ForgePreviewRootsRequest,
  ForgePreviewResponse,
  ForgePreviewErrorMessage,
  ForgeDiscoverResponse,
  ForgeDiscoverProgressMessage,
  ForgeDiscoverErrorMessage,
  ForgeAbortErrorMessage,
  ForgeExecuteResponse,
  ForgePauseResponse,
  ForgeResumeResponse,
  ForgeProgressMessage,
  ForgeExecuteErrorMessage,
  ForgeTemplatesListResponse,
  ForgeTemplatesSaveResponse,
  ForgeTemplatesSaveErrorMessage,
  ForgeTemplatesDeleteResponse,
  ForgeTemplatesDeleteErrorMessage,
  ForgeHistoryListResponse,
  ForgeUndoResponse,
  ForgeUndoErrorMessage,
  ForgeOpenRecordResponse,
  ForgeOpenRecordErrorMessage,
  ForgeVerifyResponse,
  ForgeVerifyErrorMessage,
  ForgeVerifyMaskingResponse,
  ForgeVerifyMaskingErrorMessage,
  ForgeExportIdsResponse,
  ForgeExportIdsErrorMessage,
  ForgeRecordAsApexResponse,
  ForgeRecordAsApexErrorMessage,
  ForgePlanResponse,
  ForgePlanErrorMessage,
  ForgeClassificationResponse,
  ForgeClassificationErrorMessage,
  ForgeTextsLikeNamesResponse,
  ForgeTextsLikeNamesErrorMessage,
  ForgeComplianceResponse,
  ForgeComplianceErrorMessage,
  ForgeMetadataDiffResponse,
  ForgeMetadataDiffErrorMessage,
  ForgeRehearseProgressMessage,
  ForgeRehearseResponse,
  ForgeRehearseErrorMessage,
  ForgeAutomationResponse,
  ForgeAutomationErrorMessage,
  ForgeUndoAutomationResponse,
  ForgeUndoAutomationErrorMessage,
  ForgeUndoBesideResponse,
  ForgeUndoBesideErrorMessage,
  ForgeUndoSweepResponse,
  ForgeUndoSweepErrorMessage,
  ForgeGapsResponse,
  ForgeGapsErrorMessage,
  ForgeUsersResponse,
  ForgeUsersErrorMessage,
  ForgeTargetRecordsResponse,
  ForgeTargetRecordsErrorMessage,
  ForgeSampleBudgetResponse,
  ForgeSampleBudgetErrorMessage,
  ForgeSamplingProgressMessage,
  ForgeCallsAwaitedMessage,
  ForgePreviewRootsResponse,
  ForgePreviewRootsErrorMessage,
} from './forge.messages.js';
import type {
  AIChatRequest,
  AIConversationCreateRequest,
  AIConversationLoadRequest,
  AIConversationDeleteRequest,
  AIConversationDeleteAllRequest,
  AISettingsRequest,
  AIRemoveKeyRequest,
  AIConversationListRequest,
  AIStatusRequest,
  AISaveKeyRequest,
  AIChatResponse,
  AIChatCancelRequest,
  AIToolCancelRequest,
  AIConversationCreatedResponse,
  AIConversationLoadedResponse,
  AIConversationDeletedResponse,
  AIConversationDeletedAllResponse,
  AISettingsResponse,
  AIRemoveKeyResponse,
  AIConversationListResponse,
  AIErrorResponse,
  AIStatusResponse,
  AISaveKeyResponse,
  AIForgePlanRequest,
  AIForgePlanResponse,
  AIAnomalyScanRequest,
  AIAnomalyScanResponse,
  AIGeneratePipelineRequest,
  AIGeneratePipelineResponse,
  AIScenarioDraftRequest,
  AIScenarioDraftResponse,
  AIProviderStatusMessage,
  AIBudgetStateMessage,
} from './ai.messages.js';
import type {
  SettingsGetRequest,
  SettingsUpdateRequest,
  SettingsResponse,
  AnonymizationModeAskRequest,
  AnonymizationModeAskResponse,
  I18nLocaleRequest,
  I18nLocaleResponse,
  NotificationMessage,
  OnboardingShowMessage,
  WhatsNewShowMessage,
  TelemetryStatusRequest,
  TelemetryStatusResponse,
  TelemetryToggleRequest,
  TelemetryToggleResponse,
  ReportContextRequest,
  ReportContextResponse,
  ReviewOfferClaimRequest,
  ReviewOfferClaimResponse,
  ConfigExportRequest,
  ConfigExportResponse,
  ConfigImportRequest,
  ConfigImportResponse,
  ConfigCategoriesRequest,
  ConfigCategoriesResponse,
  ConfigEnvFilesRequest,
  ConfigEnvFilesResponse,
  ConfigValidateRequest,
  ConfigValidateResponse,
  StateSyncMessage,
  SettingsErrorResponse,
  ConfigErrorResponse,
  EasterEggShowMessage,
} from './settings.messages.js';
import type {
  OperationStarted,
  OperationProgress,
  OperationCompleted,
  OperationFailed,
  GrappeStarted,
  GrappePartitionProgress,
  GrappeCompleted,
  ExecutionRetryStatusMessage,
  ExecutionAbortRequest,
  ExecutionAbortResponse,
  ExecutionErrorResponse,
} from './operation.messages.js';
import type {
  RealTimeStartRequest,
  RealTimeStopRequest,
  RealTimeStatusRequest,
  RealTimeMetricsRequest,
  RealTimeObjectsRequest,
  RealTimeResolveConflictRequest,
  RealTimeResolveConflictsRequest,
  RealTimeStartedResponse,
  RealTimeStoppedResponse,
  RealTimeCDCEventMessage,
  RealTimeEventsBatchMessage,
  RealTimeOutcomesMessage,
  RealTimeStatusResponse,
  RealTimeMetricsResponse,
  RealTimeObjectsResponse,
  RealTimeErrorResponse,
  RealTimeConflictDetected,
  RealTimeConflictResolvedResponse,
} from './realtime.messages.js';
import type {
  SmartActionAnalyzeRequest,
  SmartActionAnalyzeResponse,
  SmartActionErrorResponse,
  QuickSyncSuggestObjectsRequest,
  QuickSyncDetectRelationshipsRequest,
  QuickSyncPreviewRequest,
  QuickSyncExecuteRequest,
  QuickSyncSuggestObjectsResponse,
  QuickSyncDetectRelationshipsResponse,
  QuickSyncPreviewResponse,
  QuickSyncExecuteResponse,
  QuickSyncErrorResponse,
} from './smart-action.messages.js';
import type {
  FrozenConfigGetRequest,
  FrozenConfigSaveRequest,
  FrozenConfigExportRequest,
  FrozenConfigImportRequest,
  FrozenAsCodeRequest,
  FrozenSelectRequest,
  FrozenExtractRequest,
  FrozenLoadRequest,
  FrozenLoadPreviewRequest,
  FrozenVerifyRequest,
  FrozenRemoveRequest,
  FrozenRemoveSweepRequest,
  FrozenRemoveAcceptCallRequest,
  FrozenRemoveAutomationRequest,
  FrozenRemovePreviewRequest,
  FrozenStatusRequest,
  FrozenRulesClearRequest,
  FrozenRulesDraftRequest,
  FrozenRulesApproveRequest,
  FrozenRulesCreateRequest,
  FrozenConfigGetResponse,
  FrozenConfigSaveResponse,
  FrozenConfigExportResponse,
  FrozenConfigImportResponse,
  FrozenAsCodeResponse,
  FrozenSelectResponse,
  FrozenSelectProgressMessage,
  FrozenExtractResponse,
  FrozenControlResultMessage,
  FrozenLoadResponse,
  FrozenLoadProgressMessage,
  FrozenLoadPreviewResponse,
  FrozenVerifyResultMessage,
  FrozenRemoveResponse,
  FrozenRemoveSweepResponse,
  FrozenRemoveAcceptCallResponse,
  FrozenRemoveAutomationResponse,
  FrozenRemovePreviewResponse,
  FrozenStatusResponse,
  FrozenRulesClearResponse,
  FrozenRulesDraftResponse,
  FrozenRulesApproveResponse,
  FrozenRulesCreateResponse,
  FrozenConfigSaveErrorMessage,
  FrozenConfigImportErrorMessage,
  FrozenAsCodeErrorMessage,
  FrozenSelectErrorMessage,
  FrozenExtractErrorMessage,
  FrozenLoadErrorMessage,
  FrozenLoadPreviewErrorMessage,
  FrozenVerifyErrorMessage,
  FrozenRemoveErrorMessage,
  FrozenRemoveSweepErrorMessage,
  FrozenRemoveAcceptCallErrorMessage,
  FrozenRemoveAutomationErrorMessage,
  FrozenRemovePreviewErrorMessage,
  FrozenRulesClearErrorMessage,
  FrozenRulesDraftErrorMessage,
  FrozenRulesApproveErrorMessage,
  FrozenRulesCreateErrorMessage,
} from './frozen.messages.js';

import type {
  CheckpointListRequest,
  CheckpointScopeRequest,
  CheckpointTakeRequest,
  CheckpointPreviewRequest,
  CheckpointRewindRequest,
  CheckpointUndoRequest,
  CheckpointDeleteRequest,
  CheckpointKeepRequest,
  CheckpointRenameRequest,
  CheckpointIgnoreFieldsRequest,
  CheckpointListResponse,
  CheckpointScopeResponse,
  CheckpointTakeResponse,
  CheckpointPreviewResponse,
  CheckpointRewindResponse,
  CheckpointUndoResponse,
  CheckpointDeleteResponse,
  CheckpointKeepResponse,
  CheckpointRenameResponse,
  CheckpointIgnoreFieldsResponse,
  CheckpointRewindsRequest,
  CheckpointRewindsResponse,
  CheckpointPlanSelectionRequest,
  CheckpointPlanSelectionResponse,
  CheckpointExportRequest,
  CheckpointExportResponse,
  CheckpointImportReadRequest,
  CheckpointImportReadResponse,
  CheckpointImportRequest,
  CheckpointImportResponse,
  CheckpointErrorResponse,
} from './checkpoint.messages.js';
import type {
  RecoveryStatusRequest,
  RecoveryUsersListRequest,
  RecoveryUsersPlanRequest,
  RecoveryUsersApplyRequest,
  RecoveryUsersCancelRequest,
  RecoveryUsersConfigSaveRequest,
  RecoveryUsersConfigExportRequest,
  RecoveryUsersConfigImportRequest,
  RecoveryAuditRequest,
  RecoveryHandoffRequest,
  RecoveryHandoffOpenRequest,
  RecoveryAckRequest,
  RecoveryStatusResponse,
  RecoveryUsersListResponse,
  RecoveryUsersPlanResponse,
  RecoveryUsersApplyResponse,
  RecoveryUsersProgressEvent,
  RecoveryUsersConfigSaveResponse,
  RecoveryUsersConfigExportResponse,
  RecoveryUsersConfigImportResponse,
  RecoveryAuditResponse,
  RecoveryHandoffResponse,
  RecoveryHandoffOpenResponse,
  RecoveryAckResponse,
  RecoveryErrorResponse,
} from './recovery.messages.js';

/** Message from WebView to Extension (requests) */
export type WebViewToExtensionMessage =
  // File
  | FileSaveRequest
  // Reports
  | ReportsListRequest
  | ReportsAuditRequest
  | ReportsLineageRequest
  | ReportsInventoryRequest
  | ReportsInventoryRecountRequest
  // Org
  | OrgListRequest
  | OrgConnectRequest
  | OrgDisconnectRequest
  | OrgSelectRequest
  | OrgUpdateRequest
  | OrgConnectCancelRequest
  | OrgOpenInBrowserRequest
  | OrgCliStatusRequest
  | OrgAssignRightRequest
  // Seed
  | SeedExecuteRequest
  | SeedRemovalInfoRequest
  | SeedRemovalListRequest
  | SeedRemoveRequest
  | SeedRemoveSweepRequest
  | SeedRemoveAutomationRequest
  | SeedOpenRecordRequest
  | SeedVerifyRequest
  | RunReactionRequest
  | SeedAutomationRequest
  | SeedDescribeGlobalRequest
  | SeedOwnObjectsRequest
  | SeedDescribeObjectRequest
  | SeedTemplateSaveRequest
  | SeedTemplateLoadRequest
  | SeedTemplateListRequest
  | SeedTemplateDeleteRequest
  | SeedTemplateImportRequest
  | SeedCsvExecuteRequest
  | SeedCsvValidateRequest
  | SeedCloneExecuteRequest
  | SeedClonePreviewRequest
  | SeedCloneDescribeSourceRequest
  | SeedListPersonasRequest
  | SeedCreatePersonaRequest
  | SeedScenarioPacksRequest
  | SeedScenarioPrepareRequest
  | SeedScenarioExecuteRequest
  | SeedScenarioAgentsRequest
  | SeedScenarioSaveRequest
  | SeedScenarioTestFileRequest
  // Sync
  | SyncExecuteRequest
  | SyncSimulateRequest
  | SyncWriteOrderRequest
  | SyncEarlierCopiesRequest
  | SyncVerifyRequest
  | SyncPauseRequest
  | SyncResumeRequest
  | SyncDescribeGlobalRequest
  | SyncDescribeFieldsRequest
  | SyncConfigSaveRequest
  | SyncConfigLoadRequest
  | SyncConfigListRequest
  | SyncConfigDeleteRequest
  | SyncConfigResetDeltaRequest
  | SyncHistoryListRequest
  | SyncHistoryDetailRequest
  | SyncHistoryRerunRequest
  | SyncRemovalInfoRequest
  | SyncRemovalListRequest
  | SyncRemoveRequest
  | SyncRemoveSweepRequest
  | SyncRemoveAutomationRequest
  | SyncRemoveMaskingsRequest
  | SyncHistoryExportRequest
  | SyncScheduleListRequest
  | SyncScheduleUpsertRequest
  | SyncScheduleToggleRequest
  | SyncScheduleDeleteRequest
  // Monitor
  | MonitorRefreshRequest
  | MonitorOpenApexJobsRequest
  | MonitorAlertsRequest
  | MonitorAlertAcknowledgeRequest
  | MonitorAlertDismissRequest
  | LiveOperationsRequest
  | MonitorStorageRequest
  | MonitorDeploymentsRequest
  | MonitorApiUsageRequest
  | MonitorErrorLogsRequest
  | MonitorSandboxRefreshRequest
  // Compare + DataOps
  | CompareExecuteRequest
  | ComparePermissionsRequest
  | CompareSnapshotsRequest
  | CompareDriftRequest
  | CompareDataRequest
  | CompareValidateDeploymentRequest
  | CompareDeployRequest
  | BackupExecuteRequest
  | BackupListRequest
  | BackupObjectsRequest
  | BackupExportRequest
  | BackupDeleteRequest
  | AnonymizationTemplatesRequest
  | AnonymizationTemplateSaveRequest
  | AnonymizationTemplateDeleteRequest
  | AnonymizationTemplateImportRequest
  | DataOpsAnonymizeGapsRequest
  | DataOpsAnonymizeCoverageRequest
  | DataOpsAnonymizePreviewRequest
  | PIIScanRequest
  | DataOpsRollbackRequest
  | DataOpsAnonymizeRequest
  | DataOpsAutomationRequest
  | DataOpsPiiInventoryRequest
  | DataOpsSubjectSearchRequest
  | DataOpsSubjectExportRequest
  | DataOpsSubjectEraseRequest
  | DataOpsSubjectLogRequest
  | DataOpsCleanupScanRequest
  | DataOpsCleanupExportRequest
  | DataOpsCleanupDeleteRequest
  | DataOpsEmptyScopeMessage
  | DataOpsEmptyPreviewRequest
  | DataOpsEmptyRunRequest
  | DataOpsEmptyCancelRequest
  | DataOpsEmptyUndoRequest
  | DataOpsEmptyUndoPreviewRequest
  | DataOpsAnonymizeVerifyRequest
  | DataOpsAnonymizeVerifyExportRequest
  | DataOpsAnonymizeVerifyOpenRequest
  | DataOpsCopiesRequest
  | DataOpsMaskingsWaitingRequest
  // Automation (pipeline + marketplace + migration + plugins)
  | PipelineExecuteRequest
  | PipelineListRequest
  | PipelineHistoryRequest
  | PipelineSaveRequest
  | PipelineDeleteRequest
  | PipelineTemplatesRequest
  | PipelineApprovalAnswerRequest
  | PipelineSyncConfigsRequest
  | PipelineSeedTemplatesRequest
  | PipelineMaskingTemplatesRequest
  | PipelineRewindStepsRequest
  | PipelineRewindGrantRequest
  | PipelineRewindRevokeRequest
  | PipelineExportRequest
  | MigrationPickFileRequest
  | MigrationImportSfdmuRequest
  | MigrationSaveSyncConfigRequest
  | MarketplaceListRequest
  | MarketplaceInstallRequest
  // Autopilot
  | AutopilotListObjectsRequest
  | AutopilotCountObjectsRequest
  | AutopilotScanSchemaRequest
  | AutopilotGeneratePlanRequest
  | AutopilotFitPlanRequest
  | AutopilotFitUndoRequest
  | AutopilotExecuteRequest
  | AutopilotPauseRequest
  | AutopilotResumeRequest
  | AutopilotSkipNodeRequest
  // Forge
  | ForgePreviewRequest
  | ForgeDiscoverRequest
  | ForgeExecuteRequest
  | ForgePauseRequest
  | ForgeResumeRequest
  | ForgeAbortRequest
  | ForgeTemplatesListRequest
  | ForgeTemplatesSaveRequest
  | ForgeTemplatesDeleteRequest
  | ForgeHistoryListRequest
  | ForgeUndoRequest
  | ForgeResumeRunRequest
  | ForgeOpenRecordRequest
  | ForgeVerifyRequest
  | ForgeVerifyMaskingRequest
  | ForgeExportIdsRequest
  | ForgeRecordAsApexRequest
  | ForgePlanRequest
  | ForgeClassificationRequest
  | ForgeTextsLikeNamesRequest
  | ForgeComplianceRequest
  | ForgeMetadataDiffRequest
  | ForgeRehearseRequest
  | ForgeAutomationRequest
  | ForgeUndoAutomationRequest
  | ForgeUndoBesideRequest
  | ForgeUndoSweepRequest
  | ForgeGapsRequest
  | ForgeUsersRequest
  | ForgeTargetRecordsRequest
  | ForgeSampleBudgetRequest
  | ForgePreviewRootsRequest
  // AI
  | AIChatRequest
  | AIChatCancelRequest
  | AIConversationCreateRequest
  | AIConversationLoadRequest
  | AIConversationDeleteRequest
  | AIConversationDeleteAllRequest
  | AISettingsRequest
  | AIRemoveKeyRequest
  | AIConversationListRequest
  | AIStatusRequest
  | AISaveKeyRequest
  | AIToolCancelRequest
  | AIForgePlanRequest
  | AIAnomalyScanRequest
  | AIGeneratePipelineRequest
  | AIScenarioDraftRequest
  // Settings
  | SettingsGetRequest
  | SettingsUpdateRequest
  | AnonymizationModeAskRequest
  | TelemetryStatusRequest
  | TelemetryToggleRequest
  | ReportContextRequest
  | ReviewOfferClaimRequest
  | ConfigExportRequest
  | ConfigImportRequest
  | ConfigCategoriesRequest
  | ConfigEnvFilesRequest
  | ConfigValidateRequest
  // i18n (lazy locale loading)
  | I18nLocaleRequest
  // Operation lifecycle
  | ExecutionAbortRequest
  // Bridge control
  | WorkbenchReloadRequest
  | PanelRouteMessage
  | PanelReloadRequest
  | WorkbenchOpenSettingRequest
  | WorkbenchOpenLogRequest
  | ErrorBoundaryReport
  // Realtime (CDC)
  | RealTimeStartRequest
  | RealTimeStopRequest
  | RealTimeStatusRequest
  | RealTimeMetricsRequest
  | RealTimeObjectsRequest
  | RealTimeResolveConflictRequest
  | RealTimeResolveConflictsRequest
  // Smart Action
  | SmartActionAnalyzeRequest
  // QuickSync
  | QuickSyncSuggestObjectsRequest
  | QuickSyncDetectRelationshipsRequest
  | QuickSyncPreviewRequest
  | QuickSyncExecuteRequest
  // Frozen Reference Dataset
  | FrozenConfigGetRequest
  | FrozenConfigSaveRequest
  | FrozenConfigExportRequest
  | FrozenConfigImportRequest
  | FrozenAsCodeRequest
  | FrozenSelectRequest
  | FrozenExtractRequest
  | FrozenLoadRequest
  | FrozenLoadPreviewRequest
  | FrozenVerifyRequest
  | FrozenRemoveRequest
  | FrozenRemoveSweepRequest
  | FrozenRemoveAcceptCallRequest
  | FrozenRemoveAutomationRequest
  | FrozenRemovePreviewRequest
  | FrozenStatusRequest
  | FrozenRulesClearRequest
  | FrozenRulesDraftRequest
  | FrozenRulesApproveRequest
  | FrozenRulesCreateRequest
  // Checkpoint & Rewind
  | CheckpointListRequest
  | CheckpointScopeRequest
  | CheckpointTakeRequest
  | CheckpointPreviewRequest
  | CheckpointRewindRequest
  | CheckpointUndoRequest
  | CheckpointDeleteRequest
  | CheckpointKeepRequest
  | CheckpointRenameRequest
  | CheckpointIgnoreFieldsRequest
  | CheckpointRewindsRequest
  | CheckpointPlanSelectionRequest
  | CheckpointExportRequest
  | CheckpointImportReadRequest
  | CheckpointImportRequest
  // Back into service
  | RecoveryStatusRequest
  | RecoveryUsersListRequest
  | RecoveryUsersPlanRequest
  | RecoveryUsersApplyRequest
  | RecoveryUsersCancelRequest
  | RecoveryUsersConfigSaveRequest
  | RecoveryUsersConfigExportRequest
  | RecoveryUsersConfigImportRequest
  | RecoveryAuditRequest
  | RecoveryHandoffRequest
  | RecoveryHandoffOpenRequest
  | RecoveryAckRequest;

/** Message from Extension to WebView (responses / events) */
export type ExtensionToWebViewMessage =
  // File
  | FileSaveResponse
  // Reports
  | ReportsListResponse
  | ReportsAuditResponse
  | ReportsLineageResponse
  | ReportsInventoryResponse
  | ReportsErrorMessage
  // Org
  | OrgListResponse
  | OrgStatusChanged
  | OrgSelected
  | OrgErrorResponse
  | OrgDeviceCodeMessage
  | OrgOpenInBrowserResponse
  | OrgCliStatusResponse
  | OrgCliOrgsMessage
  | OrgAssignRightResponse
  // Bridge control
  | BridgeErrorMessage
  | BridgeProtocolMismatchMessage
  | BridgeReloadBannerMessage
  | PanelVisibilityMessage
  | NavigationIntentMessage
  // Seed
  | SeedTemplateSaveResponse
  | SeedTemplateLoadResponse
  | SeedTemplateListResponse
  | SeedTemplateDeleteResponse
  | SeedTemplateImportResponse
  | SeedCsvValidateResponse
  | SeedCsvExecuteResponse
  | SeedCsvErrorResponse
  | SeedClonePreviewResponse
  | SeedCloneDescribeSourceResponse
  | SeedCloneExecuteResponse
  | SeedCloneErrorResponse
  | SeedListPersonasResponse
  | SeedCreatePersonaResponse
  | SeedExecuteResponse
  | SeedDescribeGlobalResponse
  | SeedOwnObjectsResponse
  | SeedDescribeObjectResponse
  | SeedErrorResponse
  | SeedScenarioPacksResponse
  | SeedScenarioPrepareResponse
  | SeedScenarioAgentsResponse
  | SeedScenarioSaveResponse
  | SeedScenarioTestFileResponse
  | SeedRemovalInfoResponse
  | SeedRemovalListResponse
  | SeedRemoveResponse
  | SeedRemoveErrorResponse
  | SeedRemoveSweepResponse
  | SeedRemoveSweepErrorResponse
  | SeedRemoveAutomationResponse
  | SeedRemoveAutomationErrorResponse
  | SeedVerifyResponse
  | SeedVerifyErrorResponse
  | RunReactionResponse
  | RunReactionErrorResponse
  | SeedOpenRecordResponse
  | SeedOpenRecordErrorResponse
  | SeedAutomationResponse
  | SeedAutomationErrorResponse
  // Sync
  | SyncConfigSaveResponse
  | SyncConfigLoadResponse
  | SyncConfigListResponse
  | SyncConfigDeleteResponse
  | SyncConfigResetDeltaResponse
  | SyncHistoryListResponse
  | SyncHistoryDetailResponse
  | SyncHistoryExportResponse
  | SyncHistoryErrorResponse
  | SyncRemovalInfoResponse
  | SyncRemovalListResponse
  | SyncRemoveResponse
  | SyncRemoveErrorResponse
  | SyncRemoveSweepResponse
  | SyncRemoveSweepErrorResponse
  | SyncRemoveAutomationResponse
  | SyncRemoveAutomationErrorResponse
  | SyncRemoveMaskingsResponse
  | SyncRemoveMaskingsErrorResponse
  | SyncScheduleListResponse
  | SyncScheduleUpsertResponse
  | SyncScheduleToggleResponse
  | SyncScheduleDeleteResponse
  | SyncExecuteResponse
  | SyncSimulateResponse
  | SyncWriteOrderResponse
  | SyncEarlierCopiesResponse
  | SyncVerifyResponse
  | SyncVerifyErrorResponse
  | SyncPauseResponse
  | SyncResumeResponse
  | SyncDescribeGlobalResponse
  | SyncDescribeFieldsResponse
  | SyncErrorResponse
  | SyncScheduleErrorResponse
  // Monitor
  | MonitorOpenApexJobsResponse
  | MonitorAlertsResultMessage
  | MonitorAlertAcknowledgeResponse
  | MonitorAlertDismissResponse
  | LiveOperationsResponse
  | LiveOperationsChanged
  | MonitorStorageResponse
  | MonitorDeploymentsResponse
  | MonitorApiUsageResponse
  | MonitorErrorLogsResponse
  | MonitorSandboxRefreshResponse
  | MonitorDataMessage
  | MonitorErrorResponse
  // Compare
  | CompareExecuteResponse
  | ComparePermissionsResponse
  | CompareSnapshotsResponse
  | CompareDriftResponse
  | CompareDataResponse
  | CompareValidateDeploymentResponse
  | CompareDeployResponse
  | CompareErrorResponse
  // DataOps
  | AnonymizationTemplatesResponse
  | AnonymizationTemplateSaveResponse
  | AnonymizationTemplateDeleteResponse
  | AnonymizationTemplateImportResponse
  | DataOpsAnonymizeGapsResponse
  | DataOpsAnonymizeCoverageResponse
  | DataOpsAnonymizePreviewResponse
  | PIIScanResponse
  | BackupListResult
  | BackupObjectsResponse
  | BackupExportResult
  | BackupDeleteResult
  | DataOpsBackupResponse
  | DataOpsRollbackResponse
  | DataOpsAnonymizeResponse
  | DataOpsPiiInventoryResponse
  | DataOpsSubjectSearchResponse
  | DataOpsSubjectExportResponse
  | DataOpsSubjectEraseResponse
  | DataOpsSubjectLogResponse
  | DataOpsCleanupScanResponse
  | DataOpsCleanupExportResponse
  | DataOpsCleanupDeleteResponse
  | DataOpsEmptyScopeResponse
  | DataOpsEmptyPreviewResponse
  | DataOpsEmptyRunResponse
  | DataOpsEmptyCancelResponse
  | DataOpsEmptyUndoResponse
  | DataOpsEmptyUndoPreviewResponse
  | DataOpsAnonymizeVerifyResponse
  | DataOpsAnonymizeVerifyExportResponse
  | DataOpsAnonymizeVerifyOpenResponse
  | DataOpsCopiesResponse
  | DataOpsMaskingsWaitingResponse
  | DataOpsAutomationResponse
  | DataOpsErrorResponse
  // Automation
  | PipelineTemplatesResponse
  | PipelineListResponse
  | PipelineHistoryResponse
  | PipelineSaveResponse
  | PipelineDeleteResponse
  | PipelineRunResponse
  | PipelineStepUpdate
  | PipelineErrorResponse
  | PipelineSyncConfigsResponse
  | PipelineSeedTemplatesResponse
  | PipelineMaskingTemplatesResponse
  | PipelineRewindStepsResponse
  | PipelineRewindGrantResponse
  | PipelineRewindRevokeResponse
  | PipelineExportResponse
  | MigrationPickFileResponse
  | MigrationImportSfdmuResponse
  | MigrationSaveSyncConfigResponse
  | MigrationErrorResponse
  | MarketplaceListResponse
  | MarketplaceInstallResponse
  // Autopilot
  | AutopilotObjectsListed
  | AutopilotObjectsCounted
  | AutopilotSchemaResult
  | AutopilotPlanReady
  | AutopilotNodeProgress
  | AutopilotCompleted
  | AutopilotComplianceReportReady
  | AutopilotErrorResponse
  | AutopilotPauseResponse
  | AutopilotResumeResponse
  // Forge
  | ForgePreviewResponse
  | ForgePreviewErrorMessage
  | ForgeDiscoverResponse
  | ForgeDiscoverProgressMessage
  | ForgeDiscoverErrorMessage
  | ForgeAbortErrorMessage
  | ForgeExecuteResponse
  | ForgePauseResponse
  | ForgeResumeResponse
  | ForgeProgressMessage
  | ForgeExecuteErrorMessage
  | ForgeTemplatesListResponse
  | ForgeTemplatesSaveResponse
  | ForgeTemplatesSaveErrorMessage
  | ForgeTemplatesDeleteResponse
  | ForgeTemplatesDeleteErrorMessage
  | ForgeHistoryListResponse
  | ForgeUndoResponse
  | ForgeUndoErrorMessage
  | ForgeOpenRecordResponse
  | ForgeOpenRecordErrorMessage
  | ForgeVerifyResponse
  | ForgeVerifyErrorMessage
  | ForgeVerifyMaskingResponse
  | ForgeVerifyMaskingErrorMessage
  | ForgeExportIdsResponse
  | ForgeExportIdsErrorMessage
  | ForgeRecordAsApexResponse
  | ForgeRecordAsApexErrorMessage
  | ForgePlanResponse
  | ForgePlanErrorMessage
  | ForgeClassificationResponse
  | ForgeClassificationErrorMessage
  | ForgeTextsLikeNamesResponse
  | ForgeTextsLikeNamesErrorMessage
  | ForgeComplianceResponse
  | ForgeComplianceErrorMessage
  | ForgeMetadataDiffResponse
  | ForgeMetadataDiffErrorMessage
  | ForgeRehearseProgressMessage
  | ForgeRehearseResponse
  | ForgeRehearseErrorMessage
  | ForgeAutomationResponse
  | ForgeAutomationErrorMessage
  | ForgeUndoAutomationResponse
  | ForgeUndoAutomationErrorMessage
  | ForgeUndoBesideResponse
  | ForgeUndoBesideErrorMessage
  | ForgeUndoSweepResponse
  | ForgeUndoSweepErrorMessage
  | ForgeGapsResponse
  | ForgeGapsErrorMessage
  | ForgeUsersResponse
  | ForgeUsersErrorMessage
  | ForgeTargetRecordsResponse
  | ForgeTargetRecordsErrorMessage
  | ForgeSampleBudgetResponse
  | ForgeSampleBudgetErrorMessage
  | ForgeSamplingProgressMessage
  | ForgeCallsAwaitedMessage
  | ForgePreviewRootsResponse
  | ForgePreviewRootsErrorMessage
  // AI
  | AIChatResponse
  | AIConversationCreatedResponse
  | AIConversationLoadedResponse
  | AIConversationDeletedResponse
  | AIConversationDeletedAllResponse
  | AISettingsResponse
  | AIRemoveKeyResponse
  | AIConversationListResponse
  | AIErrorResponse
  | AIStatusResponse
  | AISaveKeyResponse
  | AIForgePlanResponse
  | AIAnomalyScanResponse
  | AIGeneratePipelineResponse
  | AIScenarioDraftResponse
  | AIProviderStatusMessage
  | AIBudgetStateMessage
  // Settings
  | SettingsResponse
  | AnonymizationModeAskResponse
  | NotificationMessage
  | OnboardingShowMessage
  | WhatsNewShowMessage
  | TelemetryStatusResponse
  | TelemetryToggleResponse
  | ReportContextResponse
  | ReviewOfferClaimResponse
  | ConfigExportResponse
  | ConfigImportResponse
  | ConfigCategoriesResponse
  | ConfigEnvFilesResponse
  | ConfigValidateResponse
  | I18nLocaleResponse
  | StateSyncMessage
  | SettingsErrorResponse
  | ConfigErrorResponse
  | EasterEggShowMessage
  // Operation lifecycle
  | OperationStarted
  | OperationProgress
  | OperationCompleted
  | OperationFailed
  | GrappeStarted
  | GrappePartitionProgress
  | GrappeCompleted
  | ExecutionRetryStatusMessage
  | ExecutionAbortResponse
  | ExecutionErrorResponse
  // Realtime (CDC)
  | RealTimeStartedResponse
  | RealTimeStoppedResponse
  | RealTimeCDCEventMessage
  | RealTimeEventsBatchMessage
  | RealTimeOutcomesMessage
  | RealTimeStatusResponse
  | RealTimeMetricsResponse
  | RealTimeObjectsResponse
  | RealTimeErrorResponse
  | RealTimeConflictDetected
  | RealTimeConflictResolvedResponse
  // Smart Action
  | SmartActionAnalyzeResponse
  | SmartActionErrorResponse
  // QuickSync
  | QuickSyncSuggestObjectsResponse
  | QuickSyncDetectRelationshipsResponse
  | QuickSyncPreviewResponse
  | QuickSyncExecuteResponse
  | QuickSyncErrorResponse
  // Frozen Reference Dataset
  | FrozenConfigGetResponse
  | FrozenConfigSaveResponse
  | FrozenConfigExportResponse
  | FrozenConfigImportResponse
  | FrozenAsCodeResponse
  | FrozenSelectResponse
  | FrozenSelectProgressMessage
  | FrozenExtractResponse
  | FrozenControlResultMessage
  | FrozenLoadResponse
  | FrozenLoadProgressMessage
  | FrozenLoadPreviewResponse
  | FrozenVerifyResultMessage
  | FrozenRemoveResponse
  | FrozenRemoveSweepResponse
  | FrozenRemoveAcceptCallResponse
  | FrozenRemoveAutomationResponse
  | FrozenRemovePreviewResponse
  | FrozenStatusResponse
  | FrozenRulesClearResponse
  | FrozenRulesDraftResponse
  | FrozenRulesApproveResponse
  | FrozenRulesCreateResponse
  | FrozenConfigSaveErrorMessage
  | FrozenConfigImportErrorMessage
  | FrozenAsCodeErrorMessage
  | FrozenSelectErrorMessage
  | FrozenExtractErrorMessage
  | FrozenLoadErrorMessage
  | FrozenLoadPreviewErrorMessage
  | FrozenVerifyErrorMessage
  | FrozenRemoveErrorMessage
  | FrozenRemoveSweepErrorMessage
  | FrozenRemoveAcceptCallErrorMessage
  | FrozenRemoveAutomationErrorMessage
  | FrozenRemovePreviewErrorMessage
  | FrozenRulesClearErrorMessage
  | FrozenRulesDraftErrorMessage
  | FrozenRulesApproveErrorMessage
  | FrozenRulesCreateErrorMessage
  // Checkpoint & Rewind
  | CheckpointListResponse
  | CheckpointScopeResponse
  | CheckpointTakeResponse
  | CheckpointPreviewResponse
  | CheckpointRewindResponse
  | CheckpointUndoResponse
  | CheckpointDeleteResponse
  | CheckpointKeepResponse
  | CheckpointRenameResponse
  | CheckpointIgnoreFieldsResponse
  | CheckpointRewindsResponse
  | CheckpointPlanSelectionResponse
  | CheckpointExportResponse
  | CheckpointImportReadResponse
  | CheckpointImportResponse
  | CheckpointErrorResponse
  // Back into service
  | RecoveryStatusResponse
  | RecoveryUsersListResponse
  | RecoveryUsersPlanResponse
  | RecoveryUsersApplyResponse
  | RecoveryUsersProgressEvent
  | RecoveryUsersConfigSaveResponse
  | RecoveryUsersConfigExportResponse
  | RecoveryUsersConfigImportResponse
  | RecoveryAuditResponse
  | RecoveryHandoffResponse
  | RecoveryHandoffOpenResponse
  | RecoveryAckResponse
  | RecoveryErrorResponse;

/** Every message `type` the extension may send to the webview. */
export type ExtensionToWebViewType = ExtensionToWebViewMessage['type'];

/** The payload of each message the extension sends, under its `type`. */
type PayloadByType = {
  [M in ExtensionToWebViewMessage as M['type']]: M['payload'];
};

/**
 * The payload the webview reads under a message `type` the extension sends.
 *
 * `buildResponse` takes its payload as `PayloadOf<T>` for the literal `T` it
 * is given, so a handler whose keys drift from what the page reads fails to
 * compile instead of reaching the page with a field missing.
 */
export type PayloadOf<T extends ExtensionToWebViewType> = PayloadByType[T];
