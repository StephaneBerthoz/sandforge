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

  it('leaves the config it was given as it was', () => {
    const given = { ...CONFIG };
    forgeRanWith(given);
    expect(given).toEqual(CONFIG);
  });
});
