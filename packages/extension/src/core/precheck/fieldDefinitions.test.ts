import { describe, expect, it } from 'vitest';

import {
  fieldDefinitionStatement,
  readFieldDefinitions,
  type ToolingPage,
  type ToolingRead,
} from './fieldDefinitions.js';

/** A Tooling reader that answers each statement from `pages`, by the object it names. */
function readerOf(
  pages: Record<string, ToolingPage | Error>,
  more?: ToolingPage,
): ToolingRead & {
  asked: string[];
} {
  const asked: string[] = [];
  return {
    asked,
    query(soql: string) {
      asked.push(soql);
      const object = /QualifiedApiName = '(\w+)'$/.exec(soql)?.[1] ?? '';
      const answer = pages[object];
      if (answer === undefined) return Promise.reject(new Error(`no page for ${object}`));
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
    ...(more === undefined ? {} : { more: () => Promise.resolve(more) }),
  };
}

describe('fieldDefinitionStatement', () => {
  it('asks every field of one object, with no disjunction the Tooling API would refuse', () => {
    const soql = fieldDefinitionStatement('Contact');
    expect(soql).toBe(
      'SELECT QualifiedApiName, ComplianceGroup, SecurityClassification, BusinessStatus, ' +
        "IsFieldHistoryTracked FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Contact'",
    );
    expect(soql).not.toMatch(/\bOR\b/);
  });

  it('refuses a name that is not an object API name rather than quote it', () => {
    expect(() => fieldDefinitionStatement("Contact' OR Name != '")).toThrow(/Invalid/);
  });
});

describe('readFieldDefinitions', () => {
  it('reads compliance groups, sensitivity, usage and history tracking by field', async () => {
    const reader = readerOf({
      Contact: {
        done: true,
        records: [
          {
            QualifiedApiName: 'Email',
            ComplianceGroup: 'GDPR;PII',
            SecurityClassification: 'Restricted',
            BusinessStatus: 'Active',
            IsFieldHistoryTracked: true,
          },
          {
            QualifiedApiName: 'Department',
            ComplianceGroup: null,
            SecurityClassification: null,
            BusinessStatus: null,
            IsFieldHistoryTracked: false,
          },
        ],
      },
    });

    const { objects, requests } = await readFieldDefinitions(reader, ['Contact']);

    expect(requests).toBe(1);
    const contact = objects.get('Contact');
    expect(contact?.refused).toBeUndefined();
    expect(contact?.fields.get('email')).toEqual({
      name: 'Email',
      complianceGroups: ['GDPR', 'PII'],
      securityClassification: 'Restricted',
      businessStatus: 'Active',
      historyTracked: true,
    });
    expect(contact?.fields.get('department')).toEqual({
      name: 'Department',
      complianceGroups: [],
      historyTracked: false,
    });
  });

  it('keeps an object whose read the org refused, with its answer, and reads the others', async () => {
    const reader = readerOf({
      Lead: new Error('INSUFFICIENT_ACCESS: View Setup is required'),
      Contact: {
        done: true,
        records: [{ QualifiedApiName: 'Phone', IsFieldHistoryTracked: true }],
      },
    });

    const { objects, requests } = await readFieldDefinitions(reader, ['Lead', 'Contact']);

    expect(requests).toBe(2);
    expect(objects.get('Lead')).toEqual({
      fields: new Map(),
      refused: 'INSUFFICIENT_ACCESS: View Setup is required',
    });
    expect(objects.get('Contact')?.fields.get('phone')?.historyTracked).toBe(true);
  });

  it('follows the pages of a long object when the caller can, and refuses it when not', async () => {
    const first: ToolingPage = {
      done: false,
      nextRecordsUrl: '/services/data/v62.0/tooling/query/01g-2000',
      records: [{ QualifiedApiName: 'A__c' }],
    };
    const second: ToolingPage = { done: true, records: [{ QualifiedApiName: 'B__c' }] };

    const followed = await readFieldDefinitions(readerOf({ Big__c: first }, second), ['Big__c']);
    expect([...(followed.objects.get('Big__c')?.fields.keys() ?? [])]).toEqual(['a__c', 'b__c']);
    expect(followed.requests).toBe(2);

    const stuck = await readFieldDefinitions(readerOf({ Big__c: first }), ['Big__c']);
    expect(stuck.objects.get('Big__c')?.refused).toBe(
      'FieldDefinition answered more than one page',
    );
  });

  it('asks each object once, however often it is named', async () => {
    const reader = readerOf({ Contact: { done: true, records: [] } });

    await readFieldDefinitions(reader, ['Contact', 'Contact']);

    expect(reader.asked).toHaveLength(1);
  });

  it('refuses an answer whose rows carry no field name rather than guess', async () => {
    const reader = readerOf({ Contact: { done: true, records: [{ ComplianceGroup: 'GDPR' }] } });

    const { objects } = await readFieldDefinitions(reader, ['Contact']);

    expect(objects.get('Contact')?.refused).toBe(
      'FieldDefinition answered a row with no field name',
    );
  });
});
