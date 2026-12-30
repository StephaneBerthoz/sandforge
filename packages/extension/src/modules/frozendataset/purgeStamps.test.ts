import { describe, expect, it, vi } from 'vitest';
import { updateRowsOf } from '../forge/updatesSent.js';
import {
  asTheirLoadLeft,
  asTheirLoadsLeft,
  keepDatesMoved,
  keepStamps,
  stampsLeft,
} from './purgeStamps.js';
import type { PreviousLoad } from './types.js';

const FIRST = '001000000000001AAA';
const SECOND = '001000000000002AAA';
const LOADED = '2026-11-03T09:00:00.000+0000';
const LATER = '2026-11-03T09:10:00.000+0000';
const USER = '005000000000001';
const COLLEAGUE = '005000000000002AAA';

/** A read that answers with `rows`, whatever it is asked. */
const answering = (...rows: Array<Record<string, unknown>>) => vi.fn(async () => rows);
const failing = async (): Promise<never> => {
  throw new Error('REQUEST_LIMIT_EXCEEDED');
};

describe('asTheirLoadLeft', () => {
  const datedBy = (_key: string, modified: number): boolean => modified <= Date.parse(LOADED);

  it('tells the records modified no later than their load from those changed since', async () => {
    const read = answering(
      { Id: FIRST, LastModifiedDate: LOADED },
      { Id: SECOND, LastModifiedDate: LATER },
    );
    expect(await asTheirLoadLeft(read, 'Account', [FIRST, SECOND], datedBy)).toEqual(
      new Map([[FIRST, LOADED]]),
    );
    expect(read).toHaveBeenCalledWith(
      'Account',
      ['LastModifiedDate', 'LastModifiedById'],
      [FIRST, SECOND],
    );
  });

  it('gives whom each was last modified by, for one an update of its load may have dated', async () => {
    const read = answering(
      { Id: FIRST, LastModifiedDate: LATER, LastModifiedById: `${USER}AAA` },
      { Id: SECOND, LastModifiedDate: LATER, LastModifiedById: COLLEAGUE },
    );
    const asLeft = (_key: string, _modified: number, by: unknown): boolean => by === `${USER}AAA`;
    expect(await asTheirLoadLeft(read, 'Account', [FIRST, SECOND], asLeft)).toEqual(
      new Map([[FIRST, LATER]]),
    );
  });

  it('tells none of a load the target did not date, nor when the read fails, and reads nothing for none', async () => {
    const read = answering({ Id: FIRST, LastModifiedDate: LOADED });
    const none = new Map();
    expect(await asTheirLoadLeft(read, 'Account', [FIRST], () => false)).toEqual(none);
    expect(await asTheirLoadLeft(failing, 'Account', [FIRST], datedBy)).toEqual(none);
    read.mockClear();
    expect(await asTheirLoadLeft(read, 'Account', [], datedBy)).toEqual(none);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('asTheirLoadsLeft', () => {
  const key = (id: string): string => id.slice(0, 15);
  /** A load killed as it gave its order a status back, ten minutes after its last line. */
  const load = (more: Partial<PreviousLoad> = {}): PreviousLoad => ({
    mapping: new Map([['Order-000001', FIRST]]),
    runUserId: `${USER}AAA`,
    updatesSent: [
      {
        objectApiName: 'Order',
        at: '2026-11-03T09:09:58.000Z',
        rows: updateRowsOf([{ Id: FIRST, Status: 'Activated' }]),
      },
    ],
    ...more,
  });
  const order = (more: Record<string, unknown> = {}) => ({
    Id: FIRST,
    Status: 'Activated',
    LastModifiedDate: LATER,
    LastModifiedById: `${USER}AAA`,
    ...more,
  });
  const asked = async (
    row: Record<string, unknown>,
    of = load(),
    user = async (): Promise<string | undefined> => undefined,
    /** A record, and whom the org says modified it last once that update was read. */
    { of: id = FIRST, by = row.LastModifiedById } = {},
  ) => {
    const query = vi.fn(async () => ({ totalSize: 1, records: [row] }));
    const asLeft = await asTheirLoadsLeft(
      new Map([[key(id), Date.parse(LOADED)]]),
      new Map([[key(id), of]]),
      { query },
      async () => 0,
      user,
    );
    return asLeft(key(id), Date.parse(LATER), by);
  };

  it('takes what an update no answer came for left on a record for its load’s, and nothing anyone changed', async () => {
    expect(await asked(order())).toBe(true);
    // Its status changed since, or its last change someone else's.
    expect(await asked(order({ Status: 'Cancelled' }))).toBe(false);
    expect(await asked(order({ LastModifiedById: COLLEAGUE }))).toBe(false);
  });

  it.each([
    ['the record it was sent, changed once that was read', FIRST],
    ['one the org dates in the same save', SECOND],
  ])('takes for a colleague’s what they changed in the same second: %s', async (_which, of) => {
    expect(await asked(order(), load(), undefined, { of })).toBe(true);
    expect(await asked(order(), load(), undefined, { of, by: COLLEAGUE })).toBe(false);
    expect(await asked(order(), load(), undefined, { of, by: null })).toBe(false);
  });

  it('reads a load that does not say whom it wrote as by the reload’s own user, and none when that is not told', async () => {
    const untold = load({ runUserId: undefined });
    expect(await asked(order(), untold, async () => USER)).toBe(true);
    expect(await asked(order(), untold)).toBe(false);
  });

  it('asks the org nothing, not its clock either, where every update was answered', async () => {
    const query = vi.fn();
    const ahead = vi.fn(async () => 0);
    const datedBy = new Map([[key(FIRST), Date.parse(LOADED)]]);

    const asLeft = await asTheirLoadsLeft(datedBy, new Map(), { query }, ahead, ahead as never);

    // Dated no later than its load ended, whoever modified it is told elsewhere.
    expect(asLeft(key(FIRST), Date.parse(LOADED), COLLEAGUE)).toBe(true);
    expect(asLeft(key(FIRST), Date.parse(LATER), USER)).toBe(false);
    // A record no load dated is as none left it.
    expect(asLeft(key(SECOND), Date.parse(LOADED), USER)).toBe(false);
    expect(query).not.toHaveBeenCalled();
    expect(ahead).not.toHaveBeenCalled();
  });
});

describe('stampsLeft', () => {
  const rows = [
    { Id: FIRST, LastModifiedDate: LATER, LastModifiedById: `${USER}AAA` },
    { Id: SECOND, LastModifiedDate: LATER, LastModifiedById: COLLEAGUE },
  ];

  it('is the date of each record the purge’s user modified last, and of none someone else did', async () => {
    expect(await stampsLeft(answering(...rows), 'Account', [FIRST, SECOND], USER)).toEqual({
      [FIRST]: LATER,
    });
  });

  it('is none when the user is not told, or the read fails', async () => {
    expect(await stampsLeft(answering(...rows), 'Account', [FIRST], undefined)).toEqual({});
    expect(await stampsLeft(failing, 'Account', [FIRST], USER)).toEqual({});
  });

  it('leaves out a record someone was seen to change before the purge signed it, and all when that is not told', async () => {
    const signed = [FIRST, SECOND].map((Id) => ({
      Id,
      LastModifiedDate: LATER,
      LastModifiedById: `${USER}AAA`,
    }));
    const seenChanged = vi.fn(async () => new Set([FIRST.slice(0, 15)]));
    const ids = [FIRST, SECOND];
    const stamps = await stampsLeft(answering(...signed), 'Account', ids, USER, { seenChanged });
    expect(stamps).toEqual({ [SECOND]: LATER });
    expect(seenChanged).toHaveBeenCalledWith('Account', ids);
    expect(
      await stampsLeft(answering(...signed), 'Account', ids, USER, { seenChanged: failing }),
    ).toEqual({});
  });
});

describe('keepStamps', () => {
  it('writes them, writes nothing for none, and never fails the purge', async () => {
    const recordStamps = vi.fn(async () => true);
    await keepStamps({ recordStamps }, {});
    expect(recordStamps).not.toHaveBeenCalled();
    await keepStamps({ recordStamps }, { [FIRST]: LATER });
    expect(recordStamps).toHaveBeenCalledWith({ [FIRST]: LATER });
    await expect(
      keepStamps({ recordStamps: failing }, { [FIRST]: LATER }),
    ).resolves.toBeUndefined();
  });
});

describe('keepDatesMoved', () => {
  it('keeps the dates that moved since they were read, asks the user of none, and keeps nothing for those that did not', async () => {
    const recordStamps = vi.fn(async () => true);
    const user = vi.fn(async () => USER);
    const read = answering(
      { Id: FIRST, LastModifiedDate: LATER, LastModifiedById: USER },
      { Id: SECOND, LastModifiedDate: LOADED, LastModifiedById: USER },
    );

    await keepDatesMoved({ recordStamps }, read, 'Account', new Map(), user);
    expect(user).not.toHaveBeenCalled();
    const unmoved = answering({ Id: SECOND, LastModifiedDate: LOADED, LastModifiedById: USER });
    await keepDatesMoved({ recordStamps }, unmoved, 'Account', new Map([[SECOND, LOADED]]), user);
    expect(recordStamps).not.toHaveBeenCalled();

    const before = new Map([FIRST, SECOND].map((id) => [id, LOADED]));
    await keepDatesMoved({ recordStamps }, read, 'Account', before, user);
    expect(recordStamps.mock.calls).toEqual([[{ [FIRST]: LATER }]]);
  });
});
