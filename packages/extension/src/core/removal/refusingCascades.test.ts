import { describe, expect, it } from 'vitest';
import { setBackToDraftOf } from './recordsToDraft';
import {
  alwaysRefused,
  deleteMeets,
  refusedForItself,
  REFUSING_CASCADES,
} from './refusingCascades';

describe('REFUSING_CASCADES', () => {
  it('meets every refusal of its table a way of its own: what is refused whatever goes first, an order past Draft set back to Draft, a closed won opportunity counted by its rows', () => {
    expect(
      REFUSING_CASCADES.filter((entry) => entry.refused === 'always').map((entry) => entry.child),
    ).toEqual(['Entitlement']);
    const drafted = REFUSING_CASCADES.filter((entry) => entry.refused === 'pastDraft').map(
      (entry) => entry.child,
    );
    expect(drafted).toEqual(['Order']);
    expect(setBackToDraftOf(drafted)).toEqual(drafted);
    expect(
      REFUSING_CASCADES.filter((entry) => entry.refused === 'closedWon').map((entry) => [
        entry.child,
        entry.rows,
      ]),
    ).toEqual([['Opportunity', { field: 'IsWon', value: true }]]);
  });
});

describe('alwaysRefused', () => {
  it('says the org refuses an entitlement’s account whatever goes first, by any case of its names, its parent checked when given', () => {
    expect(alwaysRefused('Entitlement', 'AccountId')).toBe(true);
    expect(alwaysRefused('entitlement', 'accountid', 'ACCOUNT')).toBe(true);
    expect(alwaysRefused('Entitlement', 'AccountId', 'Contact')).toBe(false);
    expect(alwaysRefused('Entitlement', 'ServiceContractId')).toBe(false);
  });

  it('says nothing of a refusal met only while a record is past Draft or closed won: those records are told apart', () => {
    expect(alwaysRefused('Order', 'AccountId', 'Account')).toBe(false);
    expect(alwaysRefused('Opportunity', 'AccountId', 'Account')).toBe(false);
  });
});

describe('deleteMeets', () => {
  const both = { cascadeDelete: true, restrictedDelete: true };

  const lookup = (childSObject: string, field: string, flags: object = {}) => ({
    childSObject,
    field,
    ...flags,
  });

  it('refuses an account for its entitlement, though the describe says that it goes along', () => {
    expect(deleteMeets(lookup('Entitlement', 'AccountId', both), 'Account')).toEqual({
      along: false,
      refusals: [{ how: 'refused' }],
    });
  });

  it('tells apart the orders and opportunities that go along from those that keep their account', () => {
    expect(deleteMeets(lookup('Order', 'AccountId', both), 'Account')).toEqual({
      along: true,
      alongRows: "StatusCode = 'Draft'",
      refusals: [{ how: 'activated', rows: "StatusCode != 'Draft'" }],
    });
    expect(
      deleteMeets(lookup('Opportunity', 'AccountId', { cascadeDelete: true }), 'Account'),
    ).toEqual({
      along: true,
      alongRows: 'IsWon = false',
      refusals: [{ how: 'maybe', rows: 'IsWon = true' }],
    });
  });

  it('tells an activated order from a draft one by whatever lookup it names the record', () => {
    const activated = { how: 'activated', rows: "StatusCode != 'Draft'" };
    const draft = "StatusCode = 'Draft'";
    for (const field of ['BillToContactId', 'ShipToContactId', 'CustomerAuthorizedById']) {
      expect(deleteMeets(lookup('Order', field, { restrictedDelete: true }), 'Contact')).toEqual({
        along: false,
        refusals: [activated, { how: 'refused', rows: draft }],
      });
    }
    expect(deleteMeets(lookup('Order', 'Site__c', { cascadeDelete: true }), 'Site__c')).toEqual({
      along: true,
      alongRows: draft,
      refusals: [activated],
    });
    expect(deleteMeets(lookup('Order', 'Site__c', both), 'Site__c')).toEqual({
      along: false,
      refusals: [activated, { how: 'maybe', rows: draft }],
    });
    // One the org empties keeps nothing there, whatever the order's status.
    expect(deleteMeets(lookup('Order', 'Site__c'), 'Site__c')).toEqual({
      along: false,
      refusals: [],
    });
  });

  it('refuses for a lookup the describe restricts, and is sure of nothing it was not seen to do', () => {
    expect(deleteMeets(lookup('Case', 'ContactId', { restrictedDelete: true }), 'Contact')).toEqual(
      { along: false, refusals: [{ how: 'refused' }] },
    );
    // Flagged both ways, and its org's answer not known: what may happen.
    expect(deleteMeets(lookup('Contract', 'AccountId', both), 'Account')).toEqual({
      along: false,
      refusals: [{ how: 'maybe' }],
    });
    // Seen to go along with its product.
    expect(deleteMeets(lookup('PricebookEntry', 'Product2Id', both), 'Product2')).toEqual({
      along: true,
      refusals: [],
    });
  });

  it('refuses nothing for a child that goes along, or for a lookup the org empties', () => {
    expect(deleteMeets(lookup('Contact', 'AccountId', { cascadeDelete: true }), 'Account')).toEqual(
      { along: true, refusals: [] },
    );
    expect(deleteMeets(lookup('Lead', 'ConvertedAccountId'), 'Account')).toEqual({
      along: false,
      refusals: [],
    });
  });
});

describe('refusedForItself', () => {
  it('names the activated orders and their products, and nothing of another object', () => {
    expect(refusedForItself('Order')).toBe("StatusCode != 'Draft'");
    expect(refusedForItself('OrderItem')).toBe("Order.StatusCode != 'Draft'");
    expect(refusedForItself('Contract')).toBeUndefined();
  });
});
