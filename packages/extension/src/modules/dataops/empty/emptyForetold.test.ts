import { describe, expect, it } from 'vitest';
import type { DataOpsEmptyPreview } from '@sandforge/shared';
import { emptyStaysOf, foretoldEmptyStatus, sentNothing } from './emptyForetold.js';

type Read = Pick<DataOpsEmptyPreview, 'passes' | 'blockers' | 'refusals' | 'total'>;

const pass = (
  objectApiName: string,
  records: number,
  blocked?: number,
): Read['passes'][number] => ({
  objectApiName,
  records: { records },
  sent: { records },
  ...(blocked !== undefined ? { blocked: { records: blocked } } : {}),
});

const read = (over: Partial<Read> = {}): Read => ({
  passes: [pass('Account', 5)],
  blockers: [],
  refusals: [],
  total: { records: 5, objects: 1, uncounted: [] },
  ...over,
});

const byCase = (records: DataOpsEmptyPreview['blockers'][number]['records'], keeps?: number) => ({
  objectApiName: 'Case',
  field: 'AccountId',
  parent: 'Account',
  records,
  ...(keeps !== undefined ? { keeps: { records: keeps } } : {}),
});

describe('what an emptying would leave, by its dry run', () => {
  it('is nothing, a success, when nothing keeps what it sends: a blocker counted at none, the book kept', () => {
    const kept = read({
      blockers: [byCase({ records: 0 })],
      refusals: [
        { code: 'standardPriceBook', objectApiName: 'Pricebook2', records: { records: 1 } },
        { code: 'activatedOrder', objectApiName: 'Order', records: { records: 2 } },
        { code: 'personAccountContact', objectApiName: 'Contact', records: { records: 3 } },
      ],
    });

    expect(emptyStaysOf(kept)).toEqual([]);
    expect(foretoldEmptyStatus(kept)).toBe('success');
  });

  it('is what a record not emptied keeps, partial, or a failure when it keeps them all', () => {
    const some = read({
      passes: [pass('Account', 5, 2)],
      blockers: [byCase({ records: 3 }, 2)],
      total: { records: 3, objects: 1, uncounted: [] },
    });
    expect(emptyStaysOf(some)).toEqual([
      { objectApiName: 'Account', records: { records: 2 }, why: 'keptBy', by: ['Case.AccountId'] },
    ]);
    expect(foretoldEmptyStatus(some)).toBe('partial');

    const every = { ...some, total: { records: 0, objects: 0, uncounted: [] } };
    expect(foretoldEmptyStatus(every)).toBe('failure');
    // What the org would not count may go: a failure is not known.
    expect(
      foretoldEmptyStatus({ ...every, total: { records: 0, objects: 0, uncounted: ['Case'] } }),
    ).toBe('partial');
  });

  it('takes a blocker the org would not count, or one of a record going along, for one that keeps some', () => {
    const unread = read({ blockers: [byCase({ unread: 'the org answered nothing' })] });

    expect(emptyStaysOf(unread)).toEqual([
      { objectApiName: 'Account', why: 'keptBy', by: ['Case.AccountId'] },
    ]);
    expect(foretoldEmptyStatus(unread)).toBe('partial');
  });

  it('is an order left activated, and the direct relations no contact goes with', () => {
    const relations = read({
      passes: [pass('AccountContactRelation', 5)],
      refusals: [
        {
          code: 'directContactRelation',
          objectApiName: 'AccountContactRelation',
          records: { records: 5 },
        },
      ],
      total: { records: 0, objects: 0, uncounted: [] },
    });
    expect(emptyStaysOf(relations)).toEqual([
      { objectApiName: 'AccountContactRelation', records: { records: 5 }, why: 'direct' },
    ]);
    // Left out of what goes, they are all it is asked for: nothing would be deleted.
    expect(foretoldEmptyStatus(relations)).toBe('failure');
    expect(
      foretoldEmptyStatus({ ...relations, total: { records: 1, objects: 1, uncounted: [] } }),
    ).toBe('partial');
    // A run of it sends nothing, and says what does delete them.
    expect(sentNothing(relations, new Date('2026-01-02T03:04:05.000Z'))).toMatchObject({
      status: 'failure',
      totals: { deleted: 0, refused: 5 },
      notes: [
        'Nothing was sent: Salesforce deletes a direct relation of a contact to its account only ' +
          'with the contact, and these contacts stay. Empty Contact too to delete them.',
      ],
    });
    // At most: they go with the contacts that go along.
    const along = read({
      refusals: [
        {
          code: 'directContactRelation',
          objectApiName: 'AccountContactRelation',
          records: { records: 5, atMost: true },
        },
      ],
    });
    expect(foretoldEmptyStatus(along)).toBe('success');
    const activated = read({
      refusals: [{ code: 'activatedOrderLeft', objectApiName: 'Order', records: { records: 1 } }],
    });
    expect(foretoldEmptyStatus(activated)).toBe('partial');
  });

  it('ends a run that sends nothing a success only when nothing it is asked for stays', () => {
    const at = new Date('2026-01-02T03:04:05.000Z');
    expect(sentNothing(read({}), at)).toMatchObject({
      runId: '',
      status: 'success',
      passes: [],
      notes: ['The org holds nothing the simulation would delete any more: nothing was sent.'],
    });

    const kept = read({
      passes: [pass('Account', 2, 2)],
      blockers: [byCase({ records: 3 }, 2)],
      total: { records: 0, objects: 0, uncounted: [] },
    });
    expect(sentNothing(kept, at)).toMatchObject({
      status: 'failure',
      passes: [
        { objectApiName: 'Account', deleted: 0, refused: 2, reasons: ['kept by Case.AccountId'] },
      ],
      totals: { deleted: 0, refused: 2 },
      undo: { offered: false, why: 'nothingDeleted' },
      startedAt: at.toISOString(),
    });
    expect(sentNothing(kept, at).notes).toEqual([
      'Nothing was sent: the org would refuse the delete of every record this emptying is asked ' +
        'for, and they stay. Empty what keeps them first, or in the same run.',
    ]);
  });
});
