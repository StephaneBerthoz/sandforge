/**
 * The Frozen configuration the panel exports, and the frozen resource it
 * copies, pasted into a `sandforge.yaml`: read by the file's own reader and
 * checked as `validate` checks it, the dataset held to its pin as each plan
 * holds it. A file the panel writes that the environment refuses, or warns
 * of, fails here first.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FrozenProjectConfig } from '@sandforge/shared';
import {
  frozenAsCodeOf,
  frozenConfigFileOf,
} from '../../../src/modules/frozendataset/configFile.js';
import { freezeDataset } from '../../testing/frozenDataset.js';
import { checkEnvFile, documentOf, refusalLine } from '../envFile.js';
import { readFrozenDataset } from './frozen.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sf-env-frozen-file-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A configuration this machine saved: its sas, a rules file in the project, the load's keys. */
function saved(): FrozenProjectConfig {
  return {
    rootObject: 'Account',
    axes: [],
    edgeCases: [],
    budgetMaxRecords: 500,
    sasDir: join(dir, 'sas'),
    rulesFilePath: join(dir, 'project', 'frozen', 'rules.json'),
    identityKeys: { Account: ['Name'] },
    requiredFieldDefaults: { 'Contact.LastName': 'Contact {n}' },
    protectedOrgIds: ['00D000000000001AAA'],
  };
}

/** The file a person writes around the copied resource. */
function fileWith(yaml: string): unknown {
  const read = documentOf(`version: 1\nname: accounts-flow\n${yaml}`);
  if ('refusal' in read) throw new Error(read.refusal);
  return read.document;
}

describe('a frozen resource the panel copies, with the configuration it exports', () => {
  it('is checked as validate checks it: no refusal, no warning, the dataset pinned as it is', async () => {
    const project = join(dir, 'project');
    const datasetDir = await freezeDataset(join(dir, 'sas', 'dataset'), {
      accounts: 2,
      perAccount: 1,
      mark: 'file',
      version: '1.4.0',
    });
    const config = saved();
    const exported = frozenConfigFileOf(config, [project]);
    if (!('text' in exported)) throw new Error('nothing exported');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, exported.fileName), exported.text);

    const code = await frozenAsCodeOf(config, datasetDir, 'pool-1');
    if (!('yaml' in code)) throw new Error('no code');
    const checked = checkEnvFile(fileWith(code.yaml), project);
    if ('refusals' in checked) throw new Error(checked.refusals.map(refusalLine).join('\n'));

    // The folders the environment sets are not in the file: nothing to warn of.
    expect(checked.checked.warnings.map(refusalLine)).toEqual([]);
    const run = checked.checked.runs['frozen-account'];
    if (run?.kind !== 'frozen') throw new Error('no frozen run');
    expect(run.configFile).toBe('account.sandforge-frozen.json');
    // What the load writes by is what the panel saved.
    expect(run.config).toMatchObject({
      identityKeys: { Account: ['Name'] },
      requiredFieldDefaults: { 'Contact.LastName': 'Contact {n}' },
      rulesFilePath: 'frozen/rules.json',
    });
    expect(run.dataset.path).toEqual({ env: 'SANDFORGE_FROZEN_DATASET' });
    expect(await readFrozenDataset(datasetDir, run.dataset)).toEqual({
      digest: code.dataset.digest,
      version: '1.4.0',
    });
  });

  it('refuses the plan once a file of the dataset is touched, naming both digests', async () => {
    const datasetDir = await freezeDataset(join(dir, 'sas', 'dataset'), {
      accounts: 1,
      perAccount: 0,
      mark: 'touched',
    });
    const code = await frozenAsCodeOf(saved(), datasetDir, undefined);
    if (!('yaml' in code)) throw new Error('no code');
    writeFileSync(join(datasetDir, 'data', 'Account.json'), '[]');

    const read = await readFrozenDataset(datasetDir, { ...code.dataset, path: datasetDir });

    if (!('refusal' in read)) throw new Error('the touched dataset was taken');
    expect(read.refusal).toContain(`the file pins ${code.dataset.digest}`);
    expect(read.refusal).toMatch(/has the digest sha256:[0-9a-f]{64}/);
  });
});
