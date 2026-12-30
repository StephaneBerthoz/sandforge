import { describe, expect, it, vi } from 'vitest';
import { asTheirLoadLeft, keepDatesMoved, keepStamps, stampsLeft } from './purgeStamps.js';

const FIRST = '001000000000001AAA';
const SECOND = '001000000000002AAA';
const LOADED = '2026-11-03T09:00:00.000+0000';
const LATER = '2026-11-03T09:10:00.000+0000';
const USER = '005000000000001';

/** A read that answers with `rows`, whatever it is asked. */
const answering = (...rows: Array<Record<string, unknown>>) => vi.fn(async () => rows);
const failing = async (): Promise<never> => {
  throw new Error('REQUEST_LIMIT_EXCEEDED');
};

describe('asTheirLoadLeft', () => {
  const datedBy = new Map([FIRST, SECOND].map((id) => [id.slice(0, 15), Date.parse(LOADED)]));

  it('tells the records modified no later than their load from those changed since', async () => {
    const read = answering(
      { Id: FIRST, LastModifiedDate: LOADED },
      { Id: SECOND, LastModifiedDate: LATER },
    );
    expect(await asTheirLoadLeft(read, 'Account', [FIRST, SECOND], datedBy)).toEqual(
      new Map([[FIRST, LOADED]]),
    );
    expect(read).toHaveBeenCalledWith('Account', ['LastModifiedDate'], [FIRST, SECOND]);
  });

  it('tells none of a load the target did not date, nor when the read fails, and reads nothing for none', async () => {
    const read = answering({ Id: FIRST, LastModifiedDate: LOADED });
    const none = new Map();
    expect(await asTheirLoadLeft(read, 'Account', [FIRST], new Map())).toEqual(none);
    expect(await asTheirLoadLeft(failing, 'Account', [FIRST], datedBy)).toEqual(none);
    read.mockClear();
    expect(await asTheirLoadLeft(read, 'Account', [], datedBy)).toEqual(none);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('stampsLeft', () => {
  const rows = [
    { Id: FIRST, LastModifiedDate: LATER, LastModifiedById: `${USER}AAA` },
    { Id: SECOND, LastModifiedDate: LATER, LastModifiedById: '005000000000002AAA' },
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
