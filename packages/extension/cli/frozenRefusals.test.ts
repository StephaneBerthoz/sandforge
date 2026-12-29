import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SasPathGuard } from '../src/modules/frozendataset/SasPathGuard.js';
import {
  datasetInRepositoryRefusal,
  loadProductionRefusal,
  loadStagingRefusal,
  newSasInRepositoryRefusal,
  sasInRepositoryRefusal,
} from './frozenRefusals.js';
import { productionTargetRefusal } from './targetKind.js';

const ORG = '00D000000000009AAA';

describe('loadStagingRefusal', () => {
  it('refuses a load into a sandbox marked Staging, and says how the mark comes off', () => {
    expect(loadStagingRefusal('UAT')).toEqual({
      code: 'STAGING_ORG',
      message:
        'UAT is a sandbox marked Staging, which may hold real data. A frozen dataset is loaded ' +
        'into none: pick another sandbox, or, if this one holds no real data, untick Staging in ' +
        'its Edit dialog on the Organizations page. Nothing was written.',
    });
  });
});

describe('loadProductionRefusal', () => {
  it('refuses a production org in the words Seed and Sync refuse one with, under PRODUCTION_TARGET', () => {
    const refused = loadProductionRefusal('TGT', {
      id: ORG,
      orgType: 'Production',
      edition: 'Enterprise Edition',
    });

    expect(refused).toEqual({
      code: 'PRODUCTION_TARGET',
      message: productionTargetRefusal(
        'TGT',
        { id: ORG, sandbox: false, edition: 'Enterprise Edition' },
        { tool: 'sandforge frozen', action: 'write', readOnly: '--dry-run' },
      ),
    });
    expect(refused?.message).toContain('Nothing was written; --dry-run, which only reads');
  });

  it('lets a sandbox and a Developer Edition org through', () => {
    expect(loadProductionRefusal('TGT', { id: ORG, orgType: 'Sandbox' })).toBeUndefined();
    expect(
      loadProductionRefusal('TGT', {
        id: ORG,
        orgType: 'Developer',
        edition: 'Developer Edition',
      }),
    ).toBeUndefined();
  });

  it('refuses an org that says it is no sandbox and names no edition', () => {
    expect(loadProductionRefusal('TGT', { id: ORG, orgType: 'Production' })?.code).toBe(
      'PRODUCTION_TARGET',
    );
  });
});

describe('datasetInRepositoryRefusal', () => {
  const root = join(tmpdir(), 'checkout');
  const guard = new SasPathGuard(root);

  it('refuses a dataset inside the repository under the code of a sas there', () => {
    const refused = datasetInRepositoryRefusal(join(root, 'dataset'), guard);

    expect(refused?.code).toBe('SAS_PATH_REFUSED');
    expect(refused?.message).toContain(
      `Refusing output path inside the repository: ${join(root, 'dataset')}`,
    );
    expect(refused?.message).toContain(
      'Nothing was read or written there: give --dataset, or the configuration’s datasetDir, ' +
        'a folder outside it.',
    );
  });

  it('lets a dataset outside it through', () => {
    expect(datasetInRepositoryRefusal(join(tmpdir(), 'dataset'), guard)).toBeUndefined();
  });
});

describe('sasInRepositoryRefusal', () => {
  const root = join(tmpdir(), 'checkout');
  const guard = new SasPathGuard(root);

  it('refuses a sas inside the repository under SAS_PATH_REFUSED, and says nothing was made', () => {
    const refused = sasInRepositoryRefusal(join(root, 'exports', 'sas'), guard);

    expect(refused?.code).toBe('SAS_PATH_REFUSED');
    expect(refused?.message).toContain(
      `Refusing output path inside the repository: ${join(root, 'exports', 'sas')}`,
    );
    expect(refused?.message).toContain(
      'Nothing was created there: give --sas-dir, or the configuration’s sasDir, a folder outside it.',
    );
  });

  it('lets a sas outside it through', () => {
    expect(sasInRepositoryRefusal(join(tmpdir(), 'sas'), guard)).toBeUndefined();
  });

  describe('run from a folder no repository holds', () => {
    const made: string[] = [];
    afterEach(() => {
      vi.restoreAllMocks();
      for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
    });

    it('refuses neither a sas nor a dataset with the guard it finds itself', () => {
      const outside = mkdtempSync(join(tmpdir(), 'sandforge-no-repo-'));
      made.push(outside);
      vi.spyOn(process, 'cwd').mockReturnValue(outside);

      expect(sasInRepositoryRefusal(join(outside, 'sas'))).toBeUndefined();
      expect(datasetInRepositoryRefusal(join(outside, 'dataset'))).toBeUndefined();
    });
  });
});

describe('newSasInRepositoryRefusal', () => {
  const made: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A repository the command does not run from. */
  function repository(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'sandforge-other-repo-')));
    made.push(root);
    mkdirSync(join(root, '.git'));
    return root;
  }

  it.each(['select', 'extract', 'load'])(
    'refuses %s a sas inside another repository, and names where to keep it',
    (step) => {
      const root = repository();

      const refused = newSasInRepositoryRefusal(join(root, 'sas'), step);

      expect(refused?.code).toBe('SAS_PATH_REFUSED');
      expect(refused?.message).toContain(`${join(root, 'sas')} (repo root: ${root})`);
      expect(refused?.message).toContain(
        'Nothing was created there: give --sas-dir, or the configuration’s sasDir, a folder ' +
          'outside any repository.',
      );
      // What it says to do.
      expect(newSasInRepositoryRefusal(join(tmpdir(), 'sandforge-sas'), step)).toBeUndefined();
    },
  );

  it.each(['status', 'verify', 'remove', 'rules'])('lets %s read the one kept there', (step) => {
    expect(newSasInRepositoryRefusal(join(repository(), 'sas'), step)).toBeUndefined();
  });

  it('lets a load of an environment into the state folder it keeps, in a checkout too', () => {
    const root = repository();
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(root, '.sandforge'));

    expect(
      newSasInRepositoryRefusal(join(root, '.sandforge', 'env', 'frozen', 'people'), 'load'),
    ).toBeUndefined();
  });
});
