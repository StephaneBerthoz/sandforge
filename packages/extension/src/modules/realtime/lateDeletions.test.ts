import { describe, expect, it, vi } from 'vitest';
import { inEnglish } from '../../core/common/say.js';
import { fakeId } from '../../test/sampleSource.js';
import { LateDeletions, type LateDeletionsDeps } from './lateDeletions.js';

const [A1, A2, A3] = [fakeId('001', 1), fakeId('001', 2), fakeId('001', 3)];
const SESSION_USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';
const READ = '2026-10-13T09:00:00.000+0000';
const LATER = '2026-10-13T09:00:04.000+0000';
const at = (date: string): number => Date.parse(date);
const DONE = { success: true, errors: [] };
const LEFT = { success: false, errors: [] };

/** Three accounts read at the same time, deleted as the target answers of their dates. */
function deleting(more: Partial<LateDeletionsDeps> = {}) {
  /** The date of each and who left it, as the target holds them now. */
  const stamps = new Map<string, { date: string; by: string }>(
    [A1, A2, A3].map((id) => [id, { date: READ, by: COLLEAGUE }]),
  );
  const query = vi.fn(async (soql: string): Promise<Array<Record<string, unknown>>> =>
    [...stamps].flatMap(([Id, { date, by }]) =>
      soql.includes(Id) ? [{ Id, LastModifiedDate: date, LastModifiedById: by }] : [],
    ),
  );
  const late = new LateDeletions({
    query,
    readAt: new Map([A1, A2, A3].map((id) => [id, at(READ)])),
    user: async () => SESSION_USER,
    say: inEnglish,
    ...more,
  });
  const destroy = vi.fn(async (_objectApiName: string, ids: readonly string[]) =>
    ids.map(() => DONE),
  );
  const sent = (): string[][] => destroy.mock.calls.map(([, ids]) => [...ids]);
  return { stamps, query, late, destroy, sent, send: late.over(destroy) };
}

describe('LateDeletions', () => {
  it('leaves out of a delete the record someone edited since it was read, and answers for each in order', async () => {
    const { stamps, late, send, sent } = deleting();
    stamps.set(A2, { date: LATER, by: COLLEAGUE });

    expect(await send('Account', [A1, A2, A3])).toEqual([DONE, LEFT, DONE]);
    expect(sent()).toEqual([[A1, A3]]);
    expect([A1, A2, A3].map((id) => late.editedAt(id))).toEqual([undefined, at(LATER), undefined]);
  });

  it('sends no call for records that were all edited, and asks no more of them', async () => {
    const { stamps, query, send, destroy } = deleting();
    stamps.set(A1, { date: LATER, by: COLLEAGUE });

    expect(await send('Account', [A1])).toEqual([LEFT]);
    expect(await send('Account', [A1])).toEqual([LEFT]);

    expect(destroy).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('asks nothing of records to delete whatever changed', async () => {
    const { stamps, query, send, sent } = deleting({ readAt: new Map() });
    stamps.set(A1, { date: LATER, by: COLLEAGUE });

    await send('Account', [A1]);

    expect(sent()).toEqual([[A1]]);
    expect(query).not.toHaveBeenCalled();
  });

  it('takes a date the user of the session left for an edit until it deleted something, then for its own', async () => {
    const before = deleting();
    before.stamps.set(A1, { date: LATER, by: SESSION_USER });
    await before.send('Account', [A1]);
    expect(before.sent()).toEqual([]);

    const after = deleting();
    await after.send('Account', [A1]);
    // What a roll-up does to an account as an opportunity of it goes.
    after.stamps.set(A2, { date: LATER, by: SESSION_USER });
    after.stamps.set(A3, { date: LATER, by: COLLEAGUE });
    await after.send('Account', [A2, A3]);
    expect(after.sent()).toEqual([[A1], [A2]]);
  });

  it('keeps a record dated anew after a delete when the target did not say who the session is', async () => {
    const { stamps, send, sent } = deleting({ user: async () => undefined });
    await send('Account', [A1]);
    stamps.set(A2, { date: LATER, by: SESSION_USER });

    await send('Account', [A2]);

    expect(sent()).toEqual([[A1]]);
  });

  it('deletes a record the session itself wrote since, none someone else edited in that second or before that write', async () => {
    const { stamps, late, send, sent } = deleting({
      editedByAnother: (id) => (id === A3 ? at(READ) + 1_000 : 0),
    });
    stamps.set(A1, { date: LATER, by: SESSION_USER });
    // Someone else, in the second of the session's write.
    stamps.set(A2, { date: LATER, by: COLLEAGUE });
    // Edited a second after it was read, then written by the session.
    stamps.set(A3, { date: LATER, by: SESSION_USER });

    await send('Account', [A1, A2, A3]);

    expect(sent()).toEqual([[A1]]);
    expect([A2, A3].map((id) => late.editedAt(id))).toEqual([at(LATER), at(READ) + 1_000]);
  });

  it('sends the delete of one no longer in the target, for the org to answer of', async () => {
    const { stamps, send, sent } = deleting();
    stamps.delete(A1);

    await send('Account', [A1]);

    expect(sent()).toEqual([[A1]]);
  });

  it('reads the date alone of an object that names no user', async () => {
    const query = vi.fn(async (soql: string) => {
      if (soql.includes('LastModifiedById')) throw new Error('INVALID_FIELD: LastModifiedById');
      return [{ Id: A1, LastModifiedDate: LATER }];
    });
    const { send, sent } = deleting({ query });

    expect(await send('Account', [A1, A2])).toEqual([LEFT, DONE]);
    expect(sent()).toEqual([[A2]]);
  });

  it('deletes nothing it could not read again, and says why', async () => {
    const query = vi.fn(async () => Promise.reject(new Error('REQUEST_LIMIT_EXCEEDED')));
    const { late, send, destroy } = deleting({ query });

    expect(await send('Account', [A1])).toEqual([
      {
        success: false,
        errors: [
          {
            message:
              'The record was not deleted: the target would not say whether someone had edited it ' +
              'since it was read (REQUEST_LIMIT_EXCEEDED). Delete it in the target yourself if it ' +
              'is to go.',
          },
        ],
      },
    ]);
    expect(destroy).not.toHaveBeenCalled();
    expect(late.editedAt(A1)).toBeUndefined();
  });

  describe('of the records it dates anew by deleting others', () => {
    const K1 = fakeId('500', 1);
    const wanted = new Map([
      ['Case', [K1]],
      ['Account', [A1, A2, A3]],
    ]);

    it('leaves the one someone edited before, whoever the target names once the delete dated it', async () => {
      const { stamps, late, send, sent } = deleting({
        wanted,
        describe: async () => ({
          fields: [{ name: 'AccountId', type: 'reference', referenceTo: ['Account'] }],
        }),
      });
      stamps.set(A1, { date: LATER, by: COLLEAGUE });
      await send('Case', [K1]);
      for (const id of [A1, A2]) stamps.set(id, { date: LATER, by: SESSION_USER });

      await send('Account', [A1, A2, A3]);

      expect(sent()).toEqual([[K1], [A2, A3]]);
      expect(late.editedAt(A1)).toBe(at(LATER));
    });

    it('sends nothing of a call where they could not be read, whatever changed of its own', async () => {
      const query = vi.fn(async () => Promise.reject(new Error('REQUEST_LIMIT_EXCEEDED')));
      const { send, destroy } = deleting({ query, wanted });

      const [answer] = await send('Case', [K1]);

      expect(answer).toMatchObject({ success: false });
      expect(answer.errors?.[0]?.message).toContain('(REQUEST_LIMIT_EXCEEDED)');
      expect(destroy).not.toHaveBeenCalled();
    });

    it('asks nothing of those deleted already', async () => {
      const { query, send } = deleting({ wanted });
      await send('Account', [A1, A2, A3]);
      query.mockClear();

      await send('Case', [K1]);

      expect(query).not.toHaveBeenCalled();
    });
  });

  it('gives the answers of a call that answered of fewer records in the order asked for', async () => {
    const { stamps, late } = deleting();
    stamps.set(A1, { date: LATER, by: COLLEAGUE });

    const send = late.over(async () => [DONE]);

    expect(await send('Account', [A1, A2, A3])).toEqual([LEFT, DONE]);
  });

  it('takes a date the session’s user left after a call that failed for what that call did', async () => {
    const { stamps, late, destroy, sent } = deleting();
    const failing = late.over(async () => Promise.reject(new Error('socket hang up')));
    await expect(failing('Account', [A1])).rejects.toThrow('socket hang up');
    stamps.set(A2, { date: LATER, by: SESSION_USER });

    await late.over(destroy)('Account', [A2]);

    expect(sent()).toEqual([[A2]]);
  });
});
