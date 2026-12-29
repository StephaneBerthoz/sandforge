import { describe, expect, it, vi } from 'vitest';

import {
  KeysHolding,
  heldInKeysLines,
  heldInReplayKeysLines,
  readKeys,
  withHeldInKeys,
} from './keysHolding.js';

const digest = (input: string): string => `${input.length}`.padStart(64, 'a');

const KNOWN = {
  values: {
    knownToShort: [
      { original: 'Marie', masked: 'Alex', field: 'FirstName' },
      { original: 'Dupont', masked: 'Ashton', field: 'LastName' },
    ],
    addresses: [],
  },
  names: undefined,
  digest,
};

describe('readKeys', () => {
  it('notes the keys that hold personal data, each once, and changes nothing of the record', () => {
    const record = Object.freeze({
      Ref__c: 'Marie Dupont / marie@corp.example',
      Code__c: 'CUST-000123',
      Barcode__c: '4006381333931',
      Empty__c: null,
    });
    const holds = vi.fn();

    readKeys(
      { texts: [...Object.keys(record), 'Missing__c'].map((name) => ({ name })), holds },
      record,
      KNOWN,
    );

    expect(holds.mock.calls).toEqual([['Ref__c']]);
  });
});

describe('KeysHolding', () => {
  it('counts the records of each key under its source name', () => {
    const keys = new KeysHolding();
    const { holds, texts } = keys.of('Contact', [{ name: 'Ref__c' }], { Reference__c: 'Ref__c' });
    expect(texts).toEqual([{ name: 'Ref__c' }]);
    holds('Ref__c');
    holds('Ref__c');
    keys.of('Contact', [{ name: 'Badge__c' }]).holds('Badge__c');
    keys.of('Case', []);

    expect(keys.report()).toEqual({ heldInKeys: { Contact: { Badge__c: 1, Reference__c: 2 } } });
  });

  it('reports nothing when no key held any', () => {
    const keys = new KeysHolding();
    keys.of('Contact', [{ name: 'Badge__c' }]);
    expect(keys.report()).toEqual({});
  });
});

describe('heldInKeysLines', () => {
  it('names each key with its records, why it stays and what has it replaced', () => {
    const [line, ...more] = heldInKeysLines(
      { Contact: { Badge__c: 1, Reference__c: 2 }, Case: { Key__c: 3 } },
      false,
    );

    expect(more).toEqual([]);
    expect(line).toMatch(
      /^written as read though personal data was found in them: Contact\.Badge__c \(1 record\(s\)\), Contact\.Reference__c \(2 record\(s\)\), Case\.Key__c \(3 record\(s\)\): /,
    );
    expect(line).toContain('a key a write finds records by');
    expect(line).toContain('(Setup, Compliance Categorization) is anonymized; --json counts');
    expect(heldInKeysLines({ Case: { Key__c: 3 } }, false, '--exclude Object.Field')[0]).toContain(
      'is anonymized, and --exclude Object.Field leaves one out of the copy; --json counts',
    );
  });

  it('says of a dry run what it would write, and nothing when none holds any', () => {
    expect(heldInKeysLines({ Case: { Key__c: 1 } }, true)[0]).toMatch(
      /^would be written as read though personal data was found in it: Case\.Key__c/,
    );
    expect(heldInKeysLines(undefined, false)).toEqual([]);
    expect(heldInKeysLines({}, true)).toEqual([]);
  });
});

describe('heldInReplayKeysLines', () => {
  it('names the keys a replay wrote as read, and where to classify one for it to be masked', () => {
    expect(heldInReplayKeysLines({ Contact: { Badge__c: 1, Reference__c: 2 } }, 'UAT')).toEqual([
      'written as read though personal data was found in them: Contact.Badge__c (1 record(s)), ' +
        'Contact.Reference__c (2 record(s)): an External ID, or a field UAT holds unique, is a ' +
        'key a write finds records by; one classified as personal (Setup, Compliance ' +
        "Categorization) is masked: classify it in the checkpoint's org before its take, or in " +
        'UAT when the checkpoint keeps no classification',
    ]);
    expect(heldInReplayKeysLines(undefined, 'UAT')).toEqual([]);
  });
});

describe('withHeldInKeys', () => {
  it('names the personal keys of an upsert and those that hold personal data together, each once', () => {
    expect(
      withHeldInKeys([{ objectApiName: 'Contact', fields: ['Customer_SSN__c'] }], {
        Contact: { Badge__c: 1, Customer_SSN__c: 1 },
        Case: { Key__c: 2 },
      }),
    ).toEqual([
      { objectApiName: 'Contact', fields: ['Badge__c', 'Customer_SSN__c'] },
      { objectApiName: 'Case', fields: ['Key__c'] },
    ]);
    expect(withHeldInKeys(undefined, undefined)).toEqual([]);
  });
});
