import { describe, expect, it, vi } from 'vitest';
import type { UndoKeptAs } from './rewindJournal.js';
import { KEPT_NAMED, KeptByAnUndo } from './undoKept.js';

const ADA = '005000000000001AAA';
const JANE = '005000000000003AAA';
const BOB = '005000000000004AAA';
const account = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;
const at = (minute: number): number => Date.UTC(2026, 9, 22, 14, minute);

/** The records of an undo Ada runs of a rewind she ran, after the undos `before`. */
const keptByAda = (before: Array<{ keptAs?: UndoKeptAs }> = []): KeptByAnUndo =>
  new KeptByAnUndo({ rewind: [ADA], own: [ADA], before });

/** What `kept` says of its accounts, by id. */
const authors = (kept: KeptByAnUndo): Record<string, string | undefined> =>
  Object.fromEntries((kept.said()?.[0].records ?? []).map(({ id, by }) => [id, by]));

describe('KeptByAnUndo', () => {
  it('says nothing, and asks the org nothing, when the undo kept none', async () => {
    const kept = keptByAda();
    kept.settle();
    const query = vi.fn();
    expect(kept.any).toBe(false);
    expect(kept.said()).toBeUndefined();
    expect(await kept.userNames({ query })).toBeUndefined();
    expect(kept.forTheNext(undefined)).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });

  it('names each record and who last changed it, as read before the undo wrote rather than after', async () => {
    const kept = keptByAda();
    kept.changedBy(account(1).slice(0, 15), { by: JANE, at: at(1) });
    kept.kept('Account', account(1), { by: ADA, at: at(10) }, true);
    kept.kept('Account', account(2), { by: BOB, at: at(2) }, true);
    kept.settle(at(9));

    expect(kept.said()).toEqual([
      {
        objectApiName: 'Account',
        count: 2,
        records: [
          { id: account(1), by: JANE },
          { id: account(2), by: BOB },
        ],
      },
    ]);
    const query = vi.fn(async () => ({ records: [{ Id: JANE, Name: 'Jane Doe' }] }));
    expect(await kept.userNames({ query } as never)).toEqual({ [JANE]: 'Jane Doe' });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('names its own user for what they changed before it began, and nobody for what it may have dated itself', () => {
    const read = (began?: number): Record<string, string | undefined> => {
      const kept = keptByAda();
      kept.kept('Account', account(1), { by: ADA, at: at(5) }, true);
      kept.kept('Account', account(2), { by: ADA, at: at(10) }, true);
      kept.kept('Account', account(3), { by: ADA, at: Number.NaN }, true);
      // Read before its first write, a date is none of its own.
      kept.kept('Account', account(4), { by: ADA, at: at(10) });
      kept.settle(began);
      return authors(kept);
    };
    expect(read(at(9))).toEqual({
      [account(1)]: ADA,
      [account(2)]: undefined,
      [account(3)]: undefined,
      [account(4)]: ADA,
    });
    // Stopped before it read the org's clock.
    expect(read()).toMatchObject({ [account(1)]: undefined, [account(4)]: ADA });
  });

  it('names who the undo before says changed a record its user dated since, until someone changes it again', () => {
    const first = keptByAda();
    first.changedBy(account(1), { by: JANE, at: at(1) });
    for (const n of [1, 2, 3]) {
      first.kept('Account', account(n), { by: n === 1 ? ADA : JANE, at: at(10) }, true);
    }
    first.settle(at(9));
    const keptAs = first.forTheNext(at(11));
    expect(keptAs).toEqual({
      until: '2026-10-22T14:11:00.000Z',
      as: [ADA.slice(0, 15)],
      by: { [JANE]: [account(1), account(2), account(3)] },
    });

    // Run by someone else, the next one still knows the first one's dates.
    const next = new KeptByAnUndo({ rewind: [ADA], own: [BOB], before: [{}, { keptAs }] });
    next.kept('Account', account(1), { by: ADA, at: at(10) });
    next.kept('Account', account(2), { by: ADA, at: at(12) });
    next.kept('Account', account(3), { by: BOB, at: at(12) });
    next.kept('Account', account(4), { by: ADA, at: at(10) });
    next.settle(at(20));
    expect(authors(next)).toEqual({
      [account(1)]: JANE,
      [account(2)]: ADA,
      [account(3)]: BOB,
      [account(4)]: undefined,
    });
  });

  it('names nobody of what the users of a rewind undone by an earlier version, or a stopped undo, last changed', () => {
    for (const before of [{}, { keptAs: { as: [ADA], by: { [JANE]: [account(1)] } } }]) {
      const kept = keptByAda([before]);
      kept.kept('Account', account(1), { by: ADA, at: at(10) });
      kept.kept('Account', account(2), { by: ADA, at: at(10) });
      kept.kept('Account', account(3), { by: BOB, at: at(10) });
      kept.settle(at(20));
      expect(authors(kept)).toEqual({
        [account(1)]: 'keptAs' in before ? JANE : undefined,
        [account(2)]: undefined,
        [account(3)]: BOB,
      });
    }
  });

  it('names and counts once a record it was to give its values back and to delete', () => {
    const kept = new KeptByAnUndo({ rewind: [ADA], before: [] });

    kept.kept('Account', account(1), { by: BOB, at: at(2) }, true);
    kept.kept('Account', account(1), { by: BOB, at: at(2) });
    kept.kept('Account', account(2), { by: BOB, at: at(3) });

    expect(kept.said()).toEqual([
      {
        objectApiName: 'Account',
        count: 2,
        records: [
          { id: account(1), by: BOB },
          { id: account(2), by: BOB },
        ],
      },
    ]);
  });

  it('names the records alone of an object that does not say who changed them', () => {
    const kept = keptByAda();
    kept.changedBy(account(1), { at: at(1) });
    kept.kept('Account', account(1), { by: ADA, at: at(10) }, true);
    kept.kept('Account', account(2), { at: at(1) });
    kept.settle(at(9));
    expect(authors(kept)).toEqual({ [account(1)]: undefined, [account(2)]: undefined });
  });

  it('names the first fifty of many with who changed each, in whatever order it was told, and counts them all', () => {
    const kept = keptByAda();
    const many = KEPT_NAMED * 4;
    for (let n = many; n > 0; n--) kept.changedBy(account(n), { by: JANE, at: at(1) });
    for (let n = 1; n <= many; n++) kept.kept('Account', account(n), { by: ADA, at: at(10) }, true);
    kept.settle(at(9));
    const [object] = kept.said() ?? [];
    expect(object.count).toBe(many);
    expect(object.records).toEqual(
      Array.from({ length: KEPT_NAMED }, (_, n) => ({ id: account(n + 1), by: JANE })),
    );
  });
});
