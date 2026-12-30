/**
 * What a command says, and reads, of a run of the Sync page that VS Code
 * keeps part of in a store of its own, which no other process reads: the
 * configuration the run was of, and the maskings left stopped there.
 *
 * The records each source record became are beside the run's file, in a file
 * of the extension's that several processes share: they are read, and told.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { nodeSyncIdMap, SYNC_LINKS_DIR, type SyncIdMap } from '../../src/modules/sync/SyncIdMap.js';
import type { SyncRunKept } from '../../src/modules/sync/SyncRunCreations.js';
import { isPageRun } from '../../src/modules/sync/runOrganization.js';
import { homeOfRunFile } from '../homeOfRunFile.js';

/** Where the page has its next run read everything, as its buttons say it. */
const READ_WHOLE = 'choose Run full next time for it, on the Saved tab of the Sync page';

/** What the configurations of the extension keep of the records their runs wrote, beside a run's file. */
export function copiesBeside(runFile: string | undefined): SyncIdMap | undefined {
  const home = runFile === undefined ? undefined : homeOfRunFile(runFile);
  return home !== undefined && existsSync(join(home, SYNC_LINKS_DIR))
    ? nodeSyncIdMap(home)
    : undefined;
}

/**
 * What a removal that told no configuration of what it deleted says once it
 * ended, and how the next run copies it again: undefined for a run of none,
 * such as a Real-Time session, whose id is no saved configuration's.
 *
 * @param store - How the command names `--store`.
 */
export function configurationUntoldLine(
  run: SyncRunKept,
  configId: string,
  store: string,
): string | undefined {
  if (run.realtime) return undefined;
  if (!isPageRun(run)) {
    return (
      `The run was of the saved configuration ${configId}, and its store was not given: ` +
      'its next delta run is not told what this removal deleted, and a later run may point a ' +
      `lookup at a record it deleted. Give ${store} with the next ` +
      'removal, or run the configuration full next time.'
    );
  }
  return (
    `The run was of the configuration ${run.configName} of the Sync page, which VS Code keeps: ` +
    'its next delta run is not told what this removal deleted, and does not copy it again. ' +
    `To have it copied, ${READ_WHOLE}.`
  );
}

/** Why the `--store` given holds no configuration of the run, and what to give. */
export function notInStoreLine(run: SyncRunKept, configId: string, store: string): string {
  return isPageRun(run)
    ? `The run was of the configuration ${run.configName} of the Sync page, which VS Code keeps ` +
        `and ${store} does not hold: leave --store out.`
    : `${store} holds no configuration ${configId}: give the --store the run was made with.`;
}

/** Why the fields of a run are not compared through its mappings, and where they are. */
export function mappingsUnknownWords(run: SyncRunKept, store: string): string {
  return isPageRun(run)
    ? `the run was of the configuration ${run.configName} of the Sync page, which VS Code ` +
        'keeps: Verify what this run wrote, in the History tab of that page, compares its ' +
        'fields through its mappings'
    : `the run was of the saved configuration ${run.configId}, and its store was not given: ` +
        `give ${store} to compare its fields through its mappings`;
}

/**
 * What a removal of a page's run says before it gives values back: a masking
 * left stopped in VS Code would mask them again were it told, and is not.
 */
export function maskingsUntoldLines(
  run: SyncRunKept,
  givesBack: ReadonlyArray<unknown>,
  target: string,
): string[] {
  if (!isPageRun(run) || givesBack.length === 0) return [];
  return [
    `  a masking of ${target} left stopped in VS Code is not told of the values given back here, ` +
      'and its resume does not mask them: if there is one, delete the records of the run from ' +
      'the Sync page instead',
  ];
}
