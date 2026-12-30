import { describe, expect, it } from 'vitest';

import type { EmptyJournalLine } from './emptyJournal.js';
import {
  changedWhileStopped,
  changedWhileStoppedRefusal,
  changesNotRead,
  type ChangedWhileStopped,
} from './changedWhileStopped.js';

const ME = '005000000000001AAA';
const PLATFORM = '005000000000009AAA';
const ADA = '005000000000002AAA';
const BEN = '005000000000003AAA';

/** The journal of an emptying of accounts that read the org at ten, its lines after its head. */
function journalOf(
  lines: ReadonlyArray<Partial<EmptyJournalLine>>,
): Parameters<typeof changedWhileStopped>[1] {
  return {
    head: {
      readAt: '2027-01-10T10:00:00.000Z',
      passes: [{ objectApiName: 'Account' }],
      along: ['Contact', 'Account'],
    },
    lines: async function* () {
      yield* lines;
    },
  } as unknown as Parameters<typeof changedWhileStopped>[1];
}

/** An org that answers `rows` for accounts, refuses contacts, and keeps what it was asked. */
function orgOf(rows: unknown[]) {
  const asked: string[] = [];
  return {
    asked,
    query: async (soql: string) => {
      asked.push(soql);
      if (soql.includes('FROM Contact')) throw new Error('INVALID_TYPE: Contact');
      return { records: rows };
    },
  };
}

const LINES = [
  { kind: 'attempt', at: '2027-01-10T10:01:00.000Z', resumed: false },
  {
    kind: 'settled',
    objectApiName: 'Account',
    deleted: [],
    gone: [],
    call: { at: '2027-01-10T10:02:00.000Z' },
  },
  { kind: 'settled', objectApiName: 'Account', deleted: [], gone: [], call: { settled: true } },
] as ReadonlyArray<Partial<EmptyJournalLine>>;

describe('changedWhileStopped', () => {
  it('looks back to the read the run was confirmed on, and counts its own user from a minute after its last call', async () => {
    const org = orgOf([
      { LastModifiedById: ME, LastModifiedDate: '2027-01-11T08:00:00.000+0000' },
      { LastModifiedById: ADA, LastModifiedDate: '2027-01-11T09:00:00.000+0000' },
    ]);

    const found = await changedWhileStopped(
      org,
      journalOf(LINES),
      // The org's clock is five minutes ahead of this machine's.
      { at: '2027-01-12T10:05:00.000Z', now: new Date('2027-01-12T10:00:00.000Z') },
      [ME, PLATFORM],
    );

    expect(org.asked).toEqual([
      'SELECT LastModifiedById, LastModifiedDate FROM Account WHERE LastModifiedDate >= ' +
        "2027-01-10T10:00:00.000Z AND (LastModifiedById NOT IN ('005000000000001', " +
        "'005000000000009') OR (LastModifiedById = '005000000000001' AND LastModifiedDate >= " +
        '2027-01-10T10:08:00.000Z)) LIMIT 2000',
      expect.stringContaining('FROM Contact'),
    ]);
    expect(found).toMatchObject({
      people: [ME, ADA],
      own: true,
      since: '2027-01-10T10:00:00.000Z',
      unread: ['Contact: INVALID_TYPE: Contact'],
    });
  });

  it('looks back an hour at least, and asks nothing of its own user when its journal says no moment', async () => {
    const org = orgOf([]);
    const found = await changedWhileStopped(
      org,
      journalOf([]),
      { at: '2027-01-10T10:20:00.000Z', now: new Date('2027-01-10T10:20:00.000Z') },
      [ME],
    );
    expect(found).toMatchObject({ since: '2027-01-10T09:20:00.000Z', people: [], own: false });
    expect(org.asked[0]).toContain("AND LastModifiedById NOT IN ('005000000000001') LIMIT");
  });
});

describe('changedWhileStoppedRefusal', () => {
  const found = (
    people: string[],
    more: Partial<ChangedWhileStopped> = {},
  ): ChangedWhileStopped => ({
    people,
    who: people.map((userId) => ({
      userId,
      records: 1,
      lastChangedAt: '2027-01-11T08:00:00.000Z',
    })),
    unread: [],
    since: '2027-01-10T10:00:00.000Z',
    own: false,
    ...more,
  });

  it('says nothing of nobody, nor of work accepted to go', () => {
    expect(changedWhileStoppedRefusal('dev', found([]), { hard: false })).toBeUndefined();
    expect(
      changedWhileStoppedRefusal('dev', found([ADA]), { hard: false, accepted: true }),
    ).toBeUndefined();
  });

  it('says how many, since when, and the ways out', () => {
    expect(changedWhileStoppedRefusal('dev', found([ADA]), { hard: false })).toEqual({
      code: 'PEOPLE_ACTIVE',
      message:
        '1 person changed records of these objects in dev since 2027-01-10T10:00:00.000Z. The ' +
        'last change was at 2027-01-11T08:00:00.000Z. Taking the emptying up would delete that ' +
        'work. Look at what was changed, then add --accept-people-active, which lets it be lost, ' +
        'to take the emptying up all the same, or undo it and simulate again. Nothing was deleted.',
    });
  });

  it('offers no undo of a run that deletes for good, names its own user among them, and no flag on the page', () => {
    const refusal = changedWhileStoppedRefusal(
      'dev',
      found([ME, ADA, BEN], { own: true, atLeast: true }),
      { hard: true, voice: 'page' },
    );
    expect(refusal?.message).toMatch(/^At least 3 people changed records/);
    expect(refusal?.message).toContain('The user SandForge deletes as made some of these changes.');
    expect(refusal?.message).toContain('delete that work for good');
    expect(refusal?.message).toContain('tick the box that lets it be lost');
    expect(refusal?.message).not.toMatch(/undo|--accept/);
  });
});

describe('changesNotRead', () => {
  it('names the objects it could not read, and says nothing when it read them all', () => {
    expect(changesNotRead({ unread: [] })).toEqual([]);
    expect(changesNotRead({ unread: ['Case: refused'] })).toEqual([
      expect.stringContaining('could not be read'),
    ]);
  });
});
