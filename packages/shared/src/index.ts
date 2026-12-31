// Barrel exports — Types
export * from './types/common.types.js';
export * from './types/org.types.js';
export * from './types/errors.types.js';
export * from './types/callFailure.types.js';
export * from './types/connectionFacts.types.js';
export * from './types/grappe.types.js';
export * from './types/seed.types.js';
export * from './types/clone.types.js';
export * from './types/sync.types.js';
export * from './types/earlierCopies.types.js';
export * from './types/syncVerification.types.js';
export * from './types/seedVerification.types.js';
export * from './types/monitor.types.js';
export * from './types/compare.types.js';
export * from './types/compareData.types.js';
export * from './types/dataops.types.js';
export * from './types/maskingTemplates.types.js';
export * from './types/dataOpsEmpty.types.js';
export * from './types/maskingHistory.types.js';
export * from './types/maskingsAhead.types.js';
export * from './types/maskingStopped.types.js';
export * from './types/restoreEnded.types.js';
export * from './types/maskingVerification.types.js';
export * from './types/tiedRecords.types.js';
export * from './types/maskingWaiting.types.js';
export * from './types/localCopies.types.js';
export * from './types/inventory.types.js';
export * from './types/automaticMasking.types.js';
export * from './types/automation.types.js';
export {
  type AutopilotNodeStatus,
  type RelationshipType,
  type AutopilotNode,
  type AutopilotEdge,
  type CycleResolutionStrategy,
  type CycleResolution,
  type GraphStats,
  type AutopilotGraph,
  type ExecutionWave,
  type ExecutionPlan,
  type AutopilotLeftOutReason,
  type AutopilotLookupLeftEmpty,
  type AutopilotPlanScope,
  type AutopilotOneLineTexts,
  type AutopilotFitMode,
  type AutopilotFitCutWithParent,
  type AutopilotFitObject,
  type AutopilotFitEmptied,
  type AutopilotFitHeldBy,
  type AutopilotFitOver,
  type AutopilotCannotFit,
  type AutopilotFitReport,
  type AutopilotPlanWriteGate,
  type AutopilotPlanSourceRequests,
  type AutopilotValidationRule,
  type AutopilotHeldBack,
  type AutopilotPlanDuplicateRules,
  type AutopilotPlanPicklists,
  type AutopilotPlanRequiredFields,
  type AutopilotRequiredField,
  type AutopilotPlanValidationRules,
  type AutopilotCurrencyPlan,
  type ExpectedPersonalData,
  type AnonymizationSummary,
  type AutopilotConfig,
  type AutopilotObjectListing,
  type AutopilotEventType,
  type AutopilotEvent,
  type AutopilotNodeProgressEvent,
  type AutopilotNodeCompletedEvent,
  type AutopilotNodeFailedEvent,
  type AutopilotRefusal,
  type AutopilotRunStatus,
  type AnonymizationOverride,
  type PIICategory,
  type PIIFieldDetection,
  type AnonymizedPersona,
  type AutopilotAnonymizationRule,
} from './types/autopilot.types.js';
export * from './types/compliance.types.js';
export * from './types/reporting.types.js';
export * from './types/messages.types.js';
export * from './types/precheck.types.js';
export * from './types/settings.types.js';
export * from './types/forge.types.js';
export * from './types/frozen.types.js';
export * from './types/quickSync.types.js';
export * from './types/execution.types.js';
export * from './types/smart-action.types.js';
export * from './types/own-objects.types.js';
export * from './types/checkpoint.types.js';
export * from './types/env.types.js';
export * from './types/scenario.types.js';
export * from './types/pipelineFile.types.js';
export * from './types/pipelineExport.types.js';

// Barrel exports — Bridge
// NOTE: PROTOCOL_VERSION + isVersionCompatible are re-exported as named exports
// (not via `export *`) so Vite's ESM interop can read them reliably when the
// dist is compiled to CommonJS. See #vite-cjs-interop in the E2E setup notes.
export { PROTOCOL_VERSION, isVersionCompatible } from './bridge/protocolVersion.js';
export type { ProtocolVersion } from './bridge/protocolVersion.js';
export * from './bridge/messageSchemas.js';

// Barrel exports — Schemas
export * from './schemas/seed-config.schema.js';
export * from './schemas/sync-config.schema.js';
export * from './schemas/unread-keys.js';
export * from './schemas/autopilot.schema.js';
export * from './schemas/forge.schema.js';
export * from './schemas/soqlRoot.schema.js';
export * from './schemas/robustness-config.schema.js';
export * from './schemas/quickSync.schema.js';
export * from './schemas/ai/index.js';
export * from './schemas/checkpoint.schema.js';
export * from './schemas/env.schema.js';
export * from './schemas/users.schema.js';
export * from './schemas/recovery.schema.js';
export * from './schemas/scenario.schema.js';
export * from './schemas/agentTestSpec.schema.js';

// Barrel exports — Constants
export * from './constants/sf-limits.js';
export * from './constants/sf-field-types.js';
export * from './constants/error-codes.js';
export * from './constants/defaults.js';
export * from './constants/ai-config.js';
export * from './constants/monitor.js';
export * from './constants/seed-templates.js';
export * from './constants/pipeline-marketplace.js';
export * from './constants/scenario-packs.js';
export * from './constants/seed-locales.js';
export * from './constants/faker-methods.js';
export * from './constants/faker-field-defaults.js';
export * from './constants/sync-templates.js';
export * from './constants/data-quality.js';
export * from './constants/metadata-deploy.js';
export { TRIGGERED_RUN_PREFIX, isTriggeredRun } from './constants/pipeline-triggers.js';
export * from './constants/data-compliance.js';
export {
  SIDEPANEL_LOCALE_NAMESPACES,
  sidepanelLocaleSubset,
} from './constants/sidepanel-locale.js';
export {
  ALLOW_DUPLICATE_RULE_HEADER,
  duplicateRuleHeaders,
  DUPLICATE_RULE_ERROR,
  isDuplicateRuleError,
  ALREADY_EXISTS_ERROR,
  isAlreadyExistsError,
} from './constants/duplicate-rules.js';
export {
  FORGE_GAP_DETAIL_KEYS,
  FORGE_GAP_DETAIL_VALUES,
  forgeGapDetailShown,
  isForgeGapDetailValue,
  type ForgeGapDetailKey,
  type ForgeGapDetailShown,
  type ForgeGapDetailWithValues,
} from './constants/forge-gap-details.js';
export {
  AUTO_ASSIGN_HEADER,
  forgeWriteHeaders,
  recordWriteHeaders,
  type ForgeWriteOptions,
} from './constants/forge-write-headers.js';
export {
  isProvisioningObject,
  isFileBodiedObject,
  isUncopyableObject,
  UNCOPYABLE_OBJECT_NAMES,
} from './constants/uncopyable-objects.js';
export {
  BYTES_PER_MB,
  FILE_COPY_DEFAULT_MAX_MB,
  FILE_COPY_CEILING_MB,
  SYNC_FILES_DEFAULT_RUN_MB,
  SYNC_FILES_MAX_RUN_MB,
  fileCopyRefusal,
  isFileContentField,
} from './constants/file-copy.js';
export { FORGE_SAMPLE_DEFAULTS } from './constants/forge-sample.js';
export { SYNC_CONFLICT_STRATEGIES } from './constants/sync-conflict-strategies.js';
export {
  PLATFORM_REQUIRED_FIELDS,
  isPlatformRequiredField,
  isInsertOnlyField,
  isRequiredLookup,
  isSettableField,
} from './constants/platform-required-fields.js';
export {
  LOCKED_PAST_DRAFT,
  STATUS_NEEDS_CHILDREN,
  type ChildrenAStatusNeeds,
  type LockedPastDraft,
  type StatusesGivenShort,
} from './constants/status-children.js';
export {
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_OBJECT,
  PRICEBOOK_ENTRY_BOOK_FIELD,
  STANDARD_PRICEBOOK_SOQL,
  isPricebookEntry,
  seedsStandardPricebook,
  splitStandardPricebookEntries,
  dedupePricebookEntries,
  keptPricebookEntries,
  PRICEBOOK_ENTRY_PRODUCT_FIELD,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
  PRICEBOOK_ENTRY_CURRENCY_FIELD,
  SELLING_MODEL_OBJECT,
  SELLING_MODEL_OPTION_OBJECT,
  type PricebookEntryKey,
  type KeptPricebookEntries,
} from './constants/standard-pricebook.js';
export {
  EXCLUSIVE_FIELD_GROUPS,
  exclusiveFieldsToDrop,
  exclusiveFieldToFill,
  isCopiedByThePlatform,
  type ExclusiveFieldGroup,
} from './constants/exclusive-fields.js';
export {
  SAVED_TEMPLATE_METHODS,
  isSavedTemplateMethod,
  TEMPLATE_FIELD_PATTERN,
  TEMPLATE_NAME_MAX_LENGTH,
  TEMPLATE_MAX_RULES,
  TEMPLATE_SETTING_MAX,
  savedRuleSettingProblem,
  savedTemplateRuleSchema,
  type SavedTemplateMethod,
  type SavedTemplateRuleConfig,
  type SavedRuleSettingProblem,
} from './constants/saved-anonymization-templates.js';

// Barrel exports — Utils
export * from './utils/sf-utils.js';
export * from './utils/org-kind.js';
export * from './utils/sandbox-type.js';
export * from './utils/org-name.js';
export * from './utils/masking-history.js';
export * from './utils/rewind-result.js';
export * from './utils/format-utils.js';
export * from './utils/persona-field-rules.js';
export * from './utils/seed-relations.js';
export * from './utils/seed-objects.js';
export * from './utils/account-kinds.js';
export * from './utils/field-names.js';
export * from './utils/personal-field-order.js';
export * from './utils/masking-template-file.js';
export * from './utils/yaml-text.js';
export * from './utils/values-refused.js';
export * from './utils/command-line.js';
export { nearestWord } from './utils/near-word.js';
export * from './utils/connection-symptoms.js';
export * from './utils/sync-config-file.js';
export * from './utils/seed-template-file.js';
export * from './utils/forge-as-code.js';
export * from './utils/forge-report-names.js';
export * from './utils/masking-as-code.js';
export * from './utils/frozen-as-code.js';
export { VALIDATION_REFUSAL, ruleOfRefusal } from './utils/autopilot-validation-rules.js';
export {
  TRANSFORM_RULE_BAD_PATTERN,
  TRANSFORM_RULE_NO_FIELD,
  fieldlessTransformRefusal,
  fieldlessTransformRules,
  unreadablePatternRefusal,
  unreadablePatternRules,
  type FieldlessTransformRule,
  type UnreadablePatternRule,
} from './utils/sync-transform-fields.js';
export {
  FORGE_GUIDE_URL,
  LOCK_MET_BY_A_TRIGGER,
  SALESFORCE_HELP_SEARCH_URL,
  activatedRecordHints,
  bannerHintOf,
  cataloguedErrorCodes,
  guideAnchorOf,
  helpSearchUrlOf,
  isCataloguedErrorCode,
  isForgeRefusal,
  panelWordingOf,
  translateError,
  type ErrorHint,
  type ErrorHintModule,
  type ErrorHintSeverity,
  type PanelWording,
  type TranslateErrorOptions,
} from './utils/error-hints.js';
export {
  tlsRefusalIn,
  tlsRefusalOfCode,
  type TlsRefusal,
  type TlsRefusalCode,
} from './utils/tls-refusal.js';
export {
  groupRecordErrors,
  parseRecordError,
  RecordErrorTally,
  type ParsedRecordError,
  type RecordErrorGroup,
  type RefusedRows,
} from './utils/record-error-groups.js';
export { refusalAdviceLines } from './utils/refusal-advice.js';
export {
  GOVERNOR_LIMIT,
  NOT_A_BATCH_LIMIT,
  automationOf,
  limitCauseOf,
  limitIn,
  type GovernorLimitAutomation,
  type GovernorLimitCause,
} from './utils/governor-limit.js';
export {
  forgeRemovalPlanCountsLeft,
  forgeRemovalPlanHasLeft,
  forgeRemovalPlanLeft,
  forgeRemovalPlanOf,
  forgeRunCountsCreated,
  forgeRunCountsLeft,
  forgeRunCreatedRecords,
  forgeRunCreatedSome,
  forgeRunHasLeft,
  forgeRunLinkedKept,
  forgeRunLinkedKeptCount,
  forgeRunRecordsLeft,
  forgeRunRelationsLeft,
  forgeRunRowsUnanswered,
  relationsLeftOf,
  removalTookAll,
  sweepLookedEverywhere,
  withUnattributed,
  type ForgeRunCounted,
  type ForgeRunObjectRecords,
} from './utils/forge-run-records.js';
export {
  forgeCutInItsLine,
  forgeLineOfRuns,
  forgeOtherPartsLeft,
  forgeRemovedInItsLine,
  forgeRewoundRun,
  forgeRunInLine,
  forgeWentOnSince,
  type ForgePartLeft,
  type ForgeRewoundOf,
} from './utils/forge-other-parts.js';
export { heldUnreadOf, type KeptForWhatHangs } from './utils/held-unread.js';
export { runsInItsLine, type RunInLine } from './utils/runs-in-its-line.js';
export {
  REWOUND_MARGIN_MS,
  backAfterRemoval,
  rewoundMarkOf,
  rewoundNow,
  type RewoundMark,
  type RewoundMarkKind,
  type RewoundNow,
  type RewoundRun,
} from './utils/rewound-marks.js';
export {
  csvCell,
  idMapCsv,
  idMapCsvLines,
  idMapRows,
  type IdMapOutcome,
  type IdMapRow,
} from './utils/forge-id-map.js';
export {
  countedEmpty,
  followedEdges,
  FORGE_NODE_STATUSES,
  isForgeNodeStatus,
  leftOutAsEmptyTable,
  leftOutByTheUser,
  objectsBeyondTheGraph,
} from './utils/forge-graph-nodes.js';
export { FORGE_GRAPH_VIEWS, isForgeGraphView } from './utils/forge-graph-view.js';
export {
  ANONYMIZATION_ENV,
  ANONYMIZATION_MODE_SETTINGS,
  ANONYMIZE_EVERYTHING_FLAG,
  AUTO_PERSONAL_TEMPLATE_ID,
  anonymizationModeSettingOf,
  isAnonymizationModeSetting,
  runModeOf,
  type AnonymizationModeSetting,
  type RunAnonymizationMode,
} from './utils/anonymization-mode.js';
export {
  orgClassificationLabel,
  orgClassifiedFieldsOf,
  withForgeClassification,
  forgeClassificationInMode,
  orgAloneNames,
  forgeFieldsChosen,
} from './utils/org-classification.js';
export { personObjectsOf } from './utils/person-objects.js';
export {
  forgeTemplateChoseAmongAll,
  forgeTemplateFieldsAsRead,
  forgeTemplateNamesNone,
  forgeTemplateSelection,
  forgeTemplateObjectsSetAside,
} from './utils/forge-template-fields.js';
export { leftOutCosts, type ForgeLeftOutCost } from './utils/forge-left-out-costs.js';
export {
  keepsOwnersByName,
  keptOwnersByName,
  readsNamesOfWholeTables,
  type ForgeNamesRun,
  type OwnersOfARun,
} from './utils/forge-names-read.js';
export { peopleNotLookedForWords } from './utils/people-not-looked-for.js';
export {
  forgeGapId,
  forgeGapParts,
  ignoredGapEntry,
  picklistMappingEntry,
  skippedRowsEntry,
  gapAssignEntry,
  gapAssignments,
  gapLiftedBy,
  mergeGaps,
} from './utils/forge-gaps.js';
export type { ForgeGapAssignment, ForgeGapParts } from './utils/forge-gaps.js';
export { adminChangesOf } from './utils/forge-admin-changes.js';
export type {
  ForgeAdminChange,
  ForgeAdminChangeGroup,
  ForgeAdminChangeKind,
} from './utils/forge-admin-changes.js';
export {
  assignPermsetCommand,
  automationByWrite,
  automationFiredOn,
  blindedBy,
  bypassAssignmentsOf,
  bypassesOfWrites,
  bypassPermissionsOf,
  emailSendersOf,
  emailsPerInsertOf,
  emailsPerWriteOf,
  firedOnInsert,
  firedOnRemovalOf,
  firedOnRemovalStepsOf,
  firedOnWriteOf,
  heldBypassPermissionsOf,
  hiddenBy,
  hidingPackageOf,
  notAllRead,
  removalBypassesOf,
  removalRisksOf,
  removalStepsBypassesOf,
  removalStepsWithSweep,
  removalStepsWrites,
  sweepTakenObjects,
  type ForgeAutomationFired,
  type ForgeAutomationOfWrite,
  type ForgeAutomationWrite,
  type ForgeBypassAssignment,
  type ForgeEmailsPerInsert,
  type ForgeFiredOnRemovalStep,
  type ForgeFiredOnWrite,
  type ForgeRemovalStep,
  type ForgeRemovalSteps,
  type ForgeRunWrite,
} from './utils/forge-target-automation.js';
export { redatedInAll } from './utils/redated-by-automation.js';
export { automationMayCallOut, productionEndpointsToSay } from './utils/production-endpoints.js';
export {
  alsoLiftedWords,
  auditMutedOf,
  liftsUnreadWords,
  mutedAutomationOf,
  mutedEntryWords,
  mutePermissionsOf,
  mutePlanOf,
  stillRunningOf,
  stillRunsWords,
  type AuditMutedAutomation,
  type MuteAssignment,
  type MuteLiftsUnread,
  type MutedAutomation,
  type MutedAutomationAlsoLifted,
  type MutedAutomationEntry,
  type MutedAutomationSilenced,
  type MutedAutomationStillRunning,
  type MutePlan,
  type MuteStillRunsWhy,
  type StillRunning,
  type StillRunningEntry,
} from './utils/automation-mute.js';
export { seedEmailEstimates, seedEmailsRefused } from './utils/seed-automation.js';
export {
  FORGE_READ_CEILING_PER_OBJECT,
  FORGE_MAX_RECORDS_PER_OBJECT_BOUND,
  FORGE_ROOTS_DEFAULT,
  FORGE_MAX_TOTAL_DEFAULT,
  FORGE_RESOURCE_MAX_TOTAL,
  FORGE_ROOTS_MAX,
  FORGE_ROOTS_READ_TOTAL,
  FORGE_RUN_GATE_CODES,
  forgeRunGateStopOf,
  isForgeRunGateCode,
  type ForgeRunGateCode,
  type ForgeRunGateStop,
  type RootsGatePlanRefusal,
  type SampleGatePlanRefusal,
} from './utils/forge-run-gate.js';
export {
  SOQL_NEWEST_FIRST,
  SOQL_ROOT_ORDER_BY_MAX,
  SOQL_ROOT_REFUSED_CLAUSES,
  isRecordScoped,
  soqlRootFilter,
  soqlRootIssueWords,
  soqlRootQuery,
  soqlRootQueryIssue,
  type SoqlRootFilter,
  type SoqlRootIssue,
  type SoqlRootQuery,
  type SoqlRootRefusedClause,
} from './utils/soqlRoot.js';
export {
  FILTER_VALUE,
  filterInWords,
  refusalWithoutFilterValues,
  valuesToType,
  withoutFilterValues,
} from './utils/filterWords.js';
export { filtersInJson } from './utils/filtersInJson.js';
export {
  COMPARE_DIFFERENCE_COUNT,
  conditionDefect,
  conditionSourceDefect,
  evaluateCondition,
  PRECHECK_VARIABLES,
  PREVIOUS_STEP_STATUS,
  type ConditionSourceDefect,
} from './utils/pipelineCondition.js';
export {
  APPROVAL_DEFAULT_TIMEOUT_MINUTES,
  APPROVAL_MAX_MESSAGE_LENGTH,
  APPROVAL_MAX_TIMEOUT_MINUTES,
  approvalDefect,
  approvalTimeoutMinutes,
  CHECKPOINT_STEP_DATE,
  CHECKPOINT_STEP_DEFAULT_KEEP_DAYS,
  CHECKPOINT_STEP_MAX_KEEP_DAYS,
  isPipelineStepType,
  isRetiredPipelineStepType,
  PIPELINE_STEP_TYPES,
  pipelineAnonymizeStepConfigSchema,
  pipelineCheckpointStepConfigSchema,
  pipelineRewindStepConfigSchema,
  pipelineSeedStepConfigSchema,
  RETIRED_PIPELINE_STEP_TYPES,
  rewindGrantDigest,
  type ApprovalDefect,
  type PipelineAnonymizeStepConfig,
  type PipelineCheckpointStepConfig,
  type PipelineRewindStepConfig,
  type PipelineSeedStepConfig,
} from './utils/pipelineStepRules.js';
export {
  pipelineActs,
  syncActOf,
  syncDeletesInTarget,
  syncDeletesOf,
  type PipelineAct,
  type PipelineActKind,
  type PipelineActSync,
} from './utils/pipeline-acts.js';
export { pipelineWriteVerdict, type PipelineWriteVerdict } from './utils/pipelineWriteVerdict.js';
export {
  PIPELINE_FILE_NOTE_CODES,
  PIPELINE_FILE_SETTINGS,
  PIPELINE_FILE_SUFFIX,
  PIPELINE_FILE_VERSION,
  PIPELINE_STEP_ORG_FIELDS,
  exporterVersionOf,
  parsePipelineFile,
  pipelineFileDigest,
  pipelineFileNameOf,
  pipelineFileOrgRefs,
  readPipelineFile,
  sandforgePipelineFileSchema,
  writePipelineFile,
  type PipelineFileSettingRule,
} from './utils/pipelineFile.js';
export {
  convertCronZone,
  readCron,
  zoneOffsetMinutes,
  type CronFields,
  type CronInZone,
  type CronOffsetChange,
  type CronZoneRefusal,
  type CronZoneRefusalCode,
} from './utils/cronZone.js';
export {
  SYNC_MATCH_KEY_MAX_FIELDS,
  syncMatchKeyOf,
  syncMatchKeyRefusal,
} from './utils/sync-match-key.js';
export { syncNotSentAgainLine, syncRefusedForGood } from './utils/sync-not-sent-again.js';
export { RUN_REACTION_MOST } from './utils/run-reaction.js';
export { mayKeepEarlierAnonymization } from './utils/sync-conflicts.js';
export { syncCutShort } from './utils/sync-cut-short.js';
export { type SyncNoteValue, type SyncNoteWords } from './utils/wordings.js';
export { syncNoteKeys, syncNoteWordings, syncNoteWords } from './utils/sync-notes.js';
export { stepPieces, stepWordings, stepWordKeys } from './utils/pipeline-step-words.js';
export {
  runLineKeys,
  runLineWordings,
  runOperationKeys,
  runOperationWords,
  type RunOperationPart,
  type RunOperationWords,
} from './utils/run-operations.js';
export {
  runReactionReasonKeys,
  runReactionReasonWordings,
  runReactionReasonWords,
  type RunReactionReasonWords,
} from './utils/run-reaction-reasons.js';
export {
  syncOperationKeys,
  syncOperationWordings,
  syncOperationWords,
} from './utils/sync-operations.js';
export { linkedPastCopies } from './utils/sync-linked-copies.js';
export {
  backupShortWords,
  dataOpsRefusalWordings,
  dataOpsRefusalWords,
} from './utils/dataops-refusals.js';
export {
  OBJECT_NEVER_MASKED,
  USER_OBJECT,
  neverMasked,
  neverMaskedRefusal,
  objectsOfRules,
  type NeverMasked,
} from './utils/never-masked.js';
export {
  emptyingReasonKeys,
  emptyingReasonWordings,
  emptyingReasonWords,
} from './utils/emptying-reasons.js';
export { emptyingRefusalWordings, emptyingRefusalWords } from './utils/emptying-refusals.js';
export { maskingUntoldWords } from './utils/masking-untold.js';
export {
  removalReasonKeys,
  removalReasonWordings,
  removalReasonWords,
  type RemovalReasonWords,
} from './utils/removal-reasons.js';
export { UNWORDED, actNote, actNoteKeys, callNote, type CallNote } from './utils/act-notes.js';
export { joinedReasons, type JoinedReasons } from './utils/rewind-reasons.js';
export {
  resumeRefusalKeys,
  resumeRefusalWords,
  type ResumeRefusalWords,
} from './utils/resume-refusals.js';
export {
  CHECKPOINT_NOTHING_KEYS,
  checkpointRefusalKeys,
  checkpointRefusalWords,
  type CheckpointRefusalValue,
  type CheckpointRefusalWords,
} from './utils/checkpoint-refusals.js';
export { callsRunningKeys, RESTORE_HELD_KEYS, restoreHeldWords } from './utils/calls-running.js';
export {
  rowNoteKeys,
  rowNoteWordings,
  rowNoteWords,
  type RowNoteWords,
} from './utils/row-notes.js';
export {
  namedAndMore,
  runNoteKeys,
  runNoteWords,
  runNoteWordings,
  type RunNoteWords,
} from './utils/run-notes.js';
export { runTitleKeys, runTitleWordings, runTitleWords } from './utils/run-titles.js';
export { checksNotMade } from './utils/frozen-verdict.js';
export { lastMaskedAt } from './utils/masked-since.js';
export { isCurrencyCode } from './utils/currency-code.js';
export { encryptedViewWords } from './utils/encrypted-view.js';
export { remadeRefused, remadeRequiredWithin, waysToWriteBack } from './utils/remade-required.js';
export {
  EMAIL_ADDRESS,
  VALIDATED_SENDER,
  WRITTEN_PHONE,
  apiNameWords,
  contactPointOf,
  holdsRecipients,
  isNumberOfPhoneField,
  isReservedEmailDomain,
  isShortOfAPhone,
  isWholePhone,
  isWrittenPhone,
  namesAPhone,
  takesText,
} from './utils/contact-points.js';
export { PEOPLE_WORDS, saysWhoseOrWhich, wordsOf } from './utils/name-words.js';
export {
  phoneDigits,
  plainDigits,
  plainDigitsInPlace,
  readInPlainDigits,
  replaceInPlainDigits,
  type PlainDigitsReading,
} from './utils/plain-digits.js';
export {
  countsOrMeasures,
  isNumberType,
  namesAnIdentityNumber,
  personalNumberOf,
  saysSomethingOfAPaper,
  wholeDigitsOf,
  type NumberRoom,
  type PersonalNumberKind,
} from './utils/personal-numbers.js';
export { HAND_WORK_OBJECTS, isHandWorkObject } from './utils/hand-work.js';
export { picklistValuesRewritten } from './utils/picklist-values-rewritten.js';
export {
  saysRunFileStop,
  withRunFileStops,
  type RunFileStopSaid,
  type RunFileStopWhy,
} from './utils/run-file-stop.js';
export {
  LINK_TEMPLATE_PARAM,
  clickableLink,
  editorLinkBase,
  seedTemplateLink,
} from './utils/editor-link.js';
export { groupImportNotes, type GroupedImportNote } from './utils/import-notes.js';
export {
  accountNamesOf,
  askedOfPersonAccounts,
  requiredFieldsUnmapped,
  type FieldOnCreate,
  type RequiredFieldUnmapped,
} from './utils/required-fields.js';
export {
  freeSyncConfigName,
  syncConfigNameRefused,
  syncConfigNameTaken,
  type SyncConfigNamed,
} from './utils/sync-config-names.js';
export {
  isSalesforceLoginHost,
  parseSalesforceLoginUrl,
  type SalesforceLoginUrlParse,
} from './utils/salesforce-login-host.js';

// Barrel exports — Templates
export * from './templates/forge-builtin-templates.js';
export * from './templates/forge-anonymization-presets.js';
export * from './utils/forge-node-errors.js';
export * from './utils/refusal-words.js';
export * from './utils/schema-issue-words.js';
