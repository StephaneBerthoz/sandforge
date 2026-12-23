/**
 * The rows of a rehearsal the target refused for a record it holds, as the
 * line of its verdicts counts them: those the run links, those it links only
 * if a duplicate rule matched them on values written as read, and those left,
 * refused.
 */
import type { ForgeRehearsal } from '@sandforge/shared';

/** What the line says of the rows linked, before the count of those refused. */
export function rehearsalLinks(
  rehearsal: Pick<ForgeRehearsal, 'judged' | 'passed' | 'linked' | 'linkedIfMatchedAsRead'>,
): { words: string; refused: number } {
  const { judged, passed, linked = 0, linkedIfMatchedAsRead: onCondition = 0 } = rehearsal;
  const words = [
    ...(linked > 0 ? [`${linked} linked to a record the target holds, `] : []),
    ...(onCondition > 0
      ? [`${onCondition} linked only if a duplicate rule matched them on values written as read, `]
      : []),
  ];
  return { words: words.join(''), refused: judged - passed - linked - onCondition };
}
