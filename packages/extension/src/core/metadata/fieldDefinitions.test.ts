import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';

import { definitionOf, fieldsGoneOf, type DefinitionsPage } from './fieldDefinitions.js';

/** How a stop of the read is told from a refusal of the org, as a caller's signal throws it. */
class Stopped extends Error {}

/**
 * A reader of the Tooling API's `FieldDefinition` alone: per object, the
 * fields it defines; an object whose reads it refuses, with the org's
 * answer. Each statement is kept, as asked.
 */
function definitionsReader(
  defined: Record<string, readonly string[]>,
  refused: Record<string, string> = {},
): { tooling: (soql: string) => Promise<DefinitionsPage>; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    tooling: async (soql) => {
      asked.push(soql);
      const of =
        /EntityDefinition\.QualifiedApiName = '(\w+)' AND QualifiedApiName IN \((.*)\)$/.exec(soql);
      if (!of) throw new Error(`Not a FieldDefinition statement: ${soql}`);
      const reason = refused[of[1]];
      if (reason !== undefined) throw new Error(reason);
      const names = of[2].split(', ').map((quoted) => quoted.slice(1, -1));
      const fields = new Set((defined[of[1]] ?? []).map((name) => name.toLowerCase()));
      const records = names
        .filter((name) => fields.has(name.toLowerCase()))
        .map((name) => ({ QualifiedApiName: name }));
      return { done: true, records };
    },
  };
}

describe('fieldsGoneOf: a field gone from the describe, deleted or hidden by field-level security', () => {
  it('asks for a part of a compound custom field under the field it is part of, and for a person account’s field under the contact', async () => {
    const reader = definitionsReader({ Account: ['Site__c'], Contact: [] });

    const { gone, requests } = await fieldsGoneOf(
      reader,
      new Map([
        ['Account', ['BillingCity', 'Region__pc', 'Site__Latitude__s', 'Site__Longitude__s']],
      ]),
    );

    expect(gone.get('Account')).toEqual({
      removed: ['Region__pc'],
      hidden: ['BillingCity', 'Site__Latitude__s', 'Site__Longitude__s'],
    });
    // The two parts of one field asked once; a standard field not at all.
    expect(reader.asked).toEqual([
      "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Contact' AND QualifiedApiName IN ('Region__c')",
      "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account' AND QualifiedApiName IN ('Site__c')",
    ]);
    expect(requests).toBe(2);
  });

  it('tells a namespaced custom field by its whole name, and a standard field that only looks custom by its suffix', () => {
    expect(definitionOf('Account', 'pkg__Score__c')).toEqual({
      entity: 'Account',
      name: 'pkg__Score__c',
    });
    expect(definitionOf('Account', 'pkg__Site__Latitude__s')).toEqual({
      entity: 'Account',
      name: 'pkg__Site__c',
    });
    expect(definitionOf('Account', 'pkg__Region__pc')).toEqual({
      entity: 'Contact',
      name: 'pkg__Region__c',
    });
    expect(definitionOf('Account', 'Rating')).toBeUndefined();
    expect(definitionOf('Account', 'PersonMailingCity')).toBeUndefined();
  });

  it('asks two hundred names a statement at most, and leaves uncertain, with the org’s answer, only the fields of an object it refused', async () => {
    const many = Array.from({ length: 450 }, (_, n) => `F${String(n).padStart(3, '0')}__c`);
    const reader = definitionsReader(
      { Account: many.filter((_, n) => n % 2 === 0) },
      { Contact: 'INSUFFICIENT_ACCESS: insufficient access rights on cross-reference id' },
    );

    const { gone, requests } = await fieldsGoneOf(
      reader,
      new Map([
        ['Account', many],
        ['Contact', ['Score__c', 'Email']],
      ]),
    );

    expect(requests).toBe(3 + 1);
    expect(reader.asked.slice(0, 3).map((soql) => soql.split("', '").length)).toEqual([
      200, 200, 50,
    ]);
    expect(gone.get('Account')?.hidden).toHaveLength(225);
    expect(gone.get('Account')?.removed).toHaveLength(225);
    expect(gone.get('Account')?.uncertain).toBeUndefined();
    expect(gone.get('Contact')).toEqual({
      removed: [],
      hidden: ['Email'],
      uncertain: {
        fields: ['Score__c'],
        reason: 'INSUFFICIENT_ACCESS: insufficient access rights on cross-reference id',
      },
    });
  });

  it('stops when the caller says an error is its stop, never leaving a field uncertain for it', async () => {
    const reader = {
      tooling: (): Promise<DefinitionsPage> => Promise.reject(new Stopped()),
    };

    await expect(
      fieldsGoneOf(reader, new Map([['Account', ['Due__c']]]), {
        stops: (err) => err instanceof Stopped,
      }),
    ).rejects.toBeInstanceOf(Stopped);
  });

  it('leaves the fields uncertain on any error when the caller has no stop of its own, and never throws', async () => {
    const reader = {
      tooling: (): Promise<DefinitionsPage> => Promise.reject(new Stopped('gone away')),
    };

    const { gone, requests } = await fieldsGoneOf(reader, new Map([['Account', ['Due__c']]]));

    expect(requests).toBe(1);
    expect(gone.get('Account')).toEqual({
      removed: [],
      hidden: [],
      uncertain: { fields: ['Due__c'], reason: 'gone away' },
    });
  });

  it('leaves uncertain the fields of an answer that says more pages follow, rather than take the first for all', async () => {
    const reader = {
      tooling: (): Promise<DefinitionsPage> =>
        Promise.resolve({ done: false, records: [{ QualifiedApiName: 'Due__c' }] }),
    };

    const { gone } = await fieldsGoneOf(reader, new Map([['Account', ['Due__c', 'Tier__c']]]));

    expect(gone.get('Account')?.uncertain).toEqual({
      fields: ['Due__c', 'Tier__c'],
      reason: 'FieldDefinition answered more than one page',
    });
  });

  it('for any fields gone, names each once as deleted, hidden or uncertain, never a standard field as deleted or uncertain, and asks nothing when no custom field is gone', async () => {
    const fieldArb = fc.oneof(
      fc.constantFrom('Rating', 'Description', 'BillingCity', 'PersonEmail', 'Name'),
      fc.constantFrom('Due__c', 'Score__c', 'pkg__Tier__c', 'Region__pc', 'Site__Latitude__s'),
    );
    const caseArb = fc.record({
      missing: fc.dictionary(
        fc.constantFrom('Account', 'Contact', 'Case'),
        fc.uniqueArray(fieldArb, { maxLength: 6 }),
      ),
      defined: fc.dictionary(
        fc.constantFrom('Account', 'Contact', 'Case'),
        fc.subarray(['Due__c', 'Score__c', 'pkg__Tier__c', 'Region__c', 'Site__c']),
      ),
      refused: fc.subarray(['Account', 'Contact', 'Case']),
    });
    await fc.assert(
      fc.asyncProperty(caseArb, async (drawn) => {
        const reader = definitionsReader(
          drawn.defined,
          Object.fromEntries(drawn.refused.map((object) => [object, 'REFUSED'])),
        );
        const missing = new Map(Object.entries(drawn.missing));

        const { gone, requests } = await fieldsGoneOf(reader, missing);

        let custom = 0;
        for (const [objectApiName, fields] of missing) {
          const told = gone.get(objectApiName);
          const named = [
            ...(told?.removed ?? []),
            ...(told?.hidden ?? []),
            ...(told?.uncertain?.fields ?? []),
          ];
          expect([...named].sort()).toEqual([...fields].sort());
          for (const field of fields) {
            if (definitionOf(objectApiName, field) === undefined) {
              expect(told?.hidden).toContain(field);
            } else {
              custom++;
            }
          }
        }
        expect(requests === 0).toBe(custom === 0);
        expect(reader.asked).toHaveLength(requests);
      }),
      { numRuns: 300 },
    );
  });
});

describe('fieldsGoneOf from another org’s describe: what a clone’s target does not show of the source’s fields', () => {
  it('asks a standard field too, under its own object: one the target lists is hidden, one it does not is not there', async () => {
    const reader = definitionsReader({ Account: ['Rating'] });

    const { gone, requests } = await fieldsGoneOf(
      reader,
      new Map([['Account', ['Rating', 'CurrencyIsoCode']]]),
      { fromAnotherOrg: true },
    );

    expect(gone.get('Account')).toEqual({ removed: ['CurrencyIsoCode'], hidden: ['Rating'] });
    expect(reader.asked).toEqual([
      "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account' AND QualifiedApiName IN ('Rating', 'CurrencyIsoCode')",
    ]);
    expect(requests).toBe(1);
  });

  it('asks a person account’s field under the account itself, where a target without person accounts lists none, and a compound part under its field', async () => {
    // The target holds the contact's field, and no person accounts: the
    // account's copy of it is not there, whatever the contact lists.
    const reader = definitionsReader({ Account: ['Site__c'], Contact: ['Region__c'] });

    const { gone } = await fieldsGoneOf(
      reader,
      new Map([['Account', ['Region__pc', 'PersonEmail', 'Site__Latitude__s']]]),
      { fromAnotherOrg: true },
    );

    expect(gone.get('Account')).toEqual({
      removed: ['PersonEmail', 'Region__pc'],
      hidden: ['Site__Latitude__s'],
    });
    expect(reader.asked).toEqual([
      "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account' AND QualifiedApiName IN ('Region__pc', 'PersonEmail', 'Site__c')",
    ]);
    expect(definitionOf('Account', 'Region__pc', true)).toEqual({
      entity: 'Account',
      name: 'Region__pc',
    });
    expect(definitionOf('Account', 'Rating', true)).toEqual({ entity: 'Account', name: 'Rating' });
  });

  it('for any fields gone, asks every field a statement may quote, and names each once', async () => {
    const fieldArb = fc.constantFrom(
      'Rating',
      'BillingCity',
      'PersonEmail',
      'Due__c',
      'Region__pc',
      'Site__Latitude__s',
    );
    const caseArb = fc.record({
      missing: fc.dictionary(
        fc.constantFrom('Account', 'Contact'),
        fc.uniqueArray(fieldArb, { minLength: 1, maxLength: 6 }),
      ),
      defined: fc.dictionary(
        fc.constantFrom('Account', 'Contact'),
        fc.subarray(['Rating', 'BillingCity', 'PersonEmail', 'Due__c', 'Region__pc', 'Site__c']),
      ),
    });
    await fc.assert(
      fc.asyncProperty(caseArb, async (drawn) => {
        const reader = definitionsReader(drawn.defined);
        const missing = new Map(Object.entries(drawn.missing));

        const { gone, requests } = await fieldsGoneOf(reader, missing, { fromAnotherOrg: true });

        for (const [objectApiName, fields] of missing) {
          const told = gone.get(objectApiName);
          expect(told?.uncertain).toBeUndefined();
          const listed = new Set(
            (drawn.defined[objectApiName] ?? []).map((name) => name.toLowerCase()),
          );
          for (const field of fields) {
            const asked = definitionOf(objectApiName, field, true);
            expect(asked?.entity).toBe(objectApiName);
            const hidden = listed.has((asked?.name ?? '').toLowerCase());
            expect(hidden ? told?.hidden : told?.removed).toContain(field);
          }
        }
        expect(requests).toBe(missing.size);
      }),
      { numRuns: 200 },
    );
  });
});
