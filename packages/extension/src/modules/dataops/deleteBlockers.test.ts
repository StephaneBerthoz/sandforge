import { describe, expect, it } from 'vitest';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { MemoryRemovalOrg, type MemoryChild } from '../../test/memoryRemovalOrg.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import type { DescribedObject } from './DataQualityScanner.js';
import { DeletedBefore, HOLDERS_PER_READ, planDelete } from './deleteBlockers.js';
import { workedObjects } from './RecordRemoval.js';
import { prepareErasure, runErasure, type ErasureTarget } from './SubjectErasure.js';

/** A made-up record Id. */
const idOf = (prefix: string, at: number): string => `${prefix}${String(at).padStart(12, '0')}AAA`;

const SUNRISE = idOf('001', 1);
const HARBOUR = idOf('001', 2);
const JANE = idOf('003', 1);
const ENTITLEMENT = idOf('550', 1);

/** The lookups of an account and a contact, flagged as their describes flag them on a real org. */
const RELATIONSHIPS: Record<string, MemoryChild[]> = {
  Account: [
    { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
    {
      childSObject: 'Entitlement',
      field: 'AccountId',
      cascadeDelete: true,
      restrictedDelete: true,
    },
    { childSObject: 'Order', field: 'AccountId', cascadeDelete: true, restrictedDelete: true },
    { childSObject: 'Contract', field: 'AccountId', cascadeDelete: true, restrictedDelete: true },
    { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
    { childSObject: 'AccountContactRelation', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Lead', field: 'ConvertedAccountId' },
  ],
  Contact: [
    { childSObject: 'Task', field: 'WhoId', cascadeDelete: true },
    { childSObject: 'Case', field: 'ContactId', restrictedDelete: true },
    { childSObject: 'Order', field: 'BillToContactId', restrictedDelete: true },
    { childSObject: 'Order', field: 'ShipToContactId', restrictedDelete: true },
    { childSObject: 'User', field: 'ContactId', restrictedDelete: true },
  ],
  Entitlement: [],
  Case: [],
};

/** An org whose user may delete everything, and works with every object. */
class ErasureOrg extends MemoryRemovalOrg {
  override async describe(objectApiName: string): Promise<unknown> {
    return { ...((await super.describe(objectApiName)) as object), deletable: true };
  }

  /** A condition on the order of a product, which the fake does not read, asked as the one that selects the same rows. */
  override query(soql: string, options?: { scanAll?: boolean }) {
    const orders = "OrderId IN (SELECT Id FROM Order WHERE StatusCode != 'Draft')";
    return super.query(soql.replace("Order.StatusCode != 'Draft'", orders), options);
  }
}

function orgWith(
  rows: Record<string, Array<Record<string, unknown> & { Id: string }>>,
): ErasureOrg {
  const org = new ErasureOrg(RELATIONSHIPS);
  // A contact of another account, and its own relation to it: neither is any test's.
  org.add('Contact', { Id: idOf('003', 99), AccountId: idOf('001', 99) });
  org.add('AccountContactRelation', {
    Id: idOf('07k', 99),
    AccountId: idOf('001', 99),
    ContactId: idOf('003', 99),
    IsDirect: true,
  });
  for (const [object, all] of Object.entries(rows)) for (const row of all) org.add(object, row);
  return org;
}

const plan = async (org: ErasureOrg, objectApiName: string, ids: string[]) =>
  planDelete(
    org,
    (await org.describe(objectApiName)) as DescribedObject,
    ids,
    await workedObjects(org),
  );

describe('planDelete', () => {
  it('counts an entitlement apart from what goes along, though the describe says its account takes it along', async () => {
    const org = orgWith({
      Account: [{ Id: SUNRISE }, { Id: HARBOUR }],
      Contact: [
        { Id: JANE, AccountId: SUNRISE },
        { Id: idOf('003', 2), AccountId: HARBOUR },
      ],
      Entitlement: [{ Id: ENTITLEMENT, AccountId: SUNRISE }],
    });

    expect(await plan(org, 'Account', [SUNRISE, HARBOUR])).toEqual({
      // The contact of the account that stays, stays with it.
      related: [{ objectApiName: 'Contact', label: 'Contact', records: 1 }],
      uncounted: [],
      blocking: [
        {
          objectApiName: 'Entitlement',
          label: 'Entitlement',
          records: 1,
          how: 'refused',
          holds: 1,
          ids: [ENTITLEMENT],
        },
      ],
      heldBack: 1,
      activated: 0,
      blockingUncounted: [],
    });
  });

  it('names a case under its contact, which no cascade lists, and a user who signs in as them', async () => {
    const org = orgWith({
      Contact: [{ Id: JANE }],
      Case: [{ Id: idOf('500', 1), ContactId: JANE }],
      User: [{ Id: idOf('005', 9), ContactId: JANE }],
    });

    const { blocking, heldBack } = await plan(org, 'Contact', [JANE]);

    expect(blocking).toEqual([
      expect.objectContaining({
        objectApiName: 'Case',
        how: 'refused',
        ids: [idOf('500', 1)],
      }),
      // Salesforce deletes no user: no Id is offered to delete first.
      { objectApiName: 'User', label: 'User', records: 1, how: 'portalUser', holds: 1 },
    ]);
    expect(heldBack).toBe(1);
  });

  it('tells an activated order, which keeps its account, from a draft one, which goes along', async () => {
    const org = orgWith({
      Account: [{ Id: SUNRISE }],
      Order: [
        { Id: idOf('801', 1), AccountId: SUNRISE, StatusCode: 'Activated', Status: 'Activated' },
        { Id: idOf('801', 2), AccountId: SUNRISE, StatusCode: 'Draft', Status: 'Draft' },
      ],
    });
    const activated = await plan(org, 'Account', [SUNRISE]);
    org.edit('Order', idOf('801', 1), { StatusCode: 'Draft', Status: 'Draft' });
    const drafted = await plan(org, 'Account', [SUNRISE]);

    expect(activated.blocking).toEqual([
      { objectApiName: 'Order', label: 'Order', records: 1, how: 'activated', holds: 1 },
    ]);
    expect(drafted.blocking).toEqual([]);
    expect(drafted.related).toEqual([{ objectApiName: 'Order', label: 'Order', records: 2 }]);
  });

  it('says of a contract, and of an opportunity closed won, that they may keep the account, and holds no account back for them', async () => {
    const org = orgWith({
      Account: [{ Id: SUNRISE }],
      Contract: [{ Id: idOf('800', 1), AccountId: SUNRISE }],
      Opportunity: [
        { Id: idOf('006', 1), AccountId: SUNRISE, IsWon: true },
        { Id: idOf('006', 2), AccountId: SUNRISE, IsWon: false },
      ],
    });

    const answer = await plan(org, 'Account', [SUNRISE]);

    expect(answer.blocking.map(({ objectApiName, how }) => [objectApiName, how])).toEqual([
      ['Contract', 'maybe'],
      ['Opportunity', 'maybe'],
    ]);
    expect(answer.heldBack).toBe(0);
    expect(answer.related).toEqual([
      { objectApiName: 'Opportunity', label: 'Opportunity', records: 1 },
    ]);
  });

  it('names the relations of an account’s contacts to other accounts, and not those to itself', async () => {
    const org = orgWith({
      Account: [{ Id: SUNRISE }, { Id: HARBOUR }],
      Contact: [{ Id: JANE, AccountId: SUNRISE }],
      AccountContactRelation: [
        {
          Id: idOf('07k', 1),
          AccountId: SUNRISE,
          ContactId: JANE,
          IsDirect: true,
        },
        {
          Id: idOf('07k', 2),
          AccountId: HARBOUR,
          ContactId: JANE,
          IsDirect: false,
        },
      ],
    });

    const { blocking } = await plan(org, 'Account', [SUNRISE]);

    expect(blocking).toEqual([
      expect.objectContaining({
        objectApiName: 'AccountContactRelation',
        how: 'refused',
        ids: [idOf('07k', 2)],
      }),
    ]);
  });

  it('counts once an order that names the contact twice', async () => {
    const org = orgWith({
      Contact: [{ Id: JANE }],
      Order: [
        {
          Id: idOf('801', 1),
          BillToContactId: JANE,
          ShipToContactId: JANE,
          StatusCode: 'Draft',
        },
      ],
    });

    const { blocking } = await plan(org, 'Contact', [JANE]);

    expect(blocking).toEqual([expect.objectContaining({ objectApiName: 'Order', records: 1 })]);
  });

  it('says which records are held back however many hold them, past what one read returns, and then names no Id', async () => {
    const many = 2 * HOLDERS_PER_READ + 5;
    const org = orgWith({
      Account: [{ Id: SUNRISE }, { Id: HARBOUR }],
      Contact: [{ Id: JANE, AccountId: SUNRISE }],
      // The cases of one account alone fill two reads; the other's one case comes after them all.
      Case: Array.from({ length: many }, (_, at) => ({
        Id: idOf('500', at + 1),
        AccountId: at + 1 === many ? HARBOUR : SUNRISE,
      })),
    });

    const answer = await plan(org, 'Account', [SUNRISE, HARBOUR, idOf('001', 3)]);

    expect(answer.blocking).toEqual([
      { objectApiName: 'Case', label: 'Case', records: many, how: 'refused', holds: 2 },
    ]);
    expect(answer.heldBack).toBe(2);
    // The contact stays with its account.
    expect(answer.related).toEqual([]);
  });

  it('reads on past records the same act deletes before, whatever number of them fills a read', async () => {
    const gone = Array.from({ length: HOLDERS_PER_READ }, (_, at) => idOf('500', at + 1));
    const last = idOf('500', gone.length + 1);
    const org = orgWith({
      Contact: [{ Id: JANE }],
      Case: [...gone, last].map((Id) => ({ Id, ContactId: JANE })),
    });
    const contact = (await org.describe('Contact')) as DescribedObject;
    const casesGone = (): DeletedBefore => {
      const before = new DeletedBefore();
      before.add('Case', gone);
      return before;
    };
    const worked = await workedObjects(org);

    const kept = await planDelete(org, contact, [JANE], worked, casesGone());
    expect(kept.blocking).toEqual([expect.objectContaining({ records: 1, holds: 1 })]);
    expect(kept.heldBack).toBe(1);

    org.trash('Case', last);
    const free = await planDelete(org, contact, [JANE], worked, casesGone());
    expect(free.blocking).toEqual([]);
    expect(free.heldBack).toBe(0);
  });

  it('names what it could not count rather than say nothing keeps the records', async () => {
    const org = orgWith({ Account: [{ Id: SUNRISE }] });
    const read = org.query.bind(org);
    org.query = async (soql, options) => {
      if (soql.includes('FROM Entitlement')) throw new Error('INSUFFICIENT_ACCESS');
      return read(soql, options);
    };

    const answer = await plan(org, 'Account', [SUNRISE]);

    expect(answer.blockingUncounted).toEqual(['Entitlement']);
    expect(answer.uncounted).toEqual([]);
  });
});

describe('an erasure that deletes', () => {
  const erase = async (org: ErasureOrg, targets: ErasureTarget[]) => {
    const prepared = await prepareErasure(org, new PIIDetector(), 'delete', targets);
    const done = await runErasure(org, new AnonymizationEngine(undefined, 'k'), prepared);
    return { plans: prepared.map(({ plan: said }) => said), done };
  };
  const account = { objectApiName: 'Account', ids: [SUNRISE] };

  it('announces the account the org then refuses, by its Id, and takes it once what keeps it is deleted first', async () => {
    const org = orgWith({
      Account: [{ Id: SUNRISE }],
      Entitlement: [{ Id: ENTITLEMENT, AccountId: SUNRISE }],
    });

    const alone = await erase(org, [account]);
    expect(alone.plans[0]).toMatchObject({ records: 1, heldBack: 1, related: [] });
    expect(alone.done[0].counts).toEqual({
      done: 0,
      failed: 1,
      errors: [
        {
          objectApiName: 'Account',
          recordId: SUNRISE,
          message: expect.stringContaining('associated with the following entitlements'),
        },
      ],
    });

    // The way out the review gives: the same erasure, with what keeps the account.
    const [blocker] = alone.plans[0].blocking ?? [];
    const both = await erase(org, [
      account,
      { objectApiName: blocker.objectApiName, ids: blocker.ids ?? [] },
    ]);
    expect(both.plans.map(({ objectApiName }) => objectApiName)).toEqual([
      'Entitlement',
      'Account',
    ]);
    expect(both.plans[1]).not.toHaveProperty('blocking');
    expect(both.done.map(({ counts }) => [counts.done, counts.failed])).toEqual([
      [1, 0],
      [1, 0],
    ]);
    expect(org.all('Account')).toEqual([]);
  });

  it('deletes the relation of an account’s contact to another account before the account it keeps there, once the review’s way out is taken', async () => {
    const relation = { Id: idOf('07k', 2), AccountId: HARBOUR, ContactId: JANE, IsDirect: false };
    const org = orgWith({
      Account: [{ Id: SUNRISE }, { Id: HARBOUR }],
      Contact: [{ Id: JANE, AccountId: SUNRISE }],
      AccountContactRelation: [
        { Id: idOf('07k', 1), AccountId: SUNRISE, ContactId: JANE, IsDirect: true },
        relation,
      ],
    });

    const alone = await erase(org, [account]);
    expect(alone.plans[0]).toMatchObject({ heldBack: 1 });
    expect(alone.done[0].counts.errors[0].message).toContain('related to other accounts');

    // The account stayed in front: the same review came back, with the same way out.
    const [blocker] = alone.plans[0].blocking ?? [];
    expect(blocker.ids).toEqual([relation.Id]);
    const both = await erase(org, [
      account,
      { objectApiName: blocker.objectApiName, ids: blocker.ids ?? [] },
    ]);
    expect(both.plans.map(({ objectApiName }) => objectApiName)).toEqual([
      'AccountContactRelation',
      'Account',
    ]);
    expect(both.plans[1]).not.toHaveProperty('blocking');
    expect(both.plans[1]).not.toHaveProperty('heldBack');
    expect(both.done.map(({ counts }) => [counts.done, counts.failed])).toEqual([
      [1, 0],
      [1, 0],
    ]);
    expect(org.all('Account').map(({ Id }) => Id)).toEqual([HARBOUR]);
  });

  describe('of a contact an order names', () => {
    const ORDER = idOf('801', 1);
    const contact = { objectApiName: 'Contact', ids: [JANE] };
    const orderOf = (status: 'Activated' | 'Draft') =>
      orgWith({
        Contact: [{ Id: JANE }],
        Order: [{ Id: ORDER, BillToContactId: JANE, StatusCode: status, Status: status }],
      });

    it('sends an activated one back to Draft and offers no delete the org refuses, then offers it once it is a draft', async () => {
      // Its Id was offered: taken, the review found nothing to say and the org refused both.
      const org = orderOf('Activated');
      const [activated] = (await erase(org, [contact])).plans;
      expect(activated.blocking).toEqual([
        { objectApiName: 'Order', label: 'Order', records: 1, how: 'activated', holds: 1 },
      ]);
      expect(activated.heldBack).toBe(1);

      org.edit('Order', ORDER, { StatusCode: 'Draft', Status: 'Draft' });
      const [drafted] = (await erase(org, [contact])).plans;
      expect(drafted.blocking).toEqual([
        expect.objectContaining({ objectApiName: 'Order', how: 'refused', ids: [ORDER] }),
      ]);
      const both = await erase(org, [contact, { objectApiName: 'Order', ids: [ORDER] }]);
      expect(both.plans.some((plan) => plan.blocking ?? plan.heldBack ?? plan.activated)).toBe(
        false,
      );
      expect(both.done.map(({ counts }) => [counts.done, counts.failed])).toEqual([
        [1, 0],
        [1, 0],
      ]);
    });

    it('says of an activated one the erasure names itself that it stays, and that the contact stays for it', async () => {
      const org = orderOf('Activated');

      const { plans, done } = await erase(org, [contact, { objectApiName: 'Order', ids: [ORDER] }]);

      expect(plans).toEqual([
        {
          objectApiName: 'Order',
          label: 'Order',
          records: 1,
          related: [],
          uncounted: [],
          activated: 1,
        },
        expect.objectContaining({
          objectApiName: 'Contact',
          heldBack: 1,
          blocking: [
            { objectApiName: 'Order', label: 'Order', records: 1, how: 'activated', holds: 1 },
          ],
        }),
      ]);
      // As the org then does.
      expect(done.map(({ counts }) => [counts.done, counts.failed])).toEqual([
        [0, 1],
        [0, 1],
      ]);
    });

    it('says of the product of an activated order that it stays with it', async () => {
      const org = orderOf('Activated');
      const item = idOf('802', 1);
      org.add('OrderItem', { Id: item, OrderId: ORDER });

      const { plans, done } = await erase(org, [{ objectApiName: 'OrderItem', ids: [item] }]);

      expect(plans[0]).toMatchObject({ records: 1, activated: 1 });
      expect(done[0].counts).toMatchObject({ done: 0, failed: 1 });
    });
  });

  it('keeps a contact held back by a case the same erasure names and the org refuses, and does not offer to name it again', async () => {
    const caseId = idOf('500', 1);
    const org = new ErasureOrg({
      ...RELATIONSHIPS,
      Case: [{ childSObject: 'Visit__c', field: 'Case__c', restrictedDelete: true }],
    });
    org.add('Contact', { Id: JANE });
    org.add('Case', { Id: caseId, ContactId: JANE });
    org.add('Visit__c', { Id: idOf('a01', 1), Case__c: caseId });

    const { plans, done } = await erase(org, [
      { objectApiName: 'Contact', ids: [JANE] },
      { objectApiName: 'Case', ids: [caseId] },
    ]);

    expect(plans).toMatchObject([
      { objectApiName: 'Case', heldBack: 1 },
      { objectApiName: 'Contact', heldBack: 1 },
    ]);
    expect(plans[1].blocking).toEqual([
      {
        objectApiName: 'Case',
        label: 'Case',
        records: 1,
        how: 'refused',
        holds: 1,
        refusedToo: 1,
      },
    ]);
    expect(done.map(({ counts }) => counts.failed)).toEqual([1, 1]);
  });

  it('counts as deleted a contact found with its account, which took it along', async () => {
    const org = orgWith({
      Account: [{ Id: SUNRISE }],
      Contact: [{ Id: JANE, AccountId: SUNRISE }],
    });

    const { done } = await erase(org, [account, { objectApiName: 'Contact', ids: [JANE] }]);

    expect(done.map(({ counts }) => counts)).toEqual([
      { done: 1, failed: 0, errors: [] },
      { done: 1, failed: 0, errors: [] },
    ]);
  });
});
