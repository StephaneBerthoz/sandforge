import { describe, expect, it, vi } from 'vitest';
import { copiesErased } from './erasedCopies.js';

const COPIES = [
  { Id: '00U000000000010AAA', IsChild: true, Subject: 'Jane Doe', Description: null },
  { Id: '00U000000000011AAA', IsChild: true, Subject: 'Jane Doe', Description: null },
];
const FIELDS = ['Subject', 'Description'];

/** An org that gives back `rows`, or refuses the read. */
const holding = (rows: Array<Record<string, unknown>> | Error) => ({
  query: vi.fn(async (_soql: string) => {
    if (rows instanceof Error) throw rows;
    return { totalSize: rows.length, records: rows };
  }),
});

describe('copiesErased', () => {
  it('counts done the copies that hold nothing of what was erased, one the org no longer has among them', async () => {
    const org = holding([{ Id: COPIES[0].Id, Subject: 'Erased', Description: null }]);

    expect(await copiesErased(org, 'Event', COPIES, FIELDS)).toEqual({
      done: 2,
      failed: 0,
      errors: [],
    });
    expect(org.query.mock.calls[0][0]).toContain("Id IN ('00U000000000010AAA'");
  });

  it('counts refused the one that still holds it, with what erases it', async () => {
    const org = holding([
      { Id: COPIES[0].Id, Subject: 'Erased', Description: null },
      { Id: COPIES[1].Id, Subject: 'Jane Doe', Description: null },
    ]);

    const counts = await copiesErased(org, 'Event', COPIES, FIELDS);

    expect(counts).toMatchObject({ done: 1, failed: 1 });
    expect(counts.errors).toEqual([
      {
        objectApiName: 'Event',
        message:
          "1 copy of an event in an invitee's calendar still holds what was erased: Salesforce " +
          'writes it with the event alone. Erase the event itself, or delete the copy.',
      },
    ]);
  });

  it('counts every copy refused when they cannot be read again, never as erased', async () => {
    const counts = await copiesErased(holding(new Error('QUERY_TIMEOUT')), 'Event', COPIES, FIELDS);

    expect(counts).toMatchObject({ done: 0, failed: 2 });
    expect(counts.errors[0].message).toContain('could not be read again (QUERY_TIMEOUT)');
  });

  it('asks nothing when there is no copy', async () => {
    const org = holding([]);

    expect(await copiesErased(org, 'Contact', [], FIELDS)).toEqual({
      done: 0,
      failed: 0,
      errors: [],
    });
    expect(org.query).not.toHaveBeenCalled();
  });
});
