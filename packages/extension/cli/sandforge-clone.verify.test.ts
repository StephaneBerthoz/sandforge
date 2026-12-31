import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Connection } from 'jsforce';
import type { ForgeRunVerification } from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

/** What the verifier was built with and asked. */
const verifierCalls: Array<{ deps: RunVerifierDeps; run: RunToVerify }> = [];
let verifierAnswer: ForgeRunVerification;
// The verification is the wizard's own, tested on its own: here, what the
// command hands it and what it makes of the answer.
vi.mock('../src/modules/forge/RunVerifier.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/forge/RunVerifier.js')>();
  return {
    ...actual,
    verifiedOrg: (conn: { alias: string }) => ({ org: conn.alias }),
    RunVerifier: class {
      constructor(private readonly deps: RunVerifierDeps) {}
      async verify(run: RunToVerify): Promise<ForgeRunVerification> {
        verifierCalls.push({ deps: this.deps, run });
        return verifierAnswer;
      }
    },
  };
});

import { loadOrg, makeConn } from './sfSession.js';
import type { RunToVerify, RunVerifierDeps } from '../src/modules/forge/RunVerifier.js';
import { main, verificationLines } from './sandforge-clone';
import { nodeRunJournal } from '../src/modules/forge/ForgeRunJournal.js';
import { journalRemovalPlan, removalsPath, runKey } from '../src/modules/forge/cloneRunRemovals.js';
import { cloneRan } from '../src/modules/audit/orgInventory.fixtures.js';
import { refusedSummary } from './runRefused.js';
import { sfDisplayFailure } from './sfFailure.js';

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** Run the command and return the exit code it stopped on, or the error it threw. */
async function run(args: string[]): Promise<number | undefined | Error> {
  try {
    await main(['node', 'sandforge-clone.ts', ...args]);
    return undefined;
  } catch (err: unknown) {
    if (err instanceof ExitCalled) return err.code;
    return err as Error;
  }
}

/** The org the run wrote to, by its own id. */
const TARGET_ORG = '00D000000000002AAA';

const SRC = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}SRC`;
const TGT = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** The summary a real run printed with `--json`: an account and a contact created, an account linked to. */
function runSummary(
  overrides: Record<string, unknown> = {},
  result: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    tool: 'sandforge-clone',
    version: 1,
    source: 'SRC',
    target: 'TGT',
    targetOrgId: TARGET_ORG,
    record: SRC('001', 1),
    dryRun: false,
    result: {
      remapTable: {
        [SRC('001', 1)]: TGT('001', 1),
        [SRC('003', 1)]: TGT('003', 1),
        [SRC('001', 2)]: TGT('001', 2),
      },
      existingSourceIds: [SRC('001', 2)],
      updatedSourceIds: [],
      createdByObject: [
        { objectApiName: 'Account', sourceIds: [SRC('001', 1)] },
        { objectApiName: 'Contact', sourceIds: [SRC('003', 1)] },
      ],
      writtenBetween: { first: '2026-10-01T10:00:00.000Z', last: '2026-10-01T10:00:05.000Z' },
      writtenWithoutFields: [
        {
          objectApiName: 'Contact',
          rows: 1,
          fields: [{ field: 'ReportsToId', refusedBy: 'lookup-filter', rows: 1 }],
        },
      ],
      ...result,
    },
    elapsedMs: 9_000,
    finishedAt: '2026-10-01T10:00:06.000Z',
    ...overrides,
  };
}

/** A verification that found everything as the run wrote it. */
function verification(overrides: Partial<ForgeRunVerification> = {}): ForgeRunVerification {
  return {
    verdict: 'verified',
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
    ...overrides,
  };
}

describe('sandforge-clone --verify', () => {
  let dir: string;
  let printed: string[];
  let stdout: string[];
  let stderr: string[];
  let organization: { Id: string; IsSandbox: boolean };
  let unreachable: Set<string>;

  function file(content: unknown, name = 'clone-summary.json'): string {
    const path = join(dir, name);
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content), 'utf8');
    return path;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    verifierCalls.length = 0;
    verifierAnswer = verification();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-verify-'));
    printed = [];
    stdout = [];
    stderr = [];
    organization = { Id: TARGET_ORG, IsSandbox: true };
    unreachable = new Set();
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      stderr.push(String(line));
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    });
    vi.mocked(loadOrg).mockImplementation(async (alias) => {
      // What loadOrg throws for an alias sf does not know: sf's own document,
      // printed on stdout as the command fails, read into what to do.
      if (unreachable.has(alias)) {
        throw sfDisplayFailure(
          alias,
          Object.assign(new Error(`Command failed: sf org display --target-org ${alias} --json`), {
            status: 1,
            stdout: JSON.stringify({
              status: 1,
              name: 'NamedOrgNotFoundError',
              message: `No authorization information found for ${alias}.`,
            }),
            stderr: '',
          }),
        );
      }
      return {
        alias,
        username: '',
        instanceUrl: `https://${alias.toLowerCase()}.example.com`,
        accessToken: 'token',
      };
    });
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
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('its command line', () => {
    it.each([
      ['no org', ['--verify', 'clone-summary.json']],
      ['no summary', ['--verify', '--target', 'TGT']],
      ['a source with no alias', ['--verify', 'clone-summary.json', '--target', 'TGT', '--source']],
      [
        'a flag of a removal',
        ['--verify', 'clone-summary.json', '--target', 'TGT', '--include-changed'],
      ],
      ['a flag of the clone', ['--verify', 'clone-summary.json', '--target', 'TGT', '--dry-run']],
      [
        '--remove beside it',
        ['--verify', 'clone-summary.json', '--target', 'TGT', '--remove', 'x.json'],
      ],
    ])('exits 2 on %s, before anything is read', async (_label, args) => {
      expect(await run(args)).toBe(2);
      expect(loadOrg).not.toHaveBeenCalled();
      expect(stderr.join('')).toContain('--verify takes');
    });
  });

  describe('the summary it reads', () => {
    it("refuses a dry run's summary, which wrote nothing, before contacting any org", async () => {
      const path = file(runSummary({ dryRun: true }, { createdByObject: [] }));
      expect(await run(['--verify', path, '--target', 'TGT'])).toBe(2);
      expect(stderr.join('')).toContain(
        `--verify ${path} is the summary of a dry run, which wrote nothing to the target: ` +
          'there is nothing of it to verify.',
      );
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it("refuses a refused run's summary, which wrote nothing, before contacting any org", async () => {
      const path = file(
        refusedSummary(
          { tool: 'sandforge-clone', source: 'SRC', target: 'TGT', elapsedMs: 12 },
          {
            code: 'MAX_TOTAL_EXCEEDED',
            message: 'The run would write 6 records. Nothing was written.',
          },
        ),
      );

      expect(await run(['--verify', path, '--target', 'TGT'])).toBe(2);

      expect(stderr.join('')).toBe(
        `--verify ${path} is the summary of a run refused before its first write ` +
          '(MAX_TOTAL_EXCEEDED), which wrote nothing to the target: there is nothing of it to ' +
          'verify.\n',
      );
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it('verifies from a summary Windows PowerShell saved in UTF-16 with >', async () => {
      const path = file(runSummary());
      writeFileSync(path, Buffer.from(`\uFEFF${JSON.stringify(runSummary())}`, 'utf16le'));

      expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();
      expect(verifierCalls).toHaveLength(1);
    });

    it('refuses a file that is not a summary of the command', async () => {
      expect(await run(['--verify', file({ tool: 'sandforge-frozen' }), '--target', 'TGT'])).toBe(
        2,
      );
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it('refuses another alias than the one a summary without the org id names', async () => {
      const path = file(runSummary({ targetOrgId: undefined }));
      expect(await run(['--verify', path, '--target', 'OTHER'])).toBe(2);
      expect(stderr.join('')).toContain('give --target TGT');
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it('refuses an org that is not the one the run wrote to, before reading a record', async () => {
      organization = { Id: '00D000000000009AAA', IsSandbox: true };
      expect(await run(['--verify', file(runSummary()), '--target', 'TGT'])).toBe(1);
      expect(stderr.join('')).toContain('is not the org the run wrote to');
      expect(verifierCalls).toEqual([]);
    });

    it('refuses another org under its code, its line and, with --json, stdout naming it, as a removal refuses it', async () => {
      // Refused so, it said a sentence with no code on stderr and left stdout
      // empty, where the removal of the same summary names OTHER_ORG.
      organization = { Id: '00D000000000009AAA', IsSandbox: true };
      const path = file(runSummary());

      expect(await run(['--verify', path, '--target', 'TGT', '--json'])).toBe(1);

      expect(stderr.join('')).toContain(
        `refused (OTHER_ORG): TGT is not the org the run wrote to (${TARGET_ORG}), and its ` +
          'records are verified in that org only. Nothing of the run was read.\n',
      );
      expect(JSON.parse(stdout.join(''))).toMatchObject({
        tool: 'sandforge-clone',
        action: 'verify',
        summary: path,
        target: 'TGT',
        refused: { code: 'OTHER_ORG' },
      });
      expect(verifierCalls).toEqual([]);
    });
  });

  describe('the verification', () => {
    it('reads when a run the target did not date ended by the org’s clock its journal kept', async () => {
      const startedAt = '2026-10-01T10:00:00.000Z';
      const journal = file(
        [
          { run: { journalId: 'run', targetOrgId: TARGET_ORG, startedAt } },
          { part: { n: 0, startedAt } },
          ['c', SRC('001', 1), TGT('001', 1), 'Account'],
          ['q', '2026-10-01T10:00:06.000Z', 3_600_000],
        ]
          .map((line) => `${JSON.stringify(line)}\n`)
          .join(''),
        'run.ndjson',
      );
      const undated = (kept?: string) =>
        file(runSummary(kept ? { journal: kept, part: 0 } : {}, { writtenBetween: undefined }));

      expect(await run(['--verify', undated(journal), '--target', 'TGT'])).toBeUndefined();
      expect(await run(['--verify', undated(), '--target', 'TGT'])).toBeUndefined();

      const [kept, unkept] = verifierCalls.map((call) => call.run);
      const recorded = { runRecordedAt: new Date('2026-10-01T10:00:06.000Z') };
      expect(kept).toMatchObject({ ...recorded, runRecordedAheadMs: 3_600_000 });
      // As the org's clock stands now, which the verification reads.
      expect(unkept).toMatchObject(recorded);
      expect(unkept).not.toHaveProperty('runRecordedAheadMs');
    });

    it('reads back the records the run created, dated as the target dated the run, against the summary’s source', async () => {
      expect(await run(['--verify', file(runSummary()), '--target', 'TGT'])).toBeUndefined();

      expect(verifierCalls).toHaveLength(1);
      const [{ deps, run: verified }] = verifierCalls;
      expect(deps).toEqual({ target: { org: 'TGT' }, source: { org: 'SRC' } });
      expect(verified.records).toEqual([
        { objectApiName: 'Contact', ids: [TGT('003', 1)] },
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);
      expect(verified.runEndedAt).toEqual(new Date('2026-10-01T10:00:05.000Z'));
      // The one contact it created: every row of the object.
      expect(verified.writtenWithout).toEqual({ Contact: { ReportsToId: 'all' } });
      expect(printed).toContain('verification: VERIFIED (2 readings of TGT)');
    });

    it('hands the verification of a resume the window its own part of the journal says, not the one the killed part began', async () => {
      const [killed, resumed] = ['2026-10-01T09:54:00.000Z', '2026-10-01T09:59:00.000Z'];
      const journal = file(
        [
          { run: { journalId: 'run', targetOrgId: TARGET_ORG, startedAt: killed } },
          { part: { n: 0, startedAt: killed } },
          ['c', SRC('001', 1), TGT('001', 1), 'Account'],
          { part: { n: 1, startedAt: resumed } },
          ['c', SRC('003', 1), TGT('003', 1), 'Contact'],
        ]
          .map((line) => `${JSON.stringify(line)}\n`)
          .join(''),
        'run.ndjson',
      );
      organization = { ...organization, CreatedDate: '2026-10-01T09:59:10.000Z' } as never;
      const window = { first: '2026-10-01T09:55:00.000Z', last: '2026-10-01T10:00:05.000Z' };
      const summary = file(
        runSummary(
          { journal, part: 1 },
          {
            writtenBetween: window,
            createdByObject: [{ objectApiName: 'Contact', sourceIds: [SRC('003', 1)] }],
          },
        ),
      );

      expect(await run(['--verify', summary, '--target', 'TGT'])).toBeUndefined();

      expect(verifierCalls[0].run).toMatchObject({
        records: [{ objectApiName: 'Contact', ids: [TGT('003', 1)] }],
        runStartedAt: new Date('2026-10-01T09:59:10.000Z'),
        runEndedAt: new Date(window.last),
        takenUp: true,
      });
    });

    // Run for real on a whole org: the second of a pair of accounts under one
    // external id was linked to the first, which the run had written. Left
    // out of the records verified, the run's own account was counted among
    // the records its user created besides ("moreInTheWindow"), and the
    // verification ended partial.
    it('reads back a record the run created that another of its rows is linked to', async () => {
      const summary = runSummary(
        {},
        {
          remapTable: {
            [SRC('001', 1)]: TGT('001', 1),
            [SRC('003', 1)]: TGT('003', 1),
            [SRC('001', 2)]: TGT('001', 2),
            [SRC('001', 3)]: TGT('001', 1),
          },
          existingSourceIds: [SRC('001', 2), SRC('001', 3)],
        },
      );

      expect(await run(['--verify', file(summary), '--target', 'TGT'])).toBeUndefined();

      expect(verifierCalls[0]?.run.records).toEqual([
        { objectApiName: 'Contact', ids: [TGT('003', 1)] },
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);
    });

    it('hands the verification the run’s window and the lookups it left empty on a lookup filter’s refusal', async () => {
      const leftEmpty = [
        { objectApiName: 'Contact', field: 'ReportsToId', records: 1, recordIds: [TGT('003', 1)] },
      ];
      expect(
        await run([
          '--verify',
          file(runSummary({}, { lookupsLeftEmptyByFilter: leftEmpty })),
          '--target',
          'TGT',
        ]),
      ).toBeUndefined();

      const [{ run: verified }] = verifierCalls;
      expect(verified.runStartedAt).toEqual(new Date('2026-10-01T10:00:00.000Z'));
      expect(verified.leftEmptyByFilter).toEqual(leftEmpty);
    });

    it('hands the verification the fields the run was told to leave out and to rename, which hold no lookup of it', async () => {
      const choices = {
        fieldExclusions: { Contact: ['AccountId'] },
        fieldMappings: { Contact: { ReportsToId: 'Manager__c' } },
      };
      expect(
        await run(['--verify', file(runSummary({}, choices)), '--target', 'TGT']),
      ).toBeUndefined();
      expect(await run(['--verify', file(runSummary()), '--target', 'TGT'])).toBeUndefined();

      const [said, unsaid] = verifierCalls.map((call) => call.run);
      expect(said).toMatchObject(choices);
      expect(said).not.toHaveProperty('leftOutUnknown');
      // The summary of an earlier version, whose journal is not named either.
      expect(unsaid).toMatchObject({ leftOutUnknown: true });
    });

    // Verified from its journal on a scratch org, a clone of the whole org of
    // person accounts and synced quotes was partial with every record there:
    // its synced quote, left empty as the run said, read as a broken lookup,
    // and the contacts the platform wrote with its person accounts as ten
    // created besides.
    it('hands the verification what a clone of the whole org leaves empty, and what the platform wrote with its records', async () => {
      const summary = runSummary(
        { record: undefined, wholeOrg: true, objects: [{ objectApiName: 'Account' }] },
        {
          remapTable: {
            [SRC('001', 1)]: TGT('001', 1),
            [SRC('003', 1)]: TGT('003', 1),
            [SRC('001', 2)]: TGT('001', 2),
            [SRC('003', 2)]: TGT('003', 2),
          },
          existingSourceIds: [SRC('001', 2), SRC('003', 2)],
          withTheirRecordSourceIds: [SRC('003', 2)],
        },
      );

      expect(await run(['--verify', file(summary), '--target', 'TGT'])).toBeUndefined();

      const [{ run: verified }] = verifierCalls;
      expect(verified.leftEmptyByTheRun).toEqual({ Opportunity: ['SyncedQuoteId'] });
      expect(verified.withTheirRecord).toEqual([SRC('003', 2)]);
      // The platform's contact is the run's, never among those it created.
      expect(verified.records).toEqual([
        { objectApiName: 'Contact', ids: [TGT('003', 1)] },
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);
    });

    it('hands the verification no lookup left empty by a run of records, which fills them all in', async () => {
      expect(await run(['--verify', file(runSummary()), '--target', 'TGT'])).toBeUndefined();

      const [{ run: verified }] = verifierCalls;
      expect(verified.leftEmptyByTheRun).toEqual({});
      expect(verified.withTheirRecord).toBeUndefined();
    });

    it('reads the source records in the org --source names', async () => {
      await run(['--verify', file(runSummary()), '--target', 'TGT', '--source', 'UAT-COPY']);
      expect(verifierCalls[0].deps.source).toEqual({ org: 'UAT-COPY' });
    });

    it('verifies without the lookups when the source cannot be reached, and says why', async () => {
      unreachable.add('SRC');
      expect(await run(['--verify', file(runSummary()), '--target', 'TGT'])).toBeUndefined();
      expect(verifierCalls[0].deps.source).toEqual({
        unavailable:
          'the org the run read from, SRC, could not be reached: sf does not know SRC: ' +
          '"sf alias list" names the aliases it knows; "sf org login web --alias SRC" adds it, with ' +
          '"--instance-url https://test.salesforce.com" added for a sandbox or a scratch org (in a ' +
          'CI job, "sf org login jwt" or "sf org login sfdx-url"). "pnpm exec tsx ' +
          'packages/extension/cli/sandforge.ts doctor" checks the Salesforce CLI and lists the ' +
          'orgs it holds. Nothing was read from SRC.',
      });
    });

    it('dates a run the target did not date by when it ended', async () => {
      await run([
        '--verify',
        file(runSummary({}, { writtenBetween: undefined })),
        '--target',
        'TGT',
      ]);
      expect(verifierCalls[0].run.runEndedAt).toBeUndefined();
      expect(verifierCalls[0].run.runRecordedAt).toEqual(new Date('2026-10-01T10:00:06.000Z'));
    });

    it('is refused under its code when the target does not say what org it is, where it ended on FATAL', async () => {
      vi.mocked(makeConn).mockReturnValue({
        query: vi.fn(async () => ({ totalSize: 0, done: true, records: [] })),
      } as unknown as Connection);

      expect(await run(['--verify', file(runSummary()), '--target', 'TGT'])).toBe(1);

      expect(stderr.join('')).toContain(
        'refused (ORG_UNTYPED): TGT did not say what org it is (The org gave no Organization ' +
          'record: whether it is a sandbox cannot be told.), and a run is read in the org it ' +
          'wrote to only. "sf org display --target-org TGT" says what sf holds for it. Nothing ' +
          'of the run was read.',
      );
      expect(verifierCalls).toEqual([]);
    });

    it('names View Setup and Configuration for an org whose user may not read its Organization record', async () => {
      vi.mocked(makeConn).mockReturnValue({
        query: vi.fn(async () => {
          throw Object.assign(new Error("sObject type 'Organization' is not supported."), {
            errorCode: 'INVALID_TYPE',
          });
        }),
      } as unknown as Connection);

      expect(await run(['--verify', file(runSummary()), '--target', 'TGT'])).toBe(1);

      expect(stderr.join('')).toContain(
        "refused (ORG_UNTYPED): TGT would not show its Organization record (sObject type 'Organization' " +
          'is not supported.): reading it takes the View Setup and Configuration permission, which ' +
          'the user SandForge connects as lacks: give it to them, or connect as a user who has ' +
          'it. Nothing of the run was read.',
      );
      expect(verifierCalls).toEqual([]);
    });

    it('takes what an earlier removal of the summary kept beside it as no change since the run', async () => {
      const path = file(runSummary());
      const stamps = { [TGT('001', 1)]: '2026-10-01T11:00:07.000+0000' };
      const { runKey } = await import('./sandforge-clone.js');
      file(
        {
          tool: 'sandforge-clone',
          version: 1,
          run: runKey([
            { objectApiName: 'Contact', ids: [TGT('003', 1)] },
            { objectApiName: 'Account', ids: [TGT('001', 1)] },
          ]),
          removalStamps: stamps,
          removalSpans: [],
        },
        'clone-summary.removals.json',
      );
      await run(['--verify', path, '--target', 'TGT']);
      expect(verifierCalls[0].run.removalStamps).toEqual(stamps);
    });

    it('looks only for the records an earlier --remove of the summary left, and for none when it took them all', async () => {
      // They read as missing: the verification looked for records the
      // removal had deleted, where the panel looks for what is left.
      const path = file(runSummary());
      const { runKey } = await import('./sandforge-clone.js');
      const key = runKey([
        { objectApiName: 'Contact', ids: [TGT('003', 1)] },
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);
      const removals = (removalLeft: string[]) =>
        file(
          {
            tool: 'sandforge-clone',
            version: 1,
            run: key,
            removalStamps: {},
            removalSpans: [],
            removalLeft,
          },
          'clone-summary.removals.json',
        );

      removals([TGT('001', 1)]);
      await run(['--verify', path, '--target', 'TGT']);
      expect(verifierCalls[0].run.records).toEqual([
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);

      verifierCalls.length = 0;
      removals([]);
      expect(await run(['--verify', path, '--target', 'TGT'])).toBeUndefined();
      expect(verifierCalls).toEqual([]);
      expect(printed).toContain(
        'An earlier --remove of the run deleted every record it created: there is nothing of it to verify.',
      );
    });

    it('looks only for what a --remove of the run’s journal left, from the summary saved elsewhere', async () => {
      const journals = join(dir, 'journal');
      vi.stubEnv('SANDFORGE_JOURNAL_DIR', journals);
      const journal = await cloneRan(journals, 'sandforge-clone-run', TARGET_ORG, [
        ['Account', TGT('001', 1)],
        ['Contact', TGT('003', 1)],
      ]);
      const read = await nodeRunJournal(journals).readAt(journal, 'all');
      if (!read) throw new Error('no journal');
      const stamps = { [TGT('001', 1)]: '2026-10-01T11:00:07.000+0000' };
      writeFileSync(
        removalsPath(journal),
        JSON.stringify({
          tool: 'sandforge-clone',
          version: 1,
          run: runKey(journalRemovalPlan(read)),
          removalStamps: stamps,
          removalSpans: [],
          removalLeft: [TGT('001', 1)],
        }),
        'utf8',
      );

      await run(['--verify', file({ ...runSummary(), journal, part: 0 }), '--target', 'TGT']);

      expect(verifierCalls[0].run.records).toEqual([
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);
      expect(verifierCalls[0].run.removalStamps).toEqual(stamps);
    });

    it.each([
      ['partial', 3],
      ['unstable', 4],
    ] as const)('exits %s with %i', async (verdict, code) => {
      verifierAnswer = verification({ verdict });
      expect(await run(['--verify', file(runSummary()), '--target', 'TGT'])).toBe(code);
    });

    it('prints the verification as JSON alone on stdout under --json, every other line on stderr', async () => {
      verifierAnswer = verification({ verdict: 'partial' });
      expect(await run(['--verify', file(runSummary()), '--target', 'TGT', '--json'])).toBe(3);
      const out = JSON.parse(stdout.join('')) as Record<string, unknown>;
      expect(out).toMatchObject({
        tool: 'sandforge-clone',
        action: 'verify',
        target: 'TGT',
        targetOrgId: TARGET_ORG,
        source: 'SRC',
        result: verifierAnswer,
      });
      expect(printed).toEqual([]);
    });

    it('verifies nothing of a run that created no record', async () => {
      expect(
        await run(['--verify', file(runSummary({}, { createdByObject: [] })), '--target', 'TGT']),
      ).toBeUndefined();
      expect(verifierCalls).toEqual([]);
      expect(printed).toContain('The run created no record: there is nothing of it to verify.');
    });
  });
});

describe('sandforge-clone verification lines', () => {
  it('names what is not there, each lookup that does not hold, and the records changed since the run', () => {
    const lines = verificationLines(
      {
        verdict: 'partial',
        verifiedAt: '2026-10-01T11:00:00.000Z',
        attempts: 2,
        objects: [
          {
            objectApiName: 'Contact',
            expected: 3,
            present: 1,
            deleted: 1,
            notVisible: 1,
            changed: 1,
            changedRecords: [
              {
                recordId: TGT('003', 1),
                modifiedAt: '2026-10-01T10:30:00.000+0000',
                modifiedById: '005000000000002AAA',
              },
            ],
            deletedIds: [TGT('003', 2)],
            notVisibleIds: [TGT('003', 3)],
            linksChecked: 2,
            linksBroken: 2,
            brokenLinks: [
              {
                recordId: TGT('003', 1),
                field: 'AccountId',
                expected: TGT('001', 1),
                found: TGT('001', 7),
              },
              {
                recordId: TGT('003', 1),
                field: 'ReportsToId',
                expected: TGT('003', 9),
                found: null,
              },
            ],
          },
          {
            objectApiName: 'Invoice__c',
            expected: 1,
            present: 0,
            deleted: 0,
            notVisible: 0,
            changed: 0,
            changedRecords: [],
            deletedIds: [],
            notVisibleIds: [],
            linksChecked: 0,
            linksBroken: 0,
            brokenLinks: [],
            error: "INVALID_TYPE: sObject type 'Invoice__c' is not supported.",
          },
        ],
        linksUnchecked: undefined,
      },
      'TGT',
    );
    expect(lines).toEqual([
      'verification: PARTIAL (2 readings of TGT)',
      '  Contact: 1 of 3 there, 1 in the recycle bin, 1 neither there nor in the recycle bin, out of sight; lookups: 2 checked, 2 do not hold',
      `      ${TGT('003', 1)}: AccountId points at ${TGT('001', 7)}, the run set it to ${TGT('001', 1)}`,
      `      ${TGT('003', 1)}: ReportsToId is empty, the run set it to ${TGT('003', 9)}`,
      "  Invoice__c: not read (INVALID_TYPE: sObject type 'Invoice__c' is not supported.)",
      'changed since the run: 1 record(s), which --remove keeps unless --include-changed',
      `      Contact ${TGT('003', 1)}: modified 2026-10-01T10:30:00.000+0000 by 005000000000002AAA`,
    ]);
  });

  it("says how many more records of an object the run's user created during the run than the run wrote", () => {
    const lines = verificationLines(
      {
        verdict: 'partial',
        verifiedAt: '2026-10-01T11:00:00.000Z',
        attempts: 2,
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
            linksChecked: 0,
            linksBroken: 0,
            brokenLinks: [],
            moreInTheWindow: 200,
          },
        ],
      },
      'TGT',
    );
    expect(lines).toEqual([
      'verification: PARTIAL (2 readings of TGT)',
      '  Contact: 2 of 2 there; no lookup the run set to check',
      "      200 more Contact record(s) were created in TGT during the run by the run's user than " +
        "the run wrote: the target's automation, another session writing as that user, or a call written twice",
    ]);
  });

  it('names the feed items more than the run wrote by their types, when the target says them', () => {
    const lines = verificationLines(
      {
        verdict: 'partial',
        verifiedAt: '2026-10-01T11:00:00.000Z',
        attempts: 2,
        objects: [
          {
            objectApiName: 'FeedItem',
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
            withTheirRecord: 7,
            moreInTheWindow: 3,
            moreInTheWindowByType: { CallLogPost: 1, TextPost: 2 },
          },
        ],
      },
      'TGT',
    );
    expect(lines.at(-1)).toBe(
      '      3 more FeedItem record(s) (1 CallLogPost, 2 TextPost) were created in TGT during the ' +
        "run by the run's user than the run wrote and the platform wrote with its records: the " +
        "target's automation, another session writing as that user, or a call written twice",
    );
  });

  it('counts the lookups the target explains apart from those that do not hold, and names each with why', () => {
    const lines = verificationLines(
      {
        verdict: 'verified',
        verifiedAt: '2026-10-01T11:00:00.000Z',
        attempts: 2,
        objects: [
          {
            objectApiName: 'Case',
            expected: 20,
            present: 20,
            deleted: 0,
            notVisible: 0,
            changed: 0,
            changedRecords: [],
            deletedIds: [],
            notVisibleIds: [],
            linksChecked: 20,
            linksBroken: 0,
            brokenLinks: [],
            linksLeftEmptyByFilter: 3,
            linksSetByAutomation: 1,
            explainedLinks: [
              {
                recordId: TGT('500', 1),
                field: 'AssetId',
                expected: TGT('02i', 1),
                found: null,
                cause: 'lookup-filter',
              },
              {
                recordId: TGT('500', 2),
                field: 'Cloned_Risk__c',
                expected: TGT('02i', 1),
                found: TGT('02i', 7),
                cause: 'automation',
              },
            ],
          },
        ],
      },
      'TGT',
    );
    expect(lines).toEqual([
      'verification: VERIFIED (2 readings of TGT)',
      "  Case: 20 of 20 there; lookups: 20 checked, 16 hold, 3 left empty by the target's lookup filter, as the run said, 1 set by the target's automation during the run",
      `      ${TGT('500', 1)}: AssetId is empty: the target's lookup filter refused ${TGT('02i', 1)}, and the run left it empty`,
      `      ${TGT('500', 2)}: Cloned_Risk__c points at ${TGT('02i', 7)}, which the target's automation created during the run; the run set it to ${TGT('02i', 1)}`,
    ]);
  });

  it('counts the lookups the run left empty as it said apart, and the records the platform wrote with its own', () => {
    const lines = verificationLines(
      {
        verdict: 'partial',
        verifiedAt: '2026-10-01T11:00:00.000Z',
        attempts: 2,
        objects: [
          {
            objectApiName: 'Opportunity',
            expected: 24,
            present: 24,
            deleted: 0,
            notVisible: 0,
            changed: 0,
            changedRecords: [],
            deletedIds: [],
            notVisibleIds: [],
            linksChecked: 24,
            linksBroken: 0,
            brokenLinks: [],
            linksLeftEmptyByFilter: 0,
            linksSetByAutomation: 0,
            linksLeftEmptyByTheRun: 1,
            explainedLinks: [
              {
                recordId: TGT('006', 1),
                field: 'SyncedQuoteId',
                expected: TGT('0Q0', 1),
                found: null,
                cause: 'run',
              },
            ],
          },
          {
            objectApiName: 'Contact',
            expected: 22,
            present: 22,
            deleted: 0,
            notVisible: 0,
            changed: 0,
            changedRecords: [],
            deletedIds: [],
            notVisibleIds: [],
            linksChecked: 0,
            linksBroken: 0,
            brokenLinks: [],
            withTheirRecord: 10,
            moreInTheWindow: 1,
          },
        ],
      },
      'TGT',
    );
    expect(lines).toEqual([
      'verification: PARTIAL (2 readings of TGT)',
      '  Opportunity: 24 of 24 there; lookups: 24 checked, 23 hold, 1 left empty by the run, as it said',
      `      ${TGT('006', 1)}: SyncedQuoteId is empty: left empty by the run, as it said, rather than set to ${TGT('0Q0', 1)}`,
      '  Contact: 22 of 22 there, and 10 written by the platform with their record; no lookup the run set to check',
      "      1 more Contact record(s) were created in TGT during the run by the run's user than the run " +
        "wrote and the platform wrote with its records: the target's automation, another session " +
        'writing as that user, or a call written twice',
    ]);
  });

  it('says of an object the run wrote none of what the platform wrote of it with the run’s records, with no count of the run’s own', () => {
    const lines = verificationLines(
      {
        verdict: 'verified',
        verifiedAt: '2026-11-14T10:00:00.000Z',
        attempts: 2,
        objects: [
          {
            objectApiName: 'OpportunityContactRole',
            expected: 0,
            present: 0,
            deleted: 0,
            notVisible: 0,
            changed: 0,
            changedRecords: [],
            deletedIds: [],
            notVisibleIds: [],
            linksChecked: 0,
            linksBroken: 0,
            brokenLinks: [],
            withTheirRecord: 1,
          },
        ],
      },
      'TGT',
    );
    expect(lines).toEqual([
      'verification: VERIFIED (2 readings of TGT)',
      '  OpportunityContactRole: none written by the run, and 1 written by the platform with their record there',
    ]);
  });

  it('names the lookups found empty that the run may have left out on purpose, when nothing says which it did', () => {
    const lines = verificationLines(
      verification({
        verdict: 'partial',
        objects: [
          {
            ...verification().objects[0],
            linksBroken: 1,
            brokenLinks: [
              {
                recordId: TGT('003', 1),
                field: 'AccountId',
                expected: TGT('001', 1),
                found: null,
              },
            ],
            emptyPerhapsByTheRun: ['AccountId'],
          },
        ],
      }),
      'TGT',
    );

    expect(lines).toContain(
      'found empty: Contact.AccountId. The run may have left some of them empty itself: by ' +
        'choice, because the target refused them, or because it was stopped first. What was read ' +
        'of the run does not say which, so all of them are counted among those that do not hold',
    );
  });

  it('says an unstable verification as one to run again, and the lookups it could not check', () => {
    const lines = verificationLines(
      verification({ verdict: 'unstable', attempts: 3, linksUnchecked: 'not kept' }),
      'TGT',
    );
    expect(lines[0]).toBe(
      "verification: UNSTABLE — no two of 3 readings of TGT agreed: something still writes to the run's records; verify again once it is done",
    );
    expect(lines.at(-1)).toBe('lookups not checked: not kept');
  });

  it('says a count of what was created during the run the org did not answer, with what reads it again', () => {
    const found = verification({ createdUnread: 'socket hang up' });
    const lines = verificationLines(
      { ...found, objects: [{ ...found.objects[0]!, createdUnread: 'QUERY_TIMEOUT' }] },
      'TGT',
    );
    const words = (reason: string): string =>
      `whether more were created during the run than it wrote could not be read (${reason}): ` +
      'verify it again once the org answers';
    expect(lines).toContain(`      ${words('QUERY_TIMEOUT')}`);
    expect(lines.at(-1)).toBe(`records: ${words('socket hang up')}`);
  });
});
