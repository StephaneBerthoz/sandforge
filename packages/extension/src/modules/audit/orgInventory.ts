/**
 * What SandForge wrote to an org and left there, as this machine keeps it:
 * every store of a module that keeps what a run created, read together and
 * joined by org (`OrgInventory`). What Reports lists on its "In this org"
 * tab, and `sandforge audit --left` prints.
 *
 * Read from this machine alone, no org asked, nothing written: each store is
 * read through its own reading, never a path that writes — the Forge page's
 * listing keeps the runs a closed window left and drops journals no run
 * names, the Seed page's reads its Bulk API jobs back from the org, and the
 * stores of the run files shut their folder's mode as they list it. A store
 * that does not read is named, by its folder and a word, and the others read
 * all the same.
 *
 * ```
 * <panel storage>/seed-runs, sync-runs        the panel's Seed, Sync and Real-Time runs
 * <panel storage>/forge-removal-plans.json    Forge's removal plans, with its history
 * <panel storage>/forge-runs                  the journals of the panel's clones
 * <journal>/seed-runs, sync-runs              sandforge seed and sandforge sync
 * <journal>/forge-runs                        sandforge clone, and its .removals.json
 * <either>/autopilot-runs                     the Autopilot copies, of the panel and of sandforge autopilot
 * <sas>/referenceid-mapping.<org>.json        the Frozen loads
 * <journal>/users/<Organization Id>/run-<n>.json        sandforge users
 * <journal>/env/<Organization Id>/<env>/state.json      sandforge env, its runs under it
 * <journal>/replays/<Organization Id>/<checkpoint>/     the replays of a checkpoint, as Frozen loads
 * <mute leases>/<Organization Id>-<User Id>.json        the assignments a mute made
 * ```
 *
 * An org has three keys: the panel's runs are kept under the id the registry
 * gave it; the command line's under the Organization Id it answered as, or,
 * in a file written before, under the alias it was given. A sandbox refreshed
 * since answers another Organization Id: what was filed under the one before
 * was written to the org the refresh replaced, and is listed as such, its
 * records gone with it.
 *
 * What leaves the extension is counts, object names, runs and dates
 * (`publicInventoryOf`): the ids of what is left stay here, for a recount.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import {
  checkpointIdSchema,
  envStateSchema,
  forgeRemovalPlanCountsLeft,
  forgeRemovalPlanLeft,
  forgeRunCountsLeft,
  forgeRunRecordsLeft,
  forgeRunRelationsLeft,
  withUnattributed,
  type AuditLogEntry,
  type EnvRun,
  type EnvState,
  type ForgeExecutionResult,
  type ForgeRemovalPlan,
  type ForgeRunObjectRecords,
  type InventoryLocalCopies,
  type InventoryNotTracked,
  type InventoryObject,
  type InventoryRow,
  type InventorySurface,
  type InventoryTakeBack,
  type InventoryUnread,
  type LocalCopiesFound,
  type OrgInventory,
} from '@sandforge/shared';
import { AUTOPILOT_RUNS_DIR } from '../autopilot/autopilotRuns.js';
import { autopilotRunsDropped } from '../autopilot/autopilotRunsDropped.js';
import { organizationKey } from '../checkpoint/OrgCheckpointStore.js';
import { NAMED_STORE_REPLAYS_FOLDER, REPLAYS_FOLDER } from '../checkpoint/replay/replayStore.js';
import { peekMuteLeases } from '../forge/AutomationMuteLease.js';
import { ForgeRemovalPlanStore } from '../forge/ForgeRemovalPlanStore.js';
import { openCallsOf, type OpenInsertCall } from '../forge/ForgeInFlight.js';
import {
  nodeRunJournal,
  type ForgeRunJournal,
  type ForgeRunJournalRead,
} from '../forge/ForgeRunJournal.js';
import { forgeRunWriting } from '../forge/ForgeRunLock.js';
import { nodeRunFile } from '../forge/ForgeRunStore.js';
import {
  journalRemovalPlan,
  readEarlierRemovals,
  removalsPath,
  runKey,
  type EarlierRemovals,
} from '../forge/cloneRunRemovals.js';
import { callDatable } from '../frozendataset/loadCallSettle.js';
import {
  mappedOrgIds,
  SasReferenceIdMappingStore,
  type StoppedCall,
} from '../frozendataset/SasReferenceIdMappingStore.js';
import { SasPathGuard } from '../frozendataset/SasPathGuard.js';
import { SEED_RUNS_DIR } from '../seed/SeedRunCreations.js';
import {
  configStoreToTell,
  configurationsRead,
  type Configurations,
} from '../sync/runConfigStore.js';
import { ACCEPT_UNREAD_CALL, callWord, restCallsOpen } from '../sync/inFlightCall.js';
import {
  SYNC_RUNS_DIR,
  SyncRunCreations,
  syncRemovalPlan,
  syncRestorePlan,
  syncUndeletePlan,
  type SyncRunKept,
} from '../sync/SyncRunCreations.js';
import { organizationIdOfRun } from '../sync/runOrganization.js';
import {
  THIS_HOST,
  writtenElsewhere,
  type RunWriterChecks,
  type RunWriterHost,
} from '../sync/runWriter.js';
import { sasMarkOf } from '../frozendataset/otherSasLoads.js';
import { organizationIdOfSasKey } from '../frozendataset/sasOrgKey.js';
import { wroteBeforeRefresh } from '../sync/runOrganization.js';
import { UsersRunStore, type UsersRunRecord } from '../users/usersRunStore.js';
import { sameAuditOrg } from './auditOrgKeys.js';
import { loadsElsewhere } from './loadsElsewhere.js';

/** An org, as the stores of this machine name it. */
export interface InventoryOrg {
  /** The ids the panel keeps its runs of the org under: its registry id. None on a command line. */
  panelIds: readonly string[];
  /** The Organization Id the org answers as now, when known. */
  organizationId?: string;
  /** The Organization Ids it answered as before a refresh of the sandbox. */
  formerOrganizationIds: readonly string[];
  /** When a refreshed sandbox was first seen to answer as it does now, where the panel saw it. */
  refreshedAt?: string;
  /** The names a command line filed its runs under before files named the Organization Id: an alias, a username. */
  names: readonly string[];
  /** What the lines to copy name the org by: its own alias, or `<alias>`, never a username. */
  lineAlias: string;
}

/** Where the stores are read from. */
export interface InventoryPlaces {
  /** The command lines' folder: `SANDFORGE_JOURNAL_DIR`, or `.sandforge` in the home directory. */
  journalRoot: string;
  /** The editor's storage, the panel's stores in it; absent from a command line, which cannot read it. */
  panelStorage?: string;
  /** Forge's history in the panel (`forge:history`); absent from a command line. */
  panelForgeHistory?: readonly ForgeExecutionResult[];
  /**
   * The Frozen sas folders: `~/.sandforge-sas`, the one a project names, and
   * those `--sas-dir` gives, a store of checkpoints whose replays are listed
   * too among them ({@link replayStoreOf}).
   */
  sasDirs: readonly string[];
  /** The folder of the mute leases' journals (`defaultMuteLeasesDir`). */
  muteLeasesDir: string;
  /** This machine's audit trail, newest first: where each run was started, and the runs no store keeps. */
  trail: readonly AuditLogEntry[];
  /** The copies of the org's records this machine keeps (`readLocalCopies`). */
  localCopies?: LocalCopiesFound;
  /** Tests: the clock, the process, how a process is told alive, the repository a sas stays out of. */
  now?: () => number;
  self?: RunWriterHost;
  checks?: RunWriterChecks;
  guard?: SasPathGuard;
}

/** Of a row, the ids of what is left of each object, when this machine keeps them: what a recount reads. */
export interface HeldRow extends Omit<InventoryRow, 'runs'> {
  /** By object; an object absent here is left by count alone (a clone whose ids are in a journal gone). */
  ids: ReadonlyMap<string, readonly string[]>;
  /** When the run last wrote, and on which clock: what a record modified since is told by. */
  until?: { at: string; clock: 'org' | 'machine' };
  /** Of a clone of the command line, its journal: what an environment that ran it names. */
  journal?: string;
  runs?: HeldRow[];
}

/** What {@link readOrgInventory} reads: the rows with the ids they leave, never sent. */
export interface HeldInventory extends Omit<OrgInventory, 'rows'> {
  rows: HeldRow[];
}

/** Whether a key a store files a run under is the org's now, before its refresh, or another org's. */
type Matched = 'now' | 'before' | undefined;

/** An Organization Id, 15 or 18 characters. */
const ORGANIZATION_ID = /^00D[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?$/;

/** Of an Organization Id a command line filed a run under: the org's now, of before its refresh, or another's. */
function byOrganizationId(org: InventoryOrg, id: string): Matched {
  if (org.organizationId !== undefined && sameAuditOrg(org.organizationId, id)) return 'now';
  return org.formerOrganizationIds.some((former) => sameAuditOrg(former, id))
    ? 'before'
    : undefined;
}

/** Whether a name a command line filed a run under is one of the org's: a username whatever its case. */
function byName(org: InventoryOrg, name: string | undefined): boolean {
  if (name === undefined) return false;
  return org.names.some(
    (own) => own === name || (own.includes('@') && own.toLowerCase() === name.toLowerCase()),
  );
}

/** Whether an id the panel filed a run under is the org's registry id. */
function byPanelId(org: InventoryOrg, id: string): boolean {
  return org.panelIds.some((own) => sameAuditOrg(own, id));
}

/**
 * The org of a run the panel filed under `targetOrgId`: the one registered
 * under that id, as it is now, or as it was before a refresh
 * (`wroteBeforeRefresh`).
 *
 * @param kept - The Organization Id the run kept of it, and when it last wrote.
 */
function panelRunOf(
  org: InventoryOrg,
  targetOrgId: string,
  kept: { keptId: string | undefined; writtenAt: string },
): Matched {
  if (!byPanelId(org, targetOrgId)) return undefined;
  return wroteBeforeRefresh(kept, { ...org, registeredIds: org.panelIds }) ? 'before' : 'now';
}

/** The org of a run file of the panel: see {@link panelRunOf}. */
function panelFileOf(org: InventoryOrg, run: SyncRunKept): Matched {
  // Its last write, not its end: a session a refresh cut off ends once someone stops it.
  const { targetOrganizationId: keptId, lastOwnWriteAt, lastWriteAt, lastWrittenAt } = run;
  const writtenAt = lastOwnWriteAt ?? lastWriteAt ?? lastWrittenAt ?? run.startedAt;
  return panelRunOf(org, run.targetOrgId, { keptId, writtenAt });
}

/**
 * The org of a run file of the command line: its Organization Id when it
 * names one — a run of another org under the same alias is that org's —,
 * else the name it was given.
 */
function cliRunOf(org: InventoryOrg, run: SyncRunKept): Matched {
  if (run.targetOrganizationId !== undefined)
    return byOrganizationId(org, run.targetOrganizationId);
  if (ORGANIZATION_ID.test(run.targetOrgId)) return byOrganizationId(org, run.targetOrgId);
  return byName(org, run.targetOrgId) || byName(org, run.targetAlias) ? 'now' : undefined;
}

/** The reason a store did not read, in a word: never the error's text, which quotes the file. */
function reasonOf(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' ? code : 'does not parse';
}

/** Whether an error says the file is not there. */
function absent(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Whether `path` is there; one that cannot be looked at is taken to be, its reading having said so. */
async function isThere(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (err: unknown) {
    return !absent(err);
  }
}

/** The names in `dir`, none when it is not there; any other error thrown. */
async function namesIn(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch (err: unknown) {
    if (absent(err)) return [];
    throw err;
  }
}

/** What a store refuses: the inventory reads, and writes nothing. */
const NO_WRITE = (): Promise<never> =>
  Promise.reject(new Error('The inventory of an org reads the stores, and writes none.'));

/**
 * The run files of a folder, read and never written: the store's own reading
 * of each file (`readRunFile`), its folder's mode left as it is — the store
 * over Node's file system shuts it as it lists it. A file that does not read
 * is noted in `unread`, and the others read.
 */
async function runFilesIn(
  storagePath: string,
  runsDir: string,
  store: string,
  unread: InventoryUnread[],
): Promise<SyncRunKept[]> {
  const folder = join(storagePath, runsDir);
  let failed: string | undefined;
  const runs = new SyncRunCreations({
    storagePath,
    runsDir,
    readFile: (file) =>
      readFile(file, 'utf8').catch((err: unknown) => {
        if (!absent(err)) failed ??= reasonOf(err);
        throw err;
      }),
    listFiles: async (dir) => {
      const files: Array<{ name: string; size: number }> = [];
      for (const name of await namesIn(dir)) {
        const info = await stat(join(dir, name)).catch(() => undefined);
        if (info?.isFile()) files.push({ name, size: info.size });
      }
      return files;
    },
    writeFile: NO_WRITE,
    appendFile: NO_WRITE,
    rename: NO_WRITE,
    mkdir: NO_WRITE,
    rm: NO_WRITE,
  });
  try {
    const listed = await runs.list();
    if (failed !== undefined) unread.push({ store, folder, reason: failed });
    return listed;
  } catch (err: unknown) {
    unread.push({ store, folder, reason: reasonOf(err) });
    return [];
  }
}

/** Ids per object, counted, in the order a removal takes them; objects with none left out. */
function objectsOf(records: readonly ForgeRunObjectRecords[]): {
  objects: InventoryObject[];
  ids: Map<string, string[]>;
} {
  const ids = new Map<string, string[]>();
  for (const { objectApiName, ids: some } of records) {
    if (some.length === 0) continue;
    ids.set(objectApiName, [...(ids.get(objectApiName) ?? []), ...some]);
  }
  return {
    objects: [...ids].map(([objectApiName, list]) => ({ objectApiName, left: list.length })),
    ids,
  };
}

/**
 * How many relations of contacts the org held before a clone hold what it
 * filled, told by its journal, and by what its last removal left when one
 * kept it: a relation two parts of the run named counts once.
 */
function relationsLeftOf(
  read: Pick<ForgeRunJournalRead, 'relationsFilled'>,
  removal?: Pick<EarlierRemovals, 'relationsLeft'>,
): number {
  const filled = new Set((read.relationsFilled ?? []).map(({ id }) => id));
  return removal?.relationsLeft ?? filled.size;
}

/** Whether a run with no end is being written now: by this process, or by another one alive. */
function isRunning(run: SyncRunKept, self: RunWriterHost, checks: RunWriterChecks): boolean {
  if (run.end !== undefined || run.writer === undefined) return false;
  if (run.writer.pid === self.pid && run.writer.hostStartedAt === self.startedAt) return true;
  return writtenElsewhere(run, self, checks);
}

/**
 * Whether the clone that writes the journal at `path` is at work now, begun or
 * taken up again: it holds the journal's lock. A removal holds it too, and a
 * run it takes back is no run at work. A lock that does not read says nothing.
 */
function cloneAtWork(path: string, self: RunWriterHost, checks: RunWriterChecks): boolean {
  try {
    const holder = forgeRunWriting(path, { self: { host: hostname(), ...self }, checks });
    return holder !== undefined && !holder.removes;
  } catch {
    return false;
  }
}

/**
 * The insert calls the clone's journal at `path` names no answer of, read
 * without a write: none of a journal that is not there.
 */
function cloneCallsOpen(path: string): OpenInsertCall[] {
  try {
    const file = nodeRunFile(path, { readOnly: true });
    try {
      return openCallsOf(file);
    } finally {
      file.close();
    }
  } catch (err: unknown) {
    if (absent(err)) return [];
    throw err;
  }
}

/**
 * When a clone that never said it ended last wrote, as its journal at `path`
 * tells it: its last call, or, later, the end of a Bulk API job that went on
 * after it. Never the file's own date, which a copy, a restore or a
 * reconciliation moves. Undefined when the journal tells of no call, or does
 * not read, which the reading of its records says.
 */
function lastWroteAt(
  path: string,
  journals: Pick<ForgeRunJournal, 'writeBoundsAt'>,
): string | undefined {
  try {
    const { stoppedAt, jobEnded } = journals.writeBoundsAt(path);
    return [stoppedAt, jobEnded]
      .filter((at) => at !== undefined)
      .sort()
      .at(-1);
  } catch {
    return undefined;
  }
}

/**
 * How a clone's row names the calls it left open: the first that went as a
 * call, and each that went as a Bulk API job, by its id. Its removal looks
 * for the rows of them all in the org before it plans (`reconcileInFlight`).
 */
function openCallsOnRow(
  open: readonly OpenInsertCall[],
): Pick<InventoryRow, 'inFlightCall' | 'jobsUnanswered'> {
  const call = open.find((each) => each.job === undefined);
  const jobs = open.flatMap(({ job, objectApiName, rows, at }) =>
    job !== undefined ? [{ job, objectApiName, rows, at }] : [],
  );
  return {
    ...(call
      ? { inFlightCall: { objectApiName: call.objectApiName, rows: call.rows, at: call.at } }
      : {}),
    ...(jobs.length > 0 ? { jobsUnanswered: jobs } : {}),
  };
}

/** The surface an entry of this machine's trail says a run was started from, by the run's id. */
function surfacesOf(trail: readonly AuditLogEntry[]): Map<string, InventorySurface> {
  const surfaces = new Map<string, InventorySurface>();
  for (const entry of trail) {
    if (entry.operationId === undefined || entry.surface === undefined) continue;
    if (!surfaces.has(entry.operationId)) surfaces.set(entry.operationId, entry.surface);
  }
  return surfaces;
}

/** What a Seed, Sync or Autopilot run file leaves, as a row; undefined when it leaves nothing. */
function runFileRow(
  run: SyncRunKept,
  file: string,
  matched: 'now' | 'before',
  panel: boolean,
  module: 'seed' | 'sync' | 'autopilot',
  context: {
    org: InventoryOrg;
    surfaces: Map<string, InventorySurface>;
    self: RunWriterHost;
    checks: RunWriterChecks;
  },
): HeldRow | undefined {
  const { objects, ids } = objectsOf(syncRemovalPlan(run));
  const restoreLeft = syncRestorePlan(run).reduce((sum, object) => sum + object.ids.length, 0);
  const undeleteLeft = syncUndeletePlan(run).reduce((sum, object) => sum + object.ids.length, 0);
  // A call cut short leaves rows its file may not name: the run is still to
  // take back. A REST call a sweep, or its listing, found nothing of left in
  // its window is settled in the file (`callSettled`), which no longer names
  // it (`readRunFile`). A Bulk API job no line answers runs on to its end on
  // the org's side whether the run ended or not: a run ended by an error
  // while its job ran keeps its file for the job alone.
  const jobs = (run.jobs ?? []).flatMap((call) =>
    call.job !== undefined
      ? [{ job: call.job, objectApiName: call.objectApiName, rows: call.rows, at: call.at }]
      : [],
  );
  // The REST calls whose rows the org may hold: the one a run cut short was
  // making, and each that broke once out, the run ended or not.
  const callsOpen = restCallsOpen(run);
  const callsUnanswered =
    (run.end === undefined && run.inFlight !== undefined) ||
    callsOpen.length > 0 ||
    jobs.length > 0;
  if (objects.length === 0 && restoreLeft === 0 && undeleteLeft === 0 && !callsUnanswered)
    return undefined;
  const running = isRunning(run, context.self, context.checks);
  const state =
    matched === 'before' ? 'beforeRefresh' : running ? 'running' : run.end ? 'ended' : 'unfinished';
  // Named, each by its id: said nowhere, a seed killed while its job of 250
  // tasks ran was a line that left 0 records, the tasks in the org, and the
  // removal it offered read the job back by an id the line never gave.
  const jobsUnanswered = state === 'unfinished' || state === 'ended' ? jobs : [];
  // The REST call it stopped during, of which no id came back: a Bulk API
  // job is read back by its id by the removal, and needs no listing. Said
  // nowhere, such a run was a line that left nothing, the removal it offered
  // said the file named nothing, and nothing said where the call's records were.
  const [call] = callsOpen;
  const inFlightCall =
    (state === 'unfinished' || state === 'ended') && call !== undefined
      ? {
          objectApiName: call.objectApiName,
          rows: call.rows,
          at: call.at,
          ...(call.broke ? { broke: true as const } : {}),
        }
      : undefined;
  /** The call alone is left: what shows its records is the line, the listing of what the run's user created then. */
  const callAlone =
    inFlightCall !== undefined && objects.length === 0 && restoreLeft === 0 && undeleteLeft === 0;
  // A file of before files named the Organization Id is taken back under the
  // name it was given alone (`runSubjectOf`): with the org's alias of today,
  // the line of one given a username was refused. A username is never printed.
  const named =
    panel || organizationIdOfRun(run) !== undefined ? context.org.lineAlias : run.targetOrgId;
  const target = named.includes('@') ? '<username>' : named;
  const surface: InventorySurface = panel
    ? run.pipeline !== undefined
      ? 'pipeline'
      : 'panel'
    : (context.surfaces.get(run.runId) ?? 'cli');
  const kind = module === 'sync' && run.realtime ? 'realtime' : module;
  const ended = run.end?.at ?? run.lastWriteAt ?? run.lastWrittenAt;
  return {
    kind,
    module,
    surface,
    runId: run.runId,
    ...(run.origin !== undefined ? { origin: run.origin } : {}),
    startedAt: run.startedAt,
    ...(run.end?.at !== undefined ? { endedAt: run.end.at } : {}),
    state,
    objects,
    ...(module === 'sync' && restoreLeft > 0 ? { restoreLeft } : {}),
    ...(module === 'sync' && undeleteLeft > 0 ? { undeleteLeft } : {}),
    ...(inFlightCall ? { inFlightCall } : {}),
    ...(jobsUnanswered.length > 0 ? { jobsUnanswered } : {}),
    takeBack:
      state === 'running'
        ? { none: 'running' }
        : state === 'beforeRefresh'
          ? { none: 'beforeRefresh' }
          : panel && module !== 'autopilot'
            ? { page: module }
            : {
                command: {
                  // An Autopilot run's file is a Sync run's, whose removal
                  // reads it: of the panel too, no page of which deletes it.
                  tool: module === 'autopilot' ? 'sync' : module,
                  // A removal says first what it would take, a Sync run's
                  // what it gives back and brings back too. A run whose
                  // call is all it left is offered the listing of what its
                  // user created in the call's window, which deletes
                  // nothing, --sweep taking then what
                  // it ties to the run: once nothing of the call is left
                  // there, it is settled in the run's file, which names it
                  // no more.
                  words: [
                    '--remove',
                    file,
                    '--target',
                    target,
                    callAlone ? '--sweep-list' : '--preview',
                  ],
                },
              },
    ids,
    ...(ended !== undefined ? { until: { at: ended, clock: 'machine' as const } } : {}),
  };
}

/**
 * The row of a Sync run with the folder its saved configuration is kept in on
 * its line, given as `--store` for the configuration to be told what the
 * removal took: without it, the line left the links of the records it deleted
 * in that store. The folder is read only for a row whose removal is a line: a
 * run taken back whole whose folder no longer reads was said unread, for a
 * line nobody was given, and each folder of a run that left nothing was
 * parsed.
 *
 * A line that names no folder because the run's file says none, or because
 * the one it says is gone or does not read, says so
 * (`InventoryRow.configurationUntold`): the removal alone did, once it had
 * run. A folder that reads and no longer holds the configuration has nothing
 * left to tell.
 */
async function withItsConfiguration(
  row: HeldRow,
  run: SyncRunKept,
  configurations: Configurations,
): Promise<HeldRow> {
  const { command } = row.takeBack;
  if (row.module !== 'sync' || command === undefined) return row;
  const { store, untold } = await configStoreToTell(run, configurations);
  if (untold) return { ...row, configurationUntold: true };
  if (store === undefined) return row;
  const { tool, words } = command;
  return {
    ...row,
    // Before the last word, which says what the line does: --preview, --sweep-list.
    takeBack: {
      command: {
        tool,
        words: [...words.slice(0, -1), '--store', store, ...words.slice(-1)],
      },
    },
  };
}

/** What this machine knows of the Autopilot runs, by their ids. */
interface AutopilotRunsKnown {
  /** Those that have a file, listed by it or with nothing left. */
  autopilotKept: Set<string>;
  /** Those whose file the bound dropped, with the objects they still had records of. */
  autopilotDropped: Map<string, ReadonlySet<string>>;
}

/**
 * The Seed, Sync and Autopilot runs of one root: the panel's storage, or the
 * journal folder. The Autopilot runs that have a file are noted in
 * `context.autopilotKept`, whatever is left of them, and those whose file the
 * bound dropped in `context.autopilotDropped`, with the objects they left.
 */
async function runFileRows(
  root: string,
  panel: boolean,
  org: InventoryOrg,
  context: Parameters<typeof runFileRow>[5] & AutopilotRunsKnown,
  unread: InventoryUnread[],
  configurations: Configurations,
): Promise<HeldRow[]> {
  const rows: HeldRow[] = [];
  for (const { runId, left } of await autopilotRunsDropped(root).all()) {
    context.autopilotDropped.set(runId, new Set(left.map(({ objectApiName }) => objectApiName)));
  }
  for (const [dir, module] of [
    [SEED_RUNS_DIR, 'seed'],
    [SYNC_RUNS_DIR, 'sync'],
    [AUTOPILOT_RUNS_DIR, 'autopilot'],
  ] as const) {
    for (const run of await runFilesIn(root, dir, dir, unread)) {
      if (module === 'autopilot') context.autopilotKept.add(run.runId);
      const matched = panel ? panelFileOf(org, run) : cliRunOf(org, run);
      if (matched === undefined) continue;
      const file = join(root, dir, `${run.runId.replace(/[^A-Za-z0-9_-]/g, '_')}.ndjson`);
      const row = runFileRow(run, file, matched, panel, module, context);
      if (row) rows.push(await withItsConfiguration(row, run, configurations));
    }
  }
  return rows;
}

/**
 * The clones of the command line, each by its journal in `<journal>/forge-runs`
 * and what its removals keep beside it: what `sandforge clone --remove
 * <journal>` takes now.
 */
async function cliForgeRows(
  journalRoot: string,
  org: InventoryOrg,
  context: {
    surfaces: Map<string, InventorySurface>;
    self: RunWriterHost;
    checks: RunWriterChecks;
  },
  unread: InventoryUnread[],
): Promise<HeldRow[]> {
  const folder = join(journalRoot, 'forge-runs');
  let names: string[];
  try {
    names = (await namesIn(folder)).filter((name) => name.endsWith('.ndjson'));
  } catch (err: unknown) {
    unread.push({ store: 'forge-runs', folder, reason: reasonOf(err) });
    return [];
  }
  const journals = nodeRunJournal(journalRoot, { readOnly: true });
  const rows: HeldRow[] = [];
  let failed: string | undefined;
  for (const name of names) {
    const path = join(folder, name);
    try {
      const head = await journals.headAt(path);
      if (!head) {
        // Whose records it names is not known: they may be this org's.
        if ((await journals.headUnread(path)) !== undefined) failed ??= 'does not parse';
        continue;
      }
      const matched = byOrganizationId(org, head.targetOrgId);
      if (matched === undefined) continue;
      const read = await journals.readAt(path, 'all');
      if (!read) continue;
      const plan = journalRemovalPlan(read);
      let text: string | undefined;
      try {
        text = await readFile(removalsPath(path), 'utf8');
      } catch (err: unknown) {
        if (!absent(err)) throw err;
      }
      const earlier = readEarlierRemovals(text, runKey(plan));
      if ('refusal' in earlier) failed ??= 'does not parse';
      const left = forgeRemovalPlanLeft({
        objects: plan,
        removalLeft: 'refusal' in earlier ? undefined : earlier.earlier?.removalLeft,
      });
      const { objects, ids } = objectsOf(left);
      // The end a window gives a clone it finds interrupted is when it found it.
      const lastEnd = await journals.lastEndAt(path);
      const end = lastEnd?.status === 'interrupted' ? undefined : lastEnd;
      const state =
        matched === 'before'
          ? 'beforeRefresh'
          : cloneAtWork(path, context.self, context.checks)
            ? 'running'
            : end
              ? 'ended'
              : 'unfinished';
      // A call the run stopped during leaves rows its journal may not name:
      // the clone is still to take back, its first call or not.
      const open =
        state === 'beforeRefresh' || end?.status === 'success' ? [] : cloneCallsOpen(path);
      const relationsLeft = relationsLeftOf(
        read,
        'refusal' in earlier ? undefined : earlier.earlier,
      );
      if (objects.length === 0 && open.length === 0 && relationsLeft === 0) continue;
      // A removal that kept records changed since the run asks, the next
      // time, what its plan said takes them: its line asks it too.
      const last = 'refusal' in earlier ? undefined : earlier.earlier?.lastRemoval;
      const until =
        end?.at ?? lastWroteAt(path, journals) ?? (await stat(path)).mtime.toISOString();
      rows.push({
        kind: 'forge',
        module: 'forge',
        surface: context.surfaces.get(read.journalId) ?? 'cli',
        runId: read.journalId,
        startedAt: read.startedAt,
        ...(end?.at !== undefined ? { endedAt: end.at } : {}),
        state,
        objects,
        ...(relationsLeft > 0 ? { relationsLeft } : {}),
        ...(last ? { lastRemoval: { status: last.status, kept: last.keptChanged } } : {}),
        ...(state === 'running' ? {} : openCallsOnRow(open)),
        takeBack:
          state === 'beforeRefresh' || state === 'running'
            ? { none: state }
            : {
                command: {
                  tool: 'clone',
                  words: [
                    '--remove',
                    path,
                    '--target',
                    org.lineAlias,
                    '--preview',
                    ...(last ? ['--include-changed'] : []),
                  ],
                },
              },
        ids,
        journal: path,
        until: { at: until, clock: 'machine' },
      });
    } catch (err: unknown) {
      failed ??= reasonOf(err);
    }
  }
  if (failed !== undefined) unread.push({ store: 'forge-runs', folder, reason: failed });
  return rows;
}

/**
 * The clones of the panel: its history, the plans it keeps of the runs the
 * history dropped, and the journals of runs a closed window left that no
 * listing of the Forge page has taken in yet — each counted as the page
 * counts it (`forgeRunCountsLeft`, `forgeRemovalPlanCountsLeft`), never
 * through the page's listing, which writes.
 */
async function panelForgeRows(
  storage: string,
  history: readonly ForgeExecutionResult[],
  org: InventoryOrg,
  context: { self: RunWriterHost; checks: RunWriterChecks },
  unread: InventoryUnread[],
): Promise<HeldRow[]> {
  const plans = new ForgeRemovalPlanStore({
    storagePath: storage,
    readFile: (file) => readFile(file, 'utf8'),
    writeFile: NO_WRITE,
    rename: NO_WRITE,
    mkdir: NO_WRITE,
    listFiles: (folder) => readdir(folder),
  });
  const plansUnread = (reason: string): void => {
    unread.push({ store: 'forge-removal-plans', folder: storage, reason });
  };
  const kept: ForgeRemovalPlan[] = await plans.list(plansUnread).catch((err: unknown) => {
    plansUnread(reasonOf(err));
    return [];
  });
  const journals = nodeRunJournal(storage, { readOnly: true });
  const named = [
    ...history.flatMap((entry) =>
      entry.remapInJournal && entry.journalId ? [entry.journalId] : [],
    ),
    ...kept.flatMap((plan) => (plan.inJournal ? [plan.inJournal.journalId] : [])),
  ];
  let present = new Set<string>();
  try {
    present = await journals.present(named);
  } catch (err: unknown) {
    unread.push({
      store: 'forge-runs',
      folder: join(storage, 'forge-runs'),
      reason: reasonOf(err),
    });
  }
  const rows: HeldRow[] = [];
  const listed = new Set<string>();
  const atWork = (journalId: string | undefined): boolean =>
    journalId !== undefined &&
    cloneAtWork(journals.pathOf(journalId), context.self, context.checks);
  /** The calls a run that did not end a success left open, in its journal when it kept one. */
  const openOf = (journalId: string): OpenInsertCall[] => {
    try {
      return cloneCallsOpen(journals.pathOf(journalId));
    } catch (err: unknown) {
      unread.push({
        store: 'forge-runs',
        folder: join(storage, 'forge-runs'),
        reason: reasonOf(err),
      });
      return [];
    }
  };
  /** Whether a clone wrote to the org as it is now, or as it was before a refresh, its journal saying which. */
  const wroteBefore = async (
    targetOrgId: string,
    journalId: string | undefined,
    writtenAt: string,
  ): Promise<boolean> => {
    // The heads are read for a refreshed sandbox alone: any other has one org to have written to.
    if (org.formerOrganizationIds.length === 0) return false;
    const head =
      journalId !== undefined && present.has(journalId)
        ? await journals.head(journalId)
        : undefined;
    const keptId = head?.resume?.targetSalesforceOrgId;
    return panelRunOf(org, targetOrgId, { keptId, writtenAt }) === 'before';
  };
  const row = async (
    of: Pick<
      ForgeExecutionResult,
      'forgeId' | 'timestamp' | 'duration' | 'writtenBetween' | 'status' | 'interrupted'
    > & { targetOrgId: string },
    counts: Array<{ objectApiName: string; count: number }>,
    records: ForgeRunObjectRecords[] | undefined,
    journalId: string | undefined,
    relationsLeft: number,
  ): Promise<void> => {
    // One a closed window left is dated in the history by when its part began.
    const endedAt =
      (of.interrupted && journalId !== undefined
        ? lastWroteAt(journals.pathOf(journalId), journals)
        : undefined) ?? of.timestamp;
    const before = await wroteBefore(of.targetOrgId, journalId, endedAt);
    const objects = counts
      .filter(({ count }) => count > 0)
      .map(({ objectApiName, count }) => ({ objectApiName, left: count }));
    const open =
      journalId !== undefined && of.status !== 'success' && !before ? openOf(journalId) : [];
    if (objects.length === 0 && open.length === 0 && relationsLeft === 0) return;
    const began = Date.parse(of.timestamp) - (of.duration || 0);
    // A run of the history taken up again writes on, in its journal.
    const running = !before && atWork(journalId);
    rows.push({
      kind: 'forge',
      module: 'forge',
      surface: 'panel',
      runId: of.forgeId,
      startedAt: Number.isFinite(began) ? new Date(began).toISOString() : of.timestamp,
      ...(running || of.interrupted ? {} : { endedAt: of.timestamp }),
      state: before
        ? 'beforeRefresh'
        : running
          ? 'running'
          : of.interrupted
            ? 'unfinished'
            : 'ended',
      objects,
      ...(relationsLeft > 0 ? { relationsLeft } : {}),
      ...(running ? {} : openCallsOnRow(open)),
      takeBack: before
        ? { none: 'beforeRefresh' }
        : running
          ? { none: 'running' }
          : { page: 'forge' },
      ids: records ? objectsOf(records).ids : new Map(),
      until: of.writtenBetween
        ? { at: of.writtenBetween.last, clock: 'org' }
        : { at: endedAt, clock: 'machine' },
    });
  };
  for (const entry of history) {
    const { targetOrgId } = entry;
    if (targetOrgId === undefined || !byPanelId(org, targetOrgId)) continue;
    listed.add(entry.forgeId);
    if (entry.journalId) listed.add(entry.journalId);
    const journalGone = entry.remapInJournal && !(entry.journalId && present.has(entry.journalId));
    const counted = { ...entry, ...(journalGone ? { journalGone: true as const } : {}) };
    await row(
      { ...entry, targetOrgId },
      forgeRunCountsLeft(counted).map(({ objectApiName, count }) => ({ objectApiName, count })),
      entry.remapInJournal ? undefined : forgeRunRecordsLeft(entry),
      entry.journalId,
      forgeRunRelationsLeft(counted),
    );
  }
  for (const plan of kept) {
    if (listed.has(plan.forgeId) || !byPanelId(org, plan.targetOrgId)) continue;
    listed.add(plan.forgeId);
    if (plan.inJournal) listed.add(plan.inJournal.journalId);
    const journalGone = plan.inJournal !== undefined && !present.has(plan.inJournal.journalId);
    const counted = { ...plan, ...(journalGone ? { journalGone: true as const } : {}) };
    await row(
      plan,
      forgeRemovalPlanCountsLeft(counted),
      plan.inJournal ? undefined : forgeRemovalPlanLeft(plan),
      plan.inJournal?.journalId,
      forgeRunRelationsLeft(counted),
    );
  }
  // A run a closed window left: its journal, which the Forge page takes in
  // as it lists its runs, and offers for removal.
  let failed: string | undefined;
  try {
    // Whose records one that does not read names is not known: they may be this org's.
    const left = await journals.leftOver(undefined, () => (failed ??= 'does not parse'));
    for (const read of left) {
      if (listed.has(read.journalId) || !byPanelId(org, read.targetOrgId)) continue;
      const { objects, ids } = objectsOf(withUnattributed(read.created, read.unattributed));
      const wroteAt = lastWroteAt(journals.pathOf(read.journalId), journals) ?? read.partStartedAt;
      const keptId = read.resume?.targetSalesforceOrgId;
      const before = panelRunOf(org, read.targetOrgId, { keptId, writtenAt: wroteAt }) === 'before';
      const open = before ? [] : cloneCallsOpen(journals.pathOf(read.journalId));
      const relationsLeft = relationsLeftOf(read);
      if (objects.length === 0 && open.length === 0 && relationsLeft === 0) continue;
      const running = !before && atWork(read.journalId);
      rows.push({
        kind: 'forge',
        module: 'forge',
        surface: 'panel',
        runId: read.journalId,
        startedAt: read.startedAt,
        state: before ? 'beforeRefresh' : running ? 'running' : 'unfinished',
        objects,
        ...(relationsLeft > 0 ? { relationsLeft } : {}),
        ...(running ? {} : openCallsOnRow(open)),
        takeBack: before
          ? { none: 'beforeRefresh' }
          : running
            ? { none: 'running' }
            : { page: 'forge' },
        ids,
        until: { at: wroteAt, clock: 'machine' },
      });
    }
  } catch (err: unknown) {
    failed ??= reasonOf(err);
  }
  if (failed !== undefined) {
    unread.push({ store: 'forge-runs', folder: join(storage, 'forge-runs'), reason: failed });
  }
  return rows;
}

/** The line that takes back the loads of the sas `sasDir` into the org: its removal's preview. */
function loadTakeBack(sasDir: string, alias: string): Pick<InventoryTakeBack, 'command'> {
  return {
    command: {
      tool: 'frozen',
      words: [
        'remove',
        '--config',
        '<frozen.json>',
        '--sas-dir',
        sasDir,
        '--target',
        alias,
        '--preview',
      ],
    },
  };
}

/**
 * What the calls of a load no answer came for leave on its row: the first
 * that went by REST — the next one named once it is settled, as of a Seed or a
 * Sync run —, and each Bulk API job by its id, which its removal reads back.
 *
 * @param alone - Whether none of the load's records is left: its calls are all it leaves.
 */
function loadCallsOnRow(
  stopped: readonly StoppedCall[],
  alone: boolean,
): Pick<InventoryRow, 'inFlightCall' | 'jobsUnanswered'> {
  const call = stopped.find((each) => each.call.job === undefined);
  const jobs = stopped.flatMap(({ call: { job, objectApiName, rows, at } }) =>
    job !== undefined ? [{ job, objectApiName, rows, at }] : [],
  );
  return {
    ...(call ? { inFlightCall: loadCallOnRow(call, alone) } : {}),
    ...(jobs.length > 0 ? { jobsUnanswered: jobs } : {}),
  };
}

/**
 * The call a load left without an answer, as its row says it, with the end of the
 * name of the journal that names it. The name's start is left out, the
 * target's Organization Id in it.
 */
function loadCallOnRow(
  stopped: StoppedCall,
  alone: boolean,
): NonNullable<InventoryRow['inFlightCall']> {
  const { call, journal } = stopped;
  const at = journal?.lastIndexOf('.load-') ?? -1;
  const loadedAt = alone && callDatable(stopped) ? (stopped.loadedAt ?? stopped.asLoad) : undefined;
  return {
    objectApiName: call.objectApiName,
    rows: call.rows,
    at: call.at,
    ...(call.broke ? { broke: true as const } : {}),
    ...(journal !== undefined && at >= 0 ? { journal: journal.slice(at + 1) } : {}),
    ...(loadedAt !== undefined ? { loadedAt } : {}),
  };
}

/** The Frozen loads a sas keeps of the org, each with the records it created still mapped. */
async function frozenRows(
  sasDir: string,
  org: InventoryOrg,
  guard: SasPathGuard,
  command: boolean,
  unread: InventoryUnread[],
): Promise<HeldRow[]> {
  const rows: HeldRow[] = [];
  try {
    for (const key of await mappedOrgIds(sasDir, guard)) {
      // Of the org its files say they were loaded into: one refreshed since it
      // was registered answers with another id than the page's files are named by.
      const loadedInto = organizationIdOfSasKey(sasDir, key, guard);
      const matched: Matched =
        (loadedInto === undefined ? undefined : byOrganizationId(org, loadedInto)) ??
        (byPanelId(org, key) ? 'now' : byOrganizationId(org, key));
      if (matched === undefined) continue;
      const store = new SasReferenceIdMappingStore(sasDir, { guard, orgId: key });
      const loads = await store.recordedLoads();
      // The calls of the loads no answer came for that nothing settled.
      // A journal that does not read fails the read, as it fails a load: it may
      // name a call. Said unread, the loads of the sas are listed all the same;
      // read with the rest, it took them out of the inventory too.
      let stoppedCalls: StoppedCall[] = [];
      try {
        stoppedCalls = await store.stoppedCalls();
      } catch (err: unknown) {
        unread.push({ store: 'sas', folder: sasDir, reason: reasonOf(err) });
      }
      /** The line that takes a load of the sas back: its removal's preview, which names its calls too. */
      const takeBack = (state: InventoryRow['state']): InventoryTakeBack =>
        state === 'beforeRefresh'
          ? { none: 'beforeRefresh' }
          : {
              // The page finds the loads of a command line by their org too (`sasFilesOf`).
              ...(org.panelIds.length > 0 ? { page: 'frozen' as const } : {}),
              ...(command ? loadTakeBack(resolve(sasDir), org.lineAlias) : {}),
            };
      for (const load of loads) {
        // A load kept before loads said what they created cannot be told from what it linked.
        if (!load.created) continue;
        const records = load.created.map(({ objectApiName, referenceIds }) => ({
          objectApiName,
          ids: referenceIds.flatMap((reference) => load.mapping.get(reference) ?? []),
        }));
        const { objects, ids } = objectsOf(records);
        const state = matched === 'before' ? 'beforeRefresh' : 'ended';
        // What the org took of these is in no file, as of a Seed or a Sync run
        // killed during one. A load whose every record named was taken back
        // keeps them until something settles them, and a load of the sas is
        // refused for them: left out for leaving no record, a call went unsaid
        // here while the refusal named it.
        const calls =
          state === 'ended'
            ? stoppedCalls.filter((stopped) => stopped.loadedAt === load.endedAt)
            : [];
        if (objects.length === 0 && calls.length === 0) continue;
        rows.push({
          kind: 'frozen',
          module: 'frozen',
          runId: load.endedAt,
          ...(load.startedAt !== undefined ? { startedAt: load.startedAt } : {}),
          endedAt: load.endedAt,
          state,
          objects,
          ...loadCallsOnRow(calls, objects.length === 0),
          takeBack: takeBack(state),
          ids,
          until: load.writtenBetween
            ? { at: load.writtenBetween.last, clock: 'org' }
            : { at: load.endedAt, clock: 'machine' },
        });
      }
      // A load killed during the call that would have named its first record:
      // no load a removal or a reload reads, its journal naming the call
      // alone. Left out, `audit --left` said nothing was left in the org, the
      // call's records there. Listed by the call, on the model of a load's,
      // as stopped as it wrote, with no end and no record: its call is all it
      // leaves, as of a load whose records all went, which is how `audit
      // --left` tells both from a load whose sweep looks through it
      // (`loadCallAlone.ts`). Its removal's preview names the call too. A
      // load whose first calls broke may hold several: one row, its load's.
      const unnamed = stoppedCalls.filter((stopped) => stopped.loadedAt === undefined);
      for (const stopped of unnamed) {
        const calls = unnamed.filter((each) => each.startedAt === stopped.startedAt);
        if (calls[0] !== stopped) continue;
        const state = matched === 'before' ? 'beforeRefresh' : 'unfinished';
        rows.push({
          kind: 'frozen',
          module: 'frozen',
          runId: stopped.startedAt,
          startedAt: stopped.startedAt,
          state,
          objects: [],
          ...(state === 'unfinished' ? loadCallsOnRow(calls, true) : {}),
          takeBack: takeBack(state),
          ids: new Map(),
          until: { at: stopped.call.at, clock: 'machine' },
        });
      }
    }
  } catch (err: unknown) {
    unread.push({ store: 'sas', folder: sasDir, reason: reasonOf(err) });
  }
  return rows;
}

/**
 * The replays of checkpoints into the org, the panel's and the command line's
 * alike: a row per checkpoint, its replays together, as one removal takes
 * them all back (`checkpoint replay --remove`), the checkpoint kept or not.
 * Each folder is read as a sas is: a replay is a Frozen load. Left out, a
 * replay of thousands of records read as nothing left. Those an environment
 * made are kept with its checkpoints, and counted under it; those of a
 * checkpoint kept with `--store` are beside it, and read when that store is
 * given ({@link replayStoreOf}), their removal naming it.
 *
 * The command line indexes each load of a replay as a load of the replay's
 * folder: each folder read gives its mark to `sasRead`. Unmarked, the replay
 * read as a load kept in a sas not read, after its removal too, for as long
 * as the index keeps the line.
 */
async function replayRows(
  root: string,
  org: InventoryOrg,
  guard: SasPathGuard,
  unread: InventoryUnread[],
  sasRead: Set<string>,
  store?: string,
): Promise<HeldRow[]> {
  const rows: HeldRow[] = [];
  const failed: InventoryUnread[] = [];
  try {
    for (const source of await namesIn(root)) {
      for (const checkpointId of await namesIn(join(root, source))) {
        if (!checkpointIdSchema.safeParse(checkpointId).success) continue;
        const folder = join(root, source, checkpointId);
        sasRead.add(sasMarkOf(folder));
        const loads = await frozenRows(folder, org, guard, false, failed);
        for (const before of [false, true]) {
          const row = replayRow(
            checkpointId,
            loads.filter((load) => (load.state === 'beforeRefresh') === before),
            org.lineAlias,
            store,
          );
          if (row) rows.push(row);
        }
      }
    }
  } catch (err: unknown) {
    failed.push({ store: REPLAYS_FOLDER, folder: root, reason: reasonOf(err) });
  }
  // Said once, by the folder of them all: a replay's own is named after an org.
  const [first] = failed;
  if (first) unread.push({ store: REPLAYS_FOLDER, folder: root, reason: first.reason });
  return rows;
}

/**
 * The store of checkpoints a folder given as a sas is, or is inside the
 * replays of: `--store` keeps the replays of its checkpoints in it, under
 * `.replays/<organization>/<checkpoint>`. Each is a Frozen load of its folder,
 * and read as one it was offered the removal of `sandforge frozen`, with a
 * configuration no replay has. Undefined for a sas.
 */
async function replayStoreOf(dir: string): Promise<string | undefined> {
  for (const at of [dir, dirname(dir), dirname(dirname(dir))]) {
    if (basename(at) === NAMED_STORE_REPLAYS_FOLDER) return dirname(at);
  }
  return (await isThere(join(dir, NAMED_STORE_REPLAYS_FOLDER))) ? dir : undefined;
}

/**
 * The marks of the folders of the replays the environments ran, kept with
 * their checkpoints (`envCheckpointStoreOf`, under `.replays`), added to
 * `sasRead`: their loads are in the command line's index as those of a sas,
 * and are counted under their environment, or went with it. A folder that
 * cannot be listed adds none, and its loads are said kept in a sas not read.
 */
async function environmentReplayMarks(journalRoot: string, sasRead: Set<string>): Promise<void> {
  const root = join(journalRoot, 'checkpoints', NAMED_STORE_REPLAYS_FOLDER);
  let sources: string[];
  try {
    sources = await namesIn(root);
  } catch {
    return;
  }
  for (const source of sources) {
    const checkpointIds = await namesIn(join(root, source)).catch(() => []);
    for (const checkpointId of checkpointIds) {
      if (checkpointIdSchema.safeParse(checkpointId).success) {
        sasRead.add(sasMarkOf(join(root, source, checkpointId)));
      }
    }
  }
}

/** The replays of a checkpoint into the org, each a load of its folder, as one row. */
function replayRow(
  checkpointId: string,
  loads: readonly HeldRow[],
  alias: string,
  store: string | undefined,
): HeldRow | undefined {
  if (loads.length === 0) return undefined;
  const objects = summed(loads.map((load) => load.objects));
  const ids = new Map<string, string[]>();
  for (const load of loads) {
    for (const [object, some] of load.ids) ids.set(object, [...(ids.get(object) ?? []), ...some]);
  }
  const ascending = (dates: Array<string | undefined>): string[] =>
    dates.filter((date): date is string => date !== undefined).sort();
  const startedAt = ascending(loads.map((load) => load.startedAt))[0];
  const endedAt = ascending(loads.map((load) => load.endedAt)).at(-1);
  const until = loads
    .flatMap((load) => (load.until ? [load.until] : []))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .at(-1);
  const inFlightCall = loads.find((load) => load.inFlightCall)?.inFlightCall;
  const jobsUnanswered = loads.flatMap((load) => load.jobsUnanswered ?? []);
  const state = loads.some((load) => load.state === 'beforeRefresh')
    ? 'beforeRefresh'
    : loads.some((load) => load.state === 'unfinished')
      ? 'unfinished'
      : 'ended';
  const removal = [
    'replay',
    '--checkpoint',
    checkpointId,
    '--target',
    alias,
    ...(store !== undefined ? ['--store', store] : []),
    '--remove',
  ];
  return {
    kind: 'replay',
    module: 'checkpoint',
    runId: checkpointId,
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(endedAt !== undefined && state !== 'unfinished' ? { endedAt } : {}),
    state,
    objects,
    ...(inFlightCall ? { inFlightCall } : {}),
    ...(jobsUnanswered.length > 0 ? { jobsUnanswered } : {}),
    ...(store !== undefined ? { replayStore: store } : {}),
    // A replay of which nothing named is left has only its call to look for:
    // by its removal's sweep, the replay named by its date, when something
    // dates that call; by hand, then to settle, otherwise. Asked neither way,
    // its removal says there is nothing to take back. A Bulk API job, that
    // removal reads back.
    ...(state !== 'beforeRefresh' && objects.length === 0 && inFlightCall
      ? {
          settle: {
            tool: 'checkpoint' as const,
            words: [
              ...removal,
              ...(inFlightCall.loadedAt !== undefined
                ? ['--loaded-at', inFlightCall.loadedAt, '--sweep-list']
                : [ACCEPT_UNREAD_CALL, callWord(inFlightCall)]),
            ],
          },
        }
      : {}),
    takeBack:
      state === 'beforeRefresh'
        ? { none: 'beforeRefresh' }
        : objects.length === 0 && jobsUnanswered.length === 0
          ? {}
          : {
              command: {
                tool: 'checkpoint',
                words: [...removal, '--preview'],
              },
            },
    ids,
    ...(until ? { until } : {}),
  };
}

/** What a run of `sandforge users` holds, by the object of each access it created. */
const ACCESS_OBJECT: Readonly<Record<string, string>> = {
  permissionSet: 'PermissionSetAssignment',
  permissionSetGroup: 'PermissionSetAssignment',
  group: 'GroupMember',
  permissionSetLicense: 'PermissionSetLicenseAssign',
};

/** A run of `sandforge users` as a row, or undefined when a removal took it all back. */
function usersRow(
  record: UsersRunRecord,
  matched: 'now' | 'before',
  alias: string,
  atWork: boolean,
): HeldRow | undefined {
  const last = record.removals?.at(-1);
  if (last?.status === 'success') return undefined;
  const ids = new Map<string, string[]>();
  for (const access of record.users.flatMap((user) => user.accesses)) {
    const object = ACCESS_OBJECT[access.what] ?? access.what;
    ids.set(object, [...(ids.get(object) ?? []), access.id]);
  }
  // What it was giving as it stopped, no id known of it, may be in the org:
  // counted with the rest, for its removal to read.
  for (const give of (record.openCalls ?? []).flatMap((call) => call.gives)) {
    const object = ACCESS_OBJECT[give.what] ?? give.what;
    ids.set(object, [...(ids.get(object) ?? []), give.of]);
  }
  if (ids.size === 0) return undefined;
  const state =
    matched === 'before'
      ? 'beforeRefresh'
      : record.status !== 'running'
        ? 'ended'
        : atWork
          ? 'running'
          : 'unfinished';
  return {
    kind: 'users',
    module: 'users',
    surface: 'cli',
    runId: `run-${record.run}`,
    startedAt: record.startedAt,
    ...(record.endedAt !== undefined ? { endedAt: record.endedAt } : {}),
    state,
    objects: [...ids].map(([objectApiName, list]) => ({ objectApiName, left: list.length })),
    ...(last ? { lastRemoval: { status: last.status, kept: last.kept } } : {}),
    takeBack:
      state === 'beforeRefresh' || state === 'running'
        ? { none: state }
        : {
            command: {
              tool: 'users',
              words: ['remove', '--org', alias, '--run', String(record.run)],
            },
          },
    // A removal reads the users again itself: nothing of a run of users is recounted.
    ids: new Map(),
  };
}

/** The Organization Ids the org is filed under, each with whether it is the one it answers as now. */
function organizationIdsOf(org: InventoryOrg): Array<{ id: string; matched: 'now' | 'before' }> {
  return [
    ...(org.organizationId !== undefined
      ? [{ id: org.organizationId, matched: 'now' as const }]
      : []),
    ...org.formerOrganizationIds.map((id) => ({ id, matched: 'before' as const })),
  ].filter(({ id }) => ORGANIZATION_ID.test(id));
}

/** The runs of `sandforge users` on the org, by run, newest first. */
async function usersRows(
  journalRoot: string,
  org: InventoryOrg,
  guard: SasPathGuard,
  unread: InventoryUnread[],
  who: { self: RunWriterHost; checks: RunWriterChecks },
): Promise<Map<string, HeldRow>> {
  const folder = join(journalRoot, 'users');
  const rows = new Map<string, HeldRow>();
  try {
    const store = new UsersRunStore({ root: folder, guard });
    for (const { id, matched } of organizationIdsOf(org)) {
      const records = await store.list(id);
      const replaced = new Set(records.flatMap((record) => record.replaces ?? []));
      for (const record of records) {
        // A run another took over: what it held is the other's now.
        if (replaced.has(record.run)) continue;
        const atWork = record.status === 'running' && store.isAtWork(id, record.run, who);
        const row = usersRow(record, matched, org.lineAlias, atWork);
        if (row) rows.set(`${matched}:${record.run}`, row);
      }
    }
  } catch (err: unknown) {
    unread.push({ store: 'users', folder, reason: reasonOf(err) });
  }
  return rows;
}

/** A summary an environment keeps of a run, read as JSON; undefined when it is not there or does not read. */
async function summaryOf(
  stateDir: string,
  summary: string | undefined,
): Promise<Record<string, unknown> | undefined> {
  if (summary === undefined) return undefined;
  try {
    const raw: unknown = JSON.parse(await readFile(join(stateDir, summary), 'utf8'));
    return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The objects of lists summed, each object once. */
function summed(lists: ReadonlyArray<readonly InventoryObject[]>): InventoryObject[] {
  const left = new Map<string, number>();
  for (const objects of lists) {
    for (const { objectApiName, left: count } of objects) {
      left.set(objectApiName, (left.get(objectApiName) ?? 0) + count);
    }
  }
  return [...left].map(([objectApiName, count]) => ({ objectApiName, left: count }));
}

/** What the inventory found before the environments took their runs. */
interface Found {
  seeds: HeldRow[];
  clones: HeldRow[];
  users: Map<string, HeldRow>;
}

/**
 * The environments applied to the org that were not destroyed, each with the
 * runs it applied that the stores keep: taken out of `found`, so a run is
 * listed under its environment and nowhere else. A resource whose runs no
 * store keeps — a replay's — is counted from the state. A run the
 * environment took back — its resource destroyed, or the run taken back
 * whole by a replace or a removal — is taken out of `found` too, and listed
 * nowhere: its removal is filed in the environment's folder, never beside
 * the run's own file, which read alone says all the run created is left.
 */
async function environmentRows(
  journalRoot: string,
  org: InventoryOrg,
  found: Found,
  guard: SasPathGuard,
  unread: InventoryUnread[],
  sasRead: Set<string>,
): Promise<HeldRow[]> {
  const envRoot = join(journalRoot, 'env');
  const rows: HeldRow[] = [];
  for (const { id, matched } of organizationIdsOf(org)) {
    const orgFolder = join(envRoot, organizationKey(id));
    let names: string[];
    try {
      names = await namesIn(orgFolder);
    } catch (err: unknown) {
      unread.push({ store: 'env', folder: envRoot, reason: reasonOf(err) });
      continue;
    }
    for (const name of names) {
      const stateDir = join(orgFolder, name);
      let state: EnvState;
      try {
        const text = await readFile(join(stateDir, 'state.json'), 'utf8');
        state = envStateSchema.parse(JSON.parse(text)) as EnvState;
      } catch (err: unknown) {
        if (absent(err)) continue;
        unread.push({ store: 'env', folder: envRoot, reason: reasonOf(err) });
        continue;
      }
      /** The row a store keeps of one of the environment's runs, taken out of `found`. */
      const claim = async (run: EnvRun): Promise<HeldRow | undefined> => {
        const take = (rowsOf: HeldRow[], pick: (row: HeldRow) => boolean): HeldRow | undefined => {
          const at = rowsOf.findIndex(pick);
          return at < 0 ? undefined : rowsOf.splice(at, 1)[0];
        };
        if (run.script === 'sandforge-seed' && run.runId !== undefined) {
          return take(found.seeds, (row) => row.runId === run.runId);
        }
        if (run.script === 'sandforge-clone') {
          const journal = (await summaryOf(stateDir, run.summary))?.['journal'];
          if (typeof journal !== 'string') return undefined;
          const path = resolve(journal);
          return take(
            found.clones,
            (row) => row.journal !== undefined && resolve(row.journal) === path,
          );
        }
        if (run.script === 'sandforge-users') {
          const number = (await summaryOf(stateDir, run.summary))?.['run'];
          if (typeof number !== 'number') return undefined;
          const row = found.users.get(`${matched}:${number}`);
          found.users.delete(`${matched}:${number}`);
          return row;
        }
        return undefined;
      };
      const all = Object.entries(state.resources);
      // The loads of an environment are counted under it, or went with it.
      for (const run of all.flatMap(([, resource]) => resource.runs)) {
        if (run.sas !== undefined) sasRead.add(sasMarkOf(join(stateDir, run.sas)));
      }
      for (const [, resource] of all) {
        for (const run of resource.runs) {
          if (resource.status === 'destroyed' || run.takenBack === true) await claim(run);
        }
      }
      const resources = all.filter(([, resource]) => resource.status !== 'destroyed');
      if (resources.length === 0) continue;
      const runs: HeldRow[] = [];
      const counted: InventoryObject[] = [];
      for (const [, resource] of resources) {
        for (const run of resource.runs) {
          if (run.script === 'sandforge-frozen' && run.sas !== undefined) {
            const loads = await frozenRows(join(stateDir, run.sas), org, guard, false, unread);
            // The folder of an environment is named after its org, whose
            // Organization Id a row never says: the person puts it in.
            const sas = join(envRoot, '<Organization Id>', name, run.sas);
            runs.push(
              ...loads.map((row) => ({
                ...row,
                surface: 'env' as const,
                // Of a load whose calls alone are left, the removal that takes
                // the word that settles one, or reads its job back, as outside
                // an environment.
                takeBack:
                  (row.inFlightCall ?? row.jobsUnanswered) !== undefined && row.objects.length === 0
                    ? loadTakeBack(sas, org.lineAlias)
                    : {},
              })),
            );
            continue;
          }
          // A masking is no record left; a run taken back whole left none.
          if (run.script === 'sandforge-dataops' || run.takenBack) continue;
          const claimed = await claim(run);
          if (claimed) {
            runs.push({ ...claimed, surface: 'env', takeBack: {} });
            continue;
          }
          // A run no store of this machine keeps — a replay's — counted as the state counts it.
          for (const object of run.objects) {
            if (object.created > 0) {
              counted.push({ objectApiName: object.objectApiName, left: object.created });
            }
          }
        }
      }
      const unfinished = resources.some(
        ([, resource]) => resource.status === 'applying' || resource.status === 'destroying',
      );
      const started = resources
        .flatMap(([, resource]) => resource.runs.map((run) => run.startedAt))
        .sort()[0];
      const objects = summed([...runs.map((run) => run.objects), counted]);
      rows.push({
        kind: 'environment',
        module: 'env',
        surface: 'env',
        runId: state.env,
        ...(started !== undefined ? { startedAt: started } : {}),
        endedAt: state.updatedAt,
        state: matched === 'before' ? 'beforeRefresh' : unfinished ? 'unfinished' : 'ended',
        objects,
        resources: resources.map(([resourceName, resource]) => ({
          name: resourceName,
          kind: resource.kind,
          status: resource.status,
        })),
        runs,
        takeBack:
          matched === 'before'
            ? { none: 'beforeRefresh' }
            : { command: { tool: 'env', words: ['destroy', '--org', org.lineAlias] } },
        ids: new Map(),
      });
    }
  }
  return rows;
}

/** The assignments the mutes of runs made on the org that no release took back. */
async function muteRows(
  dir: string,
  org: InventoryOrg,
  checks: RunWriterChecks | undefined,
  unread: InventoryUnread[],
): Promise<HeldRow[]> {
  const rows: HeldRow[] = [];
  for (const { id, matched } of organizationIdsOf(org)) {
    try {
      const peeked = await peekMuteLeases(dir, id, checks ? { checks } : {});
      for (const reason of new Set(peeked.unread)) {
        unread.push({ store: 'mute-leases', folder: dir, reason });
      }
      for (const lease of peeked.leases) {
        // A lease that ended as it assigned a set names no assignment of it,
        // made or not: skipped, the run that assigned it last was never
        // listed, and its user may hold the bypass. Its release looks the set
        // up by user and set.
        const unsure = lease.assigning && !lease.live;
        if (lease.created.length === 0 && !unsure) continue;
        const state =
          matched === 'before' ? 'beforeRefresh' : lease.live ? 'running' : 'unfinished';
        rows.push({
          kind: 'mute',
          module: 'mute',
          runId: lease.runId,
          startedAt: lease.acquiredAt,
          state,
          objects:
            lease.created.length > 0
              ? [{ objectApiName: 'PermissionSetAssignment', left: lease.created.length }]
              : [],
          ...(unsure ? { leftUncounted: ['PermissionSetAssignment'] } : {}),
          // A lease that no longer holds was released by the next run that
          // muted the org as the same user, and by nothing else: its user
          // kept the bypass, and the line had no command to give. The release
          // asks before it deletes, and never touches a lease that holds.
          takeBack:
            state === 'running'
              ? { none: 'running' }
              : state === 'beforeRefresh'
                ? { none: 'beforeRefresh' }
                : {
                    command: {
                      tool: 'audit',
                      words: ['--left', '--release-mute', '--org', org.lineAlias],
                    },
                  },
          ids: new Map([['PermissionSetAssignment', lease.created]]),
        });
      }
    } catch (err: unknown) {
      unread.push({ store: 'mute-leases', folder: dir, reason: reasonOf(err) });
    }
  }
  return rows;
}

/** Whether an entry names the org as it is now by its id: the panel's names a refreshed sandbox by the same id since. */
function ofTheOrg(entry: AuditLogEntry, org: InventoryOrg): boolean {
  const { orgId, timestamp: writtenAt } = entry;
  if (orgId === undefined) return false;
  if (byOrganizationId(org, orgId) === 'now') return true;
  return panelRunOf(org, orgId, { keptId: undefined, writtenAt }) === 'now';
}

/**
 * Whether an entry is of a run into the org as it is now: by its id, or by
 * its name when its id is no Organization Id, the panel's own. One of
 * another Organization Id under the same alias wrote to the sandbox of
 * before a refresh, or to another org.
 */
function wroteTo(entry: AuditLogEntry, org: InventoryOrg): boolean {
  if (ofTheOrg(entry, org)) return true;
  return !ORGANIZATION_ID.test(entry.orgId ?? '') && byName(org, entry.orgAlias);
}

/**
 * The runs of the trail that created records no store of this machine keeps
 * the ids of: an Autopilot copy with no run file, made before 1.96.0, which
 * kept none, or whose file is gone. Each with the dry run of the cleanup of
 * what was created since its day. One whose file the bound dropped once its
 * removal had left nothing is none of them; of one it dropped before that,
 * the objects it left.
 */
function notTrackedOf(
  trail: readonly AuditLogEntry[],
  org: InventoryOrg,
  { autopilotKept, autopilotDropped }: AutopilotRunsKnown,
): InventoryNotTracked[] {
  return trail.flatMap((entry): InventoryNotTracked[] => {
    if (entry.action !== 'autopilot_execute' || entry.outcome === 'stopped') return [];
    if (entry.operationId !== undefined && autopilotKept.has(entry.operationId)) return [];
    const left = autopilotDropped.get(entry.operationId ?? '');
    if (!wroteTo(entry, org)) return [];
    const objects = (entry.objects ?? [])
      .filter(({ created = 0, objectApiName }) => created > 0 && left?.has(objectApiName) !== false)
      .map((object) => ({ objectApiName: object.objectApiName, created: object.created ?? 0 }));
    if (objects.length === 0) return [];
    return [
      {
        module: 'autopilot',
        surface: entry.surface ?? 'panel',
        at: entry.timestamp,
        objects,
        hint: {
          tool: 'cleanup',
          words: [
            '--target',
            org.lineAlias,
            '--since',
            entry.timestamp.slice(0, 10),
            '--objects',
            objects.map((object) => object.objectApiName).join(','),
            '--dry-run',
          ],
        },
      },
    ];
  });
}

/** The copies the machine keeps, counted by kind; one with none of its records left here is none. */
function localCopiesOf(found: LocalCopiesFound): InventoryLocalCopies {
  const count = (kind: string): number =>
    found.copies.filter((copy) => copy.kind === kind && copy.nothingLeft !== true).length;
  return {
    checkpoints: count('checkpoint'),
    rewinds: count('rewind'),
    snapshots: count('snapshot'),
    backups: count('backup'),
    environments: count('environment'),
  };
}

/** Newest first; a row that does not say when it began last. */
function newestFirst(
  a: Pick<InventoryRow, 'startedAt'>,
  b: Pick<InventoryRow, 'startedAt'>,
): number {
  return Date.parse(b.startedAt ?? '') - Date.parse(a.startedAt ?? '') || 0;
}

/**
 * What SandForge left in the org `org` names, as this machine keeps it: see
 * the module's comment. Nothing is written and no org is asked.
 */
export async function readOrgInventory(
  org: InventoryOrg,
  places: InventoryPlaces,
): Promise<HeldInventory> {
  const unread: InventoryUnread[] = [];
  const guard = places.guard ?? new SasPathGuard();
  const context = {
    org,
    surfaces: surfacesOf(places.trail),
    self: places.self ?? THIS_HOST,
    checks: places.checks ?? {},
    autopilotKept: new Set<string>(),
    autopilotDropped: new Map<string, Set<string>>(),
  };
  // One that is not there holds none; one that does not read is noted: the
  // line of its runs has no `--store`, and nothing said why.
  const configurations = configurationsRead((folder, err) => {
    if (!absent(err)) {
      unread.push({ store: 'sync-configurations', folder, reason: reasonOf(err) });
    }
  });
  /** The marks of the sas read, which a load recorded on this machine is held against. */
  const sasRead = new Set<string>();
  const panelRuns =
    places.panelStorage !== undefined
      ? await runFileRows(places.panelStorage, true, org, context, unread, configurations)
      : [];
  const cliRuns = await runFileRows(
    places.journalRoot,
    false,
    org,
    context,
    unread,
    configurations,
  );
  const found: Found = {
    seeds: cliRuns.filter((row) => row.module === 'seed'),
    clones: await cliForgeRows(places.journalRoot, org, context, unread),
    users: await usersRows(places.journalRoot, org, guard, unread, context),
  };
  const environments = await environmentRows(
    places.journalRoot,
    org,
    found,
    guard,
    unread,
    sasRead,
  );
  const panelClones =
    places.panelStorage !== undefined
      ? await panelForgeRows(
          places.panelStorage,
          places.panelForgeHistory ?? [],
          org,
          context,
          unread,
        )
      : [];
  const loads: HeldRow[] = [];
  const ownReplays = resolve(places.journalRoot, REPLAYS_FOLDER);
  const replayStores = new Set<string>();
  for (const sasDir of [...new Set(places.sasDirs.map((dir) => resolve(dir)))]) {
    // The replays this machine keeps are read below, whatever is given.
    if (sasDir === ownReplays || sasDir.startsWith(ownReplays + sep)) continue;
    const store = await replayStoreOf(sasDir);
    if (store !== undefined) replayStores.add(store);
    if (store !== undefined && store !== sasDir) continue;
    loads.push(...(await frozenRows(sasDir, org, guard, true, unread)));
    // A folder that is gone says nothing of the loads recorded in it.
    if (await isThere(sasDir)) sasRead.add(sasMarkOf(sasDir));
  }
  // The replays of the environments, kept so too, are counted under them.
  replayStores.delete(resolve(places.journalRoot, 'checkpoints'));
  const replays = await replayRows(ownReplays, org, guard, unread, sasRead);
  for (const store of replayStores) {
    const root = join(store, NAMED_STORE_REPLAYS_FOLDER);
    replays.push(...(await replayRows(root, org, guard, unread, sasRead, store)));
  }
  const rows = [
    ...panelRuns,
    ...found.seeds,
    ...cliRuns.filter((row) => row.module !== 'seed'),
    ...found.clones,
    ...panelClones,
    ...loads,
    ...replays,
    ...found.users.values(),
    ...environments,
    ...(await muteRows(places.muteLeasesDir, org, places.checks, unread)),
  ].sort(newestFirst);
  await environmentReplayMarks(places.journalRoot, sasRead);
  unread.push(
    ...loadsElsewhere({
      journalRoot: places.journalRoot,
      ...(org.organizationId !== undefined ? { organizationId: org.organizationId } : {}),
      trail: places.trail.filter((entry) => wroteTo(entry, org)),
      read: sasRead,
    }),
  );
  return {
    readAt: new Date(places.now?.() ?? Date.now()).toISOString(),
    rows,
    ...(places.localCopies ? { localCopies: localCopiesOf(places.localCopies) } : {}),
    notTracked: notTrackedOf(places.trail, org, context),
    unread: [
      ...unread,
      ...(places.localCopies?.unread ?? []).map(({ folder, reason }) => ({
        store: 'copies',
        folder,
        reason,
      })),
    ],
    panelRead: places.panelStorage !== undefined,
    organizationIdKnown: org.organizationId !== undefined,
  };
}

/** What a row left in a production org says in place of the removal that would delete it. */
export const NOTHING_DELETED_IN_PRODUCTION =
  'SandForge deletes nothing in a production org: what it left stays there until someone ' +
  'deletes it in the org itself';

/** Whether what a row leaves is values and records its removal gives back alone, with nothing to delete. */
function onlyGivesBack(row: HeldRow): boolean {
  return (
    row.module === 'sync' &&
    row.objects.length === 0 &&
    row.inFlightCall === undefined &&
    row.jobsUnanswered === undefined
  );
}

/** {@link inProductionOrg}, of one row. */
function rowInProduction(row: HeldRow): HeldRow {
  const { command, page } = row.takeBack;
  const runs = row.runs ? { runs: row.runs.map(rowInProduction) } : {};
  if (command === undefined && (page === undefined || onlyGivesBack(row))) {
    return { ...row, ...runs };
  }
  const left = row.inFlightCall !== undefined || row.jobsUnanswered !== undefined;
  const lists = left && (command?.tool === 'seed' || command?.tool === 'sync');
  return {
    ...row,
    ...runs,
    takeBack: {
      ...(command !== undefined && lists
        ? {
            command: {
              ...command,
              words: command.words.map((word) => (word === '--preview' ? '--sweep-list' : word)),
            },
          }
        : {}),
      ...(page !== undefined ? { page } : {}),
      none: 'production',
    },
  };
}

/**
 * The inventory of a production org: nothing of SandForge deletes there. A
 * run may have written to one all the same, once a person confirmed it in the
 * panel, and its row gave the line of a removal the command refuses
 * (`PRODUCTION_TARGET`), the way out of an Autopilot run among them.
 *
 * Kept: the page of a run of the panel, which lists its records and gives
 * back in a production org the values a Sync wrote over; and, of a run cut
 * short during a call or a Bulk API job, the listing of what its user created
 * then, which deletes nothing and is taken there.
 *
 * @param options - `heldFor` where the org was not asked what it is, but is
 *   held for a production one, as the panel holds one whose kind it does not
 *   know: a run of the command line keeps its line then, the command having
 *   asked the org before it wrote there, as it does again before it deletes.
 */
export function inProductionOrg(
  held: HeldInventory,
  { heldFor = false }: { heldFor?: boolean } = {},
): HeldInventory {
  const ofThePanel = ({ surface }: HeldRow): boolean =>
    surface === 'panel' || surface === 'pipeline';
  return {
    ...held,
    rows: held.rows.map((row) => (heldFor && !ofThePanel(row) ? row : rowInProduction(row))),
  };
}

/** Whether a row gives a line that a production org refuses: what its org is then has to be known. */
export function linesRefusedInProduction(held: HeldInventory): boolean {
  const refused = (row: HeldRow): boolean =>
    (row.takeBack.command !== undefined && row.takeBack.none === undefined) ||
    (row.runs ?? []).some(refused);
  return held.rows.some(refused);
}

/** A row as it leaves the extension: counts, objects and dates, the ids it holds left behind. */
function publicRow(row: HeldRow): InventoryRow {
  const { ids: _ids, until: _until, journal: _journal, runs, ...rest } = row;
  void _ids;
  void _until;
  void _journal;
  return { ...rest, ...(runs ? { runs: runs.map(publicRow) } : {}) };
}

/** What leaves the extension of an inventory: never an id of a record. */
export function publicInventoryOf(held: HeldInventory): OrgInventory {
  return { ...held, rows: held.rows.map(publicRow) };
}

/**
 * Whether a row leaves something in the org: a run that ended or stopped, not
 * one running now, nor one of the org before its refresh.
 */
export function leavesSome(row: Pick<InventoryRow, 'state'>): boolean {
  return row.state === 'ended' || row.state === 'unfinished';
}

/**
 * What `audit --left` and `runs_left` say when nothing left was found but
 * runs at work now: what they leave is not known until they end, and is
 * never said to be nothing.
 */
export function runningApartWords(org: string, running: number): string {
  return (
    `Nothing left in ${org} was found apart from ${running} run(s) running now: what they leave ` +
    'is known once they end.'
  );
}
