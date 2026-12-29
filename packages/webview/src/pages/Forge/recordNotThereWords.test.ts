import { beforeEach, describe, expect, it } from 'vitest';
import type { ForgeConfig, ForgeTemplate, SalesforceOrg } from '@sandforge/shared';
import '../../i18n';
import { useForgeStore } from '../../stores/useForgeStore';
import type { ForgeFormLeft } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { recordNotThereWords } from './recordNotThereWords';

const RECORD = '500AB00000AAAAAAAA';
const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: RECORD,
  depth: 'direct',
  sourceOrgId: 'org-src',
  targetOrgId: 'org-tgt',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
};
const GONE = { code: 'RECORD_NOT_FOUND', objectApiName: 'Case', filtered: false };

describe('recordNotThereWords', () => {
  beforeEach(() => {
    useForgeStore.getState().reset();
    useForgeStore.getState().setConfig(CONFIG);
    useOrgStore.setState({
      orgs: [{ id: 'org-src', alias: 'DEV-SOURCE', username: 'dev@example.com' } as SalesforceOrg],
    });
  });

  it('names the record, its object and the org, with what to do', () => {
    expect(recordNotThereWords(GONE)).toBe(
      `The Case record ${RECORD} is not in DEV-SOURCE, or the user connected there cannot see it: ` +
        'there is nothing to clone. Go back, then give another record, or pick the org it comes ' +
        'from as the source.',
    );
  });

  it('names the filter that may leave it out, and where it is dropped', () => {
    expect(recordNotThereWords({ ...GONE, filtered: true })).toContain(
      'or the filter on Case leaves it out: there is nothing to clone. Go back, then drop that ' +
        'filter above Discover Graph',
    );
  });

  it('says how to correct the saved template that clones it', () => {
    const template = {
      id: 'tpl-1',
      name: 'Open cases',
      config: CONFIG,
    } as unknown as ForgeTemplate;
    useForgeStore.setState({
      templates: [template],
      formLeft: { inputMode: 'template', selectedTemplate: 'tpl-1' } as ForgeFormLeft,
    });
    expect(recordNotThereWords(GONE)).toContain(
      'The template “Open cases” clones that record. Give another one on the Record tab',
    );
  });

  it('says nothing of any other error', () => {
    expect(recordNotThereWords({ code: 'DISCOVER_ERROR', message: 'timeout' })).toBeUndefined();
    expect(recordNotThereWords({})).toBeUndefined();
  });
});
