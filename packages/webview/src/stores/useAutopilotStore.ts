import { create } from 'zustand';
import type {
  AutopilotCompleted,
  AutopilotGraph,
  AutopilotNode,
  AutopilotObjectListing,
  AutopilotOneLineTexts,
  AutopilotPlanDuplicateRules,
  AutopilotPlanPicklists,
  AutopilotPlanRequiredFields,
  AutopilotPlanValidationRules,
  AutopilotPlanWriteGate,
  EarlierCopies,
  EarlierRunsUnread,
  ExecutionPlan,
  ComplianceFrameworkType,
  RunCheckpointInfo,
} from '@sandforge/shared';
import { updateGraphNodeStatus, updateGraphNodeProgress } from '../utils/graphStoreUtils';

/** The rows of a plan its run reads and does not write, each kind beside its counts. */
export interface PlanRowsLeftOut {
  /** The relations of emails left out for want of an address, in none of the plan's counts. */
  withoutAddress?: number;
  /** Those of somebody neither the plan nor the target holds, in none of them either. */
  untied?: number;
  /** Of those counted, how many may be of somebody the target does not hold, at most. */
  mayBeUntied?: number;
  /** What the run leaves to the platform of each object, in none of the counts. */
  leftToThePlatform?: ReadonlyArray<{ objectApiName: string; rows: number }>;
}

/**
 * What a node came to once it settled: the records the target refused and
 * why, the records it already held and linked to, the statuses given back to
 * records born a draft, the lookups filled once what they point at was in, and
 * the records left out because the platform writes them, or what they depend
 * on, itself. A field the message did not carry is left alone.
 */
export type NodeOutcome = Partial<
  Pick<
    AutopilotNode,
    | 'failureCount'
    | 'linkedCount'
    | 'mayHaveWritten'
    | 'refusals'
    | 'statusesApplied'
    | 'statusRefusals'
    | 'lookupsFilled'
    | 'lookupRefusals'
    | 'leftToThePlatform'
    | 'emailRelationsUntied'
    | 'emailRelationsWithoutAddress'
    | 'namingUsers'
    | 'currenciesReplaced'
    | 'pricesSettled'
    | 'listPricesLeftOut'
    | 'pricesAtStandard'
    | 'picklistValuesChanged'
    | 'cutSinceFit'
    | 'recordTypeGiven'
    | 'sentAgainForALock'
    | 'writtenWithoutFields'
    | 'elapsedMs'
  >
>;

/** The statuses a node of a run ends on. */
export type NodeFinishStatus = Extract<AutopilotNode['status'], 'completed' | 'failed' | 'skipped'>;

/**
 * When a node of the run settled, and on what: the time the host stamped on
 * the message that settled it, in epoch milliseconds. The compliance report's
 * timeline is built from these alone; it stamped every object with the time
 * it was drawn, the same for all and moving on every redraw, and called a
 * node still writing "Completed".
 */
export interface NodeFinish {
  readonly status: NodeFinishStatus;
  readonly at: number;
}

/**
 * Autopilot wizard step. The compliance framework had a step of its own,
 * whose default copied every email and phone number as read; it is now an
 * advanced choice on the review step, beside the neutralization a run makes
 * by default.
 */
export type AutopilotStep = 'connect' | 'objects' | 'review' | 'executing' | 'completed';

/** Execution status */
export type ExecutionStatus =
  | 'idle'
  | 'scanning'
  | 'planning'
  | 'executing'
  | 'paused'
  | 'completed'
  | 'failed';

/** Live statistics during execution */
export interface LiveStats {
  recordsProcessed: number;
  recordsTotal: number;
  apiCallsUsed: number;
  apiCallsEstimated: number;
  /** How long the run took, as its end says it; 0 before. */
  elapsedMs: number;
  /** The wave under way, counted from 1, the last once the run ended; 0 before. */
  currentWave: number;
  totalWaves: number;
}

/**
 * The run that ended, as what it took first and a rewind's mark read it. Kept
 * here, not on the page: "Rewind to before this run…" leaves the page, which
 * comes back to the run it left, with the rewind to mark on it.
 */
export interface AutopilotRunEnd {
  /** The org it wrote to, by its id in this machine's registry. */
  orgId: string;
  startedAt: string;
  endedAt: string;
  /** The objects it set out to write. */
  objects: string[];
  /** What became of the checkpoint it took first; absent when it took none. */
  checkpoint?: RunCheckpointInfo;
}

/** The run under way. */
export interface AutopilotRunUnderWay {
  /**
   * The id of its `autopilot:execute` request, under which the extension
   * registers it: what Stop names, and what its end answers.
   */
  requestId: string;
  /** When it was sent, in epoch milliseconds. */
  sentAt: number;
  /** When it announced its first object, its checks and questions behind it; absent before. */
  startedAt?: number;
}

/** Default live stats values */
const DEFAULT_LIVE_STATS: LiveStats = {
  recordsProcessed: 0,
  recordsTotal: 0,
  apiCallsUsed: 0,
  apiCallsEstimated: 0,
  elapsedMs: 0,
  currentWave: 0,
  totalWaves: 0,
};

/** Initial state values for reset */
const INITIAL_STATE = {
  step: 'connect' as AutopilotStep,
  sourceOrgId: null as string | null,
  targetOrgId: null as string | null,
  selectedObjects: [] as string[],
  objectListing: null as AutopilotObjectListing[] | null,
  objectCounts: {} as Record<string, number>,
  complianceFramework: 'none' as ComplianceFrameworkType,
  neutralizeContactPoints: true,
  muteAutomation: false,
  checkpointFirst: false,
  runEnd: null as AutopilotRunEnd | null,
  run: null as AutopilotRunUnderWay | null,
  runOutcome: null as AutopilotCompleted['payload'] | null,
  graph: null as AutopilotGraph | null,
  graphAsPlanned: null as AutopilotGraph | null,
  plan: null as ExecutionPlan | null,
  writeGate: null as AutopilotPlanWriteGate | null,
  validationRules: null as AutopilotPlanValidationRules | null,
  duplicateRules: null as AutopilotPlanDuplicateRules | null,
  earlierCopies: null as EarlierCopies | null,
  earlierRunsUnread: null as EarlierRunsUnread | null,
  requiredInTarget: null as AutopilotPlanRequiredFields | null,
  /** The picklist values of the plan the target does not take, or null. */
  picklistValues: null as AutopilotPlanPicklists | null,
  rowsLeftOut: null,
  oneLineTexts: null as AutopilotOneLineTexts | null,
  executionStatus: 'idle' as ExecutionStatus,
  selectedNodeName: null as string | null,
  liveStats: { ...DEFAULT_LIVE_STATS },
  errors: [] as string[],
  nodeFinishes: {} as Record<string, NodeFinish>,
};

/** Autopilot store state and actions */
export interface AutopilotState {
  /** Current wizard step */
  step: AutopilotStep;
  /** Source org identifier */
  sourceOrgId: string | null;
  /** Target org identifier */
  targetOrgId: string | null;
  /** Selected Salesforce object API names */
  selectedObjects: string[];
  /**
   * The objects the source offers, as its global describe lists them: what
   * the object step chooses from. Null before the first listing.
   */
  objectListing: AutopilotObjectListing[] | null;
  /** Records per listed object, as counted once the object is picked. */
  objectCounts: Record<string, number>;
  /** Active compliance framework */
  complianceFramework: ComplianceFrameworkType;
  /**
   * Whether the run neutralizes emails and phone numbers before it writes
   * them — every address under `.invalid`, every number a fictional one —
   * as a Forge run does. On unless unticked on the review step.
   */
  neutralizeContactPoints: boolean;
  /**
   * Whether the run mutes the target's automation through its own bypass:
   * off unless ticked on the review step.
   */
  muteAutomation: boolean;
  /**
   * Whether the run takes a checkpoint of what it writes before its first
   * write: off unless ticked on the review step, which recommends it. The
   * page has no removal of a run: the checkpoint is its way back there.
   */
  checkpointFirst: boolean;
  /** The last run that ended, once it has; null before, and from Execute on. */
  runEnd: AutopilotRunEnd | null;
  /**
   * The run under way, kept here for the page left while it writes: drawn
   * again, it still has its Stop and its end.
   */
  run: AutopilotRunUnderWay | null;
  /** What the last run came to, as its end said it; null before, and from Execute on. */
  runOutcome: AutopilotCompleted['payload'] | null;
  /** Dependency graph built from metadata scan */
  graph: AutopilotGraph | null;
  /** The same as the scan or the plan gave it, no run's marks on its objects: what a run starts from. */
  graphAsPlanned: AutopilotGraph | null;
  /** Execution plan derived from the graph */
  plan: ExecutionPlan | null;
  /**
   * What the plan under review comes to against the target's data storage
   * and API requests, as its `/limits` said them with the plan or with a
   * run's refusal; null before.
   */
  writeGate: AutopilotPlanWriteGate | null;
  /**
   * The target's validation rules on the objects the plan under review
   * writes, as its plan said them: those that may refuse its inserts, and
   * whether the user the run writes as holds what lifts each; null before,
   * or when they were not read.
   */
  validationRules: AutopilotPlanValidationRules | null;
  /** The target's duplicate rules on those objects, as the plan named them; null before, or not read. */
  duplicateRules: AutopilotPlanDuplicateRules | null;
  /** What the last run between the two orgs left in the target of what the plan writes; null when none did. */
  earlierCopies: EarlierCopies | null;
  /** The runs kept that could not be read: one may have copied these records already. */
  earlierRunsUnread: EarlierRunsUnread | null;
  /**
   * The fields the target requires that its run does not write, and the
   * records left out for them; null before, or when the target asks no more.
   */
  requiredInTarget: AutopilotPlanRequiredFields | null;
  /** The picklist values of the plan's records its run will not write as read. */
  picklistValues: AutopilotPlanPicklists | null;
  /** The rows its run reads and does not write, or may not; null when there are none. */
  rowsLeftOut: PlanRowsLeftOut | null;
  /**
   * Of a plan under review that anonymizes everything, the texts of one line
   * its run reads and whose names it reads first; null for any other.
   */
  oneLineTexts: AutopilotOneLineTexts | null;
  /** Current execution status */
  executionStatus: ExecutionStatus;
  /** Currently selected node name for detail panel */
  selectedNodeName: string | null;
  /** Live statistics during execution */
  liveStats: LiveStats;
  /** Accumulated error messages */
  errors: string[];
  /** When each node of the current run settled, and on what, by object API name. */
  nodeFinishes: Record<string, NodeFinish>;

  /** Set the current wizard step */
  setStep: (step: AutopilotStep) => void;
  /** Set the source org identifier */
  setSourceOrg: (orgId: string | null) => void;
  /** Set the target org identifier */
  setTargetOrg: (orgId: string | null) => void;
  /** Replace all selected objects */
  setSelectedObjects: (objects: string[]) => void;
  /** Toggle a single object in the selection */
  toggleObject: (objectName: string) => void;
  /** Keep a fresh listing of the source's objects; the counts of the last one go with it. */
  setObjectListing: (listing: AutopilotObjectListing[]) => void;
  /** Add the counts of objects just counted to those known. */
  addObjectCounts: (counts: Record<string, number>) => void;
  /** Set the compliance framework */
  setComplianceFramework: (framework: ComplianceFrameworkType) => void;
  /** Neutralize emails and phone numbers, or keep them as read */
  setNeutralizeContactPoints: (on: boolean) => void;
  /** Mute the target's automation for the run, or not */
  setMuteAutomation: (mute: boolean) => void;
  /** Tick or untick the review step's option. */
  setCheckpointFirst: (first: boolean) => void;
  /** Keep the run that ended, or forget it as another starts. */
  setRunEnd: (runEnd: AutopilotRunEnd | null) => void;
  /** Keep the run just sent, or forget it as it ends. */
  setRun: (run: AutopilotRunUnderWay | null) => void;
  /** Keep what the run came to, or forget it as another starts. */
  setRunOutcome: (outcome: AutopilotCompleted['payload'] | null) => void;
  /** Set the dependency graph */
  setGraph: (graph: AutopilotGraph | null) => void;
  /** Set the execution plan */
  setPlan: (plan: ExecutionPlan | null) => void;
  /** Keep what the plan comes to against the target, as last said. */
  setWriteGate: (writeGate: AutopilotPlanWriteGate | null) => void;
  /** Keep the target's validation rules the plan under review named. */
  setValidationRules: (validationRules: AutopilotPlanValidationRules | null) => void;
  /** Keep the target's duplicate rules the plan under review named. */
  setDuplicateRules: (duplicateRules: AutopilotPlanDuplicateRules | null) => void;
  /** Set what the last run left, as the plan was answered with it. */
  setEarlierCopies: (
    earlierCopies: EarlierCopies | null,
    earlierRunsUnread: EarlierRunsUnread | null,
  ) => void;
  /** Set the fields the target requires that the plan's run does not write. */
  setRequiredInTarget: (requiredInTarget: AutopilotPlanRequiredFields | null) => void;
  /** The picklist values the plan's run will not write as read, from the same message. */
  setPicklistValues: (picklistValues: AutopilotPlanPicklists | null) => void;
  /** The rows the plan's run reads and does not write, from the same message. */
  setRowsLeftOut: (rowsLeftOut: PlanRowsLeftOut | null) => void;
  /** Keep the texts of one line the plan under review said its run reads. */
  setOneLineTexts: (oneLineTexts: AutopilotOneLineTexts | null) => void;
  /** Set the execution status */
  setExecutionStatus: (status: ExecutionStatus) => void;
  /** Select a node by object API name */
  selectNode: (nodeName: string | null) => void;
  /** Update a node's status and optionally its progress */
  updateNodeStatus: (
    objectName: string,
    status: AutopilotNode['status'],
    progress?: number,
  ) => void;
  /** Update a node's progress and records processed */
  updateNodeProgress: (objectName: string, progress: number, recordsProcessed: number) => void;
  /** Record what a node came to: its refusals, linked records and statuses */
  updateNodeOutcome: (objectName: string, outcome: NodeOutcome) => void;
  /** Merge partial live stats updates */
  updateLiveStats: (stats: Partial<LiveStats>) => void;
  /** Append an error message */
  addError: (error: string) => void;
  /** Keep when a node settled and on what, from the message that settled it. */
  recordNodeFinish: (objectName: string, status: NodeFinishStatus, at: number) => void;
  /**
   * A run starts: what the one before left goes with it, whatever ended it —
   * its words on the review, what its result said, and what each object came
   * to. A run refused, sent again and written whole, came back to a review
   * that said why the first had been refused; and an object refused records
   * in the first kept the count of them until the second settled it.
   */
  beginRun: () => void;
  /** Reset the store to initial state */
  reset: () => void;
  /** Back to the wizard for another run, between the same two orgs. */
  startOver: () => void;

  /** Get the currently selected node */
  selectedNode: () => AutopilotNode | undefined;
  /** Count nodes with 'completed' status */
  completedCount: () => number;
  /** Count nodes with 'failed' status */
  failedCount: () => number;
  /** Compute overall progress percentage (0-100) */
  overallProgress: () => number;
}

/** Zustand store for autopilot state management */
export const useAutopilotStore = create<AutopilotState>((set, get) => ({
  ...INITIAL_STATE,

  setStep(step: AutopilotStep): void {
    set({ step });
  },

  setSourceOrg(orgId: string | null): void {
    set({ sourceOrgId: orgId });
  },

  setTargetOrg(orgId: string | null): void {
    set({ targetOrgId: orgId });
  },

  setSelectedObjects(objects: string[]): void {
    set({ selectedObjects: objects });
  },

  toggleObject(objectName: string): void {
    set((state) => {
      const exists = state.selectedObjects.includes(objectName);
      return {
        selectedObjects: exists
          ? state.selectedObjects.filter((o) => o !== objectName)
          : [...state.selectedObjects, objectName],
      };
    });
  },

  setObjectListing(listing: AutopilotObjectListing[]): void {
    set({ objectListing: listing, objectCounts: {} });
  },

  addObjectCounts(counts: Record<string, number>): void {
    set((state) => ({ objectCounts: { ...state.objectCounts, ...counts } }));
  },

  setComplianceFramework(framework: ComplianceFrameworkType): void {
    set({ complianceFramework: framework });
  },

  setNeutralizeContactPoints(on: boolean): void {
    set({ neutralizeContactPoints: on });
  },

  setMuteAutomation(muteAutomation: boolean): void {
    set({ muteAutomation });
  },

  setCheckpointFirst(checkpointFirst: boolean): void {
    set({ checkpointFirst });
  },

  setRunEnd(runEnd: AutopilotRunEnd | null): void {
    set({ runEnd });
  },

  setRun(run: AutopilotRunUnderWay | null): void {
    set({ run });
  },

  setRunOutcome(runOutcome: AutopilotCompleted['payload'] | null): void {
    set({ runOutcome });
  },

  setGraph(graph: AutopilotGraph | null): void {
    set({ graph, graphAsPlanned: graph });
  },

  // Why a run of the plan before was refused is not said of this one.
  setPlan(plan: ExecutionPlan | null): void {
    set({ plan, errors: [] });
  },

  setWriteGate(writeGate: AutopilotPlanWriteGate | null): void {
    set({ writeGate });
  },

  setValidationRules(validationRules: AutopilotPlanValidationRules | null): void {
    set({ validationRules });
  },

  setDuplicateRules(duplicateRules: AutopilotPlanDuplicateRules | null): void {
    set({ duplicateRules });
  },

  setEarlierCopies(
    earlierCopies: EarlierCopies | null,
    earlierRunsUnread: EarlierRunsUnread | null,
  ): void {
    set({ earlierCopies, earlierRunsUnread });
  },

  setPicklistValues(picklistValues: AutopilotPlanPicklists | null): void {
    set({ picklistValues });
  },
  setRowsLeftOut(rowsLeftOut: PlanRowsLeftOut | null): void {
    set({ rowsLeftOut });
  },
  setRequiredInTarget(requiredInTarget: AutopilotPlanRequiredFields | null): void {
    set({ requiredInTarget });
  },

  setOneLineTexts(oneLineTexts: AutopilotOneLineTexts | null): void {
    set({ oneLineTexts });
  },

  setExecutionStatus(status: ExecutionStatus): void {
    set({ executionStatus: status });
  },

  selectNode(nodeName: string | null): void {
    set({ selectedNodeName: nodeName });
  },

  updateNodeStatus(objectName: string, status: AutopilotNode['status'], progress?: number): void {
    set((state) => {
      if (!state.graph) return state;
      return {
        graph: {
          ...state.graph,
          nodes: updateGraphNodeStatus(state.graph.nodes, objectName, status, progress),
        },
      };
    });
  },

  updateNodeProgress(objectName: string, progress: number, recordsProcessed: number): void {
    set((state) => {
      if (!state.graph) return state;
      return {
        graph: {
          ...state.graph,
          nodes: updateGraphNodeProgress(
            state.graph.nodes,
            objectName,
            progress,
            'successCount',
            recordsProcessed,
          ),
        },
      };
    });
  },

  updateNodeOutcome(objectName: string, outcome: NodeOutcome): void {
    set((state) => {
      if (!state.graph) return state;
      const carried: NodeOutcome = {};
      if (outcome.failureCount !== undefined) carried.failureCount = outcome.failureCount;
      if (outcome.linkedCount !== undefined) carried.linkedCount = outcome.linkedCount;
      if (outcome.mayHaveWritten !== undefined) carried.mayHaveWritten = outcome.mayHaveWritten;
      if (outcome.refusals !== undefined) carried.refusals = outcome.refusals;
      if (outcome.statusesApplied !== undefined) carried.statusesApplied = outcome.statusesApplied;
      if (outcome.statusRefusals !== undefined) carried.statusRefusals = outcome.statusRefusals;
      if (outcome.lookupsFilled !== undefined) carried.lookupsFilled = outcome.lookupsFilled;
      if (outcome.lookupRefusals !== undefined) carried.lookupRefusals = outcome.lookupRefusals;
      if (outcome.leftToThePlatform !== undefined) {
        carried.leftToThePlatform = outcome.leftToThePlatform;
      }
      if (outcome.emailRelationsUntied !== undefined) {
        carried.emailRelationsUntied = outcome.emailRelationsUntied;
      }
      if (outcome.emailRelationsWithoutAddress !== undefined) {
        carried.emailRelationsWithoutAddress = outcome.emailRelationsWithoutAddress;
      }
      if (outcome.namingUsers !== undefined) carried.namingUsers = outcome.namingUsers;
      if (outcome.currenciesReplaced !== undefined) {
        carried.currenciesReplaced = outcome.currenciesReplaced;
      }
      if (outcome.pricesSettled !== undefined) carried.pricesSettled = outcome.pricesSettled;
      if (outcome.listPricesLeftOut !== undefined) {
        carried.listPricesLeftOut = outcome.listPricesLeftOut;
      }
      if (outcome.pricesAtStandard !== undefined) {
        carried.pricesAtStandard = outcome.pricesAtStandard;
      }
      if (outcome.picklistValuesChanged !== undefined) {
        carried.picklistValuesChanged = outcome.picklistValuesChanged;
      }
      if (outcome.cutSinceFit !== undefined) carried.cutSinceFit = outcome.cutSinceFit;
      if (outcome.recordTypeGiven !== undefined) carried.recordTypeGiven = outcome.recordTypeGiven;
      if (outcome.sentAgainForALock !== undefined) {
        carried.sentAgainForALock = outcome.sentAgainForALock;
      }
      if (outcome.writtenWithoutFields !== undefined) {
        carried.writtenWithoutFields = outcome.writtenWithoutFields;
      }
      if (outcome.elapsedMs !== undefined) carried.elapsedMs = outcome.elapsedMs;
      return {
        graph: {
          ...state.graph,
          nodes: state.graph.nodes.map((node) =>
            node.objectApiName === objectName ? { ...node, ...carried } : node,
          ),
        },
      };
    });
  },

  updateLiveStats(stats: Partial<LiveStats>): void {
    set((state) => ({
      liveStats: { ...state.liveStats, ...stats },
    }));
  },

  addError(error: string): void {
    set((state) => ({ errors: [...state.errors, error] }));
  },

  recordNodeFinish(objectName: string, status: NodeFinishStatus, at: number): void {
    // A time that is not one is not kept: the timeline leaves the object out
    // rather than give it a time nobody stamped.
    if (!Number.isFinite(at)) return;
    set((state) => {
      // The host settles each node as it ends, then once more for every node
      // when the run is over: the second message, on the same status, is not
      // when the node finished. A different status is a node the run's end
      // settled otherwise, and its time is that message's.
      const kept = state.nodeFinishes[objectName];
      if (kept?.status === status) return state;
      return { nodeFinishes: { ...state.nodeFinishes, [objectName]: { status, at } } };
    });
  },

  beginRun(): void {
    set((state) => ({
      errors: [],
      runEnd: null,
      runOutcome: null,
      nodeFinishes: {},
      graph: state.graphAsPlanned ?? state.graph,
    }));
  },

  reset(): void {
    set({
      ...INITIAL_STATE,
      liveStats: { ...DEFAULT_LIVE_STATS },
      errors: [],
      selectedObjects: [],
      objectCounts: {},
      nodeFinishes: {},
    });
  },

  startOver(): void {
    const { sourceOrgId, targetOrgId } = get();
    get().reset();
    set({ sourceOrgId, targetOrgId });
  },

  selectedNode(): AutopilotNode | undefined {
    const { graph, selectedNodeName } = get();
    if (!graph || !selectedNodeName) return undefined;
    return graph.nodes.find((n) => n.objectApiName === selectedNodeName);
  },

  completedCount(): number {
    const { graph } = get();
    if (!graph) return 0;
    return graph.nodes.filter((n) => n.status === 'completed').length;
  },

  failedCount(): number {
    const { graph } = get();
    if (!graph) return 0;
    return graph.nodes.filter((n) => n.status === 'failed').length;
  },

  overallProgress(): number {
    const { graph } = get();
    if (!graph || graph.nodes.length === 0) return 0;
    const totalProgress = graph.nodes.reduce((sum, node) => sum + node.progress, 0);
    return Math.round(totalProgress / graph.nodes.length);
  },
}));

/* Expose store for E2E testing in development mode */
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__AUTOPILOT_STORE__ = useAutopilotStore;
}
