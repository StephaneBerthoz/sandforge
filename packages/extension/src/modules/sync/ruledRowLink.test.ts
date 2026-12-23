import { describe, expect, it } from 'vitest';
import type { OperationOutcome } from './DataSync.js';
import { ruledRowLink, type RuledSyncRow } from './ruledRowLink.js';

const HELD = '003000000000007AAA';

/** What the target answers a row sent on its own, its rule having compared `fields`. */
const refusedOn = (...fields: string[]): OperationOutcome => ({
  success: false,
  errors: ['DUPLICATES_DETECTED: Use one of these records?'],
  existingId: HELD,
  duplicateMatch: { fields, rules: ['Contact_Match'] },
});

/** A contact written as the source holds it. */
const row = (over: Partial<RuledSyncRow> = {}): RuledSyncRow => {
  const source = { LastName: 'Roe', Email: 'jane@acme.com', Phone: '+33 1 23 45 67 89' };
  return {
    source,
    made: source,
    sent: source,
    mappings: [],
    contactPoint: (field) => field === 'Email' || field === 'Phone',
    ...over,
  };
};

const DRAWN = { LastName: 'Roe', Email: 'jane@acme.com', Phone: '+33 1 99 00 00 01' };

describe('ruledRowLink', () => {
  it('links a row the rule matched on what the source holds', () => {
    const answer = refusedOn('LastName', 'Email');

    expect(ruledRowLink(row(), answer)).toBe(answer);
  });

  it('leaves alone an answer that is not a refusal of a rule that named one record', () => {
    const anonymized = row({ made: { LastName: 'Drawn' }, sent: { LastName: 'Drawn' } });
    const saved: OperationOutcome = { success: true, id: HELD, errors: [] };
    const byValue: OperationOutcome = {
      success: false,
      errors: ['DUPLICATE_VALUE: duplicate value found'],
      existingId: HELD,
    };

    // What a rule matched, and no record of the object it is sure of.
    const unnamed = { ...refusedOn('LastName'), existingId: undefined };

    for (const answer of [saved, byValue, unnamed]) {
      expect(ruledRowLink(anonymized, answer)).toBe(answer);
    }
  });

  it('refuses the link of a value the run wrote of its own, naming the field and how to have the record written', () => {
    const made = { LastName: 'Drawn', Email: 'jane@acme.com' };

    const answer = ruledRowLink(row({ made, sent: made }), refusedOn('LastName', 'Email'));

    expect(answer.existingId).toBeUndefined();
    expect(answer.errors).toEqual([
      'DUPLICATES_DETECTED: Use one of these records? Not linked to the record the rule names, ' +
        'which may be another one: the rule matched this one on LastName, not written as the ' +
        "source holds it. To have it written as a new record, turn the target's duplicate rule " +
        'off while the run writes.',
    ]);
    expect(JSON.stringify(answer)).not.toContain('Drawn');
  });

  it('says what each way out does of the row when a drawn number alone kept it from a link, with the setting of the panel', () => {
    const answer = ruledRowLink(row({ sent: DRAWN }), refusedOn('Phone'));

    expect(answer.existingId).toBeUndefined();
    expect(answer.errors[0]).toContain(
      'With the emails and phone numbers written as read (untick Neutralize emails and phone ' +
        'numbers in the panel, or --keep-contact-points), it is linked to the record the rule ' +
        'then matches, or written as a new record when it matches none. To have it written as a ' +
        "new record either way, turn the target's duplicate rule off while the run writes.",
    );
    // Drawn, and not what the rule compared: linked.
    expect(ruledRowLink(row({ sent: DRAWN }), refusedOn('LastName')).existingId).toBe(HELD);
  });

  it('links none of several records the rule matched, and says how many, and what leads to a link or to a new record', () => {
    const several = (fields: string[]): OperationOutcome => ({
      ...refusedOn(...fields),
      existingId: undefined,
      matchedSeveral: 3,
    });

    const asRead = ruledRowLink(row(), several(['LastName']));
    const drawn = ruledRowLink(row({ sent: DRAWN }), several(['Phone']));

    expect(asRead.existingId).toBeUndefined();
    expect(asRead.errors).toEqual([
      'DUPLICATES_DETECTED: Use one of these records? Not linked: the rule matched 3 records of ' +
        'the target, and nothing says which of them it is. To have it linked, leave one of them in ' +
        'the target, the others merged into it or deleted. To have it written as a new record, ' +
        "turn the target's duplicate rule off while the run writes.",
    ]);
    // Matched on a value of the run's own, merging them would link nothing.
    expect(drawn.errors[0]).toContain(
      'Not linked to one of the 3 records the rule names, which may be others: the rule matched ' +
        'this one on Phone',
    );
    expect(drawn.errors[0]).toContain('--keep-contact-points');
    expect(drawn.errors[0]).not.toContain('merge');
  });

  it('does not take the target’s id of a parent for a value of the run’s own', () => {
    const source = { LastName: 'Roe', AccountId: '001000000000001AAA' };
    const sent = { LastName: 'Roe', AccountId: '001000000000901AAA' };

    const answer = ruledRowLink(
      row({ source, made: source, sent }),
      refusedOn('LastName', 'AccountId'),
    );

    expect(answer.existingId).toBe(HELD);
  });

  it('links nothing the target did not say the fields of when a value was the run’s own, and says so', () => {
    const made = { LastName: 'Drawn', Email: 'jane@acme.com' };

    const own = ruledRowLink(row({ made, sent: made }), refusedOn());

    expect(own.existingId).toBeUndefined();
    expect(own.errors[0]).toContain('the target did not say which fields the rule matched');
    // Written as read, whatever the rule compared.
    expect(ruledRowLink(row(), refusedOn()).existingId).toBe(HELD);
  });

  it('reads an empty field alike however each side tells it', () => {
    const source = { LastName: 'Roe', Email: null };
    const made = { LastName: 'Roe', Email: '' };

    expect(
      ruledRowLink(row({ source, made, sent: made }), refusedOn('LastName', 'Email')).existingId,
    ).toBe(HELD);
  });
});
