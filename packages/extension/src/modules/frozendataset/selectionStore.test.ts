import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { findRepoRoot, InsideRepoPathError, SasPathGuard } from './SasPathGuard.js';
import {
  readSelectionFromSas,
  SELECTION_FILE_NAME,
  writeSelectionToSas,
} from './selectionStore.js';
import type { CoverageSelectionResult } from './CoverageMatrixSelector.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-sel-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const sampleSelection: CoverageSelectionResult = {
  roots: [
    {
      rootRecordId: '001SOURCEID000001',
      combinationKey: 'prestation=RC',
      axisValues: { prestation: 'RC' },
    },
  ],
  uncovered: [],
  volumetry: { measured: { Dossier__c: 1 }, total: 1, budgetMax: 2500 },
  selectedAt: '2026-08-03T09:00:00.000Z',
};

describe('selectionStore', () => {
  it('writes the retained-ID list to the sas and reads it back', async () => {
    const dir = makeTmpDir();
    const guard = new SasPathGuard(path.join(dir, 'fake-repo'));
    const written = await writeSelectionToSas(dir, sampleSelection, guard);
    expect(path.basename(written)).toBe(SELECTION_FILE_NAME);
    expect(fs.existsSync(written)).toBe(true);
    await expect(readSelectionFromSas(dir, guard)).resolves.toEqual(sampleSelection);
  });

  // The list holds the source org's record Ids: no other local user reads it.
  it.skipIf(process.platform === 'win32')(
    'makes the sas and the list their owner’s alone, and leaves a sas it is given with its mode',
    async () => {
      const modeOf = (target: string): number => fs.statSync(target).mode & 0o777;
      const dir = makeTmpDir();
      const guard = new SasPathGuard(path.join(dir, 'fake-repo'));
      const made = path.join(dir, 'sas');
      const given = path.join(dir, 'team-sas');
      fs.mkdirSync(given, { mode: 0o755 });
      fs.chmodSync(given, 0o755);

      const inMade = await writeSelectionToSas(made, sampleSelection, guard);
      const inGiven = await writeSelectionToSas(given, sampleSelection, guard);

      expect(modeOf(made)).toBe(0o700);
      expect(modeOf(inMade)).toBe(0o600);
      expect(modeOf(given)).toBe(0o755);
      expect(modeOf(inGiven)).toBe(0o600);
    },
  );

  it('refuses to write the ID list inside the repository', async () => {
    const guard = new SasPathGuard();
    const insideRepo = path.join(findRepoRoot(process.cwd()), 'frozen-export');
    await expect(writeSelectionToSas(insideRepo, sampleSelection, guard)).rejects.toThrow(
      InsideRepoPathError,
    );
    expect(fs.existsSync(insideRepo)).toBe(false);
  });

  it('refuses to read a selection from inside the repository', async () => {
    const guard = new SasPathGuard();
    await expect(readSelectionFromSas(findRepoRoot(process.cwd()), guard)).rejects.toThrow(
      InsideRepoPathError,
    );
  });
});
