/**
 * Why a clone that anonymizes is refused for how the source org classifies
 * its fields, in the words of whoever reads its lines.
 */

import {
  acceptUnreadFlag,
  CLASSIFICATION_UNREAD,
  classificationUnreadRefusal,
  unreadNotAccepted,
  type UnreadClassification,
} from '../../src/core/precheck/unreadClassification.js';
import type { AcceptUnreadClassificationArgs } from '../acceptUnreadClassification.js';
import { envWords } from '../relayWords.js';
import type { RunRefusal } from '../runRefused.js';

/**
 * The refusal of a clone whose source did not give the classification of
 * objects the line does not accept by name; undefined when it goes, and of a
 * clone that anonymizes nothing, which reads none.
 */
export function cloneClassificationRefusal(
  read: { refused: readonly UnreadClassification[] } | undefined,
  { acceptUnreadClassification }: AcceptUnreadClassificationArgs,
): RunRefusal | undefined {
  const unread = unreadNotAccepted(read?.refused ?? [], acceptUnreadClassification);
  if (unread.length === 0) return undefined;
  const names = unread.map((o) => o.objectApiName).join(', ');
  return {
    code: CLASSIFICATION_UNREAD,
    message: classificationUnreadRefusal(
      unread,
      envWords(
        acceptUnreadFlag(unread),
        `accept: { unreadClassification: [${names}] } in the resource`,
      ),
    ),
  };
}
