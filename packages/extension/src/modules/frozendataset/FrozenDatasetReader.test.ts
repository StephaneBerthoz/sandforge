import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DatasetIncompleteError,
  readFrozenDataset,
  readWholeDataset,
} from './FrozenDatasetReader.js';
import { FrozenDatasetWriter } from './FrozenDatasetWriter.js';
import { SasPathGuard } from './SasPathGuard.js';
import { buildFrozenManifest, type ManifestCoverage } from './manifest.js';
import type { FrozenDataset } from './types.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const AT = '2026-09-01T08:00:00.000Z';
const CONTROL = { passed: true, checks: [], author: 'qa', checkedAt: AT };

/** Records of an object, by how many. */
function records(objectApiName: string, count: number): FrozenDataset['objects'][number] {
  return {
    objectApiName,
    records: Array.from({ length: count }, (_, i) => ({
      referenceId: `${objectApiName}-${i + 1}`,
      fields: { Name: `${objectApiName} ${i + 1}` },
    })),
  };
}

/** A dataset frozen by the writer, with what its manifest counts of each object. */
async function frozen(
  objects: FrozenDataset['objects'],
  measured: Record<string, number> = Object.fromEntries(
    objects.map((object) => [object.objectApiName, object.records.length]),
  ),
  coverage?: ManifestCoverage,
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-reader-'));
  dirs.push(root);
  const guard = new SasPathGuard(path.join(root, 'fake-repo'));
  const dataset: FrozenDataset = {
    datasetVersion: '1.2.0',
    objects,
    recordTypes: { Account: [{ name: 'Business', developerName: 'Business' }] },
    personContactSidecar: [{ accountReferenceId: 'Account-1', contactReferenceId: 'Contact-1' }],
    standardPricebook: 'Pricebook2-1',
  };
  const manifest = buildFrozenManifest({
    version: '1.2.0',
    source: { orgId: '00D000000000001AAA', decisionDate: AT },
    saltFingerprint: '0123456789ab',
    rulesVersion: '1.0.0',
    volumetry: { budgetMax: 100, measured, measuredAt: AT },
    nonReidentification: CONTROL,
    author: 'qa',
    ...(coverage ? { coverage } : {}),
  });
  const written = await new FrozenDatasetWriter(guard).write(
    path.join(root, 'dataset'),
    dataset,
    manifest,
    CONTROL,
  );
  return { dir: written.dir, guard, dataset, manifest };
}

describe('a frozen dataset read back', () => {
  it('is what the writer wrote, its manifest beside it', async () => {
    const { dir, guard, dataset, manifest } = await frozen([
      records('Account', 2),
      records('Contact', 1),
    ]);

    expect(await readWholeDataset(dir, guard)).toEqual({ dataset, manifest });
  });

  it('says there is none, and the steps that freeze one, where no manifest is', async () => {
    const { dir, guard } = await frozen([records('Account', 1)]);
    fs.rmSync(path.join(dir, 'manifest.json'));

    await expect(readFrozenDataset(dir, guard)).rejects.toThrow(
      `No frozen dataset found at ${dir} — run a selection (frozen:select) then an extraction ` +
        '(frozen:extract) first.',
    );
  });

  it('is refused for a load when a file is missing or short, the objects named', async () => {
    const { dir, guard } = await frozen([
      records('Account', 2),
      records('Case', 3),
      records('Contact', 1),
    ]);
    fs.rmSync(path.join(dir, 'data', 'Contact.json'));
    fs.writeFileSync(path.join(dir, 'data', 'Case.json'), JSON.stringify(records('Case', 1)));

    const refused = await readWholeDataset(dir, guard).catch((err: unknown) => err);

    expect(refused).toBeInstanceOf(DatasetIncompleteError);
    expect(refused).toMatchObject({
      code: 'DATASET_INCOMPLETE',
      params: { objects: 'Case 1/3, Contact 0/1' },
      message:
        `The frozen dataset at ${dir} is not whole: its files hold fewer records than its ` +
        'manifest counts (Case 1/3, Contact 0/1). Nothing was written. Put back the files it ' +
        'lost, or run the extraction again (frozen:extract).',
    });
    // Read for a verification, it is what it is: the load it checks is done.
    expect((await readFrozenDataset(dir, guard)).dataset.objects).toHaveLength(2);
  });

  it('names five of the objects it lost, and counts the others', async () => {
    const names = ['A__c', 'B__c', 'C__c', 'D__c', 'E__c', 'F__c', 'G__c'];
    const { dir, guard } = await frozen(names.map((name) => records(name, 1)));
    for (const name of names) fs.rmSync(path.join(dir, 'data', `${name}.json`));

    await expect(readWholeDataset(dir, guard)).rejects.toMatchObject({
      params: { objects: 'A__c 0/1, B__c 0/1, C__c 0/1, D__c 0/1, E__c 0/1, +2' },
    });
  });

  it('is taken as it is for what its manifest does not count, or counted and left out for its files', async () => {
    const uncounted = await frozen([records('Account', 2)], {});
    expect((await readWholeDataset(uncounted.dir, uncounted.guard)).dataset.objects).toHaveLength(
      1,
    );

    const early = await frozen(
      [records('Quote', 1)],
      { Quote: 1, QuoteDocument: 2, Task: 0 },
      {
        objects: 3,
        truncated: false,
        maxNodes: 50,
        unboundedObjects: [],
        filesLeftOut: ['QuoteDocument'],
      },
    );
    expect((await readWholeDataset(early.dir, early.guard)).dataset.objects).toHaveLength(1);
  });
});
