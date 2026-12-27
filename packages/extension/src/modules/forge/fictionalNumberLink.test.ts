import { describe, expect, it, vi } from 'vitest';
import {
  NamesHeld,
  fictionalNumberNote,
  fictionalNumbersNamed,
  type RowOfANumber,
} from './fictionalNumberLink.js';

const HELD = '003Fk00000AbCdEIAV';
const NUMBER = '+33 6 39 98 12 34';

/** What a unique index refuses a row with, on `field`. */
const unique = (field: string): string[] => [
  `DUPLICATE_VALUE: duplicate value found: ${field} duplicates value on record with id: ${HELD}`,
];

const row = (payload: Record<string, unknown>, more: Partial<RowOfANumber> = {}): RowOfANumber => ({
  payload,
  read: payload,
  ...more,
});

describe('fictionalNumbersNamed', () => {
  const payload = { LastName: 'Roe', Phone: NUMBER, Badge__c: 'B-7' };

  it('says the number a unique index refused the row on, however it is written', () => {
    expect(fictionalNumbersNamed({ errors: unique('Phone') }, { payload })).toEqual(['Phone']);
    for (const Phone of ['0639981234', '+33639981234', '(063) 998-1234', '0033 6 39 98 12 34']) {
      expect(fictionalNumbersNamed({ errors: unique('Phone') }, { payload: { Phone } })).toEqual([
        'Phone',
      ]);
    }
  });

  it('says nothing of a refusal on another value, or on a number that is no fiction', () => {
    expect(fictionalNumbersNamed({ errors: unique('Badge__c') }, { payload })).toBeUndefined();
    expect(
      fictionalNumbersNamed(
        { errors: unique('Phone') },
        { payload: { Phone: '+33 1 23 45 67 89' } },
      ),
    ).toBeUndefined();
    expect(fictionalNumbersNamed({ errors: ['UNKNOWN: no'] }, { payload })).toBeUndefined();
  });

  it('says nothing of a number the run drew, which is read apart', () => {
    expect(
      fictionalNumbersNamed({ errors: unique('Phone'), own: new Set(['Phone']) }, { payload }),
    ).toBeUndefined();
  });

  it('says the numbers a duplicate rule matched the row on when it matched it on nothing else', () => {
    const rule = (...matchedOn: { name: string; compared: 'same' | 'other' | 'unsaid' }[]) =>
      fictionalNumbersNamed({ errors: ['DUPLICATES_DETECTED: Use one?'], matchedOn }, { payload });

    expect(rule({ name: 'phone', compared: 'same' })).toEqual(['phone']);
    // Found otherwise, the name is no reason of the match; found the same, it is.
    const name = { name: 'LastName', compared: 'other' } as const;
    expect(rule(name, { name: 'Phone', compared: 'same' })).toEqual(['Phone']);
    expect(
      rule({ ...name, compared: 'same' }, { name: 'Phone', compared: 'same' }),
    ).toBeUndefined();
    expect(
      rule({ ...name, compared: 'unsaid' }, { name: 'Phone', compared: 'unsaid' }),
    ).toBeUndefined();
  });
});

describe('NamesHeld', () => {
  /** What the target answers of the record it names. */
  const target = (record: Record<string, unknown> | undefined) =>
    vi.fn(async (_soql: string) => (record ? [{ Id: HELD, ...record }] : []));

  const verdictOf = async (
    record: Record<string, unknown> | undefined,
    of: RowOfANumber,
  ): Promise<unknown> => {
    const names = new NamesHeld(target(record));
    await names.read('Contact', [{ id: HELD, row: of }]);
    return names.verdict(HELD, of);
  };

  it('tells the copy of the same person from another one with the same number', async () => {
    const jane = row({ FirstName: 'Jane', LastName: 'Roe', Phone: NUMBER });

    expect(await verdictOf({ FirstName: 'Jane', LastName: 'Roe' }, jane)).toBe('same');
    expect(await verdictOf({ FirstName: 'JANE ', LastName: 'roe' }, jane)).toBe('same');
    expect(await verdictOf({ FirstName: 'John', LastName: 'Roe' }, jane)).toBe('other');
    expect(await verdictOf({ FirstName: null, LastName: 'Roe' }, jane)).toBe('other');
    expect(await verdictOf(undefined, jane)).toBe('other');
  });

  it('reads a name of one field, and one the source holds none of', async () => {
    expect(await verdictOf({ Name: 'Acme' }, row({ Name: 'Acme', Phone: NUMBER }))).toBe('same');
    expect(await verdictOf({ Name: 'Other' }, row({ Name: 'Acme', Phone: NUMBER }))).toBe('other');
    const noFirst = row({ LastName: 'Roe' });
    expect(await verdictOf({ FirstName: null, LastName: 'Roe' }, noFirst)).toBe('same');
    expect(await verdictOf({ FirstName: 'Ann', LastName: 'Roe' }, noFirst)).toBe('other');
  });

  it('takes the name the row was read with as well as the one it was sent with', async () => {
    const anonymized = row(
      { LastName: 'Pseudonym', Phone: NUMBER },
      { read: { LastName: 'Roe', Phone: NUMBER }, source: { FirstName: 'Jane', LastName: 'Roe' } },
    );

    expect(await verdictOf({ FirstName: null, LastName: 'Pseudonym' }, anonymized)).toBe('same');
    expect(await verdictOf({ FirstName: 'Jane', LastName: 'Roe' }, anonymized)).toBe('same');
    expect(await verdictOf({ FirstName: 'Jane', LastName: 'Poe' }, anonymized)).toBe('other');
  });

  it('links nothing it has no name for, and says why', async () => {
    const query = target({ Name: 'V-0001' });
    const names = new NamesHeld(query);
    const numbered = row({ Phone__c: NUMBER });
    await names.read('Visit__c', [{ id: HELD, row: numbered }]);

    expect(names.verdict(HELD, numbered)).toBe('nameless');
    expect(query).not.toHaveBeenCalled();

    const refused = new NamesHeld(async () => {
      throw new Error('No such column');
    });
    const jane = row({ LastName: 'Roe', Phone: NUMBER });
    await refused.read('Contact', [{ id: HELD, row: jane }]);

    expect(refused.verdict(HELD, jane)).toEqual({ unread: 'No such column' });
    // Of a record nothing asked for, no name is said to differ.
    expect(new NamesHeld().verdict(HELD, jane)).toEqual({ unread: 'it was not asked for' });
  });

  it('asks once for the records of a call, a request per kind of name', async () => {
    const query = vi.fn(async (_soql: string): Promise<Record<string, unknown>[]> => []);
    const names = new NamesHeld(query);

    await names.read('Account', [
      { id: HELD, row: row({ LastName: 'Roe' }) },
      { id: '003Fk00000QrStUIAV', row: row({ LastName: 'Poe' }) },
      { id: '003Fk00000MnOpQIAV', row: row({ Name: 'Acme' }) },
    ]);

    expect(query.mock.calls.map(([soql]) => soql)).toEqual([
      `SELECT Id, FirstName, LastName FROM Account WHERE Id IN ('${HELD}', '003Fk00000QrStUIAV')`,
      "SELECT Id, Name FROM Account WHERE Id IN ('003Fk00000MnOpQIAV')",
    ]);
  });
});

describe('fictionalNumberNote', () => {
  it('names the field and why the record is not taken for the row’s, never a value', () => {
    expect(fictionalNumberNote(['Phone'], 'other')).toBe(
      'Not linked to the record the target names: Phone holds a phone number of the range kept ' +
        "for fiction, which two people may share, and that record does not carry this one's name.",
    );
    expect(fictionalNumberNote(['Phone', 'MobilePhone'], 'nameless')).toContain(
      'Phone, MobilePhone hold phone numbers of the range',
    );
    expect(fictionalNumberNote(['Phone'], { unread: 'No such column' })).toContain(
      'the name of that record could not be read (No such column)',
    );
  });
});
