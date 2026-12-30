/**
 * The records a list names to the person who reads it on a terminal, each by
 * its name and its Id: what they look up in the org before they say whose a
 * record is, or before they confirm that it goes.
 */

import type { ForgeSweepFound, ForgeSweepListing } from '@sandforge/shared';

/** How many records of an object are named: as many as a call writes at most, as the page names them. */
const RECORDS_NAMED = 200;

/** How many read on one line; more go one per line. */
const ON_ONE_LINE = 10;

/**
 * `records` under `title`, those past the bound counted: `--json` holds them
 * all. Ten were named of the thirty a call had left, whose Ids the reader was
 * asked to look at.
 */
export function recordLines(title: string, records: readonly string[]): string[] {
  if (records.length === 0) return [];
  if (records.length <= ON_ONE_LINE) return [`    ${title}: ${records.join(', ')}`];
  const more = records.length - RECORDS_NAMED;
  return [
    `    ${title}:`,
    ...records.slice(0, RECORDS_NAMED).map((record) => `      ${record}`),
    ...(more > 0 ? [`      and ${more} more, which --json lists`] : []),
  ];
}

/** A record by its name and its Id, or by its Id when it has no name. */
export function recordNamed({ id, name }: { id: string; name?: string }): string {
  return name === undefined ? id : `${name} (${id})`;
}

/** The records of an object a sweep takes for those of the run's call, each with when it was created. */
export function callRecordLines({
  callRecords = [],
}: Pick<ForgeSweepFound, 'callRecords'>): string[] {
  return recordLines(
    'written by that call',
    callRecords.map((record) => `${recordNamed(record)}, created ${record.created}`),
  );
}

/** Until when the records of a call no answer came for are looked for, past the run's own window. */
export function callWindowLines({
  callWindows = [],
}: Pick<ForgeSweepListing, 'callWindows'>): string[] {
  return callWindows.map(
    ({ objectApiName, until }) =>
      `it looks for ${objectApiName} until ${until}, the end of the ten minutes the org lets a ` +
      'call last: a call of the run that wrote it got no answer',
  );
}
