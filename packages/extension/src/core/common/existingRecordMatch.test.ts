import { describe, it, expect } from 'vitest';
import {
  bulkSaveErrorDetail,
  canonicalRecordId,
  codeAndMessage,
  detailLine,
  duplicateRuleMatchIds,
  duplicateRuleMatchOf,
  existingRecordOf,
  formatSaveError,
  recordErrorText,
  recordIdInDuplicateValue,
  relaysADuplicate,
  saveErrorDetail,
  toSaveOutcome,
  toSaveOutcomes,
} from './existingRecordMatch.js';
import { RULE_WORDS, RULE_WORDS_SAID } from '../../test/refusalSaid.js';

/** A fake Account id, in both forms (the checksum is the real algorithm's). */
const ACCOUNT_15 = '001Fk00000AbCdE';
const ACCOUNT_18 = '001Fk00000AbCdEIAV';
const OTHER_ACCOUNT_18 = '001Fk00000QrStUIAV';
const CONTACT_18 = '003Fk00000MnOpQIAV';

/** The same refusal with what the rule matched under the other spelling the API gives its key. */
function spelledOtherwise(refusal: Record<string, unknown>): Record<string, unknown> {
  const [{ duplicateResult, ...error }] = refusal['errors'] as Record<string, unknown>[];
  return { ...refusal, errors: [{ ...error, duplicateResut: duplicateResult }] };
}

/** A unique index refusing a row, as sObject Collections returns it. */
function uniqueIndexRefusal(id: string): Record<string, unknown> {
  return {
    success: false,
    errors: [
      {
        statusCode: 'DUPLICATE_VALUE',
        message: `duplicate value found: ExternalKey__c duplicates value on record with id: ${id}`,
        fields: [],
      },
    ],
  };
}

/** A duplicate rule set to block, refusing a row over the records it matched. */
function duplicateRuleRefusal(
  matchResults: Array<{
    entityType?: string;
    records: Array<{ type?: string; Id: string; Name?: string }>;
    fieldDiffs?: string[];
  }>,
): Record<string, unknown> {
  return {
    success: false,
    errors: [
      {
        statusCode: 'DUPLICATES_DETECTED',
        message: 'Use one of these records?',
        fields: [],
        duplicateResult: {
          allowSave: false,
          duplicateRule: 'Standard_Account_Duplicate_Rule',
          duplicateRuleEntityType: 'Account',
          errorMessage:
            "You're creating a duplicate record. We recommend you use an existing record instead.",
          matchResults: matchResults.map((m) => ({
            ...(m.entityType ? { entityType: m.entityType } : {}),
            errors: [],
            matchEngine: 'FuzzyMatchEngine',
            matchRecords: m.records.map((r) => ({
              additionalInformation: [],
              fieldDiffs: (m.fieldDiffs ?? []).map((name) => ({ difference: 'Same', name })),
              matchConfidence: 100,
              record: {
                ...(r.type
                  ? {
                      attributes: {
                        type: r.type,
                        url: `/services/data/v60.0/sobjects/${r.type}/${r.Id}`,
                      },
                    }
                  : {}),
                Id: r.Id,
                ...(r.Name !== undefined ? { Name: r.Name } : {}),
              },
            })),
            rule: 'Standard_Account_Match_Rule_v1_0',
            size: m.records.length,
            success: true,
          })),
          success: false,
        },
      },
    ],
  };
}

describe('canonicalRecordId', () => {
  it('extends a 15-character id with its checksum', () => {
    expect(canonicalRecordId(ACCOUNT_15)).toBe(ACCOUNT_18);
  });

  it('keeps an 18-character id whose checksum matches its first fifteen characters', () => {
    expect(canonicalRecordId(ACCOUNT_18)).toBe(ACCOUNT_18);
    expect(canonicalRecordId('012000000000000AAA')).toBe('012000000000000AAA');
  });

  it('refuses an 18-character id whose checksum does not match', () => {
    expect(canonicalRecordId('001Fk00000AbCdEAAA')).toBeUndefined();
  });

  it('refuses anything that is not 15 or 18 letters and digits', () => {
    expect(canonicalRecordId('001Fk00000AbCdEI')).toBeUndefined();
    expect(canonicalRecordId('<unknown>')).toBeUndefined();
    expect(canonicalRecordId('001Fk00000AbC-E')).toBeUndefined();
    expect(canonicalRecordId('')).toBeUndefined();
  });

  it('refuses an id of another object when the key prefix is known', () => {
    expect(canonicalRecordId(ACCOUNT_15, '001')).toBe(ACCOUNT_18);
    expect(canonicalRecordId(CONTACT_18, '001')).toBeUndefined();
  });
});

describe('recordIdInDuplicateValue', () => {
  it('reads the id from the REST message', () => {
    expect(
      recordIdInDuplicateValue(
        `duplicate value found: ExternalKey__c duplicates value on record with id: ${ACCOUNT_15}`,
      ),
    ).toBe(ACCOUNT_15);
  });

  it('reads the id from a Bulk API sf__Error, where the fields follow it', () => {
    expect(
      recordIdInDuplicateValue(
        `DUPLICATE_VALUE:duplicate value found: ExternalKey__c duplicates value on record with id: ${ACCOUNT_15}:--`,
      ),
    ).toBe(ACCOUNT_15);
  });

  it('reads nothing when Salesforce hides the record behind <unknown>', () => {
    expect(
      recordIdInDuplicateValue(
        'DUPLICATE_VALUE: duplicate value found: <unknown> duplicates value on record with id: <unknown>',
      ),
    ).toBeUndefined();
  });

  it('reads nothing from a token longer than an id', () => {
    expect(
      recordIdInDuplicateValue(
        `duplicate value found: Key__c duplicates value on record with id: ${ACCOUNT_18}X`,
      ),
    ).toBeUndefined();
  });

  it('reads the id from a message in the language of a French org', () => {
    // The running user's language is the message's: a French org answered
    // in French, and matched on the English sentence no duplicate was linked.
    expect(
      recordIdInDuplicateValue(
        `valeur en double trouvée : ExternalKey__c duplique une valeur dans l'enregistrement ID : ${ACCOUNT_15}`,
      ),
    ).toBe(ACCOUNT_15);
  });

  it('reads nothing from a French message that hides the record behind <unknown>', () => {
    expect(
      recordIdInDuplicateValue(
        "DUPLICATE_VALUE: valeur en double trouvée : <unknown> duplique une valeur dans l'enregistrement ID : <unknown>",
      ),
    ).toBeUndefined();
  });

  it('reads nothing from an id that is not labelled as the record', () => {
    expect(
      recordIdInDuplicateValue(`duplicate value found: ${ACCOUNT_18} duplicates a value`),
    ).toBeUndefined();
  });
});

describe('saveErrorDetail', () => {
  it('keeps the code, the message and the fields a refusal named', () => {
    expect(
      saveErrorDetail({
        statusCode: 'INVALID_CROSS_REFERENCE_KEY',
        message: 'invalid cross reference id',
        fields: ['Pricebook2Id'],
      }),
    ).toEqual({
      statusCode: 'INVALID_CROSS_REFERENCE_KEY',
      message: 'invalid cross reference id',
      fields: ['Pricebook2Id'],
    });
  });

  it('reads the error code a single-record write carries instead', () => {
    expect(saveErrorDetail({ errorCode: 'REQUIRED_FIELD_MISSING', message: 'm' })).toEqual({
      statusCode: 'REQUIRED_FIELD_MISSING',
      message: 'm',
      fields: [],
    });
  });

  it('says there was no code rather than inventing one from the message', () => {
    expect(saveErrorDetail('Insert failed')).toEqual({
      statusCode: 'UNKNOWN_ERROR',
      message: 'Insert failed',
      fields: [],
    });
    expect(saveErrorDetail(null).statusCode).toBe('UNKNOWN_ERROR');
  });

  it('gives the words of a rule as its author wrote them, and those read before as they are', () => {
    const said = { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: RULE_WORDS_SAID };
    const detail = saveErrorDetail(said);
    expect(detail.message).toBe(RULE_WORDS);
    // The line written of it, handed on as text and read again.
    expect(saveErrorDetail(formatSaveError(said)).message).toBe(codeAndMessage(detail));
    expect(formatSaveError(formatSaveError(said))).toBe(formatSaveError(said));
  });
});

describe('bulkSaveErrorDetail', () => {
  it('reads the field a restricted picklist refused out of the text a real target wrote', () => {
    // The message holds colons of its own; the field follows the last one.
    expect(
      bulkSaveErrorDetail(
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST:Tier: bad value for restricted picklist field : NOPE:Tier__c --',
      ),
    ).toEqual({
      statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
      message: 'Tier: bad value for restricted picklist field : NOPE',
      fields: ['Tier__c'],
    });
  });

  it('reads every field of a refusal naming several, separated by spaces', () => {
    expect(
      bulkSaveErrorDetail(
        'REQUIRED_FIELD_MISSING:Required fields are missing: [Name, StageName, CloseDate]:Name StageName CloseDate --',
      ),
    ).toEqual({
      statusCode: 'REQUIRED_FIELD_MISSING',
      message: 'Required fields are missing: [Name, StageName, CloseDate]',
      fields: ['Name', 'StageName', 'CloseDate'],
    });
  });

  it('reads no field of a refusal that named none', () => {
    expect(
      bulkSaveErrorDetail(
        'DUPLICATE_VALUE:duplicate value found: Code__c duplicates value on record with id: <unknown>:--',
      ),
    ).toEqual({
      statusCode: 'DUPLICATE_VALUE',
      message: 'duplicate value found: Code__c duplicates value on record with id: <unknown>',
      fields: [],
    });
  });

  it('reads nothing of a text that is not exactly one error', () => {
    // Read as one, two errors would name the fields of the second under the
    // code of the first.
    expect(
      bulkSaveErrorDetail(
        'FIELD_CUSTOM_VALIDATION_EXCEPTION:first:Phone --FIELD_CUSTOM_VALIDATION_EXCEPTION:second:Email --',
      ),
    ).toBeUndefined();
    expect(bulkSaveErrorDetail('Record not processed by Bulk API job')).toBeUndefined();
    expect(bulkSaveErrorDetail('No result returned by Bulk API job')).toBeUndefined();
  });
});

describe('formatSaveError', () => {
  it('prefixes the message with the status code sObject Collections sends', () => {
    expect(
      formatSaveError({
        statusCode: 'REQUIRED_FIELD_MISSING',
        message: 'Required fields are missing: [Name]',
        fields: ['Name'],
      }),
    ).toBe('REQUIRED_FIELD_MISSING: Required fields are missing: [Name]');
  });

  it('reads the error code a single-record write carries instead', () => {
    expect(
      formatSaveError({ errorCode: 'DUPLICATE_VALUE', message: 'duplicate value found' }),
    ).toBe('DUPLICATE_VALUE: duplicate value found');
  });

  it('gives the words of a rule as its author wrote them, whichever path hands the refusal on', () => {
    const error = {
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: RULE_WORDS_SAID,
      fields: ['Email'],
    };
    const line = `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE_WORDS} [Email]`;
    expect(formatSaveError(error)).toBe(line);
    expect(recordErrorText([error])).toBe(line);
    expect(toSaveOutcome({ success: false, errors: [error] }, 'Contact')).toMatchObject({
      errors: [line],
      errorDetails: [{ message: RULE_WORDS }],
    });
    // A refusal read already is written as it is: a job's rows are read as they come.
    expect(detailLine(saveErrorDetail(error))).toBe(line);
  });

  it('keeps a bare message, and a string, as they are', () => {
    expect(formatSaveError({ message: 'Something failed' })).toBe('Something failed');
    expect(formatSaveError('INVALID_FIELD: No such column')).toBe('INVALID_FIELD: No such column');
  });

  it('names the field a restricted picklist refused a value of, after its code and message', () => {
    // The message names the value and never the field: a real clone reported
    // the refusal of rows whose field it did not say.
    expect(
      formatSaveError({
        statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
        message: 'bad value for restricted picklist field: Gold',
        fields: ['Rating__c'],
      }),
    ).toBe(
      'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Gold [Rating__c]',
    );
  });

  it('names every field a validation rule refused', () => {
    expect(
      formatSaveError({
        statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
        message: 'Enter both phones in international format',
        fields: ['Phone', 'MobilePhone'],
      }),
    ).toBe(
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Enter both phones in international format [Phone, MobilePhone]',
    );
  });

  it('names the fields of an error that gave no code after its message, or alone', () => {
    expect(formatSaveError({ message: 'Invalid value', fields: ['Phone'] })).toBe(
      'Invalid value [Phone]',
    );
    expect(formatSaveError({ fields: ['Phone'] })).toBe('[Phone]');
  });

  it('keeps the code first, for what reads it, and the id a duplicate names, for the link', () => {
    const line = formatSaveError({
      statusCode: 'DUPLICATE_VALUE',
      message: `duplicate value found: ExternalKey__c duplicates value on record with id: ${ACCOUNT_18}`,
      fields: ['ExternalKey__c'],
    });

    expect(/^([A-Z][A-Z0-9_]+):/.exec(line)?.[1]).toBe('DUPLICATE_VALUE');
    expect(recordIdInDuplicateValue(line)).toBe(ACCOUNT_18);
    expect(existingRecordOf({ success: false, errors: [line] }, '001')).toEqual({
      kind: 'linked',
      id: ACCOUNT_18,
    });
  });
});

describe('codeAndMessage', () => {
  it('puts the code before the message, and leaves a message without one alone', () => {
    expect(
      codeAndMessage({ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Bad phone' }),
    ).toBe('FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad phone');
    expect(codeAndMessage(saveErrorDetail('Insert failed'))).toBe('Insert failed');
  });
});

describe('duplicateRuleMatchIds', () => {
  it('reads the matched record of the object written', () => {
    const refusal = duplicateRuleRefusal([
      { entityType: 'Account', records: [{ type: 'Account', Id: ACCOUNT_18 }] },
    ]);
    const [error] = refusal.errors as unknown[];

    expect(duplicateRuleMatchIds(error, 'Account')).toEqual([ACCOUNT_18]);
  });

  it('leaves out a record another object matched, as a lead rule matching contacts does', () => {
    const refusal = duplicateRuleRefusal([
      { entityType: 'Contact', records: [{ type: 'Contact', Id: CONTACT_18 }] },
    ]);
    const [error] = refusal.errors as unknown[];

    expect(duplicateRuleMatchIds(error, 'Lead')).toEqual([]);
  });

  it('leaves out a match that does not say which object it is of', () => {
    const refusal = duplicateRuleRefusal([{ records: [{ Id: ACCOUNT_18 }] }]);
    const [error] = refusal.errors as unknown[];

    expect(duplicateRuleMatchIds(error, 'Account')).toEqual([]);
  });

  it('reads nothing from an error that is not a duplicate rule', () => {
    const [error] = uniqueIndexRefusal(ACCOUNT_15).errors as unknown[];

    expect(duplicateRuleMatchIds(error, 'Account')).toEqual([]);
  });
});

describe('duplicateRuleMatchOf', () => {
  it('reads the matching rule and the names of the fields it compared, never a value', () => {
    // Asked with includeRecordDetails=true, the answer carries the matched
    // record's values beside the fields: only the names are kept.
    const refusal = duplicateRuleRefusal([
      {
        entityType: 'Account',
        records: [{ type: 'Account', Id: ACCOUNT_18, Name: 'Another Person Ltd' }],
        fieldDiffs: ['Name', 'BillingCity'],
      },
    ]);
    const [error] = refusal.errors as unknown[];

    const match = duplicateRuleMatchOf(error, 'Account');

    expect(match).toEqual({
      ids: [ACCOUNT_18],
      fields: ['Name', 'BillingCity'],
      rules: ['Standard_Account_Match_Rule_v1_0'],
    });
    expect(JSON.stringify(match)).not.toContain('Another Person');
  });

  it('reads what the rule matched under either spelling the API gives its key', () => {
    const refusal = duplicateRuleRefusal([
      {
        entityType: 'Account',
        records: [{ type: 'Account', Id: ACCOUNT_18 }],
        fieldDiffs: ['Name'],
      },
    ]);
    const [error] = refusal.errors as unknown[];
    const [otherwise] = spelledOtherwise(refusal).errors as unknown[];

    expect(duplicateRuleMatchOf(otherwise, 'Account')).toEqual(
      duplicateRuleMatchOf(error, 'Account'),
    );
    expect(duplicateRuleMatchOf(otherwise, 'Account').ids).toEqual([ACCOUNT_18]);
  });

  it('says which fields it compared the matched record holds otherwise, and which a fuzzy method finds alike', () => {
    // fieldDiffs says Same, Similar, Different or Null of each field the rule compares.
    const error = {
      statusCode: 'DUPLICATES_DETECTED',
      message: 'Use one of these records?',
      fields: [],
      duplicateResult: {
        matchResults: [
          {
            entityType: 'Contact',
            rule: 'Contact_Name_Or_Phone',
            matchRecords: [
              {
                fieldDiffs: [
                  { name: 'LastName', difference: 'Same' },
                  { name: 'Phone', difference: 'Different' },
                  { name: 'Email', difference: 'Null' },
                  { name: 'FirstName', difference: 'Similar' },
                ],
                record: { attributes: { type: 'Contact' }, Id: CONTACT_18 },
              },
            ],
          },
        ],
      },
    };

    expect(duplicateRuleMatchOf(error, 'Contact')).toEqual({
      ids: [CONTACT_18],
      fields: ['LastName', 'Phone', 'Email', 'FirstName'],
      differing: ['Phone', 'Email', 'FirstName'],
      near: ['FirstName'],
      rules: ['Contact_Name_Or_Phone'],
    });
    expect(toSaveOutcome({ success: false, errors: [error] }, 'Contact').duplicateMatch).toEqual({
      fields: ['LastName', 'Phone', 'Email', 'FirstName'],
      differing: ['Phone', 'Email', 'FirstName'],
      near: ['FirstName'],
      rules: ['Contact_Name_Or_Phone'],
    });
  });

  it('reads neither the rule nor the fields of a match of another object', () => {
    const refusal = duplicateRuleRefusal([
      {
        entityType: 'Contact',
        records: [{ type: 'Contact', Id: CONTACT_18 }],
        fieldDiffs: ['Email'],
      },
    ]);
    const [error] = refusal.errors as unknown[];

    expect(duplicateRuleMatchOf(error, 'Lead')).toEqual({ ids: [], fields: [], rules: [] });
  });
});

describe('toSaveOutcome', () => {
  it('keeps the id of a record written', () => {
    expect(toSaveOutcome({ id: ACCOUNT_18, success: true, errors: [] }, 'Account')).toEqual({
      id: ACCOUNT_18,
      success: true,
      errors: [],
      errorDetails: [],
    });
  });

  it('keeps what an upsert did with the row: created it, or matched it by its external id', () => {
    const created = toSaveOutcome(
      { id: ACCOUNT_18, success: true, created: true, errors: [] },
      'Account',
    );
    const matched = toSaveOutcome(
      { id: ACCOUNT_18, success: true, created: false, errors: [] },
      'Account',
    );

    expect(created.created).toBe(true);
    expect(matched.created).toBe(false);
  });

  it('formats a refusal with its code and carries the records a rule matched', () => {
    const outcome = toSaveOutcome(
      duplicateRuleRefusal([
        { entityType: 'Account', records: [{ type: 'Account', Id: ACCOUNT_18 }] },
      ]),
      'Account',
    );

    expect(outcome).toEqual({
      id: '',
      success: false,
      errors: ['DUPLICATES_DETECTED: Use one of these records?'],
      errorDetails: [
        { statusCode: 'DUPLICATES_DETECTED', message: 'Use one of these records?', fields: [] },
      ],
      duplicateMatchIds: [ACCOUNT_18],
      // Without fieldDiffs, as a write that does not ask for them is answered.
      duplicateMatch: { fields: [], rules: ['Standard_Account_Match_Rule_v1_0'] },
    });
  });

  it('carries the fields the rule matched the row on, when the answer lists them', () => {
    const outcome = toSaveOutcome(
      duplicateRuleRefusal([
        {
          entityType: 'Account',
          records: [{ type: 'Account', Id: ACCOUNT_18, Name: 'Another Person Ltd' }],
          fieldDiffs: ['Name'],
        },
      ]),
      'Account',
    );

    expect(outcome.duplicateMatch).toEqual({
      fields: ['Name'],
      rules: ['Standard_Account_Match_Rule_v1_0'],
    });
    expect(JSON.stringify(outcome)).not.toContain('Another Person');
  });

  it('keeps the fields each refusal named alongside its code', () => {
    const outcome = toSaveOutcome(
      {
        success: false,
        errors: [
          {
            statusCode: 'REQUIRED_FIELD_MISSING',
            message: 'Required fields are missing: [OrderId]',
            fields: ['OrderId'],
          },
        ],
      },
      'OrderItem',
    );

    expect(outcome.errors).toEqual([
      'REQUIRED_FIELD_MISSING: Required fields are missing: [OrderId]',
    ]);
    expect(outcome.errorDetails).toEqual([
      {
        statusCode: 'REQUIRED_FIELD_MISSING',
        message: 'Required fields are missing: [OrderId]',
        fields: ['OrderId'],
      },
    ]);
  });

  it('hands the writers a refusal that names its field, beside the same error in parts', () => {
    const outcome = toSaveOutcome(
      {
        success: false,
        errors: [
          {
            statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
            message: 'bad value for restricted picklist field: Gold',
            fields: ['Rating__c'],
          },
        ],
      },
      'Account',
    );

    expect(outcome.errors).toEqual([
      'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Gold [Rating__c]',
    ]);
    expect(outcome.errorDetails).toEqual([
      {
        statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
        message: 'bad value for restricted picklist field: Gold',
        fields: ['Rating__c'],
      },
    ]);
  });

  it('reports something that is not a save result as a refusal', () => {
    expect(toSaveOutcome({ id: ACCOUNT_18 }, 'Account').success).toBe(false);
    expect(toSaveOutcome(null, 'Account').success).toBe(false);
  });

  it('reads a single result as a list of one', () => {
    expect(toSaveOutcomes({ id: ACCOUNT_18, success: true, errors: [] }, 'Account')).toHaveLength(
      1,
    );
    expect(
      toSaveOutcomes(
        [{ id: ACCOUNT_18, success: true, errors: [] }, uniqueIndexRefusal(ACCOUNT_15)],
        'Account',
      ).map((o) => o.success),
    ).toEqual([true, false]);
  });
});

describe('existingRecordOf', () => {
  it('links a row a unique index refused to the record it names', () => {
    const outcome = toSaveOutcome(uniqueIndexRefusal(ACCOUNT_15), 'Account');

    expect(existingRecordOf(outcome, '001')).toEqual({ kind: 'linked', id: ACCOUNT_18 });
  });

  it('links a row a blocking duplicate rule refused to its single match', () => {
    const outcome = toSaveOutcome(
      duplicateRuleRefusal([
        { entityType: 'Account', records: [{ type: 'Account', Id: ACCOUNT_18 }] },
      ]),
      'Account',
    );

    expect(existingRecordOf(outcome, '001')).toEqual({ kind: 'linked', id: ACCOUNT_18 });
  });

  it('links a row Bulk API refused, from its sf__Error text', () => {
    const outcome = {
      success: false,
      errors: [
        `DUPLICATE_VALUE:duplicate value found: ExternalKey__c duplicates value on record with id: ${ACCOUNT_15}:--`,
      ],
    };

    expect(existingRecordOf(outcome, null)).toEqual({ kind: 'linked', id: ACCOUNT_18 });
  });

  it('cannot identify a record Salesforce hides behind <unknown>', () => {
    const outcome = toSaveOutcome(
      {
        success: false,
        errors: [
          {
            statusCode: 'DUPLICATE_VALUE',
            message:
              'duplicate value found: <unknown> duplicates value on record with id: <unknown>',
            fields: [],
          },
        ],
      },
      'AccountContactRelation',
    );

    expect(existingRecordOf(outcome, '07k')).toEqual({ kind: 'unidentified' });
  });

  it('cannot identify a record when a rule matched two of them', () => {
    const outcome = toSaveOutcome(
      duplicateRuleRefusal([
        {
          entityType: 'Account',
          records: [
            { type: 'Account', Id: ACCOUNT_18 },
            { type: 'Account', Id: OTHER_ACCOUNT_18 },
          ],
        },
      ]),
      'Account',
    );

    expect(existingRecordOf(outcome, '001')).toEqual({ kind: 'unidentified' });
  });

  it('cannot identify a record when the rule matched only another object', () => {
    const outcome = toSaveOutcome(
      duplicateRuleRefusal([
        { entityType: 'Contact', records: [{ type: 'Contact', Id: CONTACT_18 }] },
      ]),
      'Lead',
    );

    expect(existingRecordOf(outcome, '00Q')).toEqual({ kind: 'unidentified' });
  });

  it('cannot identify a record whose id belongs to another object or fails its checksum', () => {
    expect(
      existingRecordOf(toSaveOutcome(uniqueIndexRefusal(CONTACT_18), 'Account'), '001'),
    ).toEqual({
      kind: 'unidentified',
    });
    expect(
      existingRecordOf(toSaveOutcome(uniqueIndexRefusal('001Fk00000AbCdEAAA'), 'Account'), '001'),
    ).toEqual({ kind: 'unidentified' });
  });

  it('treats a 15- and an 18-character form of one record as one candidate', () => {
    const outcome = {
      success: false,
      errors: [
        `DUPLICATE_VALUE: duplicate value found: Key__c duplicates value on record with id: ${ACCOUNT_15}`,
        `DUPLICATE_VALUE: duplicate value found: Code__c duplicates value on record with id: ${ACCOUNT_18}`,
      ],
    };

    expect(existingRecordOf(outcome, '001')).toEqual({ kind: 'linked', id: ACCOUNT_18 });
  });

  it('says nothing about a row refused for a reason besides the duplicate', () => {
    const outcome = {
      success: false,
      errors: [
        `DUPLICATE_VALUE: duplicate value found: Key__c duplicates value on record with id: ${ACCOUNT_15}`,
        'REQUIRED_FIELD_MISSING: Required fields are missing: [Name]',
      ],
    };

    expect(existingRecordOf(outcome, '001')).toEqual({ kind: 'none' });
  });

  it('says nothing about a row that was written or refused for another reason', () => {
    expect(existingRecordOf({ success: true, errors: [] }, '001')).toEqual({ kind: 'none' });
    expect(
      existingRecordOf(
        { success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad'] },
        '001',
      ),
    ).toEqual({ kind: 'none' });
    expect(existingRecordOf({ success: false, errors: [] }, '001')).toEqual({ kind: 'none' });
  });

  it('links a row a French org refused, by the code and the id it names', () => {
    expect(
      existingRecordOf(
        toSaveOutcome(
          {
            success: false,
            errors: [
              {
                statusCode: 'DUPLICATE_VALUE',
                message: `valeur en double trouvée : ExternalKey__c duplique une valeur dans l'enregistrement ID : ${ACCOUNT_18}`,
                fields: [],
              },
            ],
          },
          'Account',
        ),
        '001',
      ),
    ).toEqual({ kind: 'linked', id: ACCOUNT_18 });
  });

  /** What a trigger of the target says of a record it wrote itself, refused by a unique index. */
  const RELAYED =
    'Account_After: execution of AfterInsert caused by: System.DmlException: Insert failed. ' +
    'First exception on row 0; first error: DUPLICATE_VALUE, duplicate value found: Key__c ' +
    `duplicates value on record with id: ${ACCOUNT_18}: []`;
  /** The same, as a flow words it. */
  const RELAYED_BY_A_FLOW =
    "We can't save this record because the “Follow up” process failed. This error occurred when " +
    'the flow tried to create records: DUPLICATE_VALUE: duplicate value found: Key__c duplicates ' +
    `value on record with id: ${ACCOUNT_18}`;

  it.each([
    ['a trigger', RELAYED],
    ['a flow', RELAYED_BY_A_FLOW],
  ])('links nothing to the record %s of the target met itself', (_by, message) => {
    const outcome = toSaveOutcome(
      {
        success: false,
        errors: [{ statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY', message, fields: [] }],
      },
      'Account',
    );

    expect(existingRecordOf(outcome, '001')).toEqual({ kind: 'none' });
    expect(relaysADuplicate(outcome)).toBe(true);
    // Formatted alone, as a caller that keeps no detail holds it, and as a
    // Bulk API job writes it in `sf__Error`.
    expect(existingRecordOf({ success: false, errors: outcome.errors }, '001')).toEqual({
      kind: 'none',
    });
    const bulk = {
      success: false,
      errors: [`CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY:${message}:--`],
    };
    expect(existingRecordOf(bulk, '001')).toEqual({ kind: 'none' });
    expect(relaysADuplicate(bulk)).toBe(true);
  });

  it('identifies nothing by a duplicate without a code of its own', () => {
    const outcome = {
      success: false,
      errors: [RELAYED],
      errorDetails: [{ statusCode: 'UNKNOWN_ERROR', message: RELAYED, fields: [] }],
    };

    expect(existingRecordOf(outcome, '001')).toEqual({ kind: 'unidentified' });
  });

  it('says no refusal of the target’s own is relayed', () => {
    expect(relaysADuplicate(toSaveOutcome(uniqueIndexRefusal(ACCOUNT_18), 'Account'))).toBe(false);
    expect(
      relaysADuplicate({ success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad'] }),
    ).toBe(false);
    expect(relaysADuplicate({ success: true, errors: [] })).toBe(false);
  });

  it('does not read a message that only names the code without the record', () => {
    expect(
      existingRecordOf(
        { success: false, errors: ['DUPLICATE_VALUE: duplicate value found'] },
        '001',
      ),
    ).toEqual({ kind: 'unidentified' });
  });
});
