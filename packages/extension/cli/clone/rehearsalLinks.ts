/**
 * The rows of a rehearsal the target refused for a record it holds, as the
 * line of its verdicts counts them: those the run links, those it links only
 * if a duplicate rule matched them on values written as read, and those left,
 * refused.
 */
import type { ForgeGap, ForgeRehearsal } from '@sandforge/shared';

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

/** What the line of a refusal says a real run makes of the rows the target holds; nothing of any other. */
export function linkWords({
  detail,
  objectApiName,
}: Pick<ForgeGap, 'detail' | 'objectApiName'>): string {
  if (detail?.['linkedToTheRecordItNames'] === true) {
    return ' (a real run links it to the record the target holds)';
  }
  if (detail?.['linkedIfMatchedAsRead'] !== true) return '';
  const past =
    typeof detail['leftRefused'] === 'number'
      ? `; it sends ${String(detail['sentAgainAlone'])} such rows of ${objectApiName} again at ` +
        `most, each on its own, to learn that record, and refuses the ${detail['leftRefused']} others`
      : '';
  return (
    ' (a real run links it to the record the target holds only if the duplicate rule matched it ' +
    `on values written as read, and refuses it otherwise${past})`
  );
}
