import { describe, expect, it } from 'vitest';
import type { ConflictStrategy, SyncObjectConfig } from '@sandforge/shared';
import { PersonAccountOrg, type OrgRow } from '../../test/personAccountOrg.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import type { ChangeEvent } from './changeEvent.js';
import {
  OwnWriteLedger,
  RealtimeApplier,
  type ApplyPlan,
  type OrgReader,
} from './RealtimeApplier.js';

/*
 * The changes of the contacts of person accounts, which the platform writes
 * with their account: the target refuses one sent as a record of its own, and
 * the deletion of one by itself.
 */

const ADA = '001000000000002AAA';
const ADA_CONTACT = '003000000000002AAA';
const BEFORE = '2026-10-13T08:00:00.000+0000';
const COMMIT = Date.parse('2026-10-13T09:00:00.000Z');
const AFTER = '2026-10-13T09:00:05.000+0000';
const LATER = '2026-10-13T11:00:00.000+0000';
const SESSION_USER = '005000000000002AAA';
const COLLEAGUE = '005000000000003AAA';

/** An org as a session reads it, whole records included. */
function readerOf(org: PersonAccountOrg): OrgReader {
  return {
    describe: async (object) => org.describe(object),
    query: async (soql) => {
      const object = / FROM (\w+)/.exec(soql)?.[1] ?? '';
      const every = org
        .describe(object)
        .fields.map(({ name }) => name)
        .join(', ');
      return org.query(soql.replace('FIELDS(ALL)', every).replace(/ LIMIT \d+$/, ''));
    },
  };
}

/** The source: Ada, a person account and her contact. */
function sourceOrg(over: OrgRow = {}): PersonAccountOrg {
  const org = new PersonAccountOrg();
  org.now = BEFORE;
  org.held.set(ADA, {
    object: 'Account',
    LastName: 'Lovelace',
    Number__c: 'A-2',
    IsPersonAccount: true,
    PersonContactId: ADA_CONTACT,
  });
  org.held.set(ADA_CONTACT, {
    object: 'Contact',
    LastName: 'Lovelace',
    Level__c: 'Gold',
    Key__c: 'K-2',
    AccountId: ADA,
    IsPersonAccount: true,
    ...over,
  });
  return org;
}

/** Sync's write path, onto the fake org. */
function writerOf(org: PersonAccountOrg) {
  return async (config: SyncObjectConfig, records: OrgRow[]) => {
    const { objectApiName, operation, externalIdField = 'Id' } = config;
    let outcomes: OperationOutcome[];
    if (operation === 'delete') {
      outcomes = await org.delete(
        objectApiName,
        records.map(({ Id }) => String(Id)),
      );
    } else if (operation === 'upsert') {
      outcomes = await org.upsert(objectApiName, externalIdField, records);
    } else outcomes = await org.update(objectApiName, records);
    return { outcomes, notes: [] };
  };
}

const planOf = (objectApiName: string, keyField: string, over: Partial<ApplyPlan> = {}) => ({
  objectApiName,
  keyField,
  keySource: keyField,
  fieldMappings: [],
  addOnFields: [],
  transformRules: [],
  applyDeletes: true,
  ...over,
});

function applierOf(
  source: PersonAccountOrg,
  target: PersonAccountOrg,
  over: {
    plan?: ApplyPlan;
    strategy?: ConflictStrategy;
    accounts?: ApplyPlan;
    ownWrites?: OwnWriteLedger;
  } = {},
): RealtimeApplier {
  return new RealtimeApplier(over.plan ?? planOf('Contact', 'Key__c'), {
    source: readerOf(source),
    target: readerOf(target),
    write: writerOf(target),
    conflictStrategy: over.strategy ?? 'newest_wins',
    ownWrites: over.ownWrites ?? new OwnWriteLedger(),
    user: async () => SESSION_USER,
    ...(over.accounts ? { accountKey: over.accounts } : {}),
  });
}

const change = (changeType: string, values: OrgRow, over: Partial<ChangeEvent> = {}) =>
  ({
    channel: '/data/ContactChangeEvent',
    replayId: 10,
    objectApiName: 'Contact',
    changeType,
    recordIds: [ADA_CONTACT],
    commitTimestamp: COMMIT,
    commitUser: '005000000000001AAA',
    transactionKey: 'txn',
    changeOrigin: '',
    changedFieldNames: Object.keys(values),
    values,
    ...over,
  }) satisfies ChangeEvent;

/** What the source publishes of Ada's contact as she is created. */
const CREATED = change('CREATE', {
  LastName: 'Lovelace',
  Level__c: 'Gold',
  Key__c: 'K-2',
  AccountId: ADA,
  IsPersonAccount: true,
});
const BY_NUMBER = planOf('Account', 'Number__c');

describe('RealtimeApplier — the contact of a person account', () => {
  it('created in the source, goes to the one the target holds with its account, and is never sent as a new one', async () => {
    const target = new PersonAccountOrg();
    target.now = AFTER;
    const account = target.hold('Account', { LastName: 'Lovelace', Number__c: 'A-2' });

    const { results, held, written } = await applierOf(sourceOrg(), target, {
      accounts: BY_NUMBER,
    }).apply([CREATED]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(held).toEqual([]);
    expect(target.sentOf('upsert', 'Contact')).toEqual([]);
    const contact = String(target.held.get(account)?.PersonContactId);
    expect(target.sentOf('update', 'Contact')).toEqual([
      { Id: contact, LastName: 'Lovelace', Level__c: 'Gold', Key__c: 'K-2' },
    ]);
    expect(target.held.get(account)).toMatchObject({ Level__pc: 'Gold', Key__pc: 'K-2' });
    expect(written).toMatchObject([{ recordId: ADA_CONTACT }]);
  });

  it('is told by the source where the change does not say it is one', async () => {
    const target = new PersonAccountOrg();
    target.now = AFTER;
    target.hold('Account', { LastName: 'Lovelace', Number__c: 'A-2' });

    const { results } = await applierOf(sourceOrg({ Level__c: 'Platinum' }), target, {
      accounts: BY_NUMBER,
    }).apply([change('UPDATE', { Level__c: 'Platinum' })]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(target.sentOf('upsert', 'Contact')).toEqual([]);
    expect(target.all('Contact')).toMatchObject([{ Level__c: 'Platinum' }]);
  });

  it('is not written while the target holds no account of its, and the way out is said', async () => {
    const target = new PersonAccountOrg();

    const alone = await applierOf(sourceOrg(), target).apply([CREATED]);
    const both = await applierOf(sourceOrg(), target, { accounts: BY_NUMBER }).apply([CREATED]);

    expect(alone.results).toEqual([
      { outcome: 'failed', error: expect.stringContaining('Tick Auto-Sync for Account too') },
    ]);
    expect(both.results).toEqual([
      { outcome: 'failed', error: expect.stringContaining('The change of the account says why') },
    ]);
    expect(target.sent).toEqual([]);

    // The way out, played: the account's change, then the contact's.
    target.hold('Account', { LastName: 'Lovelace', Number__c: 'A-2' });
    const again = await applierOf(sourceOrg(), target, { accounts: BY_NUMBER }).apply([CREATED]);
    expect(again.results).toEqual([{ outcome: 'applied' }]);
  });

  it('is updated where its key finds it, without what its account holds', async () => {
    const target = new PersonAccountOrg();
    target.now = BEFORE;
    const account = target.hold('Account', { LastName: 'Lovelace', Key__pc: 'K-2' });

    const applier = applierOf(sourceOrg(), target);
    const { results } = await applier.apply([
      change('UPDATE', { Level__c: 'Platinum', AccountId: ADA }),
    ]);
    const nothing = await applier.apply([change('UPDATE', { AccountId: ADA })]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(nothing.results).toEqual([{ outcome: 'nothing-to-write' }]);
    expect(target.sent).toEqual([
      {
        operation: 'update',
        object: 'Contact',
        records: [{ Level__c: 'Platinum', Id: target.held.get(account)?.PersonContactId }],
      },
    ]);
    expect(target.held.get(account)?.Level__pc).toBe('Platinum');
  });

  it('does not collide with the change of its account the session wrote just before', async () => {
    const target = new PersonAccountOrg();
    target.now = BEFORE;
    const account = target.hold('Account', { LastName: 'Lovelace', Key__pc: 'K-2' }, ADA);
    target.now = LATER;
    const ownWrites = new OwnWriteLedger();
    const byId = applierOf(sourceOrg(), target, { plan: planOf('Account', 'Id'), ownWrites });
    await byId.apply([
      change('UPDATE', { Phone: '01' }, { objectApiName: 'Account', recordIds: [ADA] }),
    ]);

    const { results } = await applierOf(sourceOrg(), target, { ownWrites }).apply([
      change('UPDATE', { Level__c: 'Platinum' }),
    ]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    // Nor the account's next change with this one of its contact.
    target.now = LATER;
    const next = await byId.apply([
      change('UPDATE', { Phone: '02' }, { objectApiName: 'Account', recordIds: [ADA] }),
    ]);
    expect(next.results).toEqual([{ outcome: 'applied' }]);
    expect(target.held.get(account)).toMatchObject({ Phone: '02', Level__pc: 'Platinum' });
  });

  it('keeps an edit of its account the session wrote another field of just before', async () => {
    const target = new PersonAccountOrg();
    // Edited in the target after both changes were made in the source.
    target.now = AFTER;
    const edited = { LastName: 'Lovelace', Key__pc: 'K-2', Level__pc: 'Edited here' };
    const account = target.hold('Account', edited, ADA);
    target.now = LATER;
    const ownWrites = new OwnWriteLedger();
    const byId = { plan: planOf('Account', 'Id'), ownWrites, strategy: 'merge' } as const;
    const first = await applierOf(sourceOrg(), target, byId).apply([
      change('UPDATE', { Phone: '01' }, { objectApiName: 'Account', recordIds: [ADA] }),
    ]);
    expect(first.results).toEqual([{ outcome: 'applied' }]);

    const { results } = await applierOf(sourceOrg(), target, {
      ownWrites,
      strategy: 'target_wins',
    }).apply([change('UPDATE', { Level__c: 'Platinum' })]);

    expect(results).toEqual([{ outcome: 'kept-target' }]);
    expect(target.held.get(account)).toMatchObject({ Phone: '01', Level__pc: 'Edited here' });
  });

  it('found by its account, keeps what a colleague edited in the second of the session’s write', async () => {
    const target = new PersonAccountOrg().show('Contact', 'LastModifiedById');
    target.now = BEFORE;
    const account = target.hold('Account', { LastName: 'Lovelace', Number__c: 'A-2' });
    target.now = LATER;
    const contactId = String(target.held.get(account)?.PersonContactId);
    const contact: Record<string, unknown> = target.held.get(contactId) ?? {};
    contact.LastModifiedById = SESSION_USER;
    const applier = applierOf(sourceOrg(), target, {
      plan: planOf('Contact', 'Id'),
      accounts: BY_NUMBER,
      strategy: 'target_wins',
    });
    await applier.apply([change('UPDATE', { Level__c: 'Gold' })]);
    // The session's own next write of it is no collision with the first.
    const again = await applier.apply([change('UPDATE', { Level__c: 'Silver' })]);
    expect(again.results).toEqual([{ outcome: 'applied' }]);
    Object.assign(contact, { Level__c: 'Edited here', LastModifiedById: COLLEAGUE });

    const { results } = await applier.apply([change('UPDATE', { Level__c: 'Platinum' })]);

    expect(results).toEqual([{ outcome: 'kept-target' }]);
    expect(contact).toMatchObject({ Level__c: 'Edited here' });
  });

  it('held for a decision, is written by its own Id once decided', async () => {
    const target = new PersonAccountOrg();
    target.now = BEFORE;
    const account = target.hold('Account', { LastName: 'Lovelace', Number__c: 'A-2' });
    target.now = LATER;
    await target.update('Account', [{ Id: account, Level__pc: 'Edited here' }]);
    target.sent.length = 0;
    const applier = applierOf(sourceOrg(), target, { accounts: BY_NUMBER, strategy: 'manual' });

    const { results, held } = await applier.apply([CREATED]);

    expect(results).toEqual([{ outcome: 'held' }]);
    expect(target.sent).toEqual([]);
    expect(await applier.resolve(held[0], 'source_wins')).toMatchObject({ success: true });
    expect(target.sent.map(({ operation }) => operation)).toEqual(['update']);
    expect(target.held.get(account)?.Level__pc).toBe('Gold');
  });

  it('deleted in the source, is left to go with its account, which the feed says', async () => {
    const target = new PersonAccountOrg();
    const account = target.hold('Account', { LastName: 'Lovelace', Key__pc: 'K-2' });
    const applier = applierOf(sourceOrg(), target);

    const { results } = await applier.apply([change('DELETE', {})]);
    expect(results).toEqual([
      {
        outcome: 'failed',
        error: expect.stringContaining('the platform deletes with its account'),
      },
    ]);
    expect(target.sent).toEqual([]);

    await target.delete('Account', [account]);
    // Gone from the target already: nothing is sent, and nothing is said written.
    expect((await applier.apply([change('DELETE', {})])).results).toEqual([
      { outcome: 'nothing-to-write' },
    ]);
  });

  it('goes as any contact in a target without person accounts', async () => {
    const target = new PersonAccountOrg(false);
    target.hold('Account', { Name: 'Lovelace' }, ADA);

    const { results } = await applierOf(sourceOrg(), target).apply([CREATED]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(target.sentOf('upsert', 'Contact')).toHaveLength(1);
  });
});
