import { describe, expect, it } from 'vitest';

import { ValidationRulesOrg } from '../../test/validationRulesOrg.js';
import { RefusingRules } from '../forge/stages/refusingRules.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import { takesOf, type DescribedValues, type RuleOnItsField } from './fieldTakes.js';
import { MaskedContactPoints, type UpdateAnswer } from './maskedContactPoints.js';
import { MaskedValues, type DescribedForValues } from './maskedValues.js';
import type { MaskingTally } from './maskingTally.js';

const KEY = 'k'.repeat(64);

type Field = DescribedForValues & DescribedValues;
type Row = Record<string, unknown>;

const FIELDS: Field[] = [
  { name: 'LastName', type: 'string', length: 80, nillable: false, label: 'Last Name' },
  { name: 'Phone', type: 'phone', length: 40, nillable: true, label: 'Business Phone' },
  { name: 'Email', type: 'email', length: 80, nillable: true, label: 'Email' },
  {
    name: 'Passport__c',
    type: 'string',
    length: 20,
    unique: true,
    nillable: true,
    label: 'Passport',
  },
  {
    name: 'Religion__c',
    type: 'picklist',
    length: 255,
    nillable: true,
    label: 'Religion',
    picklistValues: [
      { value: 'One' },
      { value: 'Two' },
      { value: 'Three', active: false },
      { value: 'Four' },
    ],
  },
  { name: 'Birthdate', type: 'date', nillable: true, label: 'Birthdate' },
  { name: 'SSN__c', type: 'double', precision: 9, scale: 0, nillable: true, label: 'SSN' },
  { name: 'Member__c', type: 'boolean', nillable: false, label: 'Member' },
];

const contact = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

/** The same fields, those named told otherwise. */
const but = (more: Record<string, Partial<Field>>): Field[] =>
  FIELDS.map((field) => ({ ...field, ...more[field.name] }));

const refusal = (statusCode: string, message: string, ...fields: string[]): UpdateAnswer => ({
  success: false,
  errors: [{ statusCode, message, fields }],
});

const rule = (message: string, ...fields: string[]): UpdateAnswer =>
  refusal('FIELD_CUSTOM_VALIDATION_EXCEPTION', message, ...fields);

/** What a run writes over each row, sent to an org that refuses what `refuses` answers for. */
async function mask(
  originals: Row[],
  masked: Row,
  refuses: (row: Row) => UpdateAnswer | undefined,
  options: {
    fields?: Field[];
    objectApiName?: string;
    batch?: number;
    /** The calls after which the run is stopped. */
    stopAfter?: number;
    /** The validation rules of the org, as the run reads them. */
    validation?: RefusingRules;
  } = {},
) {
  const {
    fields = FIELDS,
    objectApiName = 'Contact',
    batch = 200,
    stopAfter,
    validation,
  } = options;
  const rules: RuleOnItsField[] = Object.keys(masked).map((fieldApiName) => ({
    objectApiName,
    fieldApiName,
    method: 'mask',
    config: {},
    ...takesOf(fields.find(({ name }) => name === fieldApiName) ?? {}),
  }));
  const engine = new AnonymizationEngine(undefined, KEY);
  const values = new MaskedValues(fields, rules, (...of) => engine.madeUpFor(...of));
  const points = new MaskedContactPoints(
    fields,
    new Set(Object.keys(masked)),
    KEY,
    undefined,
    validation && { objectApiName, rules: validation },
    values,
  );
  const calls: Row[][] = [];
  const tally: Pick<MaskingTally, 'contactPoints' | 'values' | 'sentAgain' | 'rulesRead'> = {};
  const answer = (rows: Row[]): UpdateAnswer[] => {
    calls.push(rows.map((row) => ({ ...row })));
    return rows.map((row) => refuses(row) ?? { success: true, id: String(row.Id) });
  };
  const written: Row[] = [];
  const answers: UpdateAnswer[] = [];
  for (let i = 0; i < originals.length; i += batch) {
    const rows: Row[] = originals.slice(i, i + batch).map((row) => ({ Id: row.Id, ...masked }));
    const back = answer(rows);
    await points.sendAgain(
      rows,
      back,
      (id) => originals.find((row) => row.Id === id),
      async (sent) => answer(sent),
      () => stopAfter !== undefined && calls.length >= stopAfter,
      tally,
    );
    written.push(...rows);
    answers.push(...back);
  }
  return { rows: written, answers, calls, values: tally.values, tally };
}

const PERSON: Row = {
  Id: contact(1),
  LastName: 'Quist',
  Phone: '+33 1 23 45 67 89',
  Email: 'jane@acme.example',
  Passport__c: 'PP75W0001',
};

/** An org that holds each of `held` in the passport of another record. */
const holds =
  (...held: string[]) =>
  (row: Row): UpdateAnswer | undefined =>
    held.includes(String(row.Passport__c))
      ? refusal(
          'DUPLICATE_VALUE',
          'duplicate value found: Passport__c duplicates value on record with id: 003000000000009',
        )
      : undefined;

describe('a masked record the org refuses for the value of one field', () => {
  it('goes again with a value of its own in a field another record holds the value of', async () => {
    const { rows, answers, calls, values } = await mask(
      [PERSON],
      { LastName: 'Ash', Passport__c: '***' },
      holds('***'),
    );

    expect(answers[0].success).toBe(true);
    expect(calls).toHaveLength(2);
    expect(rows[0]).toEqual({
      Id: contact(1),
      LastName: 'Ash',
      Passport__c: expect.stringMatching(/^[a-z0-9]{20}$/),
    });
    expect(values).toEqual({
      fields: [
        {
          field: 'Passport__c',
          method: 'mask',
          by: 'duplicate',
          madeUp: 1,
          emptied: 0,
          kept: 0,
          methods: ['nullify', 'fake'],
        },
      ],
      keep: 0,
      keepIds: [],
    });
  });

  it('reads the field where two rows of one call hold the value, and the org names none', async () => {
    const { answers, values } = await mask([PERSON], { LastName: 'A', Passport__c: '***' }, (row) =>
      row.Passport__c === '***'
        ? refusal(
            'DUPLICATE_VALUE',
            'duplicate value found: <unknown> duplicates value on record with id: <unknown>',
          )
        : undefined,
    );
    expect(answers[0].success).toBe(true);
    expect(values?.fields).toMatchObject([{ field: 'Passport__c', by: 'duplicate' }]);
  });

  it('goes again with a value that fits a field too short for what the rule writes', async () => {
    const { rows, values } = await mask(
      [PERSON],
      { Passport__c: `sha256:${'a'.repeat(32)}` },
      ({ Passport__c: value }) =>
        String(value).length > 20
          ? refusal(
              'STRING_TOO_LONG',
              'Passport: data value too large: … (max length=20)',
              'Passport__c',
            )
          : undefined,
    );
    expect(String(rows[0].Passport__c)).toHaveLength(20);
    expect(values?.fields).toMatchObject([{ by: 'too-long', madeUp: 1 }]);
  });

  it('goes empty where a rule takes no made-up value, then in the layout of the one it replaces', async () => {
    const noMadeUp = ({ Passport__c: value }: Row) =>
      value === null || /^[A-Z]{2}\d{2}[A-Z]\d{4}$/.test(String(value))
        ? undefined
        : rule('Passport must have two letters first', 'Passport__c');

    const emptied = await mask([PERSON], { LastName: 'Ash', Passport__c: '***' }, noMadeUp);
    expect(emptied.rows[0].Passport__c).toBeNull();
    expect(emptied.values?.fields).toMatchObject([
      { by: 'rule', emptied: 1, said: 'Passport must have two letters first' },
    ]);

    const required = await mask([PERSON], { LastName: 'Ash', Passport__c: '***' }, noMadeUp, {
      fields: but({ Passport__c: { nillable: false } }),
    });
    expect(required.rows[0].Passport__c).toMatch(/^[A-Z]{2}\d{2}[A-Z]\d{4}$/);
    expect(required.rows[0].Passport__c).not.toBe(PERSON.Passport__c);
    expect(required.values?.fields).toMatchObject([{ by: 'rule', madeUp: 1, emptied: 0 }]);
  });

  it('takes a field from the words of a rule shown at the top of the page, by its label or its name', async () => {
    for (const words of ['A Passport number starts with two letters.', 'Check Passport__c first']) {
      const { answers, calls, values } = await mask(
        [PERSON],
        { LastName: 'Ash', Phone: '***', Passport__c: '***' },
        ({ Passport__c: value }) => (value === '***' ? rule(words) : undefined),
      );
      expect(answers[0].success).toBe(true);
      // The phone, which the words do not name, is not tried first.
      expect(calls).toHaveLength(2);
      expect(calls[1][0].Phone).toBe('***');
      expect(values?.fields).toMatchObject([{ field: 'Passport__c', by: 'rule' }]);
    }
  });

  describe('by a rule whose words name none of them, read in the org', () => {
    const WORDS = 'Ask the registry first';
    const MASKED: Row = { LastName: 'Ash', Phone: '***6789', Passport__c: '***' };

    /** The person masked in an org that holds one rule, of this formula. */
    const ruled = async (
      formula: string,
      refuses: (row: Row) => boolean,
      shownOn: string[] = [],
      masked = MASKED,
    ) => {
      const org = new ValidationRulesOrg([
        { object: 'Contact', name: 'Registry', message: WORDS, formula },
      ]);
      const ran = await mask(
        [PERSON],
        masked,
        (row) => (refuses(row) ? rule(WORDS, ...shownOn) : undefined),
        { validation: new RefusingRules(org.reads()) },
      );
      return { ...ran, asked: org.asked };
    };
    const stars = ({ Passport__c: value }: Row): boolean => value === '***';

    it('has the field its formula reads written another way, on whatever field it shows its error', async () => {
      for (const shownOn of [[], ['LastName'], ['Status__c']]) {
        const { rows, answers, calls, values } = await ruled(
          'CONTAINS(Passport__c, "*")',
          stars,
          shownOn,
        );

        expect(answers[0].success).toBe(true);
        expect(calls).toHaveLength(2);
        expect(rows[0]).toEqual({
          Id: contact(1),
          LastName: 'Ash',
          Phone: '***6789',
          Passport__c: expect.stringMatching(/^[a-z0-9]{20}$/),
        });
        expect(values?.fields).toMatchObject([{ field: 'Passport__c', by: 'rule', madeUp: 1 }]);
      }
    });

    it('masks the rest of a record that can only keep it, and names the record', async () => {
      const { rows, answers, values } = await ruled(
        'ISCHANGED(Passport__c)',
        (row) => 'Passport__c' in row,
      );

      expect(answers[0].success).toBe(true);
      expect(rows[0]).toEqual({ Id: contact(1), LastName: 'Ash', Phone: '***6789' });
      expect(values).toMatchObject({
        fields: [{ field: 'Passport__c', by: 'rule', kept: 1, said: WORDS }],
        keep: 1,
        keepIds: [contact(1)],
      });
    });

    it('writes the phone it reads too as the rule writes it, once no other phone cured the refusal', async () => {
      const { rows, answers, values } = await ruled(
        'AND(LEN(Phone) > 0, CONTAINS(Passport__c, "*"))',
        stars,
      );

      expect(answers[0].success).toBe(true);
      expect(rows[0].Phone).toBe('***6789');
      expect(rows[0].Passport__c).toMatch(/^[a-z0-9]{20}$/);
      expect(values?.keep).toBe(0);
    });

    it('goes without all it reads when the org lets none of it change', async () => {
      const { rows, answers, values } = await ruled(
        'OR(ISCHANGED(Phone), ISCHANGED(Passport__c))',
        (row) => 'Phone' in row || 'Passport__c' in row,
      );

      expect(answers[0].success).toBe(true);
      expect(rows[0]).toEqual({ Id: contact(1), LastName: 'Ash' });
      expect(values?.fields.map(({ field, kept }) => [field, kept])).toEqual([
        ['Passport__c', 1],
        ['Phone', 1],
      ]);
      expect(values).toMatchObject({ keep: 1, keepIds: [contact(1)] });
    });

    it('is left refused, sent once, when it reads none of what the run writes, its reads counted', async () => {
      const { answers, calls, tally, asked } = await ruled(
        'ISPICKVAL(Status__c, "Closed")',
        () => true,
        [],
        { LastName: 'Ash', Passport__c: '***' },
      );

      expect(answers[0].success).toBe(false);
      expect(calls).toHaveLength(1);
      expect(asked).toHaveLength(2);
      expect(tally.rulesRead).toBe(2);
    });
  });

  it('goes without the field when the org takes no value there, the rest of it masked, and is named', async () => {
    const { rows, answers, values } = await mask(
      [PERSON],
      { LastName: 'Ash', Passport__c: '***' },
      (row) => ('Passport__c' in row ? rule('This passport is locked', 'Passport__c') : undefined),
    );

    expect(answers[0].success).toBe(true);
    expect(rows[0]).toEqual({ Id: contact(1), LastName: 'Ash' });
    expect(values).toMatchObject({
      fields: [{ field: 'Passport__c', by: 'rule', madeUp: 0, emptied: 0, kept: 1 }],
      keep: 1,
      keepIds: [contact(1)],
    });
  });

  it('stays refused where there is nothing else to mask, or its refusal is about no masked field', async () => {
    const alone = await mask([PERSON], { Passport__c: '***' }, () => rule('Locked', 'Passport__c'));
    expect(alone.answers[0].success).toBe(false);
    expect(alone.values).toBeUndefined();

    for (const other of [
      rule('A closed contact is not changed', 'Status__c'),
      rule('A closed contact is not changed'),
      refusal('UNABLE_TO_LOCK_ROW', 'unable to obtain exclusive access to this Passport record'),
      refusal('CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY', 'Guard: execution of BeforeUpdate'),
    ]) {
      const { answers, calls } = await mask(
        [PERSON],
        { LastName: 'Ash', Passport__c: '***' },
        () => other,
      );
      expect(answers[0].success).toBe(false);
      expect(calls).toHaveLength(1);
    }
  });

  it('counts how many times a record left refused went again, or would have but for a stop', async () => {
    const never = () => rule('No passport is changed here.', 'Passport__c');
    const masked = { Passport__c: '***' };

    const ran = await mask([PERSON], masked, never);
    expect(ran.answers[0].success).toBe(false);
    expect(ran.calls.length).toBeGreaterThan(2);
    expect(ran.tally.sentAgain).toBe(ran.calls.length - 1);

    // Stopped at once, or half way: as many times as the run left alone, and the row as it was sent.
    for (const stopAfter of [1, 2]) {
      const stopped = await mask([PERSON], masked, never, { stopAfter });
      expect(stopped.calls).toHaveLength(stopAfter);
      expect(stopped.tally.sentAgain).toBe(ran.tally.sentAgain);
      expect(stopped.rows).toEqual(stopped.calls.at(-1));
    }
  });

  it('answers a phone and another field the org refuses at once, each its own way', async () => {
    const { rows, answers } = await mask(
      [PERSON],
      { LastName: 'Ash', Phone: '***6789', Passport__c: '***' },
      ({ Phone, Passport__c: value }) => {
        const errors = [
          ...(/^\+33 \d/.test(String(Phone)) ? [] : rule('Phone as +33 X', 'Phone').errors!),
          ...(value === '***' ? rule('Not stars', 'Passport__c').errors! : []),
        ];
        return errors.length > 0 ? { success: false, errors } : undefined;
      },
    );
    expect(answers[0].success).toBe(true);
    expect(rows[0].Phone).toMatch(/^\+33 6 39 98/);
    expect(rows[0].Passport__c).toMatch(/^[a-z0-9]{20}$/);
  });

  it('masks the rest of a record whose phone the org takes in no form, nor empty', async () => {
    const { rows, answers, tally } = await mask(
      [PERSON],
      { LastName: 'Ash', Phone: '***6789', Email: 'x@example.invalid' },
      (row) => ('Phone' in row ? rule('No phone is changed', 'Phone') : undefined),
    );
    expect(answers[0].success).toBe(true);
    // The email, which the org took, is as the rule writes it.
    expect(rows[0]).toEqual({ Id: contact(1), LastName: 'Ash', Email: 'x@example.invalid' });
    expect(tally.values).toMatchObject({
      fields: [{ field: 'Phone', by: 'rule', kept: 1 }],
      keepIds: [contact(1)],
    });
    expect(tally.contactPoints).toBeUndefined();
  });

  it('writes another value of a list, a date of no one and a number of the field', async () => {
    const fields = but({
      Religion__c: { nillable: false },
      Birthdate: { nillable: false },
      SSN__c: { nillable: false },
    });
    const onceOf = (name: string) => (row: Row) =>
      row[name] === '***' ? refusal('INVALID_TYPE', `bad value for ${name}`, name) : undefined;
    const person = { ...PERSON, Religion__c: 'One', Birthdate: '1980-02-03', SSN__c: 987654321 };
    const one = async (name: string): Promise<unknown> =>
      (await mask([person], { LastName: 'Ash', [name]: '***' }, onceOf(name), { fields })).rows[0][
        name
      ];

    expect(['Two', 'Four']).toContain(await one('Religion__c'));
    expect(await one('Birthdate')).toBe('1970-01-01');
    const number = await one('SSN__c');
    expect(String(number)).toMatch(/^[1-9]\d{8}$/);
    expect(number).not.toBe(987654321);
  });

  it('leaves a checkbox the org will not untick, the rest of the record masked', async () => {
    const { rows } = await mask(
      [{ ...PERSON, Member__c: true }],
      { LastName: 'Ash', Member__c: false },
      (row) => (row.Member__c === false ? rule('A member stays one', 'Member__c') : undefined),
    );
    expect(rows[0]).toEqual({ Id: contact(1), LastName: 'Ash' });
  });

  it('knows a field of a person account by the name its contact has it under', async () => {
    const fields = FIELDS.map((field) =>
      field.name === 'Passport__c' ? { ...field, name: 'Passport__pc' } : field,
    );
    const { answers, values } = await mask(
      [{ Id: contact(1), LastName: 'Quist', Passport__pc: 'PP75W0001' }],
      { LastName: 'Ash', Passport__pc: '***' },
      ({ Passport__pc: value }) =>
        value === '***'
          ? refusal(
              'DUPLICATE_VALUE',
              'duplicate value found: Passport__c duplicates value on record with id: 003000000000009',
            )
          : undefined,
      { fields, objectApiName: 'Account' },
    );
    expect(answers[0].success).toBe(true);
    expect(values?.fields).toMatchObject([{ field: 'Passport__pc', by: 'duplicate' }]);
  });

  it('stops trying a value on the records like those it was refused for alone, and says which it did not try', async () => {
    const LOCKED = 'This number stays';
    /** Numbers of two layouts, one after the other, and one more in a layout of its own. */
    const people = Array.from({ length: 1_000 }, (_, i) => ({
      ...PERSON,
      Id: contact(i),
      Passport__c:
        i < 600 ? `OLD-${String(i).padStart(4, '0')}` : `PP75W${String(i).padStart(4, '0')}`,
    }));
    const { rows, values } = await mask(
      people,
      { LastName: 'Ash', Passport__c: '***' },
      ({ Id, Passport__c: value }) => {
        // The last of them would be taken empty: a rule on more than the number.
        const taken = value === undefined || (value === null && Id === contact(599));
        return taken || /^[A-Z]{2}\d{2}[A-Z]\d{4}$/.test(String(value))
          ? undefined
          : rule(LOCKED, 'Passport__c');
      },
    );

    expect(rows.slice(0, 600).every((row) => !('Passport__c' in row))).toBe(true);
    expect(rows.slice(600).every((row) => typeof row.Passport__c === 'string')).toBe(true);
    // Two calls of old numbers after the first were left theirs without a try.
    expect(values).toMatchObject({
      fields: [{ field: 'Passport__c', by: 'rule', madeUp: 400, kept: 600, untried: 400 }],
      keep: 600,
    });
  });

  it('tries what took the rows before it first, and stops trying what took none', async () => {
    const people = Array.from({ length: 1_000 }, (_, i) => ({
      ...PERSON,
      Id: contact(i),
      Passport__c: `PP75W${String(i).padStart(4, '0')}`,
    }));
    const taken = await mask(people, { LastName: 'Ash', Passport__c: '***' }, ({ Passport__c }) =>
      Passport__c === null ? undefined : rule('No number here', 'Passport__c'),
    );
    expect(taken.answers.every(({ success }) => success)).toBe(true);
    // The first update takes a try to learn it, each one after a call for the refusal and one for the cure.
    expect(taken.calls).toHaveLength(3 + 4 * 2);

    const never = await mask(people, { LastName: 'Ash', Passport__c: '***' }, () =>
      rule('Nothing changes here', 'Passport__c'),
    );
    expect(never.answers.some(({ success }) => success)).toBe(false);
    // Made up, empty, twice in its layout, left out: once each, then the refusal alone.
    expect(never.calls).toHaveLength(1 + 5 + 4);
  });
});
