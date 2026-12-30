import { describe, expect, it } from 'vitest';
import type { SaveErrorDetail } from './existingRecordMatch.js';
import {
  addWrittenWithoutFields,
  heldKeyOf,
  inactiveOwnerNamed,
  refusedFields,
  refusedOnNoField,
  without,
  writtenWithoutFieldsNote,
} from './refusedFields.js';

const picklist = (field: string, value = 'Gold'): SaveErrorDetail => ({
  statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
  message: `bad value for restricted picklist field: ${value}`,
  fields: [field],
});

const rule = (...fields: string[]): SaveErrorDetail => ({
  statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
  message: 'Phone must be written +33…',
  fields,
});

describe('refusedFields', () => {
  it('leaves out the field a restricted picklist refused the value of, with the refusal', () => {
    expect(refusedFields([picklist('Tier__c')], { Name: 'A', Tier__c: 'Gold' }, undefined)).toEqual(
      [
        {
          field: 'Tier__c',
          refusedBy: 'restricted-picklist',
          reason:
            'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Gold',
        },
      ],
    );
  });

  it('does not say a value a restricted picklist refused that reaches a person', () => {
    const words = (value: string) =>
      refusedFields([picklist('Sent_By__c', value)], { Sent_By__c: value }, undefined)?.[0]?.reason;
    const refused = 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist';

    expect(words('help@example.com')).toBe(`${refused} field: <value>`);
    expect(words('+33 1 42 68 53 00')).toBe(`${refused} field: <value>`);
    // A word of a list, a code, an amount and an address made up are said, for someone to add them.
    for (const value of ['Gold', '2026-Q1', '10 000', 'made-up@example.invalid']) {
      expect(words(value)).toBe(`${refused} field: ${value}`);
    }
  });

  it('names a field as the payload spells it, whatever case the target named it in', () => {
    expect(refusedFields([rule('phone')], { Phone: '0100' }, undefined)).toEqual([
      {
        field: 'Phone',
        refusedBy: 'validation-rule',
        reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written +33…',
      },
    ]);
  });

  it('leaves out every field a refusal holding both refusals names, once each', () => {
    const leftOut = refusedFields(
      [picklist('Tier__c'), rule('Phone', 'Tier__c')],
      { Tier__c: 'Gold', Phone: '0100' },
      undefined,
    );

    expect(leftOut?.map((f) => [f.field, f.refusedBy])).toEqual([
      ['Tier__c', 'restricted-picklist'],
      ['Phone', 'validation-rule'],
    ]);
  });

  it('leaves out nothing when another error refused the row too: it would be refused again', () => {
    expect(
      refusedFields(
        [
          picklist('Tier__c'),
          { statusCode: 'STRING_TOO_LONG', message: 'too long', fields: ['Name'] },
        ],
        { Name: 'A', Tier__c: 'Gold' },
        undefined,
      ),
    ).toBeUndefined();
  });

  it('leaves out nothing when the refusal names only fields the row leaves empty', () => {
    expect(refusedFields([rule('Phone')], { Phone: '' }, undefined)).toBeUndefined();
    expect(refusedFields([rule('Phone')], { Phone: null }, undefined)).toBeUndefined();
    expect(refusedFields([rule('Phone')], { Name: 'A' }, undefined)).toBeUndefined();
    expect(refusedFields([rule()], { Phone: '0100' }, undefined)).toBeUndefined();
  });

  it('never leaves out the field a row is kept by, the external id an upsert matches it by', () => {
    expect(refusedFields([rule('Code__c')], { Code__c: 'K-1' }, 'code__c')).toBeUndefined();
  });

  it('leaves out nothing of a refusal that quotes a duplicate: the target would hold the record twice', () => {
    const quoted = {
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message:
        'DUPLICATE_VALUE, duplicate value found: Email_Key__c duplicates value on record with ' +
        'id: 003000000000009',
      fields: ['Email'],
    };

    expect(refusedFields([quoted], { Email: 'jane@acme.com' }, undefined)).toBeUndefined();
  });

  describe('an email address the target does not take', () => {
    const invalid = (message: string, ...fields: string[]): SaveErrorDetail => ({
      statusCode: 'INVALID_EMAIL_ADDRESS',
      message,
      fields,
    });
    const leftOut = (field: string, words: string) => [
      { field, refusedBy: 'invalid-email', reason: `INVALID_EMAIL_ADDRESS: ${words}` },
    ];

    it('leaves out the address and nothing else, and does not say it', () => {
      const payload = { LastName: 'Doe', Email: 'someone@expressl&t.net', Phone: '0100' };

      expect(
        refusedFields(
          [invalid('Email: invalid email address: someone@expressl&amp;t.net', 'Email')],
          payload,
          undefined,
        ),
      ).toEqual(leftOut('Email', 'Email: invalid email address: <value>'));
    });

    it("finds a person account's address, which the target names as its contact's", () => {
      const named = [invalid('Email: invalid email address: a@b', 'Email')];
      const payload = { LastName: 'Doe', PersonEmail: 'a@b' };

      expect(refusedFields(named, payload, undefined)).toEqual(
        leftOut('PersonEmail', 'Email: invalid email address: <value>'),
      );
      expect(refusedFields(named, payload, 'PersonEmail')).toBeUndefined();
    });

    it('says none of the addresses of a list one of which was refused, however the target cuts it', () => {
      const payload = { Subject: 'Hello', ToAddress: 'jane@acme.com; a b@acme' };

      expect(
        refusedFields(
          [invalid('b@acme is not a valid email address.', 'ToAddress')],
          payload,
          undefined,
        ),
      ).toEqual(leftOut('ToAddress', '<value> is not a valid email address.'));
    });

    it('leaves alone a row that does not hold the field: a relation of an email, refused for the record it names', () => {
      const relation = { RelationType: 'ToAddress', RelationId: '003000000000001AAA' };
      const message = 'Doe does not have an accessible email address.';

      expect(refusedFields([invalid(message, 'ToAddress')], relation, undefined)).toBeUndefined();
    });
  });

  it("takes no custom field for a person account's: only Salesforce names those after a contact's", () => {
    const payload = { PersonTier__c: 'Gold', PersonTitle: 'Buyer' };

    expect(refusedFields([rule('Tier__c')], payload, undefined)).toBeUndefined();
    expect(refusedFields([rule('Title')], payload, undefined)).toMatchObject([
      { field: 'PersonTitle' },
    ]);
  });

  it('leaves out nothing of a refusal that says nothing', () => {
    expect(refusedFields(undefined, { Phone: '0100' }, undefined)).toBeUndefined();
    expect(refusedFields([], { Phone: '0100' }, undefined)).toBeUndefined();
  });

  describe('a lookup filter', () => {
    const filter = (field: string): SaveErrorDetail => ({
      statusCode: 'FIELD_FILTER_VALIDATION_EXCEPTION',
      message: 'Value does not exist or does not match filter criteria.',
      fields: [field],
    });
    const payload = { LastName: 'Doe', Preferred_Account__c: '001P', Phone: '0100' };

    it('leaves out the lookup it refused when the target lets the lookup be empty', () => {
      const mayBeEmpty = (field: string): boolean => field === 'Preferred_Account__c';

      expect(
        refusedFields([filter('preferred_account__c')], payload, undefined, mayBeEmpty),
      ).toEqual([
        {
          field: 'Preferred_Account__c',
          refusedBy: 'lookup-filter',
          reason:
            'FIELD_FILTER_VALIDATION_EXCEPTION: Value does not exist or does not match filter criteria.',
        },
      ]);
    });

    it('leaves out nothing when the target requires the lookup, or the caller does not say', () => {
      // Left out, a lookup the target requires has the row refused for want of it.
      expect(
        refusedFields([filter('Preferred_Account__c')], payload, undefined, () => false),
      ).toBeUndefined();
      expect(refusedFields([filter('Preferred_Account__c')], payload, undefined)).toBeUndefined();
      // Nor the rule's field beside it: the row would be refused again by the filter.
      expect(
        refusedFields([filter('Preferred_Account__c'), rule('Phone')], payload, undefined),
      ).toBeUndefined();
    });

    it('leaves out the lookup and the field a rule names beside it', () => {
      expect(
        refusedFields(
          [filter('Preferred_Account__c'), rule('Phone')],
          payload,
          undefined,
          () => true,
        )?.map((f) => [f.field, f.refusedBy]),
      ).toEqual([
        ['Preferred_Account__c', 'lookup-filter'],
        ['Phone', 'validation-rule'],
      ]);
    });
  });
});

describe('refusedFields, an owner the target holds inactive', () => {
  /** The owner as the source gave it, on 18 characters, and as the target's message names it, on 15. */
  const OWNER = '005000000000001AAA';
  const NAMED = '005000000000001';
  /**
   * The refusal as a target answered an insert of an account whose owner it
   * holds inactive: the user on fifteen characters between brackets, the
   * object in lower case, no field named.
   */
  const MESSAGE = `operation performed with inactive user [${NAMED}] as owner of account`;
  const REASON = `INACTIVE_OWNER_OR_USER: ${MESSAGE}`;
  const inactive = (message = MESSAGE, fields: string[] = []): SaveErrorDetail => ({
    statusCode: 'INACTIVE_OWNER_OR_USER',
    message,
    fields,
  });
  const asked = { inactiveOwner: true } as const;

  it('leaves out the owner the refusal names, whatever length its id is given at', () => {
    expect(
      refusedFields([inactive()], { Name: 'Acme', OwnerId: OWNER }, undefined, undefined, asked),
    ).toEqual([{ field: 'OwnerId', refusedBy: 'inactive-owner', reason: REASON }]);
    // Named on 18 characters, the row's owner on 15: the same user.
    expect(
      refusedFields(
        [inactive(`operation performed with inactive user [${OWNER}] as owner of account`)],
        { Name: 'Acme', ownerid: NAMED },
        undefined,
        undefined,
        asked,
      )?.map((f) => f.field),
    ).toEqual(['ownerid']);
  });

  it('reads the user by the id between brackets, whatever language the words around it are in', () => {
    expect(
      refusedFields(
        [inactive(`opération effectuée avec l'utilisateur inactif [${NAMED}] comme propriétaire`)],
        { Name: 'Acme', OwnerId: OWNER },
        undefined,
        undefined,
        asked,
      )?.map((f) => f.field),
    ).toEqual(['OwnerId']);
  });

  it('leaves out nothing when the refusal names another user than the owner: a rule or a Flow of the target', () => {
    expect(
      refusedFields(
        [inactive('operation performed with inactive user [005000000000009] as owner of case')],
        { Subject: 'S', OwnerId: OWNER },
        undefined,
        undefined,
        asked,
      ),
    ).toBeUndefined();
  });

  it('leaves out the owner of a refusal naming no user only when the row carries no audit field', () => {
    const unnamed = inactive('operation performed with inactive user as owner of account');
    expect(
      refusedFields([unnamed], { Name: 'Acme', OwnerId: OWNER }, undefined, undefined, asked),
    ).toEqual([
      {
        field: 'OwnerId',
        refusedBy: 'inactive-owner',
        reason:
          'INACTIVE_OWNER_OR_USER: operation performed with inactive user as owner of account',
      },
    ]);
    // The user it meant may be the one who made the record, or last changed it.
    expect(
      refusedFields(
        [unnamed],
        { Name: 'Acme', OwnerId: OWNER, CreatedById: '005000000000007AAA' },
        undefined,
        undefined,
        asked,
      ),
    ).toBeUndefined();
    expect(
      refusedFields(
        [unnamed],
        { Name: 'Acme', OwnerId: OWNER, LastModifiedById: '005000000000008AAA' },
        undefined,
        undefined,
        asked,
      ),
    ).toBeUndefined();
  });

  it('leaves out nothing of a row a queue owns, whatever the refusal names: a queue is never inactive', () => {
    const QUEUE = '00G000000000001AAA';
    expect(
      refusedFields(
        [inactive('operation performed with inactive user as owner of case')],
        { Subject: 'S', OwnerId: QUEUE },
        undefined,
        undefined,
        asked,
      ),
    ).toBeUndefined();
    expect(
      refusedFields([inactive()], { Subject: 'S', OwnerId: QUEUE }, undefined, undefined, asked),
    ).toBeUndefined();
  });

  it('leaves out nothing of a row that gives no owner', () => {
    expect(
      refusedFields([inactive()], { Name: 'Acme' }, undefined, undefined, asked),
    ).toBeUndefined();
    expect(
      refusedFields([inactive()], { Name: 'Acme', OwnerId: '' }, undefined, undefined, asked),
    ).toBeUndefined();
    expect(
      refusedFields([inactive()], { Name: 'Acme', OwnerId: null }, undefined, undefined, asked),
    ).toBeUndefined();
  });

  it('never leaves out the owner when it is the field a row is kept by', () => {
    expect(
      refusedFields([inactive()], { Name: 'Acme', OwnerId: OWNER }, 'ownerid', undefined, asked),
    ).toBeUndefined();
  });

  it('leaves out nothing when the refusal names a field beside the owner', () => {
    expect(
      refusedFields(
        [inactive(MESSAGE, ['Approver__c'])],
        { Name: 'Acme', OwnerId: OWNER, Approver__c: OWNER },
        undefined,
        undefined,
        asked,
      ),
    ).toBeUndefined();
  });

  it("leaves out the owner and a rule's field of one refusal, and nothing beside an error it cannot go without", () => {
    expect(
      refusedFields(
        [rule('Phone'), inactive()],
        { Name: 'Acme', OwnerId: OWNER, Phone: '0100' },
        undefined,
        undefined,
        asked,
      )?.map((f) => [f.field, f.refusedBy]),
    ).toEqual([
      ['Phone', 'validation-rule'],
      ['OwnerId', 'inactive-owner'],
    ]);
    expect(
      refusedFields(
        [inactive(), { statusCode: 'UNKNOWN_EXCEPTION', message: 'boom', fields: [] }],
        { Name: 'Acme', OwnerId: OWNER },
        undefined,
        undefined,
        asked,
      ),
    ).toBeUndefined();
  });

  it('leaves out nothing for a caller that does not ask: Sync, Seed, Frozen and the parents copied from outside the graph', () => {
    expect(
      refusedFields([inactive()], { Name: 'Acme', OwnerId: OWNER }, undefined),
    ).toBeUndefined();
    expect(
      refusedFields([inactive()], { Name: 'Acme', OwnerId: OWNER }, undefined, () => true, {}),
    ).toBeUndefined();
  });
});

describe('inactiveOwnerNamed', () => {
  const OWNER = '005000000000001AAA';
  const named = (id: string): SaveErrorDetail => ({
    statusCode: 'INACTIVE_OWNER_OR_USER',
    message: `operation performed with inactive user [${id}] as owner of account`,
    fields: [],
  });

  it("names the row's own owner on fifteen characters, and nothing of another user or another refusal", () => {
    expect(inactiveOwnerNamed(named('005000000000001'), { OwnerId: OWNER })).toBe(
      '005000000000001',
    );
    expect(inactiveOwnerNamed(named('005000000000009'), { OwnerId: OWNER })).toBeUndefined();
    expect(inactiveOwnerNamed(named('005000000000001'), { Name: 'x' })).toBeUndefined();
    expect(
      inactiveOwnerNamed(
        { statusCode: 'INACTIVE_OWNER_OR_USER', message: 'inactive user', fields: [] },
        { OwnerId: OWNER },
      ),
    ).toBeUndefined();
    expect(
      inactiveOwnerNamed(
        { ...named('005000000000001'), statusCode: 'INVALID_CROSS_REFERENCE_KEY' },
        { OwnerId: OWNER },
      ),
    ).toBeUndefined();
  });
});

describe('refusedOnNoField', () => {
  it('tells a validation rule that named no field from one that named a field, or another error', () => {
    expect(refusedOnNoField([rule()])).toBe(true);
    expect(refusedOnNoField([rule('Phone'), rule()])).toBe(true);
    expect(refusedOnNoField([rule('Phone')])).toBe(false);
    expect(
      refusedOnNoField([{ statusCode: 'UNKNOWN_EXCEPTION', message: 'boom', fields: [] }]),
    ).toBe(false);
    expect(refusedOnNoField(undefined)).toBe(false);
  });
});

describe('heldKeyOf', () => {
  it('finds the key a payload gives a value to, whatever case it is named in', () => {
    expect(heldKeyOf({ Tier__c: 'Gold' }, 'TIER__C')).toBe('Tier__c');
    expect(heldKeyOf({ Tier__c: '' }, 'Tier__c')).toBeUndefined();
  });
});

describe('without', () => {
  it('drops the fields left out and leaves the payload as it was', () => {
    const payload = { Name: 'A', Tier__c: 'Gold', Phone: '0100' };

    expect(without(payload, [{ field: 'Tier__c' }, { field: 'Phone' }])).toEqual({ Name: 'A' });
    expect(payload).toEqual({ Name: 'A', Tier__c: 'Gold', Phone: '0100' });
  });
});

describe('addWrittenWithoutFields', () => {
  it('counts a field left out for the same refusal once, and what a declared rule gave it with it', () => {
    const one = {
      field: 'Tier__c',
      refusedBy: 'restricted-picklist' as const,
      reason:
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Gold',
      rows: 1,
      replacedWith: 'Silver',
    };
    const from = { rows: 1, fields: [one] };

    const sum = addWrittenWithoutFields(addWrittenWithoutFields(undefined, from), from);

    expect(sum).toEqual({ rows: 2, fields: [{ ...one, rows: 2 }] });
    // What was added from is left as it was.
    expect(from.fields[0].rows).toBe(1);
  });

  it('counts apart the rows that went without a field and those given another value of its list', () => {
    const refused = {
      field: 'Tier__c',
      refusedBy: 'restricted-picklist' as const,
      reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field',
      rows: 1,
    };
    const given = { ...refused, replacedWith: 'Silver' };

    const sum = addWrittenWithoutFields(
      { rows: 2, fields: [refused, given] },
      { rows: 1, fields: [given] },
    );

    expect(sum).toEqual({ rows: 3, fields: [refused, { ...given, rows: 2 }] });
  });

  it('counts apart the rows written in another form of a field and those that went without it', () => {
    const refused = {
      field: 'Email',
      refusedBy: 'validation-rule' as const,
      reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Not this address',
      rows: 1,
    };
    const formed = { ...refused, otherForm: true as const };

    const sum = addWrittenWithoutFields(
      addWrittenWithoutFields(
        { rows: 1, otherFormOnly: 1, fields: [formed] },
        { rows: 1, fields: [refused] },
      ),
      { rows: 1, otherFormOnly: 1, fields: [formed] },
    );

    expect(sum).toEqual({
      rows: 3,
      otherFormOnly: 2,
      fields: [{ ...formed, rows: 2 }, refused],
    });
    expect(writtenWithoutFieldsNote(sum)).toBe(
      ', 2 written with another form of Email that reaches no one: a validation rule of the ' +
        'target refused it, FIELD_CUSTOM_VALIDATION_EXCEPTION: Not this address, 1 written ' +
        'without Email: a validation rule of the target refused it, ' +
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: Not this address',
    );
  });
});

describe('writtenWithoutFieldsNote', () => {
  it('says of each field how many rows went without it, what refused it and in what words', () => {
    expect(
      writtenWithoutFieldsNote({
        rows: 3,
        fields: [
          {
            field: 'Phone',
            refusedBy: 'validation-rule',
            reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: m',
            rows: 2,
          },
          { field: 'Tier__c', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: n', rows: 1 },
        ],
      }),
    ).toBe(
      ', 2 written without Phone: a validation rule of the target refused it, FIELD_CUSTOM_VALIDATION_EXCEPTION: m' +
        ', 1 written without Tier__c: a validation rule of the target refused it, FIELD_CUSTOM_VALIDATION_EXCEPTION: n',
    );
  });

  it('says which value a declared rule gave a field in place of the one refused', () => {
    expect(
      writtenWithoutFieldsNote({
        rows: 1,
        fields: [
          {
            field: 'Tier__c',
            refusedBy: 'restricted-picklist',
            reason:
              'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Gold',
            rows: 1,
            replacedWith: 'Silver',
          },
        ],
      }),
    ).toBe(
      ', 1 written with Tier__c set to "Silver": a restricted picklist of the target refused ' +
        'its value, INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Gold',
    );
  });

  it('says a lookup filter refused the record a lookup names', () => {
    expect(
      writtenWithoutFieldsNote({
        rows: 1,
        fields: [
          {
            field: 'Preferred_Account__c',
            refusedBy: 'lookup-filter',
            reason: 'FIELD_FILTER_VALIDATION_EXCEPTION: Value does not exist',
            rows: 1,
          },
        ],
      }),
    ).toBe(
      ', 1 written without Preferred_Account__c: a lookup filter of the target refused the ' +
        'record it names, FIELD_FILTER_VALIDATION_EXCEPTION: Value does not exist',
    );
  });

  it('says the target held the owner it names inactive', () => {
    expect(
      writtenWithoutFieldsNote({
        rows: 2,
        fields: [
          {
            field: 'OwnerId',
            refusedBy: 'inactive-owner',
            reason:
              'INACTIVE_OWNER_OR_USER: operation performed with inactive user [005000000000001] as owner of account',
            rows: 2,
          },
        ],
      }),
    ).toBe(
      ', 2 written without OwnerId: the target holds the owner it names inactive, ' +
        'INACTIVE_OWNER_OR_USER: operation performed with inactive user [005000000000001] as owner of account',
    );
  });

  it('says nothing of rows that all went with their values', () => {
    expect(writtenWithoutFieldsNote(undefined)).toBe('');
  });
});
