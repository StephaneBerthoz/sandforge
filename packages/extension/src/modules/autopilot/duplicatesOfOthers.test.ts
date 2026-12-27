import { describe, expect, it, vi } from 'vitest';
import type { SaveOutcome } from '../../core/common/existingRecordMatch.js';
import { DuplicatesOfOthers } from './duplicatesOfOthers.js';

const HELD = '003Fk00000MnOpQIAV';
const FICTIONAL = '+33 6 39 98 12 34';

/** A row the target refused for the value it holds in `field`, unique there. */
const refusedOn = (field: string, id = HELD): SaveOutcome => {
  const message = `duplicate value found: ${field} duplicates value on record with id: ${id}`;
  return {
    id: '',
    success: false,
    errors: [`DUPLICATE_VALUE: ${message}`],
    errorDetails: [{ statusCode: 'DUPLICATE_VALUE', message, fields: [] }],
  };
};

/** Rows read, written over by `over`, sent, and answered: those not linked to the record named. */
async function among(
  read: Record<string, unknown>[],
  outcomes: SaveOutcome[],
  over: Record<string, unknown> = {},
  names: Record<string, unknown>[] = [],
) {
  const duplicates = new DuplicatesOfOthers();
  const rows = read.map((row, n) => ({ Id: `src${n}`, ...row }));
  const wroteOver = duplicates.before(rows);
  for (const row of rows) Object.assign(row, over);
  wroteOver();
  const query = vi.fn(async (_soql: string) => names);
  const found = await duplicates.among({
    objectApiName: 'Contact',
    rows,
    payload: rows.map((row) => ({ ...row })),
    outcomes,
    keyPrefix: '003',
    query,
  });
  return { found, asked: query.mock.calls.length };
}

describe('DuplicatesOfOthers', () => {
  it('leaves alone a row written, one refused on a value read, and one whose refusal names no record', async () => {
    const read = [{ Badge__c: 'B-1' }, { Badge__c: 'B-2' }, { Badge__c: 'B-3', Phone: FICTIONAL }];
    const outcomes: SaveOutcome[] = [
      { id: HELD, success: true, errors: [] },
      refusedOn('Badge__c'),
      { ...refusedOn('Phone', '<unknown>') },
    ];

    const { found, asked } = await among(read, outcomes, { LastName: 'Drawn' });

    expect([...found]).toEqual([]);
    expect(asked).toBe(0);
  });

  it('takes a row refused on a value the run made up for no one’s copy, and says what has it written', async () => {
    const { found, asked } = await among([{ Alias__c: 'jdoe' }], [refusedOn('Alias__c')], {
      Alias__c: 'fake_1a2b3c4d',
    });

    const said = found.get(0)?.errors[0] ?? '';
    expect(said).toContain('Alias__c is a field the run anonymizes or cuts');
    expect(said).toContain(
      'To have it written, make Alias__c not unique in the target while the run writes.',
    );
    expect(said).not.toContain('fake_');
    // The refusal shown per object is read from the details.
    expect(found.get(0)?.errorDetails?.[0]).toMatchObject({ statusCode: 'DUPLICATE_VALUE' });
    expect(said).toBe(`DUPLICATE_VALUE: ${found.get(0)?.errorDetails?.[0].message}`);
    expect(asked).toBe(0);
  });

  it('links an address the run made unreachable, the same for every run, as the one read', async () => {
    const { found } = await among([{ Email: 'jane@acme.com' }], [refusedOn('Email')], {
      Email: 'jane@acme.com.invalid',
    });

    expect(found.size).toBe(0);
  });

  it('reads in one request the names of the records held under a fictional number', async () => {
    const other = '003Fk00000AbCdEIAV';
    const { found, asked } = await among(
      [
        { LastName: 'Doe', Phone: FICTIONAL },
        { LastName: 'Roe', Phone: '+33 6 39 98 55 55' },
      ],
      [refusedOn('Phone'), refusedOn('Phone', other)],
      {},
      [
        { Id: HELD, LastName: 'Doe' },
        { Id: other, LastName: 'Poe' },
      ],
    );

    expect(asked).toBe(1);
    expect([...found.keys()]).toEqual([1]);
  });
});
