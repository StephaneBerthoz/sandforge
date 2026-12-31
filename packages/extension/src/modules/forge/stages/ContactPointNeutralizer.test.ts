import { describe, it, expect } from 'vitest';
import type { FieldInfo } from '../ForgeExecutor.js';
import {
  ContactPointNeutralizer,
  EMAIL_FIELD_LENGTH,
  FICTIONAL_NUMBERS,
  contactPointFieldInfos,
  contactPointFieldsOf,
  contactPointsInText,
  keepsItsNumber,
  unreachableFieldsOf,
} from './ContactPointNeutralizer.js';
import { drawnContactPointOf } from './contactPointForms.js';

/** A source field as the describe gives it, writable. */
const field = (name: string, type: string, length?: number): FieldInfo => ({
  name,
  type,
  queryable: true,
  createable: true,
  isReference: false,
  ...(length !== undefined ? { length } : {}),
});

/** A number of the mobile range kept for fiction, with its country code. */
const FICTIONAL = /^\+3363998\d{4}$/;

/** A number of that range in the national form. */
const FICTIONAL_NATIONAL = /^063998\d{4}$/;

/** The digits of a number of that range, however it is written. */
const FICTIONAL_DIGITS = /^(?:(?:00)?330?|0)63998\d{4}$/;

/** The digits of a value, its separators left out. */
const digitsOf = (value: unknown): string => String(value).replace(/\D/g, '');

/** The rows of one object, neutralized as a run writes them, and taken by the target. */
function neutralized(
  neutralizer: ContactPointNeutralizer,
  fields: FieldInfo[],
  rows: Record<string, unknown>[],
  rename: Record<string, string> = {},
  objectApiName = 'Contact',
): Record<string, unknown>[] {
  const neutralize = neutralizer.forObject(objectApiName, fields, rename);
  const copies = rows.map((row) => ({ ...row }));
  for (const row of copies) {
    neutralize?.(row);
    neutralizer.wrote(objectApiName, row);
  }
  return copies;
}

describe('contactPointsInText', () => {
  it('finds the addresses and the numbers of a text as a run does, every one it made unreachable reading so', () => {
    const text = 'Call +33 1 23 45 67 89 or write to jane@acme.com, office 12';
    const neutralize = new ContactPointNeutralizer().forObject('Contact', [
      field('Notes_Phone__c', 'string', 255),
    ]);
    const row: Record<string, unknown> = { Notes_Phone__c: text };
    neutralize?.(row);

    expect(contactPointsInText('email', text)).toEqual(['jane@acme.com']);
    expect(contactPointsInText('phone', text)).toEqual(['+33 1 23 45 67 89']);
    expect(contactPointsInText('phone', String(row.Notes_Phone__c))).toHaveLength(1);
    for (const value of contactPointsInText('phone', String(row.Notes_Phone__c))) {
      expect(drawnContactPointOf(value)).toEqual({ kind: 'phone' });
    }
  });

  it('finds those the tags of a rich text cut, and a run writes them in their first part', () => {
    const text = '<p>Tel <b>01 23</b> 45 67 89, jane@<i>acme.com</i>, <b>12</b> rue 34</p>';
    expect(contactPointsInText('phone', text)).toEqual(['01 23 45 67 89']);
    expect(contactPointsInText('email', text)).toEqual(['jane@acme.com']);

    const row: Record<string, unknown> = { Notes_Phone__c: text, Notes_Email__c: text };
    new ContactPointNeutralizer().forObject('Contact', [
      field('Notes_Phone__c', 'textarea', 255),
      field('Notes_Email__c', 'textarea', 255),
    ])?.(row);
    expect(row['Notes_Phone__c']).toMatch(
      /^<p>Tel <b>(?:\+3363998\d{4}|06 39 98 \d\d \d\d)<\/b>, jane@<i>acme\.com<\/i>, <b>12<\/b> rue 34<\/p>$/,
    );
    expect(row['Notes_Email__c']).toBe(
      '<p>Tel <b>01 23</b> 45 67 89, jane@acme.com.invalid<i></i>, <b>12</b> rue 34</p>',
    );
  });
});

describe('contactPointFieldsOf', () => {
  it('finds the email and phone fields, and the texts their API name gives to either', () => {
    const points = contactPointFieldsOf([
      field('Email', 'email', 80),
      field('MobilePhone', 'phone', 40),
      field('Notification_Email__c', 'string', 120),
      field('SMS_Number__c', 'string', 20),
      field('LastName', 'string', 80),
    ]);

    expect(points).toEqual([
      { name: 'Email', kind: 'email', typed: true, maxLength: 80 },
      { name: 'MobilePhone', kind: 'phone', typed: true, maxLength: 40 },
      { name: 'Notification_Email__c', kind: 'email', typed: false, maxLength: 120 },
      { name: 'SMS_Number__c', kind: 'phone', typed: false, maxLength: 20 },
    ]);
  });

  it('keeps what tells a key, and a field held unique, as an org describes them', () => {
    const [key, plain] = contactPointFieldInfos([
      {
        name: 'Mobile_Key__c',
        type: 'string',
        length: 20,
        createable: true,
        externalId: true,
        unique: true,
      },
      { name: 'Phone', type: 'phone', length: 0, externalId: false, unique: false },
    ]);
    expect(
      contactPointFieldInfos([
        { name: 'Email', type: 'email', nillable: false, defaultedOnCreate: false },
      ]),
    ).toMatchObject([{ nillable: false, defaultedOnCreate: false }]);
    expect(
      contactPointFieldInfos([
        { name: 'Email_Is_Fine__c', type: 'boolean', calculated: true },
        { name: 'Email', type: 'email', calculated: false },
      ]).map(({ calculated }) => calculated),
    ).toEqual([true, undefined]);
    expect(key).toEqual({
      ...field('Mobile_Key__c', 'string', 20),
      externalId: true,
      unique: true,
    });
    expect(contactPointFieldsOf([key, plain])).toEqual([
      {
        name: 'Mobile_Key__c',
        kind: 'phone',
        typed: false,
        maxLength: 20,
        key: true,
        unique: true,
      },
      { name: 'Phone', kind: 'phone', typed: true, maxLength: 40 },
    ]);
  });

  it('leaves a checkbox and a picklist named like a contact point alone', () => {
    expect(
      contactPointFieldsOf([
        field('Email_Opt_Out__c', 'boolean'),
        field('Phone_Type__c', 'picklist'),
      ]),
    ).toEqual([]);
  });

  it('bounds an email or a phone field the describe gives no length by its type, and a text by nothing', () => {
    expect(
      contactPointFieldsOf([
        field('Email', 'email'),
        field('Phone', 'phone'),
        field('Fax__c', 'string'),
      ]),
    ).toEqual([
      { name: 'Email', kind: 'email', typed: true, maxLength: EMAIL_FIELD_LENGTH },
      { name: 'Phone', kind: 'phone', typed: true, maxLength: 40 },
      { name: 'Fax__c', kind: 'phone', typed: false },
    ]);
  });
});

describe('ContactPointNeutralizer', () => {
  it('gives a number again the fictional one its copy holds, however it is typed, and to no other', () => {
    const drawn = new ContactPointNeutralizer('salt').phone('01 42 50 10 11');
    const neutralizer = new ContactPointNeutralizer('salt');

    // The one this part would have drawn for another number of the source.
    neutralizer.giveAgain('01 42 50 10 12', String(drawn));

    expect(neutralizer.phone('01.42.50.10.12')).toBe(String(drawn).replace(/ /g, '.'));
    expect(neutralizer.phone('01 42 50 10 11')).not.toBe(drawn);
  });

  it('gives no number again from a copy that holds one of no range kept for fiction, nor over one it drew', () => {
    const alone = new ContactPointNeutralizer('salt').phone('01 42 50 10 11');
    const neutralizer = new ContactPointNeutralizer('salt');

    neutralizer.giveAgain('01 42 50 10 11', '01 42 50 10 99');
    expect(neutralizer.phone('01 42 50 10 11')).toBe(alone);
    neutralizer.giveAgain('01 42 50 10 11', '06 39 98 00 01');
    expect(neutralizer.phone('01 42 50 10 11')).toBe(alone);
  });

  describe('where one number is one however it is typed', () => {
    const run = (): ContactPointNeutralizer =>
      new ContactPointNeutralizer('salt', { anyWriting: true });
    const lastOf = (number: string | null): string => digitsOf(number ?? '').slice(-4);

    it('gives every writing of a number the same one, in the layout of each', () => {
      const neutralizer = run();
      const written = [
        '01 98 76 54 32',
        '0198765432',
        '+33 1 98 76 54 32',
        '0033198765432',
        '01 98 76 54 32 poste 12',
      ].map((number) => neutralizer.phone(number));

      expect(new Set(written.map(lastOf)).size).toBe(1);
      expect(written[0]).toMatch(/^06 39 98 \d\d \d\d$/);
      expect(written[2]).toMatch(/^\+33 6 39 98 \d\d \d\d$/);
      expect(lastOf(neutralizer.phone('01 98 76 54 33'))).not.toBe(lastOf(written[0]));
    });

    it('gives two of two countries two numbers, the one written without a country that of the first', () => {
      const neutralizer = run();
      const spanish = neutralizer.phone('+34 612 345 678');
      const unsaid = neutralizer.phone('612 345 678');
      const french = neutralizer.phone('+33 612 345 678');

      expect(lastOf(unsaid)).toBe(lastOf(spanish));
      expect(lastOf(french)).not.toBe(lastOf(spanish));
      expect(lastOf(neutralizer.phone('0033612345678'))).toBe(lastOf(french));

      // Met without its country first, it is told to be of the one it is met with next.
      const other = run();
      const first = other.phone('612 345 678');
      expect(lastOf(other.phone('+34 612 345 678'))).toBe(lastOf(first));
      expect(lastOf(other.phone('+33 612 345 678'))).not.toBe(lastOf(first));
    });

    it('keeps two writings two numbers in a run that did not ask for it', () => {
      const neutralizer = new ContactPointNeutralizer('salt');
      expect(lastOf(neutralizer.phone('+33 1 98 76 54 32'))).not.toBe(
        lastOf(neutralizer.phone('01 98 76 54 32')),
      );
    });

    it('gives a text the number of the field that holds it, met before it or after', () => {
      const neutralizer = run();
      const field = neutralizer.phone('01 98 76 54 32');
      expect(neutralizer.inAText('+33 1 98 76 54 32')).toBe(`+3363998${lastOf(field)}`);

      const said = neutralizer.inAText('0198765433');
      expect(lastOf(neutralizer.phone('01 98 76 54 33'))).toBe(lastOf(said));
      // One that reaches nobody stays its own.
      expect(neutralizer.inAText('06 39 98 12 34')).toBe('+33639981234');
      expect(neutralizer.inAText('+34 312 345 678 901')).toBe('+34 312 345 678 901');
    });

    it('leaves no field without a number for those its texts say', () => {
      const neutralizer = run();
      const said = Array.from({ length: FICTIONAL_NUMBERS + 5 }, (_, at) =>
        neutralizer.inAText(`+33 7 ${String(10_000_000 + at)}`),
      );
      expect(new Set(said.slice(0, FICTIONAL_NUMBERS)).size).toBe(FICTIONAL_NUMBERS);
      expect(said.slice(FICTIONAL_NUMBERS)).toEqual([null, null, null, null, null]);

      const fields = Array.from({ length: FICTIONAL_NUMBERS }, (_, at) =>
        neutralizer.phone(`+33 1 ${String(20_000_000 + at)}`),
      );
      expect(new Set(fields.map(lastOf)).size).toBe(FICTIONAL_NUMBERS);
      expect(neutralizer.phone('+33 1 30 00 00 00')).toBeNull();
    });

    it('leaves the number a text took first to it, where the caller has others past the range', () => {
      const neutralizer = new ContactPointNeutralizer('salt', {
        anyWriting: true,
        textsKeepTheirs: true,
      });
      const said = neutralizer.inAText('0198765432');
      for (let at = 1; at < FICTIONAL_NUMBERS; at++) {
        neutralizer.phone(`+33 1 ${String(20_000_000 + at)}`);
      }
      expect(neutralizer.phone('+33 1 30 00 00 00')).toBeNull();
      expect(lastOf(neutralizer.phone('01 98 76 54 32'))).toBe(lastOf(said));
    });

    it('gives a number again the one its copy holds in whatever writing, in place of one a text was lent', () => {
      const neutralizer = run();
      expect(neutralizer.inAText('01 98 76 54 32')).not.toBe('+33639981234');
      neutralizer.giveAgain('+33 1 98 76 54 32', '06 39 98 12 34');
      expect(neutralizer.phone('01 98 76 54 32')).toBe('06 39 98 12 34');
      expect(neutralizer.inAText('0198765432')).toBe('+33639981234');
    });
  });

  it('writes an email field’s address under .invalid, readable and never delivered', () => {
    const [row] = neutralized(
      new ContactPointNeutralizer('salt'),
      [field('Email', 'email', 80)],
      [{ Email: 'jane.doe@acme.com', LastName: 'Doe' }],
    );

    expect(row).toEqual({ Email: 'jane.doe@acme.com.invalid', LastName: 'Doe' });
  });

  it('leaves an address already under .invalid, and an empty one, and counts neither', () => {
    const neutralizer = new ContactPointNeutralizer('salt');
    const rows = neutralized(
      neutralizer,
      [field('Email', 'email', 80)],
      [{ Email: 'jane@acme.com.INVALID' }, { Email: '' }, { Email: null }],
    );

    expect(rows).toEqual([{ Email: 'jane@acme.com.INVALID' }, { Email: '' }, { Email: null }]);
    expect(neutralizer.report()).toEqual({
      neutralized: true,
      fields: [],
      values: 0,
      alreadyUnreachable: 1,
    });
  });

  it('leaves an address under .test, the form a run writes once the target refused .invalid, in a field and in a text', () => {
    const neutralizer = new ContactPointNeutralizer('salt');
    const rows = neutralized(
      neutralizer,
      [field('Email', 'email', 80), field('Notification_Email__c', 'string', 120)],
      [{ Email: 'jane@acme.com.test', Notification_Email__c: 'cc ana@acme.com.TEST' }],
    );

    expect(rows).toEqual([
      { Email: 'jane@acme.com.test', Notification_Email__c: 'cc ana@acme.com.TEST' },
    ]);
    expect(neutralizer.report()).toEqual({
      neutralized: true,
      fields: [],
      values: 0,
      alreadyUnreachable: 2,
    });
  });

  it('says, field by field, the rows a rule of the target refused under the first form, written under another or without the field', () => {
    const neutralizer = new ContactPointNeutralizer('salt');
    neutralizer.countForms('Contact', [
      { field: 'Email', kind: 'email', how: 'otherForm' },
      { field: 'Phone', kind: 'phone', how: 'otherForm' },
    ]);
    neutralizer.countForms('Contact', [{ field: 'Phone', kind: 'phone', how: 'withoutField' }]);

    expect(neutralizer.report().refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Email', kind: 'email', otherForm: 1, withoutField: 0 },
      { objectApiName: 'Contact', field: 'Phone', kind: 'phone', otherForm: 1, withoutField: 1 },
    ]);
  });

  it('knows the fields it makes unreachable by the name a row holds them by, whatever its case', () => {
    const fieldOf = unreachableFieldsOf(
      [field('Email', 'email', 80), field('Phone', 'phone'), field('Title', 'string', 80)],
      { Phone: 'Mobile__c' },
    );

    expect(fieldOf('EMAIL')).toEqual({ kind: 'email', maxLength: 80 });
    expect(fieldOf('Mobile__c')).toEqual({ kind: 'phone', maxLength: 40 });
    expect(fieldOf('Phone')).toBeUndefined();
    expect(fieldOf('Title')).toBeUndefined();
  });

  it('gives an address the field cannot hold with the suffix a short one of its own, the same for the same address', () => {
    const long = `${'a'.repeat(66)}@acme.com`;
    const neutralizer = new ContactPointNeutralizer('salt');
    const rows = neutralized(
      neutralizer,
      [field('Email', 'email', 80)],
      [{ Email: long }, { Email: long }, { Email: `b${long}` }],
    );

    expect(String(rows[0]['Email'])).toMatch(/^user-[0-9a-f]{8}@example\.invalid$/);
    expect(rows[1]['Email']).toBe(rows[0]['Email']);
    expect(rows[2]['Email']).not.toBe(rows[0]['Email']);
  });

  it('replaces a phone field’s number by a fictional one, the same for the same number throughout the run', () => {
    const rows = neutralized(
      new ContactPointNeutralizer('salt'),
      [field('Phone', 'phone', 40), field('MobilePhone', 'phone', 40)],
      [
        { Phone: '06 12 34 56 78', MobilePhone: '06.12.34.56.78' },
        { Phone: '+44 20 7946 0958', MobilePhone: '06 12 34 56 78' },
      ],
    );

    // Each in the layout of the number it replaces.
    expect(String(rows[0]['Phone'])).toMatch(/^06 39 98 \d{2} \d{2}$/);
    expect(String(rows[0]['MobilePhone'])).toMatch(/^06\.39\.98\.\d{2}\.\d{2}$/);
    expect(String(rows[1]['Phone'])).toMatch(/^\+33 06 3998 \d{4}$/);
    for (const row of rows) {
      expect(digitsOf(row['Phone'])).toMatch(FICTIONAL_DIGITS);
      expect(digitsOf(row['MobilePhone'])).toMatch(FICTIONAL_DIGITS);
    }
    // Written two ways, the same number is the same fictional one.
    expect(digitsOf(rows[0]['MobilePhone'])).toBe(digitsOf(rows[0]['Phone']));
    expect(rows[1]['MobilePhone']).toBe(rows[0]['Phone']);
    expect(digitsOf(rows[1]['Phone']).slice(-4)).not.toBe(digitsOf(rows[0]['Phone']).slice(-4));
  });

  it('gives two writings of a number two numbers in a field held unique, and one in any other', () => {
    // Eleven digits, no layout of the fiction: the target refused the second as a duplicate.
    const written = ['0171/3920012', '01713920012', '0171 392 0012', '0171/3920012'];
    for (const type of ['string', 'phone']) {
      const mobile = field('Mobile_Key__c', type, 40);
      const fields = [{ ...mobile, unique: true as const }, field('Phone', 'phone', 40)];
      const rows = neutralized(
        new ContactPointNeutralizer('salt'),
        fields,
        written.map((number) => ({ Mobile_Key__c: number, Phone: number })),
      );
      const [first, second, third, again] = rows.map((row) => String(row['Mobile_Key__c']));
      for (const number of [first, second, third]) expect(number).toMatch(FICTIONAL);
      expect(new Set([first, second, third]).size).toBe(3);
      // The same writing, met again as a row sent again is, keeps its own.
      expect(again).toBe(first);
      // Elsewhere, the person keeps one number, the first the field held too.
      expect(new Set(rows.map((row) => row['Phone']))).toEqual(new Set([first]));
    }
    const elsewhere = neutralized(
      new ContactPointNeutralizer('salt'),
      [field('Mobile_Key__c', 'string', 40)],
      written.map((number) => ({ Mobile_Key__c: number })),
    );
    expect(new Set(elsewhere.map((row) => row['Mobile_Key__c'])).size).toBe(1);
  });

  it('reads whether a field is held unique from the target’s fields, where the rows give them, by the name a row holds it under', () => {
    const written = ['0171/3920012', '01713920012'];
    const numbers = (
      source: FieldInfo,
      target: readonly Pick<FieldInfo, 'name' | 'unique'>[],
      rename: Record<string, string> = {},
    ): number => {
      const name = rename[source.name] ?? source.name;
      const neutralize = new ContactPointNeutralizer('salt').forObject(
        'Contact',
        [source],
        rename,
        target,
      );
      const rows = written.map((number): Record<string, unknown> => ({ [name]: number }));
      for (const row of rows) neutralize?.(row);
      return new Set(rows.map((row) => row[name])).size;
    };
    const phone = field('Phone', 'phone', 40);
    const heldInTheSource = { ...phone, unique: true as const };

    // The target refuses the second record, whatever the source holds.
    expect(numbers(phone, [{ name: 'Phone', unique: true }])).toBe(2);
    expect(
      numbers(phone, [{ name: 'Phone' }, { name: 'Direct_Line__c', unique: true }], {
        Phone: 'Direct_Line__c',
      }),
    ).toBe(2);
    // One person keeps one number where the target takes it twice.
    expect(numbers(heldInTheSource, [{ name: 'Phone' }])).toBe(1);
    // A field the target does not name is read as the source has it.
    expect(numbers(heldInTheSource, [])).toBe(2);
  });

  it('gives two writings laid out apart one number still in a field held unique', () => {
    const [spaced, dotted] = neutralized(
      new ContactPointNeutralizer('salt'),
      [{ ...field('Mobile_Key__c', 'string', 40), unique: true as const }],
      [{ Mobile_Key__c: '06 12 34 56 78' }, { Mobile_Key__c: '06.12.34.56.78' }],
    ).map((row) => String(row['Mobile_Key__c']));
    expect(spaced).not.toBe(dotted);
    expect(digitsOf(spaced)).toBe(digitsOf(dotted));
  });

  it('draws the numbers of each run with a key of its own', () => {
    const fields = [field('Phone', 'phone', 40)];
    const rows = [{ Phone: '0612345678' }, { Phone: '0698765432' }, { Phone: '0711223344' }];

    const once = neutralized(new ContactPointNeutralizer('first run'), fields, rows);
    const again = neutralized(new ContactPointNeutralizer('first run'), fields, rows);
    const next = neutralized(new ContactPointNeutralizer('next run'), fields, rows);

    expect(again).toEqual(once);
    expect(next).not.toEqual(once);
  });

  it('never gives two numbers of a run the same fictional one', () => {
    // Drawn freely from the 10 000 numbers of the range, 100 numbers shared
    // one about 39 % of the time, 2 000 almost always.
    const neutralizer = new ContactPointNeutralizer('salt');
    const sources = Array.from({ length: 2_000 }, (_, i) => `07${String(i).padStart(8, '0')}`);

    const rows = neutralized(
      neutralizer,
      [field('Phone', 'phone', 40)],
      sources.map((Phone) => ({ Phone })),
    );

    const drawn = rows.map((row) => String(row['Phone']));
    for (const number of drawn) expect(number).toMatch(FICTIONAL_NATIONAL);
    expect(new Set(drawn).size).toBe(2_000);
  });

  it('gives a number met again the fictional one it got first, after other numbers took theirs', () => {
    const neutralizer = new ContactPointNeutralizer('salt');
    const sources = Array.from({ length: 500 }, (_, i) => `07${String(i).padStart(8, '0')}`);

    const rows = neutralized(
      neutralizer,
      [field('Phone', 'phone', 40), field('MobilePhone', 'phone', 40)],
      sources.map((number, i) => ({ Phone: number, MobilePhone: sources[(i + 7) % 500] })),
    );

    const byNumber = new Map(rows.map((row, i) => [sources[i], row['Phone']]));
    rows.forEach((row, i) => {
      expect(row['MobilePhone']).toBe(byNumber.get(sources[(i + 7) % 500]));
    });
  });

  it('gives no other number of the run a fictional one a record already holds', () => {
    const fields = [field('Phone', 'phone', 40)];
    const [{ Phone: drawn }] = neutralized(new ContactPointNeutralizer('salt'), fields, [
      { Phone: '0612345678' },
    ]);

    // The same key: that number would draw the one a record already holds.
    const rows = neutralized(new ContactPointNeutralizer('salt'), fields, [
      { Phone: drawn },
      { Phone: '0612345678' },
    ]);

    expect(rows[0]['Phone']).toBe(drawn);
    expect(String(rows[1]['Phone'])).toMatch(FICTIONAL_NATIONAL);
    expect(rows[1]['Phone']).not.toBe(drawn);
  });

  it('leaves a number out once every fictional number of the range is taken, and counts it', () => {
    const neutralizer = new ContactPointNeutralizer('salt');
    const sources = Array.from({ length: 10_001 }, (_, i) => `07${String(i).padStart(8, '0')}`);

    const rows = neutralized(
      neutralizer,
      [field('Phone', 'phone', 40), field('SMS_Number__c', 'string', 40)],
      [...sources.map((Phone) => ({ Phone })), { SMS_Number__c: 'Rappeler au 06 98 76 54 32' }],
    );

    expect(new Set(rows.slice(0, 10_000).map((row) => row['Phone'])).size).toBe(10_000);
    // Left out, the field goes in empty, and a text holding such a number too.
    expect(rows[10_000]).toEqual({});
    expect(rows[10_001]).toEqual({});
    const report = neutralizer.report();
    expect(report.numbersExhausted).toBe(2);
    expect(report.values).toBe(10_002);
  });

  it('leaves a phone value with no digit, and a number already in the fictional range', () => {
    const neutralizer = new ContactPointNeutralizer('salt');
    const rows = neutralized(
      neutralizer,
      [field('Phone', 'phone', 40)],
      [{ Phone: 'N/A' }, { Phone: '+33 6 39 98 12 34' }, { Phone: '06 39 98 12 34' }],
    );

    expect(rows).toEqual([
      { Phone: 'N/A' },
      { Phone: '+33 6 39 98 12 34' },
      { Phone: '06 39 98 12 34' },
    ]);
    expect(neutralizer.report().values).toBe(0);
  });

  it('replaces a number typed in the digits of another script, each by its own', () => {
    // Read as a value with no digit, the number went out whole, and could be dialled.
    const neutralizer = new ContactPointNeutralizer('salt');
    const typed = ['٠٥٠ ١٢٣ ٤٥٦٧', '+٩٦٦ ٥٠ ٧٦٥ ٤٣٢١', '०९८७६ ५४३२१०', '０３-１２３４-５６７８'];

    const written = typed.map((value) => neutralizer.phone(value));

    expect(written).toEqual(typed.map(() => expect.stringMatching(/^\+3363998\d{4}$/)));
    expect(new Set(written).size).toBe(typed.length);
    expect(neutralizer.phone('٠٥٠-١٢٣-٤٥٦٧')).toBe(written[0]);
    expect(typed.filter(keepsItsNumber)).toEqual([]);
    // Beside a number nobody holds, it is still one somebody answers.
    expect(neutralizer.phone('0639981234 / ٠٥٠ ١٢٣ ٤٥٦٧')).not.toMatch(/\p{Nd}{3} ٤٥٦٧/u);
  });

  it('replaces a number typed in the digits of another script in a text named for a phone', () => {
    const text = 'Layla ٠٥٠ ١٢٣ ٤٥٦٧, poste ١٢';
    const [row] = neutralized(
      new ContactPointNeutralizer('salt'),
      [field('Notes_Phone__c', 'string', 255)],
      [{ Notes_Phone__c: text }],
    );

    expect(contactPointsInText('phone', text)).toEqual(['٠٥٠ ١٢٣ ٤٥٦٧']);
    expect(row['Notes_Phone__c']).toMatch(/^Layla \+3363998\d{4}, poste ١٢$/);
  });

  it('says of a phone value it gives back as it is, and of no other, that it keeps it', () => {
    const values = [
      'N/A',
      '',
      '+33 6 39 98 12 34',
      '06 39 98 12 34',
      '0033 (0)6 39 98 12 34',
      '+33 1 99 00 12 34',
      '(415) 555-0199',
      '+33 1 23 45 67 89',
      '06 39 98 12',
    ];
    const neutralizer = new ContactPointNeutralizer('salt');

    for (const value of values) {
      expect(keepsItsNumber(value), value).toBe(neutralizer.phone(value) === value);
    }
    expect(values.filter(keepsItsNumber)).toEqual([
      'N/A',
      '',
      '+33 6 39 98 12 34',
      '06 39 98 12 34',
      '0033 (0)6 39 98 12 34',
    ]);
  });

  it('writes the national form of the fictional number where the field cannot hold its country code', () => {
    const [row] = neutralized(
      new ContactPointNeutralizer('salt'),
      [field('SMS_Number__c', 'string', 10)],
      [{ SMS_Number__c: '0612345678' }],
    );

    expect(String(row['SMS_Number__c'])).toMatch(/^063998\d{4}$/);
  });

  it('writes the fictional number in the layout of the number it replaces, so a format rule the source met is met', () => {
    const rows = neutralized(
      new ContactPointNeutralizer('salt'),
      [field('Phone', 'phone', 40)],
      [
        { Phone: '+33 1 23 45 67 89' },
        { Phone: '01.23.45.67.89' },
        { Phone: '(415) 555-0100' },
        { Phone: '0033 1 23 45 67 88' },
        { Phone: '+33 (0)1 23 45 67 87' },
        { Phone: ' 01-23-45-67-86 ' },
      ],
    );

    // A target rule such as "Phone must be written +33 X XX XX XX XX".
    expect(String(rows[0]['Phone'])).toMatch(/^\+33 [1-9]( [0-9]{2}){4}$/);
    expect(String(rows[0]['Phone'])).toMatch(/^\+33 6 39 98 \d{2} \d{2}$/);
    expect(String(rows[1]['Phone'])).toMatch(/^06\.39\.98\.\d{2}\.\d{2}$/);
    expect(String(rows[2]['Phone'])).toMatch(/^\(063\) 998-\d{4}$/);
    expect(String(rows[3]['Phone'])).toMatch(/^0033 6 39 98 \d{2} \d{2}$/);
    expect(String(rows[4]['Phone'])).toMatch(/^\+33 \(0\)6 39 98 \d{2} \d{2}$/);
    expect(String(rows[5]['Phone'])).toMatch(/^ 06-39-98-\d{2}-\d{2} $/);
    for (const row of rows) expect(digitsOf(row['Phone'])).toMatch(FICTIONAL_DIGITS);
  });

  it('writes the compact fictional number where no form of the fiction has as many digits, or the value holds more than a number', () => {
    const rows = neutralized(
      new ContactPointNeutralizer('salt'),
      [field('Phone', 'phone', 40)],
      [{ Phone: '555-0100' }, { Phone: 'Tel. 01 23 45 67 89' }, { Phone: '+1 415 555 0100 22' }],
    );

    for (const row of rows) expect(String(row['Phone'])).toMatch(FICTIONAL);
  });

  it('writes the country code without its plus sign only where the number it replaces had it so', () => {
    // As many digits as "33 6 39 98 12 34": written over them, "0171/3920012"
    // became "3363/9981234", which reads as nobody's reserved number.
    const sources = ['0171/3920012', '0049 171 392001', '1 415 555 0100', '49 171 3920012'];
    const rows = neutralized(
      new ContactPointNeutralizer('salt'),
      [field('Phone', 'phone', 40), field('Tel__c', 'string', 255)],
      sources.map((Phone) => ({ Phone, Tel__c: `Tel ${Phone}` })),
    );

    rows.forEach((row, at) => {
      const written = String(row['Phone']);
      expect(drawnContactPointOf(written), sources[at]).toEqual({ kind: 'phone' });
      expect(row['Tel__c']).toBe(`Tel ${written}`);
    });
    expect(String(rows[0]['Phone'])).toMatch(FICTIONAL);
    const [{ Phone: own }] = neutralized(
      new ContactPointNeutralizer('salt'),
      [field('Phone', 'phone', 40)],
      [{ Phone: '33 1 23 45 67 89' }],
    );
    expect(own).toMatch(/^33 6 39 98 \d{2} \d{2}$/);
  });

  it('keeps a layout it wrote: a number neutralized once is left as it is by the next run', () => {
    const fields = [field('Phone', 'phone', 40)];
    const [{ Phone: once }] = neutralized(new ContactPointNeutralizer('first'), fields, [
      { Phone: '+33 1 23 45 67 89' },
    ]);

    const [again] = neutralized(new ContactPointNeutralizer('next'), fields, [{ Phone: once }]);

    expect(again['Phone']).toBe(once);
  });

  it('leaves a value out when no form of it fits the field, and counts it', () => {
    const neutralizer = new ContactPointNeutralizer('salt');
    const [row] = neutralized(
      neutralizer,
      [field('Tel__c', 'string', 8)],
      [{ Tel__c: '06123456', LastName: 'Doe' }],
    );

    expect(row).toEqual({ LastName: 'Doe' });
    expect(neutralizer.report().values).toBe(1);
  });

  it('puts every address of a text named for email addresses under .invalid, and leaves the rest of it', () => {
    const rows = neutralized(
      new ContactPointNeutralizer('salt'),
      [
        field('Notification_Email__c', 'string', 255),
        field('CC_Emails__c', 'textarea', 32768),
        field('Email_Template__c', 'string', 80),
      ],
      [
        {
          Notification_Email__c: 'jane@acme.com',
          CC_Emails__c: 'Ops <ops@acme.com>; billing@acme.co.uk, done@acme.com.invalid.',
          Email_Template__c: 'Welcome',
        },
      ],
    );

    expect(rows[0]).toEqual({
      Notification_Email__c: 'jane@acme.com.invalid',
      CC_Emails__c:
        'Ops <ops@acme.com.invalid>; billing@acme.co.uk.invalid, done@acme.com.invalid.',
      Email_Template__c: 'Welcome',
    });
  });

  it('gives each address of a text short ones of their own when the field cannot hold the suffixes', () => {
    const [row] = neutralized(
      new ContactPointNeutralizer('salt'),
      [field('Backup_Email__c', 'string', 30)],
      [{ Backup_Email__c: 'jane.doe@acme-group.com' }],
    );

    expect(String(row['Backup_Email__c'])).toMatch(/^user-[0-9a-f]{8}@example\.invalid$/);
  });

  it('replaces every number in a text named for phone numbers, and leaves the rest of it', () => {
    const rows = neutralized(
      new ContactPointNeutralizer('salt'),
      [
        field('SMS_Number__c', 'string', 40),
        field('Phone_Notes__c', 'textarea', 255),
        field('Phone_Extension__c', 'string', 10),
      ],
      [
        {
          SMS_Number__c: '+33 (0)6 12 34 56 78',
          Phone_Notes__c: 'Rappeler au 06 12 34 56 78 ou au 07 98 76 54 32 après 17h',
          Phone_Extension__c: '1234',
        },
      ],
    );

    expect(String(rows[0]['SMS_Number__c'])).toMatch(/^\+33 \(0\)6 39 98 \d{2} \d{2}$/);
    expect(String(rows[0]['Phone_Notes__c'])).toMatch(
      /^Rappeler au 06 39 98 \d{2} \d{2} ou au 06 39 98 \d{2} \d{2} après 17h$/,
    );
    // Four digits reach no one.
    expect(rows[0]['Phone_Extension__c']).toBe('1234');
  });

  it('never changes a checkbox or a picklist named like a contact point', () => {
    const neutralizer = new ContactPointNeutralizer('salt');

    expect(
      neutralizer.forObject('Contact', [
        field('Email_Opt_Out__c', 'boolean'),
        field('Phone_Type__c', 'picklist'),
      ]),
    ).toBeUndefined();
  });

  it('neutralizes a renamed field under the name the row holds it by, and counts it so', () => {
    const neutralizer = new ContactPointNeutralizer('salt');
    const [row] = neutralized(
      neutralizer,
      [field('Email__c', 'email', 80)],
      [{ Email_Address__c: 'jane@acme.com' }],
      { Email__c: 'Email_Address__c' },
    );

    expect(row).toEqual({ Email_Address__c: 'jane@acme.com.invalid' });
    expect(neutralizer.report().fields).toEqual([
      { objectApiName: 'Contact', field: 'Email_Address__c', kind: 'email', values: 1 },
    ]);
  });

  describe('and what it counts', () => {
    const FIELDS = [field('Email', 'email', 80), field('Phone', 'phone', 40)];

    /** A contact made unreachable, its two values. */
    function madeBy(neutralizer: ContactPointNeutralizer, fields = FIELDS) {
      const row: Record<string, unknown> = {
        Email: 'jane@acme.com',
        Phone: '+1 415 555 0100',
      };
      neutralizer.forObject('Contact', fields)?.(row);
      return row;
    }

    /** What it counted, field by field. */
    const countedBy = (neutralizer: ContactPointNeutralizer) =>
      Object.fromEntries(neutralizer.report().fields.map((f) => [f.field, f.values]));

    it('counts nothing of a row the target did not take, and a row it took once', () => {
      const neutralizer = new ContactPointNeutralizer('salt');
      const taken = madeBy(neutralizer);
      madeBy(neutralizer);

      expect(neutralizer.report()).toEqual({
        neutralized: true,
        fields: [],
        values: 0,
        alreadyUnreachable: 0,
      });
      neutralizer.wrote('Contact', taken);
      neutralizer.wrote('Contact', taken);

      expect(neutralizer.report().values).toBe(2);
    });

    it('counts no field the write left out of the row, nor one it may not set', () => {
      const neutralizer = new ContactPointNeutralizer('salt');
      const first = madeBy(neutralizer);
      neutralizer.wrote('Contact', first, { sent: { Email: first['Email'], Phone: null } });
      expect(countedBy(neutralizer)).toEqual({ Email: 1 });

      neutralizer.wrote('Contact', madeBy(neutralizer), { writable: new Set(['Email']) });
      expect(countedBy(neutralizer)).toEqual({ Email: 2 });
    });

    it('counts apart the values that reached no one already, of the rows the target took', () => {
      const neutralizer = new ContactPointNeutralizer('salt');
      const fields = [...FIELDS, field('Notify_Emails__c', 'textarea', 255)];
      const read = () => ({
        Email: 'jane@acme.com.test',
        Phone: '+33 6 39 98 12 34',
        Notify_Emails__c: 'to a@acme.com.invalid',
      });
      const [taken, refused, narrowed] = [read(), read(), read()];
      const none = { Email: '', Phone: 'none', Notify_Emails__c: 'nobody' };
      for (const row of [taken, refused, narrowed, none]) {
        neutralizer.forObject('Contact', fields)?.(row);
      }

      neutralizer.wrote('Contact', none);
      expect(neutralizer.report().alreadyUnreachable).toBe(0);
      neutralizer.wrote('Contact', taken);
      neutralizer.wrote('Contact', taken);
      neutralizer.wrote('Contact', narrowed, { writable: new Set(['Email']) });

      expect(neutralizer.report()).toEqual({
        neutralized: true,
        fields: [],
        values: 0,
        alreadyUnreachable: 4,
      });
    });

    it('counts a value once of a row made unreachable twice, as the one it was read as', () => {
      // The relations of emails are, to be looked for in the target, then to be written.
      const neutralizer = new ContactPointNeutralizer('salt');
      const row = { Email: 'jane@acme.com', Phone: '+33 6 39 98 12 34' };
      const neutralize = neutralizer.forObject('Contact', FIELDS);
      neutralize?.(row);
      neutralize?.(row);

      neutralizer.wrote('Contact', row);

      expect(neutralizer.report()).toMatchObject({ values: 1, alreadyUnreachable: 1 });
    });

    it('counts a value a rule refused in every form with the field it went without', () => {
      const neutralizer = new ContactPointNeutralizer('salt');
      const row = madeBy(neutralizer);

      neutralizer.wrote('Contact', row, {
        sent: { Email: row['Email'] },
        refused: [{ field: 'Phone', kind: 'phone', how: 'withoutField' }],
      });

      expect(countedBy(neutralizer)).toEqual({ Email: 1, Phone: 1 });
      expect(neutralizer.report().refusedForms).toEqual([
        { objectApiName: 'Contact', field: 'Phone', kind: 'phone', otherForm: 0, withoutField: 1 },
      ]);
    });

    it('says the numbers left empty of the rows the target took alone', () => {
      const neutralizer = new ContactPointNeutralizer('salt');
      const neutralize = neutralizer.forObject('Contact', [field('Phone', 'phone', 40)]);
      const rows = Array.from({ length: 10_002 }, (_, i): Record<string, unknown> => {
        const row = { Phone: `07${String(i).padStart(8, '0')}` };
        neutralize?.(row);
        return row;
      });

      expect(rows.slice(10_000)).toEqual([{}, {}]);
      neutralizer.wrote('Contact', rows[0]);
      neutralizer.wrote('Contact', rows[10_001]);

      expect(neutralizer.report()).toMatchObject({ values: 2, numbersExhausted: 1 });
    });
  });

  it('counts the values neutralized per object and field, objects in the order it met them', () => {
    const neutralizer = new ContactPointNeutralizer('salt');
    neutralized(
      neutralizer,
      [field('Email', 'email', 80), field('Phone', 'phone', 40)],
      [
        { Email: 'a@acme.com', Phone: '0612345678' },
        { Email: 'b@acme.com', Phone: null },
      ],
    );
    neutralized(
      neutralizer,
      [field('Phone', 'phone', 40)],
      [{ Phone: '0102030405' }],
      {},
      'Account',
    );

    expect(neutralizer.report()).toEqual({
      neutralized: true,
      fields: [
        { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 2 },
        { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 1 },
        { objectApiName: 'Account', field: 'Phone', kind: 'phone', values: 1 },
      ],
      values: 4,
    });
  });
});
