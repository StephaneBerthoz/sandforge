import { describe, expect, it, vi } from 'vitest';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import { cloneRowLinks } from './cloneRuledRows.js';

/** The record the target holds. */
const HELD = '001000000000009AAA';

const field = (name: string, type = 'string', more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: type === 'reference',
  type,
  ...more,
});

const FIELDS: readonly FieldInfo[] = [
  field('Name'),
  field('Status'),
  field('ParentId', 'reference'),
  field('Phone', 'phone', { length: 40 }),
  field('Mobile_Key__c', 'phone', { length: 40 }),
  field('Email__c', 'email', { length: 80 }),
  field('Code__c'),
];

const READ = {
  Id: '001S00000000001AAA',
  Name: 'Acme',
  Status: 'Activated',
  ParentId: '001S00000000002AAA',
  Phone: '+33 1 42 68 53 00',
  Mobile_Key__c: '+33 6 42 68 53 00',
  Email__c: 'jane@acme.com',
  Code__c: 'A-1',
};

/** The record as the copy sends it by default: its parent's copy, a draft, its contact points drawn. */
const SENT = {
  Name: 'Acme',
  Status: 'Draft',
  ParentId: '001000000000001AAA',
  Phone: '+33 1 99 00 00 01',
  Mobile_Key__c: '+33 6 39 98 00 01',
  Email__c: 'jane@acme.com.invalid',
  Code__c: 'A-1',
};

/** The links of one record, and the calls the writer is given with it. */
const links = (
  over: {
    sent?: Record<string, unknown>;
    read?: Record<string, unknown>;
    neutralized?: boolean;
  } = {},
) => {
  const rows = cloneRowLinks({
    objectApiName: 'Account',
    read: [over.read ?? READ],
    fields: FIELDS,
    neutralized: over.neutralized ?? true,
  });
  return { ...rows, calls: rows.calls([over.sent ?? SENT], [0]) };
};

/** What a unique index says, naming the record that holds the value and its field. */
const indexed = (on: string): OperationOutcome => ({
  success: false,
  errors: [
    `DUPLICATE_VALUE: duplicate value found: ${on} duplicates value on record with id: ${HELD}`,
  ],
  existingId: HELD,
});

/** What a record created on its own is answered, the rule having compared `fields`. */
const ruled = (...fields: string[]): OperationOutcome => ({
  success: false,
  errors: ['DUPLICATES_DETECTED: Use one of these records?'],
  existingId: HELD,
  duplicateMatch: { fields, rules: ['Account_Match'] },
});

describe('cloneRowLinks', () => {
  it.each(['Name', 'ParentId', 'Code__c', 'Email__c'])(
    'links a record the rule matched on %s, written as the source holds it',
    (on) => {
      const answer = links().calls.ruledAlone?.(0, ruled(on));
      expect(answer?.existingId).toBe(HELD);
    },
  );

  it.each([
    ['a number the copy drew', 'Phone'],
    ['a status it wrote as a draft', 'Status'],
  ])('leaves refused a record the rule matched on %s', (_, on) => {
    const answer = links().calls.ruledAlone?.(0, ruled(on));

    expect(answer?.existingId).toBeUndefined();
    expect(answer?.errors[0]).toContain(`the rule matched this one on ${on}`);
  });

  describe('a number of the range kept for fiction, which the source already held', () => {
    /** A record copied from an org a run filled: its numbers go as read. */
    const FICTIONAL = '+33 6 39 98 12 34';
    const held = { ...READ, Phone: FICTIONAL, Mobile_Key__c: FICTIONAL };
    const sent = { ...SENT, Phone: FICTIONAL, Mobile_Key__c: FICTIONAL };
    /** The target, whose record of that number goes by `name`. */
    const target = (name: string) => vi.fn(async (_soql: string) => [{ Id: HELD, Name: name }]);
    /** What a record sent on its own comes to, its answer read as the writer reads it. */
    const refusedOn = async (fields: string[], query = target('Globex')) => {
      const { calls } = links({ read: held, sent });
      const answer = ruled(...fields);
      await calls.readNamed?.(0, answer, query);
      return { outcome: calls.ruledAlone?.(0, answer), query };
    };

    it('links a record the rule matched on that number alone to the one that carries its name', async () => {
      const { outcome, query } = await refusedOn(['Phone'], target('ACME '));

      expect(outcome?.existingId).toBe(HELD);
      expect(query.mock.calls).toEqual([
        [expect.stringMatching(/^SELECT Id, Name FROM Account WHERE Id IN \(/)],
      ]);
    });

    it("leaves it refused when the record named is another person's, and says why", async () => {
      const { outcome } = await refusedOn(['Phone']);

      expect(outcome?.existingId).toBeUndefined();
      expect(outcome?.errors[0]).toMatch(
        /Phone holds a phone number of the range kept for fiction, which two people may share, and that record does not carry this one's name\./,
      );
    });

    it('links a record the rule matched on its name as well, and asks nothing', async () => {
      const { outcome, query } = await refusedOn(['Name', 'Phone']);

      expect(outcome?.existingId).toBe(HELD);
      expect(query).not.toHaveBeenCalled();
    });

    it('reads the name too of the record that holds that number in a unique field', async () => {
      const rows = links({ read: held, sent });
      const refused = [indexed('Mobile_Key__c')];
      const own = await rows.calls.linksTaken?.([0], refused, target('Acme'));
      const other = await rows.calls.linksTaken?.([0], refused, target('Globex'));

      expect(rows.settled(own ?? [])[0].existingId).toBe(HELD);
      const [answer] = rows.settled(other ?? []);
      expect(answer.existingId).toBeUndefined();
      // The copy leaves no field out of an object: that way out is not offered.
      expect(answer.errors[0]).toMatch(/give it another number in the source\.$/);
    });
  });

  it('links no record the rule matched on a lookup alone it was sent without, blank in the target as well', () => {
    // Nothing else of the record is the copy's own.
    const answer = links({
      read: { Name: 'Acme', ParentId: READ.ParentId },
      sent: { Name: 'Acme' },
    }).calls.ruledAlone?.(0, ruled('ParentId'));

    expect(answer?.existingId).toBeUndefined();
    expect(answer?.errors[0]).toContain('the rule matched this one on ParentId, ');
  });

  it('links a record a unique index refused on a field written as read, an address under .invalid included', () => {
    for (const on of ['Code__c', 'Email__c']) {
      const [answer] = links().settled([indexed(on)]);
      expect(answer.existingId, on).toBe(HELD);
      expect(answer.errors).toEqual(indexed(on).errors);
    }
  });

  it('never links a record by a number the copy drew that another record holds, and says what would link it', () => {
    const [answer] = links().settled([indexed('Mobile_Key__c')]);

    expect(answer.existingId).toBeUndefined();
    expect(answer.errors).toEqual([
      `${indexed('Mobile_Key__c').errors[0]} Not linked to the record the target names, which ` +
        'may be another one: the copy drew Mobile_Key__c itself, a contact point that reaches no ' +
        'one. With the emails and phone numbers written as read (tick Keep emails and phone ' +
        'numbers as they are), it is linked to the record that holds its own value, or written ' +
        'when none does.',
    ]);
    // Kept as read, the number is the record's own, and the way out holds.
    const kept = { ...SENT, Phone: READ.Phone, Mobile_Key__c: READ.Mobile_Key__c };
    const [asRead] = links({ sent: kept, neutralized: false }).settled([indexed('Mobile_Key__c')]);
    expect(asRead.existingId).toBe(HELD);
  });

  it('leaves refused a record an index refused without naming a field, when the copy drew one', () => {
    const [drawn] = links().settled([indexed('<unknown>')]);
    expect(drawn.existingId).toBeUndefined();
    expect(drawn.errors[0]).toContain('the refusal names no field, and the copy drew');

    const [asRead] = links({
      sent: { Name: 'Acme', Email__c: 'jane@acme.com.invalid' },
      read: { Name: 'Acme', Email__c: 'jane@acme.com' },
    }).settled([indexed('<unknown>')]);
    expect(asRead.existingId).toBe(HELD);
  });

  it('leaves alone a record written, one refused for something else, and one its own call settled', () => {
    const rows = links();
    const written: OperationOutcome = { success: true, id: HELD, errors: [] };
    const other: OperationOutcome = { success: false, errors: ['REQUIRED_FIELD_MISSING: Name'] };
    expect(rows.settled([written])).toEqual([written]);
    expect(rows.settled([other])).toEqual([other]);

    const alone = rows.calls.ruledAlone?.(0, { ...ruled('Phone'), matchedSeveral: 2 });
    // Settled once: its reason is not said a second time.
    expect(rows.settled(alone ? [alone] : [])).toEqual([alone]);
  });

  it('reads a record sent again by the place it has among those read, and by its last values', () => {
    const rows = cloneRowLinks({
      objectApiName: 'Account',
      read: [READ, { ...READ, Name: 'Globex' }],
      fields: FIELDS,
      neutralized: true,
    });
    rows.calls([SENT, { ...SENT, Name: 'Globex' }], [0, 1]);

    // The second goes again on its own, in another form: linked by its name.
    const again = rows.calls([{ ...SENT, Name: 'Globex', Email__c: 'jane@acme.com.test' }], [1]);

    expect(again.ruledAlone?.(0, ruled('Name', 'Email__c')).existingId).toBe(HELD);
    expect(again.ruledAlone?.(0, ruled('Phone')).existingId).toBeUndefined();
  });
});
