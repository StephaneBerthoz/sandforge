/**
 * "In this org": what SandForge wrote to an org and left there, as this
 * machine keeps it, every store read together — what Reports shows on its
 * tab of that name and `sandforge audit --left` prints.
 *
 * What a run left was known to the store of its module alone, each read by
 * its own page: the Seed, Sync, Real-Time and Autopilot runs in their run files, the
 * clones in Forge's history, its removal plans and the journals of the
 * command line, the Frozen loads in their mapping files, the runs of
 * `sandforge users`, the environments' states, the assignments a mute made.
 * An audit entry keeps what a run wrote, never what is still there. Nothing
 * joined them by org: the leftovers of a day of runs were listed by hand.
 *
 * Counts, object names, runs and dates: never a value, never a record Id,
 * never a username, never an Organization Id.
 */

/** What wrote what a row says is left. */
export type InventoryKind =
  | 'seed'
  | 'sync'
  /** A session of the Sync page's Real-Time tab. */
  | 'realtime'
  /** A copy Autopilot made, of the panel or of the command line. */
  | 'autopilot'
  | 'forge'
  | 'frozen'
  | 'users'
  /** An environment applied by `sandforge env`, the runs it applied under it. */
  | 'environment'
  /** The replays of a checkpoint into the org, all together: one removal takes them all back. */
  | 'replay'
  /** The permission set assignments a run's mute of the org's automation made, and did not take back. */
  | 'mute';

/** Where a run was started from. */
export type InventorySurface = 'panel' | 'cli' | 'mcp' | 'pipeline' | 'env';

/**
 * Where a run stands:
 * - `ended`: it ended, whatever its outcome;
 * - `unfinished`: it stopped as it wrote — a window or a process closed under it;
 * - `running`: the process writing it is at work now, here or in another
 *   window: never offered for take-back;
 * - `beforeRefresh`: it wrote to the org before a refresh of the sandbox,
 *   which replaced every record it had: nothing of it is left.
 */
export type InventoryRunState = 'ended' | 'unfinished' | 'running' | 'beforeRefresh';

/** One object of a row: what is left of it, and what a recount found. */
export interface InventoryObject {
  objectApiName: string;
  /** The records the run left in the org, as this machine keeps them. */
  left: number;
  /** Read in the org by a recount, unchanged since the run. */
  present?: number;
  /** Read in the org by a recount, modified since the run ended. */
  changedSince?: number;
  /** Not read back by a recount: deleted, or out of the sight of the user it read as. */
  notFound?: number;
  /** Left unread: the recount's budget of requests was spent before it. */
  notRecounted?: number;
}

/**
 * A command of the `sandforge` package that takes a run back: `audit` takes
 * back the assignments of a mute that no longer holds (`--release-mute`), and
 * `checkpoint` the replays of a checkpoint (`replay --remove`).
 */
export type InventoryTool =
  | 'seed'
  | 'sync'
  | 'clone'
  | 'frozen'
  | 'users'
  | 'env'
  | 'checkpoint'
  | 'cleanup'
  | 'audit';

/** How a row is taken back, by its module's own removal: never all at once. */
export interface InventoryTakeBack {
  /**
   * The command line that takes it back, as the words that follow the tool:
   * a run of the command line, which the panel never takes back itself, or an
   * Autopilot run of the panel, which has no page that does.
   */
  command?: { tool: InventoryTool; words: string[] };
  /** The page of the panel whose list takes it back: a run of the panel. */
  page?: 'seed' | 'sync' | 'forge' | 'frozen';
  /**
   * Why nothing takes it back from here: it is running; it wrote before a
   * refresh, which took it all. `nextMute`, a mute's assignments left to the
   * next run that mutes the org's automation, is said by an inventory of
   * before `sandforge audit --left --release-mute` took them back.
   * `production`: nothing of SandForge deletes in a production org, where the
   * run's page and every removal of the command line refuse it; beside it, a
   * `command` lists what a call cut short may have left, deleting nothing.
   */
  none?: 'running' | 'nextMute' | 'beforeRefresh' | 'production';
}

/** A resource of an environment that was not destroyed. */
export interface InventoryResource {
  name: string;
  kind: string;
  status: string;
}

/** A Bulk API job of a run that no line of its file answers: see {@link InventoryRow.jobsUnanswered}. */
export interface InventoryJobUnanswered {
  /** The job's id, as the org gave it. */
  job: string;
  objectApiName: string;
  rows: number;
  at: string;
}

/** One run, or one environment, and what it left. */
export interface InventoryRow {
  kind: InventoryKind;
  /**
   * The module that wrote it: `seed`, `sync`, `autopilot`, `forge`, `frozen`,
   * `users`, `env`, `checkpoint`.
   */
  module: string;
  /**
   * Where it was started; absent where the store does not say: a Frozen sas
   * is the panel's and the command line's alike.
   */
  surface?: InventorySurface;
  /**
   * The run as its store names it — its run id, its journal's, the name of
   * an environment, the number of a run of `sandforge users`, the id of the
   * checkpoint replayed —, never a record Id.
   */
  runId: string;
  /** Of a Seed run, the way it wrote: a CSV import, a clone from another org. */
  origin?: 'csv' | 'clone';
  /** When it began, by this machine's clock. */
  startedAt?: string;
  /** When it ended, by this machine's clock; absent from a run with no end. */
  endedAt?: string;
  state: InventoryRunState;
  objects: InventoryObject[];
  /** Of a Sync run: the records it wrote over that no removal gave their values back. */
  restoreLeft?: number;
  /** Of a Sync run: the records it deleted that no removal brought back from the recycle bin. */
  undeleteLeft?: number;
  /**
   * Of a clone: the relations of contacts the org held before it
   * (`AccountContactRelation`) that still hold what it filled of their empty
   * fields, which no removal emptied again. No record it created.
   */
  relationsLeft?: number;
  /** Of an environment: its resources not destroyed. */
  resources?: InventoryResource[];
  /**
   * Of an environment: the runs it applied whose stores this machine keeps,
   * listed here alone, and taken back with it: none has a line of its own but
   * a Frozen load whose cut call is all it left, which its removal settles.
   */
  runs?: InventoryRow[];
  /** Of a run of `sandforge users` a removal took back in part: how it ended, and the changes it kept. */
  lastRemoval?: { status: string; kept: number };
  /**
   * Of a run that stopped during a REST call: the call's object, its rows and
   * when it went, by this machine's clock. What the org took of it is in no
   * file. Of a Seed or Sync run, `--sweep-list` shows what the run's user
   * created then; once a sweep, or its listing, finds nothing of it left in
   * its window, the run names it no more. A clone's removal looks for the
   * rows of the call in the org itself, and of several names the first.
   */
  inFlightCall?: {
    objectApiName: string;
    rows: number;
    at: string;
    /**
     * Set for a call that broke once it was out, its answer never back: the
     * run went on, or ended, and the call stays named until a sweep settles it.
     */
    broke?: true;
    /**
     * Of a Frozen load, or a replay: the end of the name of the file that
     * names the call, `load-<number>.ndjson`, in the folder the load is kept
     * in, after the Organization Id of the org it went into. Absent once the
     * load's mapping holds the call, which its removal keeps there.
     */
    journal?: string;
    /**
     * Of a Frozen load, or a replay, none of whose records is left, when what
     * it kept dates the call's window: the date its removal names it by
     * (`--loaded-at`), whose sweep looks for what the call wrote.
     */
    loadedAt?: string;
  };
  /**
   * Of a Seed or Sync run, a clone, or a Frozen load: the Bulk API jobs the org opened for it
   * that no line of its file answers, whether it ended or not — killed, or ended by
   * an error, while one ran. A job runs on to its end on the org's side, and
   * what it wrote is in no file: its removal reads it back by its id first,
   * and takes what it created. Each by its id, its object, its rows and when
   * it went, by this machine's clock.
   */
  jobsUnanswered?: InventoryJobUnanswered[];
  /**
   * The objects of which it may have left records no store counts: of a
   * mute's lease, a permission set it was assigning when its run stopped,
   * the assignment made or not, which its release looks up.
   */
  leftUncounted?: string[];
  /**
   * Of a Sync run of a saved configuration kept with `--store`, whose line
   * names no folder: its file says none, as one made before 1.91.0, or the
   * one it says is gone or does not read. Its removal takes the run back and
   * tells the configuration nothing, unless it is given where that is now.
   */
  configurationUntold?: true;
  /**
   * Of the replays of a checkpoint kept with `--store`: that store's folder,
   * which their removal names. Absent for those of this machine's own.
   */
  replayStore?: string;
  /**
   * Of the replays of a checkpoint that left a call, none of the records they
   * named being left: the command whose sweep lists what that call wrote, when
   * something dates its window (`inFlightCall.loadedAt`); else the one that
   * settles it at the person's word, deleting nothing, once they looked for
   * its records.
   */
  settle?: NonNullable<InventoryTakeBack['command']>;
  takeBack: InventoryTakeBack;
}

/**
 * A run that wrote records whose ids this machine does not keep: an Autopilot
 * copy made before 1.96.0, or whose run file is gone.
 */
export interface InventoryNotTracked {
  /** The module, as its audit entry names it. */
  module: string;
  surface: InventorySurface;
  /** When its entry was recorded. */
  at: string;
  /** What it created, per object, as its audit entry counts it. */
  objects: Array<{ objectApiName: string; created: number }>;
  /** The dry run of the cleanup that names the records created since that day. */
  hint: { tool: 'cleanup'; words: string[] };
}

/** The copies of the org's records this machine keeps, counted by kind (`readLocalCopies`). */
export interface InventoryLocalCopies {
  checkpoints: number;
  rewinds: number;
  snapshots: number;
  backups: number;
  environments: number;
}

/** A store that could not be read: what it holds is not listed. */
export interface InventoryUnread {
  /** The store, in a word: `seed-runs`, `forge-runs`, `users`, `mute-leases`… */
  store: string;
  /** Its folder, never one named after an org. */
  folder: string;
  /** Why: an error code, `does not parse`, or what in it does not read. */
  reason: string;
  /**
   * Of Frozen loads into the org recorded on this machine in a sas not read
   * here: how many folders hold them, and when the last ended. No path: only
   * the mark of each is kept.
   */
  loads?: { folders: number; lastAt: string };
}

/** What a recount read in the org. */
export interface InventoryRecount {
  /** The requests it sent, what connected to the org among them. */
  requests: number;
  /** The most it was allowed. */
  maxRequests: number;
  /** Set when the budget ran out before every record was read. */
  stoppedByBudget?: true;
  /** The objects the org would not read back, by name: their records are counted not recounted. */
  failedObjects?: string[];
  /** When it read, by this machine's clock. */
  at: string;
}

/** What SandForge left in one org, as this machine keeps it. */
export interface OrgInventory {
  /** When the stores were read, by this machine's clock. */
  readAt: string;
  /** Newest first; an environment's runs under it, never twice. */
  rows: InventoryRow[];
  localCopies?: InventoryLocalCopies;
  notTracked: InventoryNotTracked[];
  unread: InventoryUnread[];
  /** Whether the runs of the panel, kept in the editor's storage, were read: never from a command line. */
  panelRead: boolean;
  /**
   * Whether the org's Organization Id was known: a command line that could not
   * ask sf for it looked for the runs filed under its alias alone.
   */
  organizationIdKnown: boolean;
  recount?: InventoryRecount;
}
