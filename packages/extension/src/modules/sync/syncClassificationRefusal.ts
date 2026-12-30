/**
 * Why a Sync run that anonymizes is refused before its first write for how the
 * source classifies its fields.
 */

import type { SyncConfig } from '@sandforge/shared';
import {
  acceptUnreadFlag,
  classificationUnreadRefusal,
  unreadNotAccepted,
  type UnreadClassification,
} from '../../core/precheck/unreadClassification.js';

/**
 * The refusal of a run that writes values of an object whose classification
 * the source did not give, unless the configuration accepts the object by
 * name; undefined when it goes. A deletion writes no value.
 *
 * @param anonymizer - What anonymizes the run, which asked the source for it.
 */
export function syncClassificationRefusal(
  config: Pick<SyncConfig, 'objects' | 'acceptUnreadClassification'>,
  anonymizer: { classificationRefused(): UnreadClassification[] },
): string | undefined {
  const written = new Set(
    config.objects.filter((o) => o.operation !== 'delete').map((o) => o.objectApiName),
  );
  const unread = unreadNotAccepted(
    anonymizer.classificationRefused().filter((o) => written.has(o.objectApiName)),
    config.acceptUnreadClassification,
  );
  if (unread.length === 0) return undefined;
  const names = unread.map((o) => o.objectApiName).join(', ');
  const refusal = classificationUnreadRefusal(
    unread,
    `the box of the review on the Sync page, ${acceptUnreadFlag(unread)} on the command line, ` +
      `or ${names} under acceptUnreadClassification in the configuration`,
  );
  return `${refusal} Nothing was written.`;
}
