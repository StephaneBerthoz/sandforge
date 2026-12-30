import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RewindSelectionPlan } from '@sandforge/shared';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  CHILDREN,
  COLLEAGUE,
  FIELDS,
  PICKED,
  SINCE,
  STAMP_FIELDS,
  T0,
  RewindTestOrg,
  account,
  baseRecords,
  book,
  clock,
  contact,
  line,
  opportunity,
  order,
  PREVIEWED,
  previewed,
  removeTaken,
  request,
  resultOf,
  rewound,
  taken,
  undone,
  writable,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { previewDirOf } from './OrgCheckpointStore.js';
import { previewCheckpoint } from './previewCheckpoint.js';
import { planSelection, snapshotRowsOf } from './rewindPlan.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A rewind limited to some objects, `--accept-outside` given, and the records
 * of an object not picked that go to the recycle bin with a record it
 * deletes: a record picked that hangs from one of them, one of them that
 * points at a record the rewind deletes after it through a lookup that
 * restricts that record's delete, and an order past Draft, which keeps the
 * account it goes with.
 */

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
  vi.mocked(getJsforceConnection).mockReset();
});

/** What the page is told of the selection `objects`, planned from the preview `previewId`. */
async function planOf(
  t: Taken,
  previewId: string,
  readAt: string,
  objects: readonly string[],
): Promise<RewindSelectionPlan> {
  return planSelection({
    checkpoint: t.checkpoint,
    previewDir: previewDirOf(t.folder, previewId),
    readAt,
    objects: new Set(objects),
    acceptOutside: true,
    heldRows: snapshotRowsOf(t.checkpoint, t.folder),
  });
}

const idsIn = (rows: ReadonlyArray<{ Id: string }>): string[] => rows.map((row) => row.Id).sort();

describe('a record picked under a record not picked that goes with its own', () => {
  /** An account made since, a deal under it, and a product of that deal. */
  async function dealMadeSince(): Promise<Taken> {
    const t = await taken(baseRecords, new RewindTestOrg(), PICKED);
    clock.now = SINCE;
    t.org.add('Account', { Id: account(7), Name: 'Made since', LastModifiedById: COLLEAGUE });
    t.org.add('Opportunity', {
      Id: opportunity(7),
      Name: 'Made since',
      AccountId: account(7),
      LastModifiedById: COLLEAGUE,
    });
    t.org.add('OpportunityLineItem', {
      Id: line(7),
      Quantity: 1,
      OpportunityId: opportunity(7),
      LastModifiedById: COLLEAGUE,
    });
    return t;
  }
  const OBJECTS = ['Account', 'OpportunityLineItem'];

  it('counts it among what goes with the record it deletes, never as one Undo couldn’t bring back', async () => {
    const t = await dealMadeSince();
    const diff = await previewed(t);

    const plan = await planOf(t, diff.previewId, diff.readAt, OBJECTS);

    expect(plan.undoCannot).toEqual([]);
    expect(plan.acts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          objectApiName: 'OpportunityLineItem',
          picked: true,
          toDelete: 1,
          withParent: 1,
        }),
        expect.objectContaining({
          objectApiName: 'Opportunity',
          picked: false,
          toDelete: 1,
          withParent: 1,
        }),
      ]),
    );
  });

  it('sends it nothing of its own: it goes with the account, and its undo brings it back with it', async () => {
    const t = await dealMadeSince();
    const diff = await previewed(t);

    const result = resultOf(
      await rewound(t, diff.previewId, { request: { objects: OBJECTS, acceptOutside: true } }),
    );

    expect(result.status).toBe('success');
    expect(t.org.deletes.flatMap(({ ids }) => ids)).toEqual([account(7)]);
    expect(result.wentAlong).toEqual(
      expect.arrayContaining([
        { objectApiName: 'OpportunityLineItem', count: 1 },
        { objectApiName: 'Opportunity', count: 1 },
      ]),
    );
    const undo = await undone(t, result.rewindId);
    expect(undo.status).toBe('success');
    expect(idsIn(t.org.all('OpportunityLineItem'))).toEqual([line(7)]);
  });
});

describe('a record not picked that goes with its parent and points at a record deleted after it', () => {
  const BOOK_FIELDS = { ...FIELDS, Pricebook2: [...STAMP_FIELDS, writable('Name')] };
  const BOOK_CHILDREN = {
    ...CHILDREN,
    Pricebook2: [{ childSObject: 'Opportunity', field: 'Pricebook2Id', restrictedDelete: true }],
  };
  const OBJECTS = ['Account', 'Pricebook2'];

  /** A price book made since, an account, its contact, and a deal of it at that price book. */
  async function dealAtABookMadeToo(): Promise<Taken> {
    const t = await taken(
      baseRecords,
      new RewindTestOrg({ fields: BOOK_FIELDS, children: BOOK_CHILDREN }),
      [...PICKED, 'Pricebook2'],
    );
    clock.now = SINCE;
    t.org.add('Pricebook2', { Id: book(7), LastModifiedById: COLLEAGUE });
    t.org.add('Account', { Id: account(7), Name: 'Made since', LastModifiedById: COLLEAGUE });
    t.org.add('Contact', {
      Id: contact(7),
      LastName: 'Made since',
      AccountId: account(7),
      LastModifiedById: COLLEAGUE,
    });
    t.org.add('Opportunity', {
      Id: opportunity(7),
      Name: 'Made since',
      AccountId: account(7),
      Pricebook2Id: book(7),
      LastModifiedById: COLLEAGUE,
    });
    return t;
  }

  it('counts it, before the rewind, among what Undo couldn’t bring back', async () => {
    const t = await dealAtABookMadeToo();
    const diff = await previewed(t);

    const plan = await planOf(t, diff.previewId, diff.readAt, OBJECTS);

    expect(plan.undoCannot).toEqual([
      { objectApiName: 'Opportunity', count: 1, reason: 'deletedBeforeParent' },
    ]);
    // The contact goes with the account, and comes back with it.
    expect(plan.acts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ objectApiName: 'Contact', picked: false, withParent: 1 }),
      ]),
    );
  });

  it('refuses the rewind unless that Undo couldn’t bring it back was accepted', async () => {
    const t = await dealAtABookMadeToo();
    const diff = await previewed(t);

    const outcome = await rewound(t, diff.previewId, {
      request: { objects: OBJECTS, acceptOutside: true },
    });

    expect(outcome.rewound).toBe(false);
    if (outcome.rewound) return;
    expect(outcome.refusal.code).toBe('NO_UNDO');
    expect(outcome.refusal.message).toContain("Undo couldn't bring back 1 Opportunity record(s)");
    expect(t.org.deletes).toEqual([]);
  });

  it('accepted, counts it deleted, and its undo names it as one the org will not bring back', async () => {
    const t = await dealAtABookMadeToo();
    const diff = await previewed(t);

    const result = resultOf(
      await rewound(t, diff.previewId, {
        request: { objects: OBJECTS, acceptOutside: true, acceptNoUndo: true },
      }),
    );

    expect(result.status).toBe('success');
    expect(result.deleted.find((object) => object.objectApiName === 'Opportunity')).toMatchObject({
      deleted: 1,
    });
    expect(result.undo?.cannot).toEqual([
      { objectApiName: 'Opportunity', count: 1, reason: 'deletedBeforeParent' },
    ]);
    const undo = await undone(t, result.rewindId);
    expect(idsIn(t.org.all('Contact'))).toContain(contact(7));
    expect(undo.undeleted.find((object) => object.objectApiName === 'Opportunity')).toMatchObject({
      undeleted: 0,
      refused: 1,
    });
  });
});

describe('an order not picked, activated since, that goes with its account', () => {
  const ORDER_FIELDS = {
    ...FIELDS,
    Order: [
      ...(FIELDS.Order ?? []),
      writable('AccountId', 'reference', { referenceTo: ['Account'] }),
    ],
  };
  const ORDER_CHILDREN = {
    ...CHILDREN,
    Account: [
      ...(CHILDREN.Account ?? []),
      { childSObject: 'Order', field: 'AccountId', cascadeDelete: true },
    ],
  };

  it('is set back to Draft before the account is deleted: past Draft, Salesforce would refuse the account', async () => {
    const t = await taken(
      (org) => {
        baseRecords(org);
        org.add('OrderStatus', { Id: 'status-1', ApiName: 'Draft', StatusCode: 'Draft' });
        org.add('OrderStatus', { Id: 'status-2', ApiName: 'Activated', StatusCode: 'Activated' });
      },
      new RewindTestOrg({ fields: ORDER_FIELDS, children: ORDER_CHILDREN }),
      [...PICKED, 'Order'],
    );
    clock.now = SINCE;
    t.org.add('Account', { Id: account(7), Name: 'Made since', LastModifiedById: COLLEAGUE });
    t.org.add('Order', {
      Id: order(7),
      Status: 'Activated',
      AccountId: account(7),
      LastModifiedById: COLLEAGUE,
    });
    const diff = await previewed(t);

    const result = resultOf(
      await rewound(t, diff.previewId, { request: { objects: ['Account'], acceptOutside: true } }),
    );

    expect(result.status).toBe('success');
    expect(t.org.updates).toEqual([
      { objectApiName: 'Order', records: [{ Id: order(7), Status: 'Draft' }] },
    ]);
    expect(t.org.deletes.flatMap(({ ids }) => ids)).toEqual([account(7)]);
    expect(idsIn(t.org.inBin('Order'))).toEqual([order(7)]);
    expect(result.wentAlong).toEqual([{ objectApiName: 'Order', count: 1 }]);
  });
});

describe('a contact kept with an order the org refused, beside one that went with its account', () => {
  const ORDER_FIELDS = {
    ...FIELDS,
    Order: [
      ...(FIELDS.Order ?? []),
      writable('ShipToContactId', 'reference', { referenceTo: ['Contact'] }),
    ],
  };
  const ORDER_CHILDREN = {
    ...CHILDREN,
    Contact: [
      ...(CHILDREN.Contact ?? []),
      { childSObject: 'Order', field: 'ShipToContactId', restrictedDelete: true },
    ],
  };

  it('is counted as kept for that order, once, in what the rewind answers of the contacts', async () => {
    const t = await taken(
      (org) => {
        baseRecords(org);
        org.add('OrderStatus', { Id: 'status-1', ApiName: 'Draft', StatusCode: 'Draft' });
        org.add('OrderStatus', { Id: 'status-2', ApiName: 'Activated', StatusCode: 'Activated' });
      },
      new RewindTestOrg({ fields: ORDER_FIELDS, children: ORDER_CHILDREN }),
      [...PICKED, 'Order'],
    );
    clock.now = SINCE;
    const since = { LastModifiedById: COLLEAGUE };
    t.org.add('Account', { Id: account(7), Name: 'Made since', ...since });
    t.org.add('Contact', { Id: contact(7), LastName: 'Goes', AccountId: account(7), ...since });
    t.org.add('Contact', { Id: contact(8), LastName: 'Stays', AccountId: account(1), ...since });
    t.org.add('Order', {
      Id: order(8),
      Status: 'Activated',
      ShipToContactId: contact(8),
      ...since,
    });
    t.org.refuseUpdate.set(order(8), {
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: 'An order stays activated',
    });
    const diff = await previewed(t);

    const result = resultOf(await rewound(t, diff.previewId, { request: { acceptNoUndo: true } }));

    expect(idsIn(t.org.all('Contact'))).toContain(contact(8));
    expect(idsIn(t.org.all('Contact'))).not.toContain(contact(7));
    expect(result.deleted.find((object) => object.objectApiName === 'Contact')).toMatchObject({
      deleted: 1,
      keptDependents: 1,
      heldBy: ['Order'],
      heldByRefused: 1,
      refusedHolders: ['Order'],
    });
  });
});

describe('what a rewind of some objects is estimated to send, for what it writes to the others', () => {
  /**
   * `count` objects whose records hang from `parent` by `field`, each
   * described, as an org's objects that people work in are: a removal reads
   * what depends on a record of `parent` through each.
   */
  const hanging = (parent: string, field: string, count: number) => ({
    fields: Object.fromEntries(
      Array.from({ length: count }, (_, n) => [
        `${parent}Note${n}__c`,
        [...STAMP_FIELDS, writable(field, 'reference', { referenceTo: [parent] })],
      ]),
    ),
    children: Array.from({ length: count }, (_, n) => ({
      childSObject: `${parent}Note${n}__c`,
      field,
      cascadeDelete: true,
    })),
  });

  /** What the rewind of `objects` sent, against what its own preview estimated. */
  async function sentAndEstimated(
    t: Taken,
    objects: readonly string[],
    accepted: { acceptNoUndo?: boolean } = {},
  ): Promise<{ sent: number; estimated: number }> {
    clock.now = PREVIEWED;
    const preview = await previewCheckpoint(
      { org: t.org, store: t.store },
      { ...request(t), objects: [...objects], acceptOutside: true, reusesPreview: true },
    );
    if (!preview.previewed) throw new Error(preview.refusal.message);
    const result = resultOf(
      await rewound(t, preview.diff.previewId, {
        request: {
          objects: [...objects],
          acceptOutside: true,
          ...accepted,
          reusesPreview: preview.diff,
        },
      }),
    );
    return { sent: result.apiRequests.used, estimated: preview.estimate.apiRequests };
  }

  /** A price book made since, an account, and a deal of it at that price book, its object one that 30 hang from. */
  async function dealAtABook(): Promise<Taken> {
    const notes = hanging('Opportunity', 'Deal__c', 30);
    const t = await taken(
      baseRecords,
      new RewindTestOrg({
        fields: { ...FIELDS, Pricebook2: [...STAMP_FIELDS, writable('Name')], ...notes.fields },
        children: {
          ...CHILDREN,
          Pricebook2: [
            { childSObject: 'Opportunity', field: 'Pricebook2Id', restrictedDelete: true },
          ],
          Opportunity: [...(CHILDREN.Opportunity ?? []), ...notes.children],
        },
      }),
      [...PICKED, 'Pricebook2'],
    );
    clock.now = SINCE;
    t.org.add('Pricebook2', { Id: book(7), LastModifiedById: COLLEAGUE });
    t.org.add('Account', { Id: account(7), Name: 'Made since', LastModifiedById: COLLEAGUE });
    t.org.add('Opportunity', {
      Id: opportunity(7),
      Name: 'Made since',
      AccountId: account(7),
      Pricebook2Id: book(7),
      LastModifiedById: COLLEAGUE,
    });
    return t;
  }

  it('counts the removal of a deal not picked it sends on its own before the price book it points at: its estimate holds what it sends', async () => {
    // Left out, a rewind of an account and a price book that sent their deal
    // on its own was estimated 86 requests and sent 101, live.
    const { sent, estimated } = await sentAndEstimated(
      await dealAtABook(),
      ['Account', 'Pricebook2'],
      { acceptNoUndo: true },
    );

    expect(estimated, `sent ${sent}`).toBeGreaterThanOrEqual(sent);
  });

  /** An account made since, and an order activated under it, its object one that 30 hang from. */
  async function orderUnderAccount(): Promise<Taken> {
    const lines = hanging('Order', 'Order__c', 30);
    const t = await taken(
      (org) => {
        baseRecords(org);
        org.add('OrderStatus', { Id: 'status-1', ApiName: 'Draft', StatusCode: 'Draft' });
        org.add('OrderStatus', { Id: 'status-2', ApiName: 'Activated', StatusCode: 'Activated' });
      },
      new RewindTestOrg({
        fields: {
          ...FIELDS,
          Order: [
            ...(FIELDS.Order ?? []),
            writable('AccountId', 'reference', { referenceTo: ['Account'] }),
          ],
          ...lines.fields,
        },
        children: {
          ...CHILDREN,
          Account: [
            ...(CHILDREN.Account ?? []),
            { childSObject: 'Order', field: 'AccountId', cascadeDelete: true },
          ],
          Order: lines.children,
        },
      }),
      [...PICKED, 'Order'],
    );
    clock.now = SINCE;
    t.org.add('Account', { Id: account(7), Name: 'Made since', LastModifiedById: COLLEAGUE });
    t.org.add('Order', {
      Id: order(7),
      Status: 'Activated',
      AccountId: account(7),
      LastModifiedById: COLLEAGUE,
    });
    return t;
  }

  it('counts the order not picked it sets back to Draft before the account it goes with: its estimate holds what it sends', async () => {
    // Left out, a rewind of accounts whose order went with one sent 88
    // requests for 75 estimated, live.
    const { sent, estimated } = await sentAndEstimated(await orderUnderAccount(), ['Account']);

    expect(estimated, `sent ${sent}`).toBeGreaterThanOrEqual(sent);
  });

  it('counts the describe of the order it never sends and the read back of its status: its estimate says what it sends', async () => {
    // Uncounted, the describe that reads what holds the order, and the read
    // back of its status once the account went, live: 83 for 88.
    const { sent, estimated } = await sentAndEstimated(await orderUnderAccount(), ['Account']);

    expect(estimated).toBe(sent);
  });

  it('says what it sends where it writes to no object not picked', async () => {
    const t = await orderUnderAccount();
    t.org.trash('Order', order(7));
    t.org.hardDelete('Order', order(7));

    const { sent, estimated } = await sentAndEstimated(t, ['Account']);

    expect(estimated).toBe(sent);
  });

  it('refuses before its first write, as its own gate counts that order, a rewind past what the org has left today', async () => {
    const { sent } = await sentAndEstimated(await orderUnderAccount(), ['Account']);
    removeTaken();
    const t = await orderUnderAccount();
    clock.now = PREVIEWED;
    const preview = await previewCheckpoint(
      { org: t.org, store: t.store },
      { ...request(t), objects: ['Account'], acceptOutside: true },
    );
    if (!preview.previewed) throw new Error(preview.refusal.message);
    t.org.limits = { Max: 15_000, Remaining: sent - 1 };

    const outcome = await rewound(t, preview.diff.previewId, {
      request: { objects: ['Account'], acceptOutside: true, reusesPreview: preview.diff },
    });

    expect(outcome.rewound).toBe(false);
    if (outcome.rewound) return;
    expect(outcome.refusal.code).toBe('API_BUDGET');
    expect(t.org.deletes).toEqual([]);
  });
});
