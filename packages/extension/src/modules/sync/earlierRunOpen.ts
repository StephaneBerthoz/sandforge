/**
 * The earlier runs of a saved configuration into the same org that stopped
 * part way and left records a run of it would copy a second time.
 *
 * A run leaves as they are the records an earlier run of its configuration
 * copied, by the pairs that run kept (`SyncIdMap`). A run killed during a
 * REST call kept no pair of the rows of that call, whose ids the org never
 * gave back; one killed during a Bulk API job, none of the job's; one killed
 * between a call's answer and its pairs, or by a version that kept its pairs
 * once an object's write returned, none of what it created of that object.
 * Run after one such, a configuration of 150 contacts copied the 80 the
 * killed run had left there a second time, and its dry run said `insert 150`
 * without a word. So did a run that ended all the same: a call that broke
 * once out, a job the network cut as it was read, left it its rows.
 *
 * A run of the configuration that inserts one of those objects is refused
 * before its first write, its simulation with it, until the earlier run's
 * call is settled, its job read back, or the run removed: the run's file and
 * the way out are named.
 */

import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import {
  SYNC_FILE_OBJECTS,
  createdCount,
  deletedCount,
  overwrittenCount,
  sameTargetOrg,
  syncRemovalPlan,
  syncUndeletePlan,
  type SyncRunKept,
} from './SyncRunCreations.js';
import { sameSourceOrg, type RunOrgs } from './runOrganization.js';
import {
  THIS_HOST,
  writtenElsewhere,
  type RunWriterChecks,
  type RunWriterHost,
} from './runWriter.js';

/** The code a run is refused with when an earlier run of its configuration stopped part way. */
export const SYNC_EARLIER_RUN_OPEN = 'SYNC_EARLIER_RUN_OPEN';

/**
 * What an earlier run holds that a run would copy a second time: a REST call
 * it stopped during, a Bulk API job no line of its file answers, or records
 * it created that no pair of the configuration names.
 */
export type EarlierRunOpenWhy = 'call' | 'broken' | 'job' | 'unpaired';

/** One thing an earlier run holds open, of one object the run inserts. */
export interface EarlierRunOpen {
  runId: string;
  /** The run's file. */
  file: string;
  objectApiName: string;
  /** The rows of the call or of the job; the records no pair names. */
  rows: number;
  why: EarlierRunOpenWhy;
  /**
   * Set for a run that ended, with whether History lists it by its own
   * entry — it created, wrote over or deleted records, files among them —,
   * or among the runs that never ended, its entry offering no removal. Of a
   * Real-Time session, ended or not, that it is one: History lists none.
   */
  ended?: { inHistory: boolean; session?: true };
  /** Of a call, the date its line gives it: what names it to `--accept-unread-call`. */
  at?: string;
}

/** Of the run a way out is for: whether it ended, and whether History lists it by its entry. */
export type EarlierRunEnded = EarlierRunOpen['ended'];

/** What a run reads of the runs kept before it (`SyncOrchestratorDeps.earlierRuns`). */
export interface EarlierRuns {
  /** Every run the store keeps (`SyncRunCreations.list`). */
  list(): Promise<readonly SyncRunKept[]>;
  /** The file of a run, as the store keeps it. */
  pathOf(runId: string): string;
  /** The target, by the names the run's own file gives it: what an earlier run's is matched with. */
  target: Pick<SyncRunKept, 'targetOrgId' | 'targetOrganizationId'>;
  /**
   * The source's Organization id, when known: beside the name the run gives
   * its source, what tells that an earlier run read the same org under
   * another alias (`sameSourceOrg`).
   */
  sourceOrganizationId?: string;
  /** What the source was to the runs before, where known ({@link RunOrgs.sourcesBefore}). */
  sourcesBefore?: RunOrgs['sourcesBefore'];
  /** Whether a run is under way in this process: one being written is never open. */
  running?(runId: string): boolean;
  /**
   * The way out of an earlier run, as the caller words it: the command line
   * by its removal's line, the panel by its gesture.
   *
   * @param whys - What the run holds open.
   * @param ended - Of a run that ended, whether History lists it by its entry.
   * @param calls - The calls it holds open, each by its object and its date.
   */
  wayOut(
    file: string,
    whys: ReadonlySet<EarlierRunOpenWhy>,
    ended?: EarlierRunEnded,
    calls?: ReadonlyArray<{ objectApiName: string; at: string }>,
  ): string;
  /** This process, and what tells whether another one writes a run: tests set them. */
  self?: RunWriterHost;
  checks?: RunWriterChecks;
}

/** What {@link earlierRunsOpen} reads. */
export interface EarlierRunsInput {
  runs: readonly SyncRunKept[];
  configId: string;
  /** The source the run reads: a run of the configuration from another source copied other records. */
  sourceOrgId: string;
  /** Its Organization Id, when known: see {@link EarlierRuns.sourceOrganizationId}. */
  sourceOrganizationId?: string;
  sourcesBefore?: RunOrgs['sourcesBefore'];
  target: EarlierRuns['target'];
  /** The objects the run inserts. */
  inserts: readonly string[];
  /**
   * The configuration's pairs between the two orgs, by the first fifteen
   * characters of each source id: what a run leaves as it is.
   */
  pairs: ReadonlyMap<string, string>;
  pathOf(runId: string): string;
  running?(runId: string): boolean;
  self?: RunWriterHost;
  checks?: RunWriterChecks;
}

/**
 * Of the runs kept, those of the configuration, into the same org, with no
 * end, that no process writes any more — one under way here or in another
 * process is being written, not stopped —, and what each holds open of the
 * objects the run inserts: the REST call it stopped during; each Bulk API job
 * no line of its file answers; the records it created, still to remove, whose
 * source record no pair of the configuration names, read from its `copies`
 * lines — or, of a record no such line names, which no pair names itself: a
 * file written before 1.87.0 has no `copies` line, and its records were taken
 * for unpaired whatever the store held. A file, which no pair ever names, is
 * not one of them, nor a record a run deleted since and no removal brought
 * back.
 *
 * By its source record, not by the record itself: a run killed then taken up
 * again never ends, and a copy of it deleted in the target and copied again by
 * a later run leaves the source record paired with the new copy. Compared by
 * the record, the next run was refused for a record nothing would copy again,
 * and sent to remove the earlier run's sound copies with it.
 */
export function earlierRunsOpen(input: EarlierRunsInput): EarlierRunOpen[] {
  const inserted = new Set(input.inserts.map((name) => name.toLowerCase()));
  const isInserted = (name: string): boolean => inserted.has(name.toLowerCase());
  /** The records the pairs name, by their first fifteen characters. */
  const named = new Set([...input.pairs.values()].map((id) => id.slice(0, 15)));
  /**
   * The records some run deleted, as the source had deleted them, that no
   * removal of it brought back from the recycle bin, those it found gone from
   * there included: gone, and copied by none.
   */
  const deleted = new Set(
    input.runs.flatMap((run) =>
      [
        ...syncUndeletePlan(run).flatMap(({ ids }) => ids),
        ...(run.removal?.undeleteGone ?? []),
      ].map((id) => id.slice(0, 15)),
    ),
  );
  const open: EarlierRunOpen[] = [];
  for (const run of input.runs) {
    // A run that ended is read for what it never knew of what it wrote: the
    // calls that broke once out, and its Bulk API jobs no line answers, or
    // read back since. It ran on and ended, and the next run copied their
    // rows a second time.
    const ended = run.end !== undefined;
    const readBack = new Set((run.createdReadBack ?? []).map((id) => id.slice(0, 15)));
    const untold = (run.brokenCalls?.length ?? 0) + (run.jobs?.length ?? 0) + readBack.size;
    if (run.configId !== input.configId || (ended && untold === 0)) continue;
    if (!sameSourceOrg(input, run)) continue;
    if (!sameTargetOrg(input.target, run)) continue;
    if (input.running?.(run.runId) === true) continue;
    if (writtenElsewhere(run, input.self ?? THIS_HOST, input.checks)) continue;
    // Listed by its own entry, as the run's result names what it took back:
    // what a job had made is in no result.
    const inHistory =
      createdCount(run) - readBack.size + overwrittenCount(run) + deletedCount(run) > 0;
    const of = (objectApiName: string, rows: number, why: EarlierRunOpenWhy): EarlierRunOpen => ({
      runId: run.runId,
      file: input.pathOf(run.runId),
      objectApiName,
      rows,
      why,
      ...(ended ? { ended: { inHistory } } : {}),
    });
    const ofCall = (open: EarlierRunOpen, at: string): EarlierRunOpen => ({ ...open, at });
    // The call it stopped during, and each that broke once out: the org may
    // hold their rows, whose ids never came back.
    const call = ended ? undefined : run.inFlight;
    if (call && call.job === undefined && isInserted(call.objectApiName)) {
      open.push(ofCall(of(call.objectApiName, call.rows, 'call'), call.at));
    }
    for (const broke of run.brokenCalls ?? []) {
      if (!isInserted(broke.objectApiName)) continue;
      open.push(ofCall(of(broke.objectApiName, broke.rows, 'broken'), broke.at));
    }
    for (const job of run.jobs ?? []) {
      if (isInserted(job.objectApiName)) open.push(of(job.objectApiName, job.rows, 'job'));
    }
    if (ended && readBack.size === 0) continue;
    /** The source record each record it created copies, by the record, as its `copies` lines name it. */
    const sourceOf = new Map(
      Object.entries(run.copies ?? {}).map(([source, copy]) => [copy.slice(0, 15), source]),
    );
    const unpaired = (id: string): boolean => {
      const key = id.slice(0, 15);
      if (deleted.has(key) || (ended && !readBack.has(key))) return false;
      const source = sourceOf.get(key);
      return source === undefined ? !named.has(key) : !input.pairs.has(source.slice(0, 15));
    };
    for (const { objectApiName, ids } of syncRemovalPlan(run)) {
      if (SYNC_FILE_OBJECTS.includes(objectApiName) || !isInserted(objectApiName)) continue;
      const count = ids.filter(unpaired).length;
      if (count > 0) open.push(of(objectApiName, count, 'unpaired'));
    }
  }
  return open;
}

/** What one thing an earlier run holds open is said as. */
function openWords(open: EarlierRunOpen): string {
  const what = `${open.rows} ${open.objectApiName}`;
  switch (open.why) {
    case 'call':
      return `a call of ${what} row(s) it stopped during, whose records the target gave no id of`;
    case 'broken':
      return `a call of ${what} row(s) that broke once it was out, whose records the target may hold`;
    case 'job':
      return `a Bulk API job of ${what} row(s) no line of its file answers`;
    case 'unpaired':
      return `${what} record(s) it created whose source record no pair of the configuration names`;
  }
}

/** What became of the earlier runs, each said as it is: one that ended did not stop part way. */
function howTheyEnded(open: readonly EarlierRunOpen[]): string {
  const ended = open.filter((one) => one.ended !== undefined);
  if (ended.length === 0) {
    return 'An earlier run of this configuration into this org stopped part way';
  }
  const every = ended.length === open.length;
  if (ended.every(({ why }) => why === 'broken')) {
    return every
      ? 'An earlier run of this configuration into this org ended after a call that broke once ' +
          'it was out'
      : 'Earlier runs of this configuration into this org stopped part way, or ended after a ' +
          'call that broke once it was out';
  }
  return every
    ? 'An earlier run of this configuration into this org ended before all it wrote could be ' +
        'read back'
    : 'Earlier runs of this configuration into this org stopped part way, or ended before all ' +
        'they wrote could be read back';
}

/**
 * Why a run is refused before its first write for the earlier runs that hold
 * records it would copy a second time: each run by its file, what it holds
 * by object and rows, and its way out.
 */
export function earlierRunOpenRefusal(
  open: readonly EarlierRunOpen[],
  wayOut: EarlierRuns['wayOut'],
): string {
  const byFile = new Map<string, EarlierRunOpen[]>();
  for (const one of open) byFile.set(one.file, [...(byFile.get(one.file) ?? []), one]);
  const runs = [...byFile].map(
    ([file, held]) =>
      `${file} holds ${held.map(openWords).join(', and ')}: ` +
      wayOut(
        file,
        new Set(held.map(({ why }) => why)),
        held[0]?.ended,
        held.flatMap(({ objectApiName, at }) => (at !== undefined ? [{ objectApiName, at }] : [])),
      ),
  );
  const objects = [...new Set(open.map(({ objectApiName }) => objectApiName))];
  return (
    `${howTheyEnded(open)}, and ${objects.join(', ')} ${objects.length === 1 ? 'is' : 'are'} inserted: what ` +
    `it left there would be copied a second time. ${runs.join('. ')}. Nothing was written.`
  );
}

/**
 * Whether the runs kept before a run of a saved configuration let it write:
 * the refusal when one holds records it would copy a second time, nothing
 * when none does, or why the runs could not be read. Nothing for a
 * configuration whose pairs are not kept, a run that inserts nothing, or a
 * caller that keeps no runs.
 */
export async function earlierRunOpenOf(
  earlierRuns: EarlierRuns | undefined,
  config: Pick<SyncConfig, 'id' | 'sourceOrgId'>,
  inserts: readonly Pick<SyncObjectConfig, 'objectApiName'>[],
  pairs: ReadonlyMap<string, string> | undefined,
): Promise<{ refusal?: string; unread?: string }> {
  if (!earlierRuns || !pairs || inserts.length === 0) return {};
  let runs: readonly SyncRunKept[];
  try {
    runs = await earlierRuns.list();
  } catch (err: unknown) {
    return { unread: err instanceof Error ? err.message : String(err) };
  }
  const open = earlierRunsOpen({
    runs,
    configId: config.id,
    sourceOrgId: config.sourceOrgId,
    ...(earlierRuns.sourceOrganizationId !== undefined
      ? { sourceOrganizationId: earlierRuns.sourceOrganizationId }
      : {}),
    ...(earlierRuns.sourcesBefore ? { sourcesBefore: earlierRuns.sourcesBefore } : {}),
    target: earlierRuns.target,
    inserts: inserts.map(({ objectApiName }) => objectApiName),
    pairs,
    pathOf: (runId) => earlierRuns.pathOf(runId),
    ...(earlierRuns.running ? { running: (runId) => earlierRuns.running?.(runId) === true } : {}),
    ...(earlierRuns.self ? { self: earlierRuns.self } : {}),
    ...(earlierRuns.checks ? { checks: earlierRuns.checks } : {}),
  });
  return open.length === 0
    ? {}
    : {
        refusal: earlierRunOpenRefusal(open, (file, whys, ended, calls) =>
          earlierRuns.wayOut(file, whys, ended, calls),
        ),
      };
}

/**
 * The way out of an earlier run, as the panel words it: its removal from the
 * Sync page's History, where it is listed among the runs that never ended,
 * with its sweep, which reads back a Bulk API job no line answers, takes what
 * the run created, and settles a call it stopped during once it finds nothing
 * of it left in the call's window. No command: the run's file is the panel's,
 * and the message names it.
 */
export function panelWayOut(
  _file: string,
  whys: ReadonlySet<EarlierRunOpenWhy>,
  ended?: EarlierRunEnded,
): string {
  if (ended?.session) {
    return (
      'under Earlier sessions, at the bottom of the Real-Time tab, delete what that session ' +
      'created once it has stopped'
    );
  }
  // A run that ended and History lists by its entry is removed from it; one
  // that did not end, or that History lists by no entry, among the runs that
  // never ended.
  const where = ended?.inHistory === true ? '' : 'under "Runs the history does not list", ';
  const removal = `in History on the Sync page, ${where}delete what it created with "Sweep first" ticked`;
  const settles = "is settled once that sweep finds nothing of it left in the call's window";
  // Nothing the run created left in the org to date that window, or records
  // there that may be someone's work, no sweep can: the card names the command
  // that settles it at your word.
  const gone =
    '; when nothing the run created is left in the org to date it, or it holds what the call or ' +
    "someone made, the run's card names the command that settles the call at your word: the " +
    "run's removal, which undoes the rest of the run";
  if (whys.has('broken')) {
    const which = whys.has('call')
      ? 'a call it stopped during, or that broke once it was out,'
      : 'a call that broke once it was out';
    // The list of what the sweep would take settles it too, as `--sweep-list`.
    return `${removal}: ${which} ${settles}, or its list does, deleting nothing${gone}`;
  }
  return whys.has('call') ? `${removal}: a call it stopped during ${settles}${gone}` : removal;
}
