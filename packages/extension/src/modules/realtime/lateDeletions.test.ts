import { describe, expect, it, vi } from 'vitest';
import { inEnglish } from '../../core/common/say.js';
import { fakeId } from '../../test/sampleSource.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import { WriteCancelledError } from '../sync/WriteCancelledError.js';
import { LateDeletions, type LateDeletionsDeps } from './lateDeletions.js';

const [A1, A2, A3] = [fakeId('001', 1), fakeId('001', 2), fakeId('001', 3)];
const SESSION_USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';
const READ = '2026-10-13T09:00:00.000+0000';
const LATER = '2026-10-13T09:00:04.000+0000';
const at = (date: string): number => Date.parse(date);
const DONE: OperationOutcome = { success: true, errors: [] };
const LEFT: OperationOutcome = { success: false, errors: [] };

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
  const write = vi.fn(async (_objectApiName: string, ids: readonly string[]) => ({
    outcomes: ids.map(() => DONE),
    notes: ['said'],
  }));
  const sent = (): string[][] => write.mock.calls.map(([, ids]) => [...ids]);
  return { stamps, query, late, write, sent, send: late.over(write) };
}

describe('LateDeletions', () => {
  it('leaves out of a delete the record someone edited since it was read, and answers for each in order', async () => {
    const { stamps, late, send, sent } = deleting();
    stamps.set(A2, { date: LATER, by: COLLEAGUE });

    expect(await send('Account', [A1, A2, A3])).toEqual({
      outcomes: [DONE, LEFT, DONE],
      notes: ['said'],
    });
    expect(sent()).toEqual([[A1, A3]]);
    expect([A1, A2, A3].map((id) => late.editedAt(id))).toEqual([undefined, at(LATER), undefined]);
  });

  it('sends no call for records that were all edited, and asks no more of them', async () => {
    const { stamps, query, send, write } = deleting();
    stamps.set(A1, { date: LATER, by: COLLEAGUE });

    expect(await send('Account', [A1])).toEqual({ outcomes: [LEFT], notes: [] });
    expect(await send('Account', [A1])).toEqual({ outcomes: [LEFT], notes: [] });

    expect(write).not.toHaveBeenCalled();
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

  it('deletes a record the session itself wrote since, and none someone else edited in that second', async () => {
    const { stamps, send, sent } = deleting({ wrote: (_id, date) => date === at(LATER) });
    stamps.set(A1, { date: LATER, by: SESSION_USER });
    // Someone else, in the second of the session's write.
    stamps.set(A2, { date: LATER, by: COLLEAGUE });

    await send('Account', [A1, A2]);

    expect(sent()).toEqual([[A1]]);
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

    expect((await send('Account', [A1, A2])).outcomes).toEqual([LEFT, DONE]);
    expect(sent()).toEqual([[A2]]);
  });

  it('deletes nothing it could not read again, and says why', async () => {
    const query = vi.fn(async () => Promise.reject(new Error('REQUEST_LIMIT_EXCEEDED')));
    const { late, send, write } = deleting({ query });

    expect(await send('Account', [A1])).toEqual({
      outcomes: [
        {
          success: false,
          errors: [
            'The record was not deleted: the target would not say whether someone had edited it ' +
              'since it was read (REQUEST_LIMIT_EXCEEDED). Delete it in the target yourself if it ' +
              'is to go.',
          ],
        },
      ],
      notes: [],
    });
    expect(write).not.toHaveBeenCalled();
    expect(late.editedAt(A1)).toBeUndefined();
  });

  it('gives the answers of a delete cut short in the order asked for', async () => {
    const { stamps, late } = deleting();
    stamps.set(A1, { date: LATER, by: COLLEAGUE });
    const send = late.over(async (objectApiName) => {
      throw new WriteCancelledError(objectApiName, [DONE], ['said']);
    });

    const cut = await send('Account', [A1, A2, A3]).catch((err: unknown) => err);

    expect(cut).toBeInstanceOf(WriteCancelledError);
    expect((cut as WriteCancelledError).written).toEqual([LEFT, DONE]);
    expect((cut as WriteCancelledError).notes).toEqual(['said']);
  });
});
