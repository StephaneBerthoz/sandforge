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
 * without a word.
 *
 * A run of the configuration that inserts one of those objects is refused
 * before its first write, its simulation with it, until the earlier run's
 * call is settled, its job read back, or the run removed: the run's file and
 * the way out are named.
 */

import type { SyncObjectConfig } from '@sandforge/shared';
import {
  SYNC_FILE_OBJECTS,
  sameTargetOrg,
  syncRemovalPlan,
  type SyncRunKept,
} from './SyncRunCreations.js';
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
export type EarlierRunOpenWhy = 'call' | 'job' | 'unpaired';

/** One thing an earlier run holds open, of one object the run inserts. */
export interface EarlierRunOpen {
  runId: string;
  /** The run's file. */
  file: string;
  objectApiName: string;
  /** The rows of the call or of the job; the records no pair names. */
  rows: number;
  why: EarlierRunOpenWhy;
}

/** What a run reads of the runs kept before it (`SyncOrchestratorDeps.earlierRuns`). */
export interface EarlierRuns {
  /** Every run the store keeps (`SyncRunCreations.list`). */
  list(): Promise<readonly SyncRunKept[]>;
  /** The file of a run, as the store keeps it. */
  pathOf(runId: string): string;
  /** The target, by the names the run's own file gives it: what an earlier run's is matched with. */
  target: Pick<SyncRunKept, 'targetOrgId' | 'targetOrganizationId'>;
  /** Whether a run is under way in this process: one being written is never open. */
  running?(runId: string): boolean;
  /**
   * The way out of an earlier run, as the caller words it: the command line
   * by its removal's line, the panel by its gesture.
   *
   * @param whys - What the run holds open.
   */
  wayOut(file: string, whys: ReadonlySet<EarlierRunOpenWhy>): string;
  /** This process, and what tells whether another one writes a run: tests set them. */
  self?: RunWriterHost;
  checks?: RunWriterChecks;
}

/** What {@link earlierRunsOpen} reads. */
export interface EarlierRunsInput {
  runs: readonly SyncRunKept[];
  configId: string;
  target: EarlierRuns['target'];
  /** The objects the run inserts. */
  inserts: readonly string[];
  /** The configuration's pairs, by source id: their values are the records in the target they name. */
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
 * no line of its file answers; the records it created, still to remove, that
 * no pair of the configuration names. A file, which no pair ever names, is
 * not one of them.
 */
export function earlierRunsOpen(input: EarlierRunsInput): EarlierRunOpen[] {
  const inserted = new Set(input.inserts.map((name) => name.toLowerCase()));
  const isInserted = (name: string): boolean => inserted.has(name.toLowerCase());
  const named = new Set([...input.pairs.values()].map((id) => id.slice(0, 15)));
  const open: EarlierRunOpen[] = [];
  for (const run of input.runs) {
    if (run.configId !== input.configId || run.end !== undefined) continue;
    if (!sameTargetOrg(input.target, run)) continue;
    if (input.running?.(run.runId) === true) continue;
    if (writtenElsewhere(run, input.self ?? THIS_HOST, input.checks)) continue;
    const of = (objectApiName: string, rows: number, why: EarlierRunOpenWhy): EarlierRunOpen => ({
      runId: run.runId,
      file: input.pathOf(run.runId),
      objectApiName,
      rows,
      why,
    });
    const call = run.inFlight;
    if (call && call.job === undefined && isInserted(call.objectApiName)) {
      open.push(of(call.objectApiName, call.rows, 'call'));
    }
    for (const job of run.jobs ?? []) {
      if (isInserted(job.objectApiName)) open.push(of(job.objectApiName, job.rows, 'job'));
    }
    for (const { objectApiName, ids } of syncRemovalPlan(run)) {
      if (SYNC_FILE_OBJECTS.includes(objectApiName) || !isInserted(objectApiName)) continue;
      const unpaired = ids.filter((id) => !named.has(id.slice(0, 15))).length;
      if (unpaired > 0) open.push(of(objectApiName, unpaired, 'unpaired'));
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
    case 'job':
      return `a Bulk API job of ${what} row(s) no line of its file answers`;
    case 'unpaired':
      return `${what} record(s) it created that no pair of the configuration names`;
  }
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
      wayOut(file, new Set(held.map(({ why }) => why))),
  );
  const objects = [...new Set(open.map(({ objectApiName }) => objectApiName))];
  return (
    `An earlier run of this configuration into this org stopped part way, and ` +
    `${objects.join(', ')} ${objects.length === 1 ? 'is' : 'are'} inserted: what it left there ` +
    `would be copied a second time. ${runs.join('. ')}. Nothing was written.`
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
  configId: string,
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
    configId,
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
    : { refusal: earlierRunOpenRefusal(open, (file, whys) => earlierRuns.wayOut(file, whys)) };
}

/**
 * The way out of an earlier run, as the panel words it: its removal from the
 * Sync page's History, where it is listed among the runs that never ended,
 * which reads back a Bulk API job no line answers and takes what it created.
 * The panel's removal settles no call a run stopped during: the command
 * line's sweep alone does, once nothing of the call is left in its window.
 */
export function panelWayOut(file: string, whys: ReadonlySet<EarlierRunOpenWhy>): string {
  const removal =
    'remove it from History on the Sync page, under "Runs that never ended", with "Sweep first"';
  return whys.has('call')
    ? `${removal}; the call stays named until the command line's sweep settles it: ` +
        `sandforge sync --remove ${file} --target <the org's alias> --sweep-list, then --sweep`
    : removal;
}
