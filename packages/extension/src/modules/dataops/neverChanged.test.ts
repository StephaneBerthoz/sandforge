import type { AnonymizationTemplateRule } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import {
  isNeverChanged,
  neverChangedWhere,
  onesThatChange,
  neverTakenCodes,
  salesforceNeverTakes,
} from './neverChanged.js';

const rules = (...fieldPatterns: string[]): AnonymizationTemplateRule[] =>
  fieldPatterns.map((fieldPattern) => ({
    fieldPattern: fieldPattern as AnonymizationTemplateRule['fieldPattern'],
    ruleType: 'fake',
    description: '',
  }));

describe('isNeverChanged', () => {
  it('says the emails and their relations, whatever the case of their name', () => {
    expect(['EmailMessage', 'emailmessage', 'EmailMessageRelation'].map(isNeverChanged)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('says no object a user changes, nor a name an object of every program has', () => {
    expect(['Task', 'Case', 'Email__c', 'constructor', ''].some(isNeverChanged)).toBe(false);
  });
});

describe('the records of an object no one changes', () => {
  const addresses = rules('EmailMessage.ToAddress', 'EmailMessage.Note__c');

  it('are, of the emails, those sent or received: a draft alone is masked', () => {
    expect(neverChangedWhere('EmailMessage', addresses, undefined)).toBe("Status != '5'");
    expect(onesThatChange('EmailMessage', addresses, undefined)).toBe("Status = '5'");
  });

  it('are those of the filter, whatever it says', () => {
    const filter = "Subject LIKE 'A%' OR Subject = 'B'";
    expect(neverChangedWhere('emailmessage', rules('*'), filter)).toBe(
      `(${filter}) AND Status != '5'`,
    );
    expect(onesThatChange('emailmessage', rules('*'), filter)).toBe(`(${filter}) AND Status = '5'`);
  });

  it('are every relation of an email, whatever the email is', () => {
    const relation = rules('EmailMessageRelation.RelationAddress');
    expect(neverChangedWhere('EmailMessageRelation', relation, undefined)).toBe('Id != null');
    expect(onesThatChange('EmailMessageRelation', relation, "RelationType = 'A'")).toBe(
      "(RelationType = 'A') AND Id = null",
    );
  });

  it('are never read past a filter that closes the parenthesis it is put in', () => {
    const open = "Subject = 'A') OR (Subject != 'A'";
    expect(() => neverChangedWhere('EmailMessage', addresses, open)).toThrow();
    expect(() => onesThatChange('EmailMessage', addresses, open)).toThrow();
  });

  it('are none known of an object a user changes, nor of the fields an org adds to its emails', () => {
    for (const [object, of] of [
      ['Task', rules('Task.Subject')],
      ['FeedItem', rules('FeedItem.Body')],
      ['EmailMessage', rules('EmailMessage.Note__c')],
      ['EmailMessage', []],
    ] as const) {
      expect(neverChangedWhere(object, of, "Name = 'A'"), object).toBeUndefined();
      expect(onesThatChange(object, of, "Name = 'A'"), object).toBe("Name = 'A'");
    }
  });
});

describe('salesforceNeverTakes', () => {
  const refusal = (statusCode: string, message: string) => ({ statusCode, message, fields: [] });

  it('knows the refusal of a record no one changes, in whatever language the org says it', () => {
    for (const message of ['operation is not allowed', 'opération non autorisée']) {
      expect(salesforceNeverTakes([refusal('INVALID_OPERATION', message)])).toBe(true);
    }
    expect(
      salesforceNeverTakes([
        refusal(
          'INSUFFICIENT_ACCESS_OR_READONLY',
          'Can only be updated in the draft state [ToAddress]',
        ),
      ]),
    ).toBe(true);
  });

  it('and takes no other for it: a right, a rule or a lock of the org may change', () => {
    for (const [code, message] of [
      ['INSUFFICIENT_ACCESS_OR_READONLY', 'insufficient access rights on object id'],
      ['ENTITY_IS_LOCKED', 'the entity is locked for editing'],
      ['FIELD_CUSTOM_VALIDATION_EXCEPTION', 'INVALID_OPERATION is not a status we take'],
      ['CANNOT_UPDATE_CONVERTED_LEAD', 'cannot reference converted lead'],
      ['UNABLE_TO_LOCK_ROW', 'unable to obtain exclusive access to this record'],
    ]) {
      expect(salesforceNeverTakes([refusal(code, message)]), code).toBe(false);
    }
    expect(salesforceNeverTakes([])).toBe(false);
    expect(salesforceNeverTakes(undefined)).toBe(false);
  });

  it('gives the code it came under, the one told by its words among them', () => {
    const draft = refusal('INSUFFICIENT_ACCESS_OR_READONLY', 'Only be updated in the draft state');
    const other = refusal('STRING_TOO_LONG', 'too long');
    expect(neverTakenCodes([other, draft])).toEqual(['INSUFFICIENT_ACCESS_OR_READONLY']);
    expect(neverTakenCodes([refusal('INVALID_OPERATION', 'no')])).toEqual(['INVALID_OPERATION']);
    expect(neverTakenCodes([other])).toEqual([]);
  });
});
