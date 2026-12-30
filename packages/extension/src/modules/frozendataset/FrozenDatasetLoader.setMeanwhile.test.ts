import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { WriteCondition } from '../../core/common/updateUnlessChanged.js';
import {
  COLLEAGUE,
  fakeId,
  RUN,
  workedInTarget,
  type WorkedInTarget,
} from '../../test/workedInTarget.js';
import { FrozenDatasetLoader, type FrozenDatasetLoaderDeps } from './FrozenDatasetLoader.js';
import type { FrozenDmlWriter, TargetFieldDescribe } from './loadTypes.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import type { FrozenDataset } from './types.js';

type Row = Record<string, unknown>;

const NINE = new Date('2026-12-01T09:00:00.000Z');
const TARGET_ORG = 'org-dev';

/** Three contacts, each reporting to the next, the last to the first: their managers go in a second pass. */
const NAMES = ['Doe', 'Roe', 'Poe'];
const DATASET: FrozenDataset = {
  datasetVersion: '1.0.0',
  objects: [
    {
      objectApiName: 'Contact',
      records: NAMES.map((LastName, i) => ({
        referenceId: `Contact-00000${i + 1}`,
        fields: { LastName, ReportsToId: `Contact-00000${((i + 1) % 3) + 1}` },
      })),
    },
  ],
  recordTypes: {},
  personContactSidecar: [],
};

const field = (name: string, more: Partial<TargetFieldDescribe> = {}): TargetFieldDescribe => ({
  name,
  type: 'string',
  createable: true,
  nillable: true,
  defaultedOnCreate: false,
  ...more,
});

describe('a Frozen load whose records someone opens before it gives them their lookups', () => {
  let sasDir = '';

  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(sasDir, { recursive: true, force: true });
  });

  /** The load, once the colleague did `meanwhile` as its contacts went in. */
  async function load(meanwhile: (target: WorkedInTarget) => void) {
    vi.useFakeTimers({ toFake: ['Date'], now: NINE });
    sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-set-meanwhile-'));
    const target = workedInTarget({
      prefixes: { Contact: '003' },
      bornWith: { Contact: { ReportsToId: null } },
      inserted: (_object, org) => {
        // Twenty seconds on: past what the save of a record, or an automation, does.
        for (let n = 0; n < 10; n++) void org.serverTime();
        meanwhile(org);
      },
    });
    const guard = new SasPathGuard(findRepoRoot(process.cwd()));
    const store = new SasReferenceIdMappingStore(sasDir, { guard, orgId: TARGET_ORG });
    const writer: FrozenDmlWriter = {
      insert: async (_org, objectApiName, records, onAnswered) => {
        const answers = await target.insert(objectApiName, records);
        onAnswered?.(0, answers);
        return answers;
      },
      update: async (_org, _object, records, condition?: WriteCondition) =>
        target.update(records, condition),
      delete: async (_org, _object, ids) => ids.map((id) => ({ id, success: true, errors: [] })),
    };
    const deps: FrozenDatasetLoaderDeps = {
      orgAccess: {
        query: async (_org: string, soql: string): Promise<Row[]> => target.query(soql),
        describe: async (_org: string, name: string) => ({
          name,
          fields: [
            field('LastName', { nillable: false }),
            field('ReportsToId', { type: 'reference', referenceTo: ['Contact'] }),
          ],
        }),
        picklistValues: async () => [],
        userId: async () => RUN,
      },
      writer,
      guard: new ProductionGuard(),
      mockDetector: { areCalloutsMocked: async () => true },
      recordTypeResolver: { resolveByDeveloperName: async () => null },
      mappingStore: store,
      config: {},
      sasGuard: guard,
      serverTime: target.serverTime,
    };
    const report = await new FrozenDatasetLoader(deps).load({
      orgId: TARGET_ORG,
      orgTier: 'development',
      dataset: DATASET,
      sasDir,
    });
    const [recorded] = await store.recordedLoads();
    return { report, target, recorded };
  }

  it('leaves the manager someone gave a contact, gives the others theirs, and names it', async () => {
    const theirs = fakeId('003', 5);
    const { report, target } = await load((org) => org.edit('Roe', { ReportsToId: theirs }));

    expect(target.named('Roe')).toMatchObject({ ReportsToId: theirs, LastModifiedById: COLLEAGUE });
    expect(target.named('Doe').ReportsToId).toBe(target.named('Roe').Id);
    expect(target.named('Poe').ReportsToId).toBe(target.named('Doe').Id);
    expect(report.valuesSetSince).toEqual([
      {
        objectApiName: 'Contact',
        field: 'ReportsToId',
        count: 1,
        recordIds: [target.named('Roe').Id],
      },
    ]);
  });

  it('keeps with the load the contact someone changed otherwise, which the load is then the last to change', async () => {
    const { report, target, recorded } = await load((org) => org.edit('Roe', { Phone: '0102' }));

    const { Id: id, ...roe } = target.named('Roe');
    expect(roe).toMatchObject({
      Phone: '0102',
      ReportsToId: target.named('Poe').Id,
      LastModifiedById: RUN,
    });
    expect(report.valuesSetSince).toBeUndefined();
    expect(recorded?.changedBefore).toMatchObject([
      { objectApiName: 'Contact', before: [{ id, by: COLLEAGUE }] },
    ]);
  });
});
