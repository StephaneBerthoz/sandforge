import { describe, it, expect } from 'vitest';
import type { ForgeTemplate } from '@sandforge/shared';
import { TEMPLATE_FILE_MAX_BYTES, templateFileContent } from './forgeTemplateFile';
import { readTemplateFile } from './forgeTemplateRead';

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

describe('readTemplateFile', () => {
  it('reads back the file a template was exported to, as it was', () => {
    const reading = readTemplateFile(templateFileContent(TEMPLATE));

    expect(reading).toEqual({ ok: true, template: TEMPLATE });
  });

  it('reads a file saved with a byte order mark', () => {
    expect(readTemplateFile(`\uFEFF${templateFileContent(TEMPLATE)}`).ok).toBe(true);
  });

  it('refuses a file that is not JSON', () => {
    expect(readTemplateFile('id: tpl-1')).toEqual({ ok: false, refusal: { reason: 'not_json' } });
  });

  it('refuses a template the schema refuses, naming the part it refused', () => {
    const forged = { ...TEMPLATE, config: { ...TEMPLATE.config, excludedObjects: ['Task; DROP'] } };

    expect(readTemplateFile(JSON.stringify(forged))).toEqual({
      ok: false,
      refusal: { reason: 'not_template', where: 'config.excludedObjects.0' },
    });
    expect(readTemplateFile('[]')).toEqual({
      ok: false,
      refusal: { reason: 'not_template', where: '' },
    });
  });

  it('refuses a key no clone reads, naming where it is and the one that was meant', () => {
    const misspelt = { ...TEMPLATE, config: { ...TEMPLATE.config, excludeObjects: ['Event'] } };

    expect(readTemplateFile(JSON.stringify(misspelt))).toEqual({
      ok: false,
      refusal: { reason: 'unread_key', where: 'config.excludeObjects', meant: 'excludedObjects' },
    });
  });

  it('refuses a key written beside the one it goes inside, naming that one', () => {
    expect(readTemplateFile(JSON.stringify({ ...TEMPLATE, maxNodes: 20 }))).toEqual({
      ok: false,
      refusal: { reason: 'unread_key', where: 'maxNodes', goesIn: 'config' },
    });
  });

  it('refuses a key that resembles none by its place alone, and takes a note', () => {
    const own = { ...TEMPLATE, config: { ...TEMPLATE.config, wzx: 1 } };

    expect(readTemplateFile(JSON.stringify(own))).toEqual({
      ok: false,
      refusal: { reason: 'unread_key', where: 'config.wzx' },
    });
    expect(readTemplateFile(JSON.stringify({ ...TEMPLATE, _note: 'for the demo' })).ok).toBe(true);
  });

  it('names the key that was meant before the setting its misspelling leaves missing', () => {
    const { depth, ...config } = TEMPLATE.config;

    expect(
      readTemplateFile(JSON.stringify({ ...TEMPLATE, config: { ...config, Depth: depth } })),
    ).toEqual({
      ok: false,
      refusal: { reason: 'unread_key', where: 'config.Depth', meant: 'depth' },
    });
  });

  it('says a file of something else is no template, whatever keys it holds', () => {
    expect(readTemplateFile(JSON.stringify({ wzx: 1, private: true }))).toEqual({
      ok: false,
      refusal: { reason: 'not_template', where: 'id' },
    });
  });

  it('refuses a file larger than any template', () => {
    expect(readTemplateFile(' '.repeat(TEMPLATE_FILE_MAX_BYTES + 1))).toEqual({
      ok: false,
      refusal: { reason: 'too_large' },
    });
  });
});
