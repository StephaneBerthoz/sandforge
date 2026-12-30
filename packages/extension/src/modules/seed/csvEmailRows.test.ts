import { describe, expect, it, vi } from 'vitest';
import type { CsvColumnMapping } from '@sandforge/shared';
import { csvRowsToSend } from './csvCells.js';
import { withoutEmailsNamingNothing } from './csvEmailRows.js';

const HELD = '00T000000000001AAA';
const GONE = '00T000000000002AAA';
const ACCOUNT = '001000000000001AAA';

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

/** What is sent of `records`, over an org that holds one task and one account. */
async function sentOf(records: Record<string, string>[], objectApiName = 'EmailMessage') {
  const query = vi.fn(async (soql: string) =>
    [HELD, ACCOUNT].filter((id) => soql.includes(`'${id}'`)).map((Id) => ({ Id })),
  );
  const { rows, refused } = await withoutEmailsNamingNothing(csvRowsToSend(records, MAPPINGS), {
    objectApiName,
    records,
    mappings: MAPPINGS,
    query,
  });
  return { rows: rows.map((row) => row['My Subject']), refused, query };
}

describe('withoutEmailsNamingNothing', () => {
  it('keeps back an email whose task the org does not hold, with its row and column', async () => {
    const { rows, refused, query } = await sentOf([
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
  });

  it('keeps them back too when the org would not say', async () => {
    const records = [email('Held', HELD), email('None')];
    const { rows, refused } = await withoutEmailsNamingNothing(csvRowsToSend(records, MAPPINGS), {
      objectApiName: 'EmailMessage',
      records,
      mappings: MAPPINGS,
      query: async () => Promise.reject(new Error('QUERY_TIMEOUT')),
    });

    expect(rows).toEqual([email('None')]);
    expect(refused.map(({ notSent }) => notSent.row)).toEqual([1]);
  });

  it('sends as it is what is no id, or the id of an object its characters do not tell', async () => {
    const { rows, query } = await sentOf([
      email('No id', 'Call her back'),
      email('A custom record', '', 'a0P000000000001AAA'),
    ]);

    expect(rows).toEqual(['No id', 'A custom record']);
    expect(query).not.toHaveBeenCalled();
  });

  it('reads nothing for another object, whose lookups the org checks', async () => {
    const { rows, query } = await sentOf([email('A task', GONE)], 'Task');

    expect(rows).toEqual(['A task']);
    expect(query).not.toHaveBeenCalled();
  });
});
