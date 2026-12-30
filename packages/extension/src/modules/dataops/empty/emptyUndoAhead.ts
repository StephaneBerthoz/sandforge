/**
 * What the undo of an emptying would bring back, read before it is confirmed.
 *
 * The undo said nothing before it wrote: which records, and that some would
 * be back in clear behind a masking left stopped, contacts that went with
 * their account among them, came with its result, without a count.
 */

import type { DataOpsEmptyRefusal, DataOpsEmptyUndoPreview } from '@sandforge/shared';
import { CLOCK_LEEWAY_MS } from '../../forge/ForgeRunRemoval.js';
import { orgAheadOf } from '../../sync/SyncRunRestore.js';
import { RECORDS_PER_CALL } from '../RecordRemoval.js';
import { maskingsAhead } from '../maskingsAhead.js';
import type { EmptyActContext } from './emptyAct.js';
import { guardConnectionOf, guardEmpty } from './emptyGuard.js';
import { EmptyJournalDamaged, type EmptyJournal } from './emptyJournal.js';
import { lostForGoodOf, undoAddsOf, undoPagesOf, undoStatusOf } from './emptyUndo.js';

/** The emptying an undo takes back, or why it takes back none. */
export type EmptyingToUndo =
  | { journal: EmptyJournal; organizationId: string }
  | { refusal: DataOpsEmptyRefusal };

/** The journal of the org's last emptying, for its undo; refused for any other run, or one no undo reaches. */
export async function emptyingToUndo(
  {
    org,
    orgName,
    registered,
    store,
  }: Pick<EmptyActContext, 'org' | 'orgName' | 'registered' | 'store'>,
  runId: string,
): Promise<EmptyingToUndo> {
  // An undo deletes nothing: a sandbox marked Staging may be given back what
  // its emptying took, objects or whole org alike.
  const guard = await guardEmpty(guardConnectionOf(org), { orgName, registered, mode: 'objects' });
  if (!guard.allowed) return { refusal: guard.refusal };
  const organizationId = guard.org.id;
  const unavailable = (code: string, message: string): EmptyingToUndo => ({
    refusal: { code, message: `${message} Nothing was brought back.` },
  });

  let journal: EmptyJournal;
  try {
    journal = await store.open(organizationId, runId);
  } catch (err: unknown) {
    if (err instanceof EmptyJournalDamaged) return unavailable('RUN_GONE', err.message);
    throw err;
  }
  const last = await store.lastOf(organizationId);
  if (last?.runId !== runId) {
    return unavailable(
      'NOT_LAST_RUN',
      `${runId} is not the last emptying of ${orgName}: Undo reaches the last one alone, as ` +
        'what a later emptying deleted may hang from what this one did.',
    );
  }
  const state = await journal.state();
  if (journal.head.deleteMode === 'hard') {
    return unavailable(
      'UNDO_UNAVAILABLE',
      `${runId} deleted for good: Salesforce brings back nothing a hard delete deleted, along ` +
        'with other records or not.',
    );
  }
  if (state.undone) return unavailable('UNDO_UNAVAILABLE', `${runId} was undone already.`);
  return { journal, organizationId };
}

/**
 * What the undo of `runId` would bring back, and do to the maskings left
 * stopped on the org, nothing written. What the org would refuse of it, its
 * automation first, is read as the undo starts.
 */
export async function previewUndoEmpty(
  context: Pick<
    EmptyActContext,
    'org' | 'orgId' | 'orgName' | 'registered' | 'store' | 'maskingRuns' | 'requestsSent'
  >,
  runId: string,
): Promise<{ preview: DataOpsEmptyUndoPreview } | { refusal: DataOpsEmptyRefusal }> {
  const sentBefore = context.requestsSent?.() ?? 0;
  const found = await emptyingToUndo(context, runId);
  if ('refusal' in found) return found;
  const { journal } = found;
  const { org } = context;
  const maskings = await maskingsAhead(context.maskingRuns?.(context.orgId), {
    org,
    heldAt: journal.head.startedAt,
    aheadMs: async () => (await orgAheadOf(org)) - CLOCK_LEEWAY_MS,
    bringsBack: async function* () {
      for await (const page of undoPagesOf(journal)) {
        for (let at = 0; at < page.length; at += RECORDS_PER_CALL) {
          yield page.slice(at, at + RECORDS_PER_CALL);
        }
      }
    },
  });
  const objects = await undoAddsOf(journal);
  const previewedLost = await lostForGoodOf(journal);
  const wouldEnd = undoStatusOf(
    objects.reduce((sum, object) => sum + object.records, 0),
    previewedLost.length,
  );
  const sent = context.requestsSent?.();
  return {
    preview: {
      runId,
      objects,
      ...(wouldEnd !== 'success' ? { previewedLost, wouldEnd } : {}),
      ...(maskings ? { maskings } : {}),
      ...(sent !== undefined ? { requestsSent: sent - sentBefore } : {}),
    },
  };
}
