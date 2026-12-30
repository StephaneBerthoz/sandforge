/**
 * What a Sync run's removal says of the values from before it gives back:
 * the folder they are read in, and those no longer kept. A run of the Sync
 * page keeps them in the extension's storage folder, one of the command line
 * in its journal folder: which was read is said, so that a backup said to be
 * gone can be looked for by whoever knows where it was.
 */

import type { PutBackKept } from '../../src/modules/dataops/backupRetention.js';
import type { BackupsOfRun } from './backupsOfRun.js';

/** What was found, as the removal's `--json` result says it. */
export function valuesFromJson({ folder, refused }: Pick<BackupsOfRun, 'folder' | 'refused'>): {
  /** The folder the values from before were read in, or looked for in. */
  valuesFrom?: string;
  /** Why they were not read: every record stays to be given back. */
  valuesUnread?: string;
} {
  return {
    ...(folder !== undefined ? { valuesFrom: folder } : {}),
    ...(refused !== undefined ? { valuesUnread: refused } : {}),
  };
}

/** Where values no longer kept were looked for, to end a sentence that says so. */
export function lookedForIn(folder: string | undefined): string {
  return folder === undefined ? '' : `; looked for in ${folder}`;
}

/**
 * What the removal says of them before anything is deleted: the summary lists
 * every record the run wrote over as one to be given back, and the result
 * alone said otherwise.
 */
export function valuesFromLines(
  { kept, notKept }: Pick<PutBackKept, 'kept' | 'notKept'>,
  folder: string | undefined,
): string[] {
  return [
    ...(kept.length > 0 && folder !== undefined ? [`  values from before read in ${folder}`] : []),
    ...(notKept > 0
      ? [
          '  values from before no longer kept (past sandforge.backup.maxAgeDays, or deleted): ' +
            `${notKept} record(s) the run wrote over keep its values${lookedForIn(folder)}`,
        ]
      : []),
  ];
}
