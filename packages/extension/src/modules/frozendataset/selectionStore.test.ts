import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { findRepoRoot, InsideRepoPathError, SasPathGuard } from './SasPathGuard.js';
import {
  readSelectionFor,
  readSelectionFromSas,
  rootsNotReadOf,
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

describe('a selection held to its source', () => {
  const source = { sourceOrgId: 'org-1', rootObject: 'Dossier__c' };
  const nameOf = (orgId: string): string => ({ 'org-1': 'UAT', 'org-2': 'QA' })[orgId] ?? orgId;

  async function kept(made?: typeof source) {
    const dir = makeTmpDir();
    const guard = new SasPathGuard(path.join(dir, 'fake-repo'));
    await writeSelectionToSas(dir, sampleSelection, guard, made);
    return (wanted: typeof source) => readSelectionFor(dir, wanted, nameOf, guard);
  }

  it('reads it for the org and the root object it was made of', async () => {
    const readFor = await kept(source);
    await expect(readFor(source)).resolves.toEqual(sampleSelection);
  });

  it('refuses it in another org, naming both, and what to do', async () => {
    const readFor = await kept(source);
    await expect(readFor({ ...source, sourceOrgId: 'org-2' })).rejects.toMatchObject({
      code: 'SELECTION_OF_ANOTHER_SOURCE',
      params: { selectionOrgId: 'org-1' },
      message:
        "The selection kept was made in UAT, not in QA, and its root records are that org's. " +
        'Nothing was written. Run the selection again in QA, or name UAT as the source.',
    });
  });

  it('says how to find the alias of an org it knows by its Organization Id alone, which sf takes for no org', async () => {
    // A command line knows the org it was given: the one of the selection has no name there.
    const readFor = await kept({ ...source, sourceOrgId: 'org-9' });
    await expect(readFor(source)).rejects.toMatchObject({
      code: 'SELECTION_OF_ANOTHER_SOURCE',
      message:
        'The selection kept was made in another org (Organization Id org-9), not in UAT, and its ' +
        "root records are that org's. Nothing was written. Run the selection again in UAT, or " +
        'give the org it was made in as the source, by its alias: "sf org list" shows the ' +
        'Organization Id beside each.',
    });
  });

  it('refuses it for another root object', async () => {
    const readFor = await kept(source);
    await expect(readFor({ ...source, rootObject: 'Case' })).rejects.toMatchObject({
      code: 'SELECTION_OF_ANOTHER_SOURCE',
      params: { selectionObject: 'Dossier__c', rootObject: 'Case' },
    });
  });

  it('takes a file written before its source was kept', async () => {
    const readFor = await kept();
    await expect(readFor(source)).resolves.toEqual(sampleSelection);
  });

  it('counts the roots an extraction did not read, and refuses when it read none', () => {
    const read = (...ids: string[]) => [
      { objectApiName: 'Dossier__c', records: ids.map((sourceId) => ({ sourceId })) },
      { objectApiName: 'Case', records: [{ sourceId: 'c' }] },
    ];
    expect(rootsNotReadOf(['a', 'b'], 'Dossier__c', read('a', 'b', 'parent'))).toBeUndefined();
    expect(rootsNotReadOf(['a', 'b', 'c'], 'Dossier__c', read('b'))).toEqual({ missing: 2, of: 3 });
    for (const objects of [read(), read('parent'), []]) {
      expect(() => rootsNotReadOf(['a', 'b'], 'Dossier__c', objects)).toThrow(
        expect.objectContaining({ code: 'SELECTION_ROOTS_GONE', params: { roots: 2 } }),
      );
    }
  });
});
