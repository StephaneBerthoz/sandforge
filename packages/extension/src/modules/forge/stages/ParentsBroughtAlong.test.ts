import { describe, expect, it } from 'vitest';
import { LEFT_ALONE_NAMED, ParentsBroughtAlong } from './ParentsBroughtAlong.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const PARTNER = id('003', 1);
const ACCOUNT = id('001', 1);
const RELATION = { Id: id('07k', 1), AccountId: ACCOUNT, ContactId: PARTNER };

/** What the target holds, by source id: created by the run unless told linked. */
const target = (created: readonly string[], linked: readonly string[] = []) => ({
  get: (sourceId: string) =>
    [...created, ...linked].includes(sourceId) ? `T${sourceId}` : undefined,
  isCreated: (sourceId: string) => created.includes(sourceId),
});

describe('the parents brought along that end alone', () => {
  it('are those a row that did not go in names, and no other row', () => {
    const brought = new ParentsBroughtAlong();
    brought.copiedOne('Contact', { Id: PARTNER, LastName: 'P' });
    expect(brought.alone(target([PARTNER]), false)).toEqual([]);

    brought.saw(RELATION, false);
    expect(brought.alone(target([PARTNER]), false)).toEqual([
      { objectApiName: 'Contact', rows: 1, ids: [`T${PARTNER}`] },
    ]);

    brought.saw({ Id: id('500', 1), ContactId: PARTNER }, true);
    expect(brought.alone(target([PARTNER]), false)).toEqual([]);
  });

  it('are told of the rows read by id as of those copied, by the ids the run asked for', () => {
    const brought = new ParentsBroughtAlong();
    brought.saw(RELATION, false);
    expect(brought.alone(target([PARTNER]), false)).toEqual([]);

    brought.readById = new Map([['Contact', new Set([PARTNER])]]);
    brought.saw({ Id: PARTNER, LastName: 'P' }, true);
    brought.saw(RELATION, false);
    expect(brought.alone(target([PARTNER]), false)).toEqual([
      { objectApiName: 'Contact', rows: 1, ids: [`T${PARTNER}`] },
    ]);
  });

  it('leave out one the target held already, one refused, and one under a record of the run', () => {
    const under = id('003', 2);
    const brought = new ParentsBroughtAlong();
    brought.copiedOne('Contact', { Id: PARTNER });
    brought.copiedOne('Contact', { Id: under, AccountId: ACCOUNT, OwnerId: id('005', 1) });
    brought.saw(RELATION, false);
    brought.saw({ ...RELATION, ContactId: under }, false);

    expect(brought.alone(target([], [PARTNER]), false)).toEqual([]);
    expect(brought.alone(target([]), false)).toEqual([]);
    expect(brought.alone(target([under, ACCOUNT]), false)).toEqual([]);
    // Its owner is no record of the clone.
    expect(brought.alone(target([under, id('005', 1)]), false)).toHaveLength(1);
  });

  it('are named by their ids in the source of a simulation, and by so many at most', () => {
    const brought = new ParentsBroughtAlong();
    const contacts = Array.from({ length: LEFT_ALONE_NAMED + 5 }, (_, n) => id('003', n + 1));
    for (const contact of contacts) {
      brought.copiedOne('Contact', { Id: contact });
      brought.saw({ ...RELATION, ContactId: contact }, false);
    }

    const [entry] = brought.alone(target(contacts), true);
    expect(entry?.rows).toBe(LEFT_ALONE_NAMED + 5);
    expect(entry?.ids).toEqual(contacts.slice(0, LEFT_ALONE_NAMED));
  });
});
