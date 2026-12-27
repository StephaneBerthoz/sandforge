import { describe, expect, it } from 'vitest';
import type { OperationOutcome } from './DataSync.js';
import { NamesHeld, fictionalNumberNote } from '../forge/fictionalNumberLink.js';
import {
  onAFictionalNumber,
  ownFieldsOfRow,
  ruledRowLink,
  uniqueRowLink,
  type RuledSyncRow,
} from './ruledRowLink.js';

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

  it('links nothing the rule matched on fields the row holds no value in, and says so', () => {
    const source = { LastName: 'Roe', Email: null, Phone: null };
    const asRead = row({ source, made: source, sent: { LastName: 'Roe' } });

    const answer = ruledRowLink(asRead, refusedOn('Email', 'Phone'));

    expect(answer.existingId).toBeUndefined();
    expect(answer.errors).toEqual([
      'DUPLICATES_DETECTED: Use one of these records? Not linked to the record the rule names, ' +
        'which may be another one: the rule matched this one on Email, Phone, which it holds no ' +
        "value in. To have it written as a new record, turn the target's duplicate rule off " +
        'while the run writes.',
    ]);
  });

  it('links nothing the rule matched on a lookup the row went without and an empty field, unless it matched a value beside them', () => {
    const source = { LastName: 'Roe', Email: null, AccountId: '001000000000001AAA' };
    const withoutIt = row({
      source,
      made: source,
      sent: { LastName: 'Roe', Email: null },
      described: new Set(['lastname', 'email', 'accountid']),
      lookups: new Set(['accountid']),
    });

    const answer = ruledRowLink(withoutIt, refusedOn('AccountId', 'Email'));

    expect(answer.existingId).toBeUndefined();
    expect(answer.errors[0]).toContain(
      'the rule matched this one on AccountId, Email, which it holds no value in.',
    );
    expect(ruledRowLink(withoutIt, refusedOn('AccountId', 'LastName')).existingId).toBe(HELD);
  });

  it('links a row matched on a fictional number its source held only to the record of its own name', async () => {
    const source = { FirstName: 'Jane', LastName: 'Roe', Phone: '+33 6 39 98 12 34' };
    const asRead = row({ source, made: source, sent: source });
    const answer = refusedOn('Phone');
    const number = onAFictionalNumber(asRead, answer);
    const named = async (LastName: string): Promise<OperationOutcome> => {
      const names = new NamesHeld(async () => [{ Id: HELD, FirstName: 'Jane', LastName }]);
      if (number) await names.read('Contact', [number]);
      return ruledRowLink(asRead, answer, names);
    };

    expect(number?.fields).toEqual(['Phone']);
    expect((await named('Roe')).existingId).toBe(HELD);
    const anothers = await named('Doe');
    expect(anothers.existingId).toBeUndefined();
    expect(anothers.errors[0]).toContain(fictionalNumberNote(['Phone'], 'other'));
    expect(anothers.errors[0]).toContain(
      "give it another number in the source, or turn the target's duplicate rule off",
    );
    // Its name read by no one, nothing says the record is the row's.
    expect(ruledRowLink(asRead, answer).existingId).toBeUndefined();
    // Matched on the name as well, drawn by the run, or no fiction: read as before.
    expect(onAFictionalNumber(asRead, refusedOn('LastName', 'Phone'))).toBeUndefined();
    expect(onAFictionalNumber(row({ sent: DRAWN }), answer)).toBeUndefined();
    expect(onAFictionalNumber(row(), answer)).toBeUndefined();
  });

  it('reads an empty field alike however each side tells it', () => {
    const source = { LastName: 'Roe', Email: null };
    const made = { LastName: 'Roe', Email: '' };

    expect(
      ruledRowLink(row({ source, made, sent: made }), refusedOn('LastName', 'Email')).existingId,
    ).toBe(HELD);
  });
});

describe('ownFieldsOfRow', () => {
  it('names what the run makes, and what it gives where the source holds nothing, no formula nor transform', () => {
    const own = ownFieldsOfRow(
      {
        source: { LastName: 'Roe', Email: 'jane@acme.com', Code: 'a-1', Region__c: '' },
        sent: {
          LastName: 'Drawn',
          Email: 'jane@acme.com',
          Code__c: 'A-1',
          Region__c: 'EU',
          Label__c: 'Roe a-1',
          Kind__c: 'Same',
        },
        mappings: [
          { sourceField: 'Code', targetField: 'Code__c', type: 'rename' },
          { sourceField: '{LastName} {Code}', targetField: 'Label__c', type: 'formula' },
          { sourceField: 'Same', targetField: 'Kind__c', type: 'constant' },
        ],
      },
      new Set(['LastName']),
    );

    expect([...own]).toEqual(['LastName', 'Region__c', 'Kind__c']);
  });
});

describe('uniqueRowLink', () => {
  const refusedFor = (field: string): OperationOutcome => ({
    success: false,
    errors: [
      `DUPLICATE_VALUE: duplicate value found: ${field} duplicates value on record with id: ` +
        HELD.slice(0, 15),
    ],
    existingId: HELD,
  });

  it('links a row refused for a value the source holds, though the run made others of it', () => {
    const made = { LastName: 'Drawn', Email: 'jane@acme.com' };
    const answer = refusedFor('Email');

    expect(uniqueRowLink(row({ made, sent: made }), answer, new Set(['LastName']))).toBe(answer);
  });

  it('refuses the link on a field the run makes, whatever value it fell on, and says what to do', () => {
    const answer = uniqueRowLink(row(), refusedFor('Email'), new Set(['Email']));

    expect(answer.existingId).toBeUndefined();
    expect(answer.errors[0]).toMatch(
      /^DUPLICATE_VALUE: .* Not linked to the record the target names/,
    );
    expect(answer.errors[0]).toContain('exclude the field from the object');
    expect(answer.errors[0]).not.toContain('jane@acme.com');
  });

  it('refuses the link on a number the run drew, and names the way to have it as read', () => {
    const answer = uniqueRowLink(row({ sent: DRAWN }), refusedFor('Phone'));

    expect(answer.existingId).toBeUndefined();
    expect(answer.errors[0]).toContain('--keep-contact-points');
  });

  it('leaves alone a row written, one that names no record, and one a duplicate rule refused', () => {
    const own = new Set(['Email', 'LastName']);
    const saved: OperationOutcome = { success: true, id: HELD, errors: [] };
    const unnamed = { ...refusedFor('Email'), existingId: undefined };
    for (const answer of [saved, unnamed, refusedOn('LastName')]) {
      expect(uniqueRowLink(row(), answer, own)).toBe(answer);
    }
  });
});
