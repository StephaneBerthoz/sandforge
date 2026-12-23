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
    // Two records matched: nothing to link, and nothing to say of a link.
    const several = { ...refusedOn('LastName'), existingId: undefined };
    const byValue: OperationOutcome = {
      success: false,
      errors: ['DUPLICATE_VALUE: duplicate value found'],
      existingId: HELD,
    };

    for (const answer of [saved, several, byValue]) {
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
        "source holds it. Turn the target's duplicate rule off while the run writes, and it is " +
        'written as a new record.',
    ]);
    expect(JSON.stringify(answer)).not.toContain('Drawn');
  });

  it('names the option that keeps the numbers as read when a drawn one alone kept it from a link', () => {
    const answer = ruledRowLink(row({ sent: DRAWN }), refusedOn('Phone'));

    expect(answer.existingId).toBeUndefined();
    expect(answer.errors[0]).toContain(
      'Keep the emails and phone numbers as read (--keep-contact-points), or turn the target',
    );
    // Drawn, and not what the rule compared: linked.
    expect(ruledRowLink(row({ sent: DRAWN }), refusedOn('LastName')).existingId).toBe(HELD);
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
