import { describe, it, expect } from 'vitest';
import type { ForgeTemplate } from '@sandforge/shared';
import { templateFileContent, templateFileName } from './forgeTemplateFile';

const TEMPLATE: ForgeTemplate = {
  id: 'tpl-1',
  name: 'Comptes clôturés — QA',
  description: '',
  config: {
    inputMode: 'record',
    recordId: '001000000000001AAA',
    depth: 'direct',
    anonymizePII: true,
    skipEmpty: false,
    batchSize: 'auto',
    excludedObjects: ['Task'],
    picklistValueMappings: [{ object: 'Case', field: 'Reason__c', from: 'Other', to: null }],
  },
  targetOrgId: 'org-target',
  anonymization: {
    rules: { email: 'hash' },
    fields: [{ objectApiName: 'Contact', fieldNames: [] }],
  },
  files: { maxFileSizeMB: 15 },
  objectCount: 4,
  recordCount: 80,
  createdAt: '2026-10-01T08:00:00.000Z',
  lastUsedAt: '2026-10-01T08:00:00.000Z',
};

describe('templateFileName', () => {
  it('offers the file under the template’s name, made safe for a path', () => {
    expect(templateFileName(TEMPLATE)).toBe('forge-template-comptes-clotures-qa.json');
    expect(templateFileName({ ...TEMPLATE, name: '***' })).toBe('forge-template-tpl-1.json');
  });
});

describe('templateFileContent', () => {
  it('writes the template as the workspace’s file holds it, a line of its own at the end', () => {
    const content = templateFileContent(TEMPLATE);

    expect(JSON.parse(content)).toEqual(TEMPLATE);
    expect(content.endsWith('}\n')).toBe(true);
  });
});
