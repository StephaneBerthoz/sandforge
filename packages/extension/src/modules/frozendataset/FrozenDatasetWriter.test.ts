import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DeterministicPseudonymizer } from './DeterministicPseudonymizer.js';
import { FrozenDatasetAnonymizer } from './FrozenDatasetAnonymizer.js';
import {
  ControlNotPassedError,
  FrozenDatasetWriter,
  PLATFORM_RECORDS_FILE_NAME,
} from './FrozenDatasetWriter.js';
import { buildFrozenManifest } from './manifest.js';
import { NonReidentificationControl } from './NonReidentificationControl.js';
import { parsePseudonymRules } from './rulesFile.js';
import { findRepoRoot, InsideRepoPathError, SasPathGuard } from './SasPathGuard.js';
import { isValidSalesforceId18, to18 } from '../../core/common/salesforceId.js';
import type { ExtractedDataset } from './types.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-writer-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const SRC_ACCOUNT = to18('001A000000aaaaA');
const SRC_CONTACT = to18('003A000000ccccC');
const NOW = new Date('2026-08-03T12:00:00Z');

const rules = parsePseudonymRules({
  rulesVersion: '1.0.0',
  rules: {
    'Account.Name': { generator: 'companyName' },
    'Contact.LastName': { generator: 'lastName' },
    'Contact.Email': { generator: 'email' },
  },
});

/** Real pipeline fixture: extract-shaped raw data → anonymize → control. */
function runPipeline() {
  const extracted: ExtractedDataset = {
    asOf: '2026-08-01T00:00:00Z',
    unboundedObjects: [],
    fileFields: {},
    recordTypeMap: [
      {
        id: to18('012A000000bbbbB'),
        sobjectType: 'Account',
        developerName: 'Business',
        name: 'Professionnel',
      },
    ],
    objects: [
      {
        objectApiName: 'Account',
        records: [
          {
            referenceId: 'Account-000001',
            sourceId: SRC_ACCOUNT,
            fields: {
              Id: SRC_ACCOUNT,
              Name: 'Acme Assistance',
              RecordTypeId: to18('012A000000bbbbB'),
              PersonContactId: SRC_CONTACT,
            },
          },
        ],
      },
      {
        objectApiName: 'Contact',
        records: [
          {
            referenceId: 'Contact-000001',
            sourceId: SRC_CONTACT,
            fields: {
              Id: SRC_CONTACT,
              LastName: 'Dupont',
              Email: 'jean.dupont@example.com',
              AccountId: SRC_ACCOUNT,
            },
          },
        ],
      },
    ],
  };
  const pseudonymizer = new DeterministicPseudonymizer('writer-test-salt');
  const frozen = new FrozenDatasetAnonymizer().anonymize({
    extracted,
    rules,
    pseudonymizer,
    datasetVersion: '1.0.0',
  });
  const control = new NonReidentificationControl().run(extracted, frozen, rules, {
    author: 'qa-bot',
    now: () => NOW,
  });
  const manifest = buildFrozenManifest({
    version: '1.0.0',
    source: { orgId: '00DFAKEORGID', decisionDate: '2026-08-01' },
    saltFingerprint: pseudonymizer.saltFingerprint,
    rulesVersion: rules.rulesVersion,
    volumetry: {
      budgetMax: 2500,
      measured: { Account: 1, Contact: 1 },
      measuredAt: NOW.toISOString(),
    },
    nonReidentification: control,
    author: 'qa-bot',
    now: () => NOW,
  });
  return { extracted, frozen, control, manifest };
}

describe('FrozenDatasetWriter', () => {
  it('writes manifest, per-object data, record-types and sidecar on PASS', async () => {
    const dir = makeTmpDir();
    const { frozen, control, manifest } = runPipeline();
    expect(control.passed).toBe(true);

    const writer = new FrozenDatasetWriter(new SasPathGuard(path.join(dir, 'fake-repo')));
    const result = await writer.write(path.join(dir, 'dataset'), frozen, manifest, control);

    expect(fs.existsSync(path.join(result.dir, 'manifest.json'))).toBe(true);
    expect(fs.existsSync(path.join(result.dir, 'data', 'Account.json'))).toBe(true);
    expect(fs.existsSync(path.join(result.dir, 'data', 'Contact.json'))).toBe(true);
    expect(fs.existsSync(path.join(result.dir, 'record-types.json'))).toBe(true);
    expect(fs.existsSync(path.join(result.dir, 'personcontact-sidecar.json'))).toBe(true);

    const accountData = JSON.parse(
      fs.readFileSync(path.join(result.dir, 'data', 'Account.json'), 'utf8'),
    );
    expect(accountData.records[0].referenceId).toBe('Account-000001');
    const sidecar = JSON.parse(
      fs.readFileSync(path.join(result.dir, 'personcontact-sidecar.json'), 'utf8'),
    );
    expect(sidecar).toEqual([
      { accountReferenceId: 'Account-000001', contactReferenceId: 'Contact-000001' },
    ]);
  });

  it.skipIf(process.platform === 'win32')(
    'makes the dataset, its data folder and each file it writes their owner’s alone, and leaves a dataset folder it is given with its mode',
    async () => {
      const modeOf = (target: string): number => fs.statSync(target).mode & 0o777;
      const dir = makeTmpDir();
      const { frozen, control, manifest } = runPipeline();
      const writer = new FrozenDatasetWriter(new SasPathGuard(path.join(dir, 'fake-repo')));
      const given = path.join(dir, 'team-dataset');
      fs.mkdirSync(given, { mode: 0o755 });
      fs.chmodSync(given, 0o755);

      const made = await writer.write(path.join(dir, 'dataset'), frozen, manifest, control);
      const inGiven = await writer.write(given, frozen, manifest, control);

      expect(modeOf(made.dir)).toBe(0o700);
      expect(modeOf(path.join(made.dir, 'data'))).toBe(0o700);
      expect(modeOf(given)).toBe(0o755);
      expect(modeOf(path.join(given, 'data'))).toBe(0o700);
      const files = [...made.files, ...inGiven.files];
      expect(files.length).toBeGreaterThanOrEqual(12);
      for (const file of files) expect([file, modeOf(file)]).toEqual([file, 0o600]);
    },
  );

  it('writes a dataset whole: an object an earlier version carried is gone', async () => {
    // The loader reads every file of data/: one left by an earlier version
    // would be loaded as part of this one.
    const dir = makeTmpDir();
    const { frozen, control, manifest } = runPipeline();
    const writer = new FrozenDatasetWriter(new SasPathGuard(path.join(dir, 'fake-repo')));
    const target = path.join(dir, 'dataset');
    fs.mkdirSync(path.join(target, 'data'), { recursive: true });
    fs.writeFileSync(path.join(target, 'data', 'QuoteDocument.json'), '{"records":[]}\n');
    fs.writeFileSync(path.join(target, 'data', 'notes.txt'), 'not ours to remove\n');

    await writer.write(target, frozen, manifest, control);

    expect(fs.readdirSync(path.join(target, 'data')).sort()).toEqual([
      'Account.json',
      'Contact.json',
      'notes.txt',
    ]);
  });

  it('leaves no manifest when it stops before its last file, over a dataset frozen before too', async () => {
    // Written first, the manifest made a dataset of whatever files stood
    // beside it: a load took them for the whole.
    const dir = makeTmpDir();
    const { frozen, control, manifest } = runPipeline();
    const writer = new FrozenDatasetWriter(new SasPathGuard(path.join(dir, 'fake-repo')));
    const target = path.join(dir, 'dataset');
    await writer.write(target, frozen, manifest, control);
    expect(fs.existsSync(path.join(target, 'manifest.json'))).toBe(true);

    // The last object cannot be written: its folder does not exist.
    const stopping = {
      ...frozen,
      objects: [...frozen.objects, { objectApiName: 'No/Folder', records: [] }],
    };
    await expect(writer.write(target, stopping, manifest, control)).rejects.toThrow();

    expect(fs.existsSync(path.join(target, 'data', 'Account.json'))).toBe(true);
    expect(fs.existsSync(path.join(target, 'manifest.json'))).toBe(false);
  });

  it('names the standard price book for the load to match', async () => {
    const dir = makeTmpDir();
    const { frozen, control, manifest } = runPipeline();
    const writer = new FrozenDatasetWriter(new SasPathGuard(path.join(dir, 'fake-repo')));

    const result = await writer.write(
      path.join(dir, 'dataset'),
      { ...frozen, standardPricebook: 'Pricebook2-000001' },
      manifest,
      control,
    );

    expect(
      JSON.parse(fs.readFileSync(path.join(result.dir, PLATFORM_RECORDS_FILE_NAME), 'utf8')),
    ).toEqual({ standardPricebook: 'Pricebook2-000001' });
  });

  it('keeps data files compact, and the manifest readable', async () => {
    const dir = makeTmpDir();
    const { frozen, control, manifest } = runPipeline();

    const writer = new FrozenDatasetWriter(new SasPathGuard(path.join(dir, 'fake-repo')));
    const result = await writer.write(path.join(dir, 'dataset'), frozen, manifest, control);

    // Records are read back by the loader, never by hand: one line each,
    // instead of an indented file that costs both bytes and time to write.
    for (const name of ['Account.json', 'Contact.json']) {
      const content = fs.readFileSync(path.join(result.dir, 'data', name), 'utf8');
      expect(content.trimEnd()).not.toContain('\n');
    }
    // The manifest is the human-read artifact — it stays indented.
    expect(fs.readFileSync(path.join(result.dir, 'manifest.json'), 'utf8')).toContain('\n  ');
  });

  it('refuses to write anything on control FAIL', async () => {
    const dir = makeTmpDir();
    const { frozen, manifest } = runPipeline();
    const failedControl = {
      passed: false,
      checks: [
        {
          name: 'substitution' as const,
          passed: false,
          violations: [
            {
              check: 'substitution' as const,
              objectApiName: 'Account',
              referenceId: 'Account-000001',
              field: 'Name',
              detail: 'original value still present',
            },
          ],
        },
        { name: 'clear-empty' as const, passed: true, violations: [] },
        { name: 'formats' as const, passed: true, violations: [] },
        { name: 'no-residual-id' as const, passed: true, violations: [] },
      ],
      author: 'qa-bot',
      checkedAt: NOW.toISOString(),
    };
    const writer = new FrozenDatasetWriter(new SasPathGuard(path.join(dir, 'fake-repo')));
    const outDir = path.join(dir, 'dataset-fail');
    await expect(writer.write(outDir, frozen, manifest, failedControl)).rejects.toThrow(
      ControlNotPassedError,
    );
    // Nothing was written — nothing can be versioned.
    expect(fs.existsSync(outDir)).toBe(false);
  });

  it('refuses an output directory inside the repository even on PASS', async () => {
    const { frozen, control, manifest } = runPipeline();
    const guard = new SasPathGuard();
    const writer = new FrozenDatasetWriter(guard);
    const insideRepo = path.join(findRepoRoot(process.cwd()), 'frozen-dataset-out');
    await expect(writer.write(insideRepo, frozen, manifest, control)).rejects.toThrow(
      InsideRepoPathError,
    );
    expect(fs.existsSync(insideRepo)).toBe(false);
  });

  it('non-leak: no original value and no source ID appears in any written artifact', async () => {
    const dir = makeTmpDir();
    const { extracted, frozen, control, manifest } = runPipeline();
    const writer = new FrozenDatasetWriter(new SasPathGuard(path.join(dir, 'fake-repo')));
    const result = await writer.write(path.join(dir, 'dataset'), frozen, manifest, control);

    const originalValues = [
      'Acme Assistance',
      'Dupont',
      'jean.dupont@example.com',
      SRC_ACCOUNT,
      SRC_CONTACT,
    ];
    for (const file of result.files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const value of originalValues) {
        expect(content).not.toContain(value);
      }
      // Defense in depth: no checksum-valid 18-char string anywhere.
      for (const token of content.match(/[a-zA-Z0-9]{18}/g) ?? []) {
        expect(isValidSalesforceId18(token)).toBe(false);
      }
    }
    // Sanity: the fixture DID contain those values before anonymization.
    expect(JSON.stringify(extracted)).toContain('Acme Assistance');
  });
});
