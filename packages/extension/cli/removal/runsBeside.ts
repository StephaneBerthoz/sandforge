/**
 * What a removal of a run from its summary reads beside the run's file the
 * summary names, when that file is on this machine and is that run's: what
 * the removals of later runs noted on it, and the earlier runs of the target,
 * which it notes in turn what it gives back.
 *
 * A removal from the run's file always did; from the summary it read and
 * noted nothing, though the summary names the file. Run for real, two upserts
 * of the same three records, taken back newest first from their summaries,
 * ended with the first run's removal keeping all three as changed since the
 * run, when only the second run's removal had touched them.
 *
 * Where the file is not there, a record given back by a later run's removal
 * cannot be told from one a person changed: the removal says so, and names
 * the option that takes them.
 */

import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import type { SyncRemovalResult } from '@sandforge/shared';
import { SEED_RUNS_DIR, nodeSeedRunCreations } from '../../src/modules/seed/SeedRunCreations.js';
import {
  earlierRunsOfTarget,
  type EarlierRunsOfTarget,
} from '../../src/modules/sync/earlierRunsOfTarget.js';
import {
  STORE_TO_NAME,
  configStoreToTell,
  configurationsRead,
} from '../../src/modules/sync/runConfigStore.js';
import {
  SYNC_RUNS_DIR,
  nodeSyncRunCreations,
  readRunFile,
  writtenAgainBy,
  type SyncRunCreations,
  type SyncRunKept,
  type SyncRunRemovalState,
  type SyncRunWrittenAgain,
} from '../../src/modules/sync/SyncRunCreations.js';
import { commandOf, nameOf, typedWord } from '../invocation.js';
import { ownOptionWords, relayedBy } from '../relayWords.js';

/**
 * The run `file` keeps, when it is the run `runId`'s own file; or why it is
 * not, in words that follow the file's name.
 *
 * @param configId - The command whose run the file must be, when one is: `sandforge-seed`.
 */
export function ownRunFile(
  file: string,
  runId: string,
  configId: string | undefined,
  runs: Pick<SyncRunCreations, 'pathOf'>,
): { run: SyncRunKept } | { why: string } {
  let read: ReturnType<typeof readRunFile>;
  try {
    read = readRunFile(readFileSync(file, 'utf8'));
  } catch (err: unknown) {
    return { why: `it cannot be read (${err instanceof Error ? err.message : String(err)})` };
  }
  if (!read) return { why: "it does not read as a run's file" };
  if (read.runId !== runId) return { why: `it is the file of another run, ${read.runId}` };
  if (configId !== undefined && read.configId !== configId) {
    return { why: `it is not the file of a run of ${nameOf(configId)}` };
  }
  if (resolve(runs.pathOf(read.runId)) !== resolve(file)) {
    return {
      why: "it is the run's file under another name, where nothing reads what is beside it",
    };
  }
  return { run: read };
}

/** The run as its file keeps it, and the store of the runs kept in the same folder. */
export interface RunsBeside {
  run: SyncRunKept;
  runs: SyncRunCreations;
}

/** Why the runs beside a run's file could not be read. */
export interface RunsNotRead {
  why: string;
}

/** The run's file a summary names and the runs beside it, or why they are not read. */
export async function runsBesideSummary(
  file: string | undefined,
  runId: string,
  configId?: string,
): Promise<RunsBeside | RunsNotRead> {
  if (file === undefined) return { why: "the summary names no run's file" };
  if (!existsSync(file)) {
    return { why: `the run's file its summary names, ${file}, is not on this machine` };
  }
  const runs = nodeSyncRunCreations(dirname(resolve(file)), '');
  const own = ownRunFile(file, runId, configId, runs);
  if ('why' in own) return { why: `of the run's file its summary names, ${file}, ${own.why}` };
  // With what its removals, and those of later runs, kept beside it.
  return { run: (await runs.get(runId)) ?? own.run, runs };
}

/** The later of two dates for each record that `a` and `b` stamp. */
function latest(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): Record<string, string> {
  const stamps = { ...a };
  for (const [id, at] of Object.entries(b)) {
    if (!(id in stamps) || Date.parse(at) > Date.parse(stamps[id])) stamps[id] = at;
  }
  return stamps;
}

/**
 * What earlier removals did, as kept beside a summary (`own`), with what the
 * removals kept beside the run's file wrote and when: their stamps and their
 * spans, nothing of what is left to take, which stays the summary's.
 */
export function withRemovalsBeside(
  own: SyncRunRemovalState | undefined,
  beside: SyncRunRemovalState | undefined,
): SyncRunRemovalState | undefined {
  if (!beside?.removalStamps && !beside?.removalSpans) return own;
  const spans = [...(own?.removalSpans ?? [])];
  for (const span of beside.removalSpans ?? []) {
    const kept = spans.some(
      (one) => one.first === span.first && one.last === span.last && one.userId === span.userId,
    );
    if (!kept) spans.push(span);
  }
  return {
    ...own,
    ...(beside.removalStamps
      ? { removalStamps: latest(own?.removalStamps ?? {}, beside.removalStamps) }
      : {}),
    ...(spans.length > 0 ? { removalSpans: spans } : {}),
  };
}

/** What a removal takes a run back from, as much of it as this module reads. */
interface Subject {
  run: SyncRunKept;
  /** Its file's store, when it is taken back from its file. */
  runs?: SyncRunCreations;
  /** The runs beside the file its summary names, when it is taken back from its summary. */
  beside?: RunsBeside | RunsNotRead;
}

/** The run as its file keeps it, and the runs beside it; undefined for a run taken back without them. */
function keptBeside({ run, runs, beside }: Subject): RunsBeside | undefined {
  if (runs) return { run, runs };
  return beside && 'runs' in beside ? beside : undefined;
}

/** The folder a run's file is kept in. */
const folderOf = ({ run, runs }: RunsBeside): string => dirname(resolve(runs.pathOf(run.runId)));

/**
 * What a removal says, before it deletes and in its preview, of the records
 * of the run later runs wrote again (`writtenAgainBy`): that they read as
 * changed since the run, whose changes those are, and the two ways on — each
 * later run undone first, its line naming the folder of its saved
 * configuration as `sandforge audit --left` names it, or the option that
 * takes them as they are. The runs `sandforge seed` keeps are told those of `sandforge sync` in the
 * folder next to theirs, and the other way round.
 *
 * Counted as changed since the run and no more, 245 records three later runs
 * of the same configuration had updated stayed, each run in turn, and nothing
 * said that no person had touched them.
 */
export async function writtenAgainLines(
  subject: Subject,
  args: { target: string; includeChanged: boolean },
): Promise<string[]> {
  const from = keptBeside(subject);
  if (!from) return [];
  const folder = folderOf(from);
  const seeds = basename(folder) === SEED_RUNS_DIR;
  const stores: Array<{ command: 'sync' | 'seed'; runs: SyncRunCreations }> = [
    { command: seeds ? 'seed' : 'sync', runs: from.runs },
    ...(seeds ? [{ command: 'sync' as const, runs: nodeSyncRunCreations(dirname(folder)) }] : []),
    ...(basename(folder) === SYNC_RUNS_DIR
      ? [
          {
            command: 'seed' as const,
            runs: nodeSyncRunCreations(dirname(folder), SEED_RUNS_DIR),
          },
        ]
      : []),
  ];
  const later: Array<SyncRunWrittenAgain & { taken: string }> = [];
  const configurations = configurationsRead();
  for (const { command, runs } of stores) {
    const kept = await runs.list().catch(() => []);
    for (const again of writtenAgainBy(from.run, kept)) {
      const run = kept.find(({ runId }) => runId === again.runId);
      const told = command === 'sync' && run ? await configStoreToTell(run, configurations) : {};
      later.push({
        ...again,
        taken:
          `${commandOf(command)} --remove ${typedWord(runs.pathOf(again.runId))} ` +
          `--target ${typedWord(args.target)}` +
          (told.store !== undefined ? ` --store ${typedWord(told.store)}` : '') +
          (told.untold ? `, with --store <folder> added, ${STORE_TO_NAME}` : ''),
      });
    }
  }
  if (later.length === 0) return [];
  later.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || 0);
  const option = ownOptionWords('--include-changed', 'removal');
  return [
    ...later.map(
      ({ records, runId, configName, startedAt, taken }) =>
        `${records} record(s) of the run were written again by a later run, ` +
        `${nameOf(configName)} (${runId}, started ${startedAt})` +
        (relayedBy() === undefined ? `: ${taken}` : ''),
    ),
    args.includeChanged
      ? 'what the later runs wrote in them is deleted with them, as --include-changed asks'
      : 'such a record reads as changed since the run, and stays, until the later run is undone: ' +
        `undo the later runs first, the newest first, or delete them as they are now with ` +
        `${option}, what the later runs wrote in them included`,
  ];
}

/**
 * The earlier runs of the target a removal notes what it gives back on, and
 * the store that keeps the note: those beside the run's file, whether the
 * removal was given the file or a summary that names it, and the runs
 * `sandforge seed` keeps in the folder next to theirs, each noted in its own.
 */
export async function earlierRunsBeside(
  subject: Subject,
): Promise<{ earlierRuns?: SyncRunKept[]; runs?: Pick<EarlierRunsOfTarget, 'updateRemoval'> }> {
  const from = keptBeside(subject);
  if (!from) return {};
  const folder = folderOf(from);
  const seeds = basename(folder) === SYNC_RUNS_DIR ? [nodeSeedRunCreations(dirname(folder))] : [];
  const { earlierRuns, updateRemoval } = await earlierRunsOfTarget(from.run, from.runs, seeds);
  return { runs: { updateRemoval }, earlierRuns };
}

/**
 * What a Sync run's removal from a summary says once it ended without the
 * runs beside its file: that the earlier runs could not be told what it gave
 * back, and that what it kept as changed may be a later removal's doing.
 * Nothing when it read them, or did neither. A preview gives the records it
 * counts as kept, and says the second alone. Those someone else changed while
 * the run was still writing are no later removal's: left out of the count,
 * and said of the line that would take them with the rest.
 *
 * @param argv - The removal's own words, typed again with `--include-changed`,
 *   and without `--preview`, which would take nothing.
 */
export function notToldApartLines(
  subject: Pick<Subject, 'beside'>,
  result: Pick<SyncRemovalResult, 'restored' | 'undeleted'> & {
    objects: ReadonlyArray<{ keptChanged: number; keptChangedDuring?: number }>;
  },
  args: { target: string; includeChanged: boolean },
  argv: readonly string[],
): string[] {
  const { beside } = subject;
  if (!beside || 'runs' in beside) return [];
  const lines: string[] = [];
  const option = ownOptionWords('--include-changed', 'removal');
  const back =
    (result.restored ?? []).reduce((n, o) => n + o.restored + (o.restoredWithout ?? 0), 0) +
    (result.undeleted ?? []).reduce((n, o) => n + o.undeleted, 0);
  if (back > 0) {
    lines.push(
      `The ${back} record(s) this removal gave back are not noted on the runs of ${args.target} ` +
        `before it: ${beside.why}. If one of those runs wrote them too, its removal keeps them ` +
        `as changed since it: once you know no one changed them, ${option} includes them there.`,
    );
  }
  const again = (result.undeleted ?? []).reduce((n, o) => n + (o.madeAgain ?? 0), 0);
  if (again > 0) {
    lines.push(
      `The new Ids of the ${again} relation(s) this removal made again are not noted on the runs ` +
        `of ${args.target} before it: ${beside.why}. If one of those runs wrote them, its ` +
        'removal leaves them in the org.',
    );
  }
  const left = [...result.objects, ...(result.restored ?? [])];
  const during = left.reduce((n, o) => n + (o.keptChangedDuring ?? 0), 0);
  const kept = left.reduce((n, o) => n + o.keptChanged, 0) - during;
  const typed = [...argv.filter((word) => word !== '--preview'), '--include-changed'];
  if (kept > 0 && !args.includeChanged) {
    lines.push(
      `Whether a person changed the ${kept} record(s) kept as changed since the run, or the ` +
        `removal of a later run gave them back, cannot be told here: ${beside.why}. Once you ` +
        `know no one changed them, ${option} includes them` +
        (during > 0
          ? `, and with them the ${during} someone else changed while it was still writing`
          : '') +
        (relayedBy() === undefined
          ? `: ${[commandOf('sync'), ...typed.map((word) => typedWord(word))].join(' ')}`
          : '.'),
    );
  }
  return lines;
}
