import { create } from 'zustand';
import type {
  ForgeClassificationResult,
  ForgeConfig,
  ForgeDepth,
  ForgeGraph,
  ForgeGraphNode,
  ForgeNodeStatus,
  ForgeExecutionResult,
  ForgeFileUnderWay,
  ForgeInputMode,
  ForgeTemplate,
  ForgeTemplateFields,
  ForgePlan,
  ForgePlanResponse,
  ForgeResumedChoices,
  ForgeAnonymizationCategory,
  ForgeMetadataDiffEntry,
  ForgeSampleOptions,
  ForgeCallsAwaited,
  ForgeSamplingProgress,
  ForgeWholeOrgDryRun,
  WholeOrgSampleBudget,
} from '@sandforge/shared';
import type {
  AnonymizationMethod,
  ComplianceReport,
  ForgeGap,
  ForgeGapSource,
  ForgeTargetGaps,
  RunAnonymizationMode,
  RunCheckpointEstimate,
  RunCheckpointInfo,
  RunPauseAnswer,
} from '@sandforge/shared';
import {
  FILE_COPY_DEFAULT_MAX_MB,
  FORGE_DEFAULT_ANONYMIZATION_RULES,
  forgeTemplateFieldsAsRead,
  isForgeNodeStatus,
  forgeClassificationInMode,
  withForgeClassification,
} from '@sandforge/shared';
import i18n from '../i18n';
import { withColon } from '../i18n/typography';
import { formatPercent } from '../utils/formatters';
import type { ForgeAIDraft } from '../pages/Forge/useForgeAIPlan';
import {
  graphToReadAgain,
  leftAsReadBy,
  leftUnsaidBy,
  personalFieldsReadAfter,
  withClassificationBefore,
  withFieldsOfRun,
  withPersonalFieldsRead,
  type PersonalFieldsRead,
} from '../utils/forgePersonalFields';
import { updateGraphNodeStatus } from '../utils/graphStoreUtils';
import { endedSessionWords, targetLostWords } from '../utils/connectionWords';
import { muteRefusalWords } from '../utils/muteRefusal';
import { callsHoldWords } from '../utils/callsRunning';
import { runWritingSentence } from '../utils/runWritingWords';
import {
  codedErrorWords,
  panelRefusalWords,
  runCheckpointEstimateOf,
  runCheckpointOf,
} from '../utils/runCheckpoint';
import type { ForgeGapChoice, ForgeKeptDecision } from '../utils/forgeGapDecisions';
import {
  gapsToShow,
  objectsLeftOut,
  withGapDecision,
  withObjectExcluded,
  withoutGapDecision,
  withoutKept,
} from '../utils/forgeGapDecisions';
import { useForgeRunGateStore } from './useForgeRunGateStore';

// Re-export shared types so existing imports from this module keep working.
export type {
  ForgeConfig,
  ForgeInputMode,
  ForgeDepth,
  ForgeNodeStatus,
  ForgeGraphNode,
  ForgeGraphEdge,
  ForgeGraph,
  ForgeExecutionResult,
  ForgeTemplate,
  ForgePlan,
  ForgeAnonymizationCategory,
  ForgeBatchStrategy,
} from '@sandforge/shared';

/**
 * A difference between the source's and the target's schema, as
 * `forge:metadata-diff:response` carries it: by its code, with the types of
 * both orgs or the org that would not describe the object, which Review's
 * Metadata tab says in the page's language and acts on.
 */
export type MetadataDiffEntry = ForgeMetadataDiffEntry;

/** Log entry persisted in the forge store. */
export interface ForgeLogEntry {
  /** Unique log entry ID. */
  id: string;
  /** Unix timestamp in milliseconds. */
  timestamp: number;
  /** Log severity level. */
  level: 'info' | 'warn' | 'error' | 'debug';
  /** Log message text. */
  message: string;
}

/**
 * How the run on screen ended when an error ended it rather than its answer:
 * what went wrong, and what it had written by then when the error said so.
 */
export interface ForgeRunError {
  /** What went wrong, as the extension said it. */
  message: string;
  /**
   * The kind of failure, as the extension keys it rather than by its English
   * text: `EXECUTE_ERROR` for a run that failed; `RUN_CANCELLED` for one a
   * cancel stopped, before or after it wrote; `ABORTED_BEFORE_START` for one
   * aborted before it started; a refusal's own code — `GUARD_DECLINED`,
   * `FORGE_RUNNING`… — for a run stopped before it started. Absent when the
   * error carried none.
   */
  code?: string;
  /**
   * Whether the user's cancel stopped the run (`RUN_CANCELLED`): the page
   * says it was cancelled, not the abort's words as an error.
   */
  cancelled?: true;
  /**
   * The run as the extension keeps it in its history, when it had created
   * records before it stopped; null when the error said nothing of them.
   */
  stoppedRun: ForgeExecutionResult | null;
  /**
   * What became of the checkpoint the run took first, when the error says:
   * deleted, as it wrote nothing — its mute refused, its Stop before its
   * first write —, or kept for what it may have written. A stopped run's
   * entry says it itself.
   */
  checkpoint?: RunCheckpointInfo;
}

/**
 * How long the run on screen has gone, by this machine's clock: when it
 * started, how long it was held paused, and whether it is paused now or has
 * ended.
 */
export interface ForgeRunClock {
  /** When the run was started, in milliseconds. */
  startedAt: number;
  /** How long it was held paused before the pause under way, in milliseconds. */
  pausedMs: number;
  /** When the pause under way began, or null while the run is not paused. */
  pausedSince: number | null;
  /** When the run ended — answered, or stopped by its error — or null while it goes on. */
  endedAt: number | null;
}

/**
 * How long a run has gone at `now`, in whole seconds, its pauses not counted:
 * frozen while it is paused, and once it has ended.
 */
export function runElapsedSeconds(clock: ForgeRunClock, now: number): number {
  const at = clock.pausedSince ?? clock.endedAt ?? now;
  return Math.max(0, Math.floor((at - clock.startedAt - clock.pausedMs) / 1000));
}

/**
 * The results screen a retry or a resume was started from, as it stood: the
 * statuses of the run it goes on from, on the graph and beyond it, the error
 * that run stopped on, and its log and clock. It starts from idle statuses and
 * an empty log, as every run does; refused, or stopped at its gate, it wrote
 * nothing, and the page goes back to the results it left, which still say what
 * failed.
 */
export interface ForgeRetryOrigin {
  /** Whether the run started from there retries that one, or takes it up where it stopped. */
  how: 'retry' | 'resume';
  /** As the run went by it: the fix a retry was sent with is that retry's. */
  config: ForgeConfig;
  graph: ForgeGraph | null;
  statusesBeyondGraph: Record<string, ForgeNodeStatus>;
  runError: ForgeRunError | null;
  stoppedAt: number | null;
  logs: ForgeLogEntry[];
  runClock: ForgeRunClock | null;
}

/** `clock` stopped now, unless it had stopped already. */
function endedClock(clock: ForgeRunClock | null): ForgeRunClock | null {
  return clock && clock.endedAt === null ? { ...clock, endedAt: Date.now() } : clock;
}

/** The calls a run taken up waits for, and when this page was told what is left of their time. */
export interface ForgeCallsAwaitedSince extends ForgeCallsAwaited {
  /** Epoch ms, by this machine's clock. */
  saidAt: number;
}

/** A `forge:progress` event of a run, as the store takes it. */
export interface ForgeProgressUpdate {
  /** The object the event is about. */
  objectName: string;
  /** Where the object stands. */
  status: ForgeNodeStatus;
  /** How far the object has gone, in percent, when the event says. */
  progress?: number;
  /** The executor's own line for the log, when it wrote one. */
  message?: string;
  /**
   * What the node turned out to hold, once the run has read it: its records
   * are those of every write of the object so far.
   */
  recordCount?: number;
  fieldCount?: number;
  createableFieldCount?: number;
  /** The requests the run has sent to Salesforce so far, when the run counts them. */
  apiCalls?: number;
  /** While the run copies its files, the one under way. */
  file?: ForgeFileUnderWay;
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/** Forge phase in the wizard flow. */
export type ForgePhase = 'input' | 'discovery' | 'review' | 'execution' | 'results';

/** Maximum number of results kept in history. */
const MAX_HISTORY = 50;

/** The code the extension sends a run a cancel stopped under, before or after it wrote. */
const RUN_CANCELLED = 'RUN_CANCELLED';

/** What the run throws once its user stopped it, in the host's English: the page has its words. */
const STOPPED_BY_ITS_USER = /^Forge execution was aborted by user request\./;

/**
 * Most log lines a run keeps. Forge can emit hundreds of them; without a cap
 * the array clones grow unbounded and the panel's re-render cost dominates.
 */
const MAX_LOGS = 500;

/** `logs` with `entry` appended, the oldest dropped past the cap. */
function withLogLine(logs: ForgeLogEntry[], entry: ForgeLogEntry): ForgeLogEntry[] {
  return logs.length >= MAX_LOGS
    ? [...logs.slice(logs.length - MAX_LOGS + 1), entry]
    : [...logs, entry];
}

/** How many log lines were made, for the id of the next. */
let logLinesMade = 0;

/**
 * A line for the run's log, stamped now, with an id no other line has: the
 * lines outlive the screen that shows them, and a counter kept by the screen
 * started again at each mount.
 */
export function forgeLogEntry(level: ForgeLogEntry['level'], message: string): ForgeLogEntry {
  logLinesMade += 1;
  return { id: `forge-log-${String(logLinesMade)}`, timestamp: Date.now(), level, message };
}

/**
 * How far a run has gone, in percent: the share of the graph's objects that
 * have settled. A node that was skipped or failed is finished with, so it
 * counts: dividing only the "done" nodes by the total left a completed run
 * showing 50% whenever half its objects had been skipped.
 *
 * A node a cancel stopped while it was written is not: the run never went
 * through it. It ended done, and a run stopped on its last object said it had
 * stopped at 100%.
 */
export function settledPercent(nodes: readonly ForgeGraphNode[]): number {
  if (nodes.length === 0) return 0;
  const settled = nodes.filter(
    (n) => n.status === 'done' || n.status === 'error' || n.status === 'skipped',
  ).length;
  return Math.round((settled / nodes.length) * 100);
}

/**
 * `node` put into the run or taken out of it by the user.
 *
 * Taken out, it is marked as the user's: the run then holds back what cannot
 * be written without it and says what that costs, where a node discovery left
 * out is only skipped. Put back, the mark goes. A node already where the user
 * puts it — an empty table discovery left out, under Deselect All — is left
 * as it is, so discovery's stay unmarked.
 */
function includedByUser(node: ForgeGraphNode, included: boolean): ForgeGraphNode {
  if (node.included === included) return node;
  if (!included) return { ...node, included: false, leftOutByUser: true };
  const back: ForgeGraphNode = { ...node, included: true };
  delete back.leftOutByUser;
  return back;
}

/**
 * `graph` with every node `excluded` names left out by the user: the objects
 * a run's config leaves out, put back on the graph a template or a past run
 * is discovered again with, as on the graph Review last showed.
 */
function withExcludedLeftOut(
  graph: ForgeGraph,
  excluded: readonly string[] | undefined,
): ForgeGraph {
  if (!excluded?.length) return graph;
  const names = new Set(excluded);
  return {
    ...graph,
    nodes: graph.nodes.map((n: ForgeGraphNode) =>
      names.has(n.objectApiName) ? includedByUser(n, false) : n,
    ),
  };
}

/**
 * `config` with its excluded objects following the nodes `changed` the user
 * just put in or took out: a node left out by the user is excluded, any other
 * is not. An excluded object the graph holds no node of stays excluded.
 */
function withExcludedFollowing(
  config: ForgeConfig | null,
  changed: readonly ForgeGraphNode[],
): ForgeConfig | null {
  if (!config) return config;
  return changed.reduce(
    (next, node) => withObjectExcluded(next, node.objectApiName, node.leftOutByUser === true),
    config,
  );
}

/**
 * `graph` with the node of `object` put in or left out as `config` now says:
 * a decision on the Gaps tab and the box of the graph are one choice.
 */
function graphFollowingExcluded(
  graph: ForgeGraph | null,
  config: ForgeConfig,
  object: string,
): ForgeGraph | null {
  if (!graph) return graph;
  const excluded = config.excludedObjects?.includes(object) === true;
  return {
    ...graph,
    nodes: graph.nodes.map((n: ForgeGraphNode) =>
      n.objectApiName === object && (n.leftOutByUser === true) !== excluded
        ? includedByUser(n, !excluded)
        : n,
    ),
  };
}

/** What `status` is once the run has ended: an object it was reading or writing is stopped, not under way. */
function endedStatus(status: ForgeNodeStatus): ForgeNodeStatus {
  return status === 'running' || status === 'scanning' ? 'stopped' : status;
}

/**
 * What the graph and the objects beyond it say of a run that stopped. The
 * objects under way when a session ended, or a call failed, stayed so: the
 * screen of a run that was over counted seven of them running.
 */
function endedStatuses(
  state: Pick<ForgeState, 'graph' | 'statusesBeyondGraph'>,
): Pick<ForgeState, 'graph' | 'statusesBeyondGraph'> {
  return {
    graph: state.graph && {
      ...state.graph,
      nodes: state.graph.nodes.map((node) => ({ ...node, status: endedStatus(node.status) })),
    },
    statusesBeyondGraph: Object.fromEntries(
      Object.entries(state.statusesBeyondGraph).map(([name, status]) => [
        name,
        endedStatus(status),
      ]),
    ),
  };
}

/** What a template chose of the personal fields, let go of. */
function withoutTemplateChoice(
  state: Pick<ForgeState, 'anonymizeChoicesFrom'>,
): Partial<ForgeState> {
  return {
    anonymizeFieldChoices: null,
    anonymizeChoicesOf: null,
    anonymizeChoicesFrom: null,
    // Its preset goes with it; one picked in Review is the user's own.
    ...(state.anonymizeChoicesFrom !== null ? { anonymizationPresetId: '' } : {}),
  };
}

/** `graph`, of the past run `run`, as the next run takes it: its personal fields to read again. */
function toReadAgain(
  state: Pick<ForgeState, 'config' | 'anonymizeChoicesFrom'>,
  run: ForgeExecutionResult,
  graph: ForgeGraph,
): Partial<ForgeState> {
  const left = leftAsReadBy(run, state.config);
  return {
    graph: withExcludedLeftOut(graphToReadAgain(graph), state.config?.excludedObjects),
    templateSetAside: null,
    templateNamedNone: null,
    presetSetAside: null,
    leftAsReadAgain: left,
    leftUnsaid: leftUnsaidBy(run, state.config),
    personalFieldsRead: { reading: true, notRead: [] },
    // The run takes the choices of the last one, not a template's.
    ...withoutTemplateChoice(state),
    // Review names no preset over fields it did not choose.
    ...(Object.keys(left).length === 0 ? { anonymizationPresetId: '' } : {}),
  };
}

/** Every node back to idle, keeping what discovery said went wrong with each. */
function idleNodes(nodes: ForgeGraphNode[]): ForgeGraphNode[] {
  return nodes.map((n: ForgeGraphNode) => ({
    ...n,
    status: 'idle' as ForgeNodeStatus,
    progress: 0,
    successCount: 0,
    failureCount: 0,
  }));
}

/**
 * The run's choice to copy the files of the records it clones, as Review
 * holds it. Off until the user turns it on, for every new run.
 */
export interface ForgeFileCopyChoice {
  /** Whether the run copies the files. */
  enabled: boolean;
  /** Largest file copied, in MB. */
  maxFileSizeMB: number;
  /** Whether the user accepted that files are copied as they are. */
  acceptedAsIs: boolean;
}

/** What a run was asked beside its config, as the page holds it: what it was not asked is off. */
function choicesOnPage({
  anonymizationRules,
  files,
  muteAutomation,
}: ForgeResumedChoices): Pick<ForgeState, 'anonymizationRules' | 'fileCopy' | 'muteAutomation'> {
  return {
    anonymizationRules: { ...FORGE_DEFAULT_ANONYMIZATION_RULES, ...anonymizationRules },
    fileCopy: files
      ? { enabled: true, maxFileSizeMB: files.maxFileSizeMB, acceptedAsIs: files.acceptedAsIs }
      : { ...NO_FILE_COPY },
    muteAutomation: muteAutomation === true,
  };
}

/** A request for the plan of the run on screen. */
export interface ForgePlanAsked {
  /** Its id, which its answer carries back. */
  requestId: string;
  /** Whether the run it was asked for reads every row before it writes one, which its order depends on. */
  readsFirst: boolean;
}

/** The choice a new run starts from: no file copied. */
const NO_FILE_COPY: ForgeFileCopyChoice = {
  enabled: false,
  maxFileSizeMB: FILE_COPY_DEFAULT_MAX_MB,
  acceptedAsIs: false,
};

/**
 * The reads of the target's gaps that have answered, by source, each with the
 * parts it could not read. A source absent from it has not been read yet.
 */
export type ForgeGapReads = Partial<Record<ForgeGapSource, ForgeTargetGaps['unread']>>;

/** The personal fields anonymized on each object, as a template keeps them. */
export type ForgeAnonymizeFieldChoice = ForgeTemplateFields;

/** Initial state values for reset. */
/** No gap read yet: a new config or a new run starts from nothing. */
const NO_GAPS: Readonly<Record<ForgeGapSource, ForgeGap[]>> = {
  metadata: [],
  simulation: [],
  rehearsal: [],
};

/** The orgs a clone of the whole org asked for again was run between, for the form to take. */
export interface ForgeWholeOrgAgain {
  sourceOrgId: string | undefined;
  targetOrgId: string | undefined;
}

/**
 * A table another page hands Forge, for the form to open on: a query of all
 * its records, between two orgs. Compare's Data section hands one the source
 * holds records of and the target none.
 */
export interface ForgeHandedOverTable {
  objectApiName: string;
  sourceOrgId: string;
  targetOrgId: string;
}

/**
 * The choices a template, or a past run put back in the form, set for the runs
 * started after it: what the form has no control for (`carriedChoices`), and
 * who set them. Those made on the graph of a run are not among them.
 */
export interface ForgeKeptChoices {
  choices: Partial<ForgeConfig>;
  by: 'template' | 'run';
  /** The template's name; '' for a past run. */
  name: string;
}

/**
 * The choices of the input form as they stood when it started a run, for it to
 * come back to: what the run's config does not say, or says otherwise — the
 * tab, the text typed under the others, a record limit of Smart, the AI draft.
 */
export interface ForgeFormLeft {
  inputMode: Exclude<ForgeInputMode, 'org'>;
  recordId: string;
  soqlQuery: string;
  before181Query: string | null;
  selectedTemplate: string;
  depth: ForgeDepth;
  customDepth: number;
  maxNodes: number | undefined;
  recordLimit: string;
  /** Whether Anonymize PII stands as someone chose it, or as a file left it off. */
  anonymizeChosen: boolean;
  anonymizeOffByFile: boolean;
  /** Off under a clone of the whole org, whose config does not say it. */
  expandOrphanParents: boolean;
  /** The file copy a template was saved with. */
  carriedFiles: { maxFileSizeMB: number } | null;
  /** Those a template or a past run set; absent or null for none. */
  keptChoices?: ForgeKeptChoices | null;
  ai: ForgeAIDraft;
  /** The records per object the run was sent with: Review may set another. */
  sentCap: number | undefined;
}

const INITIAL_STATE = {
  phase: 'input' as ForgePhase,
  config: null as ForgeConfig | null,
  formLeft: null as ForgeFormLeft | null,
  graph: null as ForgeGraph | null,
  statusesBeyondGraph: {} as Record<string, ForgeNodeStatus>,
  result: null as ForgeExecutionResult | null,
  templates: [] as ForgeTemplate[],
  history: [] as ForgeExecutionResult[],
  plan: null as ForgePlan | null,
  planError: null as string | null,
  planAsked: null as ForgePlanAsked | null,
  complianceReport: null as ComplianceReport | null,
  metadataDiffs: [] as MetadataDiffEntry[],
  gaps: { ...NO_GAPS },
  gapReads: {} as ForgeGapReads,
  anonymizationRules: { ...FORGE_DEFAULT_ANONYMIZATION_RULES },
  anonymizationPresetId: '',
  anonymizationPresetOf: 'standard' as RunAnonymizationMode,
  anonymizeFieldChoices: null as ForgeAnonymizeFieldChoice[] | null,
  anonymizeChoicesOf: null as RunAnonymizationMode | null,
  anonymizeChoicesFrom: null as string | null,
  templateSetAside: null as string | null,
  templateNamedNone: null as string | null,
  presetSetAside: null as string | null,
  leftAsReadAgain: null as Record<string, string[]> | null,
  leftUnsaid: null as Record<string, string[]> | null,
  personalFieldsRead: null as PersonalFieldsRead | null,
  fileCopy: { ...NO_FILE_COPY },
  muteAutomation: false,
  checkpointFirst: false,
  checkpointEstimate: null as RunCheckpointEstimate | null,
  logs: [] as ForgeLogEntry[],
  executionRequestId: null as string | null,
  stoppedAt: null as number | null,
  runError: null as ForgeRunError | null,
  runClock: null as ForgeRunClock | null,
  stopRequestedAt: null as number | null,
  apiCallsSoFar: null as number | null,
  fileUnderWay: null as ForgeFileUnderWay | null,
  runsEnded: 0,
  discoveryId: null as string | null,
  discoveryError: null as string | null,
  directDiscoveryId: null as string | null,
  directDiscoveryError: null as string | null,
  reviewSkipped: false,
  simulation: false,
  wholeOrgDryRun: null as ForgeWholeOrgDryRun | null,
  sampleOffer: null as WholeOrgSampleBudget | null,
  sampling: null as ForgeSamplingProgress | null,
  callsAwaited: null as ForgeCallsAwaitedSince | null,
  retrying: null as ForgeRetryOrigin | null,
  wholeOrgAgain: null as ForgeWholeOrgAgain | null,
  handedOverTable: null as ForgeHandedOverTable | null,
};

/** Forge state machine store — state and actions. */
export interface ForgeState {
  /** Current wizard phase. */
  phase: ForgePhase;
  /** Active forge configuration. */
  config: ForgeConfig | null;
  /**
   * The input form as it started the run the store holds, or null for a run
   * another screen set up: `setConfig` drops it, and the form keeps its own
   * right after (`keepForm`).
   */
  formLeft: ForgeFormLeft | null;
  /** Keep the input form as it starts a run. */
  keepForm: (left: ForgeFormLeft) => void;
  /** Dependency graph built from metadata scan. */
  graph: ForgeGraph | null;
  /**
   * The status the run on screen last reported of each object the graph holds
   * no node of, by API name: the catalog beyond the cap and the selling model
   * options a run adds to discovery's graph, a parent an orphan needed. The
   * results give such an object a row from what the run's result carries, and
   * this is the status it shows. Emptied as a run starts.
   */
  statusesBeyondGraph: Record<string, ForgeNodeStatus>;
  /** Result of the last execution. */
  result: ForgeExecutionResult | null;
  /** Available forge templates. */
  templates: ForgeTemplate[];
  /** Recent execution history, newest first. */
  history: ForgeExecutionResult[];
  /** Execution plan with waves. */
  plan: ForgePlan | null;
  /** Why the extension could not make the plan of the run on screen, or null. */
  planError: string | null;
  /** The last request for the plan of the run on screen, or null before one. */
  planAsked: ForgePlanAsked | null;
  /** Compliance report from Review phase. */
  complianceReport: ComplianceReport | null;
  /** Metadata diffs between source and target. */
  metadataDiffs: MetadataDiffEntry[];
  /**
   * What the target holds against the rows, per read that found it: its
   * metadata, a simulation, a rehearsal. The Gaps tab shows them merged
   * (`mergeGaps`); each read replaces only its own.
   */
  gaps: Record<ForgeGapSource, ForgeGap[]>;
  /**
   * Which reads of the gaps have answered, and what each could not read: the
   * Gaps tab tells a read that found nothing from one not made yet, and says
   * what a read left unread.
   */
  gapReads: ForgeGapReads;
  /** Anonymization rules per category. */
  anonymizationRules: Record<ForgeAnonymizationCategory, AnonymizationMethod>;
  /**
   * Id of the anonymization preset picked in Review, or '' for none.
   *
   * Held here rather than in the Review tab, so a run's results can save it
   * with the run as a template, and a template can bring it back.
   */
  anonymizationPresetId: string;
  /**
   * The mode of the run it was picked for: Review's, or the one a template
   * was saved from. A run in the mode `everything` sets one of `standard`
   * aside (`adoptDiscoveredGraph`), which knew none of what the mode adds.
   */
  anonymizationPresetOf: RunAnonymizationMode;
  /**
   * The personal fields a template anonymized on each object, or null: put
   * back on the graph its discovery answers with, after its preset
   * (`adoptDiscoveredGraph`). Set when a template is applied, cleared when a
   * past run is.
   */
  anonymizeFieldChoices: ForgeAnonymizeFieldChoice[] | null;
  /**
   * The mode whose fields the template chose its preset and its lists among
   * (`templateModeOf`), null when no template chose any. Chosen among what
   * `standard` finds, they are set aside by a run in the mode `everything`
   * (`adoptDiscoveredGraph`).
   */
  anonymizeChoicesOf: RunAnonymizationMode | null;
  /** The name of that template, null when it brought neither a preset nor fields. */
  anonymizeChoicesFrom: string | null;
  /**
   * The name of the template whose preset and fields the run of this graph
   * set aside (`adoptDiscoveredGraph`), null when it set none: Review and a
   * Clone directly's screen say it. The mode is known at Discover alone when
   * the setting is `ask`, once the template was applied.
   */
  templateSetAside: string | null;
  /** The name of the template whose lists that run set aside for naming no field at all, null when none. */
  templateNamedNone: string | null;
  /** The id of the preset picked on Review of another run that the run of this graph set aside, null when none. */
  presetSetAside: string | null;
  /**
   * The personal fields left as they are of the graph of a past run taken
   * again (`takeGraphAgain`), by object; null of any other graph.
   */
  leftAsReadAgain: Record<string, string[]> | null;
  /**
   * The personal fields that past run left and does not say who left, by
   * object (`leftUnsaidBy`): this run anonymizes them, and Review names them.
   */
  leftUnsaid: Record<string, string[]> | null;
  /**
   * Where the read of the personal fields of this graph stands, when no
   * discovery of this run named them: a past run's taken again, a starter
   * template's. Null of a graph just discovered, which came with them.
   */
  personalFieldsRead: PersonalFieldsRead | null;
  /**
   * Wait for the personal fields of the graph just set, which the extension
   * reads as it plans the run: its answer ends the wait, with the objects it
   * could not read.
   */
  awaitPersonalFields: () => void;
  /**
   * Keep the personal fields a template anonymized, with the mode it was
   * saved in and its name, or none (null).
   */
  setAnonymizeFieldChoices: (
    choices: ForgeAnonymizeFieldChoice[] | null,
    savedIn?: RunAnonymizationMode | null,
    template?: string | null,
  ) => void;
  /**
   * Let go of what a template chose of the personal fields, its preset and
   * its fields: the next run takes those discovery finds. Nothing when no
   * template chose any.
   */
  dropTemplateChoice: () => void;
  /**
   * Whether the run copies the files of the records it clones, how large a
   * file it copies, and whether the user accepted that files are copied as
   * they are. Kept apart from `config`: a template or a past run never brings
   * back the acceptance, which is given run by run.
   */
  fileCopy: ForgeFileCopyChoice;
  /**
   * Change the file choice. Turning the copy off takes the acceptance back:
   * turned on again, it is asked for again.
   */
  setFileCopy: (change: Partial<ForgeFileCopyChoice>) => void;
  /**
   * Whether the run mutes the target's automation through its own bypass, as
   * Review's box was left (`AutomationMuteBox`): sent with Execute, and with
   * a retry or a resume of the run started so. Kept apart from `config`, as
   * the files are: a template or a past run never brings it back, and a new
   * clone starts with it off.
   */
  muteAutomation: boolean;
  /** Tick or untick Review's box. */
  setMuteAutomation: (mute: boolean) => void;
  /**
   * Whether the run takes a checkpoint of what it writes before its first
   * write, as Review's option was left (`CheckpointFirstOption`): sent with
   * Execute and with Simulate, which says what it would hold and cost. Kept
   * apart from `config`, as the mute is: a template or a past run never
   * brings it back, and a new clone starts with it off. A retry or a resume
   * takes none of its own: it names the checkpoint of the run it takes up.
   */
  checkpointFirst: boolean;
  /** Tick or untick Review's option. */
  setCheckpointFirst: (first: boolean) => void;
  /**
   * What the last simulation said the checkpoint first would hold and cost,
   * for Review's option to say once the page is back there; null when none
   * was asked for it.
   */
  checkpointEstimate: RunCheckpointEstimate | null;
  /**
   * Id of the forge:execute request that started the run on screen, or null.
   * The extension correlates the run's progress, result and error to it.
   */
  executionRequestId: string | null;
  /**
   * Record the id of the forge:execute request that started the run: a new
   * run, which starts with none of the last one's log lines, error or stop.
   */
  setExecutionRequestId: (requestId: string | null) => void;
  /**
   * Why the run on screen stopped, when an error ended it rather than its
   * answer, or null.
   *
   * Kept here, as its answer is: the execution screen that showed the error
   * went with the page, and came back as a run under way.
   */
  runError: ForgeRunError | null;
  /**
   * Take a `forge:progress` event: when it reports on the run on screen, set
   * its object's status and counts and log it. An event of another request,
   * or one that comes once the run was left or had stopped, changes nothing.
   *
   * @param requestId - The request the event correlates to.
   * @param update - What the event says of its object.
   */
  takeProgress: (requestId: unknown, update: ForgeProgressUpdate) => void;
  /**
   * Take the extension's error for a `forge:execute` request: when it ends
   * the run on screen, keep why, what it had written if the error says, and
   * where it stopped, and log it. An error of another request, or one that
   * comes once the run was left, changes nothing.
   *
   * @param requestId - The request the error correlates to.
   * @param message - What went wrong.
   * @param stoppedRun - What the run had written, when the error carries it.
   * @param code - The kind of failure, when the error carries it.
   * @param checkpoint - What became of the checkpoint the run took first, when the error says.
   */
  failRun: (
    requestId: unknown,
    message: string,
    stoppedRun: ForgeExecutionResult | undefined,
    code?: string,
    checkpoint?: RunCheckpointInfo,
  ) => void;
  /** Show the results of what the run that stopped had written, when its error said. */
  showStoppedRun: () => void;
  /**
   * Leave the run that stopped for the Review it was started from, with the
   * graph as discovery left it for the next run. Nothing for a retry or a
   * resume, which goes back to its results (`backToResults`): run from Review,
   * the clone writes a second time what the run it goes on from wrote.
   */
  reviewAgain: () => void;
  /**
   * The results screen a retry or a resume was started from, as it stood,
   * while it is on screen; null for any other run. Set as it starts, and
   * dropped as the next run starts or it ends.
   */
  retrying: ForgeRetryOrigin | null;
  /** Mark the run just started as one that goes on from the results `from` showed. */
  markRetry: (from: ForgeRetryOrigin) => void;
  /**
   * Leave a retry or a resume that stopped for the results it was started
   * from, as they stood: the run it goes on from is still the one to retry, to
   * take up or to take back. Nothing for any other run, or one that has not
   * stopped.
   */
  backToResults: () => void;
  /**
   * Leave the results of a simulation for Review, the graph as discovery left
   * it and the gaps the simulation found kept, to decide on them and run.
   */
  reviewSimulation: () => void;
  /**
   * How long the run on screen has gone, or null while none was started.
   *
   * Kept here, not by the execution screen: left and come back to, the
   * screen's own clock started again at 0:00, and a paused run read as
   * forging, with Pause to press again.
   */
  runClock: ForgeRunClock | null;
  /** Hold the run on screen: its clock stands still until it is resumed. */
  pauseRun: () => void;
  /** Let the run on screen go on: its clock goes on from where it stood. */
  resumeRun: () => void;
  /**
   * When the user asked the run on screen to stop, by this machine's clock, or
   * null while no stop is asked of it or it has answered.
   *
   * A run stops once the step under way is done, then says what it wrote. The
   * screen used to leave for the input screen as the abort was sent: the
   * answer that said what the run had written came to no screen, and the
   * recent runs, read as that screen came, were read before the run was kept.
   * Kept as a time, not a flag: a stop that goes unanswered has a way out
   * once it has waited long enough, however often the screen was left and
   * came back meanwhile.
   */
  stopRequestedAt: number | null;
  /** Ask the run on screen to stop, while it goes on; nothing once it has ended. */
  requestStop: () => void;
  /**
   * The calls the run on screen has made so far, as its last progress event
   * counted them, or null until one does. Kept here, as its log is: the
   * screen left and come back to shows the calls where they stand.
   */
  apiCallsSoFar: number | null;
  /** The file the run on screen is copying, as its last progress event says; null outside that step. */
  fileUnderWay: ForgeFileUnderWay | null;
  /**
   * Leave a run asked to stop that has not answered, for the input screen.
   * Its answer, should it come, changes nothing on screen: the run is in the
   * recent runs by then, which are read again as it ends.
   */
  leaveStoppingRun: () => void;
  /**
   * How many runs this panel has heard end — its own or another panel's,
   * answered or stopped by an error. Each is in the extension's history by
   * then: the recent runs are read again at every change.
   */
  runsEnded: number;
  /**
   * How far the last run had gone when it was stopped, in percent, or null.
   *
   * Kept here because the screen that ran it can be left and come back to:
   * the page says it stopped from a region that outlives the phase, as the
   * results screen says a run finished.
   */
  stoppedAt: number | null;
  /** Record where a run stopped, or clear it (null). */
  setStoppedAt: (percent: number | null) => void;
  /**
   * The `forge:discover` request whose graph the discovery screen waits on, by
   * its id, or null once it has answered or failed, or was left. Its answer
   * and its error are taken by `pages/Forge/directRun.ts`, page or no page, as
   * a Clone directly's are, and kept here for the screen. A Clone directly's
   * discovery is `directDiscoveryId`'s.
   */
  discoveryId: string | null;
  /**
   * Why the discovery the screen waited on failed, kept for the screen until
   * the user leaves it or discovers again: it may come while the page is away.
   */
  discoveryError: string | null;
  /**
   * Make the discovery about to be sent, request `discoveryId`, the one whose
   * graph the screen shows and Review then sends. Only its answer counts from
   * now on: an earlier discovery's, answering late, would put another graph in
   * place of the one asked for, and a Clone directly waiting on one starts no
   * run. The error the last one ended on goes.
   */
  awaitDiscovery: (discoveryId: string) => void;
  /**
   * Take the answer to request `requestId` for the discovery the screen waits
   * on, clearing the wait: said once. Nothing for another request — another
   * panel's, or a discovery since replaced — nor once the flow has left the
   * discovery.
   *
   * @returns whether the answer is the awaited discovery's.
   */
  takeDiscovery: (requestId: unknown) => boolean;
  /** The discovery the screen waits on, request `requestId`, failed with `message`. */
  failDiscovery: (requestId: unknown, message: string) => void;
  /**
   * Stop waiting on the discovery, and drop the error it ended on: the user
   * left it. Its answer, should it come, is no longer taken.
   */
  settleDiscovery: () => void;
  /**
   * The `forge:discover` request a Clone directly waits on, by its id, or
   * null. Once that discovery answers, the run starts on its graph, with no
   * stop on the discovery and Review screens, whether the Forge page is on
   * screen or not (`pages/Forge/directRun.ts`). A discovery that fails or is
   * left starts none.
   */
  directDiscoveryId: string | null;
  /**
   * Why the discovery of a Clone directly failed, kept for the discovery
   * screen until the user leaves it or starts again: an error that comes
   * while the page is away would show on no screen, and the page would come
   * back to a spinner with no discovery behind it.
   */
  directDiscoveryError: string | null;
  /**
   * Make the discovery about to be sent, request `discoveryId`, a Clone
   * directly's. The graph an earlier discovery left goes: the discovery screen
   * waits on the new one instead of drawing the old one meanwhile, and the run
   * is only ever of the graph this discovery answers with. A discovery waited
   * on before it is not any more, nor is the error it ended on kept.
   */
  awaitDirectRun: (discoveryId: string) => void;
  /**
   * Have the Clone directly wait on one request more before its run: the read
   * of how the source org classifies the fields of the graph its discovery
   * answered with, request `requestId`. The graph stays, the run to be sent
   * with what that read says of it.
   */
  awaitDirectClassification: (requestId: string) => void;
  /**
   * Take the answer to request `requestId` for the Clone directly waiting on
   * it, clearing the wait: said once. Nothing while none waits, for another
   * request, or once the flow has left the discovery.
   *
   * @returns whether the answer is the waiting Clone directly's.
   */
  takeDirectDiscovery: (requestId: unknown) => boolean;
  /** The discovery a Clone directly waits on, request `requestId`, failed with `message`. */
  failDirectDiscovery: (requestId: unknown, message: string) => void;
  /**
   * Drop the Clone directly the discovery was started for, and the error its
   * discovery ended on: the user left the discovery.
   *
   * @returns whether one was waiting.
   */
  settleDirectRun: () => boolean;
  /**
   * Whether the run on screen was started without Review (Clone directly).
   * Set as such a run starts; a run started from Review has it off.
   */
  reviewSkipped: boolean;
  /** Mark the run just started as one that skipped Review. */
  markReviewSkipped: () => void;
  /**
   * Whether the run on screen is a simulation (Review's Simulate): it reads
   * and checks every record as a real run would, and writes nothing. Set as
   * such a run starts; a run started otherwise has it off.
   */
  simulation: boolean;
  /** Mark the run just started as a simulation. */
  markSimulation: () => void;
  /**
   * What the dry run of a clone of the whole org on screen said at the gate
   * it stopped at: what it would write, take and leave out, and every refusal
   * its run would meet. Null for every other run, and once a run starts.
   */
  wholeOrgDryRun: ForgeWholeOrgDryRun | null;
  /**
   * Of the dry run on screen of a clone of every record of the whole org
   * whose records take more data storage than the target has left, what a
   * sample of it may take: the offer to copy a sample that fits instead.
   * Null otherwise, and once a run starts.
   */
  sampleOffer: WholeOrgSampleBudget | null;
  /**
   * Where the drawing of the sample of the run on screen stands, before its
   * gate: it reads the source for minutes, and writes no object meanwhile.
   * Null for any other run, and once the run reports on its first object or
   * answers.
   */
  sampling: ForgeSamplingProgress | null;
  /**
   * Of a run taken up, the calls the part before it left under way, which its
   * target may still be running and the run waits for before it writes. Null
   * once the wait is over, and for any other run.
   */
  callsAwaited: ForgeCallsAwaitedSince | null;
  /**
   * Copy a sample of the whole org that fits the target, with `options`, or
   * every record (`undefined`), as Review's choice says: the config keeps
   * what Review has read, as `updateConfig` does. A sample copies no file:
   * the copy of the files goes off with its acceptance. Only on a clone of
   * the whole org: one walked from a root has no sample to copy.
   */
  setSample: (options: ForgeSampleOptions | undefined) => void;
  /**
   * The offer of a sample taken, from the results of a simulation of every
   * record: back to Review, the run set to copy a sample at its defaults.
   */
  copySampleInstead: () => void;

  /** Set the forge configuration. */
  setConfig: (config: ForgeConfig) => void;
  /** Set the dependency graph. */
  setGraph: (graph: ForgeGraph) => void;
  /**
   * Take the graph of a past run again, discovery skipped: its personal fields
   * are read again for this run (`graphToReadAgain`), and those the person took
   * out of that run stay out, of a run in the same mode (`leftAsReadBy`).
   */
  takeGraphAgain: (run: ForgeExecutionResult) => void;
  /**
   * Hold a run of the history as the results screen holds the one it shows:
   * its config between its own two orgs, its graph as it left each object
   * (`graph`), and what it was asked beside its config. A retry or a resume
   * goes from there, and comes back there when it is refused. Nothing, and
   * false, for a run recorded without its config or an org.
   */
  openRun: (run: ForgeExecutionResult, graph: ForgeGraph) => boolean;
  /** Transition to a new wizard phase. */
  setPhase: (phase: ForgePhase) => void;
  /**
   * Update a node's status and optionally its progress; for an object the
   * graph holds no node of, keep its status in `statusesBeyondGraph`.
   */
  updateNodeStatus: (objectName: string, status: ForgeNodeStatus, progress?: number) => void;
  /**
   * Put every node back to idle, so a new run does not inherit the last one's
   * statuses, keeping what discovery said went wrong with each.
   */
  resetNodeStatuses: () => void;
  /** Record what a node turned out to hold, once the run has read it. */
  updateNodeCounts: (
    objectName: string,
    counts: { recordCount?: number; fieldCount?: number; createableFieldCount?: number },
  ) => void;
  /**
   * Take the personal fields the extension read for the nodes that say nothing
   * of their fields — a starter template's, the last run's graph taken again —,
   * selected when the run anonymizes, leaving every other node, and everything
   * else set on these, as it is (`withPersonalFieldsRead`).
   */
  fillPersonalFields: (described: ForgeGraph) => void;
  /**
   * Take how the source org classifies the fields of the run's objects: each
   * field it classifies becomes a personal field of its node, selected when
   * the run anonymizes (`withForgeClassification`).
   *
   * @param objects - The objects it was read for, kept with it.
   */
  applyOrgClassification: (read: ForgeClassificationResult, objects?: readonly string[]) => void;
  /** Toggle whether a node is included in execution. */
  toggleNodeIncluded: (objectName: string) => void;
  /**
   * Set the included flag of the named nodes, leaving every other node as it
   * is. Select All / Deselect All pass the nodes the search currently shows.
   */
  setNodesIncluded: (objectNames: readonly string[], included: boolean) => void;
  /** Toggle a field in a node's anonymizeFields list. */
  toggleAnonymizeField: (objectName: string, fieldName: string) => void;
  /**
   * Turn anonymization on or off for the run Review shows: its config says
   * so, and a node that selects no field yet is given its personal fields, as
   * discovery selects them when the run anonymizes. Turning it on meant going
   * back to the form and discovering again.
   */
  setAnonymizePII: (on: boolean) => void;
  /** Apply a curated anonymization preset (replaces anonymizeFields per object). */
  applyAnonymizationPreset: (
    rules: ReadonlyArray<{ objectApiName: string; fieldNames: readonly string[] }>,
  ) => void;
  /**
   * Take the extension's answer to a `forge:execute` request: when it answers
   * the run on screen, keep its result and show the results. An answer to
   * another request, or one that comes once the run was left, changes nothing.
   *
   * @param requestId - The request the answer correlates to.
   * @param result - The run's result, when the answer carries one.
   * @param wholeOrgDryRun - Of the dry run of a clone of the whole org, what
   *   it said at its gate.
   */
  finishRun: (
    requestId: unknown,
    result: ForgeExecutionResult | undefined,
    wholeOrgDryRun?: ForgeWholeOrgDryRun,
    sampleOffer?: WholeOrgSampleBudget,
  ) => void;
  /**
   * Take what a run taken up from its journal was begun with: resumed from
   * the history, the page held its config alone, and a retry of the run went
   * without its files, its mute and its anonymization methods.
   */
  takeResumedChoices: (requestId: unknown, choices: ForgeResumedChoices | undefined) => void;
  /** Replace the template list with the one the extension keeps. */
  setTemplates: (templates: ForgeTemplate[]) => void;
  /** Add a saved template, or replace the one with the same id. */
  upsertTemplate: (template: ForgeTemplate) => void;
  /** Remove a template by id. */
  removeTemplate: (id: string) => void;
  /** Set the execution plan. */
  setPlan: (plan: ForgePlan) => void;
  /** A plan was asked for: the one shown was made for another order, and only its answer is taken. */
  awaitPlan: (requestId: string, readsFirst: boolean) => void;
  /** Set the compliance report. */
  setComplianceReport: (report: ComplianceReport | null) => void;
  /** Set metadata diffs. */
  setMetadataDiffs: (diffs: MetadataDiffEntry[]) => void;
  /**
   * Replace the gaps one read found, leaving the others' as they are, and
   * record that it answered, with the parts it could not read.
   */
  setGaps: (source: ForgeGapSource, gaps: ForgeGap[], unread?: ForgeTargetGaps['unread']) => void;
  /**
   * Record the decision `choice` on `gap` in the config, in place of the one
   * that answered it, or take that one back (null). Nothing else goes: the
   * plan, the diffs and the gaps read stay, where `setConfig` starts a new
   * run from nothing. Leaving the object out leaves its node out of the graph,
   * and taking that back puts it in again.
   */
  decideGap: (gap: ForgeGap, choice: ForgeGapChoice | null) => void;
  /** Take back a decision the config holds, as `decideGap` takes one back. */
  undoDecision: (kept: ForgeKeptDecision) => void;
  /**
   * Change the config as `change` says — a field left out, a filter, a cap, an
   * owner or a field mapped on Review's Controls tab — keeping what Review has
   * read: the plan, the diffs and the gaps stay, as `decideGap` keeps them,
   * where `setConfig` starts a new run from nothing. No config, no change.
   */
  updateConfig: (change: (config: ForgeConfig) => ForgeConfig) => void;
  /** Set an anonymization rule for a category. */
  setAnonymizationRule: (category: ForgeAnonymizationCategory, method: AnonymizationMethod) => void;
  /** Set the method of every category a template names, leaving the others as they are. */
  setAnonymizationRules: (
    rules: Partial<Record<ForgeAnonymizationCategory, AnonymizationMethod>>,
  ) => void;
  /**
   * Record the preset picked in Review ('' for none).
   *
   * @param savedIn - The mode of the run a template saved it from; left out,
   *   that of the run under review.
   */
  setAnonymizationPresetId: (presetId: string, savedIn?: RunAnonymizationMode) => void;
  /** Execution log entries (persisted across phase transitions). */
  logs: ForgeLogEntry[];
  /** Append a log entry. */
  addLog: (entry: ForgeLogEntry) => void;
  /** Soft reset: clear result/graph/plan/compliance/diffs but keep config/templates/history/rules. Go to input phase. */
  forgeAgain: () => void;
  /**
   * A clone of the whole org asked for again from its results, for the form
   * to open on: the ALL chip and the orgs it ran between. Null once the form
   * took it, or when none was asked for.
   */
  wholeOrgAgain: ForgeWholeOrgAgain | null;
  /**
   * Go back to the input, as {@link forgeAgain} does, with ALL and the orgs
   * of the run on screen handed to the form: the org is discovered again.
   */
  cloneWholeOrgAgain: (orgs: ForgeWholeOrgAgain) => void;
  /** What a clone of the whole org asked for again hands the form, once: null after. */
  takeWholeOrgAgain: () => ForgeWholeOrgAgain | null;
  /**
   * A table handed over by another page, for the form to open on. Null once
   * the form took it, or when none was handed over.
   */
  handedOverTable: ForgeHandedOverTable | null;
  /**
   * Go back to the input, as {@link forgeAgain} does, with no run of its own
   * to come back to, and hand the form a query of all the records of a
   * table, between two orgs.
   */
  handOverTable: (table: ForgeHandedOverTable) => void;
  /** What a table handed over gives the form, once: null after. */
  takeHandedOverTable: () => ForgeHandedOverTable | null;
  /** Reset the store to its initial state. */
  reset: () => void;
}

/*
 * Whether a message correlated to `requestId` is the run on screen's. Every
 * panel receives every forge message, so it is only when it correlates to the
 * request that started the run; and a run left before it ended — back on
 * the input screen, or its results already shown — has no screen to show it
 * on.
 */
function ofRunOnScreen(state: ForgeState, requestId: unknown): boolean {
  return (
    state.executionRequestId !== null &&
    requestId === state.executionRequestId &&
    state.phase === 'execution'
  );
}

/** Zustand store for forge (Smart Clone) state management. */
export const useForgeStore = create<ForgeState>((set, get) => ({
  ...INITIAL_STATE,

  setConfig(config: ForgeConfig): void {
    // A new run starts with no file copied: the choice and its acceptance
    // belong to the run they were made for. Nor does it clone directly
    // unless it is asked to, after this.
    set({
      config,
      formLeft: null,
      plan: null,
      planError: null,
      planAsked: null,
      complianceReport: null,
      metadataDiffs: [],
      gaps: { ...NO_GAPS },
      gapReads: {},
      result: null,
      fileCopy: { ...NO_FILE_COPY },
      muteAutomation: false,
      checkpointFirst: false,
      checkpointEstimate: null,
      discoveryId: null,
      discoveryError: null,
      directDiscoveryId: null,
      directDiscoveryError: null,
    });
    // Why another run stopped at its gate is that run's.
    useForgeRunGateStore.getState().clear();
  },

  keepForm(formLeft: ForgeFormLeft): void {
    set({ formLeft });
  },

  awaitDiscovery(discoveryId: string): void {
    set({
      discoveryId,
      discoveryError: null,
      directDiscoveryId: null,
      directDiscoveryError: null,
    });
  },

  takeDiscovery(requestId: unknown): boolean {
    const state = get();
    if (state.discoveryId === null || requestId !== state.discoveryId) return false;
    set({ discoveryId: null });
    return state.phase === 'discovery';
  },

  failDiscovery(requestId: unknown, message: string): void {
    const state = get();
    if (state.discoveryId === null || requestId !== state.discoveryId) return;
    set({ discoveryId: null, discoveryError: message });
  },

  settleDiscovery(): void {
    set({ discoveryId: null, discoveryError: null });
  },

  awaitDirectRun(discoveryId: string): void {
    set({
      directDiscoveryId: discoveryId,
      directDiscoveryError: null,
      discoveryId: null,
      discoveryError: null,
      graph: null,
      statusesBeyondGraph: {},
    });
  },

  awaitDirectClassification(requestId: string): void {
    set({ directDiscoveryId: requestId });
  },

  takeDirectDiscovery(requestId: unknown): boolean {
    const state = get();
    if (state.directDiscoveryId === null || requestId !== state.directDiscoveryId) return false;
    set({ directDiscoveryId: null });
    return state.phase === 'discovery';
  },

  failDirectDiscovery(requestId: unknown, message: string): void {
    const state = get();
    if (state.directDiscoveryId === null || requestId !== state.directDiscoveryId) return;
    set({ directDiscoveryId: null, directDiscoveryError: message });
  },

  settleDirectRun(): boolean {
    const pending = get().directDiscoveryId !== null;
    set({ directDiscoveryId: null, directDiscoveryError: null });
    return pending;
  },

  markReviewSkipped(): void {
    set({ reviewSkipped: true });
  },

  markSimulation(): void {
    set({ simulation: true });
  },

  markRetry(from: ForgeRetryOrigin): void {
    set({ retrying: from });
  },

  setFileCopy(change: Partial<ForgeFileCopyChoice>): void {
    set((state) => {
      const next = { ...state.fileCopy, ...change };
      return { fileCopy: next.enabled ? next : { ...next, acceptedAsIs: false } };
    });
  },

  setMuteAutomation(muteAutomation: boolean): void {
    set({ muteAutomation });
  },

  setCheckpointFirst(checkpointFirst: boolean): void {
    set({ checkpointFirst });
  },

  setGraph(graph: ForgeGraph): void {
    set((state) => ({
      graph: withExcludedLeftOut(graph, state.config?.excludedObjects),
      templateSetAside: null,
      templateNamedNone: null,
      presetSetAside: null,
      leftAsReadAgain: null,
      leftUnsaid: null,
      personalFieldsRead: null,
    }));
  },

  awaitPersonalFields(): void {
    set({ personalFieldsRead: { reading: true, notRead: [] } });
  },

  takeGraphAgain(run: ForgeExecutionResult): void {
    set((state) => toReadAgain(state, run, run.graph));
  },

  openRun(run: ForgeExecutionResult, graph: ForgeGraph): boolean {
    const { config, sourceOrgId, targetOrgId } = run;
    if (!config || !sourceOrgId || !targetOrgId) return false;
    get().setConfig({ ...config, sourceOrgId, targetOrgId });
    get().setGraph(graph);
    get().setExecutionRequestId(null);
    set({
      result: run,
      statusesBeyondGraph: {},
      ...choicesOnPage(run.choices ?? {}),
    });
    return true;
  },

  setPhase(phase: ForgePhase): void {
    set({ phase });
  },

  /*
   * The execution screen used to clear the log and the stop as it mounted:
   * left and come back to, it cleared those of the run it was showing. A run
   * starts here, once, whichever button sent it: why the one before stopped at
   * its gate goes with it.
   */
  setExecutionRequestId(executionRequestId: string | null): void {
    useForgeRunGateStore.getState().clear();
    set({
      executionRequestId,
      logs: [],
      runError: null,
      stoppedAt: null,
      stopRequestedAt: null,
      apiCallsSoFar: null,
      fileUnderWay: null,
      reviewSkipped: false,
      simulation: false,
      wholeOrgDryRun: null,
      sampleOffer: null,
      sampling: null,
      callsAwaited: null,
      retrying: null,
      runClock:
        executionRequestId === null
          ? null
          : { startedAt: Date.now(), pausedMs: 0, pausedSince: null, endedAt: null },
    });
  },

  pauseRun(): void {
    set((state) => {
      const clock = state.runClock;
      if (!clock || clock.pausedSince !== null || clock.endedAt !== null) return state;
      if (state.phase !== 'execution' || state.runError || state.stopRequestedAt !== null) {
        return state;
      }
      return { runClock: { ...clock, pausedSince: Date.now() } };
    });
  },

  resumeRun(): void {
    set((state) => {
      const clock = state.runClock;
      if (!clock || clock.pausedSince === null || clock.endedAt !== null) return state;
      return {
        runClock: {
          ...clock,
          pausedMs: clock.pausedMs + (Date.now() - clock.pausedSince),
          pausedSince: null,
        },
      };
    });
  },

  requestStop(): void {
    set((state) => {
      if (state.phase !== 'execution' || state.executionRequestId === null) return state;
      if (state.runError || (state.runClock !== null && state.runClock.endedAt !== null)) {
        return state;
      }
      // Asked once: asked again, the wait for its answer would start over.
      if (state.stopRequestedAt !== null) return state;
      return { stopRequestedAt: Date.now() };
    });
  },

  /*
   * Only from a run asked to stop that has not answered. STOPPING... used to
   * have no way out: a run whose answer never came held the page on it until
   * the panel was closed. A run under way has no other screen to be stopped
   * from, and one that answered has its own way on.
   */
  leaveStoppingRun(): void {
    const state = get();
    if (state.phase !== 'execution' || state.stopRequestedAt === null || state.runError) return;
    state.forgeAgain();
  },

  /*
   * The only listener for these events lived in the execution screen, and
   * left with it: back on the page, the objects stood where they had stood
   * when it was left, and the log started empty.
   */
  takeProgress(requestId: unknown, update: ForgeProgressUpdate): void {
    const state = get();
    // The extension flushes the last throttled event after the error: the
    // run has ended by then.
    if (!ofRunOnScreen(state, requestId) || state.runError) return;
    // The drawing of a sample is over once the run reports on an object.
    if (state.sampling) set({ sampling: null });
    const { objectName, status, progress } = update;
    state.updateNodeStatus(objectName, status, progress);
    // Counts ride the same event once the run has read the object: the
    // records of every write of it so far, which the extension adds up, in
    // place of discovery's count. An event that knows none leaves the node's
    // own alone.
    state.updateNodeCounts(objectName, {
      recordCount: update.recordCount,
      fieldCount: update.fieldCount,
      createableFieldCount: update.createableFieldCount,
    });
    // A node a cancel stopped is a warning, as the abort that stopped it is:
    // its line, which says what it never sent, is under Warnings beside it.
    const line = forgeLogEntry(
      status === 'error' ? 'error' : status === 'stopped' ? 'warn' : 'info',
      update.message ??
        `${withColon(objectName)} ${i18n.t(`forgeRun.nodeStatus.${status}`)}${
          progress !== undefined ? ` (${formatPercent(progress)})` : ''
        }`,
    );
    const { apiCalls } = update;
    set((s) => ({
      logs: withLogLine(s.logs, line),
      fileUnderWay: update.file ?? null,
      // The calls counted so far ride every event of a run that counts them.
      ...(apiCalls !== undefined ? { apiCallsSoFar: apiCalls } : {}),
    }));
  },

  failRun(
    requestId: unknown,
    message: string,
    stoppedRun: ForgeExecutionResult | undefined,
    code?: string,
    checkpoint?: RunCheckpointInfo,
  ): void {
    set((state) => {
      if (!ofRunOnScreen(state, requestId) || state.runError) return state;
      return {
        runError: {
          message,
          ...(code ? { code } : {}),
          ...(code === RUN_CANCELLED ? { cancelled: true as const } : {}),
          stoppedRun: stoppedRun ?? null,
          ...(checkpoint ? { checkpoint } : {}),
        },
        // Said by the page, whose region outlives the screen: where it stopped.
        stoppedAt: settledPercent(state.graph?.nodes ?? []),
        ...endedStatuses(state),
        logs: withLogLine(state.logs, forgeLogEntry('error', message)),
        // An abort asked for is answered here, with what the run wrote.
        stopRequestedAt: null,
        runClock: endedClock(state.runClock),
        sampling: null,
        callsAwaited: null,
      };
    });
  },

  /*
   * What the run wrote is known to the last record, as the history keeps it:
   * the results show it as they show a finished run, with its Id map and its
   * errors, and say why it stopped.
   */
  showStoppedRun(): void {
    set((state) => {
      const stopped = state.runError?.stoppedRun;
      if (!stopped || state.phase !== 'execution') return state;
      return {
        phase: 'results' as ForgePhase,
        result: stopped,
        graph: withFieldsOfRun(state.graph, stopped),
        history: [stopped, ...state.history].slice(0, MAX_HISTORY),
      };
    });
  },

  /*
   * Only from a run that stopped: leaving a run under way for Review would
   * leave it writing with no screen to stop it from. The statuses it left on
   * the graph are not the next run's, and Review draws them.
   */
  reviewAgain(): void {
    set((state) => {
      if (state.phase !== 'execution' || !state.runError || state.retrying) return state;
      return {
        phase: 'review' as ForgePhase,
        runError: null,
        runClock: null,
        ...(state.graph ? { graph: { ...state.graph, nodes: idleNodes(state.graph.nodes) } } : {}),
        statusesBeyondGraph: {},
      };
    });
  },

  /*
   * Only from a retry or a resume that stopped, with the results it was
   * started from still held: refused, or stopped at its gate, it wrote
   * nothing, and Review, where any other stopped run goes back to, would start
   * a new clone over the records the run it goes on from wrote, the retry and
   * its removal gone.
   */
  backToResults(): void {
    set((state) => {
      const from = state.retrying;
      if (state.phase !== 'execution' || !state.runError || !from || !state.result) return state;
      return {
        phase: 'results' as ForgePhase,
        config: from.config,
        graph: from.graph,
        statusesBeyondGraph: from.statusesBeyondGraph,
        runError: from.runError,
        stoppedAt: from.stoppedAt,
        logs: from.logs,
        runClock: from.runClock,
        retrying: null,
      };
    });
  },

  /*
   * Only from a simulation's results: a real run's records are in the target,
   * and Review would start another over them. The gaps stay, the simulation's
   * among them: they are what Review is gone back to for.
   */
  reviewSimulation(): void {
    set((state) => {
      if (state.phase !== 'results' || state.result?.dryRun !== true) return state;
      return {
        phase: 'review' as ForgePhase,
        result: null,
        runClock: null,
        simulation: false,
        wholeOrgDryRun: null,
        sampleOffer: null,
        ...(state.graph ? { graph: { ...state.graph, nodes: idleNodes(state.graph.nodes) } } : {}),
        statusesBeyondGraph: {},
      };
    });
  },

  setStoppedAt(stoppedAt: number | null): void {
    set({ stoppedAt });
  },

  updateNodeStatus(objectName: string, status: ForgeNodeStatus, progress?: number): void {
    set((state) => {
      if (!state.graph) return state;
      // An object the run adds to the graph reports as the others do, and its
      // status used to go nowhere: its row on the results had none to show.
      if (!state.graph.nodes.some((n: ForgeGraphNode) => n.objectApiName === objectName)) {
        return { statusesBeyondGraph: { ...state.statusesBeyondGraph, [objectName]: status } };
      }
      return {
        graph: {
          ...state.graph,
          nodes: updateGraphNodeStatus(state.graph.nodes, objectName, status, progress),
        },
      };
    });
  },

  /*
   * The store outlives a run: it is not persisted, but it lives as long as the
   * panel does. Nothing cleared the node statuses when a run started, so after
   * an abort or a failed run the next one opened on the previous statuses —
   * two nodes "done", two "queued", 50%, nothing in flight — and stayed there
   * through the whole opening phase, which emits no event. The elapsed clock
   * ran while the counters sat still, which is also why the remaining-time
   * estimate (elapsed x remaining / done) read exactly the elapsed time.
   *
   * A node's errors are discovery's — its describe or its count failed — and
   * stay: a run reports its own in its result, never on the nodes. Wiped here,
   * the results listed every object the org would not count (NOACCESS, "does
   * not support query") with no error at all.
   */
  resetNodeStatuses(): void {
    set((state) => {
      if (!state.graph) return state;
      return {
        graph: { ...state.graph, nodes: idleNodes(state.graph.nodes) },
        statusesBeyondGraph: {},
      };
    });
  },

  /*
   * A graph built from a template starts every count at zero and nothing ever
   * filled them in, so the cards claimed "0 records, 0 fields" about objects
   * being cloned. The executor knows them once it has read the node; only the
   * counts it sends are written, so a status-only event leaves them alone.
   */
  updateNodeCounts(objectName, counts): void {
    set((state) => {
      if (!state.graph) return state;
      const given = Object.fromEntries(
        Object.entries(counts).filter(([, value]) => typeof value === 'number'),
      );
      if (Object.keys(given).length === 0) return state;
      return {
        graph: {
          ...state.graph,
          nodes: state.graph.nodes.map((n: ForgeGraphNode) =>
            n.objectApiName === objectName ? { ...n, ...given } : n,
          ),
        },
      };
    });
  },

  fillPersonalFields(described: ForgeGraph): void {
    set((state) =>
      state.graph
        ? {
            graph: withPersonalFieldsRead(
              state.graph,
              described,
              state.config?.anonymizePII === true,
              state.leftAsReadAgain ?? undefined,
            ),
          }
        : state,
    );
  },

  applyOrgClassification(read: ForgeClassificationResult, objects?: readonly string[]): void {
    set((state) =>
      state.graph
        ? {
            graph: withForgeClassification(
              state.graph,
              withClassificationBefore(
                state.graph.classification,
                forgeClassificationInMode(read, state.config?.anonymizationMode),
                objects,
              ),
              state.config?.anonymizePII === true,
              // What the last run left as it was, its graph taken again; or the template,
              // unless the mode sets its choices aside, as `adoptDiscoveredGraph` does.
              state.leftAsReadAgain ??
                (state.config?.anonymizationMode === 'everything' &&
                state.anonymizeChoicesOf === 'standard'
                  ? undefined
                  : forgeTemplateFieldsAsRead(state.anonymizeFieldChoices)),
            ),
          }
        : state,
    );
  },

  toggleNodeIncluded(objectName: string): void {
    set((state) => {
      if (!state.graph) return state;
      const nodes = state.graph.nodes.map((n: ForgeGraphNode) =>
        n.objectApiName === objectName ? includedByUser(n, !n.included) : n,
      );
      return {
        graph: { ...state.graph, nodes },
        // The config says which objects the run leaves out: a template saved
        // from it, and the Gaps tab, read them there.
        config: withExcludedFollowing(
          state.config,
          nodes.filter((n: ForgeGraphNode) => n.objectApiName === objectName),
        ),
      };
    });
  },

  setNodesIncluded(objectNames: readonly string[], included: boolean): void {
    const names = new Set(objectNames);
    set((state) => {
      if (!state.graph) return state;
      const nodes = state.graph.nodes.map((n: ForgeGraphNode) =>
        names.has(n.objectApiName) ? includedByUser(n, included) : n,
      );
      return {
        graph: { ...state.graph, nodes },
        config: withExcludedFollowing(
          state.config,
          nodes.filter((n: ForgeGraphNode) => names.has(n.objectApiName)),
        ),
      };
    });
  },

  setAnonymizePII(on: boolean): void {
    set((state) => {
      if (!state.config) return state;
      const config = { ...state.config, anonymizePII: on };
      if (!on || !state.graph) return { config };
      return {
        config,
        graph: {
          ...state.graph,
          nodes: state.graph.nodes.map((n: ForgeGraphNode) =>
            n.anonymizeFields.length > 0 || n.piiFields.length === 0
              ? n
              : { ...n, anonymizeFields: [...n.piiFields] },
          ),
        },
      };
    });
  },

  toggleAnonymizeField(objectName: string, fieldName: string): void {
    set((state) => {
      if (!state.graph) return state;
      return {
        graph: {
          ...state.graph,
          nodes: state.graph.nodes.map((n: ForgeGraphNode) => {
            if (n.objectApiName !== objectName) return n;
            const anonymizeFields = n.anonymizeFields.includes(fieldName)
              ? n.anonymizeFields.filter((f: string) => f !== fieldName)
              : [...n.anonymizeFields, fieldName];
            return { ...n, anonymizeFields };
          }),
        },
      };
    });
  },

  applyAnonymizationPreset(
    rules: ReadonlyArray<{ objectApiName: string; fieldNames: readonly string[] }>,
  ): void {
    set((state) => {
      if (!state.graph) return state;
      const ruleByObject = new Map<string, readonly string[]>();
      for (const r of rules) ruleByObject.set(r.objectApiName, r.fieldNames);
      return {
        graph: {
          ...state.graph,
          nodes: state.graph.nodes.map((n: ForgeGraphNode) => {
            const fields = ruleByObject.get(n.objectApiName);
            if (!fields) return n;
            // Intersect preset rules with the PII fields actually detected
            // on this node — never add a field the source schema doesn't expose.
            const detected = new Set(n.piiFields);
            const next = fields.filter((f) => detected.has(f));
            return { ...n, anonymizeFields: next };
          }),
        },
      };
    });
  },

  finishRun(
    requestId: unknown,
    result: ForgeExecutionResult | undefined,
    wholeOrgDryRun?: ForgeWholeOrgDryRun,
    sampleOffer?: WholeOrgSampleBudget,
  ): void {
    set((state) => {
      if (!ofRunOnScreen(state, requestId)) return state;
      // An answer with no result leaves none on screen: a retry's would
      // otherwise show the run it retried. One that comes after an abort was
      // asked for is of a run that finished before the abort reached it.
      // A simulation wrote nothing, and the history keeps none: what it says
      // is the gaps it found, which Review's Gaps tab shows with the others.
      if (result?.dryRun === true) {
        return {
          phase: 'results' as ForgePhase,
          result,
          stopRequestedAt: null,
          runClock: endedClock(state.runClock),
          gaps: { ...state.gaps, simulation: result.gaps ?? [] },
          // Back on Review, the option says what this simulation found.
          checkpointEstimate: runCheckpointEstimateOf(result.checkpoint) ?? null,
          wholeOrgDryRun: wholeOrgDryRun ?? null,
          // A sample is offered of a simulation of every record alone.
          sampleOffer: wholeOrgDryRun && sampleOffer ? sampleOffer : null,
          sampling: null,
          callsAwaited: null,
        };
      }
      return {
        phase: 'results' as ForgePhase,
        result: result ?? null,
        graph: withFieldsOfRun(state.graph, result),
        stopRequestedAt: null,
        runClock: endedClock(state.runClock),
        sampling: null,
        callsAwaited: null,
        // A retry that answered is the run on screen now: its results replace
        // the ones it was started from.
        retrying: null,
        ...(result ? { history: [result, ...state.history].slice(0, MAX_HISTORY) } : {}),
      };
    });
  },

  takeResumedChoices(requestId: unknown, choices: ForgeResumedChoices | undefined): void {
    if (!choices) return;
    set((state) => (ofRunOnScreen(state, requestId) ? choicesOnPage(choices) : state));
  },

  setTemplates(templates: ForgeTemplate[]): void {
    set({ templates });
  },

  upsertTemplate(template: ForgeTemplate): void {
    set((state) => ({
      templates: state.templates.some((t: ForgeTemplate) => t.id === template.id)
        ? state.templates.map((t: ForgeTemplate) => (t.id === template.id ? template : t))
        : [...state.templates, template],
    }));
  },

  /*
   * By id: templates were removed by name, so deleting one of two templates
   * that shared a name took both off the list.
   */
  removeTemplate(id: string): void {
    set((state) => ({
      templates: state.templates.filter((t: ForgeTemplate) => t.id !== id),
    }));
  },

  setPlan(plan: ForgePlan): void {
    set({ plan });
  },

  awaitPlan(requestId: string, readsFirst: boolean): void {
    set(({ personalFieldsRead: read }) => ({
      plan: null,
      planError: null,
      planAsked: { requestId, readsFirst },
      // Each plan reads again the objects the one before could not.
      ...(read && read.notRead.length > 0
        ? { personalFieldsRead: { ...read, reading: true } }
        : {}),
    }));
  },

  setComplianceReport(report: ComplianceReport | null): void {
    set({ complianceReport: report });
  },

  setMetadataDiffs(diffs: MetadataDiffEntry[]): void {
    set({ metadataDiffs: diffs });
  },

  setGaps(source: ForgeGapSource, gaps: ForgeGap[], unread: ForgeTargetGaps['unread'] = []): void {
    set((state) => ({
      gaps: { ...state.gaps, [source]: gaps },
      gapReads: { ...state.gapReads, [source]: unread },
    }));
  },

  decideGap(gap: ForgeGap, choice: ForgeGapChoice | null): void {
    set((state) => {
      if (!state.config) return state;
      // Among the gaps the tab shows: the decision of one is not another's.
      const read = gapsToShow(state.gaps, objectsLeftOut(state.config, state.graph));
      const config = choice
        ? withGapDecision(state.config, gap, choice, read)
        : withoutGapDecision(state.config, gap, read);
      return { config, graph: graphFollowingExcluded(state.graph, config, gap.objectApiName) };
    });
  },

  undoDecision(kept: ForgeKeptDecision): void {
    set((state) => {
      if (!state.config) return state;
      const config = withoutKept(state.config, kept);
      return {
        config,
        graph:
          kept.kind === 'object_excluded'
            ? graphFollowingExcluded(state.graph, config, kept.object)
            : state.graph,
      };
    });
  },

  updateConfig(change: (config: ForgeConfig) => ForgeConfig): void {
    set((state) => (state.config ? { config: change(state.config) } : state));
  },

  setSample(options: ForgeSampleOptions | undefined): void {
    set((state) => {
      const { config } = state;
      if (!config || config.inputMode !== 'org' || config.depth !== 'all') return state;
      if (options === undefined) {
        const everyRecord = { ...config };
        delete everyRecord.sample;
        return { config: everyRecord };
      }
      return {
        config: { ...config, sample: options },
        // The extension refuses a sample with files: which files it would
        // copy, and what they would take, is not drawn.
        fileCopy: { ...state.fileCopy, enabled: false, acceptedAsIs: false },
      };
    });
  },

  copySampleInstead(): void {
    if (get().phase !== 'results') return;
    get().reviewSimulation();
    get().setSample({});
  },

  setAnonymizationRule(category: ForgeAnonymizationCategory, method: AnonymizationMethod): void {
    set((state) => ({
      anonymizationRules: {
        ...state.anonymizationRules,
        [category]: method,
      },
    }));
  },

  setAnonymizationRules(
    rules: Partial<Record<ForgeAnonymizationCategory, AnonymizationMethod>>,
  ): void {
    set((state) => ({ anonymizationRules: { ...state.anonymizationRules, ...rules } }));
  },

  setAnonymizationPresetId(anonymizationPresetId: string, savedIn?: RunAnonymizationMode): void {
    set((state) => ({
      anonymizationPresetId,
      anonymizationPresetOf: savedIn ?? state.config?.anonymizationMode ?? 'standard',
    }));
  },

  setAnonymizeFieldChoices(
    anonymizeFieldChoices: ForgeAnonymizeFieldChoice[] | null,
    anonymizeChoicesOf: RunAnonymizationMode | null = null,
    anonymizeChoicesFrom: string | null = null,
  ): void {
    set({ anonymizeFieldChoices, anonymizeChoicesOf, anonymizeChoicesFrom });
  },

  dropTemplateChoice(): void {
    set(withoutTemplateChoice);
  },

  addLog(entry: ForgeLogEntry): void {
    set((state) => ({ logs: withLogLine(state.logs, entry) }));
  },

  forgeAgain(): void {
    set({
      phase: 'input' as ForgePhase,
      graph: null,
      statusesBeyondGraph: {},
      result: null,
      plan: null,
      planError: null,
      planAsked: null,
      complianceReport: null,
      metadataDiffs: [],
      gaps: { ...NO_GAPS },
      gapReads: {},
      logs: [],
      stoppedAt: null,
      runError: null,
      runClock: null,
      stopRequestedAt: null,
      fileCopy: { ...NO_FILE_COPY },
      muteAutomation: false,
      checkpointFirst: false,
      checkpointEstimate: null,
      discoveryId: null,
      discoveryError: null,
      directDiscoveryId: null,
      directDiscoveryError: null,
      reviewSkipped: false,
      retrying: null,
      personalFieldsRead: null,
      // Preserve: config, templates, history, anonymizationRules, anonymizationPresetId
    });
    useForgeRunGateStore.getState().clear();
  },

  /*
   * The graph the history keeps of a clone of the whole org has no relations,
   * and a run of it is refused (GRAPH_WITHOUT_EDGES): Retry offered from its
   * results was refused every time. The form keeps its fields to itself, so
   * the run's ALL and orgs are handed over, as the Home hero hands a record.
   */
  cloneWholeOrgAgain(orgs: ForgeWholeOrgAgain): void {
    get().forgeAgain();
    set({ formLeft: null, wholeOrgAgain: { ...orgs } });
  },

  takeWholeOrgAgain(): ForgeWholeOrgAgain | null {
    const handedOver = get().wholeOrgAgain;
    if (handedOver) set({ wholeOrgAgain: null });
    return handedOver;
  },

  /*
   * The run the store held is no longer the one the form opens on: kept, a
   * clone of the whole org would have come back with its ALL chip over the
   * table's query (`wholeOrgOfTheRun`).
   */
  handOverTable(table: ForgeHandedOverTable): void {
    get().forgeAgain();
    set({ config: null, formLeft: null, wholeOrgAgain: null, handedOverTable: { ...table } });
  },

  takeHandedOverTable(): ForgeHandedOverTable | null {
    const handedOver = get().handedOverTable;
    if (handedOver) set({ handedOverTable: null });
    return handedOver;
  },

  reset(): void {
    set({ ...INITIAL_STATE, templates: [], history: [], logs: [] });
    useForgeRunGateStore.getState().clear();
  },
}));

/**
 * A `forge:progress` payload as the store takes it, or null when it names no
 * object or no status a node can have.
 */
function progressUpdate(payload: unknown): ForgeProgressUpdate | null {
  if (!payload || typeof payload !== 'object') return null;
  const event = payload as Record<string, unknown>;
  const { status } = event;
  if (
    typeof event.objectName !== 'string' ||
    event.objectName === '' ||
    !isForgeNodeStatus(status)
  ) {
    return null;
  }
  const count = (value: unknown): number | undefined =>
    typeof value === 'number' ? value : undefined;
  return {
    objectName: event.objectName,
    status,
    progress: count(event.progress),
    message: typeof event.message === 'string' ? event.message : undefined,
    recordCount: count(event.recordCount),
    fieldCount: count(event.fieldCount),
    createableFieldCount: count(event.createableFieldCount),
    apiCalls: count(event.apiCalls),
    file: fileUnderWayOf(event.file),
  };
}

/** The file a progress event says is under way, or none when it says no place. */
function fileUnderWayOf(value: unknown): ForgeFileUnderWay | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { at, of } = value as Record<string, unknown>;
  if (typeof at !== 'number') return undefined;
  return { at, ...(typeof of === 'number' ? { of } : {}) };
}

/**
 * What the dry run of a clone of the whole org said at its gate, read as the
 * untrusted field of a message it is: undefined unless it holds the lists and
 * totals the page reads it by.
 */
function wholeOrgDryRunOf(value: unknown): ForgeWholeOrgDryRun | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const dry = value as Record<string, unknown>;
  const leftOut = dry.leftOut as Record<string, unknown> | undefined;
  const read =
    Array.isArray(dry.wouldInsert) &&
    Array.isArray(dry.wouldBeRefused) &&
    Array.isArray(dry.personalAsIs) &&
    typeof dry.totalRows === 'number' &&
    typeof dry.durationSeconds === 'number' &&
    typeof dry.targetRequests === 'object' &&
    dry.targetRequests !== null &&
    typeof dry.sourceRequests === 'object' &&
    dry.sourceRequests !== null &&
    typeof dry.storage === 'object' &&
    dry.storage !== null &&
    typeof leftOut === 'object' &&
    leftOut !== null &&
    Array.isArray(leftOut.objects) &&
    Array.isArray(leftOut.counts);
  return read ? (value as ForgeWholeOrgDryRun) : undefined;
}

/** The steps the drawing of a sample goes through, as `ForgeSamplingProgress` names them. */
const SAMPLING_STEPS: ReadonlySet<string> = new Set([
  'counting',
  'drawing',
  'closing',
  'fitting',
  'saving',
]);

/**
 * The calls a run taken up waits for, read as the untrusted payload of a
 * message: null once it names none, undefined unless it counts what is left.
 */
function callsAwaitedOf(value: unknown): ForgeCallsAwaitedSince | null | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { objects, leftMs } = value as Record<string, unknown>;
  if (!Array.isArray(objects) || typeof leftMs !== 'number' || !Number.isFinite(leftMs)) {
    return undefined;
  }
  const named = (objects as unknown[]).flatMap((entry) => {
    const { objectApiName, rows } = (entry ?? {}) as Record<string, unknown>;
    return typeof objectApiName === 'string' && typeof rows === 'number'
      ? [{ objectApiName, rows }]
      : [];
  });
  return named.length > 0 ? { objects: named, leftMs, saidAt: Date.now() } : null;
}

/**
 * Where the drawing of a sample stands, read as the untrusted payload of a
 * message: undefined unless it names a step and counts what it read.
 */
function samplingProgressOf(value: unknown): ForgeSamplingProgress | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const event = value as Record<string, unknown>;
  const count = (key: string): number | undefined =>
    typeof event[key] === 'number' && Number.isFinite(event[key]) ? event[key] : undefined;
  const rows = count('rows');
  const requests = count('requests');
  if (typeof event.step !== 'string' || !SAMPLING_STEPS.has(event.step)) return undefined;
  if (rows === undefined || requests === undefined) return undefined;
  const done = count('done');
  const total = count('total');
  const pricedAt = count('pricedAt');
  return {
    step: event.step as ForgeSamplingProgress['step'],
    ...(typeof event.objectApiName === 'string' && event.objectApiName !== ''
      ? { objectApiName: event.objectApiName }
      : {}),
    ...(done !== undefined ? { done } : {}),
    ...(total !== undefined ? { total } : {}),
    rows,
    requests,
    ...(pricedAt !== undefined ? { pricedAt } : {}),
  };
}

/**
 * What a sample of the whole org may take, read as the untrusted field of a
 * message: undefined unless it holds the bytes and the bound that gives them.
 */
export function sampleBudgetOf(value: unknown): WholeOrgSampleBudget | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const budget = value as Record<string, unknown>;
  return typeof budget.bytes === 'number' &&
    Number.isFinite(budget.bytes) &&
    typeof budget.limitedBy === 'string'
    ? (value as WholeOrgSampleBudget)
    : undefined;
}

/**
 * What the extension says of a run — its progress, its answer, its error —
 * taken here rather than by a screen.
 *
 * A run's last steps — the lookups filled in last, the files, the statuses
 * given back, reading back when the target dated its writes — come after its
 * last object's event, and its answer carries what the whole run did. The
 * only listener for that answer lived in the execution screen, which left
 * for the results as soon as the last object settled and took the listener
 * with it: an answer later than its exit was dropped, and the results showed
 * no record inserted, no rate from the records read and no Id map. The run's
 * progress and its error went the same way whenever the page was left while
 * the run went on. The store outlives every screen of the page, and the page
 * itself.
 */
function takeRunMessage(event: MessageEvent): void {
  // SECURITY: Validate origin — only accept messages from the VSCode webview host.
  if (event.origin && !event.origin.startsWith('vscode-webview://')) return;
  const data = event.data as
    | { type?: unknown; correlationId?: unknown; payload?: unknown }
    | null
    | undefined;
  if (!data || typeof data !== 'object') return;
  const store = useForgeStore.getState();
  if (data.type === 'forge:progress') {
    const update = progressUpdate(data.payload);
    if (update) store.takeProgress(data.correlationId, update);
    return;
  }
  if (data.type === 'forge:sampling:progress') {
    const sampling = samplingProgressOf(data.payload);
    if (sampling && ofRunOnScreen(store, data.correlationId) && !store.runError) {
      useForgeStore.setState({ sampling });
    }
    return;
  }
  if (data.type === 'forge:calls-awaited') {
    const callsAwaited = callsAwaitedOf(data.payload);
    if (callsAwaited !== undefined && ofRunOnScreen(store, data.correlationId) && !store.runError) {
      useForgeStore.setState({ callsAwaited });
    }
    return;
  }
  if (data.type !== 'forge:execute:response' && data.type !== 'forge:execute:error') return;
  // Whichever run it ends, this panel's or another's, the extension keeps it
  // in its history before it says so: the recent runs are read again.
  useForgeStore.setState((state) => ({ runsEnded: state.runsEnded + 1 }));
  if (data.type === 'forge:execute:response') {
    const payload = data.payload as
      | {
          result?: ForgeExecutionResult;
          choices?: ForgeResumedChoices;
          wholeOrgDryRun?: unknown;
          sampleOffer?: unknown;
        }
      | undefined;
    store.takeResumedChoices(data.correlationId, payload?.choices);
    store.finishRun(
      data.correlationId,
      payload?.result,
      wholeOrgDryRunOf(payload?.wholeOrgDryRun),
      sampleBudgetOf(payload?.sampleOffer),
    );
  } else {
    const payload = (data.payload ?? {}) as {
      message?: unknown;
      code?: unknown;
      result?: unknown;
      choices?: ForgeResumedChoices;
      checkpoint?: unknown;
      writing?: unknown;
      callsRunning?: unknown;
      connection?: unknown;
    };
    store.takeResumedChoices(data.correlationId, payload.choices);
    // The code says what kind of failure it was, whatever words the message
    // has: dropped here, nothing past the store could tell a refusal before
    // the run from a failure during it.
    const code = typeof payload.code === 'string' && payload.code !== '' ? payload.code : undefined;
    const said =
      typeof payload.message === 'string' && payload.message !== '' ? payload.message : undefined;
    // A mute refused before the first write, in the interface language: the
    // host words it in English. So a run refused for its emails, once its
    // lease left a sender running: the host's words name the command line's
    // flag. So a resume or a retry that waits for a run still writing, named
    // with how to stop it, or for a call its target may still be running.
    // So a connection that failed, whose host names the org in English, and
    // the target a run lost part way. Every other code keeps the page it has.
    const message =
      targetLostWords(payload, (key, options) => i18n.t(key, options)) ??
      muteRefusalWords(code, said, (key, options) => i18n.t(key, options)) ??
      runWritingSentence(payload.writing, (key, options) => i18n.t(key, options)) ??
      callsHoldWords(payload.callsRunning, 'retry', (key, options) => i18n.t(key, options)) ??
      (code === 'EMAILS_NOT_ACCEPTED' || payload.connection !== undefined
        ? panelRefusalWords(code, payload, (key, options) => i18n.t(key, options))
        : undefined) ??
      endedSessionWords(payload, (key, options) => i18n.t(key, options)) ??
      (code === RUN_CANCELLED && said !== undefined && STOPPED_BY_ITS_USER.test(said)
        ? i18n.t('forgeRun.runCancelled')
        : said) ??
      i18n.t('forge.executeFailed');
    const stoppedRun =
      payload.result && typeof payload.result === 'object'
        ? (payload.result as ForgeExecutionResult)
        : undefined;
    store.failRun(
      data.correlationId,
      message,
      stoppedRun,
      code,
      runCheckpointOf(payload.checkpoint),
    );
  }
}

/**
 * The plan the extension made of the run under review, or why it could not:
 * taken here rather than by the Review screen.
 *
 * The input step asks for the plan as it moves the page to Review, and the
 * Review screen comes in a chunk of its own: a plan answered before that
 * chunk had loaded found no listener, and Review read "Generating execution
 * plan…" for good. Every panel receives every panel's messages: only the
 * answer to the last plan asked for here is taken, a run started before it
 * came included, for Review to show once gone back to.
 */
function takePlanMessage(event: MessageEvent): void {
  // SECURITY: Validate origin — only accept messages from the VSCode webview host.
  if (event.origin && !event.origin.startsWith('vscode-webview://')) return;
  const data = event.data as
    | { type?: unknown; correlationId?: unknown; payload?: unknown }
    | null
    | undefined;
  if (!data || typeof data !== 'object') return;
  if (data.type !== 'forge:plan:response' && data.type !== 'forge:plan:error') return;
  const store = useForgeStore.getState();
  const asked = store.planAsked?.requestId;
  if (asked === undefined || data.correlationId !== asked) return;
  if (data.type === 'forge:plan:error') {
    const payload = (data.payload ?? {}) as { message?: unknown };
    useForgeStore.setState({
      planError:
        codedErrorWords(payload, (key, options) => i18n.t(key, options)) ??
        (typeof payload.message === 'string' ? payload.message : ''),
      ...withPersonalFieldsReadEnded(store),
    });
    return;
  }
  const payload = (data.payload ?? {}) as Partial<ForgePlanResponse['payload']>;
  if (!payload.plan) return;
  // A starter template's graph comes back with the personal fields its
  // objects hold: built without discovery, it named none, and the
  // Anonymization tab counted zero with the toggle on.
  store.setPlan(payload.plan);
  // Waited for, they are taken wherever the page is: left with Back before
  // they came, Review said on its return that the graph names none.
  if (payload.graph && (store.phase === 'review' || store.personalFieldsRead?.reading)) {
    store.fillPersonalFields(payload.graph);
  }
  useForgeStore.setState({
    planError: null,
    ...withPersonalFieldsReadEnded(store, payload.personalFieldsNotRead ?? []),
  });
}

/** The end of the read of the personal fields the plan was asked with, when one was waited for. */
function withPersonalFieldsReadEnded(
  { personalFieldsRead: read, graph }: ForgeState,
  notRead?: readonly string[],
): Pick<ForgeState, 'personalFieldsRead'> | Record<string, never> {
  return read?.reading ? { personalFieldsRead: personalFieldsReadAfter(read, graph, notRead) } : {};
}

/**
 * Whether the run on screen is held, as the extension says it: paused, or let
 * go on, from Live Operations as from its own page, which said it paused
 * while it wrote, and running while it waited. One the extension did not
 * find under way — its question to Production Guard still open — is not held.
 */
function takeRunHeld(event: MessageEvent): void {
  // SECURITY: Validate origin — only accept messages from the VSCode webview host.
  if (event.origin && !event.origin.startsWith('vscode-webview://')) return;
  const data = event.data as
    | { type?: unknown; payload?: Partial<RunPauseAnswer> }
    | null
    | undefined;
  if (!data || typeof data !== 'object') return;
  if (data.type !== 'forge:pause:response' && data.type !== 'forge:resume:response') return;
  const { requestId, success, paused } = data.payload ?? {};
  const store = useForgeStore.getState();
  if (store.executionRequestId === null || requestId !== store.executionRequestId) return;
  if (success === true && paused === true) store.pauseRun();
  else store.resumeRun();
}

/** What the store takes of the extension's messages, whatever screen is shown. */
function takeMessage(event: MessageEvent): void {
  takeRunMessage(event);
  takeRunHeld(event);
  takePlanMessage(event);
}

// HMR-safe listener registration, as the CDC stores do it: re-imported by a
// hot replace, the module would otherwise stack a listener per reload and
// take every message once per copy.
let runListenerRegistered = false;
function registerRunListener(): void {
  if (runListenerRegistered || typeof window === 'undefined') return;
  runListenerRegistered = true;
  window.addEventListener('message', takeMessage);
  if (typeof import.meta !== 'undefined' && import.meta.hot) {
    import.meta.hot.dispose(() => {
      window.removeEventListener('message', takeMessage);
      runListenerRegistered = false;
    });
  }
}
registerRunListener();
