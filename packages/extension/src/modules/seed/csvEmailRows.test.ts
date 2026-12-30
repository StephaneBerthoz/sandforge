import { describe, expect, it, vi } from 'vitest';
import type { CsvColumnMapping } from '@sandforge/shared';
import { csvRowsToSend } from './csvCells.js';
import { withoutEmailsNamingNothing } from './csvEmailRows.js';

const HELD = '00T000000000001AAA';
const GONE = '00T000000000002AAA';
const ACCOUNT = '001000000000001AAA';
const VISIT = 'a0P000000000001AAA';

const mapping = (sfFieldApiName: string, sfFieldType = 'reference'): CsvColumnMapping => ({
  csvHeader: `My ${sfFieldApiName}`,
  sfFieldApiName,
  sfFieldType,
  sfFieldLength: 18,
});
const MAPPINGS = [mapping('Subject', 'string'), mapping('ActivityId'), mapping('RelatedToId')];

/** An email of the file. */
const email = (subject: string, task = '', related = ''): Record<string, string> => ({
  'My Subject': subject,
  'My ActivityId': task,
  'My RelatedToId': related,
});

/** What is sent of `records`, over an org that holds one task, one account and one visit. */
async function sentOf(
  records: Record<string, string>[],
  objectApiName = 'EmailMessage',
  prefixes: ReadonlyMap<string, string> | undefined = new Map([['Visit__c', 'a0P']]),
) {
  const query = vi.fn(async (soql: string) =>
    [HELD, ACCOUNT, VISIT].filter((id) => soql.includes(`'${id}'`)).map((Id) => ({ Id })),
  );
  const keyPrefixes = vi.fn(async () => prefixes);
  const { rows, refused } = await withoutEmailsNamingNothing(csvRowsToSend(records, MAPPINGS), {
    objectApiName,
    records,
    mappings: MAPPINGS,
    query,
    keyPrefixes,
  });
  return { rows: rows.map((row) => row['My Subject']), refused, query, keyPrefixes };
}

describe('withoutEmailsNamingNothing', () => {
  it('keeps back an email whose task the org does not hold, with its row and column', async () => {
    const { rows, refused, query, keyPrefixes } = await sentOf([
      email('Held', HELD, ACCOUNT),
      email('Gone', GONE),
      email('None', 'null'),
      email('In fifteen characters', HELD.slice(0, 15)),
    ]);

    expect(rows).toEqual(['Held', 'None', 'In fifteen characters']);
    expect(refused).toEqual([
      {
        success: false,
        errors: [
          'Row 2 was not sent: its column "My ActivityId" takes the Id of a record the org holds.',
        ],
        notSent: { row: 2, column: 'My ActivityId', expected: 'heldRecord' },
      },
    ]);
    expect(query).toHaveBeenCalledTimes(2);
    // Each object told by the first characters of its ids, the same in every org.
    expect(keyPrefixes).not.toHaveBeenCalled();
  });

  it('asks for a related record of a custom object as for any other, by the prefixes of the org', async () => {
    const { rows, refused, query } = await sentOf([
      email('Held', '', VISIT),
      email('Gone', '', 'a0P000000000002AAA'),
      email('Of no object here', '', 'a0Q000000000001AAA'),
    ]);

    expect(rows).toEqual(['Held']);
    expect(refused.map(({ notSent }) => notSent)).toEqual([
      { row: 2, column: 'My RelatedToId', expected: 'heldRecord' },
      { row: 3, column: 'My RelatedToId', expected: 'heldRecord' },
    ]);
    expect(query.mock.calls).toEqual([
      [`SELECT Id FROM Visit__c WHERE Id IN ('${VISIT}', 'a0P000000000002AAA')`],
    ]);
  });

  it('keeps back a row related to a custom record when the org would not list its objects', async () => {
    const records = [email('A visit', '', VISIT), email('An account', '', ACCOUNT)];
    const query = vi.fn(async () => [{ Id: ACCOUNT }]);

    const { rows } = await withoutEmailsNamingNothing(csvRowsToSend(records, MAPPINGS), {
      objectApiName: 'EmailMessage',
      records,
      mappings: MAPPINGS,
      query,
      keyPrefixes: async () => undefined,
    });

    expect(rows).toEqual([records[1]]);
  });

  it('keeps them back too when the org would not say', async () => {
    const records = [email('Held', HELD), email('None')];
    const { rows, refused } = await withoutEmailsNamingNothing(csvRowsToSend(records, MAPPINGS), {
      objectApiName: 'EmailMessage',
      records,
      mappings: MAPPINGS,
      query: async () => Promise.reject(new Error('QUERY_TIMEOUT')),
      keyPrefixes: async () => undefined,
    });

    expect(rows).toEqual([email('None')]);
    expect(refused.map(({ notSent }) => notSent.row)).toEqual([1]);
  });

  it('sends as it is what is no id, which the org refuses itself', async () => {
    const { rows, query } = await sentOf([email('No id', 'Call her back')]);

    expect(rows).toEqual(['No id']);
    expect(query).not.toHaveBeenCalled();
  });

  it('reads nothing for another object, whose lookups the org checks', async () => {
    const { rows, query } = await sentOf([email('A task', GONE)], 'Task');

    expect(rows).toEqual(['A task']);
    expect(query).not.toHaveBeenCalled();
  });
});
