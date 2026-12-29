import type { TFunction } from 'i18next';
import { heldUnreadOf, type KeptForWhatHangs } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/**
 * Of one object's records, those a removal or its sweep kept for what hangs
 * from them, as its result counts them: for records that stay, named by their
 * object, and apart, those the org would not say all of. Kept for neither,
 * its reasons say why. None when none was kept.
 */
export function removalHeldParts(t: TFunction, object: KeptForWhatHangs): string[] {
  const { keptDependents = 0, heldBy = [] } = object;
  const unread = heldUnreadOf(object);
  const held = keptDependents - unread;
  const said = (key: string, count: number): string =>
    t(key, { count, formatted: formatNumber(count), objects: heldBy.join(', ') });
  return [
    held > 0
      ? said(heldBy.length > 0 ? 'runRemoval.resultHeld' : 'runRemoval.resultKept', held)
      : '',
    unread > 0 ? said('runRemoval.resultHeldUnread', unread) : '',
  ].filter(Boolean);
}
