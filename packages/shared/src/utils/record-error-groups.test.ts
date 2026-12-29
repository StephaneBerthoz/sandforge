import { describe, it, expect } from 'vitest';
import { groupRecordErrors, parseRecordError, RecordErrorTally } from './record-error-groups.js';

/** Node's own, which this package has no types of. */
declare const process: { cpuUsage: (from?: unknown) => { user: number } };

describe('parseRecordError', () => {
  it('reads the code, the message and the fields of a refusal as the REST path writes it', () => {
    expect(
      parseRecordError('FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written +33. [Phone]'),
    ).toEqual({
      code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: 'Phone must be written +33.',
      fields: ['Phone'],
    });
  });

  it('reads the fields a required-field refusal lists in its own message', () => {
    expect(
      parseRecordError('REQUIRED_FIELD_MISSING: Required fields are missing: [Name, StageName]'),
    ).toEqual({
      code: 'REQUIRED_FIELD_MISSING',
      message: 'Required fields are missing:',
      fields: ['Name', 'StageName'],
    });
  });

  it("reads a Bulk API job's sf__Error, the fields before its closing dashes", () => {
    expect(
      parseRecordError(
        'REQUIRED_FIELD_MISSING:Required fields are missing: [Name, StageName]:Name StageName --',
      ),
    ).toEqual({
      code: 'REQUIRED_FIELD_MISSING',
      message: 'Required fields are missing: [Name, StageName]',
      fields: ['Name', 'StageName'],
    });
    expect(parseRecordError('STANDARD_PRICE_NOT_DEFINED:No standard price defined:--')).toEqual({
      code: 'STANDARD_PRICE_NOT_DEFINED',
      message: 'No standard price defined',
      fields: [],
    });
  });

  it('reads a record refused for several reasons by the first', () => {
    expect(
      parseRecordError(
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone is wrong [Phone]; INVALID_EMAIL_ADDRESS: Email: invalid [Email] (and 2 more)',
      ),
    ).toEqual({
      code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: 'Phone is wrong',
      fields: ['Phone'],
    });
  });

  it('reads a message holding a long run of spaces at once', () => {
    const text = `FIELD_CUSTOM_VALIDATION_EXCEPTION: x${' '.repeat(100_000)}y`;

    // The processor's time: a busy machine's clock counts what it gave to others.
    const started = process.cpuUsage();
    const parsed = parseRecordError(text);
    expect(process.cpuUsage(started).user).toBeLessThan(250_000);
    expect(parsed.code).toBe('FIELD_CUSTOM_VALIDATION_EXCEPTION');
    expect(parsed.fields).toEqual([]);
  });

  it('leaves the space before the listed fields off the message', () => {
    expect(
      parseRecordError('REQUIRED_FIELD_MISSING: Required fields are missing:   [Name]  '),
    ).toEqual({
      code: 'REQUIRED_FIELD_MISSING',
      message: 'Required fields are missing:',
      fields: ['Name'],
    });
  });

  it('keeps a text that names no code as it is', () => {
    expect(parseRecordError('Insert failed after retries')).toEqual({
      code: null,
      message: 'Insert failed after retries',
      fields: [],
    });
  });
});

describe('groupRecordErrors', () => {
  it('groups the refusals by code and fields, counted, the first of each as its example', () => {
    const errors = [
      ...Array.from({ length: 50 }, () => 'STANDARD_PRICE_NOT_DEFINED: No standard price defined'),
      'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
      'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
      'REQUIRED_FIELD_MISSING: Required fields are missing: [Email]',
    ];

    expect(groupRecordErrors(errors)).toEqual([
      {
        code: 'STANDARD_PRICE_NOT_DEFINED',
        fields: [],
        count: 50,
        example: 'STANDARD_PRICE_NOT_DEFINED: No standard price defined',
      },
      {
        code: 'REQUIRED_FIELD_MISSING',
        fields: ['LastName'],
        count: 2,
        example: 'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
      },
      {
        code: 'REQUIRED_FIELD_MISSING',
        fields: ['Email'],
        count: 1,
        example: 'REQUIRED_FIELD_MISSING: Required fields are missing: [Email]',
      },
    ]);
  });

  it('puts in one group the same refusal whatever path wrote it, and whatever value it quotes', () => {
    const groups = groupRecordErrors([
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone 01 02 is not written +33 [Phone]',
      'FIELD_CUSTOM_VALIDATION_EXCEPTION:Phone 03 04 is not written +33:Phone --',
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', count: 2 });
    expect(groups[0].example).toBe(
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone 01 02 is not written +33 [Phone]',
    );
  });

  it("puts a trigger's refusal for a lock its update met apart from a trigger failing, under one code", () => {
    const lock =
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: ParentRollup: execution of AfterInsert caused by: ' +
      'System.DmlException: Update failed. First exception on row 0 with id 001000000000009AAA; ' +
      'first error: UNABLE_TO_LOCK_ROW, unable to obtain exclusive access to this record: []';
    const failing =
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: CaseTrigger: execution of BeforeInsert caused by: ' +
      'System.NullPointerException: Attempt to de-reference a null object';

    expect(groupRecordErrors([lock, lock, failing, failing, failing])).toEqual([
      { code: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY', fields: [], count: 3, example: failing },
      { code: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY', fields: [], count: 2, example: lock },
    ]);
  });

  it('groups texts that name no code by their words', () => {
    expect(
      groupRecordErrors([
        'Insert failed after retries',
        'Insert failed after retries',
        'Unknown insert error',
      ]).map((g) => [g.code, g.count, g.example]),
    ).toEqual([
      [null, 2, 'Insert failed after retries'],
      [null, 1, 'Unknown insert error'],
    ]);
  });

  it('keeps groups of as many refusals in the order their first came', () => {
    expect(
      groupRecordErrors(['B_CODE: b', 'A_CODE: a', 'A_CODE: a', 'B_CODE: b']).map((g) => g.code),
    ).toEqual(['B_CODE', 'A_CODE']);
  });

  it('answers no group for a run nothing refused', () => {
    expect(groupRecordErrors([])).toEqual([]);
  });
});

describe('RecordErrorTally', () => {
  it('counts every refusal by its reason and keeps the first of each, however many come', () => {
    const tally = new RecordErrorTally(20);
    for (let row = 0; row < 200_000; row++) {
      tally.add(`FIELD_CUSTOM_VALIDATION_EXCEPTION: Contact ${row} must keep its email [Email]`);
    }
    tally.add('REQUIRED_FIELD_MISSING: Required fields are missing: [Name]');
    expect(tally.groups()).toEqual([
      {
        code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
        fields: ['Email'],
        count: 200_000,
        example: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Contact 0 must keep its email [Email]',
      },
      {
        code: 'REQUIRED_FIELD_MISSING',
        fields: ['Name'],
        count: 1,
        example: 'REQUIRED_FIELD_MISSING: Required fields are missing: [Name]',
      },
    ]);
  });

  it('keeps no more reasons than asked, and goes on counting those it keeps', () => {
    const tally = new RecordErrorTally(1);
    for (const said of ['no such row', 'the batch was lost', 'no such row']) tally.add(said);
    expect(tally.groups()).toEqual([{ code: null, fields: [], count: 2, example: 'no such row' }]);
  });
});
