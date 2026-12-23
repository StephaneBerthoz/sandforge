import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { frozenDatasetDigest } from './datasetDigest.js';
import { datasetSince } from './datasetSince.js';

describe('datasetSince', () => {
  let datasetDir: string;
  let datasetDigest: string;

  beforeEach(async () => {
    datasetDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sandforge-dataset-since-'));
    await fs.mkdir(path.join(datasetDir, 'data'));
    await fs.writeFile(path.join(datasetDir, 'manifest.json'), '{"version":"1.0.0"}');
    await fs.writeFile(path.join(datasetDir, 'data', 'Account.json'), '{"records":[]}');
    datasetDigest = await frozenDatasetDigest(datasetDir);
  });

  afterEach(async () => {
    await fs.rm(datasetDir, { recursive: true, force: true });
  });

  it('says nothing of the dataset the load read, nor of one no digest tells', async () => {
    expect(await datasetSince({ datasetDir, datasetDigest })).toBeUndefined();
    expect(await datasetSince({ datasetDir })).toBeUndefined();
  });

  it('says a dataset extracted again', async () => {
    await fs.writeFile(path.join(datasetDir, 'data', 'Account.json'), '{"records":[1]}');

    const since = await datasetSince({ datasetDir, datasetDigest });

    expect(since?.said).toContain('was extracted again since this load');
    expect(since?.unchecked).toContain('was extracted again since this load');
  });

  it('says a dataset an extraction took away without an end, digest kept or not', async () => {
    await fs.rm(path.join(datasetDir, 'manifest.json'));

    const since = await datasetSince({ datasetDir, datasetDigest });

    expect(since?.said).toContain('an extraction started there since did not end');
    expect(since?.unchecked).toContain('Run the extraction again');
    expect(await datasetSince({ datasetDir })).toEqual(since);
  });

  it('leaves a manifest that does not read to the read that says why', async () => {
    await fs.writeFile(path.join(datasetDir, 'manifest.json'), '{');

    expect(await datasetSince({ datasetDir })).toBeUndefined();
  });
});
