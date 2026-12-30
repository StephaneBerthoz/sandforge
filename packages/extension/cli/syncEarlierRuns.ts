/**
 * The runs `sandforge sync` kept before this one, as a run of a saved
 * configuration reads them before its first write, and the line that takes
 * one it would otherwise copy a second time out of its way
 * (`earlierRunOpen`). Read by a dry run as by a real run: a dry run that
 * said `insert 150` of a configuration whose earlier run was killed during a
 * call cleared a run that copied 80 contacts a second time.
 */

import type { EarlierRuns } from '../src/modules/sync/earlierRunOpen.js';
import {
  ACCEPT_UNREAD_CALL,
  ACCEPT_UNREAD_CALL_DOES_SYNC,
  callWord,
} from '../src/modules/sync/inFlightCall.js';
import type { RunOrgs } from '../src/modules/sync/runOrganization.js';
import {
  nodeSyncRunCreations,
  type SyncRunCreations,
} from '../src/modules/sync/SyncRunCreations.js';
import { commandOf, typedWord } from './invocation.js';
import { journalDirOf } from './journalDir.js';
import type { TypedTarget } from './targetKind.js';

/**
 * The earlier runs of the command's own folder of runs, matched by the names
 * the run's own file gives its target — its Organization id once the org said
 * it, the alias it was given otherwise —, each way out a line of this
 * command's removal: a call it stopped during or a job no line answers is
 * listed by its sweep first, then taken back with it; records no pair names
 * are taken back by its removal.
 *
 * @param kept - The run's own store of runs; a dry run, which keeps none,
 *   reads the command's folder of runs all the same.
 * @param typed - The target as it said what it is, when it did.
 * @param alias - The alias `--target` was given.
 * @param store - The folder this run's saved configuration is kept in, which
 *   is theirs, for it to be told what a removal of them deletes.
 * @param source - The source's own id, when its session says it, and what it
 *   was to the runs before: the runs given it by another alias are known by it.
 */
export function cliEarlierRuns(
  kept: Pick<SyncRunCreations, 'list' | 'pathOf'> | undefined,
  typed: Pick<TypedTarget, 'id'> | undefined,
  alias: string,
  store?: string,
  source: Pick<RunOrgs, 'sourceOrganizationId' | 'sourcesBefore'> = {},
): EarlierRuns {
  const runs = kept ?? nodeSyncRunCreations(journalDirOf());
  const { sourceOrganizationId, sourcesBefore } = source;
  return {
    list: () => runs.list(),
    pathOf: (runId) => runs.pathOf(runId),
    target: {
      targetOrgId: typed?.id ?? alias,
      ...(typed ? { targetOrganizationId: typed.id } : {}),
    },
    ...(sourceOrganizationId !== undefined ? { sourceOrganizationId } : {}),
    ...(sourcesBefore ? { sourcesBefore } : {}),
    wayOut: (file, whys, _ended, calls = []) => {
      const removal =
        `${commandOf('sync')} --remove ${typedWord(file)} --target ${typedWord(alias)}` +
        (store !== undefined ? ` --store ${typedWord(store)}` : '');
      if (!(whys.has('call') || whys.has('broken') || whys.has('job'))) {
        return `delete or give back what it wrote with ${removal}`;
      }
      // Nothing the run created left in the org to date a call's window, or
      // records there that may be someone's work, no sweep settles it: the
      // person does, by the call's own name.
      const accept = calls.map((call) => ` ${ACCEPT_UNREAD_CALL} ${typedWord(callWord(call))}`);
      return (
        `list what it left with ${removal} --sweep-list, then delete or give it back with ${removal} --sweep` +
        (accept.length > 0
          ? `; when nothing the run created is left in the org to date a call's window, or it ` +
            'holds what the call or someone made, which you looked at, ' +
            `${removal}${accept.join('')} settles it at your word, ${ACCEPT_UNREAD_CALL_DOES_SYNC}`
          : '')
      );
    },
  };
}
