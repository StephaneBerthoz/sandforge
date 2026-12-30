import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { forgeRunFingerprint } from '../../src/modules/forge/runFingerprint.js';
import { planFingerprintOf } from '../../src/modules/forge/sample/planSetup.js';
import {
  keepSamplePlan,
  type WholeOrgSampleDrawn,
} from '../../src/modules/forge/sample/samplePlanStore.js';
import { planReplayed, type PlanRun } from './planReplayed.js';

const DRAWN_AT = new Date('2026-12-30T08:00:00.000Z');
const LATER = new Date('2026-12-30T09:00:00.000Z');
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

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
  edges: [],
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
  ...(leftOut ? { leftOut } : {}),
});

const kept = (objectApiName: string, records: number) => ({
  objectApiName,
  sourceRows: 40,
  kept: records,
  roots: records,
  below: 0,
  asParents: 0,
});

const DRAWN: WholeOrgSampleDrawn = {
  seed: 1,
  draw: 'uniform',
  floor: 1,
  parents: 'all',
  children: 100,
  share: 0.1,
  budget: { bytes: 1_000, limitedBy: 'maxTotal' },
  rows: 3,
  storageBytes: 1_000,
  objects: [kept('Account', 2), kept('Contact', 1)],
  whole: [],
  heavyRoots: [],
  dropped: [],
  leftEmpty: [],
  noRecordDrawn: [],
  planRequests: { source: 3 },
};

describe('planReplayed', () => {
  let folder: string;
  const setupOf = (source: string): Record<string, unknown> => ({ source, sample: { seed: 1 } });
  const then = graphOf([node('Account'), node('Contact')]);

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'sandforge-plan-replayed-'));
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  async function planUnder(fingerprint: string): Promise<string> {
    const { dir } = await keepSamplePlan(join(folder, 'plan'), {
      sourceOrgId: 'SRC',
      fingerprint,
      drawnAt: DRAWN_AT,
      drawnBy: 'dryRun',
      sample: DRAWN,
      ids: [
        { objectApiName: 'Account', ids: [fakeId('001', 1), fakeId('001', 2)] },
        { objectApiName: 'Contact', ids: [fakeId('003', 1)] },
      ],
    });
    return dir;
  }
  const run = (graph: ForgeGraph): PlanRun => ({ source: 'SRC', graph, setupOf });

  it('gives the plan of the same choices, and nothing to say of a source that did not move', async () => {
    const dir = await planUnder(planFingerprintOf(then, setupOf('SRC')));

    expect(await planReplayed(dir, run(then), LATER)).toMatchObject({
      plan: { dir },
      since: [],
    });
  });

  it('gives the plan a dry run of an earlier version kept of the same graph', async () => {
    const dir = await planUnder(forgeRunFingerprint(then, setupOf('SRC')));

    expect(await planReplayed(dir, run(then), LATER)).toMatchObject({ plan: { dir }, since: [] });
  });

  it('says by object what was emptied and filled since, and refuses neither', async () => {
    const dir = await planUnder(planFingerprintOf(then, setupOf('SRC')));
    const now = graphOf(
      [node('Account'), node('Place__c', { recordCount: 7 })],
      [{ objectApiName: 'Contact', reason: 'empty' }],
    );

    const given = await planReplayed(dir, run(now), LATER);

    expect(given).toMatchObject({
      plan: { dir },
      since: [
        { objectApiName: 'Contact', change: 'emptied', recordsThen: 40, recordsNow: 0, read: true },
        { objectApiName: 'Place__c', change: 'filled', recordsNow: 7, read: false },
      ],
    });
  });

  it('refuses by its name an object of the plan the run cannot copy, and says the way out', async () => {
    const dir = await planUnder(planFingerprintOf(then, setupOf('SRC')));

    const given = await planReplayed(dir, run(graphOf([node('Account')])), LATER);

    expect(given).toEqual({
      refused: {
        code: 'SAMPLE_PLAN_MISMATCH',
        message:
          'The plan given to --fit-plan holds 1 record(s) of Contact, which this run cannot copy ' +
          'now: SRC or the target no longer lists them, or no longer lets its user take them. ' +
          'Give them back and run this line again, or run the dry run again and replay the plan ' +
          `it prints. Given: ${dir}. Nothing was written.`,
      },
    });
  });

  it('refuses a plan drawn for another option, a day old, or not there', async () => {
    const dir = await planUnder(planFingerprintOf(then, { ...setupOf('SRC'), upsert: 'all' }));
    const codeOf = async (path: string, now: Date): Promise<string | undefined> => {
      const given = await planReplayed(path, run(then), now);
      return 'refused' in given ? given.refused.code : undefined;
    };

    expect(await codeOf(dir, LATER)).toBe('SAMPLE_PLAN_MISMATCH');
    expect(await codeOf(join(folder, 'none'), LATER)).toBe('SAMPLE_PLAN_GONE');
    const own = await planUnder(planFingerprintOf(then, setupOf('SRC')));
    expect(await codeOf(own, new Date('2026-12-31T08:00:00.000Z'))).toBe('SAMPLE_PLAN_GONE');
  });
});
