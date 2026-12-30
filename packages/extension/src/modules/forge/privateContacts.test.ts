import { describe, it, expect, vi } from 'vitest';
import { forgeGapId, runNoteWords, runTitleWords } from '@sandforge/shared';
import { cpuTimer } from '../../test/cpuTime.js';
import {
  DIRECT_RELATION_LEFT,
  OF_A_PRIVATE_CONTACT,
  PRIVATE_CONTACT_REFUSAL,
  PrivateContacts,
  neverGivenReason,
  type RunWrites,
  afterTheRelationsReason,
  everyRecordHeldBack,
  everyRecordOfThePagesHeldBack,
  FOR_NOBODY,
  contactLeftOutReason,
  heldByTheirWhy,
  heldWithoutAccountReason,
  notWrittenReason,
  outsideTheCloneReason,
} from './privateContacts.js';
import { OF_NOBODY_THERE } from './stages/usersInLookups.js';
import { IdRemapper } from './IdRemapper.js';
import type { ExecutionObjectError } from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { SimulationGaps } from './stages/SimulationGaps.js';
import type { NullifiedFk } from './stages/RecordCleaner.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';

const ACCOUNT_IN = '001000000000001AAA';
const ACCOUNT_OUT = '001000000000002AAA';
const NEAR = '003000000000001AAA';
const FAR = '003000000000002AAA';
const ALONE = '003000000000003AAA';
const TARGET_COPY = '003T00000000001AAA';

/** A graph that writes relations, or one that does not. */
const WITH_RELATIONS = {
  nodes: [
    { objectApiName: 'Contact', included: true },
    { objectApiName: 'AccountContactRelation', included: true },
  ],
};
const WITHOUT_RELATIONS = { nodes: [{ objectApiName: 'Contact', included: true }] };

/** A target holding `contacts`, read as the run reads it. */
function target(contacts: FakeRow[] = []) {
  return {
    queryRecords: vi.fn(async (_org: string, soql: string) =>
      selectRows({ Contact: contacts }, soql),
    ),
  };
}

/** The contacts of a node as the write sends them: each source row, and its payload. */
/**
 * The contacts of a node as the write sends them: each source row, and its
 * payload. One sent without the account its row names owes the second pass
 * its lookup at it, unless `owed` says it does not.
 */
function contacts(...rows: Array<{ id: string; account?: string; sent?: string; owed?: boolean }>) {
  return {
    cleaned: rows.map(({ id, account, sent, owed = true }) => ({
      source: { Id: id, ...(account !== undefined ? { AccountId: account } : {}) },
      nullifiedFks:
        account !== undefined && sent === undefined && owed
          ? [{ field: 'AccountId', sourceRefId: account, targetObjects: ['Account'] }]
          : ([] as NullifiedFk[]),
    })),
    payloads: rows.map(({ sent }) => (sent !== undefined ? { AccountId: sent } : {})),
  };
}

/** A remapper of a run that created, linked or upserted the records named. */
function written(
  created: Record<string, string>,
  linked: Record<string, string> = {},
  updated: Record<string, string> = {},
) {
  const remapper = new IdRemapper();
  for (const [source, copy] of Object.entries(created)) remapper.add(source, copy);
  for (const [source, copy] of Object.entries(linked)) remapper.addExisting(source, copy);
  for (const [source, copy] of Object.entries(updated))
    remapper.addUpdated(source, copy, 'Contact');
  return remapper;
}

/** What `held` is told of a run that is no simulation, one that reads every object first. */
function aRun(remapper: IdRemapper, idsRead: string[] = []) {
  return {
    remapper,
    idsRead: new Set(idsRead),
    simulated: null,
    readsEverythingFirst: true,
    gaps: null,
  };
}

/** What `held` is told of a simulation, counting its gaps in `gaps`, one that reads every object first. */
function aSimulation(remapper: IdRemapper, gaps: SimulationGaps | null = null) {
  return { remapper, idsRead: new Set<string>(), simulated: {}, readsEverythingFirst: true, gaps };
}

/** A simulated id, as `SimulatedIds` gives them: they differ in their last characters. */
const simulatedId = (n: number): string => `003SIM${String(n).padStart(12, '0')}`;

/** One account, as a reason names it. */
const one = (id: string): ReadonlySet<string> => new Set([id]);

const CONTACT = { objectApiName: 'Contact' };

describe('PrivateContacts', () => {
  it('holds back the relation of a contact the run created without an account it never wrote, and counts a gap', async () => {
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    kept.note(CONTACT, cleaned, payloads);
    const gaps = new SimulationGaps();

    const held = await kept.held(
      'AccountContactRelation',
      [{ AccountId: ACCOUNT_IN, ContactId: FAR }],
      { ...aRun(written({ [FAR]: TARGET_COPY })), gaps },
    );

    expect([...held]).toEqual([
      [
        0,
        {
          field: 'ContactId',
          parentObject: 'Contact',
          reason: outsideTheCloneReason(one(ACCOUNT_OUT)),
          ofAPrivateContact: true,
        },
      ],
    ]);
    expect(outsideTheCloneReason(one(ACCOUNT_OUT))).toMatch(
      new RegExp(`Add its Account to the clone: ${ACCOUNT_OUT}\\.$`),
    );
    expect(gaps.list(new Set())).toEqual([
      expect.objectContaining({
        id: forgeGapId('private_contact', 'AccountContactRelation', 'ContactId'),
        kind: 'private_contact',
        severity: 'blocking',
        rows: 1,
        detail: { accountsToAdd: 1 },
        decisions: ['exclude_object', 'ignore'],
      }),
    ]);
  });

  it('says the rows of one write in one sentence, naming five accounts and counting the others', async () => {
    // One sentence per write: a sample per account kept a group per account
    // for the whole of an object read page by page, to show three.
    const accounts = Array.from({ length: 7 }, (_, i) => `001000000000${100 + i}AAA`);
    const sources = accounts.map((account, i) => ({
      id: `003000000000${100 + i}AAA`,
      account,
    }));
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const { cleaned, payloads } = contacts(...sources);
    kept.note(CONTACT, cleaned, payloads);

    const held = await kept.held(
      'AccountContactRelation',
      sources.map(({ id }) => ({ ContactId: id })),
      aRun(written(Object.fromEntries(sources.map(({ id }, i) => [id, simulatedId(i)])))),
    );

    expect(new Set([...held.values()].map((entry) => entry.reason)).size).toBe(1);
    expect(held.get(0)?.reason).toMatch(
      new RegExp(`clone: ${accounts.slice(0, 5).join(', ')} and 2 more\\.$`),
    );
  });

  it('counts in its gap every account and every contact of the target held for over the run, not the first write alone', async () => {
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const { cleaned, payloads } = contacts(
      { id: FAR, account: ACCOUNT_OUT },
      { id: NEAR, account: ACCOUNT_IN },
    );
    kept.note(CONTACT, cleaned, payloads);
    const remapper = written({ [FAR]: simulatedId(1), [NEAR]: simulatedId(2) });
    const first = new SimulationGaps();
    const second = new SimulationGaps();

    await kept.held('AccountContactRelation', [{ ContactId: FAR }], aSimulation(remapper, first));
    await kept.held('AccountContactRelation', [{ ContactId: NEAR }], aSimulation(remapper, second));

    expect(first.list(new Set())[0]?.detail).toEqual({ accountsToAdd: 1 });
    expect(second.list(new Set())[0]?.detail).toEqual({ accountsToAdd: 2 });
  });

  it('leaves one collector of a run the count over every write, not the first', async () => {
    // A node read page by page adds its gap once a page: the collector keeps
    // the largest count, the one over the run so far.
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const { cleaned, payloads } = contacts(
      { id: FAR, account: ACCOUNT_OUT },
      { id: NEAR, account: ACCOUNT_IN },
    );
    kept.note(CONTACT, cleaned, payloads);
    const remapper = written({ [FAR]: simulatedId(1), [NEAR]: simulatedId(2) });
    const gaps = new SimulationGaps();

    await kept.held('AccountContactRelation', [{ ContactId: FAR }], aSimulation(remapper, gaps));
    await kept.held('AccountContactRelation', [{ ContactId: NEAR }], aSimulation(remapper, gaps));

    expect(gaps.list(new Set())[0]).toMatchObject({ rows: 2, detail: { accountsToAdd: 2 } });
  });

  it('says the account read and not written apart from one outside the clone, which the gap does not count', async () => {
    // The account failed or was held back: adding it to the clone is no way.
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_IN });
    kept.note(CONTACT, cleaned, payloads);
    const gaps = new SimulationGaps();

    const held = await kept.held('AccountContactRelation', [{ ContactId: FAR }], {
      ...aRun(written({ [FAR]: TARGET_COPY }), [ACCOUNT_IN]),
      gaps,
    });

    expect(held.get(0)?.reason).toBe(notWrittenReason(one(ACCOUNT_IN)));
    expect(gaps.list(new Set())[0]).not.toHaveProperty('detail');
    expect(heldByTheirWhy(held.values(), 'want')).toEqual([
      { count: 1, why: OF_A_PRIVATE_CONTACT },
    ]);
  });

  it('holds back nothing of a contact sent with its account, nor of one private in the source', async () => {
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const { cleaned, payloads } = contacts(
      { id: NEAR, account: ACCOUNT_IN, sent: '001T00000000001AAA' },
      { id: ALONE },
    );
    kept.note(CONTACT, cleaned, payloads);

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: NEAR }, { ContactId: ALONE }],
      aRun(written({ [NEAR]: '003T1', [ALONE]: '003T2' })),
    );

    expect(held.size).toBe(0);
  });

  it('holds back nothing once the run wrote the account the contact went without: the update after it gives it', async () => {
    // A run that reads every object first sends the update that fills the
    // contact's account in once the account is written, before the relations.
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    kept.note(CONTACT, cleaned, payloads);

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      aRun(written({ [FAR]: '003T1', [ACCOUNT_OUT]: '001T9' })),
    );

    expect(held.size).toBe(0);
  });

  it('holds back, of a simulation, the relation of a contact a rule of the target refuses its account to', async () => {
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    kept.note(CONTACT, cleaned, payloads);

    const held = await kept.held('AccountContactRelation', [{ ContactId: FAR }], {
      ...aSimulation(written({ [FAR]: simulatedId(1), [ACCOUNT_OUT]: '001T9' })),
      secondPass: {
        leavesEmpty: (id, field) => id === simulatedId(1) && field === 'AccountId',
      },
    });

    expect(held.get(0)?.reason).toBe(neverGivenReason(one(ACCOUNT_OUT), 'refused'));
    expect(held.get(0)?.reason).toContain('a validation rule of the target refuses the update');
  });

  it('holds back, of a run, the relation of a contact whose account the target refused, and of no contact refused another lookup', async () => {
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const { cleaned, payloads } = contacts(
      { id: FAR, account: ACCOUNT_OUT },
      { id: NEAR, account: ACCOUNT_OUT },
      { id: ALONE, account: ACCOUNT_OUT },
    );
    kept.note(CONTACT, cleaned, payloads);
    kept.refusedByTheTarget('Contact', 'AccountId', '003T1');
    kept.refusedByTheTarget('Contact', 'ReportsToId', '003T2');
    kept.refusedByTheTarget('Case', 'AccountId', '003T3');

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }, { ContactId: NEAR }, { ContactId: ALONE }],
      aRun(written({ [FAR]: '003T1', [NEAR]: '003T2', [ALONE]: '003T3', [ACCOUNT_OUT]: '001T9' })),
    );

    expect([...held.keys()]).toEqual([0]);
    expect(held.get(0)?.reason).toBe(neverGivenReason(one(ACCOUNT_OUT), 'refusedByTheOrg'));
    expect(held.get(0)?.reason).toContain('the target refused the update that gives the contact');
  });

  it.each([
    ['a run', aRun],
    ['a simulation', aSimulation],
  ])(
    'holds back, of %s that writes each object as it reads it, the relation of a contact sent before an account it writes, naming the accounts of the relation and of its contact',
    async (_, of) => {
      // The update that gives the contact its account comes once every object
      // is written, after the relations, which the target refused.
      const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
      const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
      kept.note(CONTACT, cleaned, payloads);
      const gaps = new SimulationGaps();

      const held = await kept.held(
        'AccountContactRelation',
        [{ AccountId: ACCOUNT_IN, ContactId: FAR }],
        {
          ...of(written({ [FAR]: '003T1', [ACCOUNT_OUT]: '001T9' })),
          readsEverythingFirst: false,
          gaps,
        },
      );

      const both = new Set([ACCOUNT_OUT, ACCOUNT_IN]);
      expect([...held]).toEqual([
        [
          0,
          {
            field: 'ContactId',
            parentObject: 'Contact',
            reason: afterTheRelationsReason(both),
            ofAPrivateContact: true,
          },
        ],
      ]);
      expect(afterTheRelationsReason(both)).toMatch(
        new RegExp(`at most a run: ${ACCOUNT_IN}, ${ACCOUNT_OUT}\\.$`),
      );
      // Adding the account to the clone is no way: the clone has it.
      expect(gaps.list(new Set())[0]).toMatchObject({ kind: 'private_contact', rows: 1 });
      expect(gaps.list(new Set())[0]).not.toHaveProperty('detail');
    },
  );

  it('holds back, of a run that writes each object as it reads it, the relation of a contact linked to a copy it sent before its account', async () => {
    // Two rows of the source, one record of the target: the second linked to
    // the copy the first created, which goes without its account as long.
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    kept.note(CONTACT, cleaned, payloads);
    const remapper = written(
      { [FAR]: TARGET_COPY, [ACCOUNT_OUT]: '001T9' },
      { [NEAR]: TARGET_COPY },
    );

    const later = await kept.held('AccountContactRelation', [{ ContactId: NEAR }], {
      ...aRun(remapper),
      readsEverythingFirst: false,
    });
    const first = await kept.held('AccountContactRelation', [{ ContactId: NEAR }], aRun(remapper));

    expect(later.get(0)?.reason).toBe(afterTheRelationsReason(one(ACCOUNT_OUT)));
    expect(first.size).toBe(0);
  });

  it('holds back, of a simulation that upserts and writes each object as it reads it, the relation of a contact the target holds under no key', async () => {
    // Created, as the target holds no contact under its key, it goes without
    // its account until every object is written; one the target holds with
    // an account keeps it, and its relation goes.
    const read = target([{ Id: TARGET_COPY, AccountId: '001T00000000005AAA', Ext__c: 'X-2' }]);
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt');
    const { cleaned, payloads } = contacts(
      { id: FAR, account: ACCOUNT_OUT },
      { id: NEAR, account: ACCOUNT_OUT },
    );
    const sent = [
      { ...payloads[0], Ext__c: 'X-1' },
      { ...payloads[1], Ext__c: 'X-2' },
    ];
    kept.note(CONTACT, cleaned, sent, {
      linkedByTheirValue: new Map(),
      upsertKey: 'Ext__c',
      fields: [],
    });

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }, { ContactId: NEAR }],
      {
        ...aSimulation(
          written({ [FAR]: simulatedId(1), [NEAR]: simulatedId(2), [ACCOUNT_OUT]: '001T9' }),
        ),
        readsEverythingFirst: false,
      },
    );

    expect([...held.keys()]).toEqual([0]);
    expect(held.get(0)?.reason).toBe(afterTheRelationsReason(one(ACCOUNT_OUT)));
  });

  /** A run that writes every field under its own name, but for what `more` says. */
  const asked = (
    more: {
      fieldExclusions?: Record<string, string[]>;
      fieldMappings?: Record<string, Record<string, string>>;
    } = {},
  ) => ({ config: { fieldExclusions: {}, fieldMappings: {}, ...more } });

  it.each([
    ['left out', asked({ fieldExclusions: { Contact: ['AccountId'] } }), 'notWritten'],
    ['renamed', asked({ fieldMappings: { Contact: { AccountId: 'Firm__c' } } }), 'notWritten'],
    ['one the user may not set', asked({ fieldExclusions: { Contact: ['Fax'] } }), 'notSettable'],
    ['one only an insert sets', asked(), 'insertOnly'],
  ] as const)(
    'says why the run never gives a contact its account, AccountId %s, and what to do of it',
    async (_, config, cause) => {
      const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
      const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT, owed: false });
      if (cause === 'insertOnly') {
        cleaned[0]?.nullifiedFks.push({
          field: 'AccountId',
          sourceRefId: ACCOUNT_OUT,
          targetObjects: ['Account'],
          insertOnly: true,
        });
      }
      kept.note(CONTACT, cleaned, payloads);

      const held = await kept.held(
        'AccountContactRelation',
        [{ AccountId: ACCOUNT_OUT, ContactId: FAR }],
        { ...aRun(written({ [FAR]: '003T1', [ACCOUNT_OUT]: '001T9' })), ...config },
      );

      const reason = held.get(0)?.reason ?? '';
      expect(reason).toBe(neverGivenReason(one(ACCOUNT_OUT), cause));
      // Only what the run leaves out is the run's to write: a right the user
      // lacks in the target is given there.
      expect(reason.includes('Let the run write')).toBe(cause === 'notWritten');
      expect(reason.includes('edit')).toBe(cause !== 'notWritten');
    },
  );

  it.each([
    ['a run that reads every object first', true],
    ['a run that writes each object as it reads it', false],
  ])(
    'holds back, in %s, the relation of a contact whose lookup at its written account nothing owes, never leaving it to the platform',
    async (_, first) => {
      // AccountId left out, renamed, or one the target lets nothing set: no
      // second pass gives the contact its account.
      const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
      const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT, owed: false });
      kept.note(CONTACT, cleaned, payloads);
      const rows = [{ AccountId: ACCOUNT_OUT, ContactId: FAR }];

      const held = await kept.held('AccountContactRelation', rows, {
        ...aRun(written({ [FAR]: '003T1', [ACCOUNT_OUT]: '001T9' })),
        readsEverythingFirst: first,
      });

      expect(held.get(0)?.reason).toBe(neverGivenReason(one(ACCOUNT_OUT), 'notSettable'));
      expect(kept.withoutWhatThePlatformWrites(rows, { leaveOutAs: vi.fn() })).toEqual(rows);
    },
  );

  it('leaves to the platform the direct relation of a contact the run gives its account after the relations, noted with what the run leaves to it', async () => {
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    kept.note(CONTACT, cleaned, payloads);
    const rows = [
      { Id: '07k000000000001AAA', AccountId: ACCOUNT_OUT, ContactId: FAR },
      { Id: '07k000000000002AAA', AccountId: ACCOUNT_IN, ContactId: FAR },
    ];
    const left = { leaveOutAs: vi.fn() };

    const held = await kept.held('AccountContactRelation', rows, {
      ...aRun(written({ [FAR]: '003T1', [ACCOUNT_OUT]: '001T9' })),
      readsEverythingFirst: false,
    });
    const toSend = kept.withoutWhatThePlatformWrites(rows, left);

    expect([...held.keys()]).toEqual([1]);
    expect(toSend).toEqual([rows[1]]);
    expect(left.leaveOutAs).toHaveBeenCalledWith(
      'AccountContactRelation',
      '07k000000000001AAA',
      DIRECT_RELATION_LEFT,
    );
    expect(kept.leftAnyToThePlatform()).toBe(true);
  });

  it('tells a simulation the direct relation the platform writes with a contact sent with its account, or given it before the relations', () => {
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const { cleaned, payloads } = contacts(
      { id: NEAR, account: ACCOUNT_IN, sent: '001T1' },
      { id: FAR, account: ACCOUNT_OUT },
    );
    kept.note(CONTACT, cleaned, payloads, { linkedByTheirValue: new Map(), fields: [] });
    const remapper = written({ [NEAR]: '003T1', [FAR]: '003T2', [ACCOUNT_OUT]: '001T9' });
    const ofIt = (row: Record<string, unknown>, first: boolean) =>
      kept.writtenWithTheirContact(row, { remapper, readsEverythingFirst: first });

    expect(ofIt({ AccountId: ACCOUNT_IN, ContactId: NEAR }, false)).toBe(true);
    expect(ofIt({ AccountId: ACCOUNT_OUT, ContactId: NEAR }, false)).toBe(false);
    expect(ofIt({ AccountId: ACCOUNT_OUT, ContactId: FAR }, true)).toBe(true);
    expect(ofIt({ AccountId: ACCOUNT_OUT, ContactId: FAR }, false)).toBe(false);
  });

  it('keeps nothing of the contacts a real run sends with their account, which nothing would read', () => {
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const { cleaned, payloads } = contacts({ id: NEAR, account: ACCOUNT_IN, sent: '001T1' });
    kept.note(CONTACT, cleaned, payloads);

    expect(
      kept.writtenWithTheirContact(
        { AccountId: ACCOUNT_IN, ContactId: NEAR },
        { remapper: written({ [NEAR]: '003T1' }), readsEverythingFirst: false },
      ),
    ).toBe(false);
  });

  it('holds back, by their own index, the relations of contacts brought along without their account, once they are there', async () => {
    const asked = target([{ Id: TARGET_COPY, AccountId: null }]);
    const kept = new PrivateContacts(WITH_RELATIONS, asked, 'tgt');
    const row = (n: number, ContactId: string) => ({
      Id: `07k00000000000${n}AAA`,
      AccountId: ACCOUNT_IN,
      ContactId,
    });
    const rows = [row(1, NEAR), row(2, FAR), row(3, ALONE)];
    const lacking = kept.lackingTheirContact(
      'AccountContactRelation',
      rows,
      written({ [NEAR]: '003T00000000009AAA' }),
    );
    expect([...lacking]).toEqual([rows[1], rows[2]]);

    // One made without its account, the other linked to the record the target held.
    kept.noteParent('Contact', { Id: FAR, AccountId: ACCOUNT_OUT }, { LastName: 'Far' }, false);
    const remapper = written(
      { [NEAR]: '003T00000000009AAA', [FAR]: '003T00000000008AAA' },
      { [ALONE]: TARGET_COPY },
    );
    const held = await kept.heldOf(lacking, rows, aRun(remapper));

    expect([...held].map(([index, { reason }]) => [index, reason])).toEqual([
      [1, outsideTheCloneReason(one(ACCOUNT_OUT))],
      [2, heldWithoutAccountReason(one(TARGET_COPY))],
    ]);
    // Rows left out since keep none of the others from being told by their index.
    const again = await kept.heldOf(lacking, rows.slice(1), aRun(remapper));
    expect([...again.keys()]).toEqual([0, 1]);
  });

  it('asks the target nothing of rows whose contact the run had written, nor of another object', async () => {
    const asked = target();
    const kept = new PrivateContacts(WITH_RELATIONS, asked, 'tgt');
    const remapper = written({}, { [FAR]: TARGET_COPY });
    const rows = [{ Id: '07k000000000001AAA', AccountId: ACCOUNT_IN, ContactId: FAR }];

    for (const object of ['AccountContactRelation', 'Case']) {
      const lacking = kept.lackingTheirContact(
        object,
        rows,
        object === 'Case' ? written({}) : remapper,
      );
      expect(await kept.heldOf(lacking, rows, aRun(remapper))).toEqual(new Map());
    }
    expect(asked.queryRecords).not.toHaveBeenCalled();
  });

  it('asks the target of a contact the run linked to its record, and holds back the relation of one it holds without an account', async () => {
    // Run twice, a clone linked its contact to the copy without an account the
    // first run had left: the relation went, and the target refused it.
    const read = target([{ Id: TARGET_COPY, AccountId: null }]);
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt');
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_IN, sent: '001T7' });
    kept.note(CONTACT, cleaned, payloads);

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      aRun(written({}, { [FAR]: TARGET_COPY })),
    );

    expect(held.get(0)?.reason).toBe(heldWithoutAccountReason(one(TARGET_COPY)));
    expect(read.queryRecords.mock.calls).toEqual([
      ['tgt', `SELECT Id, AccountId FROM Contact WHERE Id IN ('${TARGET_COPY}')`],
    ]);
  });

  it('holds back the relations of two contacts linked to one record of the target, asking it once', async () => {
    // The source repeated a value the target keeps unique: both rows linked
    // to one contact, and only the second's relation was held back.
    const read = target([{ Id: TARGET_COPY, AccountId: null }]);
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt');

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }, { ContactId: NEAR }],
      aRun(written({}, { [FAR]: TARGET_COPY, [NEAR]: TARGET_COPY })),
    );

    expect([...held.keys()]).toEqual([0, 1]);
    expect(read.queryRecords.mock.calls).toEqual([
      ['tgt', `SELECT Id, AccountId FROM Contact WHERE Id IN ('${TARGET_COPY}')`],
    ]);
  });

  it('asks the target of a contact an upsert wrote over, and lets go the relation of one it holds with an account', async () => {
    const read = target([{ Id: TARGET_COPY, AccountId: '001T00000000005AAA' }]);
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt');
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    kept.note(CONTACT, cleaned, payloads);

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      aRun(written({}, {}, { [FAR]: TARGET_COPY })),
    );

    expect(held.size).toBe(0);
    expect(read.queryRecords).toHaveBeenCalledTimes(1);
  });

  it('asks a simulation by the unique value it linked the contact by, its ids its own', async () => {
    const read = target([{ Id: TARGET_COPY, AccountId: null, Ext__c: 'X-1' }]);
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt');
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    const payload = { ...payloads[0], Ext__c: 'X-1' };
    kept.note(CONTACT, cleaned, [payload], {
      linkedByTheirValue: new Map([[payload, 'Ext__c']]),
      fields: [],
    });
    const gaps = new SimulationGaps();

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      aSimulation(written({}, { [FAR]: simulatedId(99) }), gaps),
    );

    expect(held.get(0)?.reason).toBe(heldWithoutAccountReason(one(TARGET_COPY)));
    expect(read.queryRecords.mock.calls[0]?.[1]).toBe(
      "SELECT Id, Ext__c, AccountId FROM Contact WHERE Ext__c IN ('X-1')",
    );
    expect(gaps.list(new Set())[0]?.detail).toEqual({ targetContactsWithoutAccount: 1 });
  });

  it('asks a simulation once of two contacts it links by one value, and holds back both relations', async () => {
    const read = target([{ Id: TARGET_COPY, AccountId: null, Ext__c: 'X-1' }]);
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt');
    const { cleaned, payloads } = contacts(
      { id: FAR, account: ACCOUNT_OUT },
      { id: NEAR, account: ACCOUNT_OUT },
    );
    const sent = payloads.map((payload) => ({ ...payload, Ext__c: 'X-1' }));
    kept.note(CONTACT, cleaned, sent, {
      linkedByTheirValue: new Map(sent.map((payload) => [payload, 'Ext__c'])),
      fields: [],
    });

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }, { ContactId: NEAR }],
      aSimulation(written({}, { [FAR]: simulatedId(1), [NEAR]: simulatedId(1) })),
    );

    expect([...held.keys()]).toEqual([0, 1]);
    expect(read.queryRecords.mock.calls).toEqual([
      ['tgt', "SELECT Id, Ext__c, AccountId FROM Contact WHERE Ext__c IN ('X-1')"],
    ]);
  });

  it('matches a value as the target compares it: in its case, where the field tells case apart', async () => {
    // The target holds `Abc` without an account and `abc` with one.
    const read = {
      queryRecords: vi.fn(async () => [
        { Id: TARGET_COPY, AccountId: null, Ext__c: 'Abc' },
        { Id: '003T00000000002AAA', AccountId: '001T00000000005AAA', Ext__c: 'abc' },
      ]),
    };
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt');
    const { cleaned, payloads } = contacts(
      { id: FAR, account: ACCOUNT_OUT },
      { id: NEAR, account: ACCOUNT_OUT },
    );
    const sent = [
      { ...payloads[0], Ext__c: 'Abc' },
      { ...payloads[1], Ext__c: 'abc' },
    ];
    kept.note(CONTACT, cleaned, sent, {
      linkedByTheirValue: new Map(sent.map((payload) => [payload, 'Ext__c'])),
      fields: [{ name: 'Ext__c', caseSensitive: true }],
    });

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }, { ContactId: NEAR }],
      aSimulation(written({}, { [FAR]: simulatedId(1), [NEAR]: simulatedId(2) })),
    );

    expect([...held.keys()]).toEqual([0]);
    expect(held.get(0)?.reason).toBe(heldWithoutAccountReason(one(TARGET_COPY)));
  });

  it('asks a simulation that would upsert a contact by the key, and lets go the relation of the contact the target holds with an account', async () => {
    // Run on a sandbox copied from the source, an upsert writes over the
    // target's contact, which keeps its account: the run sends the relation,
    // which its dry run had held back, counting the contact created.
    const read = target([{ Id: TARGET_COPY, AccountId: '001T00000000005AAA', Ext__c: 'X-1' }]);
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt');
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    const sent = [{ ...payloads[0], Ext__c: 'X-1' }];
    kept.note(CONTACT, cleaned, sent, {
      linkedByTheirValue: new Map(),
      upsertKey: 'Ext__c',
      fields: [],
    });

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      aSimulation(written({ [FAR]: simulatedId(1) })),
    );

    expect(held.size).toBe(0);
    expect(read.queryRecords.mock.calls[0]?.[1]).toBe(
      "SELECT Id, Ext__c, AccountId FROM Contact WHERE Ext__c IN ('X-1')",
    );
  });

  it('holds back, of a simulation that would upsert, the relation of a contact the target holds none of under the key, or holds without an account', async () => {
    const read = target([{ Id: TARGET_COPY, AccountId: null, Ext__c: 'X-2' }]);
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt');
    const { cleaned, payloads } = contacts(
      { id: FAR, account: ACCOUNT_OUT },
      { id: NEAR, account: ACCOUNT_OUT },
    );
    const sent = [
      { ...payloads[0], Ext__c: 'X-1' },
      { ...payloads[1], Ext__c: 'X-2' },
    ];
    kept.note(CONTACT, cleaned, sent, {
      linkedByTheirValue: new Map(),
      upsertKey: 'Ext__c',
      fields: [],
    });

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }, { ContactId: NEAR }],
      aSimulation(written({ [FAR]: simulatedId(1), [NEAR]: simulatedId(2) })),
    );

    // Created, as the simulation counts it: its account is to add.
    expect(held.get(0)?.reason).toBe(outsideTheCloneReason(one(ACCOUNT_OUT)));
    // Written over: the target's contact holds no account.
    expect(held.get(1)?.reason).toBe(heldWithoutAccountReason(one(TARGET_COPY)));
  });

  it('asks a simulation that upserts by the value it linked the contact by first, the record the run links it to', async () => {
    // Upserted by its External ID, the contact is refused for a unique value
    // the target holds, and linked to that contact: asked by the key, which
    // the target holds none under, the dry run promised the relation.
    const read = {
      queryRecords: vi.fn(async (_org: string, soql: string) =>
        soql.includes('Badge__c') ? [{ Id: TARGET_COPY, AccountId: null, Badge__c: 'B-1' }] : [],
      ),
    };
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt');
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    const sent = [{ ...payloads[0], Ext__c: 'X-1', Badge__c: 'B-1' }];
    kept.note(CONTACT, cleaned, sent, {
      linkedByTheirValue: new Map([[sent[0], 'Badge__c']]),
      upsertKey: 'Ext__c',
      fields: [],
    });

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      aSimulation(written({}, { [FAR]: simulatedId(1) })),
    );

    expect(held.get(0)?.reason).toBe(heldWithoutAccountReason(one(TARGET_COPY)));
    expect(read.queryRecords.mock.calls.map(([, soql]) => soql)).toEqual([
      "SELECT Id, Badge__c, AccountId FROM Contact WHERE Badge__c IN ('B-1')",
    ]);
  });

  it('matches the key of an upsert whatever its case where the describe does not say, as an External ID compares', async () => {
    // The describe says case of a unique field only: of an External ID that
    // is not unique it says nothing, and the upsert matches `x-1` for `X-1`.
    const read = {
      queryRecords: vi.fn(async () => [
        { Id: TARGET_COPY, AccountId: '001T00000000005AAA', Ext__c: 'x-1' },
      ]),
    };
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt');
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    const sent = [{ ...payloads[0], Ext__c: 'X-1' }];
    kept.note(CONTACT, cleaned, sent, {
      linkedByTheirValue: new Map(),
      upsertKey: 'Ext__c',
      fields: [],
    });

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      aSimulation(written({ [FAR]: simulatedId(1) })),
    );

    expect(held.size).toBe(0);
  });

  it('indexes again the copies it created once later contacts are noted, after a first page of relations', async () => {
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const first = contacts({ id: FAR, account: ACCOUNT_OUT });
    kept.note(CONTACT, first.cleaned, first.payloads);
    const remapper = written({ [FAR]: TARGET_COPY }, { [NEAR]: TARGET_COPY });
    await kept.held('AccountContactRelation', [{ ContactId: NEAR }], aRun(remapper));

    const later = contacts({ id: ALONE, account: ACCOUNT_OUT });
    kept.note(CONTACT, later.cleaned, later.payloads);
    remapper.add(ALONE, '003T00000000002AAA');
    remapper.addExisting('003000000000004AAA', '003T00000000002AAA');
    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: '003000000000004AAA' }],
      aRun(remapper),
    );

    expect(held.get(0)?.reason).toBe(outsideTheCloneReason(one(ACCOUNT_OUT)));
  });

  it('holds back the relation of a contact linked to a copy the run created without an account, asking nothing', async () => {
    // Two contacts of the source hold one unique value: the second is linked
    // to the first's copy, which went in without its account.
    const read = target();
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt');
    const { cleaned, payloads } = contacts(
      { id: FAR, account: ACCOUNT_OUT },
      { id: NEAR, account: ACCOUNT_OUT },
    );
    kept.note(CONTACT, cleaned, payloads);

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: NEAR }],
      aRun(written({ [FAR]: TARGET_COPY }, { [NEAR]: TARGET_COPY })),
    );

    expect(held.get(0)?.reason).toBe(outsideTheCloneReason(one(ACCOUNT_OUT)));
    expect(read.queryRecords).not.toHaveBeenCalled();
  });

  it('remembers no more contacts sent without their account than its bound, and lets the relation of one past it go, for the target to answer', async () => {
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt', 1);
    const { cleaned, payloads } = contacts(
      { id: FAR, account: ACCOUNT_OUT },
      { id: ALONE, account: ACCOUNT_OUT },
    );
    kept.note(CONTACT, cleaned, payloads);

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }, { ContactId: ALONE }],
      aRun(written({ [FAR]: TARGET_COPY, [ALONE]: '003T00000000002AAA' })),
    );

    expect([...held.keys()]).toEqual([0]);
  });

  it('remembers no more contacts a simulation sends with their account than its bound, and leaves the direct relation of one past it counted as inserted', () => {
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt', 1);
    const { cleaned, payloads } = contacts(
      { id: NEAR, account: ACCOUNT_IN, sent: '001T1' },
      { id: FAR, account: ACCOUNT_IN, sent: '001T1' },
    );
    kept.note(CONTACT, cleaned, payloads, { linkedByTheirValue: new Map(), fields: [] });
    const run = {
      remapper: written({ [NEAR]: simulatedId(1), [FAR]: simulatedId(2) }),
      readsEverythingFirst: true,
    };

    const withTheirContact = [NEAR, FAR].map((contact) =>
      kept.writtenWithTheirContact({ AccountId: ACCOUNT_IN, ContactId: contact }, run),
    );

    expect(withTheirContact).toEqual([true, false]);
  });

  it('remembers the unique value of no more contacts than its bound, and lets the relation of one past it go unasked', async () => {
    const read = target([
      { Id: TARGET_COPY, AccountId: null, Badge__c: 'B-1' },
      { Id: '003T00000000002AAA', AccountId: null, Badge__c: 'B-2' },
    ]);
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt', 1);
    const { cleaned } = contacts({ id: NEAR }, { id: FAR });
    const sent = [{ Badge__c: 'B-1' }, { Badge__c: 'B-2' }];
    kept.note(CONTACT, cleaned, sent, {
      linkedByTheirValue: new Map(sent.map((payload) => [payload, 'Badge__c'])),
      fields: [],
    });

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: NEAR }, { ContactId: FAR }],
      aSimulation(written({}, { [NEAR]: simulatedId(1), [FAR]: simulatedId(2) })),
    );

    expect([...held.keys()]).toEqual([0]);
    expect(read.queryRecords.mock.calls.map(([, soql]) => soql)).toEqual([
      "SELECT Id, Badge__c, AccountId FROM Contact WHERE Badge__c IN ('B-1')",
    ]);
  });

  it('remembers the upsert key of no more contacts than its bound, and holds the relation of one past it as of a contact created', async () => {
    const read = target([{ Id: TARGET_COPY, AccountId: '001T00000000005AAA', Ext__c: 'X-2' }]);
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt', 1);
    // The first is private in the source: it takes the one place of a key,
    // none of a contact sent without its account.
    const { cleaned } = contacts({ id: NEAR }, { id: FAR, account: ACCOUNT_OUT });
    kept.note(CONTACT, cleaned, [{ Ext__c: 'X-1' }, { Ext__c: 'X-2' }], {
      linkedByTheirValue: new Map(),
      upsertKey: 'Ext__c',
      fields: [],
    });

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      aSimulation(written({ [NEAR]: simulatedId(1), [FAR]: simulatedId(2) })),
    );

    expect(held.get(0)?.reason).toBe(outsideTheCloneReason(one(ACCOUNT_OUT)));
    expect(read.queryRecords).not.toHaveBeenCalled();
  });

  it('counts in its gap no more contacts of the target than its bound, and every relation held back', async () => {
    const other = '003T00000000002AAA';
    const read = target([
      { Id: TARGET_COPY, AccountId: null },
      { Id: other, AccountId: null },
    ]);
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt', 1);
    const gaps = new SimulationGaps();

    await kept.held('AccountContactRelation', [{ ContactId: NEAR }, { ContactId: FAR }], {
      ...aRun(written({}, { [NEAR]: TARGET_COPY, [FAR]: other })),
      gaps,
    });

    expect(gaps.list(new Set())).toEqual([
      expect.objectContaining({ rows: 2, detail: { targetContactsWithoutAccount: 1 } }),
    ]);
  });

  it('lets the relation go when the target will not say, for it to answer, and says once it was not checked', async () => {
    // The dry run promised the relation, and the run had it refused, without
    // a word that the target had not been read.
    const kept = new PrivateContacts(
      WITH_RELATIONS,
      { queryRecords: vi.fn(async () => Promise.reject(new Error('INVALID_SESSION_ID'))) },
      'tgt',
    );
    const errors: ExecutionObjectError[] = [];
    const run = { ...aRun(written({}, { [FAR]: TARGET_COPY })), errors };

    for (const page of [1, 2]) {
      const held = await kept.held('AccountContactRelation', [{ ContactId: FAR }], run);
      expect(held.size, `page ${page}`).toBe(0);
    }

    expect(errors).toEqual([
      {
        objectApiName: 'AccountContactRelation',
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: 'Not checked: whether their contacts have an account in the target',
            messages: [
              'The target did not let 1 contact(s) it holds be read (INVALID_SESSION_ID), and it ' +
                'refuses the relation of a contact without an account: those of such a contact ' +
                'fail as they are written.',
            ],
          },
        ],
      },
    ]);
  });

  it('forgets a contact a later row sends with its account', async () => {
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const first = contacts({ id: FAR, account: ACCOUNT_OUT });
    const again = contacts({ id: FAR, account: ACCOUNT_OUT, sent: '001T9' });
    kept.note(CONTACT, first.cleaned, first.payloads);
    kept.note(CONTACT, again.cleaned, again.payloads);

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      aRun(written({ [FAR]: '003T1' })),
    );

    expect(held.size).toBe(0);
  });

  it('keeps nothing of a run that writes no relation, notes only contacts, and holds back only relations', async () => {
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    const none = new PrivateContacts(WITHOUT_RELATIONS, target(), 'tgt');
    none.note(CONTACT, cleaned, payloads);
    const leads = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    leads.note({ objectApiName: 'Lead' }, cleaned, payloads);
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    kept.note(CONTACT, cleaned, payloads);
    const run = aRun(written({ [FAR]: '003T1' }));

    expect((await none.held('AccountContactRelation', [{ ContactId: FAR }], run)).size).toBe(0);
    expect((await leads.held('AccountContactRelation', [{ ContactId: FAR }], run)).size).toBe(0);
    expect((await kept.held('Case', [{ ContactId: FAR }], run)).size).toBe(0);
    expect((await kept.held('AccountContactRelation', [{ ContactId: FAR }], run)).size).toBe(1);
  });
});

describe('PrivateContacts, of a run taken up', () => {
  const COPY_OF_FAR = '003T00000000002AAA';
  const COPY_OF_NEAR = '003T00000000003AAA';

  /** What the run wrote: the contacts an earlier part created, and the records named. */
  function takenUp(
    earlier: Record<string, string>,
    written: Record<string, string> = {},
  ): RunWrites {
    const all: Record<string, string | undefined> = { ...earlier, ...written };
    return {
      get: (sourceId: string) => all[sourceId],
      isCreated: (sourceId: string) => sourceId in written,
      wasCreated: (sourceId: string) => sourceId in all,
    };
  }

  /** The journal of the earlier part: the lookups at their account its contacts were sent without. */
  function journal(...owed: Array<{ contact: string; copy: string; account: string }>) {
    const store = ForgeRunStore.open(memoryRunFile());
    for (const { contact, copy, account } of owed) {
      store.owe({
        objectApiName: 'Contact',
        newId: copy,
        sourceId: contact,
        fieldName: 'AccountId',
        sourceRefId: account,
      });
    }
    store.flush();
    return store;
  }

  const ofARun = (remapper: RunWrites, store: ForgeRunStore, first = true) => ({
    remapper,
    idsRead: new Set<string>(),
    simulated: null,
    readsEverythingFirst: first,
    gaps: null,
    store,
  });

  it('holds back the relation of a contact an earlier part sent without an account outside the clone, as one part would', async () => {
    // Stopped once its contacts were in and taken up, a run sent the
    // relation of a contact written without its account, and the target
    // refused it.
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const store = journal({ contact: FAR, copy: COPY_OF_FAR, account: ACCOUNT_OUT });

    const held = await kept.held(
      'AccountContactRelation',
      [{ AccountId: ACCOUNT_IN, ContactId: FAR }],
      ofARun(takenUp({ [FAR]: COPY_OF_FAR }), store),
    );

    expect(held.get(0)?.reason).toBe(outsideTheCloneReason(one(ACCOUNT_OUT)));
  });

  it('lets go the relation once a part gave the contact its account, and holds nothing of a run without a journal', async () => {
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const store = journal(
      { contact: FAR, copy: COPY_OF_FAR, account: ACCOUNT_OUT },
      { contact: NEAR, copy: COPY_OF_NEAR, account: ACCOUNT_OUT },
    );
    store.patched(COPY_OF_FAR, 'AccountId');
    const remapper = takenUp({ [FAR]: COPY_OF_FAR, [NEAR]: COPY_OF_NEAR });

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }, { ContactId: NEAR }],
      ofARun(remapper, store),
    );
    const withoutJournal = await new PrivateContacts(WITH_RELATIONS, target(), 'tgt').held(
      'AccountContactRelation',
      [{ ContactId: NEAR }],
      aRun(written({})),
    );

    expect([...held.keys()]).toEqual([1]);
    expect(withoutJournal.size).toBe(0);
  });

  it('holds back, as one part would, the relation of an earlier contact whose account the run writes, in a run that gives it only after the relations', async () => {
    const store = journal({ contact: FAR, copy: COPY_OF_FAR, account: ACCOUNT_OUT });
    const remapper = takenUp({ [FAR]: COPY_OF_FAR }, { [ACCOUNT_OUT]: '001T9' });

    const late = await new PrivateContacts(WITH_RELATIONS, target(), 'tgt').held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      ofARun(remapper, store, false),
    );
    const first = await new PrivateContacts(WITH_RELATIONS, target(), 'tgt').held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      ofARun(remapper, store, true),
    );

    expect(late.get(0)?.reason).toBe(afterTheRelationsReason(one(ACCOUNT_OUT)));
    expect(first.size).toBe(0);
  });

  it('reads of the journal only what a contact owes at its account, once for the run', async () => {
    const store = journal({ contact: FAR, copy: COPY_OF_FAR, account: ACCOUNT_OUT });
    store.owe({
      objectApiName: 'Contact',
      newId: COPY_OF_NEAR,
      sourceId: NEAR,
      fieldName: 'ReportsToId',
      sourceRefId: FAR,
    });
    store.owe(
      {
        objectApiName: 'Contact',
        newId: COPY_OF_NEAR,
        sourceId: NEAR,
        fieldName: 'AccountId',
        sourceRefId: ACCOUNT_OUT,
      },
      true,
    );
    store.flush();
    const pages = vi.spyOn(store, 'owedPages');
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const remapper = takenUp({ [FAR]: COPY_OF_FAR, [NEAR]: COPY_OF_NEAR });

    const owed = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      ofARun(remapper, store),
    );
    const notOwed = await kept.held(
      'AccountContactRelation',
      [{ ContactId: NEAR }],
      ofARun(remapper, store),
    );

    expect(owed.size).toBe(1);
    expect(notOwed.size).toBe(0);
    expect(pages).toHaveBeenCalledTimes(1);
  });

  it('reads the journal again once a read of it failed, never taking the failure for a journal that owes nothing', async () => {
    // Kept before the read, the empty memory a failed read left was taken for
    // read: the next page sent the relation of a contact without an account,
    // and the target refused it.
    const store = journal({ contact: FAR, copy: COPY_OF_FAR, account: ACCOUNT_OUT });
    const pages = vi.spyOn(store, 'owedPages').mockImplementationOnce(() => {
      throw new Error('EIO: i/o error, read');
    });
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');
    const remapper = takenUp({ [FAR]: COPY_OF_FAR });

    await expect(
      kept.held('AccountContactRelation', [{ ContactId: FAR }], ofARun(remapper, store)),
    ).rejects.toThrow('EIO: i/o error, read');
    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      ofARun(remapper, store),
    );

    expect(held.get(0)?.reason).toBe(outsideTheCloneReason(one(ACCOUNT_OUT)));
    expect(pages).toHaveBeenCalledTimes(2);
  });

  it('asks the target of an earlier contact the bound of the read left out, and holds back the relation of one it holds without an account', async () => {
    // Bounded, the read is not the whole journal: a contact it did not keep
    // is no contact that owes nothing.
    const read = target([
      { Id: COPY_OF_NEAR, AccountId: null },
      { Id: TARGET_COPY, AccountId: '001T00000000005AAA' },
    ]);
    const store = journal(
      { contact: FAR, copy: COPY_OF_FAR, account: ACCOUNT_OUT },
      { contact: NEAR, copy: COPY_OF_NEAR, account: ACCOUNT_OUT },
    );
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt', 1);
    const remapper = takenUp({ [FAR]: COPY_OF_FAR, [NEAR]: COPY_OF_NEAR, [ALONE]: TARGET_COPY });

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }, { ContactId: NEAR }, { ContactId: ALONE }],
      ofARun(remapper, store),
    );

    expect(held.get(0)?.reason).toBe(outsideTheCloneReason(one(ACCOUNT_OUT)));
    expect(held.get(1)?.reason).toBe(heldWithoutAccountReason(one(COPY_OF_NEAR)));
    expect(held.has(2)).toBe(false);
    expect(read.queryRecords.mock.calls).toEqual([
      [
        'tgt',
        `SELECT Id, AccountId FROM Contact WHERE Id IN ('${COPY_OF_NEAR}', '${TARGET_COPY}')`,
      ],
    ]);
  });

  it('asks the target nothing of an earlier contact when the read kept the whole journal', async () => {
    const read = target([{ Id: TARGET_COPY, AccountId: null }]);
    const store = journal({ contact: FAR, copy: COPY_OF_FAR, account: ACCOUNT_OUT });
    const kept = new PrivateContacts(WITH_RELATIONS, read, 'tgt');

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: ALONE }],
      ofARun(takenUp({ [FAR]: COPY_OF_FAR, [ALONE]: TARGET_COPY }), store),
    );

    expect(held.size).toBe(0);
    expect(read.queryRecords).not.toHaveBeenCalled();
  });

  it('reads a journal of 100 000 owed lookups once, in pages', async () => {
    // A run of a hundred thousand contacts each sent before its account: the
    // journal is read a page at a time, and each line once.
    const store = ForgeRunStore.open(memoryRunFile());
    const contactAt = (n: number) => `003${String(n).padStart(12, '0')}AAA`;
    for (let n = 0; n < 100_000; n++) {
      store.owe({
        objectApiName: 'Contact',
        newId: `003T${String(n).padStart(11, '0')}AAA`,
        sourceId: contactAt(n),
        fieldName: 'AccountId',
        sourceRefId: ACCOUNT_OUT,
      });
    }
    store.flush();
    const remapper: RunWrites = {
      get: (sourceId: string) => (sourceId.startsWith('003') ? 'copy' : undefined),
      isCreated: () => false,
      wasCreated: () => true,
    };
    const rows = Array.from({ length: 2_000 }, (_, n) => ({ ContactId: contactAt(n * 50) }));
    const kept = new PrivateContacts(WITH_RELATIONS, target(), 'tgt');

    const worked = cpuTimer();
    const held = await kept.held('AccountContactRelation', rows, ofARun(remapper, store));
    const again = await kept.held('AccountContactRelation', rows, ofARun(remapper, store));

    expect(held.size).toBe(2_000);
    expect(again.size).toBe(2_000);
    expect(worked()).toBeLessThan(10_000);
  });
});

describe('what a line says of the rows held back', () => {
  const parent = { field: 'ParentId', parentObject: 'Account' };
  const relation = {
    field: 'ContactId',
    parentObject: 'Contact',
    reason: outsideTheCloneReason(one(ACCOUNT_OUT)),
    ofAPrivateContact: true as const,
  };
  const ofNobody = { field: 'RelationId', parentObject: 'User', reason: 'nobody there' };

  it('counts the relations of contacts without an account apart from the rows that want their parent', () => {
    expect(
      heldByTheirWhy([parent, relation, parent], 'held back for want of their parent'),
    ).toEqual([
      { count: 2, why: 'held back for want of their parent' },
      { count: 1, why: OF_A_PRIVATE_CONTACT },
    ]);
    expect(heldByTheirWhy([], 'held back for want of their parent')).toEqual([]);
  });

  it('counts the rows naming a user the target has nobody for apart, with the way out', () => {
    expect(heldByTheirWhy([ofNobody, parent, ofNobody], 'want')).toEqual([
      { count: 1, why: 'want' },
      { count: 2, why: OF_NOBODY_THERE },
    ]);
    // One held back for a user the run was to write names a parent as any other.
    expect(heldByTheirWhy([{ field: 'UserId', parentObject: 'User' }], 'want')).toEqual([
      { count: 1, why: 'want' },
    ]);
    expect(everyRecordHeldBack([ofNobody])).toBe(`every record is ${OF_NOBODY_THERE}.`);
    expect(everyRecordOfThePagesHeldBack(['want', OF_NOBODY_THERE])).toBe(
      `every record points at a parent this run did not write, or is ${OF_NOBODY_THERE}.`,
    );
  });

  it('counts the parents read for rows that do not go in apart, and says so of a table of them alone', () => {
    const alone = { ...parent, reason: 'read for a relation held back', forNobody: true as const };

    expect(heldByTheirWhy([alone, parent, relation, ofNobody, alone], 'want')).toEqual([
      { count: 1, why: 'want' },
      { count: 1, why: OF_A_PRIVATE_CONTACT },
      { count: 1, why: OF_NOBODY_THERE },
      { count: 2, why: FOR_NOBODY },
    ]);
    // Said to point at a parent the run did not write, a contact whose account is there.
    expect(everyRecordHeldBack([alone])).toBe(
      'every record was read for records that do not go in.',
    );
    expect(everyRecordHeldBack([alone, parent])).toBe(
      'every record points at a parent this run did not write, or was read for records that do ' +
        'not go in.',
    );
  });

  it('says why every row of an object read page by page was held back, from the reasons its pages counted', () => {
    // Said of every reason as wanting a parent, the line of a clone of whole
    // tables whose relations were all held back for their contacts said
    // "every record points at a parent this run did not write".
    const want = 'held back for want of their parent';
    expect(everyRecordOfThePagesHeldBack([OF_A_PRIVATE_CONTACT])).toBe(
      everyRecordHeldBack([relation]),
    );
    expect(everyRecordOfThePagesHeldBack([want])).toBe(everyRecordHeldBack([parent]));
    expect(everyRecordOfThePagesHeldBack([want, OF_A_PRIVATE_CONTACT])).toBe(
      everyRecordHeldBack([parent, relation]),
    );
  });

  it('says why every row was held back, as the line that ends the object says it', () => {
    expect(everyRecordHeldBack([parent])).toBe(
      'every record points at a parent this run did not write.',
    );
    expect(everyRecordHeldBack([relation])).toBe(
      'every record is a relation of a contact without an account in the target, which refuses it.',
    );
    expect(everyRecordHeldBack([parent, relation])).toBe(
      'every record points at a parent this run did not write, or is a relation of a contact ' +
        'without an account in the target, which refuses it.',
    );
  });
});

describe('PrivateContacts, what a simulation knows of the contact of each relation', () => {
  const ACCOUNT = { objectApiName: 'Account' };
  const [ACME, BETA] = ['001T00000000001AAA', '001T00000000002AAA'];

  /** A simulation that linked NEAR, and both its accounts, by a value of theirs the target holds. */
  function linkedByValues(
    queryRecords: (org: string, soql: string) => Promise<Record<string, unknown>[]>,
  ) {
    const kept = new PrivateContacts(WITH_RELATIONS, { queryRecords }, 'tgt');
    const fields = [{ name: 'Email__c' }, { name: 'Code__c' }];
    const accounts = [{ Code__c: 'IN' }, { Code__c: 'OUT' }];
    kept.note(
      ACCOUNT,
      [ACCOUNT_IN, ACCOUNT_OUT].map((Id) => ({ source: { Id } })),
      accounts,
      { linkedByTheirValue: new Map(accounts.map((payload) => [payload, 'Code__c'])), fields },
    );
    const near = { AccountId: 'simulated', Email__c: 'near@acme.test' };
    kept.note(CONTACT, [{ source: { Id: NEAR, AccountId: ACCOUNT_IN } }], [near], {
      linkedByTheirValue: new Map([[near, 'Email__c']]),
      fields,
    });
    const errors: ExecutionObjectError[] = [];
    const run = {
      remapper: written(
        {},
        { [NEAR]: simulatedId(1), [ACCOUNT_IN]: simulatedId(2), [ACCOUNT_OUT]: simulatedId(3) },
      ),
      readsEverythingFirst: true,
      simulated: { has: (id: string) => id.startsWith('003SIM') },
      errors,
    };
    return { kept, run, errors };
  }

  const RELATIONS = [
    { Id: '07k1', AccountId: ACCOUNT_IN, ContactId: NEAR, IsDirect: true },
    { Id: '07k2', AccountId: ACCOUNT_OUT, ContactId: NEAR, IsDirect: false },
  ];

  it('names the target’s contact and account of a relation it holds both of, asked once', async () => {
    const queryRecords = vi.fn(async (_org: string, soql: string) =>
      selectRows(
        {
          Contact: [{ Id: TARGET_COPY, AccountId: ACME, Email__c: 'near@acme.test' }],
          Account: [
            { Id: ACME, Code__c: 'IN' },
            { Id: BETA, Code__c: 'OUT' },
          ],
        },
        soql,
      ),
    );
    const { kept, run, errors } = linkedByValues(queryRecords);

    const known = await kept.simulatedContacts(RELATIONS, run);
    const again = await kept.simulatedContacts(RELATIONS, run);

    expect([...known]).toEqual([
      [0, { id: TARGET_COPY, account: ACME, written: false }],
      [1, { id: TARGET_COPY, account: BETA, written: false }],
    ]);
    expect(again).toEqual(known);
    expect(queryRecords).toHaveBeenCalledTimes(2);
    expect(errors).toEqual([]);
  });

  it('knows nothing of a relation with an account the target holds none of', async () => {
    const { kept, run } = linkedByValues(async (_org, soql) =>
      selectRows(
        {
          Contact: [{ Id: TARGET_COPY, AccountId: ACME, Email__c: 'near@acme.test' }],
          Account: [{ Id: ACME, Code__c: 'IN' }],
        },
        soql,
      ),
    );

    const known = await kept.simulatedContacts(RELATIONS, run);

    expect([...known.keys()]).toEqual([0]);
  });

  it('says, once, that it could not check where the target does not let its accounts be read', async () => {
    const { kept, run, errors } = linkedByValues(async (_org, soql) => {
      if (soql.includes('FROM Account')) throw new Error('INSUFFICIENT_ACCESS: no');
      return [{ Id: TARGET_COPY, AccountId: ACME, Email__c: 'near@acme.test' }];
    });

    const known = await kept.simulatedContacts(RELATIONS, run);
    await kept.simulatedContacts(RELATIONS, run);

    // Its own relation is told by the contact; the other counts as inserted.
    expect([...known]).toEqual([[0, { id: TARGET_COPY }]]);
    expect(errors).toHaveLength(1);
    expect(errors[0].samples[0].messages[0]).toBe(
      'The target did not let 2 account(s) be read (INSUFFICIENT_ACCESS: no): a relation it ' +
        'holds of one of them is counted among those to insert, and the run links to it.',
    );
    // The page of the results says both in its own language.
    const [{ recordSummary, messages }] = errors[0].samples;
    expect(runTitleWords(recordSummary)?.key).toBe('runNotes.title.heldNotChecked');
    expect(runNoteWords(messages[0])?.words).toEqual([
      {
        key: 'runNotes.forge.relationsCountedAsNew',
        params: { count: 2, why: 'INSUFFICIENT_ACCESS: no' },
      },
    ]);
  });
});

describe('a relation held back with its contact, as the panel is told it', () => {
  it.each([
    ['outside the clone', false, 'contactLeftOut'],
    ['read and not written', true, 'contactLeftOutRead'],
  ])('says why, the account of the contact %s', (_, read, key) => {
    const reason = contactLeftOutReason(new Set([ACCOUNT_OUT]), read);
    expect(runNoteWords(`Not written: ${reason}`)?.words).toEqual([
      {
        key: `runNotes.forge.relation.${key}`,
        params: { refusal: PRIVATE_CONTACT_REFUSAL, names: ACCOUNT_OUT },
      },
    ]);
  });
});
