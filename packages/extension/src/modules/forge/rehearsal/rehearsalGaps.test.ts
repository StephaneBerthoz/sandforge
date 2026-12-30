import { describe, it, expect } from 'vitest';
import { adminChangesOf, forgeGapId, mergeGaps } from '@sandforge/shared';
import { placeholderId, type RehearsedRow } from './RehearsalWriter.js';
import {
  linkOfRefused,
  rehearsalGaps,
  writesValuesOfItsOwn,
  type RefusedRow,
  type TargetContactPoints,
} from './rehearsalGaps.js';
import { saveErrorDetail } from '../../../core/common/existingRecordMatch.js';
import { ROWS_SENT_ALONE } from '../../../core/common/rowsSentAlone.js';
import { collisionGapOf } from '../uniquePersonalFields.js';
import { ValidationRulesOrg } from '../../../test/validationRulesOrg.js';

function refused(
  objectApiName: string,
  fields: Record<string, unknown>,
  errors: RefusedRow['errors'],
  standsFor = 1,
  seq = 0,
): RefusedRow {
  const row: RehearsedRow = {
    seq,
    objectApiName,
    fields,
    placeholderId: placeholderId('a0X', seq),
  };
  return { row, errors, standsFor };
}

describe('the gaps of the rows a rehearsal saw refused', () => {
  it('make a rehearsal refusal of a code no read before the write reports, with the first field it named', () => {
    const [gap] = rehearsalGaps([
      refused('Contact', { LastName: 'Example' }, [
        {
          statusCode: 'FIELD_INTEGRITY_EXCEPTION',
          message: 'Le champ ne convient pas',
          fields: ['MailingCountryCode', 'MailingStateCode'],
        },
      ]),
    ]);
    expect(gap).toMatchObject({
      id: forgeGapId(
        'rehearsal_refusal',
        'Contact',
        'MailingCountryCode',
        undefined,
        'FIELD_INTEGRITY_EXCEPTION',
      ),
      kind: 'rehearsal_refusal',
      severity: 'blocking',
      source: 'rehearsal',
      objectApiName: 'Contact',
      field: 'MailingCountryCode',
      value: 'FIELD_INTEGRITY_EXCEPTION',
      rows: 1,
      decisions: ['leave_empty', 'exclude_object', 'ignore'],
    });
    expect(gap.detail).toEqual({
      statusCode: 'FIELD_INTEGRITY_EXCEPTION',
      fields: ['MailingCountryCode', 'MailingStateCode'],
      message: 'Le champ ne convient pas',
      rowsOfTheRun: 1,
    });
  });

  it('count how many sample rows got the same verdict, and the rows of the run they stand for', () => {
    const error = {
      statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
      message: 'Flow fault',
      fields: [],
    };
    const [gap] = rehearsalGaps([
      refused('Case', { Subject: 'A' }, [error], 3, 0),
      refused('Case', { Subject: 'B' }, [error], 7, 1),
    ]);
    expect(gap.rows).toBe(2);
    expect(gap.detail?.['rowsOfTheRun']).toBe(10);
    expect(gap.field).toBeUndefined();
    expect(gap.decisions).toEqual(['exclude_object', 'ignore']);
  });

  it('take a validation rule naming a field as a warning: the run writes the row again without it', () => {
    const [gap] = rehearsalGaps([
      refused('Account', { Phone: '0102030405' }, [
        {
          statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
          message: 'Format attendu',
          fields: ['Phone'],
        },
      ]),
    ]);
    expect(gap.severity).toBe('warning');
    expect(gap.defaultDecision).toBe('leave_empty');
    expect(gap.detail?.['writtenWithoutTheField']).toBe(true);
  });

  it('say the run tries the other forms of an address or a number a rule refused before it goes without the field', () => {
    const gapOf = (fields: Record<string, unknown>, field: string, target?: TargetContactPoints) =>
      rehearsalGaps(
        [
          refused('Contact', fields, [
            {
              statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
              message: 'Format attendu',
              fields: [field],
            },
          ]),
        ],
        new Map(),
        new Map(),
        [],
        target,
      )[0];
    const formsFirst = {
      severity: 'warning',
      defaultDecision: 'ignore',
      detail: { otherFormsFirst: true, writtenWithoutTheField: true },
    };

    expect(gapOf({ Email: 'jane@acme.com.invalid' }, 'Email')).toMatchObject(formsFirst);
    expect(gapOf({ Phone: '0639981234' }, 'Phone')).toMatchObject(formsFirst);
    // No form left, a value as the source holds it, a field the target says is
    // for neither: the row goes without the field at once.
    const neither: TargetContactPoints = new Map([['Contact', () => undefined]]);
    for (const gap of [
      gapOf({ Email: 'jane@acme.com.test' }, 'Email'),
      gapOf({ Phone: '0102030405' }, 'Phone'),
      gapOf({ Title: 'jane@acme.com.invalid' }, 'Title', neither),
    ]) {
      expect(gap.defaultDecision).toBe('leave_empty');
      expect(gap.detail).toMatchObject({ writtenWithoutTheField: true });
      expect(gap.detail).not.toHaveProperty('otherFormsFirst');
    }
  });

  it('say no other form of an address or a number a run that keeps them as read holds, whoever made it unreachable', () => {
    const refusedOn = (field: string, value: string) =>
      refused('Contact', { [field]: value }, [
        { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'No', fields: [field] },
      ]);

    // Read so from a sandbox an earlier clone filled: written as read, and refused, the row goes
    // without the field at once.
    for (const row of [
      refusedOn('Email', 'jane@acme.com.invalid'),
      refusedOn('Phone', '+33639981234'),
    ]) {
      const [gap] = rehearsalGaps([row], new Map(), new Map(), [], null);
      expect(gap).toMatchObject({
        severity: 'warning',
        defaultDecision: 'leave_empty',
        detail: { writtenWithoutTheField: true },
      });
      expect(gap.detail).not.toHaveProperty('otherFormsFirst');
    }
    // Nor does the run read the rule at the top of the page: the row stays refused.
    const message = 'This address cannot be used';
    const [top] = rehearsalGaps(
      [
        refused('Contact', { Email: 'jane@acme.com.invalid' }, [
          { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message, fields: [] },
        ]),
      ],
      new Map(),
      new Map(),
      [{ objectApiName: 'Contact', name: 'No_Invalid', message, reads: ['Email'] }],
      null,
    );
    expect(top).toMatchObject({ severity: 'blocking', detail: { rule: 'No_Invalid' } });
    expect(top.detail).not.toHaveProperty('readsUnreachable');
  });

  it('block on a refusal whose words quote a duplicate, which the run sends no more, in another form or without the field', () => {
    // A trigger relays under a rule's code what refused a record of its own.
    const DUPLICATE =
      'DUPLICATE_VALUE: duplicate value found: Phone duplicates value on record with id: 003000000000777';
    const refusedOn = (fields: Record<string, unknown>, field: string[], message = DUPLICATE) =>
      refused('Contact', fields, [
        { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message, fields: field },
      ]);

    for (const row of [
      refusedOn({ Phone: '+33639981234' }, ['Phone']),
      refusedOn({ Email: 'jane@acme.com.test' }, ['Email']),
      refusedOn({ Badge__c: 'B-7' }, ['Badge__c']),
    ]) {
      const [gap] = rehearsalGaps([row]);
      expect(gap).toMatchObject({
        kind: 'rehearsal_refusal',
        severity: 'blocking',
        value: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      });
      expect(gap).not.toHaveProperty('defaultDecision');
      expect(gap.detail).not.toHaveProperty('otherFormsFirst');
      expect(gap.detail).not.toHaveProperty('writtenWithoutTheField');
    }
    // Nor on no field, whatever the rule of those words reads.
    const [top] = rehearsalGaps(
      [refusedOn({ Email: 'jane@acme.com.invalid' }, [])],
      new Map(),
      new Map(),
      [{ objectApiName: 'Contact', name: 'Twice', message: DUPLICATE, reads: ['Email'] }],
    );
    expect(top.severity).toBe('blocking');
    expect(top.detail).not.toHaveProperty('readsUnreachable');

    // Beside a rule on the same field, which the run answers, each is said on its own.
    const both = rehearsalGaps([
      refusedOn({ Phone: '+33639981234' }, ['Phone'], 'Format attendu'),
      refusedOn({ Phone: '+33639985678' }, ['Phone']),
    ]);
    expect(both).toMatchObject([
      { severity: 'blocking', rows: 1 },
      { severity: 'warning', rows: 1, detail: { otherFormsFirst: true } },
    ]);
  });

  it('say it of a gap one of whose rows the run writes in another form first', () => {
    const row = (email: string) =>
      refused('Contact', { Email: email }, [
        { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'No', fields: ['Email'] },
      ]);
    const gaps = rehearsalGaps([row('jane@acme.com.test'), row('joe@acme.com.invalid')]);

    expect(gaps).toMatchObject([
      { rows: 2, defaultDecision: 'ignore', detail: { otherFormsFirst: true } },
    ]);
  });

  it('take an address the target does not take as a warning too, and never say the address', () => {
    const [gap] = rehearsalGaps([
      refused('Contact', { LastName: 'Roe', Email: 'someone@expressl&t.net' }, [
        {
          statusCode: 'INVALID_EMAIL_ADDRESS',
          message: 'Email: invalid email address: someone@expressl&t.net',
          fields: ['Email'],
        },
      ]),
    ]);
    expect(gap).toMatchObject({
      severity: 'warning',
      defaultDecision: 'leave_empty',
      field: 'Email',
    });
    expect(gap.detail?.['writtenWithoutTheField']).toBe(true);
    expect(JSON.stringify(gap)).not.toContain('expressl');
  });

  it('name the validation rule a refusal is of, by the message and the field the target gives it', () => {
    const refusal = refused('Account', { Phone: '0102030405' }, [
      {
        statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
        message: 'Format attendu',
        fields: ['Phone'],
      },
    ]);
    const rule = {
      objectApiName: 'Account',
      name: 'Phone_Format',
      message: 'Format attendu',
      field: 'Phone',
    };

    expect(rehearsalGaps([refusal], new Map(), new Map(), [rule])[0].detail?.['rule']).toBe(
      'Phone_Format',
    );
    // A rule of another field, another object, or two rules of the same
    // message: none is named.
    for (const rules of [
      [{ ...rule, field: 'Fax' }],
      [{ ...rule, objectApiName: 'Lead' }],
      [rule, { ...rule, name: 'Phone_Again', field: undefined }],
    ]) {
      expect(rehearsalGaps([refusal], new Map(), new Map(), rules)[0].detail).not.toHaveProperty(
        'rule',
      );
    }
  });

  it('take a rule at the top of the page as a warning when it reads an address the run wrote unreachable', () => {
    const error = {
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: 'This address cannot be used',
      fields: [],
    };
    const row = { LastName: 'Doe', Email: 'jane@acme.com.invalid' };
    const rule = { objectApiName: 'Contact', name: 'No_Invalid', message: error.message };
    const gapsWith = (
      reads?: string[],
      fields: Record<string, unknown> = row,
      contactPoints?: TargetContactPoints,
    ) =>
      rehearsalGaps(
        [refused('Contact', fields, [error])],
        new Map(),
        new Map(),
        [{ ...rule, ...(reads ? { reads } : {}) }],
        contactPoints,
      );

    expect(gapsWith(['email'])).toMatchObject([
      {
        severity: 'warning',
        defaultDecision: 'ignore',
        detail: { rule: 'No_Invalid', readsUnreachable: ['Email'] },
      },
    ]);
    // Two people written to in one field are as unreachable as one.
    const two = { ...row, Email: 'a@acme.com.invalid; b@acme.com.invalid' };
    expect(gapsWith(['Email'], two)).toMatchObject([
      { severity: 'warning', detail: { readsUnreachable: ['Email'] } },
    ]);
    // Already under .test, an address has no other form left: the run writes the
    // record without it, unless the target requires it.
    const last = { ...row, Email: 'jane@acme.com.test' };
    const target = (required?: true): TargetContactPoints =>
      new Map([
        [
          'Contact',
          (field) =>
            field === 'Email' ? { kind: 'email', ...(required ? { required } : {}) } : undefined,
        ],
      ]);
    expect(gapsWith(['Email'], last)[0].severity).toBe('warning');
    expect(gapsWith(['Email'], last, target())[0].severity).toBe('warning');
    expect(gapsWith(['Email'], row, target(true))[0].severity).toBe('warning');
    const [stays] = gapsWith(['Email'], last, target(true));
    expect(stays).toMatchObject({ severity: 'blocking', detail: { rule: 'No_Invalid' } });
    expect(stays.detail).not.toHaveProperty('readsUnreachable');
    expect(stays).not.toHaveProperty('defaultDecision');
    // One that reads nothing of it, was not read, or a row whose address is as
    // the source holds it: the run leaves the row refused.
    for (const gaps of [
      gapsWith(['LastName']),
      gapsWith(),
      gapsWith(['Email'], { ...row, Email: 'jane@acme.com' }),
    ]) {
      expect(gaps[0].severity).toBe('blocking');
      expect(gaps[0].detail).not.toHaveProperty('readsUnreachable');
    }
    // Beside another refusal on no field, each is said on its own.
    const both = rehearsalGaps(
      [refused('Contact', row, [error]), refused('Contact', row, [{ ...error, message: 'No' }])],
      new Map(),
      new Map(),
      [{ ...rule, reads: ['Email'] }],
    );
    expect(both.map((gap) => gap.severity)).toEqual(['blocking', 'warning']);
  });

  it.each([
    ['quotes', 'No "fake" domain'],
    ['an ampersand', 'Neither fake & nor made up'],
    ['angle brackets', 'Not an <address> of ours'],
    ['an apostrophe', "This address isn't ours"],
    ['two lines', 'No "fake" domain:\r\nsee the page of addresses'],
    ['an entity its author wrote', 'Write "R&amp;D", not "R&D"'],
  ])('know the rule a refusal is of by a message that holds %s', (_, message) => {
    const refusal = saveErrorDetail(ValidationRulesOrg.refusal(message));
    const [gap] = rehearsalGaps(
      [refused('Contact', { LastName: 'Doe', Email: 'jane@acme.com.invalid' }, [refusal])],
      new Map(),
      new Map(),
      [{ objectApiName: 'Contact', name: 'No_Invalid', message, reads: ['Email'] }],
    );

    // Said refused, blocking, it had the emails of a clone left out of a run that writes them.
    expect(gap).toMatchObject({
      severity: 'warning',
      defaultDecision: 'ignore',
      detail: { rule: 'No_Invalid', readsUnreachable: ['Email'] },
    });
    // Another rule's words, however near, name no rule.
    const [other] = rehearsalGaps(
      [refused('Contact', { LastName: 'Doe', Email: 'jane@acme.com.invalid' }, [refusal])],
      new Map(),
      new Map(),
      [{ objectApiName: 'Contact', name: 'Other', message: `${message}!`, reads: ['Email'] }],
    );
    expect(other.severity).toBe('blocking');
    expect(other.detail).not.toHaveProperty('rule');
  });

  it('take a required field refusal as a required field gap per field, with the id the simulation gives it', () => {
    const gaps = rehearsalGaps([
      refused('Opportunity', { Name: 'A' }, [
        {
          statusCode: 'REQUIRED_FIELD_MISSING',
          message: 'Required fields are missing: [StageName, CloseDate]',
          fields: ['StageName', 'CloseDate'],
        },
      ]),
    ]);
    expect(gaps.map((g) => g.id).sort()).toEqual(
      [
        forgeGapId('required_field_missing', 'Opportunity', 'CloseDate'),
        forgeGapId('required_field_missing', 'Opportunity', 'StageName'),
      ].sort(),
    );
    expect(
      gaps.every((g) => g.kind === 'required_field_missing' && g.severity === 'blocking'),
    ).toBe(true);
    expect(gaps[0].detail?.['statusCode']).toBe('REQUIRED_FIELD_MISSING');
  });

  it('take a restricted picklist refusal as a refused value of the record type the row goes in with', () => {
    const [gap] = rehearsalGaps(
      [
        refused('Case', { Origin: 'Fax', RecordTypeId: '012000000000777AAA' }, [
          {
            statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
            message: 'bad value: Fax',
            fields: ['Origin'],
          },
        ]),
      ],
      new Map([['012000000000777', 'Support']]),
    );
    expect(gap).toMatchObject({
      id: forgeGapId('picklist_value_refused', 'Case', 'Origin', 'Support', 'Fax'),
      kind: 'picklist_value_refused',
      recordType: 'Support',
      value: 'Fax',
      severity: 'warning',
    });
  });

  describe('a restricted picklist refusal, against what the target describes of the field', () => {
    const faxRefused = (fields: Record<string, unknown>): RefusedRow =>
      refused('Case', fields, [
        {
          statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
          message: 'bad value for restricted picklist field: Fax',
          fields: ['Origin'],
        },
      ]);
    it('says the value a run writes in a field the target requires, and never offers to leave it empty', () => {
      const listed = (insteadIn: () => string | undefined) =>
        rehearsalGaps(
          [faxRefused(onSupport)],
          support,
          new Map([
            ['Case', new Map([['Origin', { values: ['Phone', 'Fax', 'Web'], insteadIn }]])],
          ]),
        );

      const [written] = listed(() => 'Web');
      expect(written).toMatchObject({
        severity: 'warning',
        detail: { reason: 'record-type', replacement: 'Web' },
        decisions: ['map_value', 'ignore'],
        defaultDecision: 'map_value',
      });
      expect(written.detail).not.toHaveProperty('writtenWithoutTheField');

      // Its type takes no other: the run has nothing to write, and the row stays out.
      const [refusedOnce] = listed(() => undefined);
      expect(refusedOnce).toMatchObject({
        severity: 'blocking',
        decisions: ['map_value', 'exclude_object'],
      });
      expect(refusedOnce.defaultDecision).toBeUndefined();
      expect(refusedOnce.detail).not.toHaveProperty('replacement');
    });

    const support = new Map([['012000000000777', 'Support']]);
    const onSupport = { Origin: 'Fax', RecordTypeId: '012000000000777AAA' };

    it('says a value the field holds was refused for the record type, and the admin list selects it for that record type', () => {
      // Carried with no reason, the gap read in the list for the target's
      // admin as "add or activate the value" where the field already held it.
      const gaps = rehearsalGaps(
        [faxRefused(onSupport)],
        support,
        new Map([['Case', new Map([['Origin', { values: ['Phone', 'Fax', 'Web'] }]])]]),
      );

      expect(gaps[0].detail?.['reason']).toBe('record-type');
      expect(adminChangesOf(gaps)).toEqual([
        {
          objectApiName: 'Case',
          recordType: 'Support',
          changes: [
            expect.objectContaining({
              change: 'select_picklist_value',
              field: 'Origin',
              value: 'Fax',
              setup:
                'Setup > Object Manager > Case > Record Types > Support > Origin > Edit: add ' +
                '"Fax" to the selected values',
            }),
          ],
        },
      ]);
    });

    it('says a value the field does not hold is missing from it, and the admin list adds it, then selects it for the record type', () => {
      const gaps = rehearsalGaps(
        [faxRefused(onSupport)],
        support,
        new Map([['Case', new Map([['Origin', { values: ['Phone', 'Web'] }]])]]),
      );

      expect(gaps[0].detail?.['reason']).toBe('not-in-target');
      expect(adminChangesOf(gaps)[0].changes[0]).toMatchObject({
        change: 'add_picklist_value',
        setup:
          'Setup > Object Manager > Case > Fields & Relationships > Origin > Values: add or ' +
          'activate "Fax", then select it for record type Support',
      });
    });

    it('says no reason it cannot tell: no describe of the field, a dependent field, a row with no record type', () => {
      const held = new Map([['Case', new Map([['Origin', { values: ['Fax'] }]])]]);
      const dependent = new Map([
        ['Case', new Map([['Origin', { values: ['Fax'], controllerName: 'Type' }]])],
      ]);

      const reasons = [
        rehearsalGaps([faxRefused(onSupport)], support),
        rehearsalGaps([faxRefused(onSupport)], support, dependent),
        rehearsalGaps([faxRefused({ Origin: 'Fax' })], support, held),
      ].map(([gap]) => gap.detail?.['reason']);

      expect(reasons).toEqual([undefined, undefined, undefined]);
    });
  });

  it('say a text too long by its length, never by what it says nor by the message that quotes it', () => {
    const text = 'A secret note '.repeat(30);
    const [gap] = rehearsalGaps([
      refused('Account', { Description__c: text }, [
        {
          statusCode: 'STRING_TOO_LONG',
          message: `Data value too large: ${text}`,
          fields: ['Description__c'],
        },
      ]),
    ]);
    expect(gap.id).toBe(forgeGapId('value_too_long', 'Account', 'Description__c'));
    expect(gap.detail?.['valueLength']).toBe(text.length);
    expect(JSON.stringify(gap)).not.toContain('secret');
  });

  it('take the row’s own values out of a message that quotes them', () => {
    const [gap] = rehearsalGaps([
      refused('Lead', { Company: 'Initech', Email: 'someone@example.invalid' }, [
        {
          statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
          message: 'Lead Initech for someone@example.invalid failed',
          fields: [],
        },
      ]),
    ]);
    expect(gap.detail?.['message']).toBe('Lead … for … failed');

    // An org writes some characters of a value as entities, and one value may hold another.
    const [other] = rehearsalGaps([
      refused('Lead', { LastName: "O'Neil", Company: "O'Neil & Sons" }, [
        {
          statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
          message: "Lead O'Neil &amp; Sons failed",
          fields: [],
        },
      ]),
    ]);
    expect(other.detail?.['message']).toBe('Lead … failed');
  });

  it('take a unique value refusal naming its field as a collision, and leave out its message', () => {
    const [gap] = rehearsalGaps([
      refused('Account', { External__c: 'X-1' }, [
        {
          statusCode: 'DUPLICATE_VALUE',
          message: 'duplicate value found: External__c on record with id: 001000000000001',
          fields: ['External__c'],
        },
      ]),
    ]);
    expect(gap.kind).toBe('unique_value_collision');
    expect(gap.detail?.['message']).toBeUndefined();
    // The run links such a row to the record the target holds: no row is lost.
    expect(gap.severity).toBe('warning');
  });

  it('take a row the run links to the record its refusal names as a warning, of the field its message quotes when it names none', () => {
    // The target's unique index on an external id names no field: read as a
    // refusal, it was a blocking gap of a row the real run linked.
    const entry = refused('Account', { Name: 'Acme', Ext_Id__c: 'X-1' }, [
      {
        statusCode: 'DUPLICATE_VALUE',
        message:
          'duplicate value found: Ext_Id__c duplicates value on record with id: 001000000000777',
        fields: [],
      },
    ]);
    const [gap] = rehearsalGaps([{ ...entry, link: 'linked' }]);
    expect(gap).toMatchObject({
      id: forgeGapId('unique_value_collision', 'Account', 'Ext_Id__c'),
      kind: 'unique_value_collision',
      severity: 'warning',
      field: 'Ext_Id__c',
      decisions: ['leave_empty', 'exclude_object', 'ignore'],
      defaultDecision: 'ignore',
    });
    expect(gap.detail).toMatchObject({
      linkedToTheRecordItNames: true,
      statusCode: 'DUPLICATE_VALUE',
    });
    expect(gap.detail?.['message']).toBeUndefined();
    // Not linked, the same refusal blocks.
    expect(rehearsalGaps([entry])[0]).toMatchObject({
      kind: 'rehearsal_refusal',
      severity: 'blocking',
    });
  });

  it("say a duplicate rule's refusal links a row only if matched as read, with no default, in a run that writes its own values", () => {
    const entry = refused('Contact', { LastName: 'Lane' }, [
      { statusCode: 'DUPLICATES_DETECTED', message: 'Use one of these records?', fields: [] },
    ]);
    const named = { errors: entry.errors, linkedTo: '003000000000777' };
    const alone = { errors: entry.errors, sentAgainAlone: true as const };

    const [conditional] = rehearsalGaps([{ ...entry, link: linkOfRefused(named, true) }]);
    const [unnamed] = rehearsalGaps([{ ...entry, link: linkOfRefused(alone, false) }]);
    const [asRead] = rehearsalGaps([{ ...entry, link: linkOfRefused(named, false) }]);
    const [unique] = rehearsalGaps([
      {
        ...refused('Account', { Ext_Id__c: 'X-1' }, [
          {
            statusCode: 'DUPLICATE_VALUE',
            message: 'duplicate value found',
            fields: ['Ext_Id__c'],
          },
        ]),
        link: 'linked',
      },
    ]);

    expect(conditional).toMatchObject({
      severity: 'warning',
      detail: { linkedIfMatchedAsRead: true },
    });
    // Named by no call of several records: the run asks for it, the row on its own.
    expect(unnamed).toEqual(conditional);
    expect(conditional.detail?.['linkedToTheRecordItNames']).toBeUndefined();
    expect(conditional.defaultDecision).toBeUndefined();
    expect(asRead).toMatchObject({
      detail: { linkedToTheRecordItNames: true },
      defaultDecision: 'ignore',
    });
    // A unique index's: the simulation's gap of a value the run writes wins on merge.
    expect(unique.detail).toMatchObject({ linkedToTheRecordItNames: true });
  });

  it('block, with how many the run leaves refused, once an object holds more of them than a run sends on their own', () => {
    const rule = [
      { statusCode: 'DUPLICATES_DETECTED', message: 'Use one of these records?', fields: [] },
    ];
    const alone = (objectApiName: string, standsFor: number, seq: number): RefusedRow => ({
      ...refused(objectApiName, { LastName: 'Lane' }, rule, standsFor, seq),
      link: linkOfRefused({ errors: rule, sentAgainAlone: true }, false),
    });
    const gapOf = (rows: readonly RefusedRow[]) => rehearsalGaps(rows)[0];

    // The rows of the object together, whatever shapes they are of.
    expect(gapOf([alone('Contact', 150, 0), alone('Contact', 51, 1)])).toMatchObject({
      severity: 'blocking',
      decisions: ['exclude_object', 'ignore'],
      detail: {
        rowsOfTheRun: 201,
        linkedIfMatchedAsRead: true,
        sentAgainAlone: ROWS_SENT_ALONE,
        leftRefused: 1,
      },
    });
    const within = rehearsalGaps([alone('Contact', ROWS_SENT_ALONE, 0), alone('Lead', 1, 1)]);
    expect(within.map(({ severity }) => severity)).toEqual(['warning', 'warning']);
    expect(within[0].detail?.['leftRefused']).toBeUndefined();
    // One whose record the refusal names is linked, or not, without being sent again.
    const named = linkOfRefused({ errors: rule, linkedTo: '003000000000777' }, true);
    expect(gapOf([{ ...alone('Contact', 1000, 0), link: named }])).toMatchObject({
      severity: 'warning',
    });
  });

  it("make one line with the simulation's gap of a value the run writes, a refusal naming no field and all, which links no row", () => {
    // Apart, Review said of the same rows that none was linked and that each was.
    const rehearsed = rehearsalGaps([
      {
        ...refused(
          'Contact',
          { LastName: 'Lane', Badge__c: 'B-7' },
          [
            {
              statusCode: 'DUPLICATE_VALUE',
              message:
                'duplicate value found: Badge__c duplicates value on record with id: 003000000000777',
              fields: [],
            },
          ],
          2,
        ),
        link: 'linked',
      },
    ]);
    const simulated = collisionGapOf(
      'Contact',
      { name: 'Badge__c', nillable: true },
      { rows: 2, colliding: 1 },
      new Set(['Badge__c']),
    );
    const id = forgeGapId('unique_value_collision', 'Contact', 'Badge__c');

    const merged = mergeGaps([{ ...simulated, id, source: 'simulation' }], rehearsed);

    // The Review's test of the same rows holds this gap as it is (`LINKED`).
    expect(rehearsed).toEqual([
      {
        id,
        kind: 'unique_value_collision',
        severity: 'warning',
        source: 'rehearsal',
        objectApiName: 'Contact',
        field: 'Badge__c',
        rows: 1,
        detail: {
          statusCode: 'DUPLICATE_VALUE',
          fields: [],
          rowsOfTheRun: 2,
          linkedToTheRecordItNames: true,
        },
        decisions: ['leave_empty', 'exclude_object', 'ignore'],
        defaultDecision: 'ignore',
      },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ id, severity: 'blocking', detail: { notLinked: true } });
    expect(merged[0].detail?.['linkedToTheRecordItNames']).toBeUndefined();
    expect(merged[0].defaultDecision).toBeUndefined();
  });

  it('count a row refused twice on the same gap once', () => {
    const [gap] = rehearsalGaps([
      refused('Account', {}, [
        { statusCode: 'FIELD_INTEGRITY_EXCEPTION', message: 'a', fields: ['X__c'] },
        { statusCode: 'FIELD_INTEGRITY_EXCEPTION', message: 'b', fields: ['X__c'] },
      ]),
    ]);
    expect(gap.rows).toBe(1);
  });

  it('read a refusal that gave no error as an unknown error', () => {
    const [gap] = rehearsalGaps([refused('Account', {}, [])]);
    expect(gap.value).toBe('UNKNOWN_ERROR');
  });
});

describe('writesValuesOfItsOwn', () => {
  it('holds for a run that anonymizes, cuts, or draws contact points as it does by default', () => {
    expect(writesValuesOfItsOwn({ anonymizePII: false })).toBe(true);
    expect(writesValuesOfItsOwn({ anonymizePII: true, keepContactPoints: true })).toBe(true);
    expect(
      writesValuesOfItsOwn({
        anonymizePII: false,
        keepContactPoints: true,
        truncateFields: [{ object: 'Case', field: 'Subject' }],
      }),
    ).toBe(true);
    expect(writesValuesOfItsOwn({ anonymizePII: false, keepContactPoints: true })).toBe(false);
  });
});
