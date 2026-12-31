import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Connection } from 'jsforce';
import type { SyncRunVerification } from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

/** What the verifier was built with and asked. */
const verifierCalls: Array<{ deps: unknown; input: SyncRunToVerify }> = [];
let verifierAnswer: SyncRunVerification;
/** What the verification throws, when it is to fail. */
let verifierError: Error | undefined;
// The verification is tested on its own: here, what the command hands it and
// what it makes of the answer.
vi.mock('../src/modules/sync/SyncRunVerifier.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/sync/SyncRunVerifier.js')>();
  return {
    ...actual,
    SyncRunVerifier: class {
      constructor(private readonly deps: unknown) {}
      async verify(input: SyncRunToVerify): Promise<SyncRunVerification> {
        verifierCalls.push({ deps: this.deps, input });
        if (verifierError) throw verifierError;
        return verifierAnswer;
      }
    },
  };
});
vi.mock('../src/modules/forge/RunVerifier.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/forge/RunVerifier.js')>();
  return { ...actual, verifiedOrg: (conn: { alias: string }) => ({ org: conn.alias }) };
});

import { typedWord } from './invocation.js';
import { loadOrg, makeConn } from './sfSession.js';
import type { SyncRunToVerify } from '../src/modules/sync/SyncRunVerifier.js';
import { auditTrailFolderOf, diskAuditTrail } from '../src/modules/audit/diskAuditTrail.js';
import { wroteToOrg } from '../src/modules/audit/auditTrail.js';
import { syncVerificationTotals } from '../src/modules/sync/SyncRunVerifier.js';
import { writtenEarlier } from '../src/test/writtenBy.js';
import { nodeSyncIdMap } from '../src/modules/sync/SyncIdMap.js';
import { keepPageSyncRun } from '../src/test/pageSyncRun.js';
import { main } from './sandforge-sync';
import { syncVerificationLines } from './syncVerify';

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

async function run(args: string[]): Promise<number | undefined | Error> {
  try {
    await main(['node', 'sandforge-sync.ts', ...args]);
    return undefined;
  } catch (err: unknown) {
    if (err instanceof ExitCalled) return err.code;
    return err as Error;
  }
}

const TARGET_ORG = '00D000000000002AAA';
/** The run whose file 1.94.0 wrote. */
const SYNC_RUN_KEPT = 'sandforge-sync-44ecec1b-b6ab-48f8-bbcb-e5cd61e2ebb3';
const OTHER_ORG_ID = '00D000000000009AAA';
const RUN_USER = '005000000000001AAA';
const fakeId = (prefix: string, n: number, tail = 'AAA'): string =>
  `${prefix}${String(n).padStart(12, '0')}${tail}`;

/** The summary a run printed with `--json`: two contacts created, one written over. */
function runSummary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tool: 'sandforge-sync',
    source: 'SRC',
    target: 'TGT',
    targetOrgId: TARGET_ORG,
    dryRun: false,
    startedAt: '2026-10-01T09:59:00.000Z',
    finishedAt: '2026-10-01T10:00:05.000Z',
    result: {
      status: 'success',
      runUserId: RUN_USER,
      objectResults: [
        {
          objectApiName: 'Contact',
          writtenWithoutFields: { rows: 1, fields: [{ field: 'Title', refusedBy: 'validation' }] },
        },
      ],
    },
    created: {
      runId: 'sandforge-sync-1',
      firstWrittenAt: '2026-10-01T09:59:30.000Z',
      lastWriteAt: '2026-10-01T10:00:00.000Z',
      objects: [{ objectApiName: 'Contact', ids: [fakeId('003', 1), fakeId('003', 2)] }],
      overwritten: [{ objectApiName: 'Contact', backup: 'bk-1', ids: [fakeId('003', 3)] }],
    },
    ...overrides,
  };
}

/** A verification that found everything as the run wrote it. */
function verification(overrides: Partial<SyncRunVerification> = {}): SyncRunVerification {
  return {
    verdict: 'verified',
    recordsVerdict: 'verified',
    verifiedAt: '2026-10-01T11:00:00.000Z',
    attempts: 2,
    objects: [
      {
        objectApiName: 'Contact',
        expected: 3,
        present: 3,
        deleted: 0,
        notVisible: 0,
        changed: 0,
        changedRecords: [],
        deletedIds: [],
        notVisibleIds: [],
        linksChecked: 2,
        linksBroken: 0,
        brokenLinks: [],
      },
    ],
    writes: [{ objectApiName: 'Contact', created: 2, updated: 1 }],
    rewritten: [
      {
        objectApiName: 'Contact',
        compared: 3,
        sourceChanged: 0,
        targetChanged: 0,
        notInSource: 0,
        fields: [],
      },
    ],
    contactPoints: { records: 3, reachable: 0, fields: [] },
    ...overrides,
  };
}

describe('sandforge-sync --verify', () => {
  let dir: string;
  let stdout: string[];
  let stderr: string[];
  let organization: { Id: string; IsSandbox: boolean };
  let journal: string | undefined;

  function file(content: unknown, name = 'sync-summary.json'): string {
    const path = join(dir, name);
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content), 'utf8');
    return path;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    verifierCalls.length = 0;
    verifierAnswer = verification();
    verifierError = undefined;
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-verify-'));
    journal = process.env.SANDFORGE_JOURNAL_DIR;
    process.env.SANDFORGE_JOURNAL_DIR = dir;
    stdout = [];
    stderr = [];
    organization = { Id: TARGET_ORG, IsSandbox: true };
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    });
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockImplementation(
      (org) =>
        ({
          alias: org.alias,
          query: vi.fn(async () => ({ totalSize: 1, done: true, records: [organization] })),
        }) as unknown as Connection,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (journal === undefined) delete process.env.SANDFORGE_JOURNAL_DIR;
    else process.env.SANDFORGE_JOURNAL_DIR = journal;
    rmSync(dir, { recursive: true, force: true });
  });

  it('names View Setup and Configuration for an org whose user may not read its Organization record', async () => {
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async () => {
        throw Object.assign(new Error("sObject type 'Organization' is not supported."), {
          errorCode: 'INVALID_TYPE',
        });
      }),
    } as unknown as Connection);

    expect(await run(['--verify', file(runSummary()), '--target', 'TGT'])).toMatchObject({
      code: 'ORG_UNTYPED',
      message: expect.stringMatching(
        /^TGT would not show its Organization record .* View Setup and Configuration permission/,
      ),
    });
    expect(verifierCalls).toHaveLength(0);
  });

  it('exits 2 on a flag it does not read, or with no target, before any org is reached', async () => {
    expect(await run(['--verify', 'x.json', '--target', 'TGT', '--include-changed'])).toBe(2);
    expect(await run(['--verify', 'x.json'])).toBe(2);
    expect(stderr.join('')).toContain(
      '--verify takes the file a run printed its --json summary to',
    );
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it("refuses a dry run's summary, which wrote nothing, before contacting any org", async () => {
    const path = file(runSummary({ dryRun: true }));

    expect(await run(['--verify', path, '--target', 'TGT'])).toBe(2);
    expect(stderr.join('')).toContain(
      `--verify ${path} is the summary of a dry run, which wrote nothing to the target`,
    );
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('verifies from a summary what the run created and wrote over, with the source records its file names and the fields the target refused', async () => {
    const runFile = join(dir, 'sync-runs', 'sandforge-sync-1.ndjson');
    mkdirSync(join(dir, 'sync-runs'), { recursive: true });
    writeFileSync(
      runFile,
      [
        {
          run: {
            runId: 'sandforge-sync-1',
            configId: 'sandforge-sync',
            configName: 'sandforge-sync',
            sourceOrgId: 'SRC',
            targetOrgId: TARGET_ORG,
            startedAt: '2026-10-01T09:59:00.000Z',
          },
        },
        {
          object: 'Contact',
          created: [fakeId('003', 1), fakeId('003', 2)],
          at: '2026-10-01T09:59:40.000Z',
        },
        { copies: { object: 'Contact', pairs: [[fakeId('003', 1, 'SRC'), fakeId('003', 1)]] } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
      'utf8',
    );
    const path = file(
      runSummary({
        created: { ...(runSummary().created as Record<string, unknown>), runFile },
      }),
    );

    expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();

    const [{ input }] = verifierCalls;
    expect(input.run.copies).toEqual({ [fakeId('003', 1, 'SRC')]: fakeId('003', 1) });
    expect(input.run.runUserId).toBe(RUN_USER);
    expect(input.run.created).toEqual([
      { objectApiName: 'Contact', ids: [fakeId('003', 1), fakeId('003', 2)] },
    ]);
    expect(input.run.overwritten?.[0]?.ids).toEqual([fakeId('003', 3)]);
    expect(input.writtenWithout).toEqual({ Contact: { Title: 'some' } });
    expect(input.keepContactPoints).toBe(false);
    expect(stdout.join('')).toContain('verification: VERIFIED (2 readings of TGT)');
    expect(stdout.join('')).toContain('  written: Contact 2 created, 1 written over');
    expect(stdout.join('')).toContain(
      'contact points: none someone can be reached at, in 3 record(s) read',
    );
  });

  it('hands the verifier on how many records the summary says the run could not set a lookup it had the parent of', async () => {
    const summary = runSummary();
    const without = (records: number, fields: string[], reason: string) => ({
      records,
      fields,
      reason,
    });
    const path = file({
      ...summary,
      result: {
        ...(summary.result as Record<string, unknown>),
        objectResults: [
          {
            objectApiName: 'Contact',
            lookupsLeftOut: [
              without(5, ['AccountId'], 'notInTarget'),
              without(2, ['AccountId'], 'notSet'),
              without(1, ['AccountId'], 'notReached'),
              without(4, ['ReportsToId', 'OwnerId'], 'notSet'),
            ],
          },
        ],
      },
    });

    expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();

    expect(verifierCalls[0]?.input.lookupsLeftOut).toEqual({
      Contact: { AccountId: 3, ReportsToId: 'some', OwnerId: 'some' },
    });
  });

  it('leaves out of the comparison the fields a run anonymized, as its summary names them', async () => {
    const summary = runSummary();
    const path = file({
      ...summary,
      result: {
        ...(summary.result as Record<string, unknown>),
        anonymization: {
          fields: { Contact: ['Email', 'LastName'] },
          saltFingerprint: 'a1b2c3d4e5f6',
          saltSource: 'run',
        },
      },
    });

    expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();

    expect(verifierCalls[0]?.input.anonymized).toEqual({ Contact: ['Email', 'LastName'] });
  });

  it('leaves out of the comparison the short texts a run redacted, beside the fields it anonymized', async () => {
    // A title the run redacted read as one the target's automation rewrote.
    const summary = runSummary();
    const path = file({
      ...summary,
      result: {
        ...(summary.result as Record<string, unknown>),
        anonymization: {
          fields: { Contact: ['Email', 'LastName'] },
          shortTexts: { Contact: ['Reference__c', 'Title'], Lead: ['Title'] },
          saltFingerprint: 'a1b2c3d4e5f6',
          saltSource: 'run',
        },
      },
    });

    expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();

    expect(verifierCalls[0]?.input.anonymized).toEqual({
      Contact: ['Email', 'LastName', 'Reference__c', 'Title'],
      Lead: ['Title'],
    });
  });

  it('says the short texts it left out on a line of their own, apart from the fields the run anonymized, and under shortTexts in --json', async () => {
    // Said together, two pseudonyms and two titles written as read made
    // "4 field(s) the run anonymized".
    const summary = runSummary();
    const path = file({
      ...summary,
      result: {
        ...(summary.result as Record<string, unknown>),
        anonymization: {
          fields: { Contact: ['Email', 'LastName'] },
          shortTexts: { Contact: ['Reference__c', 'Title'] },
          saltFingerprint: 'a1b2c3d4e5f6',
          saltSource: 'run',
        },
      },
    });
    // What the verifier answers of the fields it was told to leave out: all of them.
    const answer = (): SyncRunVerification =>
      verification({
        rewritten: [
          {
            ...verification().rewritten[0]!,
            anonymized: ['Email', 'LastName', 'Reference__c', 'Title'],
          },
        ],
      });
    verifierAnswer = answer();

    expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();

    const said = stdout.join('').split('\n');
    expect(said).toContain(
      '  Contact: 3 compared (not compared: 2 field(s) the run anonymized: Email, LastName), ' +
        'every field as the run wrote it',
    );
    expect(said).toContain(
      '    2 short text(s) the run read for personal data, not compared: Reference__c, Title',
    );

    verifierAnswer = answer();
    stdout.length = 0;
    expect(await run(['--verify', path, '--target', 'TGT', '--json'])).toBeUndefined();
    const printed = JSON.parse(stdout.join('')) as { result: SyncRunVerification };
    expect(printed.result.rewritten[0]).toMatchObject({
      anonymized: ['Email', 'LastName'],
      shortTexts: ['Reference__c', 'Title'],
    });
  });

  it('names, right under its verdict, the fields the run left as read that hold personal data, and under leftAsRead in --json', async () => {
    // Compared with the source they are the same: VERIFIED said nothing of them.
    const summary = runSummary();
    const path = file({
      ...summary,
      result: {
        ...(summary.result as Record<string, unknown>),
        anonymization: {
          fields: { Contact: ['LastName'] },
          matchedAsRead: { Opportunity: 'Name' },
          keysAsRead: { Contact: ['Badge__c'] },
          heldInKeys: { Opportunity: { Name: 2 } },
          saltFingerprint: 'a1b2c3d4e5f6',
          saltSource: 'run',
        },
      },
    });

    expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();

    const said = stdout.join('').split('\n');
    const at = said.findIndex((line) => line.includes('VERIFIED'));
    expect(said.slice(at, at + 3)[2]).toBe(
      '  left as read: 2 field(s) that are personal or hold personal data, as the source holds ' +
        'them, since a write finds records by them: Opportunity.Name, Contact.Badge__c',
    );

    stdout.length = 0;
    expect(await run(['--verify', path, '--target', 'TGT', '--json'])).toBeUndefined();
    expect(JSON.parse(stdout.join(''))).toMatchObject({
      result: { leftAsRead: { Opportunity: ['Name'], Contact: ['Badge__c'] } },
    });
  });

  it('hands the verifier the field each object matched on, as the summary of a run of the line says it, and as its file says it when there is one', async () => {
    // `--object Contact:Email_Key__c`: no configuration is kept of a run of
    // the line, and the key it wrote as read was counted reachable.
    const created = runSummary().created as Record<string, unknown>;
    const alone = file(
      runSummary({ created: { ...created, matchFields: { Contact: 'Email_Key__c' } } }),
    );

    expect(await run(['--verify', alone, '--target', 'TGT'])).toBeUndefined();
    expect(verifierCalls[0]?.input.run.matchFields).toEqual({ Contact: 'Email_Key__c' });

    const runFile = join(dir, 'sync-runs', 'sandforge-sync-1.ndjson');
    mkdirSync(join(dir, 'sync-runs'), { recursive: true });
    writeFileSync(
      runFile,
      [
        {
          run: {
            runId: 'sandforge-sync-1',
            configId: 'sandforge-sync',
            configName: 'sandforge-sync',
            sourceOrgId: 'SRC',
            targetOrgId: TARGET_ORG,
            startedAt: '2026-10-01T09:59:00.000Z',
            matchFields: { Contact: 'Key_Phone__c' },
          },
        },
        { object: 'Contact', created: [fakeId('003', 1)], at: '2026-10-01T09:59:40.000Z' },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
      'utf8',
    );
    const withFile = file(runSummary({ created: { ...created, runFile } }), 'with-file.json');

    expect(await run(['--verify', withFile, '--target', 'TGT'])).toBeUndefined();
    expect(verifierCalls[1]?.input.run.matchFields).toEqual({ Contact: 'Key_Phone__c' });
  });

  it('hands the verifier every field of a key of fields, as the summary of a run of --match says them', async () => {
    const created = runSummary().created as Record<string, unknown>;
    const keyed = file(
      runSummary({ created: { ...created, matchFields: { Contact: ['Email', 'LastName'] } } }),
      'keyed.json',
    );

    expect(await run(['--verify', keyed, '--target', 'TGT'])).toBeUndefined();
    expect(verifierCalls[0]?.input.run.matchFields).toEqual({ Contact: ['Email', 'LastName'] });
  });

  it('compares a run of an SFDMU export through the export it is given, and says why nothing is compared without it', async () => {
    const exported = file(
      {
        objects: [
          {
            query: 'SELECT Id, LastName, Title FROM Contact',
            operation: 'Upsert',
            // No key Sync holds: the run was given --match.
            externalId: 'Owner.Name',
            useFieldMapping: true,
            fieldMapping: [{ sourceField: 'Title', targetField: 'Department' }],
          },
        ],
      },
      'export.json',
    );
    const created = runSummary().created as Record<string, unknown>;
    const path = file(
      runSummary({
        sfdmu: { file: exported, notes: [] },
        created: { ...created, matchFields: { Contact: ['LastName', 'FirstName'] } },
      }),
    );

    expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();
    expect(verifierCalls[0]?.input.objects).toBeUndefined();
    expect(verifierCalls[0]?.input.configurationUnknown).toContain(
      `the run was of an SFDMU export, ${exported}, which was not given: give --sfdmu`,
    );

    expect(await run(['--verify', path, '--target', 'TGT', '--sfdmu', exported])).toBeUndefined();
    expect(verifierCalls[1]?.input.configurationUnknown).toBeUndefined();
    expect(verifierCalls[1]?.input.objects).toMatchObject([
      {
        objectApiName: 'Contact',
        matchKey: ['LastName', 'FirstName'],
        fieldMappings: [{ sourceField: 'Title', targetField: 'Department' }],
      },
    ]);
  });

  it('tells a run of an export by its file, and refuses --sfdmu for a run of none', async () => {
    mkdirSync(join(dir, 'sync-runs'), { recursive: true });
    const runFileOf = (name: string): void =>
      writeFileSync(
        join(dir, 'sync-runs', 'sandforge-sync-3.ndjson'),
        [
          {
            run: {
              runId: 'sandforge-sync-3',
              configId: 'sandforge-sync',
              configName: name,
              sourceOrgId: 'SRC',
              targetOrgId: TARGET_ORG,
              targetAlias: 'TGT',
              startedAt: '2026-10-01T09:59:00.000Z',
            },
          },
          { object: 'Contact', created: [fakeId('003', 1)], at: '2026-10-01T09:59:40.000Z' },
        ]
          .map((line) => JSON.stringify(line))
          .join('\n'),
        'utf8',
      );

    runFileOf('SFDMU export.json');
    expect(await run(['--verify', 'sandforge-sync-3', '--target', 'TGT'])).toBeUndefined();
    expect(verifierCalls[0]?.input.configurationUnknown).toContain(
      'the run was of an SFDMU export, SFDMU export.json',
    );

    runFileOf('sandforge-sync');
    expect(
      await run(['--verify', 'sandforge-sync-3', '--target', 'TGT', '--sfdmu', 'export.json']),
    ).toBe(2);
    expect(stderr.join('')).toContain('The run was of no SFDMU export: leave --sfdmu out.');
  });

  it('verifies from the run’s file, named by its id, as --remove takes it', async () => {
    mkdirSync(join(dir, 'sync-runs'), { recursive: true });
    writeFileSync(
      join(dir, 'sync-runs', 'sandforge-sync-2.ndjson'),
      [
        {
          run: {
            runId: 'sandforge-sync-2',
            configId: 'sandforge-sync',
            configName: 'sandforge-sync',
            sourceOrgId: 'SRC',
            targetOrgId: TARGET_ORG,
            targetAlias: 'TGT',
            targetOrganizationId: TARGET_ORG,
            startedAt: '2026-10-01T09:59:00.000Z',
          },
        },
        { object: 'Account', created: [fakeId('001', 1)], at: '2026-10-01T09:59:40.000Z' },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
      'utf8',
    );

    expect(
      await run(['--verify', 'sandforge-sync-2', '--target', 'TGT', '--keep-contact-points']),
    ).toBeUndefined();

    const [{ input }] = verifierCalls;
    expect(input.run.runId).toBe('sandforge-sync-2');
    expect(input.keepContactPoints).toBe(true);
  });

  it('verifies a run of the page by the alias of its org, which its file names by its Organization Id alone', async () => {
    mkdirSync(join(dir, 'sync-runs'), { recursive: true });
    const head = {
      runId: 'sync-of-the-page',
      configId: 'cfg-1',
      configName: 'Accounts',
      sourceOrgId: 'SRC',
      targetOrgId: TARGET_ORG,
      startedAt: '2026-10-01T09:59:00.000Z',
    };
    writeFileSync(
      join(dir, 'sync-runs', 'sync-of-the-page.ndjson'),
      [
        { run: head },
        { object: 'Account', created: [fakeId('001', 1)], at: '2026-10-01T09:59:40.000Z' },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
      'utf8',
    );

    expect(await run(['--verify', 'sync-of-the-page', '--target', 'TGT'])).toBeUndefined();

    expect(verifierCalls[0]?.input.run.runId).toBe('sync-of-the-page');
  });

  it('verifies a run of the page into a sandbox refreshed since it was registered, and names the page for one whose file has the registered Id alone', async () => {
    const REGISTERED = '00D000000000008AAA';
    const orgs = { sourceOrgId: 'SRC', targetOrgId: REGISTERED, targetAlias: undefined };
    const lines = [
      { object: 'Account', created: [fakeId('001', 1)], at: '2026-10-01T09:59:40.000Z' },
    ];
    runFileSaying('of-the-page', { ...orgs, targetOrganizationId: TARGET_ORG }, lines);
    expect(await run(['--verify', 'of-the-page', '--target', 'TGT'])).toBeUndefined();
    expect(verifierCalls[0]?.input.run.runId).toBe('of-the-page');

    runFileSaying('kept-before', orgs, lines);
    expect(await run(['--verify', 'kept-before', '--target', 'TGT'])).toBe(1);
    expect(stderr.join('')).toContain(
      `refused (OTHER_ORG): TGT is not the org the run wrote to (${REGISTERED}), and what it ` +
        'wrote is verified in that org only. Nothing of the run was read. The panel made this ' +
        'run, and its file names the org by the Id it was registered with: if TGT is that ' +
        "sandbox, refreshed before the run, verify the run on the Sync page's History tab.",
    );
    expect(verifierCalls).toHaveLength(1);
  });

  it('follows the lookups of a run of the page by the pairs kept beside its file, and sends to the page for its mappings', async () => {
    // The storage folder of the extension, and not the command's own.
    const storage = join(dir, 'global-storage');
    const sourceOrgId = '00D000000000001AAA';
    const { file: runFile } = await keepPageSyncRun(storage, {
      runId: 'run-1',
      sourceOrgId,
      targetOrgId: TARGET_ORG,
      created: { Contact: [fakeId('003', 1)] },
    });
    await nodeSyncIdMap(storage).record(
      'cfg-1',
      { sourceOrgId, targetOrgId: TARGET_ORG },
      'Account',
      [[fakeId('001', 1), fakeId('001', 901)]],
    );

    expect(await run(['--verify', runFile, '--target', 'TGT'])).toBeUndefined();

    const input = verifierCalls[0]?.input;
    expect(input?.earlierCopies).toEqual({ [fakeId('001', 1).slice(0, 15)]: fakeId('001', 901) });
    expect(input?.configurationUnknown).toContain('the configuration Accounts of the Sync page');
    expect(input?.configurationUnknown).not.toContain('--store');
  });

  /** The file of a run named `runId`, whose head and lines say what it is given. */
  function runFileSaying(runId: string, head: Record<string, unknown>, lines: unknown[]): void {
    mkdirSync(join(dir, 'sync-runs'), { recursive: true });
    writeFileSync(
      join(dir, 'sync-runs', `${runId}.ndjson`),
      [
        {
          run: {
            runId,
            configId: 'sandforge-sync',
            configName: 'sandforge-sync',
            sourceOrgId: 'SRC',
            targetOrgId: TARGET_ORG,
            targetAlias: 'TGT',
            startedAt: '2026-10-01T09:59:00.000Z',
            ...head,
          },
        },
        ...lines,
        { object: 'Contact', created: [fakeId('003', 1)], at: '2026-10-01T09:59:40.000Z' },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
      'utf8',
    );
  }

  it('leaves out of the comparison the fields a run’s file names, verified from its file alone', async () => {
    // Every field the run had anonymized was said rewritten by the target.
    runFileSaying('sandforge-sync-4', { namesNotAsRead: true }, [
      { notAsRead: { object: 'Contact', anonymized: ['Email'], shortTexts: ['Title'] } },
      { notAsRead: { object: 'Contact', without: ['Fax'], asRead: ['LastName'] } },
    ]);
    verifierAnswer = verification({
      rewritten: [
        {
          objectApiName: 'Contact',
          compared: 1,
          sourceChanged: 0,
          targetChanged: 0,
          notInSource: 0,
          fields: [],
          anonymized: ['Email', 'Title'],
        },
      ],
    });

    expect(await run(['--verify', 'sandforge-sync-4', '--target', 'TGT'])).toBeUndefined();

    const [{ input }] = verifierCalls;
    expect(input.anonymized).toEqual({ Contact: ['Email', 'Title'] });
    expect(input.writtenWithout).toEqual({ Contact: { Fax: 'some' } });
    expect(input).not.toHaveProperty('anonymizationUnknown');
    expect(stdout.join('')).toContain('1 field(s) the run anonymized: Email');
    expect(stdout.join('')).toContain('1 short text(s) the run read for personal data');
    expect(stdout.join('')).toMatch(/left as read: 1 field\(s\) .*: Contact\.LastName/);
  });

  it('says that what the run anonymized is not known when its file is older than their names, and where it is', async () => {
    runFileSaying('sandforge-sync-5', {}, []);
    verifierAnswer = verification({
      rewritten: [
        {
          objectApiName: 'Contact',
          compared: 1,
          sourceChanged: 0,
          targetChanged: 0,
          notInSource: 0,
          fields: [{ field: 'Email', records: 1 }],
          anonymizationUnknown: true,
        },
      ],
    });

    expect(await run(['--verify', 'sandforge-sync-5', '--target', 'TGT'])).toBeUndefined();

    expect(verifierCalls[0]?.input.anonymizationUnknown).toBe(true);
    const said = stdout.join('');
    expect(said).toContain('rewritten by the target, or anonymized by the run itself: not known');
    // Most runs printed none: the way for them is named too.
    expect(said).toContain(
      '--verify of its --json summary, if it was run with --json, tells them apart; ' +
        "so does the Sync page's history, for a run made there",
    );
    expect(said).not.toContain('rewritten as the run wrote them');
  });

  it('asks for no store of an Autopilot copy, which was of no saved configuration', async () => {
    const path = file(runSummary({ configId: 'sandforge-autopilot' }));

    expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();

    expect(verifierCalls[0]?.input.configurationUnknown).toBe(
      'the run is an Autopilot copy, whose file does not say which of its fields it rewrote',
    );
  });

  it('compares no field of a run of a saved configuration whose store is not given, and says to give it', async () => {
    const path = file(runSummary({ configId: 'cfg-1' }));

    expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();

    expect(verifierCalls[0]?.input.configurationUnknown).toBe(
      'the run was of the saved configuration cfg-1, and its store was not given: give --store ' +
        'to compare its fields through its mappings',
    );
  });

  it('verifies from a summary Windows PowerShell saved in UTF-16 with >', async () => {
    const path = file(runSummary());
    writeFileSync(path, Buffer.from(`\uFEFF${JSON.stringify(runSummary())}`, 'utf16le'));

    expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();
    expect(verifierCalls).toHaveLength(1);
  });

  it('verifies the summary 1.94.0 printed, what its removals did read beside it', async () => {
    const printed = readFileSync(writtenEarlier('syncSummary'), 'utf8');
    const { target, targetOrgId } = JSON.parse(printed) as Record<string, string>;
    organization.Id = targetOrgId!;
    const path = file(printed);
    const removal = JSON.parse(readFileSync(writtenEarlier('syncRemoval'), 'utf8')) as object;

    expect(await run(['--verify', path, '--target', target!])).toBeUndefined();
    expect(verifierCalls).toHaveLength(1);
    expect(verifierCalls[0]?.input.anonymized?.Lead).toContain('LastName');

    // Its removal took every record back: nothing of it is left to verify.
    file({ ...removal, runId: SYNC_RUN_KEPT }, 'sync-summary.removals.json');
    expect(await run(['--verify', path, '--target', target!])).toBeUndefined();
    expect(verifierCalls).toHaveLength(1);
    expect(stderr.join('')).not.toContain('does not read');
  });

  it('refuses, before any org, a summary whose fields it cannot read, naming them and the ways out', async () => {
    const printed = JSON.parse(readFileSync(writtenEarlier('syncSummary'), 'utf8')) as {
      target: string;
      result: { anonymization: object };
      created: object;
    };
    // As a version to come could say it: what was anonymized, otherwise.
    printed.result.anonymization = { ...printed.result.anonymization, fields: 'all' };
    const runFile = join(dir, 'kept by it.ndjson');
    copyFileSync(writtenEarlier('syncRun'), runFile);
    const named = { ...printed.created, runFile };
    const path = file({ ...printed, created: named });

    expect(await run(['--verify', path, '--target', printed.target])).toBe(2);
    const refused = stderr.join('');
    expect(refused).toContain(
      `--verify ${path} holds what its run wrote in a way this version cannot read ` +
        '(result.anonymization.fields: ',
    );
    expect(refused).toContain(
      `with the version of sandforge that wrote it, or from the file of the run, --verify ${typedWord(runFile)}.`,
    );
    // The file of its run is no way out once it is gone.
    rmSync(runFile);
    stderr.length = 0;
    expect(await run(['--verify', path, '--target', printed.target])).toBe(2);
    expect(stderr.join('')).toMatch(/with the version of sandforge that wrote it\.\n$/);
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('refuses, before any org, a run whose removals are kept and do not read, and says to move them aside', async () => {
    const path = file(runSummary());
    const kept = file(
      { version: 1, runId: 'sandforge-sync-1', undo: 7 },
      'sync-summary.removals.json',
    );
    expect(await run(['--verify', path, '--target', 'TGT'])).toBe(2);
    expect(stderr.join('')).toMatch(
      /sync-summary\.removals\.json does not read as what earlier removals did \(undo: .*\)\. Move it aside/,
    );

    rmSync(kept);
    const runs = join(dir, 'sync-runs');
    mkdirSync(runs, { recursive: true });
    copyFileSync(writtenEarlier('syncRun'), join(runs, `${SYNC_RUN_KEPT}.ndjson`));
    writeFileSync(join(runs, `${SYNC_RUN_KEPT}.removal.json`), '{"undo":');
    expect(await run(['--verify', SYNC_RUN_KEPT, '--target', 'TGT'])).toBe(2);
    expect(stderr.join('')).toMatch(
      /\.removal\.json, which does not read \(it is not JSON\)\. Put/,
    );
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('refuses an org that is not the one the run wrote to, OTHER_ORG, exit 1, reading nothing of the run', async () => {
    organization = { Id: OTHER_ORG_ID, IsSandbox: true };
    const path = file(runSummary());

    expect(await run(['--verify', path, '--target', 'TGT'])).toBe(1);
    expect(stderr.join('')).toContain('refused (OTHER_ORG): TGT is not the org the run wrote to');
    expect(verifierCalls).toHaveLength(0);
  });

  it('exits 3 when partial and 4 when unstable, and prints the verification as JSON with --json', async () => {
    const path = file(runSummary());
    verifierAnswer = verification({ verdict: 'partial' });
    expect(await run(['--verify', path, '--target', 'TGT', '--json'])).toBe(3);
    const answer = JSON.parse(stdout.join('')) as { action: string; result: SyncRunVerification };
    expect(answer.action).toBe('verify');
    expect(answer.result.verdict).toBe('partial');

    verifierAnswer = verification({ verdict: 'unstable' });
    expect(await run(['--verify', path, '--target', 'TGT'])).toBe(4);
  });
  it('adds each verification to this machine’s audit trail as the panel records one: its verdict and counts, no record id, no run that wrote', async () => {
    const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    const path = file(runSummary());
    const partial = verification({
      verdict: 'partial',
      contactPoints: {
        records: 3,
        reachable: 1,
        fields: [{ objectApiName: 'Contact', field: 'Email', values: 1 }],
      },
    });
    verifierAnswer = partial;
    expect(await run(['--verify', path, '--target', 'TGT'])).toBe(3);
    verifierAnswer = verification();
    expect(await run(['--verify', path, '--target', 'TGT', '--json'])).toBeUndefined();
    verifierError = new Error('INVALID_SESSION_ID: Session expired or invalid');
    expect(await run(['--verify', path, '--target', 'TGT'])).toEqual(verifierError);

    const entries = trail();
    expect(
      entries.map((e) => [
        e.action,
        e.module,
        e.surface,
        e.orgId,
        e.orgAlias,
        e.outcome,
        e.verdict,
      ]),
    ).toEqual([
      ['sync_verify', 'sync', 'cli', TARGET_ORG, 'TGT', 'partial', 'partial'],
      ['sync_verify', 'sync', 'cli', TARGET_ORG, 'TGT', 'success', 'verified'],
      ['sync_verify', 'sync', 'cli', TARGET_ORG, 'TGT', 'failure', undefined],
    ]);
    expect(entries[0]?.details).toEqual({
      runId: 'sandforge-sync-1',
      ...syncVerificationTotals(partial),
    });
    expect(entries[0]?.details).toMatchObject({ reachableContactPoints: 1 });
    expect(entries[2]?.details).toEqual({ runId: 'sandforge-sync-1' });
    // A verification reads alone: Home counts no run that wrote of it.
    expect(entries.filter(wroteToOrg)).toEqual([]);
    const kept = JSON.stringify(entries);
    for (const id of [fakeId('003', 1), fakeId('003', 2), fakeId('003', 3)]) {
      expect(kept).not.toContain(id);
    }
  });

  it('adds nothing to the audit trail for a summary it refuses, nor for a run that left nothing to verify', async () => {
    const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    expect(await run(['--verify', file(runSummary({ dryRun: true })), '--target', 'TGT'])).toBe(2);
    organization = { Id: OTHER_ORG_ID, IsSandbox: true };
    expect(await run(['--verify', file(runSummary()), '--target', 'TGT'])).toBe(1);

    expect(trail()).toEqual([]);
  });
});

describe('syncVerificationLines', () => {
  it('names the texts a name of the source was left in, those to read again, and whom it looked for nowhere', () => {
    const contact = {
      objectApiName: 'Contact',
      compared: 3,
      sourceChanged: 0,
      targetChanged: 0,
      notInSource: 0,
      fields: [],
      anonymized: ['Description', 'Title'],
    };
    const lines = syncVerificationLines(
      verification({
        verdict: 'partial',
        rewritten: [
          {
            ...contact,
            namesLeft: [{ field: 'Description', records: 2 }],
            namesToRead: [{ field: 'Title', records: 1 }],
          },
        ],
        peopleNotRead: [
          { objectApiName: 'Lead', code: 'INSUFFICIENT_ACCESS', people: 1, from: ['Task'] },
        ],
      }),
      'TGT',
    );
    expect(lines).toContain(
      '    a name of the source left, whole or half of it, in 1 text(s) the run anonymized: ' +
        'Description on 2 record(s)',
    );
    expect(lines).toContain(
      '    to read again, words that may be a name or say something else, in 1 text(s): Title on ' +
        '1 record(s)',
    );
    expect(lines.join('\n')).toContain(
      'not looked for in the texts: the name of 1 Lead record the Task records point at, which could not be read',
    );
    const clean = syncVerificationLines(verification({ rewritten: [contact] }), 'TGT');
    expect(clean.join('\n')).not.toMatch(/name of the source|to read again|not looked for/);
  });

  it('names the fields the target rewrote and the contact points someone can be reached at, counts and names only', () => {
    const lines = syncVerificationLines(
      verification({
        verdict: 'partial',
        rewritten: [
          {
            objectApiName: 'Contact',
            compared: 2,
            sourceChanged: 1,
            targetChanged: 0,
            notInSource: 0,
            fields: [{ field: 'Title', records: 2 }],
          },
          {
            objectApiName: 'Lead',
            compared: 2,
            sourceChanged: 0,
            targetChanged: 0,
            notInSource: 0,
            fields: [],
            anonymized: ['Company', 'LastName'],
          },
          {
            objectApiName: 'Account',
            compared: 0,
            sourceChanged: 0,
            targetChanged: 0,
            notInSource: 0,
            fields: [],
            unchecked: 'the source org would not describe Account',
          },
        ],
        contactPoints: {
          records: 3,
          reachable: 1,
          fields: [{ objectApiName: 'Contact', field: 'Email', values: 1 }],
        },
      }),
      'TGT',
    );

    expect(lines).toContain(
      '  Contact: 2 compared (not compared: 1 changed in the source since the run began), 1 ' +
        'field(s) TGT holds otherwise: Title on 2 — rewritten as the run wrote them: the ' +
        "target's automation, or a value it sets itself",
    );
    expect(lines).toContain('  Account: not compared (the source org would not describe Account)');
    expect(lines).toContain(
      '  Lead: 2 compared (not compared: 2 field(s) the run anonymized: Company, LastName), ' +
        'every field as the run wrote it',
    );
    expect(lines).toContain(
      'contact points: 1 someone can be reached at, in 3 record(s) read, which the run should ' +
        'have written unreachable (Contact.Email 1)',
    );
  });

  it('says none compared, and why, of an object no record of whose sample it could compare: never that every field is as the run wrote it', () => {
    const lines = syncVerificationLines(
      verification({
        verdict: 'partial',
        rewritten: [
          {
            objectApiName: 'Contact',
            compared: 0,
            sourceChanged: 0,
            targetChanged: 0,
            notInSource: 0,
            notInTarget: 1,
            fields: [],
          },
          {
            objectApiName: 'Lead',
            compared: 0,
            sourceChanged: 0,
            targetChanged: 2,
            notInSource: 0,
            fields: [],
          },
        ],
      }),
      'TGT',
    );

    expect(lines).toContain('  Contact: none compared (not compared: 1 no longer in TGT)');
    expect(lines).toContain('  Lead: none compared (not compared: 2 changed in TGT since the run)');
    expect(lines.join('\n')).not.toContain('every field as the run wrote it');
  });

  it('says to verify again a sample an org did not answer the read of, and not one it refused', () => {
    const notRead = {
      compared: 0,
      sourceChanged: 0,
      targetChanged: 0,
      notInSource: 0,
      fields: [],
    };
    const lines = syncVerificationLines(
      verification({
        verdict: 'partial',
        rewritten: [
          { ...notRead, objectApiName: 'Contact', unchecked: 'socket hang up', mayPass: true },
          { ...notRead, objectApiName: 'Lead', unchecked: 'INVALID_FIELD' },
        ],
      }),
      'TGT',
    );

    expect(lines).toContain(
      '  Contact: not compared (socket hang up); verify the run again once both orgs answer',
    );
    expect(lines).toContain('  Lead: not compared (INVALID_FIELD)');
  });
});
