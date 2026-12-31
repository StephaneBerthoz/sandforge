import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { WHOSE_NOT_KNOWN } from '../../core/common/fillWhereLeft.js';
import { COLLEAGUE, datedTargetOrg, RUN_USER, type Meanwhile } from '../../test/datedTargetOrg.js';
import {
  graphEdge,
  graphNode,
  graphOf,
  idField,
  lookupField,
  textField,
} from '../../test/keptTargetOrg.js';
import { ForgeExecutor, type ExecuteOptions } from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile, type RunFile } from './ForgeRunStore.js';
import { partialSummaryOf } from './interruptedRun.js';
import { finishedRunStatus } from './runResult.js';
import { whatTheLineLeft } from './runRetried.js';
import { STOPPED_AS_THEY_WERE } from './stages/lookupsAtTheStop.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone writes contacts that report to one another, then gives each its
 * manager. A colleague gave one of them another manager in between: the
 * clone's went over it, the run said `3/3 resolved` and ended 0.
 */

const ACCOUNT = '001000000000001AAA';
const contact = (n: number): string => `00300000000000${String(n)}AAA`;
const OF_THE_COLLEAGUE = '003000000000099AAA';

const FIELDS = {
  Account: [idField, textField('Name')],
  Contact: [
    idField,
    lookupField('AccountId', 'Account'),
    textField('LastName'),
    textField('Title'),
    lookupField('ReportsToId', 'Contact'),
    lookupField('Mentor__c', 'Contact'),
  ],
};

/** Three contacts of an account, each reporting to the next, the last to the first; `mentors`, each having one too. */
const contacts = (mentors = false) =>
  [1, 2, 3].map((n) => ({
    Id: contact(n),
    AccountId: ACCOUNT,
    LastName: `Contact ${String(n)}`,
    Title: null,
    ReportsToId: contact((n % 3) + 1),
    Mentor__c: mentors ? contact(((n + 1) % 3) + 1) : null,
  }));

const orgWith = (meanwhile: Meanwhile = {}, mentors = false) =>
  datedTargetOrg(
    [
      FIELDS,
      {
        Account: [{ Id: ACCOUNT, Name: 'Acme' }],
        Contact: contacts(mentors),
      },
    ],
    meanwhile,
  );

type Org = ReturnType<typeof orgWith>;

/** From a record, all the rows read before the first is written; or whole tables, the pass read from the journal. */
const READS: ReadonlyArray<readonly [string, ExecuteOptions]> = [
  ['from a record', { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' }],
  ['of whole tables', {}],
];

async function clone(
  org: Org,
  options: ExecuteOptions,
  {
    file = memoryRunFile(),
    takesUp = false,
    executor = new ForgeExecutor(org.deps),
  }: { file?: RunFile; takesUp?: boolean; executor?: ForgeExecutor } = {},
) {
  const store = ForgeRunStore.open(file);
  if (takesUp) store.beginPart(new Date());
  const said: string[] = [];
  const summary = await executor.execute(
    graphOf(
      [graphNode('Account', 0), graphNode('Contact', 1)],
      [graphEdge('Account', 'Contact'), graphEdge('Contact', 'Contact')],
    ),
    'src',
    'tgt',
    ({ message }) => said.push(message),
    { ...options, stream: { store } },
  );
  return { summary, said, file };
}

const named = (org: Org, n: number) =>
  org.rowsOf('Contact').find((row) => row['LastName'] === `Contact ${String(n)}`) ?? {};
const idOf = (org: Org, n: number): string => String(named(org, n)['Id']);

/** What a colleague does once the contacts are in, or the automation of the target as `by`: gives the second another manager. */
const givesAManager =
  (org: () => Org, by = COLLEAGUE): NonNullable<Meanwhile['inserted']> =>
  (objectApiName, ids) => {
    if (objectApiName !== 'Contact') return;
    org().edit('Contact', ids[1], { ReportsToId: OF_THE_COLLEAGUE }, by);
  };

/** The note a run ends with on the manager someone gave the contact `n`. */
const leftAsSet = (org: Org, n: number) =>
  expect.objectContaining({
    objectApiName: 'Contact',
    stage: 'scope',
    failedCount: 0,
    samples: [
      {
        recordSummary: `${idOf(org, n)}: ReportsToId`,
        messages: ['Set to another record since the run left it empty: left as it is.'],
      },
    ],
    lookupsSetSince: [
      { objectApiName: 'Contact', field: 'ReportsToId', count: 1, recordIds: [idOf(org, n)] },
    ],
  });

describe.each(READS)('ForgeExecutor, a clone %s whose contacts report to one another', (_, how) => {
  it('gives each its manager, in one read and one update held to it', async () => {
    const org = orgWith();

    const { summary, said } = await clone(org, how);

    expect([1, 2, 3].map((n) => named(org, n)['ReportsToId'])).toEqual(
      [2, 3, 1].map((n) => idOf(org, n)),
    );
    expect(summary.errors).toEqual([]);
    expect(said).toContain('Pass 2 (cycle FK update): 3/3 resolved');
    expect(org.asked.filter((soql) => soql.includes('ReportsToId'))).toHaveLength(1);
    expect(org.heldTo).toEqual([{ objectApiName: 'Contact', since: expect.any(Number) }]);
  });

  it('leaves the manager a colleague gave one of them once it was written, and says so', async () => {
    const org: Org = orgWith({ inserted: givesAManager(() => org) });

    const { summary, said } = await clone(org, how);

    expect(named(org, 2)['ReportsToId']).toBe(OF_THE_COLLEAGUE);
    expect(named(org, 1)['ReportsToId']).toBe(idOf(org, 2));
    expect(named(org, 3)['ReportsToId']).toBe(idOf(org, 1));
    expect(summary.errors).toEqual([leftAsSet(org, 2)]);
    expect(finishedRunStatus(summary)).toBe('success');
    expect(said).toContain(
      'Pass 2 (cycle FK update): 2/3 resolved; 1 lookup set to another record since, left as it is',
    );
  });

  it('leaves the one a colleague gives between the read and the update', async () => {
    let updates = 0;
    const org: Org = orgWith({
      updating: () => {
        if (++updates === 1) {
          org.edit('Contact', idOf(org, 2), { ReportsToId: OF_THE_COLLEAGUE });
        }
      },
    });

    const { summary } = await clone(org, how);

    expect(named(org, 2)['ReportsToId']).toBe(OF_THE_COLLEAGUE);
    expect(named(org, 1)['ReportsToId']).toBe(idOf(org, 2));
    expect(summary.errors).toEqual([leftAsSet(org, 2)]);
  });

  it('gives its manager to a contact a colleague changed another field of', async () => {
    let updates = 0;
    const org: Org = orgWith({
      updating: () => {
        if (++updates === 1) org.edit('Contact', idOf(org, 2), { Title: 'Head of sales' });
      },
    });

    const { summary } = await clone(org, how);

    expect(named(org, 2)).toMatchObject({ Title: 'Head of sales', ReportsToId: idOf(org, 3) });
    expect(summary.errors).toEqual([]);
  });

  it('keeps the one set of two lookups, and gives the other', async () => {
    const org: Org = orgWith({ inserted: givesAManager(() => org) }, true);

    const { summary, said } = await clone(org, how);

    expect(named(org, 2)).toMatchObject({
      ReportsToId: OF_THE_COLLEAGUE,
      Mentor__c: idOf(org, 1),
    });
    expect(summary.errors).toEqual([leftAsSet(org, 2)]);
    expect(said).toContain(
      'Pass 2 (cycle FK update): 5/6 resolved; 1 lookup set to another record since, left as it is',
    );
  });

  it('writes over what the target itself put there as it created the contact', async () => {
    const org = orgWith();
    const { insertRecords } = org.deps;
    org.deps.insertRecords = async (...args) => {
      const answers = await insertRecords(...args);
      if (args[1] !== 'Contact') return answers;
      Object.assign(org.rowOf('Contact', answers[1].id), { ReportsToId: OF_THE_COLLEAGUE });
      return answers;
    };

    const { summary } = await clone(org, how);

    expect(named(org, 2)['ReportsToId']).toBe(idOf(org, 3));
    expect(summary.errors).toEqual([]);
  });

  it("leaves the one the target's own automation gave seconds later, as the user the clone writes as", async () => {
    const now = performance.now.bind(performance);
    let passed = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + passed);
    onTestFinished(() => clock.mockRestore());
    const org: Org = orgWith({
      inserted: (...args) => {
        passed += 2_000;
        givesAManager(() => org, RUN_USER)(...args);
      },
    });

    const { summary } = await clone(org, how);

    expect(named(org, 2)['ReportsToId']).toBe(OF_THE_COLLEAGUE);
    expect(summary.errors).toEqual([leftAsSet(org, 2)]);
  });

  it('owes no more, to the part that takes the run up, the lookup someone set', async () => {
    const org: Org = orgWith({ inserted: givesAManager(() => org) });
    const { file } = await clone(org, how);
    org.edit('Contact', idOf(org, 2), { ReportsToId: null });
    org.sent.length = 0;

    const { summary } = await clone(org, how, { file, takesUp: true });

    expect(org.sent).toEqual([]);
    expect(named(org, 2)['ReportsToId']).toBeNull();
    expect(summary.errors).toEqual([]);
  });

  it('writes nothing over a contact the target will not say of, and owes it', async () => {
    const org = orgWith();
    const { queryRecords } = org.deps;
    org.deps.queryRecords = async (at, soql) => {
      if (at === 'tgt' && soql.includes('ReportsToId')) throw new Error('UNKNOWN_EXCEPTION: no');
      return queryRecords(at, soql);
    };
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    vi.setTimerTickMode('nextTimerAsync');

    const { summary } = await clone(org, how);

    expect(org.sent.filter(({ op }) => op === 'update')).toEqual([]);
    expect(finishedRunStatus(summary)).toBe('partial');
    expect(summary.errors).toEqual([
      expect.objectContaining({
        failedCount: 3,
        lookupsOwed: [expect.objectContaining({ field: 'ReportsToId', count: 3 })],
      }),
    ]);
    expect(org.stampsOf(idOf(org, 1))?.LastModifiedById).not.toBe(COLLEAGUE);
  });
});

/** Who the contacts report to in the target, before a clone writes over them. */
const OF_OLD = '003000000000088AAA';
const byKey = {
  ...FIELDS,
  Contact: [...FIELDS.Contact, textField('Ext__c', { externalId: true })],
};

/** Such a pair of orgs: each contact by its key, which reports to someone else in the target. */
function overHeldContacts(meanwhile: Meanwhile = {}): Org {
  const org = datedTargetOrg(
    [
      byKey,
      {
        Account: [{ Id: ACCOUNT, Name: 'Acme' }],
        Contact: contacts().map((row, at) => ({ ...row, Ext__c: `C-${String(at + 1)}` })),
      },
    ],
    meanwhile,
  );
  for (const n of [1, 2, 3]) {
    org.rowsOf('Contact').push({
      Id: `003TGT00000050${String(n)}AAA`,
      LastName: `Contact ${String(n)}`,
      Ext__c: `C-${String(n)}`,
      ReportsToId: OF_OLD,
    });
  }
  return org;
}

describe.each(READS)(
  'ForgeExecutor, a clone %s over contacts the target held already',
  (_, how) => {
    const upserting: ExecuteOptions = { ...how, upsertMode: 'auto' };
    /** `does`, once the target has said whom its contacts reported to: the clone goes on for minutes. */
    const onceTheyAreIn = (does: () => void): Meanwhile => {
      let said = false;
      return {
        read: (soql) => {
          if (said || !soql.includes('ReportsToId')) return;
          said = true;
          does();
        },
      };
    };
    const managers = (org: Org): unknown[] => [1, 2, 3].map((n) => named(org, n)['ReportsToId']);
    const ofTheSource = (org: Org): string[] => [2, 3, 1].map((n) => idOf(org, n));

    it('gives each its manager over the one of old, though a colleague changed the title of one', async () => {
      const org: Org = overHeldContacts(
        onceTheyAreIn(() => org.edit('Contact', idOf(org, 2), { Title: 'Head of sales' })),
      );

      const { summary } = await clone(org, upserting);

      expect(managers(org)).toEqual(ofTheSource(org));
      expect(named(org, 2)['Title']).toBe('Head of sales');
      expect(summary.errors).toEqual([]);
      expect(finishedRunStatus(summary)).toBe('success');
      // As the upsert answers, and right before the update.
      expect(org.asked.filter((soql) => soql.includes('ReportsToId'))).toHaveLength(2);
    });

    it.each([
      ['a colleague', COLLEAGUE],
      ['the user the clone writes as', RUN_USER],
    ])('leaves the manager %s gave one of them since, and says so', async (_who, by) => {
      const org: Org = overHeldContacts(
        onceTheyAreIn(() =>
          org.edit('Contact', idOf(org, 2), { ReportsToId: OF_THE_COLLEAGUE }, by),
        ),
      );

      const { summary } = await clone(org, upserting);

      const [first, , third] = ofTheSource(org);
      expect(managers(org)).toEqual([first, OF_THE_COLLEAGUE, third]);
      expect(summary.errors).toEqual([leftAsSet(org, 2)]);
    });

    it('gives it to them once taken up too, what each named of old being in the journal', async () => {
      const org = overHeldContacts();
      const { queryRecords } = org.deps;
      let reads = 0;
      org.deps.queryRecords = async (at, soql) => {
        if (at === 'tgt' && soql.includes('ReportsToId') && ++reads > 1) {
          throw new Error('UNKNOWN_EXCEPTION: no');
        }
        return queryRecords(at, soql);
      };
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      vi.setTimerTickMode('nextTimerAsync');
      const { file, summary: stopped } = await clone(org, upserting);
      expect(finishedRunStatus(stopped)).toBe('partial');
      expect(managers(org)).toEqual([OF_OLD, OF_OLD, OF_OLD]);

      org.edit('Contact', idOf(org, 1), { Title: 'Head of sales' });
      org.edit('Contact', idOf(org, 2), { ReportsToId: OF_THE_COLLEAGUE });
      org.deps.queryRecords = queryRecords;
      const { summary } = await clone(org, upserting, { file, takesUp: true });

      const [first, , third] = ofTheSource(org);
      expect(managers(org)).toEqual([first, OF_THE_COLLEAGUE, third]);
      expect(summary.errors).toEqual([leftAsSet(org, 2)]);
    });

    it('leaves them as they are, owed and never said set since, when the target did not say whom they named', async () => {
      const org = overHeldContacts();
      const { queryRecords } = org.deps;
      let reads = 0;
      org.deps.queryRecords = async (at, soql) => {
        if (at === 'tgt' && soql.includes('ReportsToId') && ++reads === 1) {
          throw new Error('QUERY_TIMEOUT: no');
        }
        return queryRecords(at, soql);
      };

      const { file, summary } = await clone(org, upserting);

      expect(managers(org)).toEqual([OF_OLD, OF_OLD, OF_OLD]);
      expect(finishedRunStatus(summary)).toBe('partial');
      expect(summary.errors).toEqual([
        expect.objectContaining({
          objectApiName: '__pass2__',
          failedCount: 3,
          samples: expect.arrayContaining([
            expect.objectContaining({ messages: [WHOSE_NOT_KNOWN] }),
          ]),
          lookupsOwed: [expect.objectContaining({ field: 'ReportsToId', count: 3 })],
        }),
      ]);

      // Emptied by someone, as the note says, one takes the source's from the part that takes it up.
      org.edit('Contact', idOf(org, 2), { ReportsToId: null });
      await clone(org, upserting, { file, takesUp: true });
      expect(managers(org)).toEqual([OF_OLD, idOf(org, 3), OF_OLD]);
    });

    it.each([
      ['as it looks at them', 2],
      ['before it comes to them', 1],
    ])('says it once of them, and calls none empty, stopped %s', async (_when, at) => {
      const org = overHeldContacts();
      const { queryRecords } = org.deps;
      const executor = new ForgeExecutor(org.deps);
      let reads = 0;
      org.deps.queryRecords = async (orgId, soql) => {
        if (orgId === 'tgt' && soql.includes('ReportsToId')) {
          if (++reads === at) executor.abort();
          if (reads === 1) throw new Error('QUERY_TIMEOUT: no');
        }
        return queryRecords(orgId, soql);
      };

      const summary = partialSummaryOf(
        await clone(org, upserting, { executor }).then(
          () => undefined,
          (stopped: unknown) => stopped,
        ),
      );

      expect(managers(org)).toEqual([OF_OLD, OF_OLD, OF_OLD]);
      const naming = summary?.errors.filter(({ lookupsOwed }) => lookupsOwed) ?? [];
      expect(naming.map(({ lookupsOwed }) => lookupsOwed)).toEqual([
        [expect.objectContaining({ field: 'ReportsToId', count: 3 })],
      ]);
      const said = summary?.errors.flatMap(({ samples }) =>
        samples.flatMap(({ messages }) => messages),
      );
      expect(new Set(said)).toEqual(new Set([at === 2 ? WHOSE_NOT_KNOWN : STOPPED_AS_THEY_WERE]));
    });
  },
);

describe.each<[string, () => ExecuteOptions]>([
  ['from memory', () => ({})],
  ['from its journal', () => ({ stream: { store: ForgeRunStore.open(memoryRunFile()) } })],
])('ForgeExecutor, a retry that fills in %s the managers its run left empty', (_, more) => {
  const ROOT = READS[0][1];
  const run = (org: Org, options: ExecuteOptions = {}) =>
    new ForgeExecutor(org.deps).execute(
      graphOf(
        [graphNode('Account', 0), graphNode('Contact', 1)],
        [graphEdge('Account', 'Contact'), graphEdge('Contact', 'Contact')],
      ),
      'src',
      'tgt',
      () => undefined,
      { ...ROOT, ...options },
    );
  /** What the handler hands a retry of `last`. */
  const retryOf = (last: Awaited<ReturnType<typeof run>>): ExecuteOptions => ({
    writtenBefore: last.remapTable,
    retried: whatTheLineLeft([
      {
        status: finishedRunStatus(last),
        idRemapTable: last.remapTable,
        idRemapExisting: last.existingSourceIds,
        idRemapCreated: last.createdByObject,
        errors: last.errors,
      },
    ]),
    ...more(),
  });

  it.each([
    ['a colleague', COLLEAGUE],
    ['the user the clone writes as', RUN_USER],
  ])('leaves the one %s gives once it was read empty, and says so', async (_who, by) => {
    const meanwhile: Meanwhile = {};
    const org = orgWith(meanwhile);
    org.rules.update = () => 'FIELD_FILTER_VALIDATION_EXCEPTION: no manager yet';
    const first = await run(org);
    expect(named(org, 2)['ReportsToId']).toBeUndefined();
    org.rules.update = undefined;
    let said = false;
    meanwhile.read = (soql) => {
      if (said || !soql.includes('ReportsToId')) return;
      said = true;
      org.edit('Contact', idOf(org, 2), { ReportsToId: OF_THE_COLLEAGUE }, by);
    };

    const second = await run(org, retryOf(first));

    expect([1, 2, 3].map((n) => named(org, n)['ReportsToId'])).toEqual([
      idOf(org, 2),
      OF_THE_COLLEAGUE,
      idOf(org, 1),
    ]);
    expect(second.errors).toEqual([leftAsSet(org, 2)]);
    expect(finishedRunStatus(second)).toBe('success');
  });
});

describe('ForgeExecutor, a clone whose tasks name one another, of a target that archives them at once', () => {
  it('leaves what a colleague set on an archived task, and gives the other its own', async () => {
    const task = (n: number): string => `00T00000000000${String(n)}AAA`;
    const theirs = task(9);
    const org: Org = datedTargetOrg(
      [
        {
          Account: [idField, textField('Name')],
          Task: [
            idField,
            textField('Subject'),
            lookupField('WhatId', 'Account'),
            lookupField('Follows__c', 'Task'),
          ],
        },
        {
          Account: [{ Id: ACCOUNT, Name: 'Acme' }],
          Task: [1, 2].map((n) => ({
            Id: task(n),
            Subject: `Call ${String(n)}`,
            WhatId: ACCOUNT,
            Follows__c: task(3 - n),
            IsDeleted: false,
          })),
        },
      ],
      {
        inserted: (objectApiName, ids) => {
          if (objectApiName === 'Task') org.edit('Task', ids[1], { Follows__c: theirs });
        },
      },
    );
    const { queryRecords } = org.deps;
    // Its queryAll alone answers them, as an org's does, the deleted ones left out by the statement.
    org.deps.queryPages = async function* (at, soql, options) {
      const asked = soql.replace(/ WHERE \((Id IN .+)\) AND IsDeleted = false$/, ' WHERE $1');
      const rows = await queryRecords(at, asked);
      yield at === 'tgt' && soql.includes(' FROM Task ') && !options?.all ? [] : rows;
    };
    org.deps.queryRecords = async (at, soql) =>
      at === 'tgt' && soql.includes(' FROM Task ') ? [] : queryRecords(at, soql);

    const summary = await new ForgeExecutor(org.deps).execute(
      graphOf(
        [graphNode('Account', 0), graphNode('Task', 1)],
        [graphEdge('Account', 'Task'), graphEdge('Task', 'Task')],
      ),
      'src',
      'tgt',
      () => undefined,
      { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' },
    );

    const [first, second] = org.rowsOf('Task');
    expect(second['Follows__c']).toBe(theirs);
    expect(first['Follows__c']).toBe(second['Id']);
    expect(summary.errors).toEqual([
      expect.objectContaining({
        lookupsSetSince: [
          { objectApiName: 'Task', field: 'Follows__c', count: 1, recordIds: [second['Id']] },
        ],
      }),
    ]);
  });
});
