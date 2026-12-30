import { describe, expect, it } from 'vitest';
import type { CheckpointReplayClassification, OrgFieldClassification } from '@sandforge/shared';

import type { ToolingPage, ToolingRead } from '../../../core/precheck/fieldDefinitions.js';
import type { ObjectClassification } from '../../../core/precheck/readOrgClassification.js';
import {
  classificationAskedOfTarget,
  classificationCalls,
  classificationSummaryOf,
  readCheckpointClassification,
  replayClassificationOf,
  takeReadsClassification,
} from './replayClassification.js';

/*
 * The org's classification a replay masks by: read at the take of an org
 * that may hold real data and kept in the annex, read in the other org for
 * what the take kept none of, or neither and said.
 */

const GDPR: OrgFieldClassification = { complianceGroups: ['GDPR'], classification: 'PII' };
const PCI: OrgFieldClassification = {
  complianceGroups: ['PCI'],
  sensitivityLevel: 'Restricted',
  classification: 'PCI',
};

/** A Tooling read of `FieldDefinition` that answers each object's rows, or refuses the objects named. */
function toolingOf(
  rows: Record<
    string,
    Array<{ QualifiedApiName: string; ComplianceGroup?: string; SecurityClassification?: string }>
  >,
  refused: readonly string[] = [],
): ToolingRead & { statements: string[] } {
  const statements: string[] = [];
  return {
    statements,
    query: async (soql: string): Promise<ToolingPage> => {
      statements.push(soql);
      const asked = [...soql.matchAll(/'([A-Za-z0-9_]+)'/g)].map((match) => match[1]);
      if (asked.some((name) => refused.includes(name))) {
        throw new Error('insufficient access rights on object id');
      }
      return {
        done: true,
        records: asked.flatMap((name) =>
          (rows[name] ?? []).map((row) => ({
            EntityDefinition: { QualifiedApiName: name },
            IsFieldHistoryTracked: false,
            ...row,
          })),
        ),
      };
    },
  };
}

describe('the classification a take keeps', () => {
  it('is read of an org that may hold real data alone', () => {
    expect(takeReadsClassification({ tier: 'sandbox', dataStorageMaxMB: 5120 })).toBe(true);
    expect(takeReadsClassification({ tier: 'sandbox', staging: true, dataStorageMaxMB: 200 })).toBe(
      true,
    );
    // A sandbox that does not say which goes masked or declared: its take reads it too.
    expect(takeReadsClassification({ tier: 'sandbox' })).toBe(true);
    expect(takeReadsClassification({ tier: 'sandbox', dataStorageMaxMB: 1024 })).toBe(false);
    expect(takeReadsClassification({ tier: 'scratch', dataStorageMaxMB: 5120 })).toBe(false);
    expect(takeReadsClassification({ tier: 'developer' })).toBe(false);
  });

  it('keeps the fields the checkpoint holds that the org classifies, and an object refused with the org’s words', async () => {
    const read = toolingOf(
      {
        Contact: [
          { QualifiedApiName: 'Badge_Number__c', ComplianceGroup: 'GDPR' },
          {
            QualifiedApiName: 'Card__c',
            ComplianceGroup: 'PCI',
            SecurityClassification: 'Restricted',
          },
          // Classified, but not held by the checkpoint: never named.
          { QualifiedApiName: 'Hidden__c', ComplianceGroup: 'GDPR' },
          { QualifiedApiName: 'Department', SecurityClassification: 'Public' },
        ],
        Account: [{ QualifiedApiName: 'Name' }],
      },
      ['Case'],
    );

    const { classification, requests } = await readCheckpointClassification(read, [
      { objectApiName: 'Contact', fields: ['Id', 'Badge_Number__c', 'card__c', 'Department'] },
      { objectApiName: 'Account', fields: ['Id', 'Name'] },
      { objectApiName: 'Case', fields: ['Id', 'Subject'] },
    ]);

    expect(classification).toEqual({
      objects: [
        { objectApiName: 'Contact', fields: { Badge_Number__c: GDPR, card__c: PCI } },
        { objectApiName: 'Account', fields: {} },
      ],
      refused: [{ objectApiName: 'Case', message: 'insufficient access rights on object id' }],
    });
    // The statement of three is refused whole, then each object is read alone.
    expect(requests).toBe(read.statements.length);
  });

  it('clips a long refusal to the length the annex keeps, so the take is not lost when it is written', async () => {
    // A refusal quotes the statement it is of: thousands of characters.
    const long = `MALFORMED_QUERY: SELECT ${'QualifiedApiName, '.repeat(400)}`;
    const refusalOf = async (said: string): Promise<string> => {
      const read: ToolingRead = {
        query: async () => {
          throw new Error(said);
        },
      };
      const { classification } = await readCheckpointClassification(read, [
        { objectApiName: 'Contact', fields: ['Id', 'Email'] },
      ]);
      expect(classification.refused).toHaveLength(1);
      return classification.refused[0].message;
    };

    const message = await refusalOf(long);
    expect(message.length).toBeLessThanOrEqual(500);
    expect(message.startsWith('MALFORMED_QUERY: SELECT QualifiedApiName, ')).toBe(true);
    expect(message.endsWith('…')).toBe(true);
    // A web page in the place of an answer is not kept at all.
    expect(
      await refusalOf(`ERROR_HTTP_502: <html>${'<p>Bad gateway</p>'.repeat(400)}</html>`),
    ).toBe('ERROR_HTTP_502: [a web page]');
  });

  it('counts a statement for ten objects, and Contact behind person accounts, before the take', () => {
    const eleven = Array.from({ length: 11 }, (_, at) => `Obj${at}__c`);
    expect(classificationCalls(eleven, false)).toBe(2);
    expect(classificationCalls(['Account'], true)).toBe(2);
    expect(classificationCalls(['Account', 'Contact'], true)).toBe(1);
    expect(classificationCalls(['Account'], false)).toBe(1);
    expect(classificationCalls([], true)).toBe(0);
  });
});

describe('the classification a replay masks by', () => {
  const kept: CheckpointReplayClassification = {
    objects: [
      { objectApiName: 'Contact', fields: { Badge_Number__c: GDPR } },
      { objectApiName: 'Account', fields: {} },
    ],
    refused: [{ objectApiName: 'Case', message: 'insufficient access rights on object id' }],
  };

  it('asks the other org for the objects the take kept none of', () => {
    expect(classificationAskedOfTarget(kept, ['Account', 'contact', 'Case', 'Lead'])).toEqual([
      'Case',
      'Lead',
    ]);
    expect(classificationAskedOfTarget(undefined, ['Account'])).toEqual(['Account']);
  });

  it('reads the take’s, then the other org’s, then names an object masked by the detector alone and why', () => {
    const target = new Map<string, ObjectClassification>([
      ['Lead', { fields: new Map([['card__c', { name: 'Card__c', classification: PCI }]]) }],
      ['Case', { fields: new Map(), refused: 'The org connection cannot read the Tooling API.' }],
    ]);

    const read = replayClassificationOf(
      ['Contact', 'Account', 'Lead', 'Case', 'Task'],
      kept,
      target,
    );

    expect(read.get('Contact')).toEqual({
      from: 'checkpoint',
      fields: new Map([['badge_number__c', GDPR]]),
    });
    expect(read.get('Account')?.from).toBe('checkpoint');
    expect(read.get('Lead')).toEqual({ from: 'target', fields: new Map([['card__c', PCI]]) });
    expect(read.get('Case')).toEqual({
      from: 'none',
      fields: new Map(),
      reason: 'The org connection cannot read the Tooling API.',
    });
    expect(read.get('Task')?.from).toBe('none');
    expect(classificationSummaryOf(read)).toEqual({
      checkpoint: ['Account', 'Contact'],
      target: ['Lead'],
      detectorOnly: [
        { object: 'Case', reason: 'The org connection cannot read the Tooling API.' },
        {
          object: 'Task',
          reason: 'the checkpoint keeps no classification of it, and the other org was not asked',
        },
      ],
    });
  });

  it('keeps the fields the other org says it classifies of an object it refused the rest of', () => {
    const fields = new Map([['card__c', { name: 'Card__c', classification: PCI }]]);
    const read = replayClassificationOf(
      ['Account'],
      undefined,
      new Map([['Account', { fields, refused: 'REQUEST_LIMIT_EXCEEDED' }]]),
    );
    expect(read.get('Account')).toEqual({
      from: 'none',
      fields: new Map([['card__c', PCI]]),
      reason: 'REQUEST_LIMIT_EXCEEDED',
    });
  });

  it('gives the take’s refusal when the other org was not asked', () => {
    const read = replayClassificationOf(['Case'], kept, undefined);
    expect(read.get('Case')?.reason).toBe('insufficient access rights on object id');
  });
});
