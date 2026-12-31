import { describe, expect, it, vi } from 'vitest';
import { earlierCloneCopies, type CloneAgain, type KeptClone } from './earlierClones.js';

const accountOf = (n: number): string => `001000000000${String(n).padStart(3, '0')}AAA`;
const copyOf = (n: number): string => `001000000009${String(n).padStart(3, '0')}AAA`;
const CONTACT = '003000000000001AAA';
const CONTACT_COPY = '003000000009001AAA';

/** A clone that copied accounts 1 and 2 and a contact, none taken back. */
const kept = (over: Partial<KeptClone> = {}): KeptClone => ({
  startedAt: '2026-12-01T10:00:00.000Z',
  left: [
    { objectApiName: 'Account', ids: [copyOf(1), copyOf(2)] },
    { objectApiName: 'Contact', ids: [CONTACT_COPY] },
  ],
  tables: [
    {
      [accountOf(1)]: copyOf(1),
      [accountOf(2)]: copyOf(2),
      [CONTACT]: CONTACT_COPY,
    },
  ],
  ...over,
});

const rowsOf = (objectApiName: string, ...ids: string[]) => ({
  objectApiName,
  rows: ids.map((Id) => ({ Id })),
});

const again = (over: Partial<CloneAgain> & Pick<CloneAgain, 'objects'>): CloneAgain => ({
  asked: (name) => name === 'Account',
  ...over,
});

/** A target that holds every record it is asked for. */
const all = vi.fn(async (_object: string, ids: readonly string[]) => ids.length);

describe('earlierCloneCopies', () => {
  it('counts the records the clone inserts again, not those of the same object it did not copy', async () => {
    const found = await earlierCloneCopies(
      [kept()],
      again({ objects: [rowsOf('Account', accountOf(2), accountOf(3))] }),
      all,
    );

    expect(found).toEqual({
      startedAt: '2026-12-01T10:00:00.000Z',
      objects: [{ objectApiName: 'Account', count: 1 }],
      asked: true,
    });
  });

  it('finds nothing in a clone of other records between the same orgs', async () => {
    expect(
      await earlierCloneCopies(
        [kept()],
        again({ objects: [rowsOf('Account', accountOf(3))] }),
        all,
      ),
    ).toBeUndefined();
  });

  it('is not asked when only a record that comes with those asked for goes in again', async () => {
    expect(
      await earlierCloneCopies(
        [kept()],
        again({ objects: [rowsOf('Account', accountOf(3)), rowsOf('Contact', CONTACT)] }),
        all,
      ),
    ).toMatchObject({ asked: false, objects: [{ objectApiName: 'Contact', count: 1 }] });
  });

  it('counts what each part of the clone left, an object two parts wrote counted once', async () => {
    const inParts = kept({
      left: [
        { objectApiName: 'Contact', ids: [CONTACT_COPY] },
        { objectApiName: 'Account', ids: [copyOf(2)] },
        { objectApiName: 'Account', ids: [copyOf(1)] },
      ],
      // The part that went on was handed what the one before it had written.
      tables: [
        { [accountOf(1)]: copyOf(1), [accountOf(2)]: copyOf(2), [CONTACT]: CONTACT_COPY },
        { [accountOf(1)]: copyOf(1) },
      ],
    });

    expect(
      await earlierCloneCopies(
        [inParts],
        again({
          objects: [
            rowsOf('Account', accountOf(1), accountOf(2), accountOf(3)),
            rowsOf('Contact', CONTACT),
          ],
        }),
        all,
      ),
    ).toMatchObject({
      asked: true,
      objects: [
        { objectApiName: 'Account', count: 2 },
        { objectApiName: 'Contact', count: 1 },
      ],
    });
  });

  it('is asked for the clone that copied the records asked for, whatever a later one shares with it', async () => {
    const ofAnother = kept({
      startedAt: '2026-12-05T10:00:00.000Z',
      left: [{ objectApiName: 'Contact', ids: [CONTACT_COPY] }],
      tables: [{ [CONTACT]: CONTACT_COPY }],
    });
    const objects = [rowsOf('Account', accountOf(1)), rowsOf('Contact', CONTACT)];

    expect(await earlierCloneCopies([ofAnother, kept()], again({ objects }), all)).toMatchObject({
      startedAt: '2026-12-05T10:00:00.000Z',
      asked: true,
      olderRuns: [{ startedAt: '2026-12-01T10:00:00.000Z' }],
    });
  });

  it('leaves out what a removal took of it', async () => {
    const takenBack = kept({ left: [{ objectApiName: 'Account', ids: [copyOf(2)] }] });

    expect(
      await earlierCloneCopies(
        [takenBack],
        again({ objects: [rowsOf('Account', accountOf(1)), rowsOf('Contact', CONTACT)] }),
        all,
      ),
    ).toBeUndefined();
  });

  it('leaves out the objects whose records the clone matches by an external id: it makes none of them again', async () => {
    expect(
      await earlierCloneCopies(
        [kept()],
        again({
          objects: [rowsOf('Account', accountOf(1))],
          matched: (name) => name === 'Account',
        }),
        all,
      ),
    ).toBeUndefined();
  });

  it('counts every copy of an object read page by page, unless each run read it under a filter of its own', async () => {
    const objects = [{ objectApiName: 'Account', rows: [], counted: { rows: 2 } }];
    const under = (then: string | undefined, now: string | undefined) =>
      earlierCloneCopies(
        [kept(then === undefined ? {} : { filters: { Account: then } })],
        again({ objects, ...(now === undefined ? {} : { filters: { Account: now } }) }),
        all,
      );

    const both = { objects: [{ objectApiName: 'Account', count: 2 }] };
    expect(await under(undefined, undefined)).toMatchObject(both);
    expect(await under("Name = 'a'", "Name = 'a'")).toMatchObject(both);
    // One of the two read the whole table: what the other read is in it.
    expect(await under(undefined, "Name = 'a'")).toMatchObject(both);
    expect(await under("Name = 'a'", "Name = 'b'")).toBeUndefined();
  });
});
