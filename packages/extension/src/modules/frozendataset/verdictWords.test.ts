import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import ts from 'typescript';

import { runNoteWords } from '@sandforge/shared';
import { afterEach, describe, expect, it } from 'vitest';

import { to18 } from '../../core/common/salesforceId.js';
import { writeCountingContract, type CountingContract } from './CountingContract.js';
import { notCheckedOf, datasetSince } from './datasetSince.js';
import { NonReidentificationControl } from './NonReidentificationControl.js';
import { PostLoadVerifier, type PostLoadVerifyOptions } from './PostLoadVerifier.js';
import { parsePseudonymRules } from './rulesFile.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import type { ExtractedDataset, FrozenDataset } from './types.js';

/** The keys the panel says a line by. */
const said = (line: string): string[] | undefined =>
  runNoteWords(line)?.words.map(({ key }) => key.replace(/^runNotes\./, ''));

const guard = new SasPathGuard(findRepoRoot(process.cwd()));
const folders: string[] = [];
const folder = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-verdict-words-'));
  folders.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of folders.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** What a contract expects of an object, and why some of its records did not go in. */
const entry = (
  expected: number,
  exclusionReasons: Record<string, number> = {},
  more: object = {},
): CountingContract['objects'][string] => {
  const excluded = Object.values(exclusionReasons).reduce((sum, n) => sum + n, 0);
  return {
    fromFiles: expected + excluded,
    exclusionReasons,
    excluded,
    added: 0,
    expected,
    ...more,
  };
};

/** The checks of a verification, by name, each as the keys the panel says it by. */
async function verdictOf(
  objects: CountingContract['objects'],
  counts: Record<string, number>,
  more: Partial<PostLoadVerifyOptions> = {},
  rows: (soql: string) => Array<Record<string, unknown>> = () => [],
): Promise<Record<string, string[] | undefined>> {
  const contractPath = writeCountingContract(guard, folder(), {
    version: 1,
    orgId: '00D-target',
    datasetVersion: '1.0.0',
    writtenAt: '2026-02-01T10:00:00.000Z',
    objects,
  });
  const verdict = await new PostLoadVerifier({
    orgAccess: {
      query: async (_org, soql) => rows(soql),
      count: async (_org, soql) => counts[/FROM (\w+)/.exec(soql)?.[1] ?? ''] ?? 0,
    },
    sasGuard: guard,
  }).verify({
    orgId: '00D-target',
    contractPath,
    measurementIntervalMs: 0,
    sleep: async () => {},
    ...more,
  });
  return Object.fromEntries(verdict.checks.map(({ name, detail }) => [name, said(detail)]));
}

const DATASET: FrozenDataset = {
  datasetVersion: '1.0.0',
  objects: [
    {
      objectApiName: 'Account',
      records: [
        { referenceId: 'Account-000001', fields: { ExternalId__c: 'ACC-1' } },
        { referenceId: 'Account-000002', fields: { ExternalId__c: 'ACC-2' } },
      ],
    },
  ],
  recordTypes: {},
  personContactSidecar: [
    { accountReferenceId: 'Account-000001', contactReferenceId: 'Contact-000001' },
  ],
} as unknown as FrozenDataset;
const MAPPING = new Map([
  ['Account-000001', '001000000000001AAA'],
  ['Account-000002', '001000000000002AAA'],
  ['Contact-000001', '003000000000001AAA'],
]);

describe('what a verification of a load found, as the panel is told it', () => {
  it('words the checks of a load that wrote everything and is still all there', async () => {
    expect(
      await verdictOf(
        { Account: entry(2) },
        { Account: 2 },
        {
          dataset: DATASET,
          mapping: MAPPING,
          mandatoryLookups: { Contact: ['AccountId'] },
          presenceKeys: { Account: 'ExternalId__c' },
        },
        (soql) =>
          soql.includes('PersonContactId')
            ? [{ Id: '001000000000001AAA', PersonContactId: '003000000000001AAA' }]
            : soql.includes('ExternalId__c')
              ? [{ ExternalId__c: 'ACC-1' }, { ExternalId__c: 'ACC-2' }]
              : [],
      ),
    ).toEqual({
      stability: ['verdict.stable'],
      counts: ['verdict.countsMatch'],
      load: ['verdict.allIn'],
      orphans: ['verdict.noOrphan'],
      personcontact: ['verdict.contactsHeld'],
      presence: ['verdict.keysPresent'],
    });
  });

  it('words what was refused, held back, not loadable, and gone since', async () => {
    const checks = await verdictOf(
      {
        Account: entry(0, { 'dml-failed': 3 }),
        Contract: entry(0, { 'dml-failed': 125 }),
        Contact: entry(10, { 'parent-refused': 130 }),
        SlaProcess: entry(0, { 'object-not-loaded': 1 }),
      },
      { Contact: 9 },
    );
    expect(checks.counts).toEqual(['verdict.countsDiffer']);
    expect(checks.load).toEqual([
      'verdict.notLoaded',
      'verdict.wroteNoneOf',
      'verdict.wrotePartOf',
      'verdict.gone',
      'verdict.notLoadable',
    ]);
  });

  it('words a load that wrote all it had to, part of it gone since or never loadable', async () => {
    expect(
      (await verdictOf({ Account: entry(2), Contact: entry(3) }, { Account: 1, Contact: 1 })).load,
    ).toEqual(['verdict.allInThenGone']);
    expect(
      (
        await verdictOf(
          { Account: entry(2), SlaProcess: entry(0, { 'object-not-loaded': 1 }) },
          { Account: 1 },
        )
      ).load,
    ).toEqual(['verdict.allInThenGone', 'verdict.notLoadable']);
    expect(
      (
        await verdictOf(
          { Account: entry(2), SlaProcess: entry(0, { 'object-not-loaded': 1 }) },
          { Account: 2 },
        )
      ).load,
    ).toEqual(['verdict.allIn', 'verdict.notLoadable']);
  });

  it('words the lookups that point at nothing, and those left empty', async () => {
    const orphans = (soql: string): Array<Record<string, unknown>> =>
      / WHERE .*AccountId = null/.test(soql)
        ? [{ Id: '003000000000001AAA' }, { Id: '003000000000002AAA' }]
        : [];
    const left = { parentNotLoaded: { ReportsToId: ['Contact-000009'] } };
    const lookups = { mandatoryLookups: { Contact: ['AccountId'] } };
    const counts = { Contact: 2 };
    expect((await verdictOf({ Contact: entry(2) }, counts, lookups, orphans)).orphans).toEqual([
      'verdict.orphans',
    ]);
    expect((await verdictOf({ Contact: entry(2, {}, left) }, counts, lookups)).orphans).toEqual([
      'verdict.leftEmpty',
    ]);
    expect(
      (await verdictOf({ Contact: entry(2, {}, left) }, counts, lookups, orphans)).orphans,
    ).toEqual(['verdict.orphans', 'verdict.leftEmpty']);
  });

  it('words the contacts and the keys the org lacks, and readings that never agree', async () => {
    const checks = await verdictOf(
      { Account: entry(2) },
      { Account: 2 },
      { dataset: DATASET, mapping: MAPPING, presenceKeys: { Account: 'ExternalId__c' } },
      (soql) =>
        soql.includes('PersonContactId')
          ? [{ Id: '001000000000001AAA', PersonContactId: '003000000000009AAA' }]
          : [],
    );
    expect(checks.personcontact).toEqual(['verdict.contactsMissing']);
    expect(checks.presence).toEqual(['verdict.keysMissing']);
    let reading = 0;
    const contractPath = writeCountingContract(guard, folder(), {
      version: 1,
      orgId: '00D-target',
      datasetVersion: '1.0.0',
      writtenAt: '2026-02-01T10:00:00.000Z',
      objects: { Account: entry(2) },
    });
    const verdict = await new PostLoadVerifier({
      orgAccess: { query: async () => [], count: async () => ++reading },
      sasGuard: guard,
    }).verify({
      orgId: '00D-target',
      contractPath,
      measurementIntervalMs: 0,
      sleep: async () => {},
    });
    expect(said(verdict.checks[0].detail)).toEqual(['verdict.unstable']);
  });

  it('words the checks not made for a dataset that is no longer the one loaded', async () => {
    const dir = folder();
    const load = { datasetDir: dir, datasetDigest: 'another', personContacts: { a: 'b' } };
    const gone = await datasetSince(load as never);
    expect(gone).toBeDefined();
    const { presence, personAccounts } = notCheckedOf(gone!, load as never);
    expect([presence, personAccounts].map((line) => said(line ?? ''))).toEqual([
      ['verdict.keysDatasetGone'],
      ['verdict.personsDatasetGone'],
    ]);
    const since = 'Not checked: the dataset was extracted again since this load, so its';
    const then = 'cannot be checked. Load the new dataset to verify it.';
    expect(said(`${since} presence keys ${then}`)).toEqual(['verdict.keysSinceExtracted']);
    expect(said(`${since} person accounts ${then}`)).toEqual(['verdict.personsSinceExtracted']);
  });
});

describe('what the control of a dataset found, as the panel is told it', () => {
  const ID = to18('001A000000aaaaA');
  const OTHER = to18('001A000000zzzzZ');
  const extracted: ExtractedDataset = {
    asOf: '2026-08-01T00:00:00Z',
    unboundedObjects: [],
    fileFields: {},
    recordTypeMap: [],
    objects: [
      {
        objectApiName: 'Account',
        records: [
          {
            referenceId: 'Account-000001',
            sourceId: ID,
            fields: {
              Id: ID,
              Name: 'Acme Corp',
              Site: 'Northern site',
              Phone: '+33139980001',
              Birth__c: '1980-05-14',
              Description: 'Call Acme Corp',
            },
          },
          { referenceId: 'Account-000002', sourceId: OTHER, fields: { Id: OTHER, Name: 'Bravo' } },
        ],
      },
    ],
  };
  const rules = parsePseudonymRules({
    rulesVersion: '1.0.0',
    rules: {
      'Account.Name': { generator: 'companyName' },
      'Account.Site': { generator: 'contractNumber' },
      'Account.Phone': { generator: 'phoneE164' },
      'Account.Birth__c': { generator: 'dateMonthStart' },
      'Account.Description': { generator: 'redact' },
      'Account.AccountNumber': { generator: 'contractNumber' },
    },
  });

  it('words every kind of value left in it', () => {
    const report = new NonReidentificationControl().run(
      extracted,
      {
        datasetVersion: '1.0.0',
        objects: [
          {
            objectApiName: 'Account',
            records: [
              {
                referenceId: 'Account-000001',
                fields: {
                  Name: 'Acme Corp',
                  Site: 'S-1',
                  AccountNumber: 'Northern site',
                  Phone: 'not a number',
                  Birth__c: '1980-05-14',
                  Fax: 'left over',
                  Rating: OTHER,
                  Description: `Northern site, someone@acme.test, about ${OTHER}`,
                },
              },
            ],
          },
        ],
        recordTypes: {},
        personContactSidecar: [],
      } as unknown as FrozenDataset,
      rules,
    );
    const details = report.checks.flatMap((check) => check.violations.map(({ detail }) => detail));
    expect(details.filter((detail) => said(detail) === undefined)).toEqual([]);
    expect([...new Set(details.flatMap((detail) => said(detail) ?? []))].sort()).toEqual([
      'control.emailInText',
      'control.format',
      'control.idInText',
      'control.idLeft',
      'control.notCleared',
      'control.ownValueLeft',
      'control.recordMissing',
      'control.tooPrecise',
      'control.valueInAnother',
      'control.valueInText',
    ]);
  });

  it('words every sentence it says of a value left, whatever finds it', () => {
    const file = path.join(__dirname, 'NonReidentificationControl.ts');
    const source = ts.createSourceFile(
      file,
      fs.readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const details: string[] = [];
    /** What an expression says, each of its forms, a field or a rule in each hole. */
    const read = (node: ts.Expression): void => {
      if (ts.isConditionalExpression(node)) {
        read(node.whenTrue);
        read(node.whenFalse);
      } else if (ts.isTemplateExpression(node)) {
        details.push(
          node.head.text + node.templateSpans.map((span) => `redact${span.literal.text}`).join(''),
        );
      } else {
        details.push(ts.isStringLiteralLike(node) ? node.text : `not read: ${node.getText()}`);
      }
    };
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && node.name.getText() === 'detail') {
        read(node.initializer);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(details.length).toBeGreaterThan(14);
    expect(details.filter((detail) => said(detail) === undefined)).toEqual([]);
    // Each by its own words, never by those of another.
    expect(said('an IBAN, a phone number left in the redacted text')).toEqual([
      'control.numberInText',
    ]);
    expect(new Set(details.flatMap((detail) => said(detail) ?? [])).size).toBe(16);
  });
});

describe('why a selection kept no record, as the panel is told it', () => {
  it.each([
    ['no candidate record', 'selection.noCandidate'],
    ['no record matches the edge-case marker', 'selection.noEdgeCase'],
    ['no healthy candidate among the 5 probed (limit 25)', 'selection.noHealthy'],
    [
      'no healthy candidate among the 5 probed (limit 25) — last: no Quote record in this dossier',
      'selection.noHealthyLast',
    ],
    ['no Quote record in this dossier', 'selection.noneInDossier'],
    ['extraction failed: INVALID_FIELD: No such column', 'selection.extractionFailed'],
  ])('says: %s', (line, key) => {
    expect(said(line)).toEqual([key]);
  });
});
