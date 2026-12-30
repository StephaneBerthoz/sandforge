import { describe, expect, it } from 'vitest';
import { setBackToDraftOf } from './recordsToDraft';
import { alwaysRefused, deleteMeets, REFUSING_CASCADES } from './refusingCascades';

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

  it('refuses an account for its entitlement, though the describe says that it goes along', () => {
    expect(
      deleteMeets({ childSObject: 'Entitlement', field: 'AccountId', ...both }, 'Account'),
    ).toEqual({ along: false, refusal: { how: 'refused' } });
  });

  it('tells apart the orders and opportunities that go along from those that keep their account', () => {
    expect(deleteMeets({ childSObject: 'Order', field: 'AccountId', ...both }, 'Account')).toEqual({
      along: true,
      refusal: { how: 'activated', rows: "StatusCode != 'Draft'", others: "StatusCode = 'Draft'" },
    });
    expect(
      deleteMeets(
        { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
        'Account',
      ),
    ).toEqual({
      along: true,
      refusal: { how: 'maybe', rows: 'IsWon = true', others: 'IsWon = false' },
    });
  });

  it('refuses for a lookup the describe restricts, and is sure of nothing it was not seen to do', () => {
    const lookup = (childSObject: string, field: string, flags: object) => ({
      childSObject,
      field,
      ...flags,
    });
    expect(deleteMeets(lookup('Case', 'ContactId', { restrictedDelete: true }), 'Contact')).toEqual(
      {
        along: false,
        refusal: { how: 'refused' },
      },
    );
    // Flagged both ways, and its org's answer not known: what may happen.
    expect(deleteMeets(lookup('Contract', 'AccountId', both), 'Account')).toEqual({
      along: false,
      refusal: { how: 'maybe' },
    });
    // Seen to go along with its product.
    expect(deleteMeets(lookup('PricebookEntry', 'Product2Id', both), 'Product2')).toEqual({
      along: true,
    });
  });

  it('refuses nothing for a child that goes along, or for a lookup the org empties', () => {
    expect(
      deleteMeets({ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }, 'Account'),
    ).toEqual({ along: true });
    expect(deleteMeets({ childSObject: 'Lead', field: 'ConvertedAccountId' }, 'Account')).toEqual({
      along: false,
    });
  });
});
