import { describe, expect, it } from 'vitest';

import type { DefinitionsPage } from '../../core/metadata/fieldDefinitions.js';
import {
  FieldsNotWritten,
  definitionsOfOrg,
  rowsSentIn,
  type FieldsOfTheWrite,
} from './fieldsNotWritten.js';

/**
 * A target's Tooling API that answers `FieldDefinition` alone: per object,
 * the fields it defines. Each statement is kept, as asked.
 */
function targetDefinitions(defined: Record<string, readonly string[]>): {
  tooling: (soql: string) => Promise<DefinitionsPage>;
  asked: string[];
} {
  const asked: string[] = [];
  return {
    asked,
    tooling: async (soql) => {
      asked.push(soql);
      const of =
        /EntityDefinition\.QualifiedApiName = '(\w+)' AND QualifiedApiName IN \((.*)\)$/.exec(soql);
      if (!of) throw new Error(`Not a FieldDefinition statement: ${soql}`);
      const names = of[2].split(', ').map((quoted) => quoted.slice(1, -1));
      const fields = new Set((defined[of[1]] ?? []).map((name) => name.toLowerCase()));
      return {
        done: true,
        records: names
          .filter((name) => fields.has(name.toLowerCase()))
          .map((name) => ({ QualifiedApiName: name })),
      };
    },
  };
}

/**
 * The source lets the run write every field named; the target's describe
 * lists `described`, of which `creatable` it lets the user create.
 */
function write(
  source: readonly string[],
  creatable: readonly string[],
  described: readonly string[] = creatable,
  leftOut: readonly string[] = [],
): FieldsOfTheWrite {
  return {
    source: new Set(source),
    creatable: new Set(creatable),
    described: described.map((name) => ({ name })),
    leftOut: (field) => leftOut.includes(field),
  };
}

describe('FieldsNotWritten: the source’s fields the target takes no value of, and why', () => {
  it('names a field the target hides as hidden, one it does not define as absent, and one it lists read only as not creatable, each with the rows that carried a value', async () => {
    const tally = new FieldsNotWritten();
    const target = targetDefinitions({ Account: ['Region__c'] });

    tally.note(
      'Account',
      [
        { Name: 'A', Region__c: 'EMEA', Legacy__c: 'x', Score__c: 3 },
        { Name: 'B', Region__c: 'APAC', Legacy__c: null, Score__c: 0 },
      ],
      write(['Name', 'Region__c', 'Legacy__c', 'Score__c'], ['Name'], ['Name', 'Score__c']),
    );
    await tally.classify(target);

    expect(tally.list()).toEqual([
      { objectApiName: 'Account', field: 'Legacy__c', reason: 'absent', rows: 1 },
      { objectApiName: 'Account', field: 'Region__c', reason: 'hidden', rows: 2 },
      { objectApiName: 'Account', field: 'Score__c', reason: 'not-creatable', rows: 2 },
    ]);
    // The read-only one is the describe's to say: only the two it leaves out are asked.
    expect(target.asked).toEqual([
      "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account' AND QualifiedApiName IN ('Region__c', 'Legacy__c')",
    ]);
  });

  it('names no field that no row carried a value of, none the target creates, and none the user left out or renamed', async () => {
    const tally = new FieldsNotWritten();
    const target = targetDefinitions({});

    tally.note(
      'Contact',
      [{ LastName: 'Example', Empty__c: '', Gone__c: null, Excluded__c: 'x', Renamed__c: 'y' }],
      write(
        ['LastName', 'Empty__c', 'Gone__c', 'Excluded__c', 'Renamed__c'],
        ['LastName'],
        [],
        ['Excluded__c', 'Renamed__c'],
      ),
    );
    await tally.classify(target);

    expect(tally.list()).toEqual([]);
    expect(target.asked).toEqual([]);
    expect(tally.summary()).toEqual({});
  });

  it('adds up the rows of every page of an object, and asks about each field once a run, whatever the pages', async () => {
    const tally = new FieldsNotWritten();
    const target = targetDefinitions({ Case: ['Tier__c'] });
    const fields = write(['Subject', 'Tier__c'], ['Subject'], ['Subject']);

    tally.note('Case', [{ Subject: 'a', Tier__c: 'Gold' }], fields);
    await tally.classify(target);
    tally.note('Case', [{ Subject: 'b', Tier__c: 'Gold' }, { Subject: 'c' }], fields);
    await tally.classify(target);

    expect(tally.list()).toEqual([
      { objectApiName: 'Case', field: 'Tier__c', reason: 'hidden', rows: 2 },
    ]);
    expect(target.asked).toHaveLength(1);
  });

  it('asks ahead about the rows the gate is shown, names none of them, and reads nothing more for the rows then written', async () => {
    const tally = new FieldsNotWritten();
    const target = targetDefinitions({ Account: ['Region__c'] });
    const fields = write(['Name', 'Region__c', 'Legacy__c'], ['Name'], ['Name']);

    tally.ahead('Account', [{ Name: 'A', Region__c: 'EMEA', Legacy__c: 'x' }], fields);
    await tally.classify(target);
    expect(target.asked).toHaveLength(1);
    expect(tally.list()).toEqual([]);

    // Written, the row that carried the absent field was held back.
    tally.note('Account', [{ Name: 'B', Region__c: 'APAC' }], fields);
    await tally.classify(target);

    expect(target.asked).toHaveLength(1);
    expect(tally.list()).toEqual([
      { objectApiName: 'Account', field: 'Region__c', reason: 'hidden', rows: 1 },
    ]);
  });

  it('asks about a standard field too, which a target without the feature that gives it does not have, and leaves unclassified a person account’s field it does not list', async () => {
    const tally = new FieldsNotWritten();
    // A target of one currency, whose contact holds the field the source's
    // person accounts carry: whether its account would list it is not probed.
    const target = targetDefinitions({ Account: ['Rating'], Contact: ['Region__c'] });

    tally.note(
      'Account',
      [{ IsPersonAccount: true, CurrencyIsoCode: 'EUR', Rating: 'Hot', Region__pc: 'EMEA' }],
      write(['Name', 'CurrencyIsoCode', 'Rating', 'Region__pc'], ['Name'], ['Name']),
    );
    await tally.classify(target);

    expect(tally.list().map(({ field, reason }) => [field, reason])).toEqual([
      ['CurrencyIsoCode', 'absent'],
      ['Rating', 'hidden'],
      ['Region__pc', 'unclassified'],
    ]);
  });

  it('names the parts of an address field-level security hides as hidden, by the address FieldDefinition lists, and leaves unclassified a part missing beside parts the target shows', async () => {
    const tally = new FieldsNotWritten();
    // As probed: FieldDefinition lists an address, never its parts.
    const target = targetDefinitions({ Account: ['BillingAddress', 'ShippingAddress'] });
    const source = ['Name', 'BillingStreet', 'BillingCity', 'ShippingStreet', 'ShippingStateCode'];

    tally.note(
      'Account',
      [
        {
          Name: 'A',
          BillingStreet: '1 Main St',
          BillingCity: 'Lyon',
          ShippingStreet: '2 Side St',
          ShippingStateCode: 'CA',
        },
      ],
      // The billing address hidden whole; the shipping one shown, but for
      // its state code: a target without state and country picklists, or a
      // part hidden on its own, the describe does not say which.
      write(source, ['Name', 'ShippingStreet'], ['Name', 'ShippingStreet', 'ShippingAddress']),
    );
    await tally.classify(target);

    expect(tally.list().map(({ field, reason }) => [field, reason])).toEqual([
      ['BillingCity', 'hidden'],
      ['BillingStreet', 'hidden'],
      ['ShippingStateCode', 'unclassified'],
    ]);
    expect(target.asked).toEqual([
      "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account' AND QualifiedApiName IN ('BillingAddress', 'ShippingAddress')",
    ]);
  });

  it('names none of a person account’s fields of a row the target takes as a business account, whose write leaves them out for its kind', async () => {
    const tally = new FieldsNotWritten();
    const target = targetDefinitions({ Account: [] });
    const asBusiness = { Name: 'Ada Example', IsPersonAccount: true, PersonEmail: 'a@x.invalid' };
    const asPerson = { IsPersonAccount: true, PersonEmail: 'b@x.invalid', Region__pc: 'EMEA' };

    tally.note('Account', [asBusiness, asPerson], {
      ...write(['Name', 'PersonEmail', 'Region__pc'], ['Name'], ['Name']),
      asBusiness: new Set([asBusiness]),
    });
    await tally.classify(target);

    expect(tally.list().map(({ field, rows }) => [field, rows])).toEqual([
      ['PersonEmail', 1],
      ['Region__pc', 1],
    ]);
  });

  it('counts the rows handed to the writer, round after round', () => {
    const first = { Id: 'a' };
    const second = { Id: 'b' };

    expect(
      rowsSentIn([{ cleaned: [{ source: first }] }, { cleaned: [{ source: second }] }]),
    ).toEqual([first, second]);
    expect(rowsSentIn([])).toEqual([]);
  });

  it('leaves a field unclassified, with the org’s answer, when the target refuses the read, and never throws for it', async () => {
    const tally = new FieldsNotWritten();
    tally.note('Account', [{ Region__c: 'EMEA' }], write(['Region__c'], [], []));

    await tally.classify({
      tooling: () => Promise.reject(new Error('INVALID_TYPE: sObject type FieldDefinition')),
    });

    expect(tally.list()).toEqual([
      {
        objectApiName: 'Account',
        field: 'Region__c',
        reason: 'unclassified',
        rows: 1,
        unclassifiedBecause: 'INVALID_TYPE: sObject type FieldDefinition',
      },
    ]);
  });

  it('leaves a field unclassified, with no answer, when the run has no read of the target’s Tooling API or ended before it', async () => {
    const tally = new FieldsNotWritten();
    tally.note('Account', [{ Region__c: 'EMEA' }], write(['Region__c'], [], []));
    expect(tally.list()).toEqual([
      { objectApiName: 'Account', field: 'Region__c', reason: 'unclassified', rows: 1 },
    ]);

    await tally.classify(undefined);

    expect(tally.summary()).toEqual({
      fieldsNotWritten: [
        { objectApiName: 'Account', field: 'Region__c', reason: 'unclassified', rows: 1 },
      ],
    });
  });

  it('asks before the gate about the objects it is shown, but one the run did not read, one whose target describe failed, and the fields the user left out or renamed', async () => {
    const tally = new FieldsNotWritten();
    const target = targetDefinitions({ Account: ['Region__c'] });
    const row = { Name: 'A', Region__c: 'EMEA', Legacy__c: 'x', Tier__c: 'Gold', Old__c: 'y' };

    await tally.beforeTheGate(
      [
        { objectApiName: 'Account', rows: [row] },
        { objectApiName: 'Contact', rows: [{ Region__c: 'EMEA' }] },
        { objectApiName: 'Case', rows: [{ Region__c: 'EMEA' }] },
        { objectApiName: 'Lead', rows: [] },
      ],
      {
        sourceOf: (name) =>
          name === 'Contact' ? undefined : new Set(['Name', ...Object.keys(row)]),
        targetOf: (name) =>
          Promise.resolve(
            name === 'Case'
              ? { ok: false as const, error: new Error('NOT_FOUND') }
              : { ok: true as const, sets: { creatable: new Set(['Name']), fields: [] } },
          ),
        choices: {
          fieldExclusions: { Account: ['Tier__c'] },
          fieldMappings: { Account: { Old__c: 'New__c' } },
        },
      },
      target,
    );

    expect(target.asked).toEqual([
      "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account' AND QualifiedApiName IN ('Region__c', 'Legacy__c')",
    ]);
    expect(tally.list()).toEqual([]);
  });

  it('reads the target’s Tooling API through the run’s query of it, one page a statement', async () => {
    const sent: Array<[string, string]> = [];
    const reader = definitionsOfOrg(async (orgId, soql) => {
      sent.push([orgId, soql]);
      return [{ QualifiedApiName: 'Region__c' }];
    }, 'tgt');

    expect(await reader?.tooling('SELECT 1')).toEqual({
      done: true,
      records: [{ QualifiedApiName: 'Region__c' }],
    });
    expect(sent).toEqual([['tgt', 'SELECT 1']]);
    expect(definitionsOfOrg(undefined, 'tgt')).toBeUndefined();
  });
});
