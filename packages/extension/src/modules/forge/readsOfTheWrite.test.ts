import { describe, expect, it } from 'vitest';

import type { RecordTypeAvailability } from '../../core/metadata/recordTypeAvailability.js';
import type { FieldInfo, ForgeWriteBoundary } from './ForgeExecutor.js';
import { readsOfTheWrite, type AskedBeside, type WriteAtTheGate } from './readsOfTheWrite.js';
import { RecordTypePicklistReads } from './stages/RecordTypePicklists.js';
import { RunDecisions } from './stages/RunDecisions.js';

type AtTheGate = ForgeWriteBoundary['objects'][number];

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: false,
  ...more,
});
const lookup = (name: string, ...referenceTo: string[]): FieldInfo =>
  field(name, { isReference: true, referenceTo });

/** Rows of an object, in hand. */
const rows = (
  objectApiName: string,
  count: number,
  values: Record<string, unknown> = {},
): AtTheGate => ({ objectApiName, rows: Array.from({ length: count }, () => values) });

const user = (at: number): string => `005${String(at).padStart(12, '0')}AAA`;
const retail: RecordTypeAvailability = {
  recordTypeId: '012000000000002AAA',
  developerName: 'Retail',
  name: 'Retail',
  available: true,
  active: true,
  master: false,
  defaultRecordTypeMapping: false,
};

/** A run whose rows go as they are read. */
const PLAIN: WriteAtTheGate['config'] = {
  fieldExclusions: {},
  fieldMappings: {},
  ownerMappings: {},
  maxOrphanParentExpansions: 20,
};

/** What the write of `objects` reads, of a run that keeps no clock and reads no names unless told. */
function readsOf(
  objects: readonly AtTheGate[],
  {
    run = {},
    asked = {},
    fields = {},
  }: {
    run?: Partial<WriteAtTheGate>;
    asked?: Partial<AskedBeside>;
    fields?: Record<string, FieldInfo[]>;
  } = {},
): Promise<number> {
  return readsOfTheWrite(
    objects,
    {
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
      config: PLAIN,
      recordTypePicklists: new RecordTypePicklistReads(async () => new Map()),
      targetHolds: new Map(),
      ...run,
    },
    {
      describe: async (_org, name) => fields[name] ?? [],
      recordTypesOf: async () => [],
      namesUnread: false,
      clock: false,
      outsideTheRun: () => false,
      neverCopied: (name) => name === 'User' || name === 'Group',
      ...asked,
    },
  );
}

describe('what a clone reads of its target as it writes', () => {
  it('reads the dates of its records back, 200 at a time, and the clock as it ends', async () => {
    expect(await readsOf([rows('Account', 200), rows('Contact', 201)])).toBe(1 + 2);
    expect(await readsOf([rows('Account', 1)], { asked: { clock: true } })).toBe(1 + 1);
    // A price it may read besides goes in with them.
    expect(await readsOf([{ ...rows('PricebookEntry', 200), mayAdd: 1 }])).toBe(2);
  });

  it('reads nothing when it writes nothing', async () => {
    expect(await readsOf([rows('Account', 0)], { asked: { clock: true, namesUnread: true } })).toBe(
      0,
    );
  });

  it.each([
    ['a contact role is looked for', rows('OpportunityContactRole', 1), 1 + 1],
    ['a team, in three', rows('OpportunityTeamMember', 1), 1 + 3],
    ['a split, and the split types', rows('OpportunitySplit', 201), 2 + 6 + 1],
    ['a quote line', rows('QuoteLineItem', 201), 2 + 2],
    ['a relation of a contact', rows('AccountContactRelation', 1), 1 + 1],
    ['the statuses of an order', rows('Order', 401), 3 + 1],
    ['a person account, and its record types', rows('Account', 1, { IsPersonAccount: true }), 3],
  ])('counts what it asks of what the platform wrote: %s', async (_what, object, reads) => {
    expect(await readsOf([object])).toBe(reads);
  });

  it('counts the roles the platform writes itself: found, then given their fields', async () => {
    const role: AtTheGate = { ...rows('OpportunityContactRole', 0), leftOut: { byThePlatform: 1 } };
    // One read finds them, one says what they hold right before the update, which the target's clock dates.
    expect(await readsOf([role])).toBe(1 + 3);
  });

  it('counts the quote lines the platform copies as a quote syncs, given their fields', async () => {
    const synced: AtTheGate = rows('Opportunity', 1, { SyncedQuoteId: 'its quote' });
    const paired = { OpportunityLineItemId: 'a product', QuoteId: 'its quote' };
    const lines = rows('QuoteLineItem', 201, paired);
    const others = rows('QuoteLineItem', 201, { ...paired, QuoteId: 'another' });

    expect(await readsOf([synced, lines])).toBe(1 + 2 + 2 + 5);
    expect(await readsOf([synced, others])).toBe(1 + 2 + 2);
    expect(await readsOf([rows('Opportunity', 1), lines])).toBe(1 + 2 + 2);
  });

  it('counts the relations the platform writes with the contacts: found, then given their fields', async () => {
    const relations: AtTheGate = {
      ...rows('AccountContactRelation', 0),
      leftOut: { byThePlatform: 201 },
    };
    expect(await readsOf([relations])).toBe(2 + 2);
  });

  it('counts the missing parents it copies, each inserted on its own, up to the most it copies', async () => {
    const naming = (objectApiName: string, parents: number, ...mayFetch: string[]): AtTheGate => ({
      ...rows(objectApiName, 1),
      mayFetch,
      parents,
    });
    // Two inserts, and of each object its describe, its dates and its picklists.
    const objects = [naming('Case', 1, 'Contact'), naming('Order', 1, 'Contact', 'Account')];
    expect(await readsOf(objects)).toBe(2 + 1 + 2 + 2 * 3);
    // Of a whole table, any row may name one: as many as a run copies.
    expect(await readsOf([naming('Case', 5_000, 'Contact')])).toBe(1 + 20 + 3);
    const run = { config: { ...PLAIN, maxOrphanParentExpansions: 4 } };
    expect(await readsOf([naming('Case', 5_000, 'Contact')], { run })).toBe(1 + 4 + 3);
  });

  it('counts the last names it asks of, to tell the contacts it does not bring along for a relation', async () => {
    const relation: AtTheGate = {
      ...rows('AccountContactRelation', 1),
      mayFetch: ['Contact'],
      parents: 1,
    };
    // The relation's own two reads, the contact, its object's three, its last name.
    expect(await readsOf([relation])).toBe(2 + 1 + 3 + 1);

    // Read by id already: of those whose account the run does not write.
    const [copied, outside] = ['001000000000001AAA', '001000000000002AAA'];
    const accounts = rows('Account', 1, { Id: copied });
    const relations = rows('AccountContactRelation', 1);
    const withIts = rows('Contact', 1, { AccountId: copied });
    const without = rows('Contact', 201, { AccountId: outside });
    expect(await readsOf([accounts, withIts, relations])).toBe(1 + 1 + 2);
    expect(await readsOf([accounts, without, relations])).toBe(1 + 2 + 2 + 2);
    expect(await readsOf([accounts, without])).toBe(1 + 2);
  });

  it('looks for the tasks of its emails, when it writes both', async () => {
    expect(await readsOf([rows('Task', 1)])).toBe(1);
    // On a case and tied to nobody, it goes in after its task, which it names.
    const email = { Id: '02s1', ActivityId: '00T1' };
    const task = rows('Task', 1, { Id: '00T1' });
    const onACase = rows('EmailMessage', 1, { ...email, ParentId: '500A' });
    expect(await readsOf([task, onACase])).toBe(2);
    // Else Salesforce writes one: named by its email, read, and given its fields
    // once it is read again, by the target's clock.
    expect(await readsOf([task, rows('EmailMessage', 1, email)])).toBe(2 + 5);
  });

  it('looks for the posts of its feed the platform wrote, and counts whom they are of', async () => {
    const posts = (type: string) => rows('FeedItem', 1, { Type: type, ParentId: '500A' });
    expect(await readsOf([posts('TextPost')])).toBe(1);
    expect(await readsOf([posts('CreateRecordEvent')])).toBe(1 + 1);
    expect(await readsOf([posts('EmailMessageEvent')])).toBe(1 + 2);
    expect(await readsOf([posts('ActivityEvent')])).toBe(1 + 3);
  });

  it('counts whom the relations of its emails name beside its rows, by object, and what the target holds of the emails', async () => {
    const [copied, outside] = ['003000000000001AAA', '003000000000002AAA'];
    const relations = (...named: string[]): AtTheGate => ({
      objectApiName: 'EmailMessageRelation',
      rows: named.map((RelationId, at) => ({
        EmailMessageId: `02s${String(at % 2).padStart(12, '0')}AAA`,
        RelationId,
        RelationAddress: `person${at}@example.com`,
      })),
    });
    const contacts = rows('Contact', 1, { Id: copied });
    // The dates of both objects, a relation's in three reads as it keeps none
    // of its last change, the relations of the emails, and the addresses of
    // the emails.
    expect(await readsOf([contacts, relations(copied)])).toBe(1 + 3 + 1 + 1);
    // A contact and a user of the source's: the target is asked of each
    // object they name.
    expect(await readsOf([contacts, relations(copied, outside, outside, user(1))])).toBe(
      1 + 3 + 1 + 2 + 1,
    );
    // Of rows counted, whom they name is not known: at most.
    const counted: AtTheGate = {
      objectApiName: 'EmailMessageRelation',
      rows: [],
      counted: { rows: 201 },
    };
    expect(await readsOf([counted])).toBe(2 * 3 + 8);
    // Without their address, that of whom they name is read: the contact's, then
    // at most that of each object they can name.
    const without = relations(copied);
    delete without.rows[0]['RelationAddress'];
    const config = { ...PLAIN, fieldExclusions: { EmailMessageRelation: ['RelationAddress'] } };
    expect(await readsOf([contacts, without], { run: { config } })).toBe(1 + 3 + 1 + 1 + 1);
    expect(await readsOf([counted], { run: { config } })).toBe(2 * 3 + 8 + 4);
    // Those of an address alone go with the email: none is looked for.
    expect(await readsOf([{ ...relations(), leftOut: { byThePlatform: 4 } }])).toBe(0);
  });

  it('reads the names of the record types once, unless they were', async () => {
    const recordTypesOf = async () => [retail];
    const objects = [rows('Account', 1), rows('Contact', 1)];
    expect(await readsOf(objects, { asked: { recordTypesOf, namesUnread: true } })).toBe(2 + 1);
    expect(await readsOf(objects, { asked: { recordTypesOf } })).toBe(2);
    // An object with none besides Master has none to name.
    expect(await readsOf(objects, { asked: { namesUnread: true } })).toBe(2);
  });

  describe('of the picklists of its record types', () => {
    const mapping = { sourceId: '012000000000001AAA', targetId: retail.recordTypeId };
    const fields = {
      Account: [
        lookup('RecordTypeId', 'RecordType'),
        field('Rating', { type: 'picklist', restrictedPicklist: true, picklistValues: ['Hot'] }),
      ],
    };
    const config: WriteAtTheGate['config'] = {
      ...PLAIN,
      recordTypeMappings: [{ ...mapping, developerName: 'Retail' }],
    };
    const hot = rows('Account', 2, { RecordTypeId: mapping.sourceId, Rating: 'Hot' });

    it('counts each a row holds a value under, and no other', async () => {
      expect(await readsOf([hot], { fields, run: { config } })).toBe(1 + 1);
      const without = rows('Account', 2, { RecordTypeId: mapping.sourceId, Rating: null });
      expect(await readsOf([without], { fields, run: { config } })).toBe(1);
      const excluded = { ...config, fieldExclusions: { Account: ['Rating'] } };
      expect(await readsOf([hot], { fields, run: { config: excluded } })).toBe(1);
      const renamed = { ...config, fieldMappings: { Account: { Rating: 'Rating__c' } } };
      expect(await readsOf([hot], { fields, run: { config: renamed } })).toBe(1);
    });

    it('counts none read already, nor any where nothing reads them', async () => {
      const read = new RecordTypePicklistReads(async () => new Map());
      expect(await readsOf([hot], { fields, run: { config, recordTypePicklists: read } })).toBe(2);
      await read.forRows({
        objectApiName: 'Account',
        rows: hot.rows,
        fields: new Map([['Rating', { multi: false, restricted: true, required: false }]]),
        written: () => true,
        recordTypeMappings: config.recordTypeMappings,
      });
      expect(await readsOf([hot], { fields, run: { config, recordTypePicklists: read } })).toBe(1);
      const none = new RecordTypePicklistReads();
      expect(await readsOf([hot], { fields, run: { config, recordTypePicklists: none } })).toBe(1);
    });

    it('counts, of rows counted and not read, each of the object the mapping translates', async () => {
      const counted: AtTheGate = {
        objectApiName: 'Account',
        rows: [],
        counted: { rows: 500 },
      };
      const other = { ...retail, recordTypeId: '012000000000009AAA' };
      const recordTypesOf = async () => [retail, other];
      expect(await readsOf([counted], { fields, run: { config }, asked: { recordTypesOf } })).toBe(
        3 + 1,
      );
    });

    it('counts none of an object whose describe is refused', async () => {
      const describe = async (): Promise<never> => {
        throw new Error('INVALID_TYPE');
      };
      expect(await readsOf([hot], { run: { config }, asked: { describe } })).toBe(1);
    });
  });

  describe('of what the records an upsert finds hold where it gives a value', () => {
    const stage = field('StageName', {
      type: 'picklist',
      nillable: false,
      restrictedPicklist: false,
      picklistValues: ['Prospecting', 'Closed Won'],
    });
    const key = field('Ext__c', { type: 'string', externalId: true });
    const region = field('Region__c', { type: 'string' });
    const fields = { Opportunity: [stage, key, region] };
    const deals = (count: number, values: Record<string, unknown>): AtTheGate =>
      rows('Opportunity', count, { Region__c: 'EMEA', StageName: 'Prospecting', ...values });
    const upserts = { run: { config: { ...PLAIN, upsertMode: 'auto' as const } }, fields };
    /** What is asked beside the dates of the rows. */
    const heldOf = async (object: AtTheGate, how: Parameters<typeof readsOf>[1] = upserts) =>
      (await readsOf([object], how)) - (await readsOf([object], { fields }));

    it('asks once per 180 rows whose value the list of the target does not hold', async () => {
      const asked = [deals(181, { StageName: 'Retired' }), deals(5, { StageName: 'prospecting' })];
      expect(await Promise.all(asked.map((object) => heldOf(object)))).toEqual([2, 0]);
      const counted: AtTheGate = { ...deals(0, {}), counted: { rows: 200 } };
      expect(await heldOf(counted)).toBe(2);
    });

    it('asks for the rows a default is set for, and for none without an external id', async () => {
      const decisions = new RunDecisions({
        defaultValues: [{ object: 'Opportunity', field: 'Region__c', value: 'EMEA' }],
      });
      const how = { run: { config: { ...upserts.run.config, decisions } }, fields };
      expect(await heldOf(deals(3, { Region__c: null }), how)).toBe(1);
      expect(await heldOf(deals(3, {}), how)).toBe(0);
      const without = { Opportunity: [stage, region] };
      const retired = deals(1, { StageName: 'Retired' });
      expect(await readsOf([retired], { ...upserts, fields: without })).toBe(1);
    });
  });

  describe('of the users and the queues its rows name', () => {
    const fields = {
      Account: [lookup('OwnerId', 'User', 'Group')],
      Contact: [lookup('OwnerId', 'User')],
    };
    const owned = (objectApiName: string, ...owners: string[]): AtTheGate => ({
      objectApiName,
      rows: owners.map((OwnerId) => ({ OwnerId })),
    });

    it('asks for none when it looks for the same owners nowhere', async () => {
      expect(await readsOf([owned('Account', user(1))], { fields })).toBe(1);
    });

    it('looks for each once by its id, then by its username, and reads the queues in two', async () => {
      const sameOwners = { user: () => undefined };
      const objects = [
        owned('Account', user(1), '00G000000000001AAA'),
        owned('Contact', user(1), user(1)),
      ];
      expect(await readsOf(objects, { fields, run: { sameOwners } })).toBe(2 + 1 + 2 + 2);
    });

    it('looks for none it has learnt', async () => {
      const sameOwners = { user: () => ({ id: user(9) }) };
      expect(await readsOf([owned('Account', user(1))], { fields, run: { sameOwners } })).toBe(1);
    });

    it('asks the target whether it holds those it carries as read, as its write asks', async () => {
      const keep = { ...PLAIN, referenceFallback: 'keep' as const };
      const objects = [owned('Account', user(1)), owned('Contact', user(1), user(2))];
      // Of users and of groups, then of users alone, the one new.
      expect(await readsOf(objects, { fields, run: { config: keep } })).toBe(2 + 2 + 1);
      const targetHolds = new Map([
        [user(1), true],
        [user(2), true],
      ]);
      expect(await readsOf(objects, { fields, run: { config: keep, targetHolds } })).toBe(2);
    });
  });
});
