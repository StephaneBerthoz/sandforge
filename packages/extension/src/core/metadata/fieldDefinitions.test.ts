import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';

import {
  definitionOf,
  fieldsGoneOf,
  standardAddressOf,
  uncertainTogether,
  type DefinitionStatement,
  type DefinitionsPage,
} from './fieldDefinitions.js';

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
    // A part of a contact's own address, as its person account lists it.
    expect(definitionOf('Account', 'pkg__Home__Street__ps')).toEqual({
      entity: 'Contact',
      name: 'pkg__Home__c',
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
      uncertain: [
        {
          fields: ['Score__c'],
          reason: 'INSUFFICIENT_ACCESS: insufficient access rights on cross-reference id',
        },
      ],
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
      uncertain: [{ fields: ['Due__c'], reason: 'gone away' }],
    });
  });

  it('leaves uncertain the fields of an answer that says more pages follow, rather than take the first for all', async () => {
    const reader = {
      tooling: (): Promise<DefinitionsPage> =>
        Promise.resolve({ done: false, records: [{ QualifiedApiName: 'Due__c' }] }),
    };

    const { gone } = await fieldsGoneOf(reader, new Map([['Account', ['Due__c', 'Tier__c']]]));

    expect(gone.get('Account')?.uncertain).toEqual([
      {
        fields: ['Due__c', 'Tier__c'],
        reason: 'FieldDefinition answered more than one page',
      },
    ]);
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
      fc.property(caseArb, async (drawn) => {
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
            ...(told?.uncertain ?? []).flatMap(({ fields }) => fields),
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

/**
 * The source's fields, as a clone's run holds them: an account with its
 * billing address, a lead with its own, and a location none of whose parts
 * an address has.
 */
const SOURCE_FIELDS: Record<string, ReadonlySet<string>> = {
  Account: new Set([
    'Name',
    'Rating',
    'CurrencyIsoCode',
    'BillingStreet',
    'BillingCity',
    'BillingStateCode',
    'BillingLatitude',
    'LastKnownLatitude',
    'PersonEmail',
    'Region__pc',
    'Due__c',
  ]),
  Lead: new Set(['LastName', 'Street', 'City', 'Latitude']),
  Task: new Set(['Subject', 'Due__c']),
};

/** Asked of another org's describe, with the source's fields above. */
const ACROSS = {
  fromAnotherOrg: { sourceFieldsOf: (objectApiName: string) => SOURCE_FIELDS[objectApiName] },
};

describe('fieldsGoneOf from another org’s describe: what a clone’s target does not show of the source’s fields', () => {
  it('asks a standard field too, under its own object: one the target lists is hidden, one it does not is not there', async () => {
    const reader = definitionsReader({ Account: ['Rating'] });

    const { gone, requests } = await fieldsGoneOf(
      reader,
      new Map([['Account', ['Rating', 'CurrencyIsoCode']]]),
      ACROSS,
    );

    expect(gone.get('Account')).toEqual({ removed: ['CurrencyIsoCode'], hidden: ['Rating'] });
    expect(reader.asked).toEqual([
      "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account' AND QualifiedApiName IN ('Rating', 'CurrencyIsoCode')",
    ]);
    expect(requests).toBe(1);
  });

  it('asks a part of a standard address under its address, which FieldDefinition lists where it never lists the part, once for all its parts', async () => {
    // As probed: no BillingCity on either org, a field every account has.
    const reader = definitionsReader({ Account: ['BillingAddress'], Lead: [] });

    const { gone } = await fieldsGoneOf(
      reader,
      new Map([
        ['Account', ['BillingCity', 'BillingStateCode', 'BillingLatitude']],
        ['Lead', ['City', 'Latitude']],
      ]),
      ACROSS,
    );

    expect(gone.get('Account')).toEqual({
      removed: [],
      hidden: ['BillingCity', 'BillingLatitude', 'BillingStateCode'],
    });
    // A lead's address is its `Address`, which this target does not list.
    expect(gone.get('Lead')).toEqual({ removed: ['City', 'Latitude'], hidden: [] });
    expect(reader.asked).toEqual([
      "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account' AND QualifiedApiName IN ('BillingAddress')",
      "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Lead' AND QualifiedApiName IN ('Address')",
    ]);
  });

  it('leaves untold, and asks nothing of, a part of a standard compound field whose compound the source does not show, and a name no statement may quote', async () => {
    const reader = definitionsReader({ Account: ['LastKnownAddress'] });

    const { gone, requests } = await fieldsGoneOf(
      reader,
      new Map([['Account', ['LastKnownLatitude', 'Odd-Name']]]),
      ACROSS,
    );

    expect(gone.get('Account')).toEqual({
      removed: [],
      hidden: [],
      untold: ['LastKnownLatitude', 'Odd-Name'],
    });
    expect(requests).toBe(0);
  });

  it('asks a person account’s field under the account and an activity’s custom field under its task: listed, each is hidden; not listed, untold until probed, never absent', async () => {
    const reader = definitionsReader({ Account: ['PersonEmail'], Task: [] });

    const { gone } = await fieldsGoneOf(
      reader,
      new Map([
        ['Account', ['PersonEmail', 'Region__pc', 'Home__City__ps', 'Due__c']],
        ['Task', ['Due__c']],
      ]),
      ACROSS,
    );

    expect(gone.get('Account')).toEqual({
      removed: ['Due__c'],
      hidden: ['PersonEmail'],
      untold: ['Home__City__ps', 'Region__pc'],
    });
    expect(gone.get('Task')).toEqual({ removed: [], hidden: [], untold: ['Due__c'] });
    expect(reader.asked).toEqual([
      "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account' AND QualifiedApiName IN ('PersonEmail', 'Region__pc', 'Home__City__ps', 'Due__c')",
      "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Task' AND QualifiedApiName IN ('Due__c')",
    ]);
  });

  it('tells which standard address a field is a part of, by the parts the source holds beside it', () => {
    const account = SOURCE_FIELDS.Account;
    expect(standardAddressOf('BillingCity', account)).toBe('BillingAddress');
    expect(standardAddressOf('BillingStateCode', account)).toBe('BillingAddress');
    expect(standardAddressOf('BillingLatitude', account)).toBe('BillingAddress');
    expect(standardAddressOf('City', SOURCE_FIELDS.Lead)).toBe('Address');
    expect(standardAddressOf('LastKnownLatitude', account)).toBeNull();
    expect(standardAddressOf('Rating', account)).toBeUndefined();
    expect(standardAddressOf('Site__City__s', account)).toBeUndefined();
  });

  it('for any fields gone, never says absent what FieldDefinition cannot tell: a part of an address goes by its address, and each field is named once', async () => {
    // FieldDefinition as probed: it may list an address, never its parts.
    const fieldArb = fc.constantFrom(
      'Rating',
      'CurrencyIsoCode',
      'BillingCity',
      'BillingLatitude',
      'LastKnownLatitude',
      'PersonEmail',
      'Region__pc',
      'Due__c',
    );
    const caseArb = fc.record({
      missing: fc.uniqueArray(fieldArb, { minLength: 1, maxLength: 8 }),
      defined: fc.subarray([
        'Rating',
        'CurrencyIsoCode',
        'BillingAddress',
        'PersonEmail',
        'Region__pc',
        'Due__c',
      ]),
    });
    await fc.assert(
      fc.property(caseArb, async (drawn) => {
        const reader = definitionsReader({ Account: drawn.defined });

        const { gone } = await fieldsGoneOf(reader, new Map([['Account', drawn.missing]]), ACROSS);

        const told = gone.get('Account');
        const named = [...(told?.removed ?? []), ...(told?.hidden ?? []), ...(told?.untold ?? [])];
        expect(named.sort()).toEqual([...drawn.missing].sort());
        expect(told?.uncertain).toBeUndefined();
        const defined = new Set(drawn.defined);
        for (const field of told?.removed ?? []) {
          // Said absent only when the name asked is one the org would list.
          const asked = standardAddressOf(field, SOURCE_FIELDS.Account) ?? field;
          expect(defined.has(asked)).toBe(false);
          expect(['Region__pc', 'LastKnownLatitude']).not.toContain(field);
        }
        for (const field of told?.hidden ?? []) {
          expect(defined.has(standardAddressOf(field, SOURCE_FIELDS.Account) ?? field)).toBe(true);
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe('fieldsGoneOf through a reader that sends the statements together', () => {
  /**
   * The org of `definitionsReader`, read through `readAll`: every statement
   * handed over at once, each answered or refused through its own callbacks,
   * those of an object in `unanswered` neither. Each hand-over is kept.
   */
  function togetherReader(
    defined: Record<string, readonly string[]>,
    refused: Record<string, string> = {},
    unanswered: readonly string[] = [],
  ) {
    const one = definitionsReader(defined);
    const handed: string[][] = [];
    return {
      handed,
      tooling: (soql: string): Promise<DefinitionsPage> =>
        Promise.reject(new Error(`asked alone: ${soql}`)),
      readAll: async (statements: readonly DefinitionStatement[]): Promise<number> => {
        handed.push(statements.map(({ soql }) => soql));
        for (const statement of statements) {
          const entity = /EntityDefinition\.QualifiedApiName = '(\w+)'/.exec(statement.soql)?.[1];
          if (entity === undefined || unanswered.includes(entity)) continue;
          const reason = refused[entity];
          if (reason !== undefined) statement.refused(reason);
          else statement.take((await one.tooling(statement.soql)).records);
        }
        return 2;
      },
    };
  }

  it('hands the reader every statement of the read at once, none asked alone, and counts the requests it says it sent', async () => {
    // One statement an object, sent one after the other: a hundred objects
    // took a hundred requests in a row, and the comparison waiting on them
    // ran out of time whole.
    const reader = togetherReader({ Account: ['Region__c'], Contact: [] });

    const { gone, requests } = await fieldsGoneOf(
      reader,
      new Map([
        ['Account', ['Region__c', 'Rating']],
        ['Contact', ['Score__c']],
      ]),
      ACROSS,
    );

    expect(reader.handed).toHaveLength(1);
    expect(reader.handed[0]).toHaveLength(2);
    expect(gone.get('Account')).toEqual({ removed: ['Rating'], hidden: ['Region__c'] });
    expect(gone.get('Contact')).toEqual({ removed: ['Score__c'], hidden: [] });
    expect(requests).toBe(2);
  });

  it('leaves uncertain, with why, the fields of a statement the reader refused or never answered, and never says them absent', async () => {
    const reader = togetherReader(
      { Account: [], Contact: [], Case: [] },
      { Contact: 'not read within 40 s' },
      ['Case'],
    );

    const { gone } = await fieldsGoneOf(
      reader,
      new Map([
        ['Account', ['Due__c']],
        ['Contact', ['Score__c']],
        ['Case', ['Tier__c']],
      ]),
      ACROSS,
    );

    expect(gone.get('Account')).toEqual({ removed: ['Due__c'], hidden: [] });
    expect(gone.get('Contact')).toEqual({
      removed: [],
      hidden: [],
      uncertain: [{ fields: ['Score__c'], reason: 'not read within 40 s' }],
    });
    // SandForge's own reason, by its code: the page says it in its language.
    expect(gone.get('Case')).toEqual({
      removed: [],
      hidden: [],
      uncertain: [
        {
          fields: ['Tier__c'],
          reason: 'FieldDefinition gave no answer to its statement',
          unread: { code: 'UNANSWERED' },
        },
      ],
    });
  });

  it('gives each uncertain field of an object its own reason, with its code when it is SandForge’s own', async () => {
    // A reason of SandForge — the read stopped, past its requests or its time
    // — went to the page in English, inside a sentence in its language.
    const late = { code: 'NOT_READ_WITHIN', limit: 40 } as const;
    const reader = {
      tooling: (): Promise<DefinitionsPage> => Promise.reject(new Error('asked alone')),
      readAll: (statements: readonly DefinitionStatement[]): Promise<number> => {
        for (const statement of statements) {
          if (statement.soql.includes("= 'Contact'"))
            statement.refused('not read within 40 s', late);
          else if (statement.soql.includes("IN ('F199__c')")) {
            statement.refused('not read within 40 s', late);
          } else statement.refused('INSUFFICIENT_ACCESS: View Setup');
        }
        return Promise.resolve(1);
      },
    };
    // Past two hundred names an object, its fields go in two statements.
    const many = Array.from({ length: 200 }, (_, n) => `F${n}__c`);

    const { gone } = await fieldsGoneOf(
      reader,
      new Map([
        ['Contact', ['Score__c']],
        ['Account', ['Due__c', ...many]],
      ]),
      ACROSS,
    );

    expect(gone.get('Contact')?.uncertain).toEqual([
      { fields: ['Score__c'], reason: 'not read within 40 s', unread: late },
    ]);
    // Joined, both reasons were said of every field, and neither by its code.
    const account = gone.get('Account')?.uncertain ?? [];
    expect(account.map(({ reason, unread }) => ({ reason, unread }))).toEqual([
      { reason: 'INSUFFICIENT_ACCESS: View Setup', unread: undefined },
      { reason: 'not read within 40 s', unread: late },
    ]);
    expect(account[0]?.fields).toHaveLength(200);
    expect(account[1]?.fields).toEqual(['F199__c']);
    // The checkpoint's diff, which keeps one list, holds both.
    const together = uncertainTogether(account);
    expect(together.fields).toHaveLength(201);
    expect(together.reason).toBe('INSUFFICIENT_ACCESS: View Setup; not read within 40 s');
  });

  it('leaves uncertain, as the series path does, the fields of an answer that says more pages follow', async () => {
    // Its first page names Due__c alone: taken as the whole, Tier__c, defined
    // on the next page, was said absent, and Review said to deploy it.
    const reader = {
      tooling: (): Promise<DefinitionsPage> => Promise.reject(new Error('asked alone')),
      readAll: (statements: readonly DefinitionStatement[]): Promise<number> => {
        for (const statement of statements) statement.take([{ QualifiedApiName: 'Due__c' }], true);
        return Promise.resolve(1);
      },
    };

    const { gone } = await fieldsGoneOf(
      reader,
      new Map([['Account', ['Due__c', 'Tier__c']]]),
      ACROSS,
    );

    expect(gone.get('Account')).toEqual({
      removed: [],
      hidden: [],
      uncertain: [
        {
          fields: ['Due__c', 'Tier__c'],
          reason: 'FieldDefinition answered more than one page',
          unread: { code: 'MORE_PAGES' },
        },
      ],
    });
  });

  it('leaves uncertain the fields of an answer whose rows name no field, rather than say them absent', async () => {
    const reader = {
      tooling: (): Promise<DefinitionsPage> => Promise.reject(new Error('asked alone')),
      readAll: (statements: readonly DefinitionStatement[]): Promise<number> => {
        for (const statement of statements) statement.take([{ Name: 'Due__c' }]);
        return Promise.resolve(1);
      },
    };

    const { gone } = await fieldsGoneOf(reader, new Map([['Account', ['Due__c']]]), ACROSS);

    expect(gone.get('Account')).toEqual({
      removed: [],
      hidden: [],
      uncertain: [
        {
          fields: ['Due__c'],
          reason: 'FieldDefinition answered rows with no field name',
          unread: { code: 'UNNAMED_ROWS' },
        },
      ],
    });
  });
});
