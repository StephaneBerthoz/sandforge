/**
 * What a Sync run says last of what it left in its target: the records it
 * wrote over and the ones it created, each with what gives it back.
 */

import type { SyncObjectConfig } from '@sandforge/shared';
import { typedWord } from './invocation.js';
import { keptRunIn, mayHoldWords, rowsUnansweredOf } from './unansweredRows.js';

/** What a run wrote, for its last lines. */
export interface SyncEnd {
  /** The target, by the alias the line named. */
  target: string;
  /** Records and files it created. */
  created: number;
  /** Records it wrote over. */
  over: number;
  /** Where the values from before of what it wrote over are kept. */
  backups: string;
  /** The run's file, when it keeps the run. */
  keptInFile: string | undefined;
}

/** The lines: none for a run that wrote nothing. */
export function syncEndLines(end: SyncEnd): string[] {
  const { target, created, over, backups, keptInFile } = end;
  const lines: string[] = [];
  if (over > 0) {
    lines.push(
      `\nwrote over ${over} record(s) of ${target}, their values from before kept in ${backups}: ` +
        `--remove ${keptInFile !== undefined ? typedWord(keptInFile) : 'with the --json summary'} ` +
        'gives them back',
    );
  }
  if (created > 0) {
    lines.push(
      `\ncreated ${created} record(s) and file(s) in ${target}: ` +
        (keptInFile !== undefined
          ? `--remove ${typedWord(keptInFile)} deletes them`
          : 'run with --json and save the summary to a file, and --remove deletes them, given that file'),
    );
  }
  return lines;
}

/** A run stopped before its end, as {@link syncWayOnLine} takes it. */
export interface StoppedSync {
  /** What the run created, by object. */
  created: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>;
  /**
   * Of that, what a Bulk API job created and no row was matched to, counted by
   * object: no pair names it, a saved configuration's included.
   */
  unmatched?: ReadonlyMap<string, number>;
  /** Whether it wrote in the target, for certain: a record created, written over or deleted. */
  wrote: boolean;
  /** What the configuration does of each object. */
  objects: ReadonlyArray<Pick<SyncObjectConfig, 'objectApiName' | 'operation'>>;
  /** Whether its configuration keeps which record became which. */
  keepsPairs: boolean;
  /** The run as its file keeps it: the calls and the jobs of it no answer came for. */
  run: Parameters<typeof rowsUnansweredOf>[0];
  /** The target, by the alias the line named. */
  target: string;
  /** The run's file. */
  runFile: string | undefined;
}

/**
 * The way on of a run stopped before its end once it had written, said beside
 * the line that deletes what it created: the same run made again. A saved
 * configuration keeps which record became which, and an update or an upsert
 * finds the records it wrote: none is copied twice. A run no configuration
 * keeps the pairs of would insert again what this one inserted.
 *
 * Nor is a record of an insert no answer came for known to either: the target
 * may hold it, under an id nothing keeps. The next run of a saved
 * configuration is refused for such a call until a sweep settles it
 * (`earlierRunsOpen`), and is not for a Bulk API job; a run of the line never
 * is, and may copy the record a second time.
 *
 * @returns Undefined of a run that wrote nothing and may have inserted
 *   nothing: there is nothing to go on from.
 */
export function syncWayOnLine(stop: StoppedSync): string | undefined {
  const inserted = new Set(
    stop.objects
      .filter(({ operation }) => operation === 'insert')
      .map(({ objectApiName }) => objectApiName),
  );
  const isInserted = ({ objectApiName }: { objectApiName: string }): boolean =>
    inserted.has(objectApiName);
  const twice = stop.keepsPairs
    ? [...(stop.unmatched ?? [])]
        .filter(([objectApiName]) => inserted.has(objectApiName))
        .reduce((sum, [, count]) => sum + count, 0)
    : stop.created.filter(isInserted).reduce((sum, { ids }) => sum + ids.length, 0);
  const unanswered = rowsUnansweredOf(stop.run).filter(isInserted);
  if (unanswered.length > 0) {
    const refused = stop.keepsPairs && (stop.run?.brokenCalls ?? []).some(isInserted);
    return (
      'stopped before its end: ' +
      mayHoldWords(unanswered, stop.target, stop.runFile, stop.created.length > 0) +
      (refused
        ? '. The same run is refused until one of the two settles that call, then writes what ' +
          'is left and copies nothing twice'
        : '. The same run made again may copy them a second time' +
          (twice > 0 ? `, and would the ${twice} record(s) it inserted` : '') +
          ', unless they are deleted first')
    );
  }
  if (!stop.wrote) return undefined;
  return twice === 0
    ? 'stopped before its end: the same run made again writes what is left, and copies nothing twice'
    : 'stopped before its end: the same run made again would copy a second time the ' +
        `${twice} record(s) it inserted, unless they are deleted first`;
}

/** {@link syncWayOnLine} of the run `runs` keeps a file of, as the lines the command prints: one, or none. */
export async function syncWayOnLines(
  runs: Parameters<typeof keptRunIn>[0],
  runId: string,
  stop: Omit<StoppedSync, 'run'>,
): Promise<string[]> {
  const line = syncWayOnLine({ ...stop, run: await keptRunIn(runs, runId) });
  return line === undefined ? [] : [line];
}
