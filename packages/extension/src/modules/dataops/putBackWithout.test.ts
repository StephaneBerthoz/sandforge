import { describe, expect, it, vi } from 'vitest';

import { ValuesNotPutBack, type RowAnswer } from './putBackWithout.js';
import type { RowsToRestore } from './restoreDiff.js';

type Row = Record<string, unknown>;

const id = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const SAMPLE = 'someone@expressl&t.net';
const EMAIL = {
  statusCode: 'INVALID_EMAIL_ADDRESS',
  message: `Email: invalid email address: ${SAMPLE}`,
  fields: ['Email'],
};
const PHONE = { statusCode: 'STRING_TOO_LONG', message: 'Phone: too long', fields: ['Phone'] };
const REASON = 'INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>';

/** An org that refuses a row with what `refuse` answers of it, each call kept. */
function orgThat(refuse: (row: Row) => unknown[] | undefined): {
  send: (rows: Row[]) => Promise<RowAnswer[]>;
  calls: Row[][];
} {
  const calls: Row[][] = [];
  return {
    calls,
    send: async (rows) => {
      calls.push(rows);
      return rows.map((row) => {
        const errors = refuse(row);
        return errors ? { success: false, errors } : { success: true, errors: [] };
      });
    },
  };
}

/** What a comparison said each record holds otherwise. */
const differing = (rows: Record<string, string[]>): RowsToRestore['differs'] =>
  new Map(Object.entries(rows).map(([key, fields]) => [key.slice(0, 15), fields]));

const never = async (): Promise<RowsToRestore> => {
  throw new Error('nothing is to be compared again');
};

describe('ValuesNotPutBack', () => {
  it('writes a refused row again without the values the org names, until it goes in, and names them', async () => {
    const log = vi.fn();
    const values = new ValuesNotPutBack(log);
    // The phone is said once the address is no longer sent.
    const org = orgThat((row) =>
      row.Email === SAMPLE ? [EMAIL] : row.Phone === '0102030405' ? [PHONE] : undefined,
    );
    const rows = [
      { Id: id(1), FirstName: 'One', Email: SAMPLE, Phone: '0102030405' },
      { Id: id(2), FirstName: 'Two', Email: 'two@x.test', Phone: '2' },
    ];

    const put = await values.write('Contact', rows, {
      send: org.send,
      differs: differing({
        [id(1)]: ['FirstName', 'Email', 'Phone'],
        [id(2)]: ['FirstName'],
      }),
      compare: never,
    });

    expect(put).toEqual({
      saved: [rows[1], { Id: id(1), FirstName: 'One' }],
      refused: [],
      short: 1,
      alone: 0,
      shortOf: ['Email', 'Phone'],
    });
    expect(org.calls).toHaveLength(3);
    expect(values.fields()).toEqual(['Contact.Email', 'Contact.Phone']);
    expect(values.answer()).toEqual({
      total: 1,
      fields: [
        { objectApiName: 'Contact', field: 'Email', reason: REASON, count: 1, ids: [id(1)] },
        {
          objectApiName: 'Contact',
          field: 'Phone',
          reason: 'STRING_TOO_LONG: Phone: too long',
          count: 1,
          ids: [id(1)],
        },
      ],
    });
    expect(values.sentence()).toContain(`Contact.Email: ${id(1)} (${REASON})`);
    expect(values.sentence()).not.toContain(SAMPLE);
    expect(log.mock.calls.flat().join()).toContain(id(1));
  });

  it('sends nothing more of a record that differs in the refused value alone, and counts it apart', async () => {
    const values = new ValuesNotPutBack(vi.fn());
    const org = orgThat((row) => (row.Email === SAMPLE ? [EMAIL] : undefined));
    const put = await values.write('Contact', [{ Id: id(1), FirstName: 'One', Email: SAMPLE }], {
      send: org.send,
      differs: differing({ [id(1)]: ['Email'] }),
      compare: never,
    });
    expect(put).toEqual({ saved: [], refused: [], short: 1, alone: 1, shortOf: ['Email'] });
    expect(org.calls).toHaveLength(1);
    expect(values.answer()).toMatchObject({ total: 1, nothingElse: 1 });
  });

  it('says how many had no other field to put back, among those that had', async () => {
    const values = new ValuesNotPutBack(vi.fn());
    const org = orgThat((row) => (row.Email === SAMPLE ? [EMAIL] : undefined));
    const rows = [1, 2].map((n) => ({ Id: id(n), FirstName: `N${n}`, Email: SAMPLE }));
    await values.write('Contact', rows, {
      send: org.send,
      differs: differing({ [id(1)]: ['Email'], [id(2)]: ['FirstName', 'Email'] }),
      compare: never,
    });
    expect(values.answer()).toMatchObject({ total: 2, nothingElse: 1 });
    expect(values.sentence()).toContain(
      '2 left short of a value the org no longer takes, their other fields put back but for 1 ' +
        'with no other to put back — ',
    );
  });

  it('does not take for missing a refused value the org holds already', async () => {
    const values = new ValuesNotPutBack(vi.fn());
    const org = orgThat((row) => (row.Email === SAMPLE ? [EMAIL] : undefined));
    const rows = [1, 2, 3].map((n) => ({ Id: id(n), FirstName: `N${n}`, Email: SAMPLE }));
    // The first was compared before the write; the others were not, and are after it.
    const compare = vi.fn(async (asked: Row[]): Promise<RowsToRestore> => ({
      write: asked.filter((row) => row.Id === id(3)),
      unchanged: 1,
      differs: differing({ [id(3)]: ['Email'] }),
    }));
    const put = await values.write('Contact', rows, {
      send: org.send,
      differs: differing({ [id(1)]: ['FirstName'] }),
      compare,
    });
    expect(put).toMatchObject({ refused: [], short: 1, alone: 0 });
    expect(put.saved).toHaveLength(3);
    expect(compare.mock.calls).toEqual([
      [
        [
          { Id: id(2), Email: SAMPLE },
          { Id: id(3), Email: SAMPLE },
        ],
      ],
    ]);
    expect(values.answer()?.fields).toMatchObject([{ field: 'Email', count: 1, ids: [id(3)] }]);
  });

  it('names a value it could not read again: unread is not held', async () => {
    const values = new ValuesNotPutBack(vi.fn());
    const org = orgThat((row) => (row.Email === SAMPLE ? [EMAIL] : undefined));
    await values.write('Contact', [{ Id: id(1), FirstName: 'One', Email: SAMPLE }], {
      send: org.send,
      differs: undefined,
      compare: async (rows) => ({ write: rows, unchanged: 0, unread: 'no time left' }),
    });
    expect(values.fields()).toEqual(['Contact.Email']);
  });

  it('leaves refused a row refused for no field of it, at once or once written without one', async () => {
    const values = new ValuesNotPutBack(vi.fn());
    const locked = { statusCode: 'UNABLE_TO_LOCK_ROW', message: 'locked', fields: [] };
    const org = orgThat((row) =>
      row.Id === id(1) ? [locked] : row.Email === SAMPLE ? [EMAIL] : [locked],
    );
    const rows = [
      { Id: id(1), FirstName: 'One' },
      { Id: id(2), FirstName: 'Two', Email: SAMPLE },
    ];
    const put = await values.write('Contact', rows, {
      send: org.send,
      differs: differing({ [id(1)]: ['FirstName'], [id(2)]: ['FirstName', 'Email'] }),
      compare: never,
    });
    expect(put).toEqual({
      saved: [],
      refused: rows.map((row) => ({ row, errors: [locked] })),
      short: 0,
      alone: 0,
      shortOf: [],
    });
    expect(values.answer()).toBeUndefined();
    expect(values.sentence()).toBe('');
    expect(values.leftShort(id(1), ['FirstName'])).toBe(true);
    expect(values.leftShort(id(2).slice(0, 15), ['FirstName'])).toBe(true);
    expect(values.leftShort(id(3), ['FirstName'])).toBe(false);
  });

  it('throws what the first call throws, and keeps what it wrote when a later one does', async () => {
    const values = new ValuesNotPutBack(vi.fn());
    const org = orgThat((row) => (row.Email === SAMPLE ? [EMAIL] : undefined));
    const failing = async (rows: Row[]): Promise<RowAnswer[]> => {
      if (org.calls.length === 1) throw new Error('socket hang up');
      return org.send(rows);
    };
    const rows = [
      { Id: id(1), FirstName: 'One', Email: SAMPLE },
      { Id: id(2), FirstName: 'Two', Email: 'two@x.test' },
    ];
    const call = { differs: undefined, compare: never };
    const put = await values.write('Contact', rows, { send: failing, ...call });
    expect(put).toMatchObject({
      saved: [rows[1]],
      refused: [{ row: rows[0], errors: ['socket hang up'] }],
    });

    const down = async (): Promise<RowAnswer[]> => {
      throw new Error('socket hang up');
    };
    await expect(values.write('Contact', rows, { send: down, ...call })).rejects.toThrow(
      'socket hang up',
    );
  });

  it('names the values it was not asked to take apart from those it refused, a record short of both once', async () => {
    const org = orgThat((row) => (row.Email === SAMPLE ? [EMAIL] : undefined));
    const rows = [{ Id: id(1), Email: SAMPLE, Phone: '1' }];
    const both = new ValuesNotPutBack(vi.fn());
    both.leave('Contact', rows[0], [], 'notWritable', 'nothing to say');
    expect(both.answer()).toBeUndefined();
    expect(both.sentence()).toBe('');
    await both.write('Contact', rows, {
      send: org.send,
      differs: differing({ [id(1)]: ['Email', 'Phone'] }),
      compare: never,
    });
    both.leave('Contact', rows[0], ['Rating__c'], 'notWritable', 'no edit access');

    expect(both.leftShort(id(1), ['Phone'])).toBe(false);
    expect(both.leftShort(id(1), ['Phone', 'Email'])).toBe(true);
    expect(both.leftShort(id(1), ['Rating__c'])).toBe(true);
    expect(both.total()).toBe(1);
    expect(both.fields()).toEqual(['Contact.Email', 'Contact.Rating__c']);
    expect(both.answer()).toEqual({
      total: 1,
      fields: [
        { objectApiName: 'Contact', field: 'Email', reason: REASON, count: 1, ids: [id(1)] },
        {
          objectApiName: 'Contact',
          field: 'Rating__c',
          reason: 'no edit access',
          leftOut: 'notWritable',
          count: 1,
          ids: [id(1)],
        },
      ],
    });
    expect(both.sentence()).toBe(
      `; 1 left short of a value the org no longer takes, their other fields put back — ` +
        `Contact.Email: ${id(1)} (${REASON}). They keep what that field held: give it a value ` +
        'the org takes by hand, the backup keeps the one from before' +
        `; 1 keep what the org holds in a field this restore does not write — Contact.Rating__c: ` +
        `${id(1)} (no edit access). The backup keeps the values: once that user may edit a field ` +
        'people fill in, the same restore puts it back',
    );
  });
});
