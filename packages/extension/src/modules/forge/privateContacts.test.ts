import { describe, it, expect, vi } from 'vitest';
import { forgeGapId } from '@sandforge/shared';
import {
  OF_A_PRIVATE_CONTACT,
  PrivateContacts,
  everyRecordHeldBack,
  heldByTheirWhy,
  heldWithoutAccountReason,
  notWrittenReason,
  outsideTheCloneReason,
} from './privateContacts.js';
import { IdRemapper } from './IdRemapper.js';
import { SimulationGaps } from './stages/SimulationGaps.js';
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
function contacts(...rows: Array<{ id: string; account?: string; sent?: string }>) {
  return {
    cleaned: rows.map(({ id, account }) => ({
      source: { Id: id, ...(account !== undefined ? { AccountId: account } : {}) },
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

/** What `held` is told of a run that is no simulation. */
function aRun(remapper: IdRemapper, idsRead: string[] = []) {
  return { remapper, idsRead: new Set(idsRead), simulated: null, gaps: null };
}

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
          reason: outsideTheCloneReason(ACCOUNT_OUT),
          ofAPrivateContact: true,
        },
      ],
    ]);
    expect(outsideTheCloneReason(ACCOUNT_OUT)).toContain(
      `the Account ${ACCOUNT_OUT} its AccountId`,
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

    expect(held.get(0)?.reason).toBe(notWrittenReason(ACCOUNT_IN));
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

    expect(held.get(0)?.reason).toBe(heldWithoutAccountReason(TARGET_COPY));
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
    kept.note(CONTACT, cleaned, [payload], new Map([[payload, 'Ext__c']]));
    const gaps = new SimulationGaps();

    const held = await kept.held('AccountContactRelation', [{ ContactId: FAR }], {
      remapper: written({}, { [FAR]: '003000000000099SIM' }),
      idsRead: new Set<string>(),
      simulated: {},
      gaps,
    });

    expect(held.get(0)?.reason).toBe(heldWithoutAccountReason(TARGET_COPY));
    expect(read.queryRecords.mock.calls[0]?.[1]).toBe(
      "SELECT Id, Ext__c, AccountId FROM Contact WHERE Ext__c IN ('X-1')",
    );
    expect(gaps.list(new Set())[0]?.detail).toEqual({ targetContactsWithoutAccount: 1 });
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

    expect(held.get(0)?.reason).toBe(outsideTheCloneReason(ACCOUNT_OUT));
    expect(read.queryRecords).not.toHaveBeenCalled();
  });

  it('lets the relation go when the target will not say, for it to answer', async () => {
    const kept = new PrivateContacts(
      WITH_RELATIONS,
      { queryRecords: vi.fn(async () => Promise.reject(new Error('INVALID_SESSION_ID'))) },
      'tgt',
    );

    const held = await kept.held(
      'AccountContactRelation',
      [{ ContactId: FAR }],
      aRun(written({}, { [FAR]: TARGET_COPY })),
    );

    expect(held.size).toBe(0);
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

describe('what a line says of the rows held back', () => {
  const parent = { field: 'ParentId', parentObject: 'Account' };
  const relation = {
    field: 'ContactId',
    parentObject: 'Contact',
    reason: outsideTheCloneReason(ACCOUNT_OUT),
    ofAPrivateContact: true as const,
  };

  it('counts the relations of contacts without an account apart from the rows that want their parent', () => {
    expect(
      heldByTheirWhy([parent, relation, parent], 'held back for want of their parent'),
    ).toEqual([
      { count: 2, why: 'held back for want of their parent' },
      { count: 1, why: OF_A_PRIVATE_CONTACT },
    ]);
    expect(heldByTheirWhy([], 'held back for want of their parent')).toEqual([]);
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
