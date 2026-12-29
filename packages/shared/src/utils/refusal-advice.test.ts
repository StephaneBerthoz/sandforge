import { describe, expect, it } from 'vitest';
import { hintVariantOf } from './error-hints.js';
import { refusalAdviceLines } from './refusal-advice.js';

const PERSON = 'INVALID_CROSS_REFERENCE_KEY: Cannot select a person account [AccountId]';
const CURRENCY =
  'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: Account Currency: invalid currency code: GBP [CurrencyIsoCode]';
const ORDER =
  'ENTITY_IS_LOCKED: Unable to modify activated Order: cannot delete Order, or add or remove Order Products';
const CONTRACT = 'ENTITY_IS_LOCKED: Unable to modify activated Contract';
const PRIVATE =
  "INVALID_CROSS_REFERENCE_KEY: You can't associate a private contact with an account [ContactId]";
const LOST = 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id';

describe('refusalAdviceLines', () => {
  it('says once what to do about the contacts of person accounts a target refused', () => {
    const lines = refusalAdviceLines([LOST, PERSON, PERSON]);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^what to do: the account it names is a person account there/);
    expect(lines[0]).toContain('point it to a business account');
  });

  it('says a relation is refused for a contact without an account, not for a lost record', () => {
    const [line, ...more] = refusalAdviceLines([PRIVATE, LOST, PRIVATE]);

    expect(more).toEqual([]);
    expect(line).toMatch(/^what to do: the contact it relates has no account there/);
    expect(line).toContain('Give the contact an account there first');
  });

  it('adds nothing under a relation the run held back itself, which says what to do', () => {
    const held =
      'Not written: its contact goes in without its account, outside the clone, and the target ' +
      `refuses the relation of a contact without an account (${PRIVATE}). Add its Account to the ` +
      'clone: 001000000000001AAA.';

    expect(refusalAdviceLines([held])).toEqual([]);
    // The panel words the code by what happened there too.
    expect(hintVariantOf('INVALID_CROSS_REFERENCE_KEY', held)).toContain(
      'errors.privateContactRelated.explanation',
    );
  });

  it('says to activate a currency the org does not hold active, not to add a value to a picklist', () => {
    const [line, ...more] = refusalAdviceLines([CURRENCY, CURRENCY]);

    expect(more).toEqual([]);
    expect(line).toContain('Activate it there: Setup > Company Settings > Manage Currencies');
  });

  it('says an activated order or contract is that, and held by no approval', () => {
    const [order, ...more] = refusalAdviceLines([ORDER, ORDER]);
    expect(more).toEqual([]);
    expect(order).toContain('the order is activated, and no approval holds it');
    expect(order).toContain('set the order back to Draft there');

    const [contract] = refusalAdviceLines([CONTRACT]);
    expect(contract).toContain('the contract is activated, and no approval holds it');
    expect(contract).toContain('never goes back to Draft');
    // A record an approval does lock keeps the org's words alone.
    expect(refusalAdviceLines(['ENTITY_IS_LOCKED: the entity is locked for editing'])).toEqual([]);
  });

  it('says nothing of a refusal whose own words are enough', () => {
    expect(refusalAdviceLines([LOST])).toEqual([]);
    const value =
      'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field';
    expect(refusalAdviceLines([value])).toEqual([]);
    expect(refusalAdviceLines([])).toEqual([]);
  });

  it('tells apart the refusals the panel words apart', () => {
    for (const error of [PERSON, PRIVATE, CURRENCY, ORDER, CONTRACT]) {
      expect(hintVariantOf(error.split(':')[0], error)).toBeDefined();
      expect(refusalAdviceLines([error])).toHaveLength(1);
    }
    expect(hintVariantOf('INVALID_CROSS_REFERENCE_KEY', LOST)).toBeUndefined();
  });
});
