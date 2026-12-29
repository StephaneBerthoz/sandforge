import { describe, expect, it } from 'vitest';
import type { ForgeConfig, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';

import { forgeRunKey, type ForgeRunAsked } from './forgeRunKey.js';
import { FORGE_SENT_TWICE_MESSAGE } from './sentTwice.js';

const node = (objectApiName: string, more: Partial<ForgeGraphNode> = {}): ForgeGraphNode =>
  ({
    objectApiName,
    label: objectApiName,
    recordCount: 1,
    included: true,
    anonymizeFields: [],
    piiFields: [],
    status: 'idle',
    progress: 0,
    ...more,
  }) as ForgeGraphNode;

const GRAPH: ForgeGraph = {
  nodes: [node('Account'), node('Contact')],
  edges: [
    {
      sourceObject: 'Account',
      targetObject: 'Contact',
      relationshipName: 'Contacts',
      type: 'lookup',
      required: false,
    },
  ],
  totalRecords: 2,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'src',
  targetOrgId: 'tgt',
  anonymizePII: true,
  skipEmpty: false,
  batchSize: 'auto',
};

const keyOf = (
  more: Partial<ForgeConfig> = {},
  asked: Partial<ForgeRunAsked> = {},
  graph: ForgeGraph = GRAPH,
): string => forgeRunKey(graph, { config: { ...CONFIG, ...more }, ...asked });

describe('forgeRunKey', () => {
  it('gives the same run sent twice one key', () => {
    expect(keyOf()).toBe(keyOf());
    expect(forgeRunKey(structuredClone(GRAPH), { config: { ...CONFIG } })).toBe(keyOf());
  });

  it('gives a run that writes something else another key', () => {
    const others = [
      keyOf({ anonymizePII: false }),
      keyOf({ anonymizationMode: 'everything' }),
      keyOf({ recordId: '001000000000002AAA' }),
      keyOf({ targetOrgId: 'tgt2' }),
      keyOf({ dryRun: true }),
      keyOf({ fieldExclusions: { Contact: ['Email'] } }),
      keyOf({ skippedRows: [{ object: 'Contact', gapId: 'gap-1' }] }),
      keyOf({}, { anonymizationRules: { email: 'mask' } }),
      keyOf({}, { files: { acceptedAsIs: true } }),
      keyOf({}, { muteAutomation: true }),
      keyOf({}, {}, { ...GRAPH, nodes: [node('Account'), node('Contact', { included: false })] }),
      keyOf(
        {},
        {},
        {
          ...GRAPH,
          nodes: [node('Account'), node('Contact', { anonymizeFields: ['LastName'] })],
        },
      ),
      keyOf({}, {}, { ...GRAPH, totalRecords: 3 }),
    ];
    expect(new Set([keyOf(), ...others]).size).toBe(others.length + 1);
  });

  it('keeps the key of a run whose batches alone are of another size: it writes the same rows', () => {
    expect(keyOf({ batchSize: 50 })).toBe(keyOf());
  });

  it('tells a retry and a resume from the run they take up, and from each other', () => {
    const asked = { config: CONFIG };
    const retry = forgeRunKey(GRAPH, asked, { how: 'retry', forgeId: 'forge-1' });
    const resume = forgeRunKey(GRAPH, asked, { how: 'resume', forgeId: 'forge-1' });
    expect(new Set([keyOf(), retry, resume]).size).toBe(3);
  });

  it('holds no org, no record and no object as they are, and its refusal names none', () => {
    for (const text of [keyOf(), FORGE_SENT_TWICE_MESSAGE])
      for (const named of ['src', 'tgt', '001000000000001AAA', 'Account', 'Contact'])
        expect(text).not.toContain(named);
    expect(FORGE_SENT_TWICE_MESSAGE).toMatch(/wrote nothing\.$/);
  });
});
