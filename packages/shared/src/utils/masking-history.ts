import type { MaskingHistoryObject } from '../types/maskingHistory.types.js';

/**
 * Whether what field history keeps of an object a run writes holds values a
 * delete would remove: a field it writes that the history tracks with its
 * values, or tracking the org would not say. A field tracked without its
 * value — a long text, a rich text, whose lines the org writes with no old
 * value nor new — leaves nothing to delete, and asks for no permission. The
 * feed holds some where a post was counted, or where they were not all read.
 */
export function historyHoldsValues(
  object: Pick<MaskingHistoryObject, 'trackedFields' | 'unread' | 'feed' | 'rows' | 'atLeast'>,
): boolean {
  if (object.feed) return object.rows !== 0 || object.atLeast === true;
  return object.trackedFields.length > 0 || object.unread !== undefined;
}
