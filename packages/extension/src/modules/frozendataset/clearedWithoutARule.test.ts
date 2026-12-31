import { describe, expect, it } from 'vitest';
import { FrozenDatasetAnonymizer } from './FrozenDatasetAnonymizer.js';
import { DeterministicPseudonymizer } from './DeterministicPseudonymizer.js';
import { clearedCoverage, clearedWithoutARule } from './clearedWithoutARule.js';
import { parsePseudonymRules, type PseudonymRulesFile, type RuleSchemaField } from './rulesFile.js';
import type { ExtractedDataset } from './types.js';

const SENDER = 'jane.doe@customer.example';

/** An extraction of one object, a record per row. */
function rowsOf(objectApiName: string, ...rows: Array<Record<string, unknown>>): ExtractedDataset {
  return {
    asOf: '2026-12-01T00:00:00Z',
    recordTypeMap: [],
    unboundedObjects: [],
    fileFields: {},
    objects: [
      {
        objectApiName,
        records: rows.map((fields, at) => ({
          sourceId: `source-${at}`,
          referenceId: `${objectApiName}Ref${at}`,
          fields,
        })),
      },
    ],
  };
}

function clearedOf(
  extracted: ExtractedDataset,
  rules: PseudonymRulesFile,
  schema: ReadonlyMap<string, readonly RuleSchemaField[]> = new Map(),
) {
  const frozen = new FrozenDatasetAnonymizer().anonymize({
    extracted,
    rules,
    pseudonymizer: new DeterministicPseudonymizer('a-salt-of-the-test'),
    datasetVersion: '1.0.0',
  });
  return clearedWithoutARule(extracted, frozen, rules, schema);
}

const rulesOf = (rules: Record<string, unknown>): PseudonymRulesFile =>
  parsePseudonymRules({ rulesVersion: '1.0.0', rules });

describe('clearedWithoutARule', () => {
  it('names the sender of each email once its rule is taken out, with how many it emptied', () => {
    const emails = rowsOf(
      'EmailMessage',
      ...Array.from({ length: 5 }, () => ({
        FromAddress: SENDER,
        ValidatedFromAddress: SENDER,
        MessageDate: '2026-12-01T10:00:00.000Z',
      })),
    );
    const from = { 'EmailMessage.FromAddress': { generator: 'email' } };
    expect(clearedOf(emails, rulesOf(from))).toEqual([
      { field: 'EmailMessage.ValidatedFromAddress', values: 5 },
      { field: 'EmailMessage.MessageDate', values: 5 },
    ]);
    // Under its rule, it holds the pseudonym of the sender.
    expect(
      clearedOf(
        emails,
        rulesOf({
          ...from,
          'EmailMessage.ValidatedFromAddress': { generator: 'email' },
          'EmailMessage.MessageDate': { generator: 'clear' },
        }),
      ),
    ).toEqual([]);
  });

  it('counts the values alone: no field empty in the source, no box left unticked, no id', () => {
    const cases = rowsOf(
      'Case',
      { Subject: 'Broken lamp', IsEscalated: false, Reason: null, OwnerId: '005000000000001AAA' },
      { Subject: '', IsEscalated: true, Reason: '', OwnerId: '005000000000001AAA' },
    );
    expect(clearedOf(cases, rulesOf({}))).toEqual([
      { field: 'Case.IsEscalated', values: 1 },
      { field: 'Case.Subject', values: 1 },
    ]);
  });

  it('leaves to their own lines a field kept but for some values, and a keep nobody approved', () => {
    const accounts = rowsOf('Account', { Level__c: 'Jane Doe', AnnualRevenue: 1200 });
    const rules: PseudonymRulesFile = {
      ...rulesOf({ 'Account.AnnualRevenue': { generator: 'clear', proposed: 'keep' } }),
      keptBySchema: new Map([['Account.Level__c', new Set(['gold'])]]),
    };
    expect(clearedOf(accounts, rules)).toEqual([]);
  });

  it('says nothing of an object the dataset does not hold', () => {
    const extracted = rowsOf('Document', { Name: 'Contract' });
    expect(clearedWithoutARule(extracted, { objects: [] }, rulesOf({}), new Map())).toEqual([]);
    expect(clearedCoverage(extracted, { objects: [] }, rulesOf({}), new Map())).toEqual({});
  });

  it('says beside them the texts the dataset holds without their end', () => {
    const extracted = rowsOf('Case', { Subject: 'Lamp' });
    const textsCut = [{ field: 'Case.Subject', values: 1 }];
    expect(clearedCoverage(extracted, { objects: [], textsCut }, rulesOf({}), new Map())).toEqual({
      textsCut,
    });
  });

  it('leaves out what no insert can set: every record has an hour it was created at', () => {
    const cases = rowsOf('Case', { CreatedDate: '2026-12-01T10:00:00.000Z', Reason: 'Lamp' });
    const schema = new Map([
      [
        'Case',
        [
          { name: 'CreatedDate', type: 'datetime', createable: false },
          { name: 'Reason', type: 'picklist' },
        ],
      ],
    ]);
    expect(clearedOf(cases, rulesOf({}), schema)).toEqual([{ field: 'Case.Reason', values: 1 }]);
  });
});
