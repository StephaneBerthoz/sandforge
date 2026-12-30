/**
 * What the dry run of a rewind says last when the rewind would leave records
 * that still differ from the checkpoint: how many, why, and the code it would
 * end on. The dry run ends on the same one.
 */

import type { RewindStays } from '../src/modules/checkpoint/rewindForetold.js';
import { FAILED_EXIT, PARTIAL_EXIT } from './exitCodes.js';
import { relayedBy } from './relayWords.js';

/** The most kinds the line names; the rest are said above it. */
const NAMED = 5;

/** Why records stay as they are, in a few words: the lines above say it whole. */
const WHY: Readonly<Record<RewindStays['why'], string>> = {
  convertedLead: 'converted since',
  activatedContract: 'activated since',
  deletedWithCreatedParent:
    'left in the recycle bin, where only a parent created since brings them back from',
  deletedWithParentOutside:
    'left in the recycle bin, where only a parent outside the checkpoint brings them back from',
  deletedByOther: 'left in the recycle bin, deleted by another user',
  outOfReach: 'out of the reach of the user',
  deletedBeforeMasking: 'left in the recycle bin, with values a masking since never read',
  remakeRefused: 'left deleted, Salesforce refusing them without a field the rewind leaves out',
  unread: 'could not be read',
  needsUnpickedParent: 'left with a parent, or a lookup, of an object not named',
  heldByUnpicked: 'left in part, held by records of an object not named',
  outsideNotAccepted: 'kept for records outside that hang from them',
  holdsLeft: 'kept for records the rewind leaves',
  contactKept: 'kept with their contact',
  keyTaken: 'left in the recycle bin, their key taken',
};

/** What a rewind ending on `status` would leave differing; nothing when it would end a success. */
export function rewindStaysLine(
  status: 'success' | 'partial' | 'failure',
  stays: readonly RewindStays[],
): string | undefined {
  if (status === 'success') return undefined;
  const failed = status === 'failure';
  const ends = failed ? 'in failure' : 'partial';
  const exit = relayedBy() === undefined ? `, exit ${failed ? FAILED_EXIT : PARTIAL_EXIT}` : '';
  const named = stays
    .slice(0, NAMED)
    .map(
      ({ objectApiName, count, why }) =>
        `${objectApiName}${count !== undefined ? ` ${count.toLocaleString('en-US')}` : ''} ${WHY[why]}`,
    );
  const more = stays.length - NAMED;
  return (
    `The rewind would end ${ends}${exit}, as the org would still differ: ${named.join('; ')}` +
    `${more > 0 ? `; and ${more} more, said above` : ''}.`
  );
}
