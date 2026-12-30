import { describe, expect, it } from 'vitest';
import type { ForgeGraph, ForgeGraphNode, WholeOrgSample } from '@sandforge/shared';
import { forgeRunFingerprint } from '../runFingerprint.js';
import {
  holdsReachedAlone,
  planFingerprintOf,
  planFingerprintsOf,
  planInTheGraph,
} from './planSetup.js';

function node(objectApiName: string, overrides: Partial<ForgeGraphNode> = {}): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 10,
    fieldCount: 3,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 2,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
    ...overrides,
  };
}

const graphOf = (nodes: ForgeGraphNode[], leftOut?: ForgeGraph['leftOut']): ForgeGraph => ({
  nodes,
  edges: nodes.slice(1).map(({ objectApiName }) => ({
    sourceObject: nodes[0].objectApiName,
    targetObject: objectApiName,
    relationshipName: `${objectApiName}s`,
    type: 'lookup',
  })),
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
  ...(leftOut ? { leftOut } : {}),
});

const SETUP = { sample: { seed: 1 }, excludedObjects: ['Case'], targetOrgId: '00D000000000001' };

describe('planFingerprintOf', () => {
  const then = graphOf([node('Account'), node('Contact')]);

  it('stays the same when a table was emptied, filled or made in the source, or a field classified', () => {
    const kept = planFingerprintOf(then, SETUP);

    expect(planFingerprintOf(graphOf([node('Account')]), SETUP)).toBe(kept);
    expect(
      planFingerprintOf(graphOf([node('Account'), node('Contact'), node('Place__c')]), SETUP),
    ).toBe(kept);
    expect(
      planFingerprintOf(
        graphOf([node('Account', { anonymizeFields: ['Phone'] }), node('Contact')]),
        SETUP,
      ),
    ).toBe(kept);
  });

  it('is another for another option, another org, or another object left out', () => {
    const kept = planFingerprintOf(then, SETUP);

    for (const other of [
      planFingerprintOf(then, { ...SETUP, sample: { seed: 2 } }),
      planFingerprintOf(then, { ...SETUP, targetOrgId: '00D000000000002' }),
      planFingerprintOf(then, { ...SETUP, excludedObjects: [] }),
      planFingerprintOf(
        graphOf([node('Account'), node('Contact', { included: false, leftOutByUser: true })]),
        SETUP,
      ),
    ]) {
      expect(other).not.toBe(kept);
    }
  });

  it('takes an object left out the same on the graph, in the setup or in its config, empty or not', () => {
    const left = node('Case', { included: false, leftOutByUser: true });
    const config = { inputMode: 'org', excludedObjects: ['Case'] };
    const byConfig = planFingerprintOf(then, { config });

    expect(planFingerprintOf(graphOf([node('Account'), left]), SETUP)).toBe(
      planFingerprintOf(then, SETUP),
    );
    expect(planFingerprintOf(graphOf([left]), { config: { inputMode: 'org' } })).toBe(byConfig);
    expect(planFingerprintOf(graphOf([left]), { config })).toBe(byConfig);
  });

  it('is kept beside the one an earlier version gave the same graph', () => {
    expect(planFingerprintsOf(then, SETUP)).toEqual([
      planFingerprintOf(then, SETUP),
      forgeRunFingerprint(then, SETUP),
    ]);
  });
});

describe('planInTheGraph', () => {
  const kept = (objectApiName: string, records: number): WholeOrgSample['objects'][number] => ({
    objectApiName,
    sourceRows: 100,
    kept: records,
    roots: records,
    below: 0,
    asParents: 0,
  });
  const sample = {
    objects: [kept('Account', 4), kept('Contact', 3), kept('Ticket__c', 2)],
    whole: [{ objectApiName: 'Region__c', why: 'smallParent' as const }],
    dropped: [{ objectApiName: 'Task', rows: 1, reason: 'outsideFilter' as const }],
    noRecordDrawn: [{ objectApiName: 'Case', sourceRows: 9 }],
  };

  it('finds nothing to say of a graph that takes what the plan drew from', () => {
    const graph = graphOf(
      ['Account', 'Contact', 'Ticket__c', 'Region__c', 'Task', 'Case'].map((name) => node(name)),
    );

    expect(planInTheGraph(sample, graph)).toEqual({ emptied: [], notReached: [], filled: [] });
  });

  it('tells a table counted empty from an object the run cannot copy, and names one filled since', () => {
    const graph = graphOf(
      [node('Account'), node('Region__c'), node('Place__c')],
      [
        { objectApiName: 'Contact', reason: 'empty' },
        { objectApiName: 'Ticket__c', reason: 'missingInTarget' },
        { objectApiName: 'Visit__c', reason: 'empty' },
      ],
    );

    expect(planInTheGraph(sample, graph)).toEqual({
      emptied: ['Contact'],
      notReached: [{ objectApiName: 'Ticket__c', kept: 2 }],
      filled: ['Place__c'],
    });
  });

  it('takes an object left out by name since for one the run cannot copy', () => {
    const graph = graphOf([
      node('Account'),
      node('Contact', { included: false, leftOutByUser: true }),
      node('Ticket__c'),
    ]);

    expect(planInTheGraph(sample, graph).notReached).toEqual([
      { objectApiName: 'Contact', kept: 3 },
    ]);
    expect(holdsReachedAlone(sample, graph)).toBe(false);
    const emptied = graphOf(
      [node('Account'), node('Ticket__c')],
      [{ objectApiName: 'Contact', reason: 'empty' }],
    );
    expect(holdsReachedAlone(sample, emptied)).toBe(true);
  });
});
