/**
 * What is said of the emails Salesforce lets no one change (`neverChanged.ts`)
 * where a masking was asked for them: before it, as it is refused for having
 * nothing else to mask, and as it ends; and, as it ends, of the records of
 * another object the org refused any change of. The way out is never a resume,
 * which the org would refuse the same way. Counts, codes, Ids and names of
 * objects.
 */

import type { ChangeNotAllowed } from '@sandforge/shared';
import { neverChangedOf, notAllowedOf, type MaskingTally } from './maskingTally.js';

/** The code a masking is refused with when no one may change any record it was asked for. */
export const RECORDS_NEVER_CHANGED = 'RECORDS_NEVER_CHANGED';

/** Where it is said: on the page, or on a line, which names the org by its alias where it is known. */
export interface SaidWhere {
  onPage: boolean;
  alias?: string | undefined;
}

/** The way out of emails, which Salesforce lets no one change. */
export function emailsWay({ onPage, alias = '<alias>' }: SaidWhere): string {
  const emptying = onPage
    ? '(EmailMessage, on the Emptying tab)'
    : `(sandforge empty --target ${alias} --objects EmailMessage --dry-run says what goes with them)`;
  return (
    'Salesforce lets no one change an email sent or received: delete the emails of the org, all ' +
    `of them ${emptying}, or make the copy again, anonymized`
  );
}

/** The records of objects no one may change, counted: `2 EmailMessage`. */
interface NeverChanged {
  objectApiName: string;
  records: number;
}

/** The Ids a sentence names: a result carries the others. */
const IDS_SAID = 5;

/** Those of an object, by their Ids: `(00T…, 00T…)`. */
function named({ ids, records }: ChangeNotAllowed): string {
  return ids.length === 0
    ? ''
    : ` (${ids.slice(0, IDS_SAID).join(', ')}${records > IDS_SAID ? ', …' : ''})`;
}

/** What is left to do of records the org refused any change of, each by itself: not of their object. */
const BY_THEMSELVES = 'edit or delete those records, or make the copy again, anonymized';

/** What a run says, as it ends, of the records the org refused any change of; nothing where it met none. */
export function notAllowedSentence(tallies: readonly MaskingTally[]): string {
  return tallies
    .flatMap((tally) => {
      const of = notAllowedOf(tally);
      return of
        ? [
            ` The org refused ${of.records} ${tally.objectApiName} under ${of.codes.join(', ')}` +
              `${named(of)}: they keep what they hold, and a resume would be refused the same ` +
              `way. To mask them, ${BY_THEMSELVES}.`,
          ]
        : [];
    })
    .join('');
}

/** Why a masking applied from a file left some of those, counted: its answer names no record. */
export function notAllowedShort(
  of: ReadonlyArray<{ objectApiName: string; records: number; codes: readonly string[] }>,
): string {
  const counts = of
    .map(({ objectApiName, records, codes }) => `${records} ${objectApiName} (${codes.join(', ')})`)
    .join(', ');
  return `the org refused any change of ${counts}, which keep what they hold: ${BY_THEMSELVES}`;
}

const countsOf = (of: readonly NeverChanged[]): string =>
  of.map(({ objectApiName, records }) => `${records} ${objectApiName}`).join(', ');

/** Why a masking that has nothing else to mask is refused before it writes, and what can be done. */
export function neverChangedRefusal(of: readonly NeverChanged[], where: SaidWhere): string {
  const some = of.filter(({ records }) => records > 0);
  return (
    `Nothing was masked: there is nothing to mask but ${countsOf(some)}, which no one may ` +
    `change. ${emailsWay(where)}.`
  );
}

/** What a run says of them as it ends; nothing where it met none. */
export function neverChangedSentence(tallies: readonly MaskingTally[], where: SaidWhere): string {
  const some = tallies
    .map((t) => ({ objectApiName: t.objectApiName, records: neverChangedOf(t) }))
    .filter(({ records }) => records > 0);
  if (some.length === 0) return '';
  return (
    ` Not masked: ${countsOf(some)}, which no one may change, and which keep what they hold. ` +
    `${emailsWay(where)}.`
  );
}

/** Why a masking applied from a file left some: applying it again masks none of them. */
export function neverChangedShort(of: readonly NeverChanged[], where: SaidWhere): string {
  const some = of.filter(({ records }) => records > 0);
  return `${countsOf(some)} keep what they hold, and no apply masks them. ${emailsWay(where)}`;
}

/** What a dry run says of them under their object; the way out follows once (`neverChangedWays`). */
export function neverChangedLine(records: number): string {
  return `not masked: ${records} email record(s) sent or received, which Salesforce lets no one change`;
}

/** What can be done of those a dry run counted; none where it counted none. */
export function neverChangedWays(of: readonly NeverChanged[], where: SaidWhere): string[] {
  return of.some(({ records }) => records > 0) ? [emailsWay(where)] : [];
}
