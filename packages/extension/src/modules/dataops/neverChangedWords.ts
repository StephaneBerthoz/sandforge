/**
 * What is said of the records Salesforce lets no one change (`neverChanged.ts`)
 * where a masking was asked for them: before it, as it is refused for having
 * nothing else to mask, and as it ends. The way out is never a resume, which
 * the org would refuse the same way for good. Counts and names of objects.
 */

import { isNeverChanged } from './neverChanged.js';
import { neverChangedOf, type MaskingTally } from './maskingTally.js';

/** The code a masking is refused with when no one may change any record it was asked for. */
export const RECORDS_NEVER_CHANGED = 'RECORDS_NEVER_CHANGED';

/** Where it is said: on the page, or on a line, which names the org by its alias where it is known. */
export interface SaidWhere {
  onPage: boolean;
  alias?: string | undefined;
}

/** What deletes the records of `objects`, every one of them, for whoever reads it. */
function emptying(objects: readonly string[], { onPage, alias = '<alias>' }: SaidWhere): string {
  const names = objects.join(',');
  return onPage
    ? `(${names}, on the Emptying tab)`
    : `(sandforge empty --target ${alias} --objects ${names} --dry-run says what goes with them)`;
}

/** The way out of emails, which Salesforce lets no one change. */
export function emailsWay(where: SaidWhere): string {
  return (
    'Salesforce lets no one change an email sent or received: delete the emails of the org, all ' +
    `of them ${emptying(['EmailMessage'], where)}, or make the copy again, anonymized`
  );
}

/** The records of objects no one may change, counted: `2 EmailMessage and 1 FeedItem`. */
interface NeverChanged {
  objectApiName: string;
  records: number;
}

/** What can be done of them, a sentence each: the emails apart, whose reason is known. */
function ways(of: readonly NeverChanged[], where: SaidWhere): string[] {
  const others = of.map((one) => one.objectApiName).filter((name) => !isNeverChanged(name));
  return [
    ...(of.some((one) => isNeverChanged(one.objectApiName)) ? [emailsWay(where)] : []),
    ...(others.length > 0
      ? [
          `Of ${others.join(', ')}, the org answered that this is not allowed (INVALID_OPERATION), ` +
            'whoever asks: delete the records of the object, all of them ' +
            `${emptying(others, where)}, or make the copy again, anonymized`,
        ]
      : []),
  ];
}

const countsOf = (of: readonly NeverChanged[]): string =>
  of.map(({ objectApiName, records }) => `${records} ${objectApiName}`).join(', ');

/** Why a masking that has nothing else to mask is refused before it writes, and what can be done. */
export function neverChangedRefusal(of: readonly NeverChanged[], where: SaidWhere): string {
  const some = of.filter(({ records }) => records > 0);
  return (
    `Nothing was masked: there is nothing to mask but ${countsOf(some)}, which no one may ` +
    `change.${ways(some, where)
      .map((way) => ` ${way}.`)
      .join('')}`
  );
}

/** What a run says of them as it ends; nothing where it met none. */
export function neverChangedSentence(tallies: readonly MaskingTally[], where: SaidWhere): string {
  const some = tallies
    .map((t) => ({ objectApiName: t.objectApiName, records: neverChangedOf(t) }))
    .filter(({ records }) => records > 0);
  if (some.length === 0) return '';
  return (
    ` Not masked: ${countsOf(some)}, which no one may change, and which keep what they hold.` +
    ways(some, where)
      .map((way) => ` ${way}.`)
      .join('')
  );
}

/** Why a masking applied from a file left some: applying it again masks none of them. */
export function neverChangedShort(of: readonly NeverChanged[], where: SaidWhere): string {
  const some = of.filter(({ records }) => records > 0);
  return `${countsOf(some)} keep what they hold, and no apply masks them. ${ways(some, where).join('. ')}`;
}

/** What a dry run says of them under their object; the way out follows once (`neverChangedWays`). */
export function neverChangedLine(objectApiName: string, records: number): string {
  return isNeverChanged(objectApiName)
    ? `not masked: ${records} email record(s) sent or received, which Salesforce lets no one change`
    : `not masked: ${records} record(s) which Salesforce lets no one change`;
}

/** What can be done of those a dry run counted, a line each; none where it counted none. */
export function neverChangedWays(of: readonly NeverChanged[], where: SaidWhere): string[] {
  return ways(
    of.filter(({ records }) => records > 0),
    where,
  );
}
