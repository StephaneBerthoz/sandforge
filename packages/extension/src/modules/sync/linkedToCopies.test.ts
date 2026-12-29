import { describe, expect, it, vi } from 'vitest';
import type { SyncRunKept } from './SyncRunCreations.js';
import { EarlierCopies, copiesHoldingValues } from './linkedToCopies.js';

const fakeId = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;

/** A run that created accounts in an org, as its file says it. */
function run(over: Partial<SyncRunKept> & Pick<SyncRunKept, 'startedAt'>, ids: number[]) {
  return {
    runId: over.startedAt,
    configId: 'any',
    configName: 'Any',
    sourceOrgId: 'SRC',
    targetOrgId: 'TGT',
    created: [{ objectApiName: 'Account', ids: ids.map(fakeId) }],
    ...over,
  } as SyncRunKept;
}

const FIRST = '2026-10-14T08:00:00.000Z';
const SECOND = '2026-10-20T08:00:00.000Z';

function runsOf(...kept: SyncRunKept[]) {
  return { list: vi.fn(async () => kept), target: { targetOrgId: 'TGT' } };
}

describe('EarlierCopies', () => {
  it('counts the records linked to the copies of earlier runs by the run that made them, oldest first', async () => {
    const runs = runsOf(
      run({ startedAt: SECOND }, [3]),
      run({ startedAt: FIRST }, [1, 2]),
      run({ startedAt: '2026-10-15T08:00:00.000Z', targetOrgId: 'OTHER' }, [4]),
    );

    const copies = new EarlierCopies(runs);

    // The third by its fifteen characters, the fourth in another org, the
    // fifth created by no run.
    await expect(
      copies.of([fakeId(1), fakeId(1), fakeId(2), fakeId(3).slice(0, 15), fakeId(4), fakeId(5)]),
    ).resolves.toEqual([
      { records: 3, runAt: FIRST },
      { records: 1, runAt: SECOND },
    ]);
    await copies.of([fakeId(1)]);
    expect(runs.list).toHaveBeenCalledTimes(1);
  });

  it('leaves out what the run itself created, and reads no file for a run that linked nothing', async () => {
    const runs = runsOf(run({ startedAt: FIRST }, [1, 2]));
    const copies = new EarlierCopies(runs);

    await expect(copies.of([])).resolves.toEqual([]);
    expect(runs.list).not.toHaveBeenCalled();

    copies.created([fakeId(1)]);
    await expect(copies.of([fakeId(1), fakeId(2)])).resolves.toEqual([
      { records: 1, runAt: FIRST },
    ]);
  });

  it('names no copy when the files of the runs cannot be read, or nothing keeps them', async () => {
    const unread = {
      list: async () => {
        throw new Error('EACCES');
      },
      target: { targetOrgId: 'TGT' },
    };

    await expect(new EarlierCopies(unread).of([fakeId(1)])).resolves.toEqual([]);
    await expect(new EarlierCopies(undefined).of([fakeId(1)])).resolves.toEqual([]);
  });

  it('tells, of the records a gate counts linked, those linked to a copy, never more than it counts', async () => {
    const source = (n: number): string => fakeId(100 + n);
    const copies = new EarlierCopies(runsOf(run({ startedAt: FIRST }, [1, 2])), {
      links: new Map([1, 2, 3].map((n) => [source(n).slice(0, 15), fakeId(n)])),
      linked: new Set([1, 2, 3].map((n) => source(n).slice(0, 15))),
    });
    const left = new Map([['Account', new Set([1, 2, 3].map(source))]]);

    await expect(copies.said({ alreadyLinked: 3 }, left)).resolves.toEqual({
      alreadyLinked: 3,
      alreadyLinkedToCopies: [{ records: 2, runAt: FIRST }],
    });
    await expect(copies.said({ alreadyLinked: 1 }, left)).resolves.toEqual({
      alreadyLinked: 1,
      alreadyLinkedToCopies: [{ records: 1, runAt: FIRST }],
    });
    await expect(copies.said({ total: 4 } as object, left)).resolves.toEqual({ total: 4 });
  });
});

describe('copiesHoldingValues', () => {
  const asked = {
    objectApiName: 'Account',
    rows: [
      { Name: 'a', Code__c: 'ACME' },
      { Name: 'b', Code__c: "O'Neil" },
      { Name: 'c', Ref__c: 7 },
    ],
    heldByField: new Map([
      [
        'Code__c',
        new Map([
          ['acme', 1],
          ["o'neil", 1],
        ]),
      ],
      ['Ref__c', new Map([['7', 1]])],
    ]),
    caseSensitive: new Set<string>(),
  };

  it('says how many of the rows a run links go to a copy an earlier run made, and when it ran', async () => {
    const query = vi.fn(async (soql: string) =>
      soql.includes('Code__c')
        ? [
            { Id: fakeId(1), Code__c: 'Acme' },
            { Id: fakeId(9), Code__c: "O'Neil" },
          ]
        : [{ Id: fakeId(2), Ref__c: 7 }],
    );

    const notes = await copiesHoldingValues({
      ...asked,
      query,
      earlier: new EarlierCopies(runsOf(run({ startedAt: FIRST }, [1, 2]))),
    });

    expect(notes).toEqual([
      `Of the 3 record(s) the run links, 2 would be linked to a copy the run of ${FIRST} made: ` +
        'removing that run deletes it.',
    ]);
    expect(query.mock.calls.map(([soql]) => soql)).toEqual([
      "SELECT Id, Code__c FROM Account WHERE Code__c IN ('ACME', 'O\\'Neil')",
      'SELECT Id, Ref__c FROM Account WHERE Ref__c IN (7)',
    ]);
  });

  it('says none when the target refuses the read, or no run made what it holds', async () => {
    const earlier = new EarlierCopies(runsOf(run({ startedAt: FIRST }, [1])));
    const refused = async () => {
      throw new Error('INVALID_FIELD');
    };

    await expect(copiesHoldingValues({ ...asked, query: refused, earlier })).resolves.toEqual([]);
    await expect(
      copiesHoldingValues({
        ...asked,
        query: async () => [{ Id: fakeId(9), Code__c: 'Acme' }],
        earlier,
      }),
    ).resolves.toEqual([]);
  });
});
