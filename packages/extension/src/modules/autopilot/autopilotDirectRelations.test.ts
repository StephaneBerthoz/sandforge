import { describe, expect, it, vi } from 'vitest';
import {
  ContactsCreated,
  directRelationsPlanLines,
  linkDirectRelations,
} from './autopilotDirectRelations.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ACCOUNT = id('001', 1);
const CONTACT = id('003', 1);
const RELATION = id('07k', 1);
const page = [
  { Id: 'src', AccountId: ACCOUNT, ContactId: CONTACT, Roles: 'Evaluator', IsActive: false },
];
const holding = (values: Record<string, unknown>) =>
  vi.fn(async (_soql: string) => [
    { Id: RELATION, AccountId: ACCOUNT, ContactId: CONTACT, ...values },
  ]);
const taken = (records: readonly Record<string, unknown>[]) =>
  records.map((record) => ({ id: String(record['Id']), success: true, errors: [] }));

describe('ContactsCreated', () => {
  it('knows a contact by either length of its id', () => {
    const created = new ContactsCreated();
    created.add(CONTACT);
    expect(created.has(CONTACT.slice(0, 15))).toBe(true);
    expect(created.has(id('003', 2))).toBe(false);
  });
});

describe('linkDirectRelations', () => {
  it('gives the relation of a contact the run created what the source holds of it', async () => {
    const created = new ContactsCreated();
    created.add(CONTACT);
    const update = vi.fn(async (records: Record<string, unknown>[]) => taken(records));
    const query = holding({ Roles: null, IsActive: true });

    const direct = await linkDirectRelations({ page, created, query, update });

    expect(update).toHaveBeenCalledExactlyOnceWith([
      { Id: RELATION, IsActive: false, Roles: 'Evaluator' },
    ]);
    expect([...direct.linked]).toEqual([[0, RELATION]]);
    expect(direct.said).toEqual({ records: 1, given: 1 });
    // The source's id is of no use to the target's read.
    expect(query.mock.calls[0]?.[0]).toBe(
      'SELECT Id, AccountId, ContactId, IsActive, Roles FROM AccountContactRelation ' +
        `WHERE IsDirect = true AND ContactId IN ('${CONTACT}')`,
    );
  });

  it('gives that of any other contact only what it holds empty', async () => {
    const update = vi.fn(async (records: Record<string, unknown>[]) => taken(records));

    const { said } = await linkDirectRelations({
      page,
      created: new ContactsCreated(),
      query: holding({ Roles: null, IsActive: true }),
      update,
    });

    expect(update).toHaveBeenCalledExactlyOnceWith([{ Id: RELATION, Roles: 'Evaluator' }]);
    expect(said).toEqual({
      records: 1,
      given: 1,
      kept: { records: 1, fields: ['IsActive'] },
    });
  });

  it('links the relation of a contact the target held with another account, and gives it nothing', async () => {
    const other = { AccountId: id('001', 2), ContactId: CONTACT, Roles: 'Influencer' };
    const update = vi.fn(async (records: Record<string, unknown>[]) => taken(records));

    const direct = await linkDirectRelations({
      page: [{ Id: 'src', ...other }],
      created: new ContactsCreated(),
      query: async (soql) =>
        soql.includes('IsDirect = true')
          ? []
          : [{ ...other, Id: RELATION, Roles: null, IsDirect: false }],
      update,
    });

    expect([...direct.linked]).toEqual([[0, RELATION]]);
    expect(direct.said).toBeUndefined();
    expect(update).not.toHaveBeenCalled();
  });

  it('says as refused those a stop came before', async () => {
    const { linked, said } = await linkDirectRelations({
      page,
      created: new ContactsCreated(),
      query: holding({ Roles: null, IsActive: true }),
      update: async () => [],
    });

    expect(linked.size).toBe(1);
    expect(said).toMatchObject({ given: 0, refusal: expect.stringContaining('stopped') });
  });

  it('says nothing, and updates none, where the target holds no direct relation of them', async () => {
    const update = vi.fn();
    const direct = await linkDirectRelations({
      page,
      created: new ContactsCreated(),
      query: async () => [],
      update,
    });
    expect(direct.linked.size).toBe(0);
    expect(direct.said).toBeUndefined();
    expect(update).not.toHaveBeenCalled();
  });
});

describe('directRelationsPlanLines', () => {
  it('says what the run does with them, of a plan that copies some', () => {
    const lines = directRelationsPlanLines([{ objectApiName: 'AccountContactRelation', rows: 3 }]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("an update gives it the source's fields it lacks");
    expect(directRelationsPlanLines([{ objectApiName: 'Contact', rows: 3 }])).toEqual([]);
    expect(
      directRelationsPlanLines([{ objectApiName: 'AccountContactRelation', rows: 0 }]),
    ).toEqual([]);
  });
});
