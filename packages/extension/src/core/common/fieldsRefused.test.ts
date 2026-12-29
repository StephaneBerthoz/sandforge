import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';

import {
  fieldsRefused,
  IDS_KEPT_PER_VALUE,
  refusedWords,
  ValuesRefused,
  valuesRefusedOf,
} from './fieldsRefused.js';

const REFUSED_EMAIL = {
  statusCode: 'INVALID_EMAIL_ADDRESS',
  message: 'Email: invalid email address: someone@expressl&t.net',
  fields: ['Email'],
};
const SENT = {
  Id: '003000000000001AAA',
  FirstName: 'Someone',
  Email: 'someone@expressl&t.net',
  Phone: '+33 1 00 00 00 01',
};

describe('fieldsRefused', () => {
  it('names the fields an error names, as they were sent, whatever its code and their case', () => {
    expect(fieldsRefused([REFUSED_EMAIL], SENT)).toEqual(['Email']);
    expect(
      fieldsRefused(
        [
          { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'No', fields: ['PHONE'] },
          { statusCode: 'STRING_TOO_LONG', message: 'Too long', fields: ['FirstName', 'Phone'] },
        ],
        SENT,
      ),
    ).toEqual(['Phone', 'FirstName']);
  });

  it('names the owner of a refusal that names no field but an inactive user', () => {
    const inactive = {
      statusCode: 'INACTIVE_OWNER_OR_USER',
      message: 'operation performed with inactive user [005000000000001] as owner of contact',
      fields: [],
    };
    expect(fieldsRefused([inactive], { ...SENT, OwnerId: '005000000000001AAA' })).toEqual([
      'OwnerId',
    ]);
    expect(fieldsRefused([inactive], SENT)).toEqual([]);
  });

  it("names a person account's field by its contact's name, and a contact's by the account's", () => {
    expect(fieldsRefused([REFUSED_EMAIL], { Id: 'x', PersonEmail: 'someone@x' })).toEqual([
      'PersonEmail',
    ]);
    expect(fieldsRefused([{ ...REFUSED_EMAIL, fields: ['PersonEmail'] }], SENT)).toEqual(['Email']);
    // A custom field is nobody's namesake.
    expect(
      fieldsRefused([{ ...REFUSED_EMAIL, fields: ['Mail__c'] }], { PersonMail__c: 'someone@x' }),
    ).toEqual([]);
  });

  it('names the custom field the words of a duplicate value name, and no field they do not', () => {
    const duplicate = {
      statusCode: 'DUPLICATE_VALUE',
      message:
        'duplicate value found: Ref__c duplicates value on record with id: 003000000000009. Name',
      fields: [],
    };
    const sent = { Id: 'x', Name: 'Name', Ref__c: '12', Other_Ref__c: '12' };
    expect(fieldsRefused([duplicate], sent)).toEqual(['Ref__c']);
    expect(
      fieldsRefused([{ ...duplicate, message: 'duplicate value found: <unknown>' }], sent),
    ).toEqual([]);
  });

  it('names none of a refusal about the record, or about a field that was not sent', () => {
    expect(fieldsRefused([{ statusCode: 'ENTITY_IS_DELETED', message: 'gone' }], SENT)).toEqual([]);
    expect(fieldsRefused([{ ...REFUSED_EMAIL, fields: ['Fax'] }], SENT)).toEqual([]);
    expect(fieldsRefused([{ ...REFUSED_EMAIL, fields: ['Id'] }], SENT)).toEqual([]);
    expect(fieldsRefused(['a refusal in words alone'], SENT)).toEqual([]);
    expect(fieldsRefused(undefined, SENT)).toEqual([]);
  });

  it('names only fields that were sent, each once', () => {
    void fc.assert(
      fc.property(
        fc.dictionary(fc.stringMatching(/^[A-Za-z]{1,8}(__c)?$/), fc.string()),
        fc.array(
          fc.record({
            statusCode: fc.constantFrom('DUPLICATE_VALUE', 'INACTIVE_OWNER_OR_USER', 'ANY'),
            message: fc.string(),
            fields: fc.array(fc.stringMatching(/^[A-Za-z]{1,8}(__c)?$/)),
          }),
        ),
        (sent, errors) => {
          const named = fieldsRefused(errors, sent);
          expect(new Set(named).size).toBe(named.length);
          for (const field of named) expect(Object.keys(sent)).toContain(field);
        },
      ),
    );
  });
});

describe('refusedWords', () => {
  it('says the reason without the value it quotes, so that two records refused alike say the same', () => {
    const words = refusedWords([REFUSED_EMAIL], SENT, ['Email']);
    expect(words).toBe('INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>');
    const other = {
      ...REFUSED_EMAIL,
      message: 'Email: invalid email address: else@expressl&amp;t.net',
    };
    expect(refusedWords([other], { ...SENT, Email: 'else@expressl&t.net' }, ['Email'])).toBe(words);
    const quoted = {
      ...REFUSED_EMAIL,
      message: "Email: invalid email address: o'neil@a&amp;b.net",
    };
    expect(refusedWords([quoted], { ...SENT, Email: "o'neil@a&b.net" }, ['Email'])).toBe(words);
  });

  it('keeps the value a restricted picklist does not take, the one to add back', () => {
    const refused = {
      statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
      message: 'bad value for restricted picklist field: Retired',
      fields: ['Industry'],
    };
    expect(refusedWords([refused], { Id: 'x', Industry: 'Retired' }, ['Industry'])).toBe(
      'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Retired',
    );
  });

  it('leaves the words of the org that only hold the value inside another word', () => {
    const refused = { statusCode: 'ANY', message: 'Emails are not taken: mail', fields: ['Type'] };
    expect(refusedWords([refused], { Id: 'x', Type: 'mail' }, ['Type'])).toBe(
      'ANY: Emails are not taken: <value>',
    );
  });

  it('says the error on the field asked about, of several, and the first of a refusal on no field', () => {
    const late = { statusCode: 'ANY', message: 'the phone', fields: ['Phone'] };
    expect(refusedWords([REFUSED_EMAIL, late], SENT, ['Phone'])).toBe('ANY: the phone');
    expect(refusedWords([{ statusCode: 'ENTITY_IS_DELETED', message: 'gone' }], SENT)).toBe(
      'ENTITY_IS_DELETED: gone',
    );
    expect(refusedWords(['words\nalone'], SENT)).toBe('words alone');
    expect(refusedWords([], SENT)).toBe('The org gave no reason.');
  });
});

describe('ValuesRefused', () => {
  const id = (n: number): string => `003${String(n).padStart(12, '0')}`;

  it('counts the records per field and reason, with their Ids, and a record of two fields once', () => {
    const refused = new ValuesRefused();
    refused.add('Contact', id(1), ['Email', 'Phone'], 'A: no');
    refused.add('Contact', id(2), ['Email'], 'A: no');
    refused.add('Contact', id(3), ['Email'], 'B: no');
    refused.add('Contact', id(4), [], 'C: no');
    expect(refused.total()).toBe(3);
    expect(refused.list()).toEqual([
      { objectApiName: 'Contact', field: 'Email', reason: 'A: no', count: 2, ids: [id(1), id(2)] },
      { objectApiName: 'Contact', field: 'Phone', reason: 'A: no', count: 1, ids: [id(1)] },
      { objectApiName: 'Contact', field: 'Email', reason: 'B: no', count: 1, ids: [id(3)] },
    ]);
  });

  it('adds up what several calls were refused, each field and reason once', () => {
    const calls = [1, 2].map((call) => {
      const refused = new ValuesRefused();
      for (let n = 0; n < 150; n++) refused.add('Contact', id(call * 1000 + n), ['Email'], 'A: no');
      return refused.list();
    });
    const [email, ...others] = valuesRefusedOf(calls.flat());
    expect(others).toEqual([]);
    expect(email.count).toBe(300);
    expect(email.ids).toHaveLength(IDS_KEPT_PER_VALUE);
    expect(calls[0][0]).toMatchObject({ count: 150 });
    expect(calls[0][0].ids).toHaveLength(150);
  });

  it('keeps the first Ids, and counts the rest', () => {
    const refused = new ValuesRefused();
    for (let n = 0; n < IDS_KEPT_PER_VALUE + 5; n++) {
      refused.add('Contact', id(n), ['Email'], 'A: no');
    }
    const [email] = refused.list();
    expect(email).toMatchObject({ count: IDS_KEPT_PER_VALUE + 5 });
    expect(email.ids).toHaveLength(IDS_KEPT_PER_VALUE);
  });
});
