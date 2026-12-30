import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Connection } from 'jsforce';
import type { SeedRunVerification } from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

/** What the verifier was asked. */
const verifierCalls: SeedRunToVerify[] = [];
let verifierAnswer: SeedRunVerification;
/** What the verification throws, when it is to fail. */
let verifierError: Error | undefined;
// The verification is tested on its own: here, what the command hands it and
// what it makes of the answer.
vi.mock('../src/modules/seed/SeedRunVerifier.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/seed/SeedRunVerifier.js')>();
  return {
    ...actual,
    SeedRunVerifier: class {
      async verify(input: SeedRunToVerify): Promise<SeedRunVerification> {
        verifierCalls.push(input);
        if (verifierError) throw verifierError;
        return verifierAnswer;
      }
    },
  };
});

import { loadOrg, makeConn } from './sfSession.js';
import type { SeedRunToVerify } from '../src/modules/seed/SeedRunVerifier.js';
import { auditTrailFolderOf, diskAuditTrail } from '../src/modules/audit/diskAuditTrail.js';
import { wroteToOrg } from '../src/modules/audit/auditTrail.js';
import { seedVerificationTotals } from '../src/modules/seed/SeedRunVerifier.js';
import { writtenEarlier } from '../src/test/writtenBy.js';
import { main } from './sandforge-seed';
import { seedVerificationLines } from './seedVerify';

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

async function run(args: string[]): Promise<number | undefined | Error> {
  try {
    await main(['node', 'sandforge-seed.ts', ...args]);
    return undefined;
  } catch (err: unknown) {
    if (err instanceof ExitCalled) return err.code;
    return err as Error;
  }
}

const TARGET_ORG = '00D000000000002AAA';
const OTHER_ORG_ID = '00D000000000009AAA';
const RUN_USER = '005000000000001AAA';
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** The summary a run printed with `--json`: two accounts and a contact, two articles published. */
function runSummary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tool: 'sandforge-seed',
    target: 'TGT',
    targetOrgId: TARGET_ORG,
    dryRun: false,
    startedAt: '2026-10-01T09:59:00.000Z',
    finishedAt: '2026-10-01T10:00:05.000Z',
    result: {
      operationId: 'sandforge-seed-1',
      status: 'success',
      runUserId: RUN_USER,
      objectResults: [
        { objectApiName: 'Account', createdIds: [fakeId('001', 1), fakeId('001', 2)] },
        { objectApiName: 'Contact', createdIds: [fakeId('003', 1)] },
      ],
      knowledge: { publish: { asked: 2, done: 2, notDone: [] } },
    },
    ...overrides,
  };
}

/** The first line of the run's file, as the command writes it, and a line of what it created. */
function runFileLines(runId: string, extra: Record<string, unknown> = {}): string {
  return [
    {
      run: {
        runId,
        configId: 'sandforge-seed',
        configName: 'sandforge-seed',
        sourceOrgId: TARGET_ORG,
        targetOrgId: TARGET_ORG,
        targetAlias: 'TGT',
        targetOrganizationId: TARGET_ORG,
        startedAt: '2026-10-01T09:59:00.000Z',
        links: [
          { objectApiName: 'Contact', field: 'AccountId', parentObject: 'Account', parents: 'run' },
        ],
        ...extra,
      },
    },
    {
      object: 'Account',
      created: [fakeId('001', 1), fakeId('001', 2)],
      at: '2026-10-01T09:59:30.000Z',
    },
    { object: 'Contact', created: [fakeId('003', 1)], at: '2026-10-01T09:59:40.000Z' },
  ]
    .map((line) => JSON.stringify(line))
    .join('\n');
}

/** A verification that found everything as the run wrote it. */
function verification(overrides: Partial<SeedRunVerification> = {}): SeedRunVerification {
  return {
    verdict: 'verified',
    recordsVerdict: 'verified',
    verifiedAt: '2026-10-01T11:00:00.000Z',
    attempts: 2,
    objects: [
      {
        objectApiName: 'Contact',
        expected: 1,
        present: 1,
        deleted: 0,
        notVisible: 0,
        changed: 0,
        changedRecords: [],
        deletedIds: [],
        notVisibleIds: [],
        linksChecked: 1,
        linksBroken: 0,
        brokenLinks: [],
      },
    ],
    linksBy: 'declared',
    contactPoints: { records: 3, reachable: 0, fields: [] },
    ...overrides,
  };
}

describe('sandforge-seed --verify', () => {
  let dir: string;
  let stdout: string[];
  let stderr: string[];
  let organization: { Id: string; IsSandbox: boolean };
  let journal: string | undefined;

  function file(content: unknown, name = 'seed-summary.json'): string {
    const path = join(dir, name);
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content), 'utf8');
    return path;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    verifierCalls.length = 0;
    verifierAnswer = verification();
    verifierError = undefined;
    dir = mkdtempSync(join(tmpdir(), 'sandforge-seed-verify-'));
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
    expect(stderr.join('')).toContain(`--verify ${path} is the summary of a dry run`);
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('verifies from a summary what the run created, with the lookups its file declared and the articles it said it published', async () => {
    mkdirSync(join(dir, 'seed-runs'), { recursive: true });
    const runFile = join(dir, 'seed-runs', 'sandforge-seed-1.ndjson');
    writeFileSync(runFile, runFileLines('sandforge-seed-1'), 'utf8');
    const path = file(runSummary({ runFile }));

    expect(await run(['--verify', path, '--target', 'TGT', '--json'])).toBeUndefined();

    expect(verifierCalls).toHaveLength(1);
    const [input] = verifierCalls;
    expect(input.run.created).toEqual([
      { objectApiName: 'Account', ids: [fakeId('001', 1), fakeId('001', 2)] },
      { objectApiName: 'Contact', ids: [fakeId('003', 1)] },
    ]);
    expect(input.run.links).toEqual([
      { objectApiName: 'Contact', field: 'AccountId', parentObject: 'Account', parents: 'run' },
    ]);
    expect(input.run.runUserId).toBe(RUN_USER);
    expect(input.run.firstWrittenAt).toBe('2026-10-01T09:59:30.000Z');
    expect(input.knowledge).toMatchObject({ publish: { asked: 2, done: 2 } });
    const printed = JSON.parse(stdout.join('')) as Record<string, unknown>;
    expect(printed).toMatchObject({
      tool: 'sandforge-seed',
      version: 1,
      action: 'verify',
      target: 'TGT',
      targetOrgId: TARGET_ORG,
      runId: 'sandforge-seed-1',
      result: { verdict: 'verified', linksBy: 'declared' },
    });
  });

  it('verifies from the run id alone, the file the command kept as it wrote', async () => {
    mkdirSync(join(dir, 'seed-runs'), { recursive: true });
    writeFileSync(
      join(dir, 'seed-runs', 'sandforge-seed-2.ndjson'),
      runFileLines('sandforge-seed-2', { keepContactPoints: true }),
      'utf8',
    );

    expect(await run(['--verify', 'sandforge-seed-2', '--target', 'TGT'])).toBeUndefined();

    expect(verifierCalls[0].run).toMatchObject({
      runId: 'sandforge-seed-2',
      keepContactPoints: true,
      links: [{ field: 'AccountId', parents: 'run' }],
    });
    expect(stdout.join('')).toContain('verification: VERIFIED');
  });

  it('verifies a run of the page by the alias of its org, which its file names by its Organization Id alone', async () => {
    mkdirSync(join(dir, 'seed-runs'), { recursive: true });
    writeFileSync(
      join(dir, 'seed-runs', 'seed-of-the-page.ndjson'),
      runFileLines('seed-of-the-page', {
        targetAlias: undefined,
        targetOrganizationId: undefined,
      }),
      'utf8',
    );

    expect(await run(['--verify', 'seed-of-the-page', '--target', 'TGT'])).toBeUndefined();

    expect(stdout.join('')).toContain('verification: VERIFIED');
  });

  it('verifies a run of the page into a sandbox refreshed since it was registered, and names the page for one whose file has the registered Id alone', async () => {
    const REGISTERED = '00D000000000008AAA';
    mkdirSync(join(dir, 'seed-runs'), { recursive: true });
    const kept = (runId: string, targetOrganizationId?: string): void =>
      writeFileSync(
        join(dir, 'seed-runs', `${runId}.ndjson`),
        runFileLines(runId, {
          targetAlias: undefined,
          targetOrgId: REGISTERED,
          targetOrganizationId,
        }),
        'utf8',
      );
    kept('seed-now', TARGET_ORG);
    expect(await run(['--verify', 'seed-now', '--target', 'TGT'])).toBeUndefined();
    expect(stdout.join('')).toContain('verification: VERIFIED');

    kept('seed-before');
    expect(await run(['--verify', 'seed-before', '--target', 'TGT'])).toBe(1);
    expect(stderr.join('')).toContain(
      `refused (OTHER_ORG): TGT is not the org the run wrote to (${REGISTERED}), and what it ` +
        'wrote is verified in that org only. Nothing of the run was read. The panel made this ' +
        'run, and its file names the org by the Id it was registered with: if TGT is that ' +
        'sandbox, refreshed before the run, verify the run under History on the Seed page.',
    );
    expect(verifierCalls).toHaveLength(1);
  });

  it('exits 3 on a partial verdict and 4 on an unstable one', async () => {
    const path = file(runSummary());
    verifierAnswer = verification({ verdict: 'partial' });
    expect(await run(['--verify', path, '--target', 'TGT'])).toBe(3);
    verifierAnswer = verification({ verdict: 'unstable' });
    expect(await run(['--verify', path, '--target', 'TGT'])).toBe(4);
  });

  it('verifies from a summary Windows PowerShell saved in UTF-16 with >', async () => {
    const path = file(runSummary());
    writeFileSync(path, Buffer.from(`\uFEFF${JSON.stringify(runSummary())}`, 'utf16le'));

    expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();
    expect(verifierCalls).toHaveLength(1);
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

  it('verifies the summary 1.94.0 printed, what its removals did read beside it, and refuses it once they do not read', async () => {
    const printed = readFileSync(writtenEarlier('seedSummary'), 'utf8');
    const { target, targetOrgId } = JSON.parse(printed) as Record<string, string>;
    organization.Id = targetOrgId!;
    const path = file(printed);
    const removals = readFileSync(writtenEarlier('seedSummaryRemovals'), 'utf8');
    file(removals, 'seed-summary.removals.json');
    expect(await run(['--verify', path, '--target', target!])).toBeUndefined();
    // Its removal took every record: nothing of it is left to verify.
    expect(verifierCalls).toHaveLength(0);
    expect(stderr.join('')).not.toContain('does not read');

    vi.mocked(loadOrg).mockClear();
    file(removals.replace('"deleted": 6', '"deleted": "six"'), 'seed-summary.removals.json');
    expect(await run(['--verify', path, '--target', target!])).toBe(2);
    expect(stderr.join('')).toMatch(
      /seed-summary\.removals\.json does not read as what earlier removals did \(undo\.deleted: .*\)\. Move it aside/,
    );
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('refuses the file of a run whose removals are kept and do not read, before any org', async () => {
    const runs = join(dir, 'seed-runs');
    mkdirSync(runs, { recursive: true });
    const runId = 'sandforge-seed-40b6a661-932c-4ae8-a39f-a25d6d3fae54';
    copyFileSync(writtenEarlier('seedRun'), join(runs, `${runId}.ndjson`));
    writeFileSync(join(runs, `${runId}.removal.json`), '{"undo":');

    expect(await run(['--verify', runId, '--target', 'TGT'])).toBe(2);
    expect(stderr.join('')).toMatch(
      /\.removal\.json, which does not read \(it is not JSON\)\. Put/,
    );
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('refuses an org that is not the one the run wrote to, reading nothing of the run', async () => {
    organization = { Id: OTHER_ORG_ID, IsSandbox: true };
    const path = file(runSummary());

    expect(await run(['--verify', path, '--target', 'TGT'])).toBe(1);
    expect(stderr.join('')).toContain('refused (OTHER_ORG)');
    expect(verifierCalls).toHaveLength(0);
  });

  it('says there is nothing to verify of a run an earlier removal took whole', async () => {
    const path = file(runSummary());
    writeFileSync(
      `${path.replace(/\.json$/, '')}.removals.json`,
      JSON.stringify({
        version: 1,
        runId: 'sandforge-seed-1',
        undo: {
          removedAt: '2026-10-01T12:00:00.000Z',
          deleted: 3,
          alreadyGone: 0,
          kept: 0,
          refused: 0,
        },
      }),
    );

    expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();
    expect(stdout.join('')).toContain(
      'deleted every record it created: there is nothing of it to verify',
    );
    expect(loadOrg).not.toHaveBeenCalled();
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
      ['seed_verify', 'seed', 'cli', TARGET_ORG, 'TGT', 'partial', 'partial'],
      ['seed_verify', 'seed', 'cli', TARGET_ORG, 'TGT', 'success', 'verified'],
      ['seed_verify', 'seed', 'cli', TARGET_ORG, 'TGT', 'failure', undefined],
    ]);
    expect(entries[0]?.details).toEqual({
      runId: 'sandforge-seed-1',
      ...seedVerificationTotals(partial),
    });
    expect(entries[0]?.details).toMatchObject({ reachableContactPoints: 1 });
    expect(entries[2]?.details).toEqual({ runId: 'sandforge-seed-1' });
    // A verification reads alone: Home counts no run that wrote of it.
    expect(entries.filter(wroteToOrg)).toEqual([]);
    const kept = JSON.stringify(entries);
    for (const id of [fakeId('001', 1), fakeId('001', 2), fakeId('003', 1)]) {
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

describe('seedVerificationLines', () => {
  it('says what a lookup that does not hold was to point at, how the lookups were read, the contact points and the articles', () => {
    const lines = seedVerificationLines(
      verification({
        verdict: 'partial',
        objects: [
          {
            objectApiName: 'Contact',
            expected: 2,
            present: 2,
            deleted: 0,
            notVisible: 0,
            changed: 0,
            changedRecords: [],
            deletedIds: [],
            notVisibleIds: [],
            linksChecked: 2,
            linksBroken: 1,
            brokenLinks: [
              {
                recordId: fakeId('003', 2),
                field: 'AccountId',
                expected: 'Account',
                found: null,
                parents: 'run',
              },
            ],
          },
        ],
        linksBy: 'described',
        contactPoints: {
          records: 2,
          reachable: 1,
          fields: [{ objectApiName: 'Contact', field: 'Email', values: 1 }],
        },
        knowledge: { articles: 2, published: 1, publishedSaid: 2, linked: 0 },
      }),
      'TGT',
    );

    expect(lines[0]).toBe('verification: PARTIAL (2 readings of TGT)');
    expect(lines).toContain(
      `      ${fakeId('003', 2)}: AccountId is empty, the run set it to a record of Account the run created`,
    );
    expect(lines.join('\n')).toContain('lookups: read from the describe');
    expect(lines).toContain(
      'contact points: 1 someone can be reached at, in 2 record(s) read, where the run drew ' +
        'values that reach nobody (Contact.Email 1)',
    );
    expect(lines).toContain(
      'Knowledge: 1 of 2 article(s) online (the run said it published 2); 0 case link(s) to an article',
    );
  });
});
