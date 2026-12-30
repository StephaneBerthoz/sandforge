import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { EnvSeedResource } from '@sandforge/shared';

vi.mock('../../../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
vi.mock('../../sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('../../sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async () => ({
      objectsRead: [],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  })),
}));
vi.mock('../../../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../../../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));

import { makeConn } from '../../sfSession.js';
import { removalOrg } from '../../../src/modules/forge/ForgeRunRemoval.js';
import { MemoryRemovalOrg } from '../../../src/test/memoryRemovalOrg.js';
import { main, parseArgs, parseRemoveArgs } from '../../sandforge-seed.js';
import { ORG_REACTION_MOST } from '../../../src/modules/audit/orgReaction.js';
import { ANSWER_EXCERPT_CHARS, StepAnswerError } from './common.js';
import {
  SEED_SCRIPT,
  type SeedDryRunAnswer,
  readSeedDryRun,
  readSeedPreview,
  readSeedRemoval,
  readSeedRun,
  readSeedVerify,
  seedApplyLine,
  seedDryRunCount,
  seedDryRunLine,
  seedPreviewLine,
  seedRemoveLine,
  seedRunCount,
  seedRunOfResource,
  seedVerificationShortOf,
  seedWritten,
  type SeedRunAnswer,
} from './seed.js';

/*
 * A seed resource's lines are read by the seed's own parsers, and its
 * answers are read off what the seed itself prints: each reader here is fed
 * the output of `sandforge-seed`'s `main`, run in this process against an org
 * in memory, so a field the script renames or drops fails here first.
 */

const ORG_ID = '00D000000000002AAA';
const RUN_ID = 'env-demo-assets-1-00000000-0000-4000-8000-000000000001';

const seedLine = (args: readonly string[]): string[] => ['node', 'sandforge-seed.ts', ...args];

/** Asset, as the fake org describes it: a name to fill, nothing else required. */
const ASSET = {
  name: 'Asset',
  createable: true,
  recordTypeInfos: [],
  fields: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: 'Name', type: 'string', createable: true, nillable: false, length: 80 },
  ].map((f) => ({ referenceTo: [], defaultedOnCreate: false, picklistValues: [], ...f })),
};

/** A sandbox that takes every Asset it is sent through REST and runs nothing as they go in. */
function fakeOrg(): void {
  let made = 0;
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const conn = {
    sobject: () => ({
      describe: async () => ASSET,
      create: async (records: unknown[]) =>
        records.map(() => ({ success: true, id: `02i${String(made++).padStart(12, '0')}AAA` })),
    }),
    describe: async () => ASSET,
    describeGlobal: async () => ({ sobjects: [{ name: 'Asset', createable: true }] }),
    query: async (soql: string) =>
      soql.includes('FROM Organization') ? page([{ Id: ORG_ID, IsSandbox: true }]) : page([]),
    tooling: { query: async () => page([]) },
    request: async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      SingleEmail: { Max: 5_000, Remaining: 5_000 },
    }),
  };
  vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
}

let dir: string;
let templateFile: string;
let stdout: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-steps-'));
  templateFile = join(dir, 'assets.template.json');
  writeFileSync(
    templateFile,
    JSON.stringify({
      name: 'SFENV assets',
      strategy: 'faker',
      objects: [
        {
          objectApiName: 'Asset',
          recordCount: 3,
          fieldRules: [
            { fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'SFENV asset' } },
          ],
          excludedFields: [],
          insertOrder: 0,
        },
      ],
    }),
  );
  stdout = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

describe('a seed resource’s lines', () => {
  it('gives a run the template file, the run id and the seed, its summary on stdout and a partial run failed', () => {
    const line = seedApplyLine({ target: 'TGT', templateFile, runId: RUN_ID, seed: 7 });

    expect(parseArgs(seedLine(line))).toMatchObject({
      target: 'TGT',
      templateFile,
      runId: RUN_ID,
      seed: 7,
      json: true,
      failOnPartial: true,
      dryRun: false,
    });
    expect(line).not.toContain('--accept-automation');
  });

  it('gives a run its locale and its record types, by object, as the seed reads them with a template file', () => {
    const line = seedApplyLine({
      target: 'TGT',
      templateFile,
      runId: RUN_ID,
      locale: 'fr_FR',
      recordTypes: { Asset: ['Hardware', 'Software'], Contact: ['Customer'] },
    });

    expect(parseArgs(seedLine(line))).toMatchObject({
      templateFile,
      locale: 'fr_FR',
      recordTypes: { Asset: ['Hardware', 'Software'], Contact: ['Customer'] },
    });
    expect(
      parseArgs(
        seedLine(
          seedDryRunLine({
            target: 'TGT',
            templateFile,
            runId: RUN_ID,
            locale: 'de_DE',
            recordTypes: { Asset: ['Hardware'] },
          }),
        ),
      ),
    ).toMatchObject({ locale: 'de_DE', recordTypes: { Asset: ['Hardware'] }, dryRun: true });
  });

  it('gives a run and its dry run the fit the file asks, as the seed reads --fit share and --fit-within', () => {
    const fitted = { target: 'TGT', templateFile, runId: RUN_ID, fit: { withinMB: 50 } };

    expect(parseArgs(seedLine(seedApplyLine(fitted)))).toMatchObject({
      fit: { share: true, withinMB: 50 },
      dryRun: false,
    });
    expect(parseArgs(seedLine(seedDryRunLine({ ...fitted, fit: {} })))).toMatchObject({
      fit: { share: true },
      dryRun: true,
    });
    expect(
      parseArgs(seedLine(seedDryRunLine({ target: 'TGT', templateFile, runId: RUN_ID }))).fit,
    ).toBeUndefined();
  });

  it('carries the file’s fit into the run, and into its fingerprint only when the file gives one', () => {
    const resource: EnvSeedResource = {
      kind: 'seed',
      objects: [
        {
          object: 'Account',
          count: 500,
          fields: [{ fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'Pool' } }],
        },
      ],
    };
    const plain = seedRunOfResource('pool', 'accounts', resource, new Date(0), tmpdir());
    const shared = seedRunOfResource(
      'pool',
      'accounts',
      { ...resource, fit: 'share' },
      new Date(0),
      tmpdir(),
    );
    const within = seedRunOfResource(
      'pool',
      'accounts',
      { ...resource, fit: { withinMB: 20 } },
      new Date(0),
      tmpdir(),
    );
    if (!('run' in plain) || !('run' in shared) || !('run' in within)) {
      throw new Error(JSON.stringify([plain, shared, within].filter((each) => !('run' in each))));
    }

    expect(plain.run.fit).toBeUndefined();
    expect(shared.run.fit).toEqual({});
    expect(within.run.fit).toEqual({ withinMB: 20 });
    // A file written before fit keeps the fingerprint its state holds.
    expect(seedWritten(plain.run)).not.toHaveProperty('fit');
    expect(seedWritten(within.run)).toMatchObject({ fit: { withinMB: 20 } });
  });

  it('keeps the emails its own objects set when the resource says so, and its fingerprint says it', () => {
    const resource: EnvSeedResource = {
      kind: 'seed',
      objects: [
        {
          object: 'Contact',
          count: 1,
          fields: [
            { fieldApiName: 'LastName', ruleType: 'static', config: { staticValue: 'Doe' } },
            { fieldApiName: 'Email', ruleType: 'static', config: { staticValue: 'jane@acme.com' } },
          ],
        },
      ],
    };
    const runOf = (given: EnvSeedResource) => {
      const converted = seedRunOfResource('pool', 'contacts', given, new Date(0), tmpdir());
      if (!('run' in converted)) throw new Error(JSON.stringify(converted));
      return converted.run;
    };

    expect(runOf(resource).template).not.toHaveProperty('keepContactPoints');
    // A file written before the key keeps the fingerprint its state holds.
    expect(seedWritten(runOf(resource))).not.toHaveProperty('keepContactPoints');
    const kept = runOf({ ...resource, keepContactPoints: true });
    expect(kept.template.keepContactPoints).toBe(true);
    // Turned on after an apply, it is a change: the records hold other values.
    expect(seedWritten(kept)).toMatchObject({ keepContactPoints: true });
  });

  it('gives a dry run the same template and id, and --dry-run', () => {
    expect(
      parseArgs(seedLine(seedDryRunLine({ target: 'TGT', templateFile, runId: RUN_ID, seed: 7 }))),
    ).toMatchObject({ templateFile, runId: RUN_ID, seed: 7, dryRun: true, json: true });
  });

  it('gives the removal and its preview the summary, the target and only the switches asked for', () => {
    const removal = { target: 'TGT', summary: join(dir, 'run.json') };

    expect(parseRemoveArgs(seedLine(seedRemoveLine(removal)))).toEqual({
      summaryPath: removal.summary,
      target: 'TGT',
      includeChanged: false,
      sweep: false,
      sweepList: false,
      json: true,
      leaveUndeletable: false,
      acceptAutomation: false,
      muteAutomation: false,
    });
    expect(
      parseRemoveArgs(
        seedLine(
          seedPreviewLine({
            ...removal,
            includeChanged: true,
            acceptAutomation: true,
            leaveUndeletable: true,
          }),
        ),
      ),
    ).toEqual({
      summaryPath: removal.summary,
      target: 'TGT',
      includeChanged: true,
      sweep: false,
      sweepList: false,
      json: true,
      leaveUndeletable: true,
      acceptAutomation: true,
      muteAutomation: false,
      preview: true,
    });
    expect(seedRemoveLine({ ...removal, sweep: true })).toContain('--sweep');
    // A destroy's sweep, to its preview too, which reads what it would take.
    expect(parseRemoveArgs(seedLine(seedPreviewLine({ ...removal, sweep: true })))).toMatchObject({
      sweep: true,
      preview: true,
    });
  });

  it('refuses a value a script would read as a flag', () => {
    expect(() => seedApplyLine({ target: '--dry-run', templateFile, runId: RUN_ID })).toThrow(
      '--target cannot be "--dry-run"',
    );
    expect(() => seedPreviewLine({ target: 'TGT', summary: '-' })).toThrow('--remove cannot be');
  });
});

describe('a seed resource’s answers, read off what the seed prints', () => {
  it('reads a dry run: the records it would create per object, the emails, nothing in the org', async () => {
    fakeOrg();

    await main(seedLine(seedDryRunLine({ target: 'TGT', templateFile, runId: RUN_ID, seed: 7 })));

    const answer = readSeedDryRun(stdout.join(''));
    expect(answer).toMatchObject({
      tool: SEED_SCRIPT,
      dryRun: true,
      seed: 7,
      emails: { checks: [] },
      result: { operationId: RUN_ID, status: 'success', totalRecordsCreated: 3 },
    });
    expect(answer.result.objectResults).toEqual([
      expect.objectContaining({ objectApiName: 'Asset', recordsCreated: 3, recordsFailed: 0 }),
    ]);
    // What its gates counted: three assets of 2 KB, one REST call and the
    // reads the run sends, the limits from its gate on among them, and the
    // read of what the org did after the run, priced before it, against
    // what the org's `/limits` say — this one lists no daily requests.
    expect(answer.storage).toMatchObject({ bytes: 6_144, verdict: 'fits', remainingMB: 150 });
    expect(answer.apiRequests).toMatchObject({
      estimate: 1 + 8 + ORG_REACTION_MOST,
      verdict: 'unread',
    });
    // A dry run is not a run: read as one, it is refused.
    expect(() => readSeedRun(stdout.join(''))).toThrow(StepAnswerError);
  });

  it('reads a run, then the preview of its removal, from the summary it printed', async () => {
    fakeOrg();
    await main(seedLine(seedApplyLine({ target: 'TGT', templateFile, runId: RUN_ID, seed: 7 })));
    const run = readSeedRun(stdout.join(''));
    expect(run).toMatchObject({
      dryRun: false,
      targetOrgId: ORG_ID,
      result: { operationId: RUN_ID, status: 'success', totalRecordsCreated: 3 },
    });
    expect(run.runFile).toMatch(new RegExp(`${RUN_ID}\\.ndjson$`));
    const created = run.result.objectResults[0]?.createdIds ?? [];
    expect(created).toHaveLength(3);
    // The same summary saying it was a dry run names no record of the org.
    const printed = JSON.parse(stdout.join('')) as Record<string, unknown>;
    expect(() => readSeedRun(JSON.stringify({ ...printed, dryRun: true }))).toThrow(
      /did not answer the summary of a run \(dryRun: /,
    );

    // The environment keeps the summary, and previews the run's removal from it.
    const summary = join(dir, 'run.summary.json');
    writeFileSync(summary, stdout.join(''));
    const org = new MemoryRemovalOrg();
    for (const id of created) org.add('Asset', { Id: id }, run.finishedAt);
    vi.mocked(removalOrg).mockReturnValue(org);
    stdout.length = 0;

    await main(seedLine(seedPreviewLine({ target: 'TGT', summary })));

    const preview = readSeedPreview(stdout.join(''));
    expect(preview).toMatchObject({
      tool: SEED_SCRIPT,
      action: 'remove-preview',
      summary,
      target: 'TGT',
      refusals: [],
      preview: {
        planned: 3,
        objects: [{ objectApiName: 'Asset', planned: 3, toDelete: 3, changedSince: 0 }],
      },
    });
    expect(org.deletes).toEqual([]);

    // Then the removal itself, read off what it printed.
    stdout.length = 0;
    await main(seedLine(seedRemoveLine({ target: 'TGT', summary })));

    const removal = readSeedRemoval(stdout.join(''));
    expect(removal).toMatchObject({
      tool: SEED_SCRIPT,
      action: 'remove',
      summary,
      result: {
        status: 'success',
        planned: 3,
        objects: [{ objectApiName: 'Asset', planned: 3, deleted: 3, keptChanged: 0 }],
      },
    });
    expect(org.all('Asset')).toEqual([]);
    expect(() => readSeedPreview(stdout.join(''))).toThrow(StepAnswerError);
  });
});

describe('an answer that does not read', () => {
  it('names the script and quotes the first 200 characters of what it printed', () => {
    const printed = `not json ${'x'.repeat(400)}`;

    let error: unknown;
    try {
      readSeedPreview(printed);
    } catch (err: unknown) {
      error = err;
    }

    expect(error).toBeInstanceOf(StepAnswerError);
    const said = error as StepAnswerError;
    expect(said.script).toBe('sandforge-seed');
    expect(said.excerpt).toBe(printed.slice(0, ANSWER_EXCERPT_CHARS));
    expect(said.message).toBe(
      `sandforge seed did not answer the preview of a removal (not JSON): it printed ` +
        `${JSON.stringify(printed.slice(0, 200))}`,
    );
  });

  it('says where a JSON answer departs from the shape, never filling it in', () => {
    const answer = JSON.stringify({ tool: 'sandforge-seed', action: 'remove', result: {} });

    expect(() => readSeedPreview(answer)).toThrow(
      /^sandforge seed did not answer the preview of a removal \(action: /,
    );
  });

  it('says a script printed nothing, as one refused before its first write does with --json', () => {
    expect(() => readSeedRun('')).toThrow(
      'sandforge seed did not answer the summary of a run (not JSON): it printed nothing on stdout',
    );
  });
});

describe('what a seed’s dry run counts, as the plan reads it', () => {
  /** A dry run's answer whose result is `result`. */
  const answer = (result: SeedDryRunAnswer['result']): SeedDryRunAnswer => ({
    tool: SEED_SCRIPT,
    target: 'TGT',
    seed: 1,
    startedAt: '2026-10-25T09:00:00.000Z',
    finishedAt: '2026-10-25T09:00:00.000Z',
    emails: { checks: [] },
    elapsedMs: 1,
    dryRun: true,
    storage: { bytes: 0, verdict: 'fits', estimateMB: 0 },
    apiRequests: { estimate: 0, verdict: 'fits' },
    result,
  });

  it('answers a seed past the target’s storage with the keys of the file: fit, or lower counts', () => {
    const refused = seedDryRunCount({
      ...answer({
        operationId: 'dry',
        status: 'success',
        objectResults: [],
        totalRecordsCreated: 0,
        totalRecordsFailed: 0,
      }),
      storage: {
        bytes: 9_000_000,
        verdict: 'exceeds',
        estimateMB: 9,
        refusal:
          'The records to write take about 9 MB, and TGT has 5 MB left of 5 MB: leave objects ' +
          'out, lower the records per object, or free data storage in TGT.',
      },
      wouldBeRefusedCodes: ['SEED_STORAGE_EXCEEDED'],
    });

    expect(refused.refusal).toBe(
      'The records to write take about 9 MB, and TGT has 5 MB left of 5 MB: leave objects ' +
        'out, lower the records per object, or free data storage in TGT. In the file: fit: ' +
        'share seeds the largest share of each count that fits, fit: { withinMB: <MB> } no ' +
        'more than that; or lower each object’s count.',
    );
  });

  it('is the refusal a run would meet when the seed refused it before its first write, in the seed’s words', () => {
    const refused = answer({
      operationId: 'x',
      status: 'failure',
      objectResults: [
        {
          objectApiName: 'validation',
          recordsCreated: 0,
          recordsFailed: 0,
          createdIds: [],
          errors: [
            '1 of the 2 Account record(s) the relation on Contact.AccountId names are no longer in the org: 001000000000001AAA. Nothing was written.',
          ],
        },
      ],
      totalRecordsCreated: 0,
      totalRecordsFailed: 0,
    });

    expect(seedDryRunCount(refused)).toMatchObject({
      objects: [],
      total: 0,
      refusal:
        '1 of the 2 Account record(s) the relation on Contact.AccountId names are no longer in the org: 001000000000001AAA. Nothing was written.',
    });
  });

  /** A dry run of contacts, some of which leave their last name empty. */
  const lacking = (created: number, failed: number) =>
    answer({
      operationId: 'x',
      status: created === 0 ? 'failure' : 'partial',
      objectResults: [
        {
          objectApiName: 'Contact',
          recordsCreated: created,
          recordsFailed: failed,
          createdIds: [],
          errors: Array.from(
            { length: failed },
            () => 'REQUIRED_FIELD_MISSING: Required fields would stay empty: [LastName]',
          ),
        },
      ],
      totalRecordsCreated: created,
      totalRecordsFailed: failed,
    });

  it('says the records the org would refuse for a required field left empty', () => {
    const count = seedDryRunCount(lacking(2, 3));
    expect(count.notes).toEqual([
      'Contact: 3 records would be refused, 3 × REQUIRED_FIELD_MISSING (LastName).',
    ]);
    expect(count).not.toHaveProperty('refusal');
  });

  it('is refused when the org would refuse every record of it', () => {
    expect(seedDryRunCount(lacking(0, 1)).refusal).toBe(
      'the org would refuse every record of the seed. Contact: 1 record would be refused, ' +
        '1 × REQUIRED_FIELD_MISSING (LastName).',
    );
    // Counted before what its records hang from was written, it is not known.
    expect(seedDryRunCount(lacking(0, 1), new Map([['Contact', 1]]))).not.toHaveProperty('refusal');
  });

  it('is no refusal when its objects were skipped, finding no parent in the org yet', () => {
    const skipped = answer({
      operationId: 'x',
      status: 'failure',
      objectResults: [
        {
          objectApiName: 'Contact',
          recordsCreated: 0,
          recordsFailed: 0,
          createdIds: [],
          errors: ['Skipped: no Account record in the org matches the relation'],
        },
      ],
      totalRecordsCreated: 0,
      totalRecordsFailed: 0,
    });

    expect(seedDryRunCount(skipped, new Map([['Contact', 3]]))).toMatchObject({
      objects: [{ object: 'Contact', wouldCreate: 3, atMost: true }],
    });
    expect(seedDryRunCount(skipped).refusal).toBeUndefined();
  });

  it('gives its refusal the code the seed gave it, and none to what it said without one', () => {
    const storage = 'The records take 6 MB, and TGT has 5 MB left.';
    const refused: SeedDryRunAnswer = {
      ...answer({
        operationId: 'x',
        status: 'success',
        objectResults: [],
        totalRecordsCreated: 0,
        totalRecordsFailed: 0,
      }),
      storage: { bytes: 6_000_000, verdict: 'exceeds', estimateMB: 6, refusal: storage },
      wouldBeRefused: ['The org runs a checkpoint guard.', storage],
      wouldBeRefusedCodes: ['CHECKPOINT_REFUSED', 'SEED_STORAGE_EXCEEDED'],
    };

    expect(seedDryRunCount(refused)).toMatchObject({
      refusal: expect.stringMatching(
        /^The records take 6 MB, and TGT has 5 MB left\. In the file: fit: share/,
      ),
      refusalCodes: ['SEED_STORAGE_EXCEEDED'],
    });
    expect(
      seedDryRunCount({ ...refused, wouldBeRefused: undefined, wouldBeRefusedCodes: undefined }),
    ).not.toHaveProperty('refusalCodes');
  });
});

describe('what a seed’s run wrote, as the apply reads it', () => {
  /** A run's answer whose result is `result`. */
  const answer = (result: SeedRunAnswer['result']): SeedRunAnswer => ({
    tool: SEED_SCRIPT,
    target: 'TGT',
    seed: 1,
    startedAt: '2026-10-25T09:00:00.000Z',
    finishedAt: '2026-10-25T09:00:00.000Z',
    emails: { checks: [] },
    elapsedMs: 1,
    dryRun: false,
    result,
  });
  const said =
    '1 of the 2 Account record(s) the relation on Contact.AccountId names are no longer in the org: 001000000000001AAA. Nothing was written.';

  it('is the seed’s refusal, in its words, of a run it refused before its first insert: nothing written', () => {
    const refused = answer({
      operationId: 'x',
      status: 'failure',
      objectResults: [
        {
          objectApiName: 'validation',
          recordsCreated: 0,
          recordsFailed: 0,
          createdIds: [],
          errors: [said],
        },
      ],
      totalRecordsCreated: 0,
      totalRecordsFailed: 0,
    });

    expect(seedRunCount(refused)).toEqual({ objects: [], created: 0, refusal: said });
  });

  it('is no refusal of a run whose records the org refused one by one: what it wrote, per object', () => {
    const failed = answer({
      operationId: 'x',
      status: 'failure',
      objectResults: [
        {
          objectApiName: 'Account',
          recordsCreated: 0,
          recordsFailed: 2,
          createdIds: [],
          errors: ['A validation rule refused it'],
        },
      ],
      totalRecordsCreated: 0,
      totalRecordsFailed: 2,
    });

    expect(seedRunCount(failed)).toEqual({
      objects: [
        { object: 'Account', created: 0, refused: 2, errors: ['A validation rule refused it'] },
      ],
      created: 0,
    });
  });
});

describe('what a verification found a seed run short of', () => {
  it('says each thing once: what its records lack, then lookups not checked and records others made', () => {
    const object = {
      expected: 2,
      present: 2,
      deleted: 0,
      notVisible: 0,
      changed: 0,
      linksChecked: 0,
      linksBroken: 0,
    };
    const answer = readSeedVerify(
      JSON.stringify({
        tool: 'sandforge-seed',
        version: 1,
        action: 'verify',
        result: {
          verdict: 'partial',
          recordsVerdict: 'partial',
          attempts: 2,
          objects: [
            { ...object, objectApiName: 'Account', linksUnchecked: 'no answer' },
            { ...object, objectApiName: 'Contact', present: 1, deleted: 1, moreInTheWindow: 3 },
          ],
          contactPoints: { reachable: 0, fields: [] },
        },
      }),
    );

    expect(seedVerificationShortOf(answer)).toBe(
      'Contact 1 of 2 not there; Account lookups not checked (no answer); Contact 3 more ' +
        "record(s) created during the run by the run's user than the run wrote",
    );
  });
});
