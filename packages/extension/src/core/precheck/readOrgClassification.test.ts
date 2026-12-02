import { describe, expect, it, vi } from 'vitest';

import type { ToolingPage, ToolingRead } from './fieldDefinitions.js';
import { readOrgClassification, toolingReadOf } from './readOrgClassification.js';

/** A Tooling reader that answers each statement from `pages`, by the object it names. */
function readerOf(pages: Record<string, ToolingPage | Error>): ToolingRead & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    query(soql: string) {
      const object = /QualifiedApiName = '(\w+)'$/.exec(soql)?.[1] ?? '';
      asked.push(object);
      const answer = pages[object];
      if (answer === undefined) return Promise.reject(new Error(`no page for ${object}`));
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
}

const page = (...records: Array<Record<string, unknown>>): ToolingPage => ({ done: true, records });

describe('readOrgClassification', () => {
  it('reads one request per object and keeps the fields the org classifies', async () => {
    const read = readerOf({
      Contact: page(
        { QualifiedApiName: 'Reference__c', ComplianceGroup: 'GDPR' },
        { QualifiedApiName: 'Title' },
      ),
      Lead: page({ QualifiedApiName: 'Company' }),
    });
    const result = await readOrgClassification(read, ['Contact', 'Lead']);
    expect(result.requests).toBe(2);
    expect(read.asked).toEqual(['Contact', 'Lead']);
    expect([...(result.objects.get('Contact')?.fields.keys() ?? [])]).toEqual(['reference__c']);
    expect(result.objects.get('Lead')).toEqual({ fields: new Map() });
    // What FieldDefinition answered, given back for another reader of the same fields.
    expect([...(result.definitions?.get('Contact')?.fields.keys() ?? [])]).toEqual([
      'reference__c',
      'title',
    ]);
    expect(result.definitions?.has('Lead')).toBe(true);
  });

  it('reads Contact behind the person account fields of Account, one request more', async () => {
    const read = readerOf({
      Account: page({ QualifiedApiName: 'Name' }, { QualifiedApiName: 'PersonEmail' }),
      Contact: page({ QualifiedApiName: 'Email', ComplianceGroup: 'PII;GDPR' }),
    });
    const result = await readOrgClassification(read, ['Account']);
    expect(result.requests).toBe(2);
    expect(read.asked).toEqual(['Account', 'Contact']);
    expect(result.objects.has('Contact')).toBe(false);
    expect(result.objects.get('Account')?.fields.get('personemail')?.classification).toEqual({
      complianceGroups: ['PII', 'GDPR'],
      classification: 'PII',
    });
  });

  it('reads Contact once when it was asked for beside Account', async () => {
    const read = readerOf({
      Account: page({ QualifiedApiName: 'PersonEmail' }),
      Contact: page({ QualifiedApiName: 'Email', ComplianceGroup: 'GDPR' }),
    });
    const result = await readOrgClassification(read, ['Account', 'Contact']);
    expect(result.requests).toBe(2);
    expect(result.objects.get('Account')?.fields.has('personemail')).toBe(true);
  });

  it('reads no Contact for an Account with no person account field', async () => {
    const read = readerOf({ Account: page({ QualifiedApiName: 'Name' }) });
    const result = await readOrgClassification(read, ['Account']);
    expect(result.requests).toBe(1);
    expect(read.asked).toEqual(['Account']);
  });

  it("keeps the org's refusal on its object and reads the others", async () => {
    const read = readerOf({
      Contact: new Error('INSUFFICIENT_ACCESS: View Setup and Configuration is required'),
      Lead: page({ QualifiedApiName: 'Secret__c', SecurityClassification: 'Restricted' }),
    });
    const result = await readOrgClassification(read, ['Contact', 'Lead']);
    expect(result.objects.get('Contact')?.refused).toMatch(/View Setup/);
    expect(result.objects.get('Contact')?.fields.size).toBe(0);
    expect(result.objects.get('Lead')?.fields.has('secret__c')).toBe(true);
  });

  it('stands every object refused when the connection has no Tooling read', async () => {
    const result = await readOrgClassification(undefined, ['Contact']);
    expect(result.requests).toBe(0);
    expect(result.objects.get('Contact')?.refused).toMatch(/Tooling/);
  });
});

describe('toolingReadOf', () => {
  it("reads through the connection's Tooling query and its next pages", async () => {
    const query = vi.fn().mockResolvedValue({ done: false, records: [], nextRecordsUrl: '/next' });
    const queryMore = vi.fn().mockResolvedValue({ done: true, records: [] });
    const read = toolingReadOf({ tooling: { query, queryMore } } as never);
    await read.query('SELECT Id FROM FieldDefinition');
    await read.more?.('/next');
    expect(query).toHaveBeenCalledWith('SELECT Id FROM FieldDefinition');
    expect(queryMore).toHaveBeenCalledWith('/next');
  });
});
