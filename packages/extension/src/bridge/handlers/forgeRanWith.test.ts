import { describe, expect, it } from 'vitest';
import type { ForgeConfig } from '@sandforge/shared';
import { forgeRanWith } from './forgeRanWith.js';

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000123',
  depth: 'direct',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  anonymizePII: true,
  anonymizationMode: 'everything',
  skipEmpty: true,
  batchSize: 'auto',
};

describe('forgeRanWith', () => {
  it('gives the config free of its orgs, and the orgs beside it', () => {
    expect(forgeRanWith(CONFIG)).toEqual({
      config: {
        inputMode: 'record',
        recordId: '001000000000123',
        depth: 'direct',
        anonymizePII: true,
        anonymizationMode: 'everything',
        skipEmpty: true,
        batchSize: 'auto',
      },
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
    });
  });

  it('says what the page asked beside the config, that it asked nothing, or that no one says', () => {
    const files = { maxFileSizeMB: 4, acceptedAsIs: true };
    const rules = { email: 'hash' as const };
    expect(
      forgeRanWith(CONFIG, { choices: { anonymizationRules: rules, files, muteAutomation: true } })
        .choices,
    ).toEqual({ anonymizationRules: rules, files, muteAutomation: true });
    expect(forgeRanWith(CONFIG, { choices: { muteAutomation: false } }).choices).toEqual({});
    expect(forgeRanWith(CONFIG)).not.toHaveProperty('choices');
  });

  it('names the two organizations the orgs answered as, and none that did not say', () => {
    const [sourceOrganizationId, targetOrganizationId] = [
      '00D000000000001AAA',
      '00D000000000002AAA',
    ];
    expect(forgeRanWith(CONFIG, { sourceOrganizationId, targetOrganizationId })).toMatchObject({
      sourceOrganizationId,
      targetOrganizationId,
    });
    expect(forgeRanWith(CONFIG, { sourceOrganizationId })).not.toHaveProperty(
      'targetOrganizationId',
    );
  });

  it('leaves the config it was given as it was', () => {
    const given = { ...CONFIG };
    forgeRanWith(given);
    expect(given).toEqual(CONFIG);
  });
});
