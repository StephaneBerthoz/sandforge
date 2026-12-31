import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  RunCheckpointInfo,
  SyncExecutionResult,
  FieldMapping,
  TransformRule,
  SyncConfig,
  SyncObjectConfig,
  SyncDirection,
  SyncMode,
  SyncOperation,
  ConflictStrategy,
  SyncConflictStrategy,
  MappingType,
  TransformRuleType,
  TransformRuleConfig,
  SyncTemplateConfig,
  SyncConfigSaveResponse,
  SyncConfigLoadResponse,
  SyncConfigListResponse,
  SyncConfigNamed,
  SyncSimulationResult,
  SyncFileCopyOption,
  SyncWriteOrder,
  SyncEncryptedFieldsMasked,
  SyncFilterNotFollowed,
} from '@sandforge/shared';
import type {
  PIIScanResponse,
  SyncDescribeGlobalResponse,
  SyncErrorResponse,
} from '@sandforge/shared';
import {
  FILE_COPY_CEILING_MB,
  FILE_COPY_DEFAULT_MAX_MB,
  SYNC_CONFLICT_STRATEGIES,
  SYNC_FILES_DEFAULT_RUN_MB,
  SYNC_FILES_MAX_RUN_MB,
} from '@sandforge/shared';
import { noticeFailure } from '../../bridge/offerReconnect';
import { useClearsOnReconnect } from '../../hooks/useReconnectOffers';
import { useAppStore } from '../../stores/useAppStore';
import { useLatestRef } from '../../hooks/useLatestRef';
import { actStarted } from '../../hooks/useOutcomeFocus';
import { useStoppedRunCheckpoint } from '../../hooks/useStoppedRunCheckpoint';
import { useStoppedSyncRun } from './useStoppedSyncRun';
import { useMessageListener } from '../../hooks/useMessageBus';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { WRITE_RUN_TIMEOUT_MS } from '../../hooks/writeRunTimeout';
import { useOperationProgress } from '../../hooks/useOperationProgress';
import { useElapsedSince } from '../../hooks/useElapsedSince';
import { useWebviewPersistedState } from '../../hooks/useWebviewPersistedState';
import type { FieldInfo } from './FieldMappingCanvas';
import type { ObjectSetEntry } from './ObjectSetEditor';
import {
  configObjects,
  matchKeyOfEntry,
  matchedOnlyOf,
  objectSetEntryOf,
  type MatchedOnly,
} from './objectSetEntries';
import type { SyncPersonalFieldsOfObject } from './SyncPersonalFields';
import type { SyncTransformRule } from './TransformBuilder';
import { runSettingsOf, writesOverHeld } from './heldRecordChoice';

/**
 * The wizard's steps, by what each does. Field Mapping and Transforms were two
 * steps over the same object picker, drawn twice; they are one now, Fields.
 */
export const SYNC_STEP = {
  select: 0,
  fields: 1,
  review: 2,
  execute: 3,
  results: 4,
} as const;

/**
 * The step of the six-step wizard a draft saved before Fields was left on, in
 * the five it has: Field Mapping and Transforms both open Fields.
 */
const SIX_STEP_DRAFT: readonly number[] = [
  SYNC_STEP.select,
  SYNC_STEP.fields,
  SYNC_STEP.fields,
  SYNC_STEP.review,
  SYNC_STEP.execute,
  SYNC_STEP.results,
];

/** Draft state safe to persist (no credentials, no execution results). */
interface SyncDraftState {
  currentStep: number;
  /**
   * How many steps `currentStep` counts in: 5. Absent from a draft saved when
   * the wizard had six, whose step is read in those six (`draftStepOf`).
   */
  wizardSteps?: 5;
  /** The direction the run would be sent, kept for older builds: never read back (see `runSettingsOf`). */
  direction: SyncDirection;
  mode: SyncMode;
  /**
   * As the draft was saved: a draft from a build that offered `manual` can
   * still hold it, and reopens on {@link MANUAL_STRATEGY_REPLACEMENT}.
   */
  conflictStrategy: ConflictStrategy;
  sourceOrgId: string;
  targetOrgId: string;
  /** With mode `delta`: carry the source's deletions. Absent from a draft saved before it existed. */
  propagateDeletes?: boolean;
  /** Copy the files of the records, with the two caps. Absent when off, and from older drafts. */
  files?: SyncFileCopyOption;
  /** Write emails and phone numbers as read. Absent when off — the default — and from older drafts. */
  keepContactPoints?: boolean;
  /** Anonymize recognized personal fields (`SyncConfig.anonymize`). Absent where the mode decides. */
  anonymize?: boolean;
  /** The objects accepted without the source's classification. Absent when none is, and from older drafts. */
  acceptUnreadClassification?: string[];
  objectEntries: ObjectSetEntry[];
  /**
   * Field mappings, per object.
   *
   * It used to be one flat list, drawn against the first object's fields and
   * then sent as the mapping of EVERY object of the run. A draft written by
   * that build is dropped rather than guessed at: its list belongs to an object
   * the draft does not name.
   */
  mappingsByObject: Record<string, FieldMapping[]>;
  /**
   * Transform rules, each with the field it changes and the object it was
   * made for. A draft saved before rules named a field holds rules with
   * neither: the step shows each with its field to pick, and no run is sent
   * until it is picked (`transformsNeedField`).
   */
  transforms: SyncTransformRule[];
}

/** Return type for the useSyncPageData hook. */
export interface SyncPageData {
  /** Available objects from the source org describe-global. */
  availableObjects: string[];
  /** The source's objects the target takes none of, shown and not selectable. */
  unwritableObjects: NonNullable<SyncDescribeGlobalResponse['payload']['unwritable']>;
  /** Source field metadata for the currently described object. */
  sourceFields: FieldInfo[];
  /** Target field metadata for the currently described object. */
  targetFields: FieldInfo[];
  /** Execution result after sync completes. */
  result: SyncExecutionResult | undefined;
  /**
   * What the last simulation found, while the configuration on screen is the
   * one it simulated and until a run or another simulation starts.
   */
  simulation: SyncSimulationResult | undefined;
  /** Whether the sync execution is currently running. */
  isRunning: boolean;
  /** Whether a simulation is under way. */
  isSimulating: boolean;
  /** The id the run or simulation under way is known by in the extension, or null. */
  runOperationId: string | null;
  /** Whether the objects query is loading. */
  objectsLoading: boolean;
  /** Why the objects to pick from could not be read, and the code that came with it. */
  objectsError: string | null;
  objectsErrorCode: string | null;
  /** Read the objects to pick from again. */
  readObjectsAgain: () => void;
  /** Whether the fields mutation is loading. */
  fieldsLoading: boolean;
  /** Error message from any bridge hook. */
  error: string | null;
  /**
   * The code the host sent beside that error, when a bridge hook's: what the
   * banner explains it by, in the page's language, under the host's words.
   */
  errorCode: string | null;
  /** Clear the error message. */
  clearError: () => void;
  /** The personal fields of the source's objects, as the scan of the review answered them. */
  piiWarnings: SyncPersonalFieldsOfObject[];
  /** Why the personal data of the objects could not be looked for, when it could not. */
  piiScanError: string | null;
  /** Current wizard step index. */
  currentStep: number;
  /** Set the current wizard step. */
  setCurrentStep: (step: number) => void;
  /**
   * Selected source org ID; while a saved configuration is opened on the
   * execute step, the org it reads from, once it is read back.
   */
  sourceOrgId: string;
  /** Selected target org ID; the one an opened saved configuration writes to, as above. */
  targetOrgId: string;
  /**
   * Whether an object of the run finds a record the target already holds —
   * one written by upsert or update — which is what the choice of
   * `conflictStrategy` is asked for.
   */
  findsHeldRecords: boolean;
  /** Sync mode setting: full, or delta. */
  mode: SyncMode;
  /** Set sync mode. Leaving delta turns deletions off with it. */
  setMode: (m: SyncMode) => void;
  /** Whether a delta run deletes in the target what the source deleted. */
  propagateDeletes: boolean;
  /** Turn deletions on or off; only a delta configuration keeps them on. */
  setPropagateDeletes: (on: boolean) => void;
  /** Whether a run copies the files of the records it writes. */
  copyFiles: boolean;
  /** Turn the files on or off. */
  setCopyFiles: (on: boolean) => void;
  /**
   * Whether a run writes emails and phone numbers as the source holds them;
   * off by default, when every address goes under `.invalid` and every number
   * is a fictional one.
   */
  keepContactPoints: boolean;
  /** Keep them as read, or neutralize them. */
  setKeepContactPoints: (on: boolean) => void;
  /**
   * Whether a run anonymizes every personal field as the configuration says
   * (`SyncConfig.anonymize`): `undefined` where the mode decides —
   * `sandforge.anonymization.mode` in the panel, `--anonymize-everything` on
   * the command line.
   */
  anonymize: boolean | undefined;
  /** Say it, or leave it to the mode (`undefined`). */
  setAnonymize: (value: boolean | undefined) => void;
  /** The largest file copied, and the most a run copies, in MB, as typed. */
  fileCaps: SyncFileCaps;
  /** Set one of the two caps, kept within its bounds. */
  setFileCap: (cap: keyof SyncFileCaps, megabytes: number) => void;
  /**
   * Whether the files are accepted as they are (`SyncFileCopyOption.acceptedAsIs`):
   * a run that anonymizes its records and copies their files is refused
   * without it, since a file cannot be anonymized.
   */
  filesAsIs: boolean;
  /** Accept the files as they are, or not. */
  setFilesAsIs: (on: boolean) => void;
  /**
   * The objects a run that anonymizes writes although the source did not say
   * how it classifies their fields (`SyncConfig.acceptUnreadClassification`):
   * it is refused for them without it.
   */
  acceptedUnread: readonly string[];
  /** Accept these objects without their classification, or no longer. */
  acceptUnread: (objects: readonly string[], on: boolean) => void;
  /**
   * The objects a delta run cannot write, by API name: those written by
   * insert or delete. The run is refused for them, so the wizard does not go
   * on while delta is on and one is listed.
   */
  deltaBlockers: string[];
  /**
   * What a run does when the target already holds the record, as picked:
   * overwrite it with the source's values, keep the target's, keep the newest,
   * or merge. Sent as the direction and strategy of `runSettingsOf`.
   */
  conflictStrategy: SyncConflictStrategy;
  /** Pick what a run does when the target already holds the record. */
  setConflictStrategy: (cs: SyncConflictStrategy) => void;
  /** Whether the draft asked for manual review and reopened on target wins, to be said. */
  strategyNotice: boolean;
  /** Put the notice away. */
  dismissStrategyNotice: () => void;
  /** Configured object entries for sync. */
  objectEntries: ObjectSetEntry[];
  /** Field mappings between source and target. */
  mappings: FieldMapping[];
  /** The object the mapping step is showing, and the set of objects to choose from. */
  mappedObject: string;
  setMappedObject: (objectApiName: string) => void;
  /** Set field mappings directly (used by auto-match). */
  setMappings: (m: FieldMapping[]) => void;
  /** Transform rules to apply during sync, each with the object it was made for. */
  transforms: SyncTransformRule[];
  /** Handler to change source org selection. */
  handleSourceOrgChange: (orgId: string) => void;
  /** Handler to change target org selection. */
  handleTargetOrgChange: (orgId: string) => void;
  /** Add an object to the sync set by API name. */
  handleAddObject: (apiName: string) => void;
  /** Remove an object from the sync set by index. */
  handleRemoveObject: (index: number) => void;
  /** Update a field on a specific object entry. */
  handleObjectChange: (index: number, field: keyof ObjectSetEntry, value: string | number) => void;
  /** Add a field mapping between source and target fields. */
  handleAddMapping: (srcField: string, tgtField: string) => void;
  /** Remove a field mapping by index. */
  handleRemoveMapping: (index: number) => void;
  /** Change the mapping type for a specific mapping. */
  handleMappingTypeChange: (index: number, type: MappingType) => void;
  /** Add a transform rule of the given type on a field of the object the step shows. */
  handleAddTransform: (type: TransformRuleType, field: string) => void;
  /**
   * Name the field of a rule that names none — a rule of a draft saved before
   * rules named a field — on the object the step shows, which it becomes a
   * rule of.
   */
  handlePickTransformField: (index: number, field: string) => void;
  /** Remove a transform rule by index. */
  handleRemoveTransform: (index: number) => void;
  /** Set one setting of a transform rule, as typed in its input. */
  handleChangeTransformConfig: (index: number, key: string, value: string) => void;
  /**
   * Whether the run mutes the target's automation through its own bypass,
   * as the box beside Run is left: off unless ticked, sent with the
   * wizard's Run alone.
   */
  muteAutomation: boolean;
  setMuteAutomation: (mute: boolean) => void;
  /** Whether the run takes a checkpoint of what it writes first, as its box is left: off unless ticked. */
  checkpointFirst: boolean;
  setCheckpointFirst: (first: boolean) => void;
  /** What became of the checkpoint the last run took first, when its error says. */
  stoppedCheckpoint: RunCheckpointInfo | undefined;
  /** Whether the network cut the last run once it had written, which is not run again by itself. */
  wroteBeforeCut: boolean;
  /** What the last run had done when an error ended it, once it had written. */
  stoppedRun: SyncExecutionResult | undefined;
  /** Execute the sync with current configuration. */
  handleExecute: () => void;
  /** Simulate the sync with current configuration: read, compare, write nothing. */
  handleSimulate: () => void;
  /** Save the current configuration under `name` so a schedule can run it. */
  handleSaveConfig: (name: string) => void;
  /**
   * Open a saved configuration on the execute step, by its id and the name the
   * Saved tab lists it under: Simulate, the checkpoint first, the mute and Run
   * there act on it as it was saved, once what each of its objects does is on
   * screen.
   */
  handleOpenSavedConfig: (configId: string, label: string) => void;
  /**
   * Back to the first step on the same two orgs, for another sync: the last
   * one's objects, fields, options, results and simulation go.
   */
  handleNewSync: () => void;
  /** The label of the saved configuration the run on the page is of, or null for the wizard's own. */
  savedRunLabel: string | null;
  /**
   * The name of the saved configuration another page opened on the execute
   * step — Migration's "Open in Sync" — which Simulate and Run act on, as it
   * was saved; null while those buttons are the wizard's own.
   */
  openedConfigLabel: string | null;
  /**
   * The objects of that configuration as it was saved, read back as it opens,
   * for the execute step to say what each does above Run: null while it is
   * read, or when none is opened.
   */
  openedConfigEntries: ObjectSetEntry[] | null;
  /** The objects that configuration matches in the target and never writes. */
  openedConfigMatched: readonly MatchedOnly[];
  /** Whether the configuration opened is no longer saved: Run then has nothing to run. */
  openedConfigGone: boolean;
  /**
   * The saved configuration that was open until the wizard's own steps were,
   * which show the wizard's draft; null when none was, or once it is opened
   * again or another sync is begun.
   */
  putAwayConfig: { id: string; label: string } | null;
  /** The objects of the set the source org does not hold; none until it has said which it does. */
  notInSource: string[];
  /** Take those objects off the set. */
  removeNotInSource: () => void;
  /** Whether a saved configuration asked to run is being read back, before its run starts. */
  savedRunStarting: boolean;
  /** Whether the configuration on screen is the one the host last confirmed saving. */
  configSaved: boolean;
  /** The saved configurations, by id and name, read on Review and Execute: the names a save may not take. */
  savedConfigs: readonly SyncConfigNamed[];
  /**
   * The id a save of the configuration on screen goes under while it is the
   * one last sent to be saved, whose name is then its own; null when a save
   * would create another entry.
   */
  saveReuseId: string | null;
  /** The name the host refused as another saved configuration's, nothing saved; null otherwise. */
  saveRefusedName: string | null;
  /** The order a run writes the objects in, read on Review; null until the extension answers. */
  writeOrder: SyncWriteOrder | null;
  /** Whether that order is being read. */
  writeOrderLoading: boolean;
  /** Whether that order could not be read. */
  writeOrderUnread: boolean;
  /** Per object, the encrypted fields the source's user reads masked, which a run leaves out. */
  writeOrderEncrypted: SyncEncryptedFieldsMasked[];
  /** Per object of a delta configuration, what its filter reads that a run does not follow. */
  writeOrderFilters: SyncFilterNotFollowed[];
  /** The most records of one object a run reads, as the extension said it with the order. */
  writeOrderReadCap: number | undefined;
  /**
   * Whether the configuration on screen copies files and is not saved: the
   * extension refuses a run and a simulation of it, so neither is sent.
   */
  filesNeedSave: boolean;
  /**
   * Whether a transform rule of the wizard names no field: the extension
   * refuses a run and a simulation of it, which would change every field of
   * every record, so neither is sent until its field is picked.
   */
  transformsNeedField: boolean;
  /** Apply a pre-built sync template to populate wizard state. */
  handleApplyTemplate: (template: SyncTemplateConfig) => void;
  /**
   * Take what a Quick Sync picked onto the first step: its two orgs, and each
   * of its objects as an insert, which takes a filter there.
   */
  handleTakeQuickSync: (pick: {
    sourceOrgId: string;
    targetOrgId: string;
    objects: string[];
  }) => void;
  /** Whether the wizard can advance to the next step. */
  canGoNext: () => boolean;
  /** Whether the sync has completed with results. */
  isFinished: boolean;
  /** Overall progress percentage. */
  overallPercent: number;
  /** Elapsed time in milliseconds. */
  elapsedMs: number;
}

/**
 * The conflict strategies a bidirectional run acts on. `manual` is not one of
 * them: the resolver answered it with the source values and wrote them, like
 * source wins, and no run shows a conflict to anyone before it writes.
 */
export const OFFERED_CONFLICT_STRATEGIES: readonly SyncConflictStrategy[] =
  SYNC_CONFLICT_STRATEGIES;

/**
 * What a draft that asked for `manual` reopens on: target wins, the strategy
 * that writes no value of the source where the target holds a different one —
 * the nearest a run comes to waiting for a decision. Every run of such a draft
 * wrote the source values; reopened on the default, it went on doing so
 * without a word. The page says it changed, and the strategy can be picked
 * again.
 */
export const MANUAL_STRATEGY_REPLACEMENT: SyncConflictStrategy = 'target_wins';

/**
 * The strategy a saved draft reopens on, and whether it had asked for manual
 * review. Anything else no run acts on reopens on the default.
 */
export function draftConflictStrategy(saved: string): {
  strategy: SyncConflictStrategy;
  replacedManual: boolean;
} {
  if (saved === 'manual') return { strategy: MANUAL_STRATEGY_REPLACEMENT, replacedManual: true };
  return {
    strategy: offeredOr<string>(
      OFFERED_CONFLICT_STRATEGIES,
      saved,
      'source_wins',
    ) as SyncConflictStrategy,
    replacedManual: false,
  };
}

/**
 * The modes a run accepts, and what a draft holding anything else reopens on.
 *
 * `incremental` and `cdc` only ever replayed a full sync and are refused by
 * the bridge. The options are gone from the page, so a draft saved while they
 * were offered reopened on a value with no option to change it, and every run
 * from that draft was refused with no way out but clearing the draft. A delta
 * run reads each object from its last good run: see the delta switch on the
 * first step. A draft's direction is not read back at all: the run's is
 * `runSettingsOf` the choice on screen, so a `target_to_source` saved while it
 * was offered goes nowhere.
 */
export const OFFERED_MODES: readonly SyncMode[] = ['full', 'delta'];

/**
 * The operations a delta run writes with: the ones that find their record, so
 * what the overlap reads twice is written twice without a second copy. The
 * bridge refuses a delta configuration holding any other.
 */
const DELTA_OPERATIONS: ReadonlySet<SyncOperation> = new Set<SyncOperation>(['upsert', 'update']);

/**
 * The step a draft reopens on. A draft of the six-step wizard is read in its
 * six: read in five, one left on Review reopened on the execute step, one
 * click from Run. One left on the results step reopens on the step that
 * starts a run, since a run's progress and results are not kept with it.
 */
function draftStepOf(saved: Pick<SyncDraftState, 'currentStep' | 'wizardSteps'>): number {
  const step = saved.wizardSteps === 5 ? saved.currentStep : SIX_STEP_DRAFT[saved.currentStep];
  if (step === undefined || !Number.isInteger(step) || step < SYNC_STEP.select) {
    return SYNC_STEP.select;
  }
  return Math.min(step, SYNC_STEP.execute);
}

/**
 * The org a saved configuration read back over the bridge reads from or
 * writes to, when it names one.
 */
function orgOfSaved(
  config: Record<string, unknown> | null,
  side: 'sourceOrgId' | 'targetOrgId',
): string | undefined {
  const id = config?.[side];
  return typeof id === 'string' && id !== '' ? id : undefined;
}

/** One shared empty list: a fresh `[]` per render would retrigger every memo. */
const EMPTY_MAPPINGS: FieldMapping[] = [];

/** No object: one list, as the others below. */
const NO_OBJECT: readonly string[] = [];

/** No object the target takes none of: one list, so the picker's props stay the same. */
const NO_UNWRITABLE: NonNullable<SyncDescribeGlobalResponse['payload']['unwritable']> = [];

/** No saved configuration read yet: one list, so the name proposed stays the same. */
const NO_SAVED_CONFIGS: readonly SyncConfigNamed[] = [];

/** The two caps of a configuration that copies files, in MB. */
export type SyncFileCaps = Pick<SyncFileCopyOption, 'maxFileSizeMB' | 'maxRunMB'>;

/** The bounds of each file cap, in MB, as the extension checks them. */
const FILE_CAP_BOUNDS: Readonly<Record<keyof SyncFileCaps, number>> = {
  maxFileSizeMB: FILE_COPY_CEILING_MB,
  maxRunMB: SYNC_FILES_MAX_RUN_MB,
};

/**
 * `megabytes` as a cap the extension takes: a whole number from one to the
 * cap's ceiling. A box emptied while typing, or a number past the ceiling,
 * comes back within them rather than refusing the run.
 */
export function boundedCap(cap: keyof SyncFileCaps, megabytes: number): number {
  if (!Number.isFinite(megabytes)) return 1;
  return Math.min(FILE_CAP_BOUNDS[cap], Math.max(1, Math.round(megabytes)));
}

/** The caps a draft reopens on: its own, kept within bounds, or the defaults. */
export function fileCapsOf(saved: Partial<SyncFileCaps> | undefined): SyncFileCaps {
  return {
    maxFileSizeMB: boundedCap(
      'maxFileSizeMB',
      // The largest file a configuration copies unless it sets another: a Forge run's.
      saved?.maxFileSizeMB ?? FILE_COPY_DEFAULT_MAX_MB,
    ),
    maxRunMB: boundedCap('maxRunMB', saved?.maxRunMB ?? SYNC_FILES_DEFAULT_RUN_MB),
  };
}

/** A draft value the page can still offer, or the default it falls back to. */
export function offeredOr<T>(offered: readonly T[], value: T, fallback: T): T {
  return offered.includes(value) ? value : fallback;
}

/**
 * The transform settings TransformBuilder types into, all of them text. They
 * are listed so a key from the outside cannot reach the rule's config, and
 * `length` is left out: it is the only numeric setting and is read apart.
 */
const TEXT_TRANSFORM_CONFIG_KEYS = [
  'prefix',
  'suffix',
  'search',
  'replace',
  'regex',
  'defaultValue',
  'dateFormat',
  'numberFormat',
  'formula',
] as const;

type TextTransformConfigKey = (typeof TEXT_TRANSFORM_CONFIG_KEYS)[number];

function isTextTransformConfigKey(key: string): key is TextTransformConfigKey {
  return (TEXT_TRANSFORM_CONFIG_KEYS as readonly string[]).includes(key);
}

/**
 * The rules an object's write carries: those made for it, and those of a
 * draft saved before rules named a field, which name neither field nor
 * object and which the extension refuses for each object that carries them.
 * Every object of the run was sent every rule, so a rule made on one object's
 * field changed the field of that name on all of them. Sent without the
 * object they were made for: the boundary refuses a key it does not know.
 */
function transformRulesOf(
  objectApiName: string,
  rules: readonly SyncTransformRule[],
): TransformRule[] {
  return rules
    .filter((rule) => rule.objectApiName === undefined || rule.objectApiName === objectApiName)
    .map(({ objectApiName: _madeFor, ...rule }) => rule);
}

/**
 * Extracts all data-fetching logic, bridge queries, mutations, and derived state
 * from SyncPage into a single composable hook.
 *
 * This hook manages:
 * - Bridge query for object describe-global
 * - Bridge mutations for field describe, sync execution, preview, and PII scan
 * - Wizard step state and navigation logic
 * - All form state (orgs, mode, what to do with a record the target holds, objects, mappings, transforms)
 * - Error notification effects
 * - Auto-navigation to results step on completion
 * - PII scan trigger on review step
 * - Field fetch trigger on field-mapping step
 */
export function useSyncPageData(): SyncPageData {
  const { t } = useTranslation();

  const defaultDraft: SyncDraftState = {
    currentStep: 0,
    direction: 'source_to_target',
    mode: 'full',
    conflictStrategy: 'source_wins',
    sourceOrgId: '',
    targetOrgId: '',
    objectEntries: [],
    mappingsByObject: {},
    transforms: [],
  };

  const [draft, setDraft] = useWebviewPersistedState<SyncDraftState>('syncDraft', defaultDraft);
  // Opened from Home's sync recommendation: a fresh draft on the two orgs it
  // named, rather than whatever draft was left for another pair. Opened on a
  // saved configuration (SFDMU Import's "Open in Sync"): the same, on the
  // orgs it runs between, at the execute step, where its Simulate and Run
  // are. Opened on a tab alone, the draft is as it was left.
  const [startingDraft] = useState<SyncDraftState>(() => {
    const intent = useAppStore.getState().navigationIntent;
    if (intent?.route !== 'sync') return draft;
    if (
      !intent.syncConfig &&
      intent.sourceOrgId === undefined &&
      intent.targetOrgId === undefined
    ) {
      return draft;
    }
    return {
      ...defaultDraft,
      currentStep: intent.syncConfig ? SYNC_STEP.execute : SYNC_STEP.select,
      wizardSteps: 5,
      sourceOrgId: intent.sourceOrgId ?? '',
      targetOrgId: intent.targetOrgId ?? '',
    };
  });
  /**
   * The saved configuration another page opened here, on the execute step:
   * Migration's "Open in Sync". Simulate and Run act on it as it was saved,
   * read back by its id — what it holds that the wizard cannot show (a
   * transform of one object alone, excluded fields) goes with it — until the
   * wizard's own steps are opened again.
   */
  const [openedConfig, setOpenedConfig] = useState<{ id: string; label: string } | null>(() => {
    const intent = useAppStore.getState().navigationIntent;
    return intent?.route === 'sync' && intent.syncConfig
      ? { id: intent.syncConfig.id, label: intent.syncConfig.name }
      : null;
  });
  const [putAwayConfig, setPutAwayConfig] = useState<{ id: string; label: string } | null>(null);
  const initialDraft = useRef(startingDraft);
  const clearNavigationIntent = useAppStore((s) => s.clearNavigationIntent);
  useEffect(() => {
    if (useAppStore.getState().navigationIntent?.route === 'sync') clearNavigationIntent();
  }, [clearNavigationIntent]);

  const [currentStep, setCurrentStep] = useState(() => draftStepOf(initialDraft.current));
  const [sourceOrgId, setSourceOrgId] = useState(initialDraft.current.sourceOrgId);
  const [targetOrgId, setTargetOrgId] = useState(initialDraft.current.targetOrgId);
  const [mode, setModeValue] = useState<SyncMode>(
    offeredOr(OFFERED_MODES, initialDraft.current.mode, 'full'),
  );
  const [propagateDeletes, setPropagateDeletesValue] = useState<boolean>(
    initialDraft.current.propagateDeletes === true && initialDraft.current.mode === 'delta',
  );
  const [copyFiles, setCopyFiles] = useState<boolean>(initialDraft.current.files !== undefined);
  const [keepContactPoints, setKeepContactPoints] = useState<boolean>(
    initialDraft.current.keepContactPoints === true,
  );
  const [anonymize, setAnonymize] = useState<boolean | undefined>(
    typeof initialDraft.current.anonymize === 'boolean'
      ? initialDraft.current.anonymize
      : undefined,
  );
  const [fileCaps, setFileCaps] = useState<SyncFileCaps>(() =>
    fileCapsOf(initialDraft.current.files),
  );
  const setFileCap = useCallback((cap: keyof SyncFileCaps, megabytes: number) => {
    setFileCaps((prev) => ({ ...prev, [cap]: boundedCap(cap, megabytes) }));
  }, []);
  const [filesAsIs, setFilesAsIs] = useState<boolean>(
    initialDraft.current.files?.acceptedAsIs === true,
  );
  const [acceptedUnread, setAcceptedUnread] = useState<readonly string[]>(
    initialDraft.current.acceptUnreadClassification ?? NO_OBJECT,
  );
  const acceptUnread = useCallback((objects: readonly string[], on: boolean) => {
    setAcceptedUnread((prev) => {
      const others = prev.filter((name) => !objects.includes(name));
      return on ? [...others, ...objects] : others;
    });
  }, []);
  /**
   * What the configuration carries of the files: the caps while on, and
   * their acceptance as they are when given; nothing while off.
   */
  const files: SyncFileCopyOption | undefined = useMemo(
    () => (copyFiles ? { ...fileCaps, ...(filesAsIs ? { acceptedAsIs: true } : {}) } : undefined),
    [copyFiles, fileCaps, filesAsIs],
  );
  // Deletions are carried by a delta run only: the bridge refuses them on a
  // full one, so leaving delta turns them off rather than leaving a switch on
  // that no run would honour.
  const setMode = useCallback((m: SyncMode) => {
    setModeValue(m);
    if (m !== 'delta') setPropagateDeletesValue(false);
  }, []);
  const setPropagateDeletes = useCallback(
    (on: boolean) => setPropagateDeletesValue(on && mode === 'delta'),
    [mode],
  );
  const [savedStrategy] = useState(() =>
    draftConflictStrategy(initialDraft.current.conflictStrategy),
  );
  const [conflictStrategy, setConflictStrategyValue] = useState<SyncConflictStrategy>(
    savedStrategy.strategy,
  );
  const [strategyNotice, setStrategyNotice] = useState(savedStrategy.replacedManual);
  // A strategy picked by hand is the answer the notice asked for.
  const setConflictStrategy = useCallback((cs: SyncConflictStrategy) => {
    setConflictStrategyValue(cs);
    setStrategyNotice(false);
  }, []);
  const [objectEntries, setObjectEntries] = useState<ObjectSetEntry[]>(
    initialDraft.current.objectEntries,
  );
  // What the run is sent for the choice: the read of the target's records
  // only where a write finds one and the source's values are not simply
  // written over it. See `runSettingsOf`.
  const findsHeldRecords = objectEntries.some((entry) => writesOverHeld(entry.operation));
  const { direction, conflictStrategy: sentStrategy } = runSettingsOf(
    conflictStrategy,
    findsHeldRecords,
  );
  /*
   * The object the mapping step is showing. Step 1 describes one object at a
   * time, so the mappings drawn there belong to that object; `mappings` and
   * `setMappings` below are a window onto its entry, which keeps every caller
   * in the page unchanged.
   */
  const [mappingsByObject, setMappingsByObject] = useState<Record<string, FieldMapping[]>>(
    initialDraft.current.mappingsByObject ?? {},
  );
  const [mappedObject, setMappedObject] = useState<string>(
    initialDraft.current.objectEntries[0]?.objectApiName ?? '',
  );
  const mappings = useMemo(
    () => mappingsByObject[mappedObject] ?? EMPTY_MAPPINGS,
    [mappingsByObject, mappedObject],
  );
  const setMappings = useCallback(
    (next: FieldMapping[] | ((prev: FieldMapping[]) => FieldMapping[])) => {
      setMappingsByObject((prev) => {
        const current = prev[mappedObject] ?? EMPTY_MAPPINGS;
        const value = typeof next === 'function' ? next(current) : next;
        return { ...prev, [mappedObject]: value };
      });
    },
    [mappedObject],
  );
  const [transforms, setTransforms] = useState<SyncTransformRule[]>(
    initialDraft.current.transforms,
  );
  const [error, setError] = useState<string | null>(null);

  // Auto-save draft on any form state change
  useEffect(() => {
    setDraft({
      currentStep,
      wizardSteps: 5,
      direction,
      mode,
      propagateDeletes,
      files,
      ...(keepContactPoints ? { keepContactPoints: true } : {}),
      ...(anonymize !== undefined ? { anonymize } : {}),
      ...(acceptedUnread.length > 0 ? { acceptUnreadClassification: [...acceptedUnread] } : {}),
      conflictStrategy,
      sourceOrgId,
      targetOrgId,
      objectEntries,
      mappingsByObject,
      transforms,
    });
  }, [
    currentStep,
    direction,
    mode,
    propagateDeletes,
    files,
    keepContactPoints,
    anonymize,
    acceptedUnread,
    conflictStrategy,
    sourceOrgId,
    targetOrgId,
    objectEntries,
    mappingsByObject,
    transforms,
    setDraft,
  ]);

  /** Set when the run is fired, so elapsed time is real rather than a literal 0. */
  const [syncStartedAt, setSyncStartedAt] = useState<number | null>(null);
  /** The box beside Run: the run mutes the target's automation, through its own bypass. */
  const [muteAutomation, setMuteAutomation] = useState(false);
  /** The other box: the run takes a checkpoint of what it writes before its first write. */
  const [checkpointFirst, setCheckpointFirst] = useState(false);

  // Bridge query: the objects the source's user may read, and once the target
  // is picked, those the target takes — what its user may create is read
  // there, not in the source.
  const objectsQuery = useBridgeQuery<SyncDescribeGlobalResponse['payload']>(
    'sync:describe-global',
    { orgId: sourceOrgId, ...(targetOrgId ? { targetOrgId } : {}) },
    {
      responseType: 'sync:describe-global:response',
      skip: !sourceOrgId,
      // Another pair's objects are not this one's, read or not.
      dropOnChange: true,
    },
  );

  // Bridge mutation: fetch field details for an object
  const fieldsMutation = useBridgeMutation<{
    objectApiName: string;
    sourceFields: FieldInfo[];
    targetFields: FieldInfo[];
  }>('sync:describe-fields', { responseType: 'sync:describe-fields:response' });

  // Bridge mutation: execute sync
  const executeMutation = useBridgeMutation<SyncExecutionResult>('sync:execute', {
    responseType: 'sync:execute:response',
    // A bulk write runs past the 30 s default on real volumes, and a paused
    // run waits on a person; operation:progress keeps flowing meanwhile.
    timeoutMs: WRITE_RUN_TIMEOUT_MS,
  });

  const stoppedCheckpoint = useStoppedRunCheckpoint('sync:error', executeMutation.requestId);
  const stoppedRun = useStoppedSyncRun(executeMutation.requestId);
  // A run the network cut once it had written is not run again by itself, and
  // Run would write its first objects again: its error says so beside the
  // connection's own words and code, which the banner explains. Kept with the
  // org it wrote to: under another target, none of its records are there.
  const [cutAfterWrite, setCutAfterWrite] = useState<{ runId: string; into: string } | null>(null);
  useMessageListener<SyncErrorResponse>('sync:error', (message) => {
    const runId = executeMutation.requestId;
    if (runId === null || message.correlationId !== runId) return;
    if (message.payload?.wroteBeforeCut === true) setCutAfterWrite({ runId, into: targetOnPage });
  });

  // Bridge mutation: simulate sync — the same reads, nothing written
  const simulateMutation = useBridgeMutation<SyncSimulationResult>('sync:simulate', {
    responseType: 'sync:simulate:response',
    timeoutMs: WRITE_RUN_TIMEOUT_MS,
  });

  // Bridge mutation: persist the configuration a schedule runs by id
  const saveConfigMutation = useBridgeMutation<SyncConfigSaveResponse['payload']>(
    'sync:config:save',
    { responseType: 'sync:config:save:response' },
  );

  // Bridge mutation: read a saved configuration back, to run it as saved
  const loadConfigMutation = useBridgeMutation<SyncConfigLoadResponse['payload']>(
    'sync:config:load',
    { responseType: 'sync:config:load:response' },
  );
  /**
   * The saved configuration asked to run or to simulate now, until it is read
   * back and sent: whether to simulate it, whether the run mutes the target's
   * automation and whether it takes a checkpoint first, as the boxes beside
   * Run were left.
   */
  const [savedRunAsked, setSavedRunAsked] = useState<{
    id: string;
    label: string;
    simulate: boolean;
    muteAutomation: boolean;
    checkpointFirst: boolean;
  } | null>(null);
  /**
   * The configuration opened here, read back as it opens: the execute step
   * says what each of its objects does above Run, as Review says it of the
   * wizard's. It said its name alone, and Back to Review put it away, so an
   * imported Delete ran one click after Open in Sync, never shown.
   */
  const openedConfigQuery = useBridgeQuery<SyncConfigLoadResponse['payload']>(
    'sync:config:load',
    openedConfig ? { id: openedConfig.id } : undefined,
    { responseType: 'sync:config:load:response', skip: openedConfig === null },
  );
  // An answer of the configuration opened, not of one opened before it.
  const openedRead =
    openedConfig !== null && !openedConfigQuery.loading ? openedConfigQuery.data : null;
  const openedSaved =
    openedRead?.config && openedRead.config.id === openedConfig?.id ? openedRead.config : null;
  /** The org the configuration on the page writes to: the opened one's, or the wizard's. */
  const targetOnPage = orgOfSaved(openedSaved, 'targetOrgId') ?? targetOrgId;
  const wroteBeforeCut =
    cutAfterWrite !== null &&
    cutAfterWrite.runId === executeMutation.requestId &&
    cutAfterWrite.into === targetOnPage;
  const openedConfigEntries = useMemo(
    () => (openedSaved ? configObjects(openedSaved).map(objectSetEntryOf) : null),
    [openedSaved],
  );
  const openedConfigMatched = useMemo(
    () => (openedSaved ? matchedOnlyOf(openedSaved) : []),
    [openedSaved],
  );
  const openedConfigGone = openedRead !== null && !openedRead.config;
  /** The label of the saved configuration the run on the page is of; null for the wizard's own. */
  const [savedRunLabel, setSavedRunLabel] = useState<string | null>(null);

  /**
   * The configuration last sent to be saved, and the id it was saved under. A
   * schedule runs whatever is stored under its configuration id, so the id is
   * reused only while the configuration is unchanged: saving the same thing
   * twice updates one entry, and saving a different pair, strategy or object
   * set creates another instead of repointing a schedule built on the first.
   */
  const [lastSaved, setLastSaved] = useState<{
    id: string;
    fingerprint: string;
    name: string;
  } | null>(null);
  // What the configuration carries of the mappings: those of each object of
  // the set, as `buildConfig` sends them. The list on screen is one object's.
  const sentMappings = objectEntries.map(
    (entry) => mappingsByObject[entry.objectApiName] ?? EMPTY_MAPPINGS,
  );
  // Of an object taken off the set, nothing is left accepted.
  const sentAccepted = objectEntries
    .map((entry) => entry.objectApiName)
    .filter((name) => acceptedUnread.includes(name));
  const configFingerprint = JSON.stringify({
    sourceOrgId,
    targetOrgId,
    direction,
    mode,
    propagateDeletes,
    files,
    keepContactPoints,
    anonymize,
    acceptUnreadClassification: sentAccepted,
    conflictStrategy: sentStrategy,
    objectEntries,
    mappings: sentMappings,
    transforms,
  });

  // PII scan for selected objects before sync execution
  const piiScan = useBridgeMutation<PIIScanResponse['payload']>('precheck:pii-scan');

  // State for PII warnings
  const [piiWarnings, setPiiWarnings] = useState<SyncPersonalFieldsOfObject[]>([]);

  // Update PII warnings when scan completes
  useEffect(() => {
    if (piiScan.data?.success && piiScan.data.results) {
      setPiiWarnings(piiScan.data.results);
    }
  }, [piiScan.data]);

  // Derive available objects from bridge query
  const availableObjects = objectsQuery.data?.objects ?? [];
  const unwritableObjects = objectsQuery.data?.unwritable ?? NO_UNWRITABLE;
  // Another source keeps the set, and may hold less of it. An object read for
  // its related records alone is one the source's list leaves out.
  const notInSource =
    objectsQuery.data && !objectsQuery.loading
      ? objectEntries
          .filter(({ relatedOnly }) => !relatedOnly)
          .map(({ objectApiName }) => objectApiName)
          .filter(
            (name) =>
              !availableObjects.includes(name) &&
              !unwritableObjects.some(({ objectApiName }) => objectApiName === name),
          )
      : [];
  const removeNotInSource = (): void => {
    setObjectEntries((prev) => prev.filter((entry) => !notInSource.includes(entry.objectApiName)));
    setTransforms((prev) =>
      prev.filter(
        (rule) => rule.objectApiName === undefined || !notInSource.includes(rule.objectApiName),
      ),
    );
  };

  // Derive fields from bridge mutation
  const sourceFields = fieldsMutation.data?.sourceFields ?? [];
  const targetFields = fieldsMutation.data?.targetFields ?? [];

  const isRunning = executeMutation.loading;
  // A simulation stands for the configuration it was run on and no other:
  // once the orgs, objects, mappings, transforms or strategy change, its
  // findings say nothing of what a run would now do, and the run it offers
  // would not be the one simulated. A saved configuration opened here is
  // simulated as saved, and its findings go when the wizard's steps reopen.
  const simulatedConfig = JSON.stringify({
    opened: openedConfig?.id ?? null,
    sourceOrgId,
    targetOrgId,
    direction,
    mode,
    propagateDeletes,
    files,
    keepContactPoints,
    anonymize,
    acceptUnreadClassification: sentAccepted,
    conflictStrategy: sentStrategy,
    objectEntries,
    mappings: sentMappings,
    transforms,
  });
  const [simulatedFor, setSimulatedFor] = useState<string | null>(null);
  // As its mute box was left too: the rules a mute lifts are not listed, and
  // a run without it would meet them.
  const [simulatedMuted, setSimulatedMuted] = useState(false);
  const simulation =
    simulatedFor === simulatedConfig && simulatedMuted === muteAutomation
      ? simulateMutation.data
      : null;
  // So does a run: with the target or the objects changed since, Next on the
  // execute step showed the last run's totals as this configuration's, under
  // an org it never wrote to. Null until a run is sent.
  const [ranFor, setRanFor] = useState<string | null>(null);
  const ranThisConfig = ranFor === null || ranFor === simulatedConfig;
  const result = ranThisConfig ? executeMutation.data : null;
  const isSimulating = simulateMutation.loading;
  // Reading a saved configuration back is the start of its run: nothing else
  // starts meanwhile.
  const busy = isRunning || isSimulating || loadConfigMutation.loading;

  // SyncOpsHandler emits operation:progress throughout the run; nothing
  // consumed it, so the bar sat at 0 % and the timer at 0.0s for the whole
  // sync — a healthy long run looked identical to a hung one.
  // Read for this run only: SyncOpsHandler uses the request id as the
  // operationId, and every panel receives every run's events. A simulation
  // is known the same way.
  const { getProgress } = useOperationProgress();
  const runOperationId = isRunning
    ? executeMutation.requestId
    : isSimulating
      ? simulateMutation.requestId
      : null;
  const syncProgress = runOperationId !== null ? getProgress(runOperationId) : undefined;
  const overallPercent = syncProgress?.percentage ?? 0;
  const elapsedMs = useElapsedSince(busy ? syncStartedAt : null);

  // Why the objects could not be read goes once they are read again.
  const objectsFailure = useRef<string | null>(null);
  useEffect(() => {
    const before = objectsFailure.current;
    objectsFailure.current = objectsQuery.error;
    if (before !== null && objectsQuery.error === null) {
      setError((shown) => (shown === before ? null : shown));
    }
  }, [objectsQuery.error]);

  // Show error notifications from bridge hooks
  useEffect(() => {
    const bridgeError =
      objectsQuery.error ??
      fieldsMutation.error ??
      executeMutation.error ??
      simulateMutation.error ??
      saveConfigMutation.error ??
      loadConfigMutation.error;
    if (bridgeError) {
      setError(bridgeError);
      noticeFailure(t('nav.sync'), bridgeError);
    }
  }, [
    objectsQuery.error,
    fieldsMutation.error,
    executeMutation.error,
    simulateMutation.error,
    saveConfigMutation.error,
    loadConfigMutation.error,
    t,
  ]);
  useClearsOnReconnect(error, () => {
    setError(null);
    if (objectsQuery.error !== null) objectsQuery.refetch();
  });

  // Navigate to the results step when a run or a simulation answers. The
  // answer is the trigger: a configuration changed and changed back finds its
  // outcome again, and is not taken off the step it is being edited on.
  const showOutcome = useLatestRef(() => {
    if ((result && !isRunning) || (simulation && !isSimulating)) {
      setCurrentStep(SYNC_STEP.results);
    }
  });
  useEffect(() => {
    showOutcome.current();
  }, [executeMutation.data, isRunning, simulateMutation.data, isSimulating, showOutcome]);

  // Trigger PII scan when entering the review step. The step is the trigger:
  // re-scanning on every object-list identity change would fire a scan per
  // keystroke in the object picker.
  const scanForPii = useLatestRef(() => {
    if (currentStep === SYNC_STEP.review && sourceOrgId && objectEntries.length > 0) {
      piiScan.mutate({
        orgId: sourceOrgId,
        objectNames: objectEntries.map((e) => e.objectApiName),
      });
    }
  });
  useEffect(() => {
    scanForPii.current();
  }, [currentStep, scanForPii]);

  // Fetch fields when entering the Fields step, or when the orgs or the object
  // shown change on it: its mappings and its rules name the same fields.
  // `mutate` is read through a ref so the dependency array names those
  // triggers only.
  // The selection has to stay inside the object set: an object removed from
  // step 0 must not leave step 1 describing something that is no longer there.
  useEffect(() => {
    if (objectEntries.length === 0) return;
    if (objectEntries.some((e) => e.objectApiName === mappedObject)) return;
    setMappedObject(objectEntries[0].objectApiName);
  }, [objectEntries, mappedObject]);

  const describeFields = useLatestRef(fieldsMutation.mutate);
  useEffect(() => {
    if (currentStep !== SYNC_STEP.fields) return;
    if (!sourceOrgId || !targetOrgId || !mappedObject) return;
    describeFields.current({ sourceOrgId, targetOrgId, objectApiName: mappedObject });
  }, [currentStep, sourceOrgId, targetOrgId, mappedObject, describeFields]);

  const handleSourceOrgChange = useCallback((orgId: string) => {
    setSourceOrgId(orgId);
    // Accepted of what another org did not say of its fields.
    setAcceptedUnread(NO_OBJECT);
  }, []);

  const handleTargetOrgChange = (orgId: string) => {
    setTargetOrgId(orgId);
  };
  const handleAddObject = (apiName: string) => {
    setObjectEntries((prev) => [
      ...prev,
      {
        objectApiName: apiName,
        // Insert, and no key: an upsert on `Id` cannot match across orgs — the
        // id belongs to the source — and the bridge now refuses it. The box
        // starts empty, and naming a real External ID field enables upsert.
        operation: 'insert' as SyncOperation,
        externalIdField: '',
        batchSize: 200,
        where: '',
      },
    ]);
  };
  const handleRemoveObject = (index: number) => {
    const removed = objectEntries[index]?.objectApiName;
    setObjectEntries((prev) => prev.filter((_, i) => i !== index));
    // Its rules go with it: kept, they came back on an object added again.
    if (removed !== undefined) {
      setTransforms((prev) => prev.filter((rule) => rule.objectApiName !== removed));
    }
  };
  const handleObjectChange = (
    index: number,
    field: keyof ObjectSetEntry,
    value: string | number,
  ) => {
    setObjectEntries((prev) => prev.map((e, i) => (i === index ? { ...e, [field]: value } : e)));
  };
  const handleAddMapping = (srcField: string, tgtField: string) => {
    setMappings((prev) => [
      ...prev,
      { sourceField: srcField, targetField: tgtField, type: 'direct' as MappingType },
    ]);
  };
  const handleRemoveMapping = (index: number) => {
    setMappings((prev) => prev.filter((_, i) => i !== index));
  };
  const handleMappingTypeChange = (index: number, type: MappingType) => {
    setMappings((prev) => prev.map((m, i) => (i === index ? { ...m, type } : m)));
  };
  const handleAddTransform = (type: TransformRuleType, field: string) => {
    if (!field || !mappedObject) return;
    setTransforms((prev) => [...prev, { type, field, objectApiName: mappedObject, config: {} }]);
  };
  const handlePickTransformField = (index: number, field: string) => {
    if (!field || !mappedObject) return;
    setTransforms((prev) =>
      prev.map((rule, i) =>
        i === index && rule.field === undefined
          ? { ...rule, field, objectApiName: mappedObject }
          : rule,
      ),
    );
  };
  const handleRemoveTransform = (index: number) => {
    setTransforms((prev) => prev.filter((_, i) => i !== index));
  };
  const handleChangeTransformConfig = (index: number, key: string, value: string) => {
    setTransforms((prev) =>
      prev.map((rule, i) => {
        if (i !== index) return rule;
        // The boundary types `length` as a positive integer. Only digits are
        // taken: '5.7' or '5px' would otherwise truncate at 5 without saying
        // so, and an empty box leaves the setting out rather than refusing the
        // run. The box reads back what is held here, so text that makes no
        // length is not kept on screen either.
        if (key === 'length') {
          const digits = value.trim();
          const config: TransformRuleConfig = { ...rule.config };
          const length = /^\d+$/.test(digits) ? Number.parseInt(digits, 10) : 0;
          if (length > 0) config.length = length;
          else delete config.length;
          return { ...rule, config };
        }
        if (!isTextTransformConfigKey(key)) return rule;
        return { ...rule, config: { ...rule.config, [key]: value } };
      }),
    );
  };

  const handleApplyTemplate = useCallback(
    (template: SyncTemplateConfig) => {
      setMode(template.mode);
      // What its runs would do with a record the target holds: the strategy
      // is read on a bidirectional run alone.
      setConflictStrategy(
        template.direction === 'bidirectional' ? template.conflictStrategy : 'source_wins',
      );
      setObjectEntries(
        template.objects.map((o) => ({
          objectApiName: o.objectApiName,
          operation: o.operation,
          // The editor row always has the box; a template without a key leaves
          // it empty, and the bridge reads an empty box as "no key".
          externalIdField: o.externalIdField ?? '',
          batchSize: o.batchSize,
          where: '',
        })),
      );
      // Clear any existing mappings/transforms since template objects changed
      setMappingsByObject({});
      setTransforms([]);
    },
    [setConflictStrategy, setMode],
  );

  /*
   * What a Quick Sync picked, opened here: Back to wizard left the pair and
   * the objects behind, and a Quick Sync refused for the storage was told to
   * narrow filters it did not have. Its objects go in as Quick Sync writes
   * them, inserts with no key, on a full run; the wizard's own mappings and
   * rules, of other objects, go.
   */
  const handleTakeQuickSync = useCallback(
    (pick: { sourceOrgId: string; targetOrgId: string; objects: string[] }) => {
      setOpenedConfig(null);
      setPutAwayConfig(null);
      setSourceOrgId(pick.sourceOrgId);
      setAcceptedUnread(NO_OBJECT);
      setTargetOrgId(pick.targetOrgId);
      setMode('full');
      setObjectEntries(
        pick.objects.map((objectApiName) => ({
          objectApiName,
          operation: 'insert' as SyncOperation,
          externalIdField: '',
          batchSize: 200,
          where: '',
        })),
      );
      setMappingsByObject({});
      setMappedObject(pick.objects[0] ?? '');
      setTransforms([]);
      setCurrentStep(SYNC_STEP.select);
    },
    [setMode],
  );

  /** The wizard's state as the one config shape both the run and the store take. */
  const buildConfig = (id: string, name: string, description: string): SyncConfig => ({
    id,
    name,
    description,
    sourceOrgId,
    targetOrgId,
    direction,
    mode,
    // Sent only when on: a full configuration never carries it.
    ...(mode === 'delta' && propagateDeletes ? { propagateDeletes: true } : {}),
    // Sent only when on, as the extension reads its absence as off.
    ...(files ? { files } : {}),
    // Sent only when on: absent, the run neutralizes emails and phone numbers.
    ...(keepContactPoints ? { keepContactPoints: true } : {}),
    // Sent only when said: absent, the run's mode decides wherever it runs.
    ...(anonymize !== undefined ? { anonymize } : {}),
    // Sent only when accepted: absent, a run that anonymizes is refused for
    // an object whose classification the source does not give.
    ...(sentAccepted.length > 0 ? { acceptUnreadClassification: sentAccepted } : {}),
    objects: objectEntries.map((entry, index): SyncObjectConfig => ({
      objectApiName: entry.objectApiName,
      operation: entry.operation,
      // Matched on fields, the row sends them and no External ID: one key or
      // the other, as the extension takes it.
      ...(matchKeyOfEntry(entry)
        ? { matchKey: matchKeyOfEntry(entry), externalIdField: undefined }
        : { externalIdField: entry.externalIdField }),
      batchSize: entry.batchSize,
      where: entry.where || undefined,
      // Each object carries the mappings drawn for it, and nothing else.
      fieldMappings: mappingsByObject[entry.objectApiName] ?? [],
      transformRules: transformRulesOf(entry.objectApiName, transforms),
      excludedFields: [],
      addOnFields: [],
      insertOrder: index,
    })),
    conflictStrategy: sentStrategy,
    enableRollback: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  /*
   * The order a run writes the objects in, as the extension computes it from
   * the target's describes, asked on Review: the parents a lookup names
   * first. The configuration goes without its dates, which change with every
   * render, so the question is asked again only when the objects change.
   */
  const writeOrderConfig = {
    ...buildConfig('write-order', 'write-order', ''),
    createdAt: undefined,
    updatedAt: undefined,
  };
  // Of a saved configuration opened here, the order its own objects go in,
  // asked on the execute step, where what they do is said.
  const writeOrderQuery = useBridgeQuery<{
    order: SyncWriteOrder;
    encrypted?: SyncEncryptedFieldsMasked[];
    filters?: SyncFilterNotFollowed[];
    readCap?: number;
  }>(
    'sync:write-order',
    { config: openedSaved ?? writeOrderConfig },
    {
      errorType: 'sync:error',
      skip: openedSaved
        ? currentStep !== SYNC_STEP.execute
        : currentStep !== SYNC_STEP.review ||
          !sourceOrgId ||
          !targetOrgId ||
          objectEntries.length === 0,
    },
  );

  /**
   * The id the configuration on screen is saved under, while it is the one
   * the host last confirmed saving; null otherwise. A run of it is then a run
   * of that saved configuration: a delta run keeps its watermarks under that
   * id, and a run under a fresh id would read everything every time.
   */
  const savedIdOnScreen =
    saveConfigMutation.data?.success === true &&
    lastSaved !== null &&
    saveConfigMutation.data.id === lastSaved.id &&
    lastSaved.fingerprint === configFingerprint
      ? lastSaved.id
      : null;

  /**
   * The saved configurations' names, read where a save is offered: Review,
   * and Execute when files wait for one. The wizard named every
   * configuration after its pair of orgs and saved each changed one as a new
   * entry under that name, which Migration then refused as taken; the name
   * proposed now is one no other saved configuration has.
   */
  const savedConfigsQuery = useBridgeQuery<SyncConfigListResponse['payload']>(
    'sync:config:list',
    undefined,
    {
      responseType: 'sync:config:list:response',
      skip: currentStep !== SYNC_STEP.review && currentStep !== SYNC_STEP.execute,
    },
  );
  const savedConfigs = savedConfigsQuery.data?.configs ?? NO_SAVED_CONFIGS;
  const saveAnswer = saveConfigMutation.loading ? null : saveConfigMutation.data;
  // Saved, the name is taken from now on: the list is read again.
  const refetchSavedConfigs = useLatestRef(savedConfigsQuery.refetch);
  useEffect(() => {
    if (saveAnswer?.success === true) refetchSavedConfigs.current();
  }, [saveAnswer, refetchSavedConfigs]);
  const saveReuseId = lastSaved?.fingerprint === configFingerprint ? lastSaved.id : null;
  const saveRefusedName =
    saveAnswer?.success === false &&
    saveAnswer.code === 'DUPLICATE_NAME' &&
    lastSaved !== null &&
    saveAnswer.id === lastSaved.id
      ? lastSaved.name
      : null;

  /**
   * Files are copied by a saved configuration only, which keeps which file it
   * copied where: the extension refuses a run, and a simulation, of one that
   * is not saved. The page warned and sent the run all the same, to be
   * refused once the execute step had started. A saved configuration opened
   * here is saved: what it copies is its own.
   */
  const filesNeedSave = openedConfig === null && copyFiles && savedIdOnScreen === null;

  /**
   * A rule of the wizard that names no field would change every field of
   * every record of every object: an Uppercase upper-cased the RecordTypeId,
   * and the run held the records back. The extension refuses it; the page
   * sends no run and no simulation of it. A saved configuration opened here
   * runs as it was saved, not as the wizard holds it.
   */
  const transformsNeedField =
    openedConfig === null && transforms.some((rule) => rule.field === undefined);

  /** The objects a delta run would be refused for: see {@link DELTA_OPERATIONS}. */
  const deltaBlockers =
    mode === 'delta'
      ? objectEntries.filter((e) => !DELTA_OPERATIONS.has(e.operation)).map((e) => e.objectApiName)
      : [];

  /**
   * Read a saved configuration back by its id, to run or simulate it as the
   * store holds it once it answers (see `startSavedRun`).
   */
  const readBackSaved = (
    saved: { id: string; label: string },
    simulate: boolean,
    mute: boolean,
    checkpoint: boolean,
  ): void => {
    if (busy) return;
    actStarted();
    setError(null);
    executeMutation.reset();
    simulateMutation.reset();
    setSavedRunLabel(saved.label);
    setSavedRunAsked({
      id: saved.id,
      label: saved.label,
      simulate,
      muteAutomation: mute,
      checkpointFirst: checkpoint,
    });
    if (simulate) {
      setSimulatedFor(simulatedConfig);
      setSimulatedMuted(mute);
    }
    setCurrentStep(SYNC_STEP.execute);
    loadConfigMutation.mutate({ id: saved.id });
  };

  const handleExecute = () => {
    // A saved configuration opened here runs as it was saved, the boxes beside
    // Run as they are left, once what its objects do is on screen.
    if (openedConfig !== null) {
      if (openedConfigEntries !== null) {
        readBackSaved(openedConfig, false, muteAutomation, checkpointFirst);
      }
      return;
    }
    if (!sourceOrgId || !targetOrgId || busy || filesNeedSave || transformsNeedField) return;
    actStarted();
    setError(null);

    const config = buildConfig(
      savedIdOnScreen ?? crypto.randomUUID(),
      'sync-from-ui',
      'Sync from SandForge UI',
    );

    // One outcome on the results step at a time: a simulation's findings are
    // not left standing under a run that has started writing.
    simulateMutation.reset();
    setSavedRunLabel(null);
    setRanFor(simulatedConfig);
    setSyncStartedAt(Date.now());
    setCurrentStep(SYNC_STEP.execute);
    executeMutation.mutate({
      config: config as unknown as Record<string, unknown>,
      ...(muteAutomation ? { muteAutomation: true } : {}),
      ...(checkpointFirst ? { checkpointFirst: {} } : {}),
    });
  };

  /**
   * Open a saved configuration on the execute step, as SFDMU Import's "Open in
   * Sync" opens one. Saved's Run now sent it to the run at once: no
   * simulation, no checkpoint first, no mute, and nothing of what it does on
   * screen. Here it is read back as the store holds it, what each of its
   * objects does is said above Simulate and Run, and both send it as it was
   * saved on the requests the wizard's own use. Nothing in the wizard is
   * replaced: a configuration saved from SFDMU Import can hold what the
   * wizard cannot show — a transform of one object alone — and the draft is
   * as it was left once the wizard's steps are opened again.
   */
  const handleOpenSavedConfig = (configId: string, label: string) => {
    if (busy) return;
    setError(null);
    executeMutation.reset();
    simulateMutation.reset();
    setSavedRunLabel(null);
    setOpenedConfig({ id: configId, label });
    setPutAwayConfig(null);
    setCurrentStep(SYNC_STEP.execute);
  };

  /**
   * Another sync, on the same two orgs: the results step had no way on but
   * the step list, and no way to History. What the last one was made of goes
   * — its objects, their fields and rules, its options — and so does what it
   * came to; a saved configuration keeps it, on the Saved tab.
   */
  const handleNewSync = () => {
    if (busy) return;
    setError(null);
    executeMutation.reset();
    simulateMutation.reset();
    setSavedRunLabel(null);
    setOpenedConfig(null);
    setPutAwayConfig(null);
    setObjectEntries([]);
    setMappingsByObject({});
    setMappedObject('');
    setTransforms([]);
    setMode('full');
    setCopyFiles(false);
    setFileCaps(fileCapsOf(undefined));
    setFilesAsIs(false);
    setKeepContactPoints(false);
    setAnonymize(undefined);
    setAcceptedUnread(NO_OBJECT);
    setConflictStrategy('source_wins');
    setCurrentStep(SYNC_STEP.select);
  };

  // The saved configuration read back goes to the run or the simulation
  // asked, once per answer.
  const loaded = loadConfigMutation.data;
  const startSavedRun = useLatestRef(() => {
    if (!loaded || savedRunAsked === null) return;
    const asked = savedRunAsked;
    setSavedRunAsked(null);
    if (!loaded.config) {
      setSavedRunLabel(null);
      setError(t('syncParts.savedConfigs.gone'));
      return;
    }
    setSyncStartedAt(Date.now());
    const checkpoint = asked.checkpointFirst ? { checkpointFirst: {} } : {};
    const mute = asked.muteAutomation ? { muteAutomation: true } : {};
    if (asked.simulate) {
      simulateMutation.mutate({ config: loaded.config, ...mute, ...checkpoint });
      return;
    }
    setRanFor(simulatedConfig);
    executeMutation.mutate({ config: loaded.config, ...mute, ...checkpoint });
  });
  useEffect(() => {
    startSavedRun.current();
  }, [loaded, startSavedRun]);

  /**
   * Simulate the configuration on screen: the extension reads both orgs as a
   * run would and says per object what it would insert, update, skip or find
   * in conflict. Nothing is written, and nothing is recorded as a run.
   */
  const handleSimulate = () => {
    // A saved configuration opened here is simulated as it was saved.
    if (openedConfig !== null) {
      readBackSaved(openedConfig, true, muteAutomation, checkpointFirst);
      return;
    }
    if (!sourceOrgId || !targetOrgId || busy || filesNeedSave || transformsNeedField) return;
    actStarted();
    setError(null);

    // Under the saved id too: a simulation of a delta configuration reads
    // from the watermarks its run would read from.
    const config = buildConfig(
      savedIdOnScreen ?? crypto.randomUUID(),
      'sync-from-ui',
      'Sync from SandForge UI',
    );

    executeMutation.reset();
    setSavedRunLabel(null);
    setSimulatedFor(simulatedConfig);
    setSimulatedMuted(muteAutomation);
    setSyncStartedAt(Date.now());
    setCurrentStep(SYNC_STEP.execute);
    simulateMutation.mutate({
      config: config as unknown as Record<string, unknown>,
      ...(muteAutomation ? { muteAutomation: true } : {}),
      ...(checkpointFirst ? { checkpointFirst: {} } : {}),
    });
  };

  /**
   * Save the wizard's configuration so a schedule can run it later. The host
   * applies the same refusals as a run started by hand, so a configuration
   * that cannot run cannot be stored either, and refuses a new one a name
   * another saved configuration has, as Migration's save does.
   */
  const handleSaveConfig = (name: string) => {
    if (!sourceOrgId || !targetOrgId) return;
    setError(null);

    const id = lastSaved?.fingerprint === configFingerprint ? lastSaved.id : crypto.randomUUID();
    setLastSaved({ id, fingerprint: configFingerprint, name });
    const config = buildConfig(id, name, 'Saved from the SandForge sync wizard');
    saveConfigMutation.mutate({ config: config as unknown as Record<string, unknown> });
  };

  /**
   * The wizard's own navigation. Back on a step before the execute step, the
   * steps are the wizard's again: a saved configuration opened here is put
   * away, and Simulate and Run are the wizard's when they come round again.
   */
  const goToStep = useCallback(
    (step: number) => {
      if (step < SYNC_STEP.execute && openedConfig !== null) {
        setPutAwayConfig(openedConfig);
        setOpenedConfig(null);
      }
      setCurrentStep(step);
    },
    [openedConfig],
  );

  const canGoNext = (): boolean => {
    switch (currentStep) {
      case SYNC_STEP.select:
        return (
          !!sourceOrgId &&
          !!targetOrgId &&
          sourceOrgId !== targetOrgId &&
          objectEntries.length > 0 &&
          deltaBlockers.length === 0
        );
      case SYNC_STEP.execute:
        // The results step shows what a run or a simulation came to; there is
        // nothing to show before one has answered.
        return !busy && (!!result || !!simulation);
      case SYNC_STEP.results:
        return false;
      default:
        return true;
    }
  };

  const isFinished = currentStep === SYNC_STEP.results && (!!result || !!simulation);

  return {
    availableObjects,
    unwritableObjects,
    sourceFields,
    targetFields,
    result: result ?? undefined,
    simulation: simulation ?? undefined,
    isRunning,
    isSimulating,
    runOperationId,
    objectsLoading: objectsQuery.loading,
    objectsError: objectsQuery.error,
    objectsErrorCode: objectsQuery.errorCode,
    readObjectsAgain: objectsQuery.refetch,
    fieldsLoading: fieldsMutation.loading,
    error,
    errorCode:
      error === null
        ? null
        : ([
            objectsQuery,
            fieldsMutation,
            executeMutation,
            simulateMutation,
            saveConfigMutation,
            loadConfigMutation,
          ].find((hook) => hook.error === error)?.errorCode ?? null),
    clearError: () => setError(null),
    piiWarnings,
    piiScanError:
      piiScan.error ??
      (piiScan.data?.success === false ? (piiScan.data.error ?? t('sync.piiScanNoReason')) : null),
    currentStep,
    setCurrentStep: goToStep,
    sourceOrgId: orgOfSaved(openedSaved, 'sourceOrgId') ?? sourceOrgId,
    targetOrgId: targetOnPage,
    findsHeldRecords,
    mode,
    setMode,
    propagateDeletes,
    setPropagateDeletes,
    copyFiles,
    setCopyFiles,
    keepContactPoints,
    setKeepContactPoints,
    anonymize,
    setAnonymize,
    fileCaps,
    setFileCap,
    filesAsIs,
    setFilesAsIs,
    acceptedUnread,
    acceptUnread,
    deltaBlockers,
    conflictStrategy,
    setConflictStrategy,
    strategyNotice,
    dismissStrategyNotice: () => setStrategyNotice(false),
    objectEntries,
    mappings,
    mappedObject,
    setMappedObject,
    setMappings,
    transforms,
    handleSourceOrgChange,
    handleTargetOrgChange,
    handleAddObject,
    handleRemoveObject,
    handleObjectChange,
    handleAddMapping,
    handleRemoveMapping,
    handleMappingTypeChange,
    handleAddTransform,
    handlePickTransformField,
    handleRemoveTransform,
    handleChangeTransformConfig,
    muteAutomation,
    setMuteAutomation,
    checkpointFirst,
    setCheckpointFirst,
    // Rewound from the step that names this configuration's target.
    stoppedCheckpoint: ranThisConfig ? stoppedCheckpoint : undefined,
    stoppedRun: ranThisConfig ? stoppedRun : undefined,
    wroteBeforeCut,
    handleExecute,
    handleSimulate,
    handleSaveConfig,
    handleOpenSavedConfig,
    handleNewSync,
    savedRunLabel,
    openedConfigLabel: openedConfig?.label ?? null,
    openedConfigEntries,
    openedConfigMatched,
    openedConfigGone,
    putAwayConfig,
    notInSource,
    removeNotInSource,
    savedRunStarting: loadConfigMutation.loading,
    // Only while the configuration on screen is the one the host confirmed.
    configSaved: savedIdOnScreen !== null,
    savedConfigs,
    saveReuseId,
    saveRefusedName,
    writeOrder: writeOrderQuery.data?.order ?? null,
    writeOrderLoading: writeOrderQuery.loading,
    writeOrderUnread: writeOrderQuery.error !== null,
    writeOrderEncrypted: writeOrderQuery.data?.encrypted ?? [],
    writeOrderFilters: writeOrderQuery.data?.filters ?? [],
    writeOrderReadCap: writeOrderQuery.data?.readCap,
    filesNeedSave,
    transformsNeedField,
    handleApplyTemplate,
    handleTakeQuickSync,
    canGoNext,
    isFinished,
    overallPercent,
    elapsedMs,
  };
}
