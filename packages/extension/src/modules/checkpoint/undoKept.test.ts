import { describe, expect, it, vi } from 'vitest';
import { KEPT_NAMED, KeptByAnUndo } from './undoKept.js';

const JANE = '005000000000003AAA';
const account = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;

/** An org whose records were all last changed by Jane. */
const org = (objects: Record<string, 'said' | 'unsaid'> = { Account: 'said' }) => {
  const query = vi.fn(async (soql: string) => {
    const object = /FROM (\w+)/.exec(soql)?.[1] ?? '';
    if (object === 'User') return { records: [{ Id: JANE, Name: 'Jane Doe' }] };
    if (objects[object] !== 'said') throw new Error("No such column 'LastModifiedById'");
    const ids = [...soql.matchAll(/'(\w+)'/g)].map(([, id]) => id);
    return { records: ids.map((Id) => ({ Id, LastModifiedById: JANE })) };
  });
  return { query } as unknown as Parameters<KeptByAnUndo['said']>[0] & { query: typeof query };
};

describe('KeptByAnUndo', () => {
  it('asks the org nothing when the undo kept none', async () => {
    const target = org();
    expect(await new KeptByAnUndo().said(target)).toEqual({});
    expect(target.query).not.toHaveBeenCalled();
  });

  it('names each record and who last changed it, as read before the undo dated it, else as the org says now', async () => {
    const kept = new KeptByAnUndo();
    const before = '005000000000004AAA';
    kept.changedBy('Account', account(1).slice(0, 15), before);
    kept.changedBy('Account', account(2), undefined);
    kept.kept('Account', account(1));
    kept.kept('Account', account(2));

    const target = org();
    expect(await kept.said(target)).toEqual({
      keptAsChanged: [
        {
          objectApiName: 'Account',
          count: 2,
          records: [
            { id: account(1), by: before },
            { id: account(2), by: JANE },
          ],
        },
      ],
      userNames: { [JANE]: 'Jane Doe' },
    });
    // The second one alone is read again.
    expect(target.query.mock.calls[0][0]).not.toContain(account(1));
  });

  it('names the records alone of an object that does not say who changed them, or once the undo is stopped', async () => {
    const kept = new KeptByAnUndo();
    kept.kept('EmailMessageRelation', 'r1');
    const alone = [{ objectApiName: 'EmailMessageRelation', count: 1, records: [{ id: 'r1' }] }];

    expect(await kept.said(org({}))).toEqual({ keptAsChanged: alone });
    expect(kept.unasked()).toEqual({ keptAsChanged: alone });
    expect(new KeptByAnUndo().unasked()).toEqual({});
  });

  it('names the first of many, and counts them all', async () => {
    const kept = new KeptByAnUndo();
    for (let n = 1; n <= KEPT_NAMED + 7; n++) kept.kept('Account', account(n));
    const [object] = (await kept.said(org())).keptAsChanged ?? [];
    expect(object.count).toBe(KEPT_NAMED + 7);
    expect(object.records).toHaveLength(KEPT_NAMED);
  });
});
