/**
 * What a Sync run says last of what it left in its target: the records it
 * wrote over and the ones it created, each with what gives it back.
 */

import type { SyncObjectConfig } from '@sandforge/shared';
import { typedWord } from './invocation.js';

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

/**
 * The way on of a run stopped before its end once it had written, said beside
 * the line that deletes what it created: the same run made again. A saved
 * configuration keeps which record became which, and an update or an upsert
 * finds the records it wrote: none is copied twice. A run no configuration
 * keeps the pairs of would insert again what this one inserted.
 */
export function syncWayOnLine(run: {
  /** What the run created, by object. */
  created: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>;
  /** What the configuration does of each object. */
  objects: ReadonlyArray<Pick<SyncObjectConfig, 'objectApiName' | 'operation'>>;
  /** Whether its configuration keeps which record became which. */
  keepsPairs: boolean;
}): string {
  const inserted = new Set(
    run.objects
      .filter(({ operation }) => operation === 'insert')
      .map(({ objectApiName }) => objectApiName),
  );
  const twice = run.keepsPairs
    ? 0
    : run.created
        .filter(({ objectApiName }) => inserted.has(objectApiName))
        .reduce((sum, { ids }) => sum + ids.length, 0);
  return twice === 0
    ? 'stopped before its end: the same run made again writes what is left, and copies nothing twice'
    : 'stopped before its end: the same run made again would copy a second time the ' +
        `${twice} record(s) it inserted, unless they are deleted first`;
}
