/**
 * Two runs into one org, tied by what the later made under the earlier's
 * records or by a lookup between theirs, taken back one after the other: what
 * the first removal dates anew of the other run's records is no change since
 * that run, and what a person changes of them, before or after it, still is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_ORG_USER, type MemoryChild } from '../../test/memoryRemovalOrg';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg';
import { noteRunBegun, noteRunWritten } from '../audit/auditTrail';
import type { SyncRunKept, SyncRunRemovalState } from '../sync/SyncRunCreations';
import { removeSyncRun } from '../sync/SyncRunRemoval';
import { removeRunRecords, type RemovalOrg } from './ForgeRunRemoval';
import { datedWrites } from './cloneDates';
import { datesIn, type MovedDates } from './movedDates';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ORG = '00D000000000001AAA';
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const COLLEAGUE = fakeId('005', 77);

const ACCOUNT = fakeId('001', 1);
const CONTACT = fakeId('003', 1);
const SECOND_CONTACT = fakeId('003', 2);
const OPPORTUNITY = fakeId('006', 1);
const ROLE = fakeId('00K', 1);
const LINE = fakeId('00k', 1);
const RELATION = fakeId('07k', 1);
const FOLDER = fakeId('a01', 1);
const INVOICE = fakeId('a02', 1);
const INVOICE_LINE = fakeId('a03', 1);

const RELATIONSHIPS: Record<string, MemoryChild[]> = {
  Account: [
    { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'AccountContactRelation', field: 'AccountId', cascadeDelete: true },
  ],
  Contact: [
    { childSObject: 'Contact', field: 'ReportsToId' },
    { childSObject: 'OpportunityContactRole', field: 'ContactId', cascadeDelete: true },
    { childSObject: 'AccountContactRelation', field: 'ContactId', cascadeDelete: true },
  ],
  Opportunity: [
    { childSObject: 'OpportunityContactRole', field: 'OpportunityId', cascadeDelete: true },
    { childSObject: 'OpportunityLineItem', field: 'OpportunityId', cascadeDelete: true },
  ],
  Folder__c: [{ childSObject: 'Invoice__c', field: 'Folder__c', cascadeDelete: true }],
  Invoice__c: [{ childSObject: 'Line__c', field: 'Invoice__c', cascadeDelete: true }],
};

/** The lookups of each object, as its describe names them, a custom object's masters said so. */
const LOOKUPS: Record<string, Record<string, string>> = {
  Contact: { AccountId: 'Account', ReportsToId: 'Contact' },
  Opportunity: { AccountId: 'Account' },
  OpportunityContactRole: { OpportunityId: 'Opportunity', ContactId: 'Contact' },
  OpportunityLineItem: { OpportunityId: 'Opportunity' },
  AccountContactRelation: { AccountId: 'Account', ContactId: 'Contact' },
  Invoice__c: { Folder__c: 'Folder__c' },
  Line__c: { Invoice__c: 'Invoice__c' },
};

/** The lookups through which the org dates a record anew as one under it is deleted. */
const DATED: Record<string, string[]> = {
  OpportunityContactRole: ['OpportunityId'],
  OpportunityLineItem: ['OpportunityId'],
  Opportunity: ['AccountId'],
  AccountContactRelation: ['ContactId'],
  Line__c: ['Invoice__c'],
  Invoice__c: ['Folder__c'],
};

type Kind = 'clone' | 'sync' | 'seed' | 'load';
const ACTIONS = {
  clone: 'forge_execute',
  sync: 'sync_execute',
  seed: 'seed_execute',
  load: 'frozen_load',
} as const;

/** Records of one run: object, id and what it holds. */
type Records = ReadonlyArray<readonly [objectApiName: string, id: string, fields?: object]>;

/** When the earlier run began, in the past; the later one wrote half an hour after. */
const BEGAN = Math.floor(Date.now() / 1000) * 1000 - 50 * 60_000;
const LATER = 1_800;
const sec = (second: number): string => new Date(BEGAN + second * 1000).toISOString();

interface Run {
  id: string;
  kind: Kind;
  /** The second it began, of the earlier run's. */
  from: number;
  /** The seconds it wrote for: a minute, unless told. */
  lasted?: number;
  created: Records;
}

let org: MemoryRestoreOrg;
let kept: Map<string, SyncRunRemovalState>;

/** Write a run's records to the org, and note it as every run is noted on this machine. */
function wrote(id: string, kind: Kind, from: number, created: Records): Run {
  for (const [objectApiName, Id, fields] of created) {
    const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
    org.add(objectApiName, { Id, ...by, ...fields }, sec(from + 5));
  }
  const run = { action: ACTIONS[kind], orgId: ORG, operationId: id } as const;
  noteRunBegun(run, 0, new Date(sec(from)));
  const objects = [...new Set(created.map(([objectApiName]) => objectApiName))].map(
    (objectApiName) => ({
      objectApiName,
      created: created.filter(([object]) => object === objectApiName).length,
      updated: 0,
      deleted: 0,
      failed: 0,
    }),
  );
  noteRunWritten({ ...run, objects }, new Date(sec(from + 60)));
  return { id, kind, from, created };
}

const planOf = ({ created }: Run) => {
  const objects = [...new Set(created.map(([objectApiName]) => objectApiName))];
  return objects.map((objectApiName) => ({
    objectApiName,
    ids: created.filter(([object]) => object === objectApiName).map(([, id]) => id),
  }));
};

/** Take a run back, as its removal does, and say what is left of its records, by object. */
async function takenBack(run: Run, includeChanged = false): Promise<Record<string, number>> {
  const { id, kind, from, lasted = 60 } = run;
  const target: RemovalOrg = datesIn(ORG, id).watching(org);
  if (kind === 'clone' || kind === 'load') {
    await removeRunRecords(target, planOf(run), {
      runStartedAt: new Date(sec(from)),
      runEndedAt: new Date(sec(from + lasted)),
      includeChanged,
      sayTakenUnderKept: true,
      runUserId: MEMORY_ORG_USER,
    });
  } else {
    const file: SyncRunKept = {
      runId: id,
      configId: 'cfg-1',
      configName: 'Accounts',
      sourceOrgId: 'src-org',
      targetOrgId: ORG,
      startedAt: sec(from),
      firstWrittenAt: sec(from + 2),
      lastWriteAt: sec(from + lasted),
      lastWrittenAt: sec(from + lasted),
      end: { at: sec(from + lasted + 1), status: 'success' },
      created: planOf(run),
      ...(kept.has(id) ? { removal: kept.get(id) } : {}),
    };
    await removeSyncRun({
      run: file,
      org: target,
      includeChanged,
      runUserId: MEMORY_ORG_USER,
      store: {
        updateRemoval: async (runId, change) => {
          kept.set(runId, change(kept.get(runId) ?? {}));
        },
      },
    });
  }
  return leftOf(run);
}

function leftOf({ created }: Run): Record<string, number> {
  const left = created.filter(([object, id]) => org.all(object).some((row) => row.Id === id));
  return Object.fromEntries(
    [...new Set(left.map(([object]) => object))].map((object) => [
      object,
      left.filter(([of]) => of === object).length,
    ]),
  );
}

/** What the earlier run made, and what the later one made under it, by what ties them. */
const TIED: Record<string, { earlier: Records; later: Records }> = {
  'a contact role, that dates its opportunity and the account that sums it': {
    earlier: [
      ['Account', ACCOUNT],
      ['Opportunity', OPPORTUNITY, { AccountId: ACCOUNT }],
    ],
    later: [
      ['Contact', CONTACT, { AccountId: ACCOUNT }],
      ['OpportunityContactRole', ROLE, { OpportunityId: OPPORTUNITY, ContactId: CONTACT }],
    ],
  },
  'a line, that dates its opportunity': {
    earlier: [
      ['Account', ACCOUNT],
      ['Opportunity', OPPORTUNITY, { AccountId: ACCOUNT }],
    ],
    later: [['OpportunityLineItem', LINE, { OpportunityId: OPPORTUNITY }]],
  },
  'a relation of a contact to an account': {
    earlier: [
      ['Account', ACCOUNT],
      ['Contact', CONTACT, { AccountId: ACCOUNT }],
    ],
    later: [['AccountContactRelation', RELATION, { AccountId: ACCOUNT, ContactId: CONTACT }]],
  },
  'a line of a custom object, summed two masters up': {
    earlier: [
      ['Folder__c', FOLDER],
      ['Invoice__c', INVOICE, { Folder__c: FOLDER }],
    ],
    later: [['Line__c', INVOICE_LINE, { Invoice__c: INVOICE }]],
  },
};
const PAIRS: ReadonlyArray<readonly [later: Kind, earlier: Kind]> = [
  ['sync', 'sync'],
  ['sync', 'seed'],
  ['seed', 'sync'],
  ['seed', 'seed'],
  ['load', 'load'],
  ['clone', 'sync'],
  ['sync', 'clone'],
];
const ROLE_OF = 'a contact role, that dates its opportunity and the account that sums it';

/** The org's clock is this machine's, moved with it by a test. */
const CLOCK = { now: () => Date.now() };

beforeEach(() => {
  org = new MemoryRestoreOrg(RELATIONSHIPS, CLOCK);
  kept = new Map();
  for (const [objectApiName, fields] of Object.entries(DATED)) {
    org.datesAbove.set(objectApiName, fields);
  }
  for (const [objectApiName, lookups] of Object.entries(LOOKUPS)) {
    org.changeSchema(
      objectApiName,
      Object.entries(lookups).map(([name, to], place) => ({
        name,
        label: name,
        type: 'reference',
        referenceTo: [to],
        ...(objectApiName.endsWith('__c') ? { relationshipOrder: place } : {}),
      })),
    );
  }
  for (const [Id, Name] of [
    [MEMORY_ORG_USER, 'Run'],
    [COLLEAGUE, 'Colleague'],
  ]) {
    org.add('User', { Id, UserType: 'Standard', Name });
  }
});

afterEach(() => void vi.useRealTimers());

describe('two runs tied in one org, the later taken back first', () => {
  describe.each(Object.entries(TIED))('by %s', (_tie, { earlier, later }) => {
    it.each(PAIRS)('takes both back whole: a %s, then a %s', async (second, first) => {
      const before = wrote('earlier', first, 0, earlier);
      const after = wrote('later', second, LATER, later);

      expect(await takenBack(after)).toEqual({});
      expect(await takenBack(before)).toEqual({});
    });
  });

  it('takes the earlier back whole once three runs under its opportunity were, one after the other', async () => {
    const { earlier } = TIED[ROLE_OF];
    const before = wrote('earlier', 'sync', 0, earlier);
    const after = [1, 2, 3].map((n) =>
      wrote(`later-${n}`, 'sync', LATER + n * 120, [
        ['OpportunityLineItem', fakeId('00k', n), { OpportunityId: OPPORTUNITY }],
      ]),
    );

    for (const run of after.reverse()) expect(await takenBack(run)).toEqual({});
    expect(await takenBack(before)).toEqual({});
  });

  it('is still kept, by its first removal and by the next, for what a person had changed before', async () => {
    const { earlier, later } = TIED[ROLE_OF];
    const before = wrote('earlier', 'sync', 0, earlier);
    const after = wrote('later', 'sync', LATER, later);
    org.edit('Opportunity', OPPORTUNITY, { Name: 'Theirs' }, COLLEAGUE);
    org.touch('Opportunity', OPPORTUNITY, sec(LATER + 300));

    expect(await takenBack(after)).toEqual({});
    expect(await takenBack(before)).toEqual({ Account: 1, Opportunity: 1 });
    expect(await takenBack(before)).toEqual({ Account: 1, Opportunity: 1 });
    // Asked to take what was changed too, it does.
    expect(await takenBack(before, true)).toEqual({});
  });

  it.each([
    ['a colleague', COLLEAGUE],
    ['the user the runs write as', MEMORY_ORG_USER],
  ])('is kept for what %s changes after the first removal', async (_who, by) => {
    const { earlier, later } = TIED[ROLE_OF];
    const before = wrote('earlier', 'sync', 0, earlier);
    const after = wrote('later', 'sync', LATER, later);

    expect(await takenBack(after)).toEqual({});
    org.edit('Opportunity', OPPORTUNITY, { Name: 'Theirs' }, by);
    org.touch('Opportunity', OPPORTUNITY, new Date(Date.now() + 5_000).toISOString());

    expect(await takenBack(before)).toEqual({ Account: 1, Opportunity: 1 });
  });

  it('is kept for what the user the runs write as had changed by hand before the first removal', async () => {
    const { earlier, later } = TIED[ROLE_OF];
    const before = wrote('earlier', 'sync', 0, earlier);
    const after = wrote('later', 'sync', LATER, later);
    org.edit('Opportunity', OPPORTUNITY, { Name: 'Theirs' });
    org.touch('Opportunity', OPPORTUNITY, sec(LATER + 300));

    expect(await takenBack(after)).toEqual({});
    expect(await takenBack(before)).toEqual({ Account: 1, Opportunity: 1 });
  });

  it('reads nothing more where no other run wrote to the org', async () => {
    const { earlier } = TIED[ROLE_OF];
    const only = wrote('only', 'sync', 0, earlier);
    const plain = org.requests;
    expect(await takenBack(only)).toEqual({});
    const watched = org.requests - plain;

    for (const [objectApiName, Id, fields] of earlier) {
      org.add(objectApiName, { Id, LastModifiedById: MEMORY_ORG_USER, ...fields }, sec(5));
    }
    const again = org.requests;
    await removeRunRecords(org, planOf(only), {
      runStartedAt: new Date(sec(0)),
      runEndedAt: new Date(sec(60)),
      includeChanged: false,
      runUserId: MEMORY_ORG_USER,
    });
    expect(leftOf(only)).toEqual({});
    expect(watched).toBe(org.requests - again);
  });
});

describe('a run that writes lines under the opportunity of another, which the org dates as it writes', () => {
  const lines = [1, 2].map((n) => ({ OpportunityId: OPPORTUNITY, Quantity: n }));
  /** How each kind of run writes, the dates it moves kept. */
  const WRITES: Record<string, (dates: MovedDates) => Promise<unknown>> = {
    "a sync's writer": (dates) => dates.writing(org, org).create('OpportunityLineItem', lines),
    "a seed's insert": (dates) =>
      dates.inserting(org, async (_orgId, objectApiName, rows) => {
        const made = (await org.create(objectApiName, rows)) as Array<{ id: string }>;
        return { successIds: made.map(({ id }) => id), errors: [] };
      })(ORG, 'OpportunityLineItem', lines, 200),
    "a clone's calls": (dates) =>
      datedWrites(
        {
          insertRecords: (_orgId: string, objectApiName: string, rows: typeof lines) =>
            org.create(objectApiName, rows),
        },
        () => ({ orgId: ORG, dates, org }),
      ).insertRecords(ORG, 'OpportunityLineItem', lines),
  };

  it.each(Object.entries(WRITES))('takes both back whole, written by %s', async (_how, write) => {
    const before = wrote('earlier', 'sync', 0, TIED[ROLE_OF].earlier);
    const run = { action: 'sync_execute', orgId: ORG, operationId: 'later' } as const;
    noteRunBegun(run, 0, new Date(sec(LATER)));
    const dates = datesIn(ORG, 'later');
    await write(dates);
    expect(org.all('Opportunity')[0].LastModifiedDate).not.toBe(sec(5));

    // Taken back at once, its lines dated now.
    const after: Run = {
      id: 'later',
      kind: 'sync',
      from: (Date.now() - BEGAN) / 1000 - 30,
      created: org.all('OpportunityLineItem').map(({ Id }) => ['OpportunityLineItem', String(Id)]),
    };
    expect(await takenBack(after)).toEqual({});
    expect(await takenBack(before)).toEqual({});
  });
});

describe('a job of three minutes under the account of another run, which someone edits meanwhile', () => {
  /**
   * The later run's job, `under` the account its rows: they go in `at` seconds
   * after it began, and `edited`, if told, is when the account is by hand.
   */
  const job = async (objectApiName: string, at: number, edited?: number, by = MEMORY_ORG_USER) => {
    const from = (Date.now() - BEGAN) / 1000;
    noteRunBegun({ action: 'sync_execute', orgId: ORG, operationId: 'later' }, 0, new Date());
    vi.useFakeTimers({ now: Date.now() });
    const later = (second: number, act: () => void) => setTimeout(act, second * 1000);
    const insert = (_object: string, rows: Array<Record<string, unknown>>): Promise<unknown> =>
      new Promise((answer) => {
        let made: Promise<unknown> | undefined;
        later(at, () => (made = org.create(objectApiName, rows)));
        if (edited !== undefined) {
          later(edited, () => org.edit('Account', ACCOUNT, { Phone: '+33 1 00' }, by));
        }
        later(180, () => answer(made));
      });
    const written = datesIn(ORG, 'later')
      .writing(org, { insert })
      .insert(objectApiName, [{ AccountId: ACCOUNT }]);
    await vi.advanceTimersByTimeAsync(181_000);
    await written;
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ['Date'] });
    const created = org.all(objectApiName).map(({ Id }) => [objectApiName, String(Id)] as const);
    return { id: 'later', kind: 'sync', from, lasted: 180, created } as const satisfies Run;
  };
  let before: Run;

  beforeEach(() => {
    before = wrote('earlier', 'clone', 0, [['Account', ACCOUNT]]);
  });

  it('takes both back whole when nobody did', async () => {
    const after = await job('Opportunity', 90);

    expect(await takenBack(after)).toEqual({});
    expect(await takenBack(before)).toEqual({});
  });

  it.each([
    ['a write that dates no account, before its rows', 'Contact', 90, 20],
    ['a write that dates no account, after its rows', 'Contact', 40, 100],
    ['a write that dates it, before its rows', 'Opportunity', 90, 20],
    ['a write that dates it, after its rows', 'Opportunity', 40, 100],
  ])(
    'keeps the account edited by the login the run writes as: %s',
    async (_, object, at, edited) => {
      const after = await job(object, at, edited);

      expect(await takenBack(after)).toEqual({});
      expect(await takenBack(before)).toEqual({ Account: 1 });
    },
  );

  it('keeps the account a colleague edited before its rows went in', async () => {
    const after = await job('Opportunity', 90, 20, COLLEAGUE);

    expect(await takenBack(after)).toEqual({});
    expect(await takenBack(before)).toEqual({ Account: 1 });
  });
});

describe('two runs tied in one org, the earlier taken back first', () => {
  it.each(PAIRS)(
    'takes the later back whole though a lookup of it was cleared: a %s whose contact reports to that of a %s',
    async (second, first) => {
      org = new MemoryRestoreOrg({ ...RELATIONSHIPS, Account: [] }, {});
      org.changeSchema('Contact', [
        { name: 'ReportsToId', label: 'Reports To', type: 'reference', referenceTo: ['Contact'] },
      ]);
      const before = wrote('earlier', first, 0, [['Contact', CONTACT]]);
      const after = wrote('later', second, LATER, [
        ['Contact', SECOND_CONTACT, { ReportsToId: CONTACT }],
      ]);

      expect(await takenBack(before)).toEqual({});
      expect(org.all('Contact').map(({ ReportsToId }) => ReportsToId)).toEqual([null]);
      expect(await takenBack(after)).toEqual({});
    },
  );
});

describe('a run that wrote over, or deleted, what another made', () => {
  const BACKUP = 'sync-before-later';
  const removed = (over: Partial<SyncRunKept>) => {
    const target = datesIn(ORG, 'later').watching(org);
    return removeSyncRun({
      run: {
        runId: 'later',
        configId: 'cfg-1',
        configName: 'Accounts',
        sourceOrgId: 'src-org',
        targetOrgId: ORG,
        startedAt: sec(LATER),
        firstWrittenAt: sec(LATER + 2),
        lastWriteAt: sec(LATER + 60),
        lastWrittenAt: sec(LATER + 60),
        end: { at: sec(LATER + 61), status: 'success' },
        created: [],
        ...over,
      },
      org: target,
      includeChanged: false,
      runUserId: MEMORY_ORG_USER,
      store: {
        updateRemoval: async (runId, change) => {
          kept.set(runId, change(kept.get(runId) ?? {}));
        },
      },
      undelete: (asked) => org.undelete(asked),
      backups: {
        batches: async (operationId, objectApiName) =>
          operationId === BACKUP && objectApiName === 'Account'
            ? {
                async *[Symbol.asyncIterator]() {
                  yield org.all('Account').map(({ Id }) => ({ Id, Description: 'Before' }));
                },
              }
            : null,
      },
    });
  };

  it.each(['clone', 'load'] as const)(
    'gives a record of a %s back its value and its date: that run is then taken back whole',
    async (kind) => {
      const before = wrote('earlier', kind, 0, [['Account', ACCOUNT, { Description: 'Before' }]]);
      wrote('later', 'sync', LATER, []);
      org.edit('Account', ACCOUNT, { Description: 'After' });
      org.touch('Account', ACCOUNT, sec(LATER + 5));

      const { result } = await removed({
        overwritten: [{ objectApiName: 'Account', backup: BACKUP, ids: [ACCOUNT] }],
        heldBefore: { [ACCOUNT.slice(0, 15)]: { at: sec(5), by: MEMORY_ORG_USER } },
      });
      expect(result.status).toBe('success');
      expect(org.all('Account')).toEqual([expect.objectContaining({ Description: 'Before' })]);
      expect(await takenBack(before)).toEqual({});
    },
  );

  describe('a person account, which is dated with its own contact', () => {
    /** Date the account as a change of it does: its contact with it. */
    const dateBoth = (at: string): void => {
      org.touch('Account', ACCOUNT, at);
      org.touch('Contact', CONTACT, at);
    };

    /** The earlier run, once the later one, which wrote over the account, was taken back. */
    const beforeTheLater = async (kind: Kind, written = 'After') => {
      org.changeSchema('Account', [
        { name: 'IsPersonAccount', label: 'Is Person Account', type: 'boolean' },
      ]);
      const person = { IsPersonAccount: true, PersonContactId: CONTACT, Description: 'Before' };
      const before = wrote('earlier', kind, 0, [['Account', ACCOUNT, person]]);
      org.add('Contact', { Id: CONTACT, AccountId: ACCOUNT, IsPersonAccount: true }, sec(5));
      wrote('later', 'sync', LATER, []);
      org.edit('Account', ACCOUNT, { Description: written });
      dateBoth(sec(LATER + 5));
      const { result } = await removed({
        overwritten: [{ objectApiName: 'Account', backup: BACKUP, ids: [ACCOUNT] }],
        heldBefore: { [ACCOUNT.slice(0, 15)]: { at: sec(5), by: MEMORY_ORG_USER } },
      });
      expect(result.status).toBe('success');
      // The earlier run's removal begins past the second the other's last write is dated.
      vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ['Date'] });
      return before;
    };

    it.each([
      ['another value', 'After'],
      ['the value it held, that its removal has not to give back', 'Before'],
    ])(
      'goes with it, a later run having written it %s: that contact is no record under the account',
      async (_, written) => {
        const before = await beforeTheLater('clone', written);

        expect(await takenBack(before)).toEqual({});
        expect(org.all('Contact')).toEqual([]);
      },
    );

    it('is kept with it once a person changed it since', async () => {
      const before = await beforeTheLater('clone');
      org.edit('Account', ACCOUNT, { Description: 'Theirs' }, COLLEAGUE);
      dateBoth(new Date(Date.now()).toISOString());
      vi.setSystemTime(Date.now() + 60_000);

      expect(await takenBack(before)).toEqual({ Account: 1 });
      expect(org.all('Contact')).toHaveLength(1);
    });
  });

  it('gives its value back in one call, held to the date the org gives it, where the removal of a run after it dated it anew', async () => {
    wrote('earlier', 'clone', 0, [['Account', ACCOUNT, { Description: 'Before' }]]);
    wrote('later', 'sync', LATER, []);
    org.edit('Account', ACCOUNT, { Description: 'After' });
    org.touch('Account', ACCOUNT, sec(LATER + 5));
    const last = wrote('last', 'sync', LATER + 600, [
      ['Opportunity', OPPORTUNITY, { AccountId: ACCOUNT }],
    ]);
    expect(await takenBack(last)).toEqual({});
    const [{ LastModifiedDate: dated }] = org.all('Account');
    expect(Date.parse(String(dated))).toBeGreaterThan(Date.parse(sec(LATER + 660)));
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ['Date'] });
    const update = vi.spyOn(org, 'update');

    const { result } = await removed({
      overwritten: [{ objectApiName: 'Account', backup: BACKUP, ids: [ACCOUNT] }],
    });

    expect(result).toMatchObject({ status: 'success', restored: [{ restored: 1 }] });
    expect(update.mock.calls).toEqual([
      [
        'Account',
        [{ Id: ACCOUNT, Description: 'Before' }],
        { unmodifiedSince: Date.parse(String(dated)) },
      ],
    ]);
  });

  it('keeps it when a person had changed it before the run that wrote over it', async () => {
    const before = wrote('earlier', 'clone', 0, [['Account', ACCOUNT, { Description: 'Before' }]]);
    wrote('later', 'sync', LATER, []);
    org.edit('Account', ACCOUNT, { Description: 'After' });
    org.touch('Account', ACCOUNT, sec(LATER + 5));

    await removed({
      overwritten: [{ objectApiName: 'Account', backup: BACKUP, ids: [ACCOUNT] }],
      heldBefore: { [ACCOUNT.slice(0, 15)]: { at: sec(900), by: COLLEAGUE } },
    });
    expect(await takenBack(before)).toEqual({ Account: 1 });
  });

  it('keeps it for what a colleague changed between its values given back and the delete under it', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    const before = wrote('earlier', 'clone', 0, [['Account', ACCOUNT, { Description: 'Before' }]]);
    const { created } = wrote('later', 'sync', LATER, [
      ['Opportunity', OPPORTUNITY, { AccountId: ACCOUNT }],
    ]);
    org.edit('Account', ACCOUNT, { Description: 'After' });
    org.touch('Account', ACCOUNT, sec(LATER + 5));
    const query = org.query.bind(org);
    let edited = false;
    vi.spyOn(org, 'query').mockImplementation(async (soql, ...rest) => {
      const [{ Description }] = org.all('Account');
      if (!edited && Description === 'Before' && soql.includes('FROM Opportunity')) {
        edited = true;
        vi.setSystemTime(Date.now() + 60_000);
        org.edit('Account', ACCOUNT, { Phone: '+33 1 00' }, COLLEAGUE);
        vi.setSystemTime(Date.now() + 60_000);
      }
      return query(soql, ...rest);
    });

    const { result } = await removed({
      created: created.map(([objectApiName, id]) => ({ objectApiName, ids: [id] })),
      overwritten: [{ objectApiName: 'Account', backup: BACKUP, ids: [ACCOUNT] }],
      heldBefore: { [ACCOUNT.slice(0, 15)]: { at: sec(5), by: MEMORY_ORG_USER } },
    });
    expect(result.status).toBe('success');
    expect(org.all('Opportunity')).toEqual([]);
    expect(edited).toBe(true);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await takenBack(before)).toEqual({ Account: 1 });
  });

  it('keeps it for a change by hand made once its values were given back, as the login that gives the next ones', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    // One more than a call takes: the first is given back a call before the last.
    const accounts = [ACCOUNT, ...Array.from({ length: 200 }, (_, n) => fakeId('001', n + 2))];
    const before = wrote(
      'earlier',
      'clone',
      0,
      accounts.map((id) => ['Account', id, { Description: 'Before' }]),
    );
    wrote('later', 'sync', LATER, []);
    for (const id of accounts) {
      org.edit('Account', id, { Description: 'After' });
      org.touch('Account', id, sec(LATER + 5));
    }
    const update = org.update.bind(org);
    const calls = vi.spyOn(org, 'update').mockImplementation(async (object, rows) => {
      if (calls.mock.calls.length === 2) {
        vi.setSystemTime(Date.now() + 60_000);
        org.edit('Account', ACCOUNT, { Phone: '+33 1 00' });
        vi.setSystemTime(Date.now() + 60_000);
      }
      return update(object, rows);
    });

    const { result } = await removed({
      overwritten: [{ objectApiName: 'Account', backup: BACKUP, ids: accounts }],
      heldBefore: Object.fromEntries(
        accounts.map((id) => [id.slice(0, 15), { at: sec(5), by: MEMORY_ORG_USER }]),
      ),
    });
    expect(result.status).toBe('success');
    expect(calls).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await takenBack(before)).toEqual({ Account: 1 });
    expect(org.all('Account')).toEqual([expect.objectContaining({ Id: ACCOUNT })]);
  });

  it('brings back a line it had deleted: the opportunity it dates is no change of the run that made it', async () => {
    const { earlier } = TIED[ROLE_OF];
    const before = wrote('earlier', 'clone', 0, earlier);
    org.add(
      'OpportunityLineItem',
      { Id: LINE, OpportunityId: OPPORTUNITY, LastModifiedById: COLLEAGUE },
      sec(3),
    );
    wrote('later', 'sync', LATER, []);
    org.trash('OpportunityLineItem', LINE);
    // Dated as the earlier run left them: what the later one's own delete dated is told apart.
    for (const [objectApiName, id] of earlier) org.touch(objectApiName, id, sec(5));

    await removed({ deleted: [{ objectApiName: 'OpportunityLineItem', ids: [LINE] }] });
    expect(org.all('OpportunityLineItem')).toHaveLength(1);
    expect(org.all('Opportunity')).toEqual([
      expect.not.objectContaining({ LastModifiedDate: sec(5) }),
    ]);

    // The line, a colleague's, would hold its opportunity: gone, it dates nothing here.
    org.datesAbove.clear();
    org.hardDelete('OpportunityLineItem', LINE);
    expect(await takenBack(before)).toEqual({});
  });
});
