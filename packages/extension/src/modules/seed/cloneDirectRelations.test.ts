import { describe, expect, it } from 'vitest';
import { OrgClock } from '../../core/common/orgClock.js';
import { editedRelation, THEIR_ROLE } from '../../test/editedRelation.js';
import { directRelationsOfTheClone } from './cloneDirectRelations.js';

type Row = Record<string, unknown>;

const ACCOUNT = '001000000000001AAA';
const MADE = '003000000000001AAA';
const HELD = '003000000000002AAA';

/** The relations of two contacts with their account, and one of the first with another account. */
const rows = (): Row[] => [
  { AccountId: '001000000000009AAA', ContactId: MADE, Roles: 'Influencer' },
  { AccountId: ACCOUNT, ContactId: MADE, Roles: 'Buyer', Once__c: 'x' },
  { AccountId: ACCOUNT, ContactId: HELD, Roles: 'Buyer' },
];

const target = async (): Promise<Row[]> =>
  [MADE, HELD].map((contact, i) => ({
    Id: `07k00000000000${i + 1}AAA`,
    AccountId: ACCOUNT,
    ContactId: contact,
    Roles: null,
    Once__c: null,
  }));

const find = (sent: Row[], fixed: string[] = []) =>
  directRelationsOfTheClone({
    rows: sent,
    created: (contactId) => contactId === MADE,
    query: target,
    clock: new OrgClock({}),
    fixed: new Set(fixed),
  });

const taken = async (records: Row[]) =>
  records.map((record) => ({ id: String(record['Id']), success: true, errors: [] }));

describe('directRelationsOfTheClone', () => {
  it('links the relations of contacts with their own accounts, and tells those of its contacts', async () => {
    const relations = await find(rows());

    expect([...relations.linked]).toEqual([
      [1, '07k000000000001AAA'],
      [2, '07k000000000002AAA'],
    ]);
    expect([0, 1, 2].map(relations.isOfTheClone)).toEqual([false, true, false]);
  });

  it('links the relation of a contact the target held with another account, and leaves it as it is', async () => {
    const other = '001000000000009AAA';
    const relations = await directRelationsOfTheClone({
      rows: [{ AccountId: other, ContactId: HELD, Roles: 'Influencer' }],
      created: () => false,
      query: async (soql) =>
        soql.includes('IsDirect = true')
          ? []
          : [{ Id: '07k000000000009AAA', AccountId: other, ContactId: HELD, IsDirect: false }],
      clock: new OrgClock({}),
      fixed: new Set(),
    });

    expect([...relations.linked]).toEqual([[0, '07k000000000009AAA']]);
    expect(relations.isOfTheClone(0)).toBe(false);
  });

  it('gives those of its contacts what they lack, as the rows stand when it does, and leaves the others', async () => {
    const sent = rows();
    const updates: Row[][] = [];
    const relations = await find(sent);
    // Taken out of the row since: an encrypted field read masked.
    delete sent[1]['Once__c'];

    const said = await relations.give(async (records) => {
      updates.push(records);
      return taken(records);
    });

    expect(updates).toEqual([[{ Id: '07k000000000001AAA', Roles: 'Buyer' }]]);
    expect(said).toEqual({ records: 2, given: 1, kept: { records: 1, fields: ['Roles'] } });
  });

  it('keeps the role someone gives the relation of a contact of its own as its update goes', async () => {
    const target = editedRelation({
      Id: '07k000000000001AAA',
      AccountId: ACCOUNT,
      ContactId: MADE,
      Roles: null,
      Once__c: null,
    });
    const relations = await directRelationsOfTheClone({
      rows: rows().slice(1, 2),
      created: () => true,
      query: target.query,
      clock: new OrgClock({}),
      fixed: new Set(),
    });

    const said = await relations.give(target.update);

    expect(target.held()).toMatchObject({ Roles: THEIR_ROLE, Once__c: 'x' });
    expect(said).toEqual({ records: 1, given: 1, kept: { records: 1, fields: ['Roles'] } });
  });

  it('names a field no update sets, lost', async () => {
    const said = await (await find(rows(), ['Once__c'])).give(taken);

    expect(said).toMatchObject({ given: 1, without: { records: 1, fields: ['Once__c'] } });
  });

  it('says those a stop kept from their fields', async () => {
    const said = await (await find(rows())).give(async () => []);

    expect(said).toMatchObject({
      given: 0,
      refusal: 'the clone was stopped before they were updated',
    });
  });
});
