import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Connection } from 'jsforce';
import type {
  ForgeRemovalSpan,
  ForgeSweepListing,
  ForgeSweepResult,
  ForgeUndoObjectResult,
} from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
// The files are real; a test can make one write refuse.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, writeFileSync: vi.fn(actual.writeFileSync) };
});
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});
// The removal is the wizard's own, tested on its own: here, what the command
// hands it and what it makes of the answer.
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/forge/ForgeRunRemoval.js')>();
  return { ...actual, removalOrg: vi.fn(), removeRunRecords: vi.fn() };
});
// So is the sweep: here, what the command hands it, when, and what it says of it.
vi.mock('../src/modules/forge/ForgeRunSweep.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/forge/ForgeRunSweep.js')>();
  return { ...actual, listSweep: vi.fn(), sweepParts: vi.fn() };
});
// The mute as it is, unless a test holds its lease to count when it is taken.
vi.mock('../src/modules/forge/AutomationMuteLease.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../src/modules/forge/AutomationMuteLease.js')>();
  return { ...actual, muteForRun: vi.fn(actual.muteForRun) };
});

import { loadOrg, makeConn } from './sfSession.js';
import { startFirstCountAt } from '../src/core/precheck/orgKindLive.js';
import {
  removalOrg,
  removeRunRecords,
  type RemovalOrg,
  type RunRemovalOptions,
  type RunRemovalOutcome,
} from '../src/modules/forge/ForgeRunRemoval.js';
import {
  listSweep,
  sweepParts,
  type SweepInput,
  type SweepOptions,
  type SweepParts,
} from '../src/modules/forge/ForgeRunSweep.js';
import { fingerprintFields, rowFingerprint } from '../src/modules/forge/ForgeInFlight.js';
import { insertCallsIn } from '../src/modules/forge/insertCallJournal.js';
import { ForgeRunStore, memoryRunFile } from '../src/modules/forge/ForgeRunStore.js';
import { storageWrittenDirOf } from '../src/modules/forge/storageWritten.js';
import { JOBS_SETTLED_FOLDER } from '../src/modules/sync/settledJobs.js';
import { refusedSummary } from './runRefused.js';
import { MuteRefusedError, muteForRun } from '../src/modules/forge/AutomationMuteLease.js';
import { nodeRunJournal } from '../src/modules/forge/ForgeRunJournal.js';
import { keyPathOf, memoryJournalKey } from '../src/modules/forge/journalKey.js';
import {
  writePathOrderDefects,
  type WritePathStep,
} from '../src/modules/checkpoint/beforeRunCheckpoint.js';
import { REFUSED_UNTIED_LOOSE, refusedUntiedSweep } from '../src/test/refusedUntiedSweep.js';
import { cloneRan } from '../src/modules/audit/orgInventory.fixtures.js';
import { readOrgInventory } from '../src/modules/audit/orgInventory.js';
import { journalRemovalPlan } from '../src/modules/forge/cloneRunRemovals.js';
import type { MutedAutomation } from '@sandforge/shared';
import {
  main,
  parseRunSummary,
  productionRefusal,
  readEarlierRemovals,
  removalLines,
  removalPlan,
  removalsAfter,
  removalsPath,
  runKey,
  typeOrg,
} from './sandforge-clone';
import { forgeRemovalAnswerSchema } from './env/kinds/forge.js';
import { commandOf, typedWord } from './invocation.js';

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

/** A fake source id: the object's prefix, then a number. */
const SRC = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
/** The record the run gave that source id in the target. */
const TGT = (prefix: string, n: number): string =>
  `${prefix}${String(n + 900).padStart(12, '0')}AAA`;

/** The account the clone started from, created by the run, and the contacts it created under it. */
const ACCOUNT = SRC('001', 1);
const CONTACTS = [SRC('003', 1), SRC('003', 2)];
/** An account the target already held, which the run linked to. */
const HELD = SRC('001', 2);
/** A contact `--upsert` matched by its external id and wrote over. */
const WRITTEN_OVER = SRC('003', 3);
/** A person account's contact, which the platform wrote with an account the run created. */
const PERSON_CONTACT = SRC('003', 4);

const WRITTEN_BETWEEN = { first: '2026-10-01T10:00:00.000Z', last: '2026-10-01T10:00:05.000Z' };

/** The summary a real run printed with `--json`, with what `overrides` replaces in it. */
function runSummary(
  overrides: Record<string, unknown> = {},
  result: Record<string, unknown> = {},
): Record<string, unknown> {
  const mapped = [ACCOUNT, ...CONTACTS, HELD, WRITTEN_OVER, PERSON_CONTACT];
  return {
    tool: 'sandforge-clone',
    version: 1,
    source: 'SRC',
    target: 'TGT',
    targetOrgId: TARGET_ORG,
    record: ACCOUNT,
    dryRun: false,
    upsert: true,
    expandOrphans: false,
    files: false,
    graph: { nodes: 2, edges: 1, waves: 2, cycles: 0, truncated: false },
    result: {
      successCount: 3,
      updatedCount: 1,
      linkedCount: 2,
      wouldInsertCount: 0,
      failedCount: 0,
      skippedCount: 0,
      remapCount: mapped.length,
      existingRecords: [],
      errors: [],
      remapTable: Object.fromEntries(
        mapped.map((id) => [id, TGT(id.slice(0, 3), Number(id.slice(3, 15)))]),
      ),
      existingSourceIds: [HELD, PERSON_CONTACT],
      updatedSourceIds: [WRITTEN_OVER],
      createdByObject: [
        { objectApiName: 'Account', sourceIds: [ACCOUNT] },
        { objectApiName: 'Contact', sourceIds: CONTACTS },
      ],
      withTheirRecordSourceIds: [PERSON_CONTACT],
      writtenBetween: WRITTEN_BETWEEN,
      readByObject: [],
      failedReads: [],
      ...result,
    },
    elapsedMs: 9_000,
    finishedAt: '2026-10-01T10:00:06.000Z',
    ...overrides,
  };
}

/** One object's result, deleted whole unless `overrides` says otherwise. */
function objectResult(
  objectApiName: string,
  planned: number,
  overrides: Partial<ForgeUndoObjectResult> = {},
): ForgeUndoObjectResult {
  return {
    objectApiName,
    planned,
    deleted: planned,
    alreadyGone: 0,
    keptChanged: 0,
    keptDependents: 0,
    refused: 0,
    heldBy: [],
    unchecked: [],
    reasons: [],
    ...overrides,
  };
}

/** What a removal of a summary's run says it left: the command reads what it took instead. */
const noneLeft: RunRemovalOutcome['left'] = async function* () {};

/** A removal that took every record it set out to take. */
const TOOK_ALL: RunRemovalOutcome = {
  objects: [objectResult('Contact', 2), objectResult('Account', 1)],
  cancelled: false,
  gone: [],
  left: noneLeft,
  stamps: {},
};

/**
 * A removal answering `outcome` as the real one goes about it: the sweep it is
 * handed first, once it has read the run's records, and none of them taken
 * once a stop came during that sweep.
 */
function removalAnswering(
  outcome: RunRemovalOutcome,
): (...args: Parameters<typeof removeRunRecords>) => Promise<RunRemovalOutcome> {
  return async (_org, _plan, options) => {
    await options.sweep?.();
    if (options.signal?.aborted) {
      return { objects: [], cancelled: true, gone: [], left: noneLeft, stamps: {} };
    }
    await options.afterRemoval?.();
    return outcome;
  };
}

/**
 * A sweep in parts answering `result`, as the real one goes about it: its
 * listing said as it asks, unless it takes nothing and so asks nothing
 * (`takesNothing`), `first` when the removal makes it, `afterRemoval` once the
 * run's records are gone. What it found made for the run is `made`.
 */
function partsAnswering(
  result: ForgeSweepResult | (() => ForgeSweepResult),
  listing?: ForgeSweepListing,
  made: readonly string[] = [],
  takesNothing = false,
): (org: unknown, input: SweepInput, options: SweepOptions) => SweepParts {
  return (_org, _input, options) => ({
    wouldTake: new Set(made),
    automationMade: new Set(made),
    made: new Set(made),
    late: new Set<string>(),
    gone: new Set<string>(),
    ask: vi.fn(async () => {
      if (listing && !takesNothing) await options.approve?.(listing);
    }),
    listing,
    takes: [],
    first: vi.fn(async () => true),
    afterRemoval: vi.fn(async () => false),
    result: () => (typeof result === 'function' ? result() : result),
    foreseen: () => (typeof result === 'function' ? result() : result),
  });
}

/** The plan the summary of `runSummary` gives a removal, children first. */
const PLAN = [
  { objectApiName: 'Contact', ids: [TGT('003', 2), TGT('003', 1)] },
  { objectApiName: 'Account', ids: [TGT('001', 1)] },
];

/** When a removal ran by the org's clock, and as which user. */
const span = (first: string, last: string): ForgeRemovalSpan => ({
  first,
  last,
  userId: '005000000000001',
});
const FIRST_SPAN = span('2026-10-01T11:00:00.000Z', '2026-10-01T11:00:20.000Z');
const SECOND_SPAN = span('2026-10-01T12:00:00.000Z', '2026-10-01T12:00:20.000Z');

/**
 * What a first removal left on the account it did not reach: as it deleted
 * the contacts, the org dated their account, modified by the removal's user —
 * a date the org writes with an offset `z.iso.datetime()` refuses.
 */
const FIRST_STAMPS = { [TGT('001', 1)]: '2026-10-01T11:00:07.000+0000' };

/**
 * A first removal stopped once it had deleted the contacts: the next one,
 * told nothing, reads their account as changed since the run, and keeps it.
 */
const STOPPED_AFTER_CONTACTS: RunRemovalOutcome = {
  objects: [objectResult('Contact', 2)],
  cancelled: true,
  gone: [TGT('003', 2), TGT('003', 1)],
  left: noneLeft,
  stamps: FIRST_STAMPS,
  span: FIRST_SPAN,
};

describe('sandforge-clone --remove', () => {
  let dir: string;
  let printed: string[];
  let stdout: string[];
  let stderr: string[];
  /** The target as the command reaches it: what its Organization record says. */
  let organization: { Id: string; IsSandbox: boolean };
  /** What the target runs on the objects the removal deletes: nothing, unless a test says. */
  let targetFlows: Array<Record<string, unknown>>;
  let targetTriggers: Array<Record<string, unknown>>;
  /** The objects selected for Change Data Capture, as `PlatformEventChannelMember` lists them. */
  let changeMembers: Array<Record<string, unknown>>;
  /** What the run's user created in the target as a run went, read back field by field. */
  let createdByTheUser: Array<Record<string, unknown>> = [];
  /** When the target saved what a call sent at 10:00:03 wrote. */
  const CALL_SAVED = '2026-10-01T10:00:04.000+0000';
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const tooling = {
    query: vi.fn(async (soql: string) => {
      if (soql.includes(' FROM ApexTrigger ')) return page(targetTriggers);
      if (soql.includes(' FROM PlatformEventChannelMember')) return page(changeMembers);
      if (soql.includes(' FROM Flow WHERE Id ')) {
        return page([{ Metadata: { start: { filterFormula: 'NOT({!$Permission.Load_Data})' } } }]);
      }
      return page([]);
    }),
    queryMore: vi.fn(async () => page([])),
  };
  const targetConn = {
    query: vi.fn(async (soql: string) => {
      if (soql.includes(' FROM Organization ')) return page([organization]);
      if (soql.includes(' FROM FlowDefinitionView ') && !soql.includes("'Workflow'")) {
        return page(targetFlows);
      }
      if (soql.includes(' WHERE CreatedById = ')) return page(createdByTheUser);
      return page([]);
    }),
    queryMore: vi.fn(async () => page([])),
    identity: vi.fn(async () => ({ user_id: '005000000000001AAA' })),
    describeGlobal: vi.fn(async () => ({ sobjects: [{ name: 'Contact', keyPrefix: '003' }] })),
    describe: vi.fn(async () => ({ fields: [{ name: 'LastName', type: 'string' }] })),
    tooling,
    // A Tooling composite, each of its subrequests answered as the Tooling API
    // answers it alone: a flow version retrieved by id comes whole, and a
    // query, with its rows.
    request: vi.fn(async ({ url, body }: { url: string; body: string }) => {
      if (url !== '/tooling/composite') return {};
      const { compositeRequest } = JSON.parse(body) as {
        compositeRequest: Array<{ url: string; referenceId: string }>;
      };
      return {
        compositeResponse: await Promise.all(
          compositeRequest.map(async (sub) => {
            const version = /\/tooling\/sobjects\/Flow\/(\w+)$/.exec(sub.url)?.[1];
            if (version) {
              const [row] = (
                await tooling.query(`SELECT Metadata FROM Flow WHERE Id = '${version}'`)
              ).records as Array<Record<string, unknown>>;
              return {
                referenceId: sub.referenceId,
                httpStatusCode: 200,
                body: { Id: version, ...row },
              };
            }
            return {
              referenceId: sub.referenceId,
              httpStatusCode: 200,
              body: await tooling.query(
                new URL(sub.url, 'https://org.example').searchParams.get('q') ?? '',
              ),
            };
          }),
        ),
      };
    }),
  } as unknown as Connection;
  const session = { label: 'the removal session' } as unknown as RemovalOrg;

  /** A file holding `content`, and its path. */
  function file(content: unknown, name = 'clone-summary.json'): string {
    const path = join(dir, name);
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content), 'utf8');
    return path;
  }

  /** A journal written in memory, on the disk, with the key its calls are printed under beside it. */
  function journalFile(text: string, name: string): string {
    const path = file(text, name);
    writeFileSync(
      keyPathOf(path),
      JSON.stringify({ version: 1, key: memoryJournalKey().read() }),
      'utf8',
    );
    return path;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    // Back to the real write: a refusal a test queued and the command never
    // reached would otherwise refuse the next test's own files.
    vi.mocked(writeFileSync).mockReset();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-remove-'));
    printed = [];
    stdout = [];
    stderr = [];
    organization = { Id: TARGET_ORG, IsSandbox: true };
    createdByTheUser = [];
    targetFlows = [];
    targetTriggers = [];
    changeMembers = [];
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
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockReturnValue(targetConn);
    vi.mocked(removalOrg).mockReturnValue(session);
    vi.mocked(removeRunRecords).mockImplementation(removalAnswering(TOOK_ALL));
    // The runs of this machine a sweep is told of: those a test keeps there.
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The options the command handed the removal, from its one call. */
  function removalOptions(): RunRemovalOptions {
    expect(removeRunRecords).toHaveBeenCalledTimes(1);
    return vi.mocked(removeRunRecords).mock.calls[0][2];
  }

  describe('its command line', () => {
    it.each([
      ['no org', ['--remove', 'clone-summary.json']],
      ['no summary', ['--remove', '--target', 'TGT']],
      ['a flag of the clone', ['--remove', 'clone-summary.json', '--target', 'TGT', '--upsert']],
      [
        'a record to clone',
        ['--remove', 'clone-summary.json', '--target', 'TGT', '--record', ACCOUNT],
      ],
      ['a word that is no flag', ['--remove', 'clone-summary.json', '--target', 'TGT', 'now']],
    ])('exits 2 on %s, before anything is read', async (_label, args) => {
      expect(await run(args)).toBe(2);

      expect(loadOrg).not.toHaveBeenCalled();
      expect(stderr.join('')).toContain('--remove takes');
    });
  });

  describe('the summary it reads', () => {
    it("refuses a dry run's summary, which created nothing, and says so before contacting any org", async () => {
      const path = file(runSummary({ dryRun: true }, { createdByObject: [] }));

      expect(await run(['--remove', path, '--target', 'TGT'])).toBe(2);

      expect(stderr.join('')).toContain(
        `--remove ${path} is the summary of a dry run, which wrote nothing to the target: there ` +
          'is nothing of it to delete.',
      );
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it("refuses a refused run's summary, which wrote nothing, and sends no one to sandforge-cleanup", async () => {
      // As `> clone-summary.json` keeps it of a run its gate refused: its
      // code, no result. Read as a summary printed before createdByObject,
      // it sent the user to a cleanup that takes every record created today.
      const path = file(
        refusedSummary(
          { tool: 'sandforge-clone', source: 'SRC', target: 'TGT', elapsedMs: 12 },
          {
            code: 'EMAILS_NOT_ACCEPTED',
            message: 'TGT delivers every email. Nothing was written.',
          },
        ),
      );

      expect(await run(['--remove', path, '--target', 'TGT'])).toBe(2);

      expect(stderr.join('')).toBe(
        `--remove ${path} is the summary of a run refused before its first write ` +
          '(EMAILS_NOT_ACCEPTED), which wrote nothing to the target: there is nothing of it to ' +
          'delete.\n',
      );
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it.each([
      ['UTF-16 with >, as Windows PowerShell 5.1 writes it', 'utf16le'],
      ['UTF-8 with a byte order mark', 'utf8'],
    ] as const)('takes a run back from a summary saved in %s', async (_name, encoding) => {
      const saved = file(runSummary());
      writeFileSync(saved, Buffer.from(`\uFEFF${JSON.stringify(runSummary())}`, encoding));
      vi.mocked(removeRunRecords).mockImplementation(async (_org, _plan, options) =>
        options.previewOnly === true
          ? { ...TOOK_ALL, objects: [], preview: { objects: [], userNames: {} } }
          : TOOK_ALL,
      );

      expect(await run(['--remove', saved, '--target', 'TGT', '--preview'])).toBeUndefined();
      expect(await run(['--remove', saved, '--target', 'TGT'])).toBeUndefined();

      const plans = vi.mocked(removeRunRecords).mock.calls.map(([, plan]) => plan);
      expect(plans).toEqual([PLAN, PLAN]);
    });

    it('refuses a file that is not JSON, one that is not a summary of the command, and one it cannot read', async () => {
      expect(await run(['--remove', file('sandforge clone  SRC -> TGT'), '--target', 'TGT'])).toBe(
        2,
      );
      expect(await run(['--remove', file({ tool: 'sandforge-frozen' }), '--target', 'TGT'])).toBe(
        2,
      );
      expect(await run(['--remove', join(dir, 'none.json'), '--target', 'TGT'])).toBe(2);

      const said = stderr.join('');
      expect(said).toContain('is not JSON');
      expect(said).toContain('or the journal the run named as it began');
      expect(said).toContain('is not a summary sandforge clone printed with --json.');
      expect(said).toContain('cannot be read');
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it('refuses a line that names two runs, of which it took back the first alone', async () => {
      const [first, second] = [file(runSummary()), file(runSummary(), 'other.json')];

      expect(await run(['--remove', first, '--remove', second, '--target', 'TGT'])).toBe(2);

      expect(stderr.join('')).toContain('--remove is given twice, with two values: give it once.');
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it('refuses a summary whose ids or object names are not what they should be, and says where', async () => {
      // Every id of the summary ends up in a query or a delete.
      const path = file(
        runSummary(
          {},
          {
            createdByObject: [
              { objectApiName: 'Account', sourceIds: [ACCOUNT] },
              { objectApiName: "Contact' OR Name != '", sourceIds: ["003' OR Id != '"] },
            ],
          },
        ),
      );

      expect(await run(['--remove', path, '--target', 'TGT'])).toBe(2);

      const said = stderr.join('');
      expect(said).toContain('is not a summary a removal can read');
      expect(said).toContain('result.createdByObject.1.objectApiName: not an API name');
      expect(said).toContain('result.createdByObject.1.sourceIds.0: not a Salesforce id');
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it('refuses a summary printed before it said which records the run created', async () => {
      const summary = runSummary();
      delete (summary.result as Record<string, unknown>).createdByObject;

      expect(await run(['--remove', file(summary), '--target', 'TGT'])).toBe(2);

      expect(stderr.join('')).toContain('does not say which records the run created');
      expect(stderr.join('')).toContain('sandforge cleanup remains for such a run');
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it('plans what the run created, children first, and never a record the target held, whichever row names it', () => {
      // A row linked to a record the target held, or written over by
      // --upsert, is not the run's; a summary edited by hand to list one
      // among the created rows does not make it so.
      const read = parseRunSummary(
        JSON.stringify(
          runSummary(
            {},
            {
              createdByObject: [
                { objectApiName: 'Account', sourceIds: [ACCOUNT, HELD] },
                { objectApiName: 'Contact', sourceIds: [...CONTACTS, WRITTEN_OVER] },
              ],
            },
          ),
        ),
      );
      if (!('summary' in read)) throw new Error(read.refusal);

      expect(removalPlan(read.summary)).toEqual([
        { objectApiName: 'Contact', ids: [TGT('003', 2), TGT('003', 1)] },
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);
    });
  });

  describe('the org it removes from', () => {
    it('refuses another alias than the one the run wrote to, when the summary does not name the org by its id', async () => {
      const path = file(runSummary({ targetOrgId: undefined }));

      expect(await run(['--remove', path, '--target', 'OTHER'])).toBe(2);

      expect(stderr.join('')).toContain(
        'The run wrote to TGT, and its records are deleted from that org only: give --target TGT.',
      );
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it('takes the run back from the org it wrote to under another alias, known by its id', async () => {
      expect(
        await run(['--remove', file(runSummary()), '--target', 'TGT-RENAMED']),
      ).toBeUndefined();

      expect(loadOrg).toHaveBeenCalledWith('TGT-RENAMED');
      expect(removeRunRecords).toHaveBeenCalledTimes(1);
    });

    it('refuses an org other than the one the run wrote to under its code, and deletes nothing', async () => {
      // Refused so, it said a sentence with no code on stderr and left stdout empty.
      organization = { Id: '00D000000000003AAA', IsSandbox: true };

      expect(await run(['--remove', file(runSummary()), '--target', 'TGT', '--json'])).toBe(1);

      expect(stderr.join('')).toContain(
        `refused (OTHER_ORG): TGT is not the org the run wrote to (${TARGET_ORG}), and its ` +
          'records are deleted from that org only. Nothing was deleted.',
      );
      expect(JSON.parse(stdout.join(''))).toMatchObject({
        tool: 'sandforge-clone',
        action: 'remove',
        target: 'TGT',
        refused: { code: 'OTHER_ORG' },
      });
      expect(removeRunRecords).not.toHaveBeenCalled();
    });

    /** The journal of a clone of the panel into the org registered as `registered`. */
    async function journalOfThePanel(registered: string, answered: string): Promise<string> {
      const journals = nodeRunJournal(join(dir, 'journal'));
      await journals.begin('forge-run-1', registered, new Date('2026-10-01T10:00:00.000Z'), {
        sourceOrgId: '00D000000000008AAA',
        fingerprint: 'a'.repeat(64),
        targetSalesforceOrgId: answered,
        startedWith: {
          graph: {
            nodes: [],
            edges: [],
            totalRecords: 0,
            estimatedSizeMB: 0,
            estimatedDurationSeconds: 0,
          },
          config: {
            inputMode: 'soql',
            soqlQuery: 'SELECT Id FROM Account',
            depth: 'direct',
            sourceOrgId: '00D000000000008AAA',
            targetOrgId: registered,
            anonymizePII: false,
            skipEmpty: false,
            batchSize: 'auto',
          },
        },
      });
      const store = journals.open('forge-run-1');
      store.beginPart(new Date('2026-10-01T10:00:00.000Z'));
      store.setMapping('created', SRC('001', 1), SRC('001', 901), 'Account');
      store.close();
      return journals.pathOf('forge-run-1');
    }

    it('takes back a clone of the panel into a sandbox refreshed since it was registered, by the Id it answered with', async () => {
      const journal = await journalOfThePanel('00D000000000007AAA', TARGET_ORG);

      expect(await run(['--remove', journal, '--target', 'TGT'])).toBeUndefined();

      expect(removeRunRecords).toHaveBeenCalledTimes(1);
    });

    it('names the Forge page for one of the panel whose journal names the Id it was registered with alone', async () => {
      const registered = '00D000000000007AAA';
      const journal = await journalOfThePanel(registered, registered);

      expect(await run(['--remove', journal, '--target', 'TGT'])).toBe(1);

      expect(stderr.join('')).toContain(
        `refused (OTHER_ORG): TGT is not the org the run wrote to (${registered}), and its ` +
          'records are deleted from that org only. Nothing was deleted. The panel made this run, ' +
          'and its journal may name the org by the Id it was registered with: if TGT is that ' +
          'sandbox, refreshed before the run, delete what the run created under History on the ' +
          'Forge page. Refreshed after the run, it holds nothing of it.',
      );
      expect(removeRunRecords).not.toHaveBeenCalled();
    });

    it('refuses a production org before reading or deleting anything', async () => {
      organization = { Id: TARGET_ORG, IsSandbox: false };

      expect(await run(['--remove', file(runSummary()), '--target', 'TGT'])).toBe(1);

      expect(stderr.join('')).toContain(
        'TGT is a production org (its Organization record says IsSandbox false, and no edition): ' +
          'sandforge clone deletes records from sandboxes and Developer Edition orgs only. ' +
          'Nothing was deleted.',
      );
      expect(removalOrg).not.toHaveBeenCalled();
      expect(removeRunRecords).not.toHaveBeenCalled();
    });
  });

  describe('a removal refused before its first delete', () => {
    it.each([
      ['a production org', 'PRODUCTION_TARGET', 'TGT is a production org'],
      [
        'what fires as it deletes',
        'AUTOMATION_NOT_ACCEPTED',
        'TGT runs automation on the records this removal deletes',
      ],
      [
        'objects its user may not delete',
        'UNDELETABLE_NOT_LEFT',
        'The user SandForge connects as may not delete the records of Account (1 records) in ' +
          'TGT. Nothing was deleted. Give that user Delete on those objects, or run again with ' +
          '--leave-undeletable to delete the rest and leave them.',
      ],
    ])(
      'names the code of one refused for %s, on its line, with --json on stdout, and in the audit trail',
      async (_why, code, words) => {
        // Refused so, it said a sentence with no code on stderr and left
        // stdout empty: a CI job could not tell one refusal from another.
        if (code === 'PRODUCTION_TARGET') organization = { Id: TARGET_ORG, IsSandbox: false };
        if (code === 'AUTOMATION_NOT_ACCEPTED') {
          targetTriggers = [
            {
              Name: 'AccountCleanup',
              NamespacePrefix: null,
              EntityDefinition: { QualifiedApiName: 'Account' },
              UsageBeforeDelete: true,
              UsageAfterDelete: false,
            },
          ];
        }
        // As the removal asks before its first delete, once it has read the records.
        vi.mocked(removeRunRecords).mockImplementation(async (_org, _plan, options) =>
          code === 'UNDELETABLE_NOT_LEFT' &&
          !(await options.onUndeletable?.([{ objectApiName: 'Account', records: 1 }], []))
            ? { ...TOOK_ALL, objects: [], stoppedForUndeletable: true }
            : TOOK_ALL,
        );
        const summaryPath = file(runSummary());
        const auditPath = join(dir, 'audit.json');

        expect(
          await run(['--remove', summaryPath, '--target', 'TGT', '--json', '--audit', auditPath]),
        ).toBe(1);

        expect(stderr.join('')).toContain(`refused (${code}): ${words}`);
        expect(JSON.parse(stdout.join(''))).toEqual({
          tool: 'sandforge-clone',
          action: 'remove',
          summary: summaryPath,
          target: 'TGT',
          refused: { code, message: expect.stringContaining(words) as string },
          elapsedMs: expect.any(Number) as number,
        });
        const kept = JSON.parse(readFileSync(auditPath, 'utf8')) as Record<
          string,
          { value: string }
        >;
        expect(JSON.parse(kept['audit:trail'].value)).toEqual([
          expect.objectContaining({
            action: 'cleanup_delete',
            outcome: 'stopped',
            details: { code },
          }),
        ]);
      },
    );
  });

  describe('the requests it sends the target', () => {
    /**
     * The target's connection as the command line makes it of the org it
     * loaded: its first count starts at the three `sf` commands that loaded
     * the org, and each query goes through its `request`, as jsforce's does.
     * Each URL its `request` was given is written down.
     */
    function countedTarget(): { sentThrough: string[] } {
      const sentThrough: string[] = [];
      const counted = {
        ...targetConn,
        query: async (soql: string) => {
          await counted.request({ method: 'GET', url: '/query', body: '' });
          return targetConn.query(soql);
        },
        request: async (request: Parameters<Connection['request']>[0]) => {
          sentThrough.push(typeof request === 'string' ? request : request.url);
          return targetConn.request(request);
        },
      };
      vi.mocked(makeConn).mockImplementation(() => {
        startFirstCountAt(counted as unknown as Connection, 3);
        return counted as unknown as Connection;
      });
      return { sentThrough };
    }

    it('says in its --json every request it sent the target, the sf commands that loaded it among them, as the org counts them', async () => {
      const { sentThrough } = countedTarget();

      expect(
        await run(['--remove', file(runSummary()), '--target', 'TGT', '--json']),
      ).toBeUndefined();

      // A Tooling request counts twice, as the org counts it.
      const tooling = sentThrough.filter((url) => url.startsWith('/tooling/')).length;
      expect(sentThrough.length).toBeGreaterThan(0);
      expect(JSON.parse(stdout.join(''))).toMatchObject({
        result: { status: 'success' },
        apiRequests: { sent: 3 + sentThrough.length + tooling },
      });
    });

    it.each([
      ['--preview', 'remove-preview'],
      ['--sweep-list', 'sweep-list'],
    ])('says them of %s too, which only reads', async (flag, action) => {
      const { sentThrough } = countedTarget();
      vi.mocked(listSweep).mockResolvedValue({
        window: { from: '2026-10-01T09:59:59Z', to: '2026-10-01T10:01:05Z' },
        looked: ['Account'],
        found: [],
        unread: [],
        handWork: [],
      });
      vi.mocked(removeRunRecords).mockResolvedValue({
        objects: [],
        cancelled: false,
        gone: [],
        stamps: {},
        left: noneLeft,
        preview: { objects: [], userNames: {} },
      });

      await run(['--remove', file(runSummary()), '--target', 'TGT', flag, '--json']);

      const tooling = sentThrough.filter((url) => url.startsWith('/tooling/')).length;
      expect(sentThrough.length).toBeGreaterThan(0);
      expect(JSON.parse(stdout.join(''))).toMatchObject({
        action,
        apiRequests: { sent: 3 + sentThrough.length + tooling },
      });
    });

    it('says it sent the target nothing when it never reached it', async () => {
      countedTarget();
      const path = file(runSummary());
      file(
        {
          tool: 'sandforge-clone',
          version: 1,
          run: runKey(PLAN),
          removalStamps: {},
          removalSpans: [FIRST_SPAN],
          removalLeft: [],
        },
        'clone-summary.removals.json',
      );

      expect(await run(['--remove', path, '--target', 'TGT', '--json'])).toBeUndefined();

      expect(loadOrg).not.toHaveBeenCalled();
      expect(JSON.parse(stdout.join(''))).toMatchObject({ apiRequests: { sent: 0 } });
    });
  });

  describe('the removal', () => {
    it("removes what the run created as the wizard does: from the target, on the run's plan, by the target's dates of the run", async () => {
      expect(await run(['--remove', file(runSummary()), '--target', 'TGT'])).toBeUndefined();

      expect(removalOrg).toHaveBeenCalledWith(targetConn, 'sandforge clone --remove');
      const [org, plan] = vi.mocked(removeRunRecords).mock.calls[0];
      expect(org).toEqual(session);
      expect(plan).toEqual([
        { objectApiName: 'Contact', ids: [TGT('003', 2), TGT('003', 1)] },
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);
      const options = removalOptions();
      expect(options.runStartedAt).toEqual(new Date(WRITTEN_BETWEEN.first));
      expect(options.runEndedAt).toEqual(new Date(WRITTEN_BETWEEN.last));
      expect(options.includeChanged).toBe(false);
      expect(options.runRecordedAt).toBeUndefined();
      expect(printed).toEqual(
        expect.arrayContaining(['removal: SUCCESS', '  Contact: 2 deleted of 2']),
      );
    });

    it('says before it deletes what it takes per object, and what stays', async () => {
      expect(await run(['--remove', file(runSummary()), '--target', 'TGT'])).toBeUndefined();

      // The person account's contact goes with its account: of the three
      // records the target held, two stay.
      expect(printed).toEqual(
        expect.arrayContaining([
          `the clone of ${ACCOUNT} wrote to TGT until ${WRITTEN_BETWEEN.last}; ` +
            'a removal deletes the 3 record(s) it created, children first:',
          '  Contact: 2',
          '  Account: 1',
          '2 record(s) the target already held, which the run linked to or wrote over, stay',
          'records changed since the run, or by someone else while it was still writing, stay, ' +
            'as do those records added since depend on ' +
            '(--include-changed deletes them)',
          'what a user changed who changed nearly all the run wrote, or nearly all of one object ' +
            "as the run wrote it, is read as the target's automation, and is deleted (--preview " +
            'counts it and names that user)',
          'what the run wrote under a record that stays is deleted all the same, but for the ' +
            'lines of an order or a contract that is activated (--preview counts it)',
        ]),
      );
    });

    // Run for real on a whole org: the target refused the second of a pair of
    // accounts as a copy of the first, which the run had written, and the
    // second row was linked to it. The removal said "13 record(s) the target
    // already held … stay", ten of them the run's own, and left the ten.
    it('plans the record the run created that another of its rows is linked to, and says only what the target held stays', async () => {
      const second = SRC('001', 9);
      const summary = runSummary(
        {},
        {
          remapTable: {
            ...(runSummary().result as { remapTable: Record<string, string> }).remapTable,
            [second]: TGT('001', 1),
          },
          existingSourceIds: [HELD, PERSON_CONTACT, second],
        },
      );
      expect(await run(['--remove', file(summary), '--target', 'TGT'])).toBeUndefined();

      const [, plan] = vi.mocked(removeRunRecords).mock.calls[0];
      expect(plan).toEqual([
        { objectApiName: 'Contact', ids: [TGT('003', 2), TGT('003', 1)] },
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);
      // Of the three linked: the person account's contact goes with its
      // account, the second of the pair with the first; the held one stays,
      // with the contact written over.
      expect(printed).toEqual(
        expect.arrayContaining([
          '2 record(s) the target already held, which the run linked to or wrote over, stay',
        ]),
      );
    });

    it("names --include-changed as this script's own to the reader of an apply, whose replace does not take it", async () => {
      // Relayed by sandforge-env apply, the plan of a replace's removal said
      // "(--include-changed takes them)": a flag no apply takes.
      vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env apply');
      try {
        expect(await run(['--remove', file(runSummary()), '--target', 'TGT'])).toBeUndefined();
      } finally {
        vi.unstubAllEnvs();
      }

      expect(printed).toContain(
        'records changed since the run, or by someone else while it was still writing, stay, ' +
          'as do those records added since depend on ' +
          "(this script's own removal with --include-changed deletes them)",
      );
    });

    it('dates a run the target did not date by when it ended, as the wizard dates a history entry', async () => {
      const path = file(runSummary({}, { writtenBetween: undefined }));

      expect(await run(['--remove', path, '--target', 'TGT'])).toBeUndefined();

      const options = removalOptions();
      expect(options.runStartedAt).toBeUndefined();
      expect(options.runEndedAt).toBeUndefined();
      expect(options.runDurationMs).toBe(9_000);
      expect(options.runRecordedAt).toEqual(new Date('2026-10-01T10:00:06.000Z'));
    });

    it('reads a summary whose run the machine’s clock went back across as a run that took no time', async () => {
      // A clone across a clock set back under WSL, by 1.25 s every 31 s or
      // so, wrote elapsedMs -1250, and --remove refused the summary it had
      // just written: "elapsedMs: Too small".
      const path = file(runSummary({ elapsedMs: -1_250 }, { writtenBetween: undefined }));

      expect(await run(['--remove', path, '--target', 'TGT'])).toBeUndefined();

      const options = removalOptions();
      expect(options.runDurationMs).toBe(0);
      expect(options.runRecordedAt).toEqual(new Date('2026-10-01T10:00:06.000Z'));
    });

    it('answers with no time below none when the machine sets its clock back during the removal, as an environment reads it', async () => {
      // A removal across one answered elapsedMs -1250, which the reader of
      // env destroy refused (countSchema) once the records were deleted.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-09T10:15:05.000Z'));
      vi.mocked(removeRunRecords).mockImplementation(async (...args) => {
        vi.setSystemTime(Date.now() - 1_250);
        return removalAnswering(TOOK_ALL)(...args);
      });
      const path = file(runSummary());

      expect(await run(['--remove', path, '--target', 'TGT', '--json'])).toBeUndefined();

      const answer = forgeRemovalAnswerSchema.safeParse(JSON.parse(stdout.join('')));
      expect(answer.success ? answer.data.elapsedMs : answer.error.issues).toBe(0);
    });

    it('takes the records changed since the run too with --include-changed', async () => {
      const path = file(runSummary());

      expect(await run(['--remove', path, '--target', 'TGT', '--include-changed'])).toBeUndefined();

      expect(removalOptions().includeChanged).toBe(true);
      expect(printed).toContain(
        'records changed since the run are deleted too, and what was added to them since',
      );
    });

    it("exits 3 when records of the run stay, and says per object what became of them, with the org's words", async () => {
      vi.mocked(removeRunRecords).mockResolvedValue({
        objects: [
          objectResult('Contact', 2, { deleted: 1, keptChanged: 1 }),
          objectResult('Account', 1, {
            deleted: 0,
            refused: 1,
            reasons: ['DELETE_FAILED: Your attempt to delete Acme could not be completed'],
            filesLeft: { count: 6, names: ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'e.pdf'] },
          }),
        ],
        cancelled: false,
        gone: [],
        left: noneLeft,
        stamps: {},
      });

      expect(await run(['--remove', file(runSummary()), '--target', 'TGT'])).toBe(3);

      expect(printed).toEqual(
        expect.arrayContaining([
          'removal: PARTIAL',
          '  Contact: 1 deleted, 1 kept, changed since the run of 2',
          '  Account: 1 refused of 1',
          '      DELETE_FAILED: Your attempt to delete Acme could not be completed',
          '      6 file(s) attached to them stay in the org, as the run did not create them: ' +
            'a.pdf, b.pdf, c.pdf, d.pdf, e.pdf, …',
        ]),
      );
    });

    it('prints the outcome as JSON alone on stdout under --json, every other line on stderr', async () => {
      const path = file(runSummary());

      expect(await run(['--remove', path, '--target', 'TGT', '--json'])).toBeUndefined();

      expect(printed).toEqual([]);
      expect(JSON.parse(stdout.join(''))).toMatchObject({
        tool: 'sandforge-clone',
        version: 1,
        action: 'remove',
        summary: path,
        target: 'TGT',
        targetOrgId: TARGET_ORG,
        includeChanged: false,
        result: { status: 'success', planned: 3, objects: TOOK_ALL.objects },
      });
      expect(stderr).toContain('  Contact: 2');
    });

    it('looks for the call a killed run had under way before it plans the removal, and takes back what it found', async () => {
      // The run created the account, then was killed while a call of one
      // contact was under way: the org wrote the contact, the journal never
      // named it.
      const sent = { LastName: 'Key', AccountId: TGT('001', 1) };
      const fields = fingerprintFields([sent]);
      const journal = file(
        [
          {
            run: { journalId: 'j', targetOrgId: TARGET_ORG, startedAt: '2026-10-01T10:00:00.000Z' },
          },
          { part: { n: 0, startedAt: '2026-10-01T10:00:00.000Z' } },
          ['q', '2026-10-01T10:00:00.000Z', 0],
          ['c', ACCOUNT, TGT('001', 1), 'Account'],
          [
            'x',
            '0.1',
            'Contact',
            '2026-10-01T10:00:03.000Z',
            fields,
            [[CONTACTS[0], rowFingerprint(sent, fields, undefined)]],
          ],
        ]
          .map((line) => JSON.stringify(line))
          .join('\n') + '\n',
        'killed.ndjson',
      );
      createdByTheUser = [{ Id: TGT('003', 1), CreatedDate: CALL_SAVED, ...sent }];

      expect(await run(['--remove', journal, '--target', 'TGT'])).toBeUndefined();

      expect(printed).toContain(
        '  found in TGT, kept as written by the run and deleted with its records: 1 Contact',
      );
      expect(vi.mocked(removeRunRecords).mock.calls[0][1]).toEqual([
        { objectApiName: 'Contact', ids: [TGT('003', 1)] },
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);
    });

    it('takes nothing for what the call wrote when its journal was moved without the key beside it, and says which file to put back', async () => {
      const sent = { LastName: 'Key', AccountId: TGT('001', 1) };
      const disk = memoryRunFile(
        `${JSON.stringify({ run: { journalId: 'j', targetOrgId: TARGET_ORG, startedAt: '2026-10-01T10:00:00.000Z' } })}\n`,
      );
      const store = ForgeRunStore.open(disk);
      store.beginPart(new Date('2026-10-01T10:00:00.000Z'));
      store.setMapping('created', ACCOUNT, TGT('001', 1), 'Account');
      insertCallsIn(store).sending('Contact', [{ sourceId: CONTACTS[0], payload: sent }]);
      store.flush();
      const journal = file(disk.text(), 'moved.ndjson');
      const created = { Id: TGT('003', 1), CreatedDate: new Date().toISOString(), ...sent };
      createdByTheUser = [created];

      await run(['--remove', journal, '--target', 'TGT']);

      expect(printed.join('\n')).toContain(
        'The key file that lets SandForge recognize the records of those rows is missing or ' +
          `cannot be read, so none of them could be matched. Put ${keyPathOf(journal)} back ` +
          'where the run kept it, then delete the records of the run again.',
      );
      expect(vi.mocked(removeRunRecords).mock.calls[0][1]).toEqual([
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);
    });

    describe('of a run killed during a call that wrote nothing, the clone having gone again meanwhile', () => {
      const sent = { LastName: 'Key', AccountId: TGT('001', 1) };
      const fields = fingerprintFields([sent]);
      /** Its lines in either journal, the call sent at `at` and the contact it wrote, when it names it. */
      const journalLines = (journalId: string, at: string, wrote?: string): string =>
        [
          { run: { journalId, targetOrgId: TARGET_ORG, startedAt: '2026-10-01T10:00:00.000Z' } },
          { part: { n: 0, startedAt: '2026-10-01T10:00:00.000Z' } },
          ['q', '2026-10-01T10:00:00.000Z', 0],
          ['c', ACCOUNT, TGT('001', journalId === 'j' ? 1 : 2), 'Account'],
          [
            'x',
            '0.1',
            'Contact',
            at,
            fields,
            [[CONTACTS[0], rowFingerprint(sent, fields, undefined)]],
          ],
          ...(wrote
            ? [
                ['c', CONTACTS[0], wrote, 'Contact'],
                ['y', '0.1'],
              ]
            : []),
        ]
          .map((line) => `${JSON.stringify(line)}\n`)
          .join('');
      /** The second clone, two seconds after the first, in the folder the journals are kept in. */
      const wentAgain = (wrote?: string): void => {
        mkdirSync(join(dir, 'journal', 'forge-runs'), { recursive: true });
        writeFileSync(
          join(dir, 'journal', 'forge-runs', 'again.ndjson'),
          journalLines('again', '2026-10-01T10:00:05.000Z', wrote),
        );
        createdByTheUser = [
          { Id: TGT('003', 1), CreatedDate: '2026-10-01T10:00:06.000+0000', ...sent },
        ];
      };
      const removedContacts = () =>
        vi
          .mocked(removeRunRecords)
          .mock.calls.flatMap(([, plan]) => plan as unknown as Array<{ objectApiName: string }>)
          .filter(({ objectApiName }) => objectApiName === 'Contact');

      it('leaves the contact the other journal names: it is that clone’s', async () => {
        const journal = file(journalLines('j', '2026-10-01T10:00:03.000Z'), 'killed.ndjson');
        wentAgain(TGT('003', 1));

        await run(['--remove', journal, '--target', 'TGT']);

        expect(removedContacts()).toEqual([]);
        expect(printed).toContain('  not in TGT, nothing of them to delete: 1 Contact');
        expect(readFileSync(journal, 'utf8')).not.toContain(TGT('003', 1));
      });

      it('leaves it too when that clone was killed in its call, and names that clone', async () => {
        const journal = file(journalLines('j', '2026-10-01T10:00:03.000Z'), 'killed.ndjson');
        wentAgain();

        await run(['--remove', journal, '--target', 'TGT']);

        expect(removedContacts()).toEqual([]);
        expect(printed).toContain(
          '  Contact: 1 record(s) in TGT hold the values of a row of the call, and another run of ' +
            'this machine may have written them: a clone, one of whose own calls, sent 2026-10-01 ' +
            `10:00 UTC, got no answer: kept as no record of this run, ${TGT('003', 1)}`,
        );
      });

      it('says it in its --json answer, by object, with that clone', async () => {
        const journal = file(journalLines('j', '2026-10-01T10:00:03.000Z'), 'killed.ndjson');
        wentAgain();

        await run(['--remove', journal, '--target', 'TGT', '--json']);

        const answer = JSON.parse(stdout.join('')) as { result: Record<string, unknown> };
        expect(answer.result).toMatchObject({
          mayHaveBeenWritten: 1,
          callsBeside: [
            {
              objectApiName: 'Contact',
              count: 1,
              runs: [
                {
                  action: 'forge_execute',
                  from: '2026-10-01T10:00:05.000Z',
                  to: '2026-10-01T10:10:05.000Z',
                  unanswered: true,
                },
              ],
            },
          ],
        });
      });

      it('takes it when the other journal is a copy of its own', async () => {
        const journal = file(journalLines('j', '2026-10-01T10:00:03.000Z'), 'killed.ndjson');
        wentAgain();
        writeFileSync(
          join(dir, 'journal', 'forge-runs', 'again.ndjson'),
          journalLines('j', '2026-10-01T10:00:03.000Z'),
        );

        await run(['--remove', journal, '--target', 'TGT']);

        expect(removedContacts()).toEqual([{ objectApiName: 'Contact', ids: [TGT('003', 1)] }]);
      });
    });

    it('reads back the Bulk API job a run killed once it was closed had under way, and dates the run to the end of the job', async () => {
      // Run for real: the run was killed as the org said its job of cases
      // closed; the job went on to its end 30 seconds later. Its removal
      // planned the cases, kept them all as changed since the run, and said
      // the journal named none of them.
      const JOB = '750000000000001AAA';
      const cases = [SRC('500', 1), SRC('500', 2)];
      const payloads = cases.map((_, i) => ({ Status: 'New', Subject: `Case ${i + 1}` }));
      const disk = memoryRunFile(
        `${JSON.stringify({ run: { journalId: 'j', targetOrgId: TARGET_ORG, startedAt: '2026-11-13T16:05:15.000Z' } })}\n`,
      );
      const store = ForgeRunStore.open(disk);
      store.beginPart(new Date('2026-11-13T16:05:15.000Z'));
      store.setMapping('created', ACCOUNT, TGT('001', 1), 'Account');
      const callId = insertCallsIn(store).sending(
        'Case',
        cases.map((sourceId, i) => ({ sourceId, payload: payloads[i] })),
        undefined,
        true,
      );
      store.jobOpened(callId ?? '', JOB);
      store.flush();
      const journal = journalFile(disk.text(), 'killed-with-its-job.ndjson');
      const created: Record<string, string> = {
        [TGT('001', 1)]: '2026-11-13T16:05:40.000+0000',
        [TGT('500', 1)]: '2026-11-13T16:07:04.000+0000',
        [TGT('500', 2)]: '2026-11-13T16:07:31.000+0000',
      };
      const job = {
        check: vi.fn(async () => ({
          state: 'JobComplete',
          numberRecordsProcessed: 2,
          systemModstamp: '2026-11-13T16:07:33.000+0000',
        })),
        getSuccessfulResults: vi.fn(async () => []),
        // Out of the order sent, as a job's results come.
        getAllResults: vi.fn(async () => ({
          successfulResults: [
            { sf__Id: TGT('500', 2), sf__Created: 'true', Status: 'New', Subject: 'Case 2' },
            { sf__Id: TGT('500', 1), sf__Created: 'true', Status: 'New', Subject: 'Case 1' },
          ],
          failedResults: [],
          unprocessedRecords: [],
        })),
        abort: vi.fn(async () => undefined),
      };
      const conn = {
        ...targetConn,
        query: vi.fn(async (soql: string) => {
          const dated = /^SELECT CreatedDate FROM \w+ WHERE Id = '(\w+)'$/.exec(soql);
          if (dated) {
            const at = created[dated[1]];
            return page(at ? [{ CreatedDate: at }] : []);
          }
          return targetConn.query(soql);
        }),
        bulk2: { job: vi.fn(() => job) },
      } as unknown as Connection;
      vi.mocked(makeConn).mockReturnValue(conn);

      expect(await run(['--remove', journal, '--target', 'TGT'])).toBeUndefined();

      expect(job.getAllResults).toHaveBeenCalledTimes(1);
      expect(printed).toContain(
        '  found in TGT, kept as written by the run and deleted with its records: 2 Case',
      );
      expect(printed.join('\n')).not.toContain('the journal names none of the');
      expect(vi.mocked(removeRunRecords).mock.calls[0][1]).toEqual([
        { objectApiName: 'Case', ids: expect.arrayContaining([TGT('500', 1), TGT('500', 2)]) },
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);
      // Dated to the end of the job, as the org dated it: what it wrote after
      // the run's last line is no change since the run.
      expect(removalOptions()).toMatchObject({
        runStartedAt: new Date('2026-11-13T16:05:40.000Z'),
        runEndedAt: new Date('2026-11-13T16:07:33.000Z'),
      });
    });

    it('reads its own removals file once the Bulk API job the run left under way has ended', async () => {
      // The file names its run by the records it created: with those of the
      // job, it was read as another run's, and what it kept was lost.
      const JOB = '750000000000001AAA';
      const cases = [SRC('500', 1), SRC('500', 2)];
      const disk = memoryRunFile(
        `${JSON.stringify({ run: { journalId: 'j', targetOrgId: TARGET_ORG, startedAt: '2026-10-01T10:00:00.000Z' } })}\n`,
      );
      const store = ForgeRunStore.open(disk);
      store.beginPart(new Date('2026-10-01T10:00:00.000Z'));
      store.setMapping('created', ACCOUNT, TGT('001', 1), 'Account');
      store.setMapping('created', CONTACTS[0], TGT('003', 1), 'Contact');
      store.setMapping('created', CONTACTS[1], TGT('003', 2), 'Contact');
      const callId = insertCallsIn(store).sending(
        'Case',
        cases.map((sourceId, i) => ({
          sourceId,
          payload: { Status: 'New', Subject: `Case ${i + 1}` },
        })),
        undefined,
        true,
      );
      store.jobOpened(callId ?? '', JOB);
      store.flush();
      const journal = journalFile(disk.text(), 'killed-with-its-job.ndjson');
      let state = 'InProgress';
      const job = {
        check: vi.fn(async () => ({
          state,
          numberRecordsProcessed: state === 'JobComplete' ? 2 : 0,
          systemModstamp: '2026-10-01T10:00:20.000+0000',
        })),
        getSuccessfulResults: vi.fn(async () => []),
        getAllResults: vi.fn(async () => ({
          successfulResults: [
            { sf__Id: TGT('500', 2), sf__Created: 'true', Status: 'New', Subject: 'Case 2' },
            { sf__Id: TGT('500', 1), sf__Created: 'true', Status: 'New', Subject: 'Case 1' },
          ],
          failedResults: [],
          unprocessedRecords: [],
        })),
        abort: vi.fn(async () => undefined),
      };
      vi.mocked(makeConn).mockReturnValue({
        ...targetConn,
        bulk2: { job: vi.fn(() => job) },
      } as unknown as Connection);
      vi.mocked(removeRunRecords)
        .mockResolvedValueOnce(STOPPED_AFTER_CONTACTS)
        .mockResolvedValueOnce({ ...TOOK_ALL, span: SECOND_SPAN });

      expect(await run(['--remove', journal, '--target', 'TGT'])).toBe(3);
      state = 'JobComplete';
      await run(['--remove', journal, '--target', 'TGT']);

      expect(printed.join('\n')).not.toContain('is of another run');
      const [, second] = vi.mocked(removeRunRecords).mock.calls;
      // The two contacts stay out of the plan; the cases of the job are in it.
      expect(second?.[1]).toEqual([
        { objectApiName: 'Case', ids: expect.arrayContaining([TGT('500', 1), TGT('500', 2)]) },
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);
      expect(second?.[2]).toMatchObject({
        removalStamps: FIRST_STAMPS,
        removalSpans: [FIRST_SPAN],
      });
    });

    it('says a job the run left open within its hour may still write, and no row of it as one that stays', async () => {
      // Run for real: killed as its job of cases opened, nothing processed;
      // the removal said the journal named none of the 2 522 rows that may be
      // in the target, and that they stayed. Nothing of them was there.
      const JOB = '750000000000002AAA';
      const cases = [SRC('500', 1), SRC('500', 2)];
      const disk = memoryRunFile(
        `${JSON.stringify({ run: { journalId: 'j', targetOrgId: TARGET_ORG, startedAt: '2026-11-13T17:54:27.000Z' } })}\n`,
      );
      const store = ForgeRunStore.open(disk);
      store.beginPart(new Date('2026-11-13T17:54:27.000Z'));
      store.setMapping('created', ACCOUNT, TGT('001', 1), 'Account');
      const callId = insertCallsIn(store).sending(
        'Case',
        cases.map((sourceId, i) => ({ sourceId, payload: { Subject: `Case ${i + 1}` } })),
        undefined,
        true,
      );
      store.jobOpened(callId ?? '', JOB);
      store.flush();
      const journal = journalFile(disk.text(), 'killed-as-its-job-opened.ndjson');
      const job = {
        check: vi.fn(async () => ({
          state: 'Open',
          numberRecordsProcessed: 0,
          createdDate: new Date(Date.now() - 2 * 60_000).toISOString(),
        })),
        getSuccessfulResults: vi.fn(async () => []),
        getAllResults: vi.fn(async () => ({})),
        abort: vi.fn(async () => undefined),
      };
      vi.mocked(makeConn).mockReturnValue({
        ...targetConn,
        bulk2: { job: vi.fn(() => job) },
      } as unknown as Connection);

      // The account goes; the job may still write its cases, so the removal
      // is not through: it ended a success.
      vi.mocked(removeRunRecords).mockResolvedValueOnce(TOOK_ALL);
      expect(await run(['--remove', journal, '--target', 'TGT'])).toBe(3);

      expect(job.abort).not.toHaveBeenCalled();
      expect(printed.join('\n')).toContain('removal: PARTIAL');
      expect(printed.join('\n')).toMatch(
        /Bulk API job 750000000000002AAA is still open, with 2 Case row\(s\) it may write: run this line again from \S+Z, which aborts it, or deletes what it wrote if it has ended\./,
      );
      expect(printed.join('\n')).toContain(
        `  Case: Bulk API job ${JOB} is Open, 0 row(s) processed: the run stopped before it ` +
          'closed it, and closed, it would still write them; a removal from ',
      );
      expect(printed.join('\n')).not.toContain('the journal names none of the');
    });

    describe('of a run killed while the job of all its rows still runs', () => {
      afterEach(() => {
        process.exitCode = undefined;
      });

      // Run for real: 2 100 products in a job, the clone killed 3 s after it
      // opened it. The removal named the job, then said the run had created no
      // record, removal: SUCCESS, exit 0, and nothing of the job under --json.
      // 600 products were in the org by then, 2 100 at the end of the job.
      const JOB = '750000000000004AAA';

      /** The journal of such a run, and its job, in the state it is given. */
      function killedInItsJob(withAnAccount = false) {
        const cases = [SRC('500', 1), SRC('500', 2)];
        const disk = memoryRunFile(
          `${JSON.stringify({ run: { journalId: 'j', targetOrgId: TARGET_ORG, startedAt: '2026-10-01T10:00:00.000Z' } })}\n`,
        );
        const store = ForgeRunStore.open(disk);
        store.beginPart(new Date('2026-10-01T10:00:00.000Z'));
        if (withAnAccount) store.setMapping('created', ACCOUNT, TGT('001', 1), 'Account');
        const callId = insertCallsIn(store).sending(
          'Case',
          cases.map((sourceId, i) => ({ sourceId, payload: { Subject: `Case ${i + 1}` } })),
          undefined,
          true,
        );
        store.jobOpened(callId ?? '', JOB);
        store.flush();
        const journal = journalFile(disk.text(), 'killed-in-its-job.ndjson');
        /** The job's state, and whether the org refused every row of it. */
        const org = { state: 'InProgress', refusedAll: false, unread: false };
        const job = {
          check: vi.fn(async () => {
            if (org.unread) throw new Error('INSUFFICIENT_ACCESS: not your job');
            return {
              state: org.state,
              numberRecordsProcessed: org.state === 'JobComplete' ? 2 : 1,
              systemModstamp: '2026-10-01T10:00:20.000+0000',
            };
          }),
          getSuccessfulResults: vi.fn(async () => []),
          getAllResults: vi.fn(async () => ({
            successfulResults: org.refusedAll
              ? []
              : [
                  { sf__Id: TGT('500', 1), sf__Created: 'true', Subject: 'Case 1' },
                  { sf__Id: TGT('500', 2), sf__Created: 'true', Subject: 'Case 2' },
                ],
            failedResults: org.refusedAll
              ? [1, 2].map((n) => ({ sf__Id: '', sf__Error: 'NO:no:--', Subject: `Case ${n}` }))
              : [],
            unprocessedRecords: [],
          })),
          abort: vi.fn(async () => undefined),
        };
        vi.mocked(makeConn).mockReturnValue({
          ...targetConn,
          bulk2: { job: vi.fn(() => job) },
        } as unknown as Connection);
        return { journal, org };
      }
      const STILL =
        `Bulk API job ${JOB} is still writing 2 Case row(s), 1 processed so far: run this line ` +
        'again once it has ended, which deletes what it wrote.';

      it('ends partial, exit 3, and says the job is still writing in place of a run that created nothing', async () => {
        const { journal } = killedInItsJob();

        expect(await run(['--remove', journal, '--target', 'TGT'])).toBe(3);

        expect(removeRunRecords).not.toHaveBeenCalled();
        expect(printed).toContain(STILL);
        expect(printed.join('\n')).toContain('removal: PARTIAL');
        expect(printed.join('\n')).not.toContain('created no record');
      });

      it('ends the list of its sweep as the sweep would: 3 while the job may still write, and 0 once it has ended', async () => {
        const { journal, org } = killedInItsJob(true);
        vi.mocked(listSweep).mockResolvedValue({ looked: [], found: [], unread: [], handWork: [] });
        const list = ['--remove', journal, '--target', 'TGT', '--sweep-list'];

        expect(await run(list)).toBe(3);
        expect(printed.at(-1)).toBe(
          'a sweep asked so would end partial, exit 3: the org may still write for the run',
        );

        org.state = 'JobComplete';
        expect(await run(list)).toBeUndefined();
        expect(removeRunRecords).not.toHaveBeenCalled();
      });

      it('names the job and its rows under --json, and takes them, played again once the job has ended', async () => {
        const { journal, org } = killedInItsJob();

        expect(await run(['--remove', journal, '--target', 'TGT', '--json'])).toBe(3);

        expect((JSON.parse(stdout.join('')) as { result: unknown }).result).toEqual({
          status: 'partial',
          planned: 0,
          objects: [],
          underway: [
            { objectApiName: 'Case', jobId: JOB, rows: 2, state: 'InProgress', processed: 1 },
          ],
        });

        org.state = 'JobComplete';
        vi.mocked(removeRunRecords).mockResolvedValueOnce({
          ...TOOK_ALL,
          objects: [],
          gone: [TGT('500', 1), TGT('500', 2)],
        });
        stdout.length = 0;
        expect(await run(['--remove', journal, '--target', 'TGT', '--json'])).toBeUndefined();
        expect(vi.mocked(removeRunRecords).mock.calls[0]?.[1]).toEqual([
          { objectApiName: 'Case', ids: expect.arrayContaining([TGT('500', 1), TGT('500', 2)]) },
        ]);
        const { result } = JSON.parse(stdout.join('')) as { result: Record<string, unknown> };
        expect(result['status']).toBe('success');
        expect(result).not.toHaveProperty('underway');
      });

      it('keeps beside the run that the job was still writing, until a removal finds it ended', async () => {
        const { journal, org } = killedInItsJob(true);
        const kept = (): unknown => JSON.parse(readFileSync(`${journal}.removals.json`, 'utf8'));
        vi.mocked(removeRunRecords).mockResolvedValueOnce({ ...TOOK_ALL, gone: [TGT('001', 1)] });

        // Every record its journal names goes, and the run is not taken back for all that.
        expect(await run(['--remove', journal, '--target', 'TGT'])).toBe(3);
        expect(kept()).toMatchObject({
          removalLeft: [],
          jobsUnderway: [{ objectApiName: 'Case', jobId: JOB, rows: 2 }],
        });

        // It ends, none of its rows taken: there is nothing left of the run.
        org.state = 'JobComplete';
        org.refusedAll = true;
        expect(await run(['--remove', journal, '--target', 'TGT'])).toBeUndefined();
        expect(printed).toContain('nothing left of the run to delete');
        expect(kept()).toMatchObject({ removalLeft: [] });
        expect(kept()).not.toHaveProperty('jobsUnderway');
      });

      it('names the job the org would not let be read and what settles it, and goes at the word that it has ended', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 3_600_000 });
        const { journal, org } = killedInItsJob(true);
        vi.useRealTimers();
        org.unread = true;
        const line = ['--remove', journal, '--target', 'TGT'];
        vi.mocked(removeRunRecords).mockResolvedValueOnce({
          ...TOOK_ALL,
          gone: [],
          preview: { objects: [], userNames: {} },
        });

        await run([...line, '--preview', '--json']);
        const previewed = JSON.parse(stdout.join('')) as { notes: string[]; unreadJobs: unknown };
        expect([process.exitCode, previewed.unreadJobs]).toEqual([3, [JOB]]);
        expect(previewed.notes.join('\n')).toContain('could not be read back (INSUFFICIENT_ACCESS');
        process.exitCode = undefined;
        stdout.length = 0;
        // A removal took the job for ended: a success, whatever it wrote after.
        vi.mocked(removeRunRecords).mockResolvedValueOnce({ ...TOOK_ALL, gone: [TGT('001', 1)] });
        expect(await run([...line, '--json'])).toBe(3);

        const said = JSON.parse(stdout.join('')) as {
          unreadJobs: string[];
          result: { status: string; underway: unknown[]; mayHaveBeenWritten?: number };
        };
        expect(said.unreadJobs).toEqual([JOB]);
        expect(said.result.status).toBe('partial');
        expect(said.result.underway).toEqual([
          expect.objectContaining({ objectApiName: 'Case', jobId: JOB, rows: 2 }),
        ]);
        expect(said.result.mayHaveBeenWritten).toBeUndefined();
        expect(stderr.join('\n')).toContain(`--accept-unread-job ${JOB}`);

        stdout.length = 0;
        const code = await run([...line, '--json', '--accept-unread-job', JOB]);
        rmSync(join(dirname(storageWrittenDirOf()), JOBS_SETTLED_FOLDER), {
          recursive: true,
          force: true,
        });

        expect(code).toBeUndefined();
        const { result, ...rest } = JSON.parse(stdout.join('')) as {
          result: Record<string, unknown>;
        };
        expect(result).toMatchObject({ status: 'success', mayHaveBeenWritten: 2 });
        expect(result).not.toHaveProperty('underway');
        expect(rest).not.toHaveProperty('unreadJobs');
      });

      it('takes the word for no job but one the run waits for, naming those, before any org is read', async () => {
        const { journal } = killedInItsJob(true);
        const other = '750000000000077AAA';
        const line = ['--remove', journal, '--target', 'TGT', '--accept-unread-job', other];

        expect(await run(line)).toBe(2);

        expect(stderr.join('')).toContain(
          `--accept-unread-job ${other}: the run's file names no Bulk API job of that id that no ` +
            `line of it answers (it names ${JOB}).`,
        );
        // Nor for one of a run whose every call was answered.
        stderr.length = 0;
        const ended = file(
          `${JSON.stringify({ run: { journalId: 'e', targetOrgId: TARGET_ORG, startedAt: '2026-10-01T10:00:00.000Z' } })}\n`,
          'ended.ndjson',
        );
        expect(await run(['--remove', ended, ...line.slice(2)])).toBe(2);
        expect(stderr.join('')).toContain('(it names none)');
        expect(loadOrg).not.toHaveBeenCalled();
        expect(removeRunRecords).not.toHaveBeenCalled();
      });

      it('says the same in its preview, on exit 3 as the removal', async () => {
        const { journal } = killedInItsJob();

        await run(['--remove', journal, '--target', 'TGT', '--preview', '--json']);

        const { preview, notes } = JSON.parse(stdout.join('')) as {
          preview: { planned: number; underway?: unknown };
          notes: string[];
        };
        expect(preview).toMatchObject({
          planned: 0,
          underway: [
            { objectApiName: 'Case', jobId: JOB, rows: 2, state: 'InProgress', processed: 1 },
          ],
        });
        expect(notes).toContain(STILL.replace('run this line', 'run the removal'));
        expect(notes.join('\n')).not.toContain('created no record');
        expect(process.exitCode).toBe(3);
      });
    });

    describe('in its preview, which writes nothing', () => {
      /** What the preview of the removal answers once it has read the run's records. */
      function previewing(): void {
        vi.mocked(removeRunRecords).mockResolvedValue({
          objects: [],
          cancelled: false,
          gone: [],
          stamps: {},
          left: noneLeft,
          preview: { objects: [], userNames: {} },
        });
      }

      /** A run killed as its job of two cases opened, the job read as `check` says it. */
      function killedAsItsJobOpened(check: Record<string, unknown>, JOB: string) {
        const cases = [SRC('500', 1), SRC('500', 2)];
        const disk = memoryRunFile(
          `${JSON.stringify({ run: { journalId: 'j', targetOrgId: TARGET_ORG, startedAt: '2026-11-13T17:54:27.000Z' } })}\n`,
        );
        const store = ForgeRunStore.open(disk);
        store.beginPart(new Date('2026-11-13T17:54:27.000Z'));
        store.setMapping('created', ACCOUNT, TGT('001', 1), 'Account');
        const callId = insertCallsIn(store).sending(
          'Case',
          cases.map((sourceId, i) => ({ sourceId, payload: { Subject: `Case ${i + 1}` } })),
          undefined,
          true,
        );
        store.jobOpened(callId ?? '', JOB);
        store.flush();
        const journal = journalFile(disk.text(), 'killed-as-its-job-opened.ndjson');
        const job = {
          check: vi.fn(async () => check),
          getSuccessfulResults: vi.fn(async () => []),
          getAllResults: vi.fn(async () => ({})),
          abort: vi.fn(async () => undefined),
        };
        vi.mocked(makeConn).mockReturnValue({
          ...targetConn,
          bulk2: { job: vi.fn(() => job) },
        } as unknown as Connection);
        return { journal, job };
      }

      it('names the job a run left open within its hour, as the removal names it, aborting nothing and keeping nothing in the journal', async () => {
        // Live, a preview right after the run was killed as its job opened
        // said only that the journal named calls under way; the removal run
        // next named the job, open, nothing processed, and when it would
        // abort it.
        const JOB = '750000000000002AAA';
        const { journal, job } = killedAsItsJobOpened(
          {
            state: 'Open',
            numberRecordsProcessed: 0,
            createdDate: new Date(Date.now() - 2 * 60_000).toISOString(),
          },
          JOB,
        );
        const before = readFileSync(journal, 'utf8');
        previewing();

        expect(
          await run(['--remove', journal, '--target', 'TGT', '--preview', '--json']),
        ).toBeUndefined();

        const { notes } = JSON.parse(stdout.join('')) as { notes: string[] };
        expect(notes).toContainEqual(
          expect.stringContaining(
            `  Case: Bulk API job ${JOB} is Open, 0 row(s) processed: the run stopped before it ` +
              'closed it, and closed, it would still write them; a removal from ',
          ),
        );
        expect(notes.join('\n')).toMatch(
          /, in about \d+ minute\(s\), aborts it if it is open still/,
        );
        expect(job.abort).not.toHaveBeenCalled();
        expect(readFileSync(journal, 'utf8')).toBe(before);
      });

      it('leaves open a job past its hour, which the removal would abort, and says from when', async () => {
        const JOB = '750000000000003AAA';
        const opened = new Date(Date.now() - 2 * 60 * 60_000);
        const { journal, job } = killedAsItsJobOpened(
          { state: 'Open', numberRecordsProcessed: 0, createdDate: opened.toISOString() },
          JOB,
        );
        const before = readFileSync(journal, 'utf8');
        previewing();

        expect(
          await run(['--remove', journal, '--target', 'TGT', '--preview', '--json']),
        ).toBeUndefined();

        const { notes } = JSON.parse(stdout.join('')) as { notes: string[] };
        expect(notes).toContain(
          `  Case: Bulk API job ${JOB} is Open, 0 row(s) processed: the run stopped before it ` +
            'closed it, and closed, it would still write them; a removal from ' +
            `${new Date(opened.getTime() + 60 * 60_000).toISOString()} aborts it if it is open still`,
        );
        expect(job.abort).not.toHaveBeenCalled();
        expect(readFileSync(journal, 'utf8')).toBe(before);
      });

      it('counts what the removal would find of the call a killed run had under way, says so and keeps nothing', async () => {
        const sent = { LastName: 'Key', AccountId: TGT('001', 1) };
        const fields = fingerprintFields([sent]);
        const journal = file(
          [
            {
              run: {
                journalId: 'j',
                targetOrgId: TARGET_ORG,
                startedAt: '2026-10-01T10:00:00.000Z',
              },
            },
            { part: { n: 0, startedAt: '2026-10-01T10:00:00.000Z' } },
            ['q', '2026-10-01T10:00:00.000Z', 0],
            ['c', ACCOUNT, TGT('001', 1), 'Account'],
            [
              'x',
              '0.1',
              'Contact',
              '2026-10-01T10:00:03.000Z',
              fields,
              [[CONTACTS[0], rowFingerprint(sent, fields, undefined)]],
            ],
          ]
            .map((line) => JSON.stringify(line))
            .join('\n') + '\n',
          'killed.ndjson',
        );
        createdByTheUser = [{ Id: TGT('003', 1), CreatedDate: CALL_SAVED, ...sent }];
        const before = readFileSync(journal, 'utf8');
        previewing();

        expect(
          await run(['--remove', journal, '--target', 'TGT', '--preview', '--json']),
        ).toBeUndefined();

        const { notes } = JSON.parse(stdout.join('')) as { notes: string[] };
        expect(notes).toContain(
          '1 insert or upsert call(s) were under way when the run stopped, their answer never ' +
            'kept: their rows were looked for in TGT, as a removal looks for them first',
        );
        expect(notes).toContain(
          '  found in TGT, which a removal keeps as written by the run and deletes with its ' +
            'records, counted here: 1 Contact',
        );
        expect(vi.mocked(removeRunRecords).mock.calls[0]?.[1]).toEqual([
          { objectApiName: 'Contact', ids: [TGT('003', 1)] },
          { objectApiName: 'Account', ids: [TGT('001', 1)] },
        ]);
        expect(readFileSync(journal, 'utf8')).toBe(before);
      });
    });

    it('says there is nothing to remove of a run that created nothing, without contacting the org', async () => {
      const path = file(runSummary({}, { createdByObject: [] }));

      expect(await run(['--remove', path, '--target', 'TGT'])).toBeUndefined();

      expect(printed).toContain('The run created no record: there is nothing of it to delete.');
      expect(loadOrg).not.toHaveBeenCalled();
      expect(removeRunRecords).not.toHaveBeenCalled();
    });

    it('stops on Ctrl-C before its next call to the org, as Cancel does, and exits 3', async () => {
      // A process killed outright left an order the removal had set to Draft
      // a draft: stopped, the removal gives it its status back on its way out.
      const listening = process.listenerCount('SIGINT');
      const once = vi.spyOn(process, 'once');
      vi.mocked(removeRunRecords).mockImplementation(async (_org, _plan, options) => {
        const interrupt = once.mock.calls.find(([event]) => event === 'SIGINT')?.[1];
        expect(options.signal?.aborted).toBe(false);
        (interrupt as () => void)();
        expect(options.signal?.aborted).toBe(true);
        const objects = [objectResult('Contact', 2, { deleted: 0, notReached: 2 })];
        return { ...TOOK_ALL, objects, cancelled: true };
      });
      const summary = file(runSummary());

      expect(await run(['--remove', summary, '--target', 'TGT'])).toBe(3);

      expect(printed).toContain('removal: CANCELLED');
      // What is left, and the line that takes it, as the last thing said.
      expect(stderr.join('').trimEnd().split('\n').at(-1)).toBe(
        'interrupted: the removal stopped before it was through, with 2 record(s) left to delete ' +
          `(Contact 2); the same line takes it up: ${commandOf('clone')} --remove ` +
          `${typedWord(summary)} --target TGT`,
      );
      expect(process.listenerCount('SIGINT')).toBe(listening);
    });
  });

  describe('what the target runs as the records go', () => {
    /** A trigger of the target before an account is deleted, and a flow as a contact is. */
    function firing(): void {
      targetTriggers = [
        {
          Name: 'AccountCleanup',
          NamespacePrefix: null,
          EntityDefinition: { QualifiedApiName: 'Account' },
          UsageBeforeDelete: true,
          UsageAfterDelete: false,
        },
      ];
      targetFlows = [
        {
          ApiName: 'Contact_Gone',
          Label: 'Contact gone',
          TriggerType: 'RecordBeforeDelete',
          RecordTriggerType: 'Delete',
          TriggerObjectOrEvent: { QualifiedApiName: 'Contact' },
          ActiveVersionId: '301000000000009AAA',
        },
      ];
    }

    it('says what fires on delete, before or after, and deletes nothing without --accept-automation', async () => {
      firing();
      const summaryPath = file(runSummary());

      expect(await run(['--remove', summaryPath, '--target', 'TGT'])).toBe(1);

      expect(printed).toContain(
        'removal automation: what TGT runs as the removal deletes the records',
      );
      expect(printed).toContain('  Account: before delete: Apex trigger AccountCleanup');
      expect(printed).toContain('  Contact: before delete: flow "Contact gone"');
      expect(stderr.join('')).toContain(
        'TGT runs automation on the records this removal deletes: Contact: flow "Contact gone" ' +
          '(before delete); Account: Apex trigger AccountCleanup (before delete).',
      );
      expect(stderr.join('')).toContain(
        'No permission set of TGT holds Load_Data: an admin creates one that includes it, and ' +
          'assigns it to the user the removal writes as. Nothing was deleted. Add ' +
          '--accept-automation to delete all the same',
      );
      expect(removeRunRecords).not.toHaveBeenCalled();
    });

    it('says what fires on the quote lines the platform copied from the run’s line items, none of the quote’s lines in its plan, and deletes nothing without --accept-automation', async () => {
      targetFlows = [
        {
          ApiName: 'Quote_Line_Gone',
          Label: 'Quote line gone',
          TriggerType: 'RecordBeforeDelete',
          RecordTriggerType: 'Delete',
          TriggerObjectOrEvent: { QualifiedApiName: 'QuoteLineItem' },
          ActiveVersionId: '301000000000009AAA',
        },
      ];
      const deal = [SRC('006', 1), SRC('0Q0', 1), SRC('00k', 1)];
      const summaryPath = file(
        runSummary(
          {},
          {
            remapTable: Object.fromEntries(
              deal.map((id) => [id, TGT(id.slice(0, 3), Number(id.slice(3, 15)))]),
            ),
            existingSourceIds: [],
            updatedSourceIds: [],
            withTheirRecordSourceIds: [],
            createdByObject: [
              { objectApiName: 'Opportunity', sourceIds: [SRC('006', 1)] },
              { objectApiName: 'Quote', sourceIds: [SRC('0Q0', 1)] },
              { objectApiName: 'OpportunityLineItem', sourceIds: [SRC('00k', 1)] },
            ],
          },
        ),
      );

      expect(await run(['--remove', summaryPath, '--target', 'TGT'])).toBe(1);

      expect(printed).toContain('  QuoteLineItem: before delete: flow "Quote line gone"');
      expect(stderr.join('')).toContain(
        'TGT runs automation on the records this removal deletes: QuoteLineItem: flow ' +
          '"Quote line gone" (before delete).',
      );
      expect(removeRunRecords).not.toHaveBeenCalled();
    });

    describe('on the duplicate record sets the target’s rules made of the run’s records', () => {
      const RUN_USER = '005000000000007AAA';

      beforeEach(() => {
        targetFlows = [
          {
            ApiName: 'Duplicate_Set_Gone',
            Label: 'Duplicate set gone',
            TriggerType: 'RecordBeforeDelete',
            RecordTriggerType: 'Delete',
            TriggerObjectOrEvent: { QualifiedApiName: 'DuplicateRecordSet' },
            ActiveVersionId: '301000000000009AAA',
          },
        ];
      });

      it('says what fires on them when the run kept its user, as its removal takes them, and deletes nothing without --accept-automation', async () => {
        const summaryPath = file(runSummary({}, { runUserId: RUN_USER }));

        expect(await run(['--remove', summaryPath, '--target', 'TGT'])).toBe(1);

        expect(printed).toContain('  DuplicateRecordSet: before delete: flow "Duplicate set gone"');
        expect(stderr.join('')).toContain(
          'TGT runs automation on the records this removal deletes: DuplicateRecordSet: flow ' +
            '"Duplicate set gone" (before delete).',
        );
        expect(removeRunRecords).not.toHaveBeenCalled();
      });

      it('says it in the preview of that removal too, deleting nothing', async () => {
        vi.mocked(removeRunRecords).mockResolvedValue({
          objects: [],
          cancelled: false,
          gone: [],
          stamps: {},
          left: noneLeft,
          preview: { objects: [], userNames: {} },
        });
        const summaryPath = file(runSummary({}, { runUserId: RUN_USER }));

        expect(
          await run(['--remove', summaryPath, '--target', 'TGT', '--preview', '--json']),
        ).toBeUndefined();

        const answer = JSON.parse(stdout.join('')) as { refusals: string[] };
        expect(answer.refusals).toEqual([
          expect.stringContaining(
            'TGT runs automation on the records this removal deletes: DuplicateRecordSet: flow ' +
              '"Duplicate set gone" (before delete).',
          ),
        ]);
      });

      it('hands its preview the user the run wrote as, as the removal is handed it, so it counts the sets the removal would take', async () => {
        // Live (GC22 D2), the preview said 129 records where the removal,
        // told the user, would have taken the two sets beside them.
        vi.mocked(removeRunRecords).mockResolvedValue({
          objects: [],
          cancelled: false,
          gone: [],
          stamps: {},
          left: noneLeft,
          preview: { objects: [], userNames: {} },
        });
        targetFlows = [];
        const summaryPath = file(runSummary({}, { runUserId: RUN_USER }));

        expect(
          await run(['--remove', summaryPath, '--target', 'TGT', '--preview', '--json']),
        ).toBeUndefined();

        expect(vi.mocked(removeRunRecords).mock.calls[0]?.[2]).toMatchObject({
          previewOnly: true,
          runUserId: RUN_USER,
        });
      });

      it('reads nothing of them for a run that kept no user, whose removal takes none', async () => {
        const summaryPath = file(runSummary());

        expect(await run(['--remove', summaryPath, '--target', 'TGT'])).toBeUndefined();

        expect(printed.join('\n')).not.toContain('DuplicateRecordSet');
        expect(removeRunRecords).toHaveBeenCalledTimes(1);
      });
    });

    it('removes all the same with --accept-automation, having said what fires', async () => {
      firing();
      const summaryPath = file(runSummary());

      expect(
        await run(['--remove', summaryPath, '--target', 'TGT', '--accept-automation']),
      ).toBeUndefined();

      expect(printed).toContain('  Account: before delete: Apex trigger AccountCleanup');
      expect(removeRunRecords).toHaveBeenCalledTimes(1);
    });

    it('says nothing fires, and asks for nothing, when nothing does', async () => {
      const summaryPath = file(runSummary());

      expect(await run(['--remove', summaryPath, '--target', 'TGT'])).toBeUndefined();

      expect(printed).toContain(
        '  nothing fires on Contact and Account, the objects it deletes records of',
      );
      expect(removeRunRecords).toHaveBeenCalledTimes(1);
    });

    it('says what Change Data Capture publishes as the records go, and the trigger their events run, asking for nothing', async () => {
      // Two leads taken back on a scratch org: said that nothing fires, and
      // no word of the trigger their change events ran.
      changeMembers = [{ SelectedEntity: 'ContactChangeEvent', EventChannel: 'ChangeEvents' }];
      targetTriggers = [
        {
          Name: 'ContactCdc',
          NamespacePrefix: null,
          TableEnumOrId: 'ContactChangeEvent',
          EntityDefinition: { QualifiedApiName: 'ContactChangeEvent' },
          UsageAfterInsert: true,
        },
      ];
      const summaryPath = file(runSummary());

      expect(await run(['--remove', summaryPath, '--target', 'TGT'])).toBeUndefined();

      expect(printed).toContain(
        '  nothing fires on Contact and Account, the objects it deletes records of, but their ' +
          'change events start what is named below',
      );
      expect(printed).toContain(
        '  change data capture: TGT publishes a change event as a record of Contact is created, ' +
          'updated, deleted or undeleted, whoever writes it: what subscribes to them outside TGT ' +
          'may receive this run’s, and no permission set keeps them in',
      );
      expect(printed).toContain(
        '  change data capture: what subscribes to them in TGT: Apex trigger ContactCdc on ' +
          'ContactChangeEvent; each may run once the write is committed, as the Automated ' +
          'Process user, which the mute does not reach',
      );
      expect(removeRunRecords).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'as it plans the mute',
        'plan',
        {
          code: 'MUTE_NO_RIGHT' as const,
          message: 'The user cannot assign permission sets in TGT. Nothing was assigned.',
        },
      ],
      [
        'as it takes the lease',
        'lease',
        {
          code: 'MUTE_FAILED' as const,
          message: 'The lease could not be kept. Nothing was assigned.',
        },
      ],
    ])(
      'ends a removal whose mute is refused %s under its code, on stderr and with --json on stdout, nothing deleted',
      async (_when, when, refusal) => {
        // A sentence on stderr and an empty stdout: a CI job could not tell why.
        if (when === 'plan') {
          vi.mocked(muteForRun).mockRejectedValueOnce(new MuteRefusedError(refusal));
        } else {
          const automation = { objectsRead: [], objects: [], unread: [] } as never;
          const muted: MutedAutomation = {
            state: 'muted',
            assigned: ['PS_Bypass'],
            held: [],
            permissions: ['Bypass'],
            silenced: [],
            stillRan: [],
          };
          vi.mocked(muteForRun).mockResolvedValueOnce({
            automation,
            muted,
            prepared: {
              plan: { assign: [], silenced: [], stillRuns: [] },
              automation,
              planned: muted,
              acquire: async () => {
                throw new MuteRefusedError(refusal);
              },
            },
          });
        }
        // As the removal goes: the lease before its first delete.
        const deleted: string[] = [];
        vi.mocked(removeRunRecords).mockImplementation(async (_org, _plan, options) => {
          await options.beforeFirstWrite?.();
          deleted.push('the run’s records');
          return TOOK_ALL;
        });
        const summaryPath = file(runSummary());

        expect(
          await run(['--remove', summaryPath, '--target', 'TGT', '--mute-automation', '--json']),
        ).toBe(1);

        expect(stderr.join('')).toContain(`refused (${refusal.code}): ${refusal.message}\n`);
        expect(JSON.parse(stdout.join(''))).toEqual({
          tool: 'sandforge-clone',
          action: 'remove',
          summary: summaryPath,
          target: 'TGT',
          refused: refusal,
          elapsedMs: expect.any(Number),
        });
        expect(deleted).toEqual([]);
      },
    );

    it('deletes nothing when it could not read what fires, without --accept-automation', async () => {
      vi.mocked(targetConn.tooling.query).mockRejectedValueOnce(
        Object.assign(new Error('the Tooling API is off'), { name: 'API_DISABLED' }),
      );
      const summaryPath = file(runSummary());

      expect(await run(['--remove', summaryPath, '--target', 'TGT'])).toBe(1);

      expect(stderr.join('')).toContain(
        'so what fires as the removal deletes is not known. Nothing was deleted.',
      );
      expect(removeRunRecords).not.toHaveBeenCalled();
    });
  });

  describe('the fields the run filled of relations of contacts the target held', () => {
    const FILLED = [
      { id: '07k000000000001AAA', fields: ['Roles', 'StartDate'] },
      { id: '07k000000000002AAA', fields: ['Roles'] },
    ];
    /** A run that linked four relations, and gave two of them what they held empty. */
    const filling = (result: Record<string, unknown> = {}) =>
      runSummary(
        {},
        {
          directRelations: { records: 4, given: 4, filled: { records: 2, relations: FILLED } },
          ...result,
        },
      );
    /** The same, which created nothing: its records were all there, and linked. */
    const onlyFilling = () =>
      filling({
        remapTable: { [HELD]: TGT('001', 2) },
        existingSourceIds: [HELD],
        updatedSourceIds: [],
        withTheirRecordSourceIds: [],
        createdByObject: [],
      });
    /** What the removal says of them, given back but for what `overrides` says. */
    const givenBack = (overrides: Record<string, unknown> = {}) => ({
      planned: 2,
      givenBack: 2,
      alreadyEmpty: 0,
      keptChanged: 0,
      refused: 0,
      reasons: [],
      ...overrides,
    });
    /** A flow of the target as a relation is updated. */
    const firingOnTheUpdate = () => {
      targetFlows = [
        {
          ApiName: 'Relation_Changed',
          Label: 'Relation changed',
          TriggerType: 'RecordAfterSave',
          RecordTriggerType: 'Update',
          TriggerObjectOrEvent: { QualifiedApiName: 'AccountContactRelation' },
          ActiveVersionId: '301000000000009AAA',
        },
      ];
    };
    const PLANNED =
      '  2 relation(s) of contacts the target held, whose empty fields the run filled, are ' +
      'emptied of them again; none is deleted';

    it('has them emptied again, deletes none, and says so with its plan and its result', async () => {
      vi.mocked(removeRunRecords).mockResolvedValue({ ...TOOK_ALL, relations: givenBack() });

      expect(await run(['--remove', file(filling()), '--target', 'TGT'])).toBeUndefined();

      expect(vi.mocked(removeRunRecords).mock.calls[0][1]).toEqual(PLAN);
      expect(removalOptions().relationsFilled).toEqual([
        { relations: FILLED, recordedAt: new Date('2026-10-01T10:00:06.000Z') },
      ]);
      expect(printed).toContain(PLANNED);
      expect(printed).toContain(
        '  AccountContactRelation: 2 given back empty, of 2 relation(s) of contacts the target ' +
          'held whose empty fields the run had filled',
      );
      expect(printed).toContain('removal: SUCCESS');
    });

    it('ends partial, exit 3, where some were changed since the run or refused, and takes them up again, played again', async () => {
      const summary = file(filling());
      const left = givenBack({ givenBack: 0, keptChanged: 1, refused: 1, reasons: ['NO: no'] });
      vi.mocked(removeRunRecords).mockResolvedValue({
        ...TOOK_ALL,
        gone: PLAN.flatMap(({ ids }) => ids),
        relations: left,
      });

      expect(await run(['--remove', summary, '--target', 'TGT', '--json'])).toBe(3);

      const said: unknown = JSON.parse(stdout.join(''));
      expect(said).toMatchObject({ result: { status: 'partial', relations: left } });
      expect(forgeRemovalAnswerSchema.safeParse(said).success).toBe(true);

      vi.mocked(removeRunRecords).mockClear();
      vi.mocked(removeRunRecords).mockResolvedValue({
        ...TOOK_ALL,
        objects: [],
        relations: givenBack({ alreadyEmpty: 1, givenBack: 1 }),
      });
      expect(await run(['--remove', summary, '--target', 'TGT'])).toBeUndefined();
      expect(vi.mocked(removeRunRecords).mock.calls[0][1]).toEqual([]);
      expect(removalOptions().relationsFilled?.[0].relations).toEqual(FILLED);
      expect(printed).toContain(
        'nothing left of the run to delete, only what it filled to empty again',
      );

      // Given back, every one: a third removal has nothing left to take.
      vi.mocked(removeRunRecords).mockClear();
      printed.length = 0;
      expect(await run(['--remove', summary, '--target', 'TGT'])).toBeUndefined();
      expect(removeRunRecords).not.toHaveBeenCalled();
      expect(printed).toContain('nothing left of the run to delete');
    });

    it('ends partial, exit 3, where this user does not see some, and names what settles them', async () => {
      vi.mocked(removeRunRecords).mockResolvedValue({
        ...TOOK_ALL,
        relations: givenBack({ givenBack: 1, notVisible: 1 }),
      });

      expect(await run(['--remove', file(filling()), '--target', 'TGT'])).toBe(3);

      expect(printed).toContain(
        '  AccountContactRelation: 1 given back empty, 1 not visible to this user (neither found ' +
          'nor in the recycle bin), of 2 relation(s) of contacts the target held whose empty ' +
          'fields the run had filled',
      );
      expect(printed.join('\n')).toContain(
        '1 relation(s) the run had filled fields of found neither in TGT nor in its recycle bin ' +
          'count as left: once you are sure they are gone, ',
      );
    });

    it('takes back a run that created nothing and filled some, which is no run that did nothing', async () => {
      vi.mocked(removeRunRecords).mockResolvedValue({
        ...TOOK_ALL,
        objects: [],
        relations: givenBack(),
      });

      expect(await run(['--remove', file(onlyFilling()), '--target', 'TGT'])).toBeUndefined();

      expect(vi.mocked(removeRunRecords).mock.calls[0][1]).toEqual([]);
      expect(removalOptions().relationsFilled?.[0].relations).toEqual(FILLED);
      expect(printed).toContain(PLANNED);
      expect(printed.join('\n')).not.toContain('created no record');
    });

    it('asks about what the target runs as they are updated, and mutes nothing more than before for a run that filled none', async () => {
      firingOnTheUpdate();

      expect(await run(['--remove', file(filling()), '--target', 'TGT'])).toBe(1);

      expect(printed).toContain(
        '  AccountContactRelation: given back its values from before the run: flow "Relation changed"',
      );
      expect(stderr.join('')).toContain(
        'refused (AUTOMATION_NOT_ACCEPTED): TGT runs automation as this removal gives the records ' +
          'the run wrote over their values from before it: AccountContactRelation: flow "Relation changed".',
      );
      expect(removeRunRecords).not.toHaveBeenCalled();

      expect(await run(['--remove', file(runSummary()), '--target', 'TGT'])).toBeUndefined();
      expect(removalOptions()).not.toHaveProperty('relationsFilled');
    });

    it('says in its preview what a removal would give back, and what it would be refused for', async () => {
      firingOnTheUpdate();
      vi.mocked(removeRunRecords).mockResolvedValue({
        objects: [],
        cancelled: false,
        gone: [],
        stamps: {},
        left: noneLeft,
        relations: givenBack({ givenBack: 1, keptChanged: 1 }),
        preview: { objects: [], userNames: {} },
      });

      await run(['--remove', file(onlyFilling()), '--target', 'TGT', '--preview', '--json']);
      process.exitCode = undefined;

      expect(removalOptions()).toMatchObject({
        previewOnly: true,
        relationsFilled: [{ relations: FILLED }],
      });
      const said = JSON.parse(stdout.join('')) as {
        preview: Record<string, unknown>;
        notes: string[];
        refusalCodes: string[];
      };
      expect(said.preview['relations']).toEqual(givenBack({ givenBack: 1, keptChanged: 1 }));
      expect(said.refusalCodes).toEqual(['AUTOMATION_NOT_ACCEPTED']);
      expect(said.notes).toContain(
        'AccountContactRelation: 1 to give back empty, 1 kept, changed since the run, of 2 ' +
          'relation(s) of contacts the target held whose empty fields the run had filled',
      );
      expect(said.notes.join('\n')).not.toContain('created no record');
    });

    it('reads them from the journal of a run that ended before its summary, or whose summary names some of them', async () => {
      const disk = memoryRunFile(
        `${JSON.stringify({ run: { journalId: 'j', targetOrgId: TARGET_ORG, startedAt: '2026-10-01T10:00:00.000Z' } })}\n`,
      );
      const store = ForgeRunStore.open(disk);
      store.beginPart(new Date('2026-10-01T10:00:00.000Z'));
      store.setMapping('created', ACCOUNT, TGT('001', 1), 'Account');
      store.filled(FILLED);
      store.flush();
      const journal = journalFile(disk.text(), 'run.ndjson');

      expect(await run(['--remove', journal, '--target', 'TGT'])).toBeUndefined();
      expect(removalOptions().relationsFilled?.[0].relations).toEqual(FILLED);

      vi.mocked(removeRunRecords).mockClear();
      const summary = filling({
        directRelations: { records: 4, given: 4, filled: { records: 2, relations: [FILLED[0]] } },
      });
      const named = file({ ...summary, journal, part: 0 }, 'saved-elsewhere.json');
      rmSync(removalsPath(journal), { force: true });
      expect(await run(['--remove', named, '--target', 'TGT'])).toBeUndefined();
      expect(removalOptions().relationsFilled?.[0].relations).toEqual(FILLED);
    });

    it('hands over what each part of a run cut and taken up filled with the end of that part, for the removal of its journal', async () => {
      const disk = memoryRunFile(
        `${JSON.stringify({ run: { journalId: 'j', targetOrgId: TARGET_ORG, startedAt: '2026-10-01T10:00:00.000Z' } })}\n`,
      );
      const cut = ForgeRunStore.open(disk);
      cut.beginPart(new Date('2026-10-01T10:00:00.000Z'));
      cut.setMapping('created', ACCOUNT, TGT('001', 1), 'Account');
      cut.filled([FILLED[0]], new Date('2026-10-01T10:02:00.000Z'));
      cut.close();
      const again = ForgeRunStore.open(disk);
      again.beginPart(new Date('2026-10-01T14:00:00.000Z'));
      again.filled([FILLED[1]], new Date('2026-10-01T14:03:00.000Z'));
      again.close();
      const journal = journalFile(disk.text(), 'run.ndjson');

      expect(await run(['--remove', journal, '--target', 'TGT'])).toBeUndefined();

      expect(removalOptions().relationsFilled).toEqual([
        { relations: [FILLED[0]], recordedAt: new Date('2026-10-01T10:02:00.000Z') },
        { relations: [FILLED[1]], recordedAt: new Date('2026-10-01T14:03:00.000Z') },
      ]);
    });
  });

  describe('what a removal keeps for the next one', () => {
    /** The removals file beside a summary, as JSON. */
    const removalsOf = (summaryPath: string): unknown =>
      JSON.parse(readFileSync(removalsPath(summaryPath), 'utf8'));

    it("keeps what it left on the run's records beside the summary, and leaves the summary as it was", async () => {
      const path = file(runSummary());
      const summaryText = readFileSync(path, 'utf8');
      vi.mocked(removeRunRecords).mockResolvedValue(STOPPED_AFTER_CONTACTS);

      expect(await run(['--remove', path, '--target', 'TGT'])).toBe(3);

      expect(removalsPath(path)).toBe(join(dir, 'clone-summary.removals.json'));
      expect(removalsOf(path)).toEqual({
        tool: 'sandforge-clone',
        version: 1,
        run: runKey(PLAN),
        removalStamps: FIRST_STAMPS,
        removalSpans: [FIRST_SPAN],
        removalLeft: [TGT('001', 1)],
      });
      expect(readFileSync(path, 'utf8')).toBe(summaryText);
      expect(printed).toContain(
        `what this removal left on the run's records is kept in ${removalsPath(path)}, ` +
          'which the next --remove of this summary reads',
      );
    });

    // It names the run's records and the org: written under the umask, every
    // local user read it, 644, beside the summary.
    it.skipIf(process.platform === 'win32')(
      'keeps it readable by its owner alone, one an earlier version left too, and never shuts the folder the summary is in',
      async () => {
        const modeOf = (target: string): number => statSync(target).mode & 0o777;
        const path = file(runSummary());
        chmodSync(dir, 0o755);
        const summaryMode = modeOf(path);
        vi.mocked(removeRunRecords).mockResolvedValue(STOPPED_AFTER_CONTACTS);

        expect(await run(['--remove', path, '--target', 'TGT'])).toBe(3);
        expect(modeOf(removalsPath(path))).toBe(0o600);
        chmodSync(removalsPath(path), 0o644);
        expect(await run(['--remove', path, '--target', 'TGT'])).toBe(3);

        expect(modeOf(removalsPath(path))).toBe(0o600);
        expect(modeOf(dir)).toBe(0o755);
        expect(modeOf(path)).toBe(summaryMode);
        expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
      },
    );

    it('keeps that it kept records changed since the run, for the line that takes the run back, until a removal takes them', async () => {
      const path = file(runSummary());
      vi.mocked(removeRunRecords).mockResolvedValueOnce({
        objects: [
          objectResult('Contact', 2),
          objectResult('Account', 1, { deleted: 0, keptChanged: 1 }),
        ],
        cancelled: false,
        gone: [TGT('003', 2), TGT('003', 1)],
        left: noneLeft,
        stamps: FIRST_STAMPS,
        span: FIRST_SPAN,
      });

      expect(await run(['--remove', path, '--target', 'TGT'])).toBe(3);
      expect(removalsOf(path)).toMatchObject({
        removalLeft: [TGT('001', 1)],
        lastRemoval: { status: 'partial', keptChanged: 1 },
      });

      vi.mocked(removeRunRecords).mockResolvedValueOnce({
        objects: [objectResult('Account', 1)],
        cancelled: false,
        gone: [TGT('001', 1)],
        left: noneLeft,
        stamps: {},
        span: SECOND_SPAN,
      });
      expect(await run(['--remove', path, '--target', 'TGT', '--include-changed'])).toBeUndefined();
      expect(removalsOf(path)).not.toHaveProperty('lastRemoval');
    });

    it("hands a second removal of the summary what the first left, as the wizard hands it a run's history", async () => {
      // Told nothing, the second removal reads the account the first dated,
      // deleting its contacts, as changed since the run, and keeps it.
      const path = file(runSummary());
      vi.mocked(removeRunRecords)
        .mockResolvedValueOnce(STOPPED_AFTER_CONTACTS)
        .mockResolvedValueOnce({ ...TOOK_ALL, span: SECOND_SPAN });

      expect(await run(['--remove', path, '--target', 'TGT'])).toBe(3);
      expect(await run(['--remove', path, '--target', 'TGT'])).toBeUndefined();

      const [first, second] = vi
        .mocked(removeRunRecords)
        .mock.calls.map(([, , options]) => options);
      expect(first.removalStamps).toBeUndefined();
      expect(first.removalSpans).toBeUndefined();
      expect(second.removalStamps).toEqual(FIRST_STAMPS);
      expect(second.removalSpans).toEqual([FIRST_SPAN]);
      expect(printed).toContain(
        `what earlier removals of this summary left on the run's records, read from ` +
          `${removalsPath(path)}, is not a change since the run`,
      );
      // What the second removal adds goes after what the first kept.
      expect(removalsOf(path)).toMatchObject({
        removalStamps: FIRST_STAMPS,
        removalSpans: [FIRST_SPAN, SECOND_SPAN],
      });
    });

    it('plans for a second removal only what the first left, and says the rest went with the first', async () => {
      // The contacts' object skips the recycle bin: planned again, a contact
      // the first removal deleted was found neither in the org nor in the bin,
      // counted as not visible to the user, and the removal exited 3.
      const path = file(runSummary());
      vi.mocked(removeRunRecords)
        .mockResolvedValueOnce(STOPPED_AFTER_CONTACTS)
        .mockResolvedValueOnce({
          objects: [objectResult('Account', 1)],
          cancelled: false,
          gone: [TGT('001', 1)],
          left: noneLeft,
          stamps: {},
          span: SECOND_SPAN,
        });

      expect(await run(['--remove', path, '--target', 'TGT'])).toBe(3);
      expect(await run(['--remove', path, '--target', 'TGT'])).toBeUndefined();

      const [, second] = vi.mocked(removeRunRecords).mock.calls.map(([, plan]) => plan);
      expect(second).toEqual([{ objectApiName: 'Account', ids: [TGT('001', 1)] }]);
      expect(printed).toContain('2 record(s) deleted by an earlier --remove of this summary');
      expect(printed).toContain('  Account: 1 deleted of 1');
      expect(printed.join('\n')).not.toContain('not visible');
      expect(removalsOf(path)).toMatchObject({ removalLeft: [] });
    });

    it('contacts no org once earlier removals took every record of the run, and exits 0', async () => {
      const path = file(runSummary());
      file(
        {
          tool: 'sandforge-clone',
          version: 1,
          run: runKey(PLAN),
          removalStamps: {},
          removalSpans: [FIRST_SPAN],
          removalLeft: [],
        },
        'clone-summary.removals.json',
      );

      expect(await run(['--remove', path, '--target', 'TGT', '--json'])).toBeUndefined();

      expect(stderr).toContain('3 record(s) deleted by an earlier --remove of this summary');
      expect(stderr).toContain('nothing left of the run to delete');
      expect(JSON.parse(stdout.join(''))).toMatchObject({
        result: { status: 'success', planned: 0, objects: [], removedEarlier: 3 },
      });
      expect(loadOrg).not.toHaveBeenCalled();
      expect(removeRunRecords).not.toHaveBeenCalled();
    });

    it('reads again with --include-changed the duplicate record sets of a run whose records are all gone, and takes one an earlier removal kept', async () => {
      // Run for real: the first removal kept the set the target's Contact
      // rule made of the run's contacts as changed since the run, and the
      // second, with --include-changed, said nothing was left: the set
      // stayed in the org, empty.
      const path = file(runSummary({}, { runUserId: '005000000000003AAA' }));
      file(
        {
          tool: 'sandforge-clone',
          version: 1,
          run: runKey(PLAN),
          removalStamps: {},
          removalSpans: [FIRST_SPAN],
          removalLeft: [],
        },
        'clone-summary.removals.json',
      );
      vi.mocked(removeRunRecords).mockImplementation(
        removalAnswering({
          ...TOOK_ALL,
          objects: [objectResult('DuplicateRecordSet', 1)],
        }),
      );

      expect(
        await run(['--remove', path, '--target', 'TGT', '--include-changed', '--json']),
      ).toBeUndefined();

      expect(stderr).toContain(
        "nothing left of the run's own records to delete: the duplicate record sets the target's " +
          'rules made of them are read again, and deleted though changed since the run',
      );
      const [, handed, options] = vi.mocked(removeRunRecords).mock.calls[0] ?? [];
      expect(handed).toEqual([]);
      expect(options).toMatchObject({ includeChanged: true, runUserId: '005000000000003AAA' });
      expect(JSON.parse(stdout.join(''))).toMatchObject({
        result: {
          status: 'success',
          objects: [expect.objectContaining({ objectApiName: 'DuplicateRecordSet', deleted: 1 })],
        },
      });

      // Without --include-changed, nothing is read: a set kept as changed stays kept.
      vi.mocked(removeRunRecords).mockClear();
      vi.mocked(loadOrg).mockClear();
      stdout.length = 0;
      expect(await run(['--remove', path, '--target', 'TGT', '--json'])).toBeUndefined();
      expect(removeRunRecords).not.toHaveBeenCalled();
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it('reads nothing from the removals file of another run, and replaces it', async () => {
      // Another run's summary saved under the same name since: what its
      // removals wrote is no doing of this run's.
      const path = file(runSummary());
      file(
        {
          tool: 'sandforge-clone',
          version: 1,
          run: runKey([{ objectApiName: 'Account', ids: [TGT('001', 7)] }]),
          removalStamps: { [TGT('001', 7)]: '2026-09-30T11:00:07.000+0000' },
          removalSpans: [FIRST_SPAN],
        },
        'clone-summary.removals.json',
      );
      vi.mocked(removeRunRecords).mockResolvedValue({ ...TOOK_ALL, span: SECOND_SPAN });

      expect(await run(['--remove', path, '--target', 'TGT'])).toBeUndefined();

      const options = removalOptions();
      expect(options.removalStamps).toBeUndefined();
      expect(options.removalSpans).toBeUndefined();
      expect(printed).toContain(
        `${removalsPath(path)} is of another run: it is not read, and what this removal leaves ` +
          'on the records, if anything, takes its place',
      );
      expect(removalsOf(path)).toEqual({
        tool: 'sandforge-clone',
        version: 1,
        run: runKey(PLAN),
        removalStamps: {},
        removalSpans: [SECOND_SPAN],
      });
    });

    it.each([
      ["another run's summary", runSummary({ record: SRC('001', 9) })],
      ['notes that are not JSON', 'what the clone of Monday wrote'],
    ])(
      'refuses %s in the way of the removals file, before contacting any org, and leaves it as it was',
      async (_label, content) => {
        const path = file(runSummary());
        const inTheWay = file(content, 'clone-summary.removals.json');
        const before = readFileSync(inTheWay, 'utf8');

        expect(await run(['--remove', path, '--target', 'TGT'])).toBe(2);

        expect(stderr.join('')).toContain(
          `${inTheWay} is not the record of removals sandforge clone keeps there, and is not ` +
            'overwritten',
        );
        expect(loadOrg).not.toHaveBeenCalled();
        expect(readFileSync(inTheWay, 'utf8')).toBe(before);
      },
    );

    it('refuses a removals file of the run whose ids or dates are not what they should be, and says where', async () => {
      const path = file(runSummary());
      file(
        {
          tool: 'sandforge-clone',
          version: 1,
          run: runKey(PLAN),
          removalStamps: { [TGT('001', 1)]: 'yesterday' },
          removalSpans: [{ ...FIRST_SPAN, userId: "005' OR Id != '" }],
        },
        'clone-summary.removals.json',
      );

      expect(await run(['--remove', path, '--target', 'TGT'])).toBe(2);

      const said = stderr.join('');
      expect(said).toContain('is not a record of removals a removal can read');
      expect(said).toContain(`removalStamps.${TGT('001', 1)}: not a date`);
      expect(said).toContain('removalSpans.0.userId: not a Salesforce id');
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it('says when what it left cannot be kept, and its own outcome stands', async () => {
      const path = file(runSummary());
      vi.mocked(removeRunRecords).mockResolvedValue({ ...TOOK_ALL, span: FIRST_SPAN });
      const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
      vi.mocked(writeFileSync).mockImplementation((target, ...rest) => {
        if (String(target).startsWith(removalsPath(path))) {
          throw new Error('EACCES: permission denied');
        }
        fs.writeFileSync(target, ...rest);
      });

      expect(await run(['--remove', path, '--target', 'TGT'])).toBeUndefined();

      expect(stderr.join('')).toContain(
        `What this removal left on the run's records could not be kept in ${removalsPath(path)} ` +
          '(EACCES: permission denied): a later --remove of this summary may keep a record this ' +
          'removal wrote to as changed since the run, which --include-changed then deletes.',
      );
      expect(existsSync(removalsPath(path))).toBe(false);
      expect(printed).toContain('removal: SUCCESS');
    });

    it('keeps nothing when the removal wrote nothing to the org', async () => {
      const path = file(runSummary());

      expect(await run(['--remove', path, '--target', 'TGT'])).toBeUndefined();

      expect(existsSync(removalsPath(path))).toBe(false);
    });

    it('names the removals file in its JSON once it kept it', async () => {
      const path = file(runSummary());
      vi.mocked(removeRunRecords).mockResolvedValue({ ...TOOK_ALL, span: FIRST_SPAN });

      expect(await run(['--remove', path, '--target', 'TGT', '--json'])).toBeUndefined();

      expect(JSON.parse(stdout.join(''))).toMatchObject({ removalsFile: removalsPath(path) });
    });

    /*
     * What this machine left in an org (`sandforge audit --left`, Reports'
     * In this org) is read from the journals and the file beside each. A run
     * of one part taken back from its summary kept its file beside the
     * summary alone, and the run read as left, every record of it.
     */
    describe('beside the journal of a run of one part', () => {
      const JOURNAL_ROOT = (): string => join(dir, 'journal');
      /** The run's journal on this machine, the records of `runSummary` in it, and its summary saved elsewhere. */
      async function ranWithItsJournal(): Promise<{ journal: string; summary: string }> {
        const journal = await cloneRan(JOURNAL_ROOT(), 'sandforge-clone-run', TARGET_ORG, [
          ['Account', TGT('001', 1)],
          ['Contact', TGT('003', 1)],
          ['Contact', TGT('003', 2)],
        ]);
        return { journal, summary: file(runSummary({ journal, part: 0 })) };
      }
      const leftIn = async (): Promise<unknown[]> =>
        (
          await readOrgInventory(
            {
              panelIds: [],
              organizationId: TARGET_ORG,
              formerOrganizationIds: [],
              names: ['TGT'],
              lineAlias: 'TGT',
            },
            {
              journalRoot: JOURNAL_ROOT(),
              sasDirs: [],
              muteLeasesDir: join(dir, 'mute-leases'),
              trail: [],
            },
          )
        ).rows.map((row) => ({ kind: row.kind, objects: row.objects }));

      it('keeps there too what a removal of its summary took, and the run is no longer left once all of it went', async () => {
        const { journal, summary } = await ranWithItsJournal();
        expect(await leftIn()).toEqual([
          {
            kind: 'forge',
            objects: expect.arrayContaining([{ objectApiName: 'Contact', left: 2 }]),
          },
        ]);
        vi.mocked(removeRunRecords).mockResolvedValue({
          ...TOOK_ALL,
          gone: [TGT('003', 2), TGT('003', 1), TGT('001', 1)],
          stamps: FIRST_STAMPS,
          span: FIRST_SPAN,
        });

        expect(await run(['--remove', summary, '--target', 'TGT'])).toBeUndefined();

        const read = await nodeRunJournal(JOURNAL_ROOT()).readAt(journal, 'all');
        if (!read) throw new Error('no journal');
        expect(JSON.parse(readFileSync(removalsPath(journal), 'utf8'))).toEqual({
          tool: 'sandforge-clone',
          version: 1,
          run: runKey(journalRemovalPlan(read)),
          removalStamps: FIRST_STAMPS,
          removalSpans: [FIRST_SPAN],
          removalLeft: [],
        });
        expect(await leftIn()).toEqual([]);
      });

      it('leaves listed what it left, and the line asks --include-changed when it kept records changed since the run', async () => {
        const { journal, summary } = await ranWithItsJournal();
        vi.mocked(removeRunRecords).mockResolvedValue({
          objects: [
            objectResult('Contact', 2),
            objectResult('Account', 1, { deleted: 0, keptChanged: 1 }),
          ],
          cancelled: false,
          gone: [TGT('003', 2), TGT('003', 1)],
          left: noneLeft,
          stamps: FIRST_STAMPS,
          span: FIRST_SPAN,
        });

        expect(await run(['--remove', summary, '--target', 'TGT'])).toBe(3);

        const held = await readOrgInventory(
          {
            panelIds: [],
            organizationId: TARGET_ORG,
            formerOrganizationIds: [],
            names: ['TGT'],
            lineAlias: 'TGT',
          },
          {
            journalRoot: JOURNAL_ROOT(),
            sasDirs: [],
            muteLeasesDir: join(dir, 'mute-leases'),
            trail: [],
          },
        );
        expect(held.rows).toEqual([
          expect.objectContaining({
            objects: [{ objectApiName: 'Account', left: 1 }],
            lastRemoval: { status: 'partial', kept: 1 },
            takeBack: {
              command: {
                tool: 'clone',
                words: ['--remove', journal, '--target', 'TGT', '--preview', '--include-changed'],
              },
            },
          }),
        ]);
      });

      it('hands the removal of the journal what the removal of the summary left on the run’s records', async () => {
        const { journal, summary } = await ranWithItsJournal();
        vi.mocked(removeRunRecords)
          .mockResolvedValueOnce(STOPPED_AFTER_CONTACTS)
          .mockResolvedValueOnce({ ...TOOK_ALL, span: SECOND_SPAN });

        expect(await run(['--remove', summary, '--target', 'TGT'])).toBe(3);
        expect(await run(['--remove', journal, '--target', 'TGT'])).toBeUndefined();

        const [, second] = vi.mocked(removeRunRecords).mock.calls;
        // Only the account is planned again, told what the first removal wrote to it.
        expect(second?.[1]).toEqual([{ objectApiName: 'Account', ids: [TGT('001', 1)] }]);
        expect(second?.[2]).toMatchObject({
          removalStamps: FIRST_STAMPS,
          removalSpans: [FIRST_SPAN],
        });
      });

      it('hands the removal of the summary what the removal of the journal left on the run’s records', async () => {
        // It planned the contacts the journal's removal had deleted, and kept
        // the account their deletes had restamped as changed since the run.
        const { journal, summary } = await ranWithItsJournal();
        vi.mocked(removeRunRecords)
          .mockResolvedValueOnce(STOPPED_AFTER_CONTACTS)
          .mockResolvedValueOnce({ ...TOOK_ALL, span: SECOND_SPAN });

        expect(await run(['--remove', journal, '--target', 'TGT'])).toBe(3);
        expect(await run(['--remove', summary, '--target', 'TGT'])).toBeUndefined();

        const [, second] = vi.mocked(removeRunRecords).mock.calls;
        expect(second?.[1]).toEqual([{ objectApiName: 'Account', ids: [TGT('001', 1)] }]);
        expect(second?.[2]).toMatchObject({
          removalStamps: FIRST_STAMPS,
          removalSpans: [FIRST_SPAN],
        });
        expect(printed).toContain(
          "2 record(s) deleted by an earlier --remove of the run's journal",
        );
        expect(printed.join('\n')).toContain(
          `what the removals of the run's journal left on its records, read from ` +
            `${removalsPath(journal)}, is no change since the run`,
        );
      });

      it('previews from the summary what the removal of the journal left, and nothing else', async () => {
        const { journal, summary } = await ranWithItsJournal();
        vi.mocked(removeRunRecords)
          .mockResolvedValueOnce(STOPPED_AFTER_CONTACTS)
          .mockResolvedValueOnce({
            objects: [],
            cancelled: false,
            gone: [],
            stamps: {},
            left: noneLeft,
            preview: { objects: [], userNames: {} },
          });

        expect(await run(['--remove', journal, '--target', 'TGT'])).toBe(3);
        expect(await run(['--remove', summary, '--target', 'TGT', '--preview'])).toBeUndefined();

        const [, previewed] = vi.mocked(removeRunRecords).mock.calls;
        expect(previewed?.[1]).toEqual([{ objectApiName: 'Account', ids: [TGT('001', 1)] }]);
        expect(previewed?.[2]).toMatchObject({ removalStamps: FIRST_STAMPS });
      });

      it('says a file beside the journal it cannot read, and goes on without it', async () => {
        const { journal, summary } = await ranWithItsJournal();
        writeFileSync(removalsPath(journal), '{"notes":"mine"}', 'utf8');
        vi.mocked(removeRunRecords).mockResolvedValue(TOOK_ALL);

        expect(await run(['--remove', summary, '--target', 'TGT'])).toBeUndefined();

        expect(printed.join('\n')).toContain(
          `${removalsPath(journal)} is not the record of removals sandforge clone keeps there`,
        );
        expect(readFileSync(removalsPath(journal), 'utf8')).toBe('{"notes":"mine"}');
      });

      it('says when what it took cannot be kept beside the journal, and its own outcome stands', async () => {
        const { journal, summary } = await ranWithItsJournal();
        vi.mocked(removeRunRecords).mockResolvedValue({ ...TOOK_ALL, span: FIRST_SPAN });
        const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
        vi.mocked(writeFileSync).mockImplementation((target, ...rest) => {
          if (String(target).startsWith(removalsPath(journal))) {
            throw new Error('EACCES: permission denied');
          }
          fs.writeFileSync(target, ...rest);
        });

        expect(await run(['--remove', summary, '--target', 'TGT'])).toBeUndefined();

        expect(stderr.join('')).toContain(
          "What this removal deleted could not be kept beside the run's journal, in " +
            `${removalsPath(journal)} (EACCES: permission denied): sandforge audit --left and a ` +
            "--remove of the journal read the run's records as still there.",
        );
        expect(existsSync(removalsPath(journal))).toBe(false);
        expect(existsSync(removalsPath(summary))).toBe(true);
        expect(printed).toContain('removal: SUCCESS');
      });
    });
  });

  it('is refused under its code when the target does not say what org it is, its preview too, where it ended on FATAL', async () => {
    vi.mocked(makeConn).mockReturnValue({
      ...targetConn,
      query: vi.fn(async () => page([])),
    } as unknown as Connection);
    const path = file(runSummary());

    expect(await run(['--remove', path, '--target', 'TGT'])).toBe(1);
    expect(stderr.join('')).toContain(
      'refused (ORG_UNTYPED): TGT did not say what org it is (The org gave no Organization ' +
        'record: whether it is a sandbox cannot be told.), and sandforge clone --remove deletes ' +
        'from no org it cannot tell from a production one. Nothing was deleted.',
    );

    stderr.length = 0;
    expect(await run(['--remove', path, '--target', 'TGT', '--preview'])).toBe(1);
    expect(stderr.join('')).toContain('Nothing of the run was read.');
    expect(removeRunRecords).not.toHaveBeenCalled();
  });

  describe('its preview', () => {
    it('names --include-changed in its first line when given, as the plan below counts what it takes', async () => {
      vi.mocked(removeRunRecords).mockResolvedValue({
        objects: [],
        cancelled: false,
        gone: [],
        stamps: {},
        left: noneLeft,
        preview: { objects: [], userNames: {} },
      });
      const path = file(runSummary());

      expect(
        await run(['--remove', path, '--target', 'TGT', '--preview', '--include-changed']),
      ).toBeUndefined();
      expect(await run(['--remove', path, '--target', 'TGT', '--preview'])).toBeUndefined();

      expect(printed.filter((line) => line.startsWith('sandforge clone --remove'))).toEqual([
        `sandforge clone --remove  ${path}  --preview --include-changed  of TGT`,
        `sandforge clone --remove  ${path}  --preview  of TGT`,
      ]);
    });
  });

  describe('the sweep', () => {
    /** The removals file beside a summary, as JSON. */
    const removalsOf = (summaryPath: string): unknown =>
      JSON.parse(readFileSync(removalsPath(summaryPath), 'utf8'));
    /** What a sweep found: a task and an asset the target's automation created. */
    const LISTING: ForgeSweepListing = {
      window: { from: '2026-10-01T09:59:59Z', to: '2026-10-01T10:01:05Z' },
      looked: ['Contact', 'Account', 'Task', 'Asset'],
      found: [
        {
          objectApiName: 'Task',
          count: 1,
          names: ['Welcome call'],
          classes: { made: 1, madeOver: 0, late: 0, untied: 0 },
        },
        {
          objectApiName: 'Asset',
          count: 1,
          names: ['Insured risk'],
          classes: { made: 1, madeOver: 0, late: 0, untied: 0 },
        },
      ],
      unread: [],
      handWork: [],
    };
    const SWEPT: ForgeSweepResult = {
      status: 'success',
      window: LISTING.window,
      objects: [
        {
          objectApiName: 'Task',
          found: 1,
          deleted: 1,
          alreadyGone: 0,
          keptChanged: 0,
          refused: 0,
          reasons: [],
        },
        {
          objectApiName: 'Asset',
          found: 1,
          deleted: 1,
          alreadyGone: 0,
          keptChanged: 0,
          refused: 0,
          reasons: [],
        },
      ],
      unread: [],
      handWork: [],
    };

    beforeEach(() => {
      vi.mocked(listSweep).mockResolvedValue(LISTING);
      vi.mocked(sweepParts).mockImplementation(partsAnswering(SWEPT, LISTING));
    });

    /** What the command handed the sweep, from its one call. */
    function sweepCall(): { input: SweepInput; options: SweepOptions; parts: SweepParts } {
      expect(sweepParts).toHaveBeenCalledTimes(1);
      const [, input, options] = vi.mocked(sweepParts).mock.calls[0];
      return { input, options, parts: vi.mocked(sweepParts).mock.results[0].value as SweepParts };
    }

    it('refuses --sweep beside --sweep-list, before anything is read', async () => {
      const path = file(runSummary());
      expect(await run(['--remove', path, '--target', 'TGT', '--sweep', '--sweep-list'])).toBe(2);
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it('lists what a sweep would delete, with a few names, and deletes nothing', async () => {
      const path = file(runSummary());

      expect(await run(['--remove', path, '--target', 'TGT', '--sweep-list'])).toBeUndefined();

      expect(removeRunRecords).not.toHaveBeenCalled();
      expect(sweepParts).not.toHaveBeenCalled();
      expect(printed).toContain(
        'it found 2 record(s) and would delete 2 of them, children first; per object, all it found:',
      );
      expect(printed).toContain('  Task: 1 — 1 made for the run (Welcome call)');
      expect(printed).toContain('  Asset: 1 — 1 made for the run (Insured risk)');
      expect(existsSync(removalsPath(path))).toBe(false);
    });

    it('lists how many of an object the run may have written itself, in a call no answer came for', async () => {
      const [task, ...rest] = LISTING.found;
      vi.mocked(listSweep).mockResolvedValue({
        ...LISTING,
        found: [{ ...task, ofCalls: 1 }, ...rest],
      });

      await run(['--remove', file(runSummary()), '--target', 'TGT', '--sweep-list']);

      expect(printed).toContain(
        "  Task: 1 — 1 made for the run; at most 1 of them the run's own, written in a call no " +
          'answer came for (Welcome call)',
      );
      expect(printed).toContain('  Asset: 1 — 1 made for the run (Insured risk)');
    });

    it('lists what --sweep-untied would take beside it, which it took for a refused line before, and deletes nothing', async () => {
      vi.mocked(listSweep).mockResolvedValue({
        ...LISTING,
        found: [
          ...LISTING.found,
          {
            objectApiName: 'Event',
            count: 2,
            names: ['Follow-up'],
            classes: { made: 0, madeOver: 0, late: 0, untied: 2 },
          },
        ],
        untied: { objects: [{ objectApiName: 'Event', count: 2 }] },
      });
      const path = file(runSummary());

      expect(
        await run(['--remove', path, '--target', 'TGT', '--sweep-list', '--sweep-untied']),
      ).toBeUndefined();

      expect(removeRunRecords).not.toHaveBeenCalled();
      expect(sweepParts).not.toHaveBeenCalled();
      expect(printed).toContain(
        'it found 4 record(s) and would delete 4 of them, children first; per object, all it found:',
      );
      expect(printed).toContain(
        'of what it would delete, tied to nothing of the run, which --sweep-untied deletes: Event: 2',
      );
      expect(printed).not.toContain('(--sweep-untied deletes them)');
    });

    it('previews with --sweep what the sweep would take, and what fires on its objects with the run’s, deleting nothing', async () => {
      // A Flow on the assets the sweep deletes, which the removal's question
      // reads: previewed without it, an environment's destroy blocked nothing
      // and stopped part way.
      targetFlows = [
        {
          ApiName: 'Asset_Gone',
          Label: 'Asset gone',
          TriggerType: 'RecordBeforeDelete',
          RecordTriggerType: 'Delete',
          TriggerObjectOrEvent: { QualifiedApiName: 'Asset' },
          ActiveVersionId: '301000000000009AAA',
        },
      ];
      vi.mocked(removeRunRecords).mockResolvedValue({
        objects: [],
        cancelled: false,
        gone: [],
        stamps: {},
        left: noneLeft,
        preview: { objects: [], userNames: {} },
      });
      const path = file(runSummary());

      expect(
        await run([
          ...['--remove', path, '--target', 'TGT', '--preview'],
          ...['--sweep', '--sweep-untied', '--json'],
        ]),
      ).toBeUndefined();

      const answer = JSON.parse(stdout.join('')) as { refusals: string[] };
      expect(answer).toMatchObject({
        action: 'remove-preview',
        sweepListing: { found: LISTING.found },
      });
      expect(answer.refusals).toEqual([
        expect.stringContaining(
          'TGT runs automation on the records this removal deletes: Asset: flow "Asset gone" ' +
            '(before delete).',
        ),
      ]);
      // Found as the removal's own sweep finds it, and taken nothing of; what
      // it would take is told to the preview.
      const { options, parts } = sweepCall();
      expect(options).toEqual({ includeChanged: false, removalSpans: [], sweepUntied: true });
      expect(parts.ask).toHaveBeenCalledTimes(1);
      expect(parts.first).not.toHaveBeenCalled();
      expect(vi.mocked(removeRunRecords).mock.calls[0]?.[2]).toMatchObject({
        previewOnly: true,
        previewHeld: true,
        automationMade: parts.wouldTake,
      });
      expect(existsSync(removalsPath(path))).toBe(false);
    });

    it('hands the sweep it previews what the call a killed run had under way created as the run’s, none of it the automation’s', async () => {
      const contact = { LastName: 'Key', AccountId: TGT('001', 1) };
      const fields = fingerprintFields([contact]);
      const startedAt = '2026-10-01T10:00:00.000Z';
      const rows = [[CONTACTS[0], rowFingerprint(contact, fields, undefined)]];
      const lines = [
        { run: { journalId: 'j', targetOrgId: TARGET_ORG, startedAt } },
        { part: { n: 0, startedAt } },
        ['q', startedAt, 0],
        ['c', ACCOUNT, TGT('001', 1), 'Account'],
        ['x', '0.1', 'Contact', '2026-10-01T10:00:03.000Z', fields, rows],
      ];
      const kept = lines.map((line) => `${JSON.stringify(line)}\n`).join('');
      const journal = file(kept, 'killed.ndjson');
      createdByTheUser = [{ Id: TGT('003', 1), CreatedDate: CALL_SAVED, ...contact }];
      vi.mocked(removeRunRecords).mockResolvedValue({
        objects: [],
        cancelled: false,
        gone: [],
        stamps: {},
        left: noneLeft,
        preview: { objects: [], userNames: {} },
      });

      await run(['--remove', journal, '--target', 'TGT', '--preview', '--sweep', '--json']);

      const { input } = sweepCall();
      expect(input.created).toEqual([
        { objectApiName: 'Contact', ids: [TGT('003', 1)] },
        { objectApiName: 'Account', ids: [TGT('001', 1)] },
      ]);
      expect(input.remap.has(TGT('003', 1).slice(0, 15))).toBe(true);
      // The call has its answer now: nothing of it is left to look for as made beside the run.
      expect(input.calledObjects).toBeUndefined();
      expect(readFileSync(journal, 'utf8')).toBe(kept);
    });

    it('prints the listing as JSON alone on stdout under --json', async () => {
      const path = file(runSummary());

      expect(
        await run(['--remove', path, '--target', 'TGT', '--sweep-list', '--json']),
      ).toBeUndefined();

      expect(JSON.parse(stdout.join(''))).toMatchObject({
        action: 'sweep-list',
        targetOrgId: TARGET_ORG,
        listing: { found: LISTING.found },
      });
    });

    it('says the list on stderr under --json, as every other line, the warning about hand work among it', async () => {
      // Run for real on the trap org, the list said nothing on either stream
      // but its JSON, and the warning was lost.
      const path = file(runSummary());

      expect(
        await run(['--remove', path, '--target', 'TGT', '--sweep-list', '--json']),
      ).toBeUndefined();

      expect(printed).toEqual([]);
      expect(stderr).toContain('  Task: 1 — 1 made for the run (Welcome call)');
      expect(stderr).toContain(
        "a record made by hand as the run's user under the run's records within a minute of " +
          "them reads as the automation's, and one changed by hand before the run's last write " +
          'as unchanged: check the names before a --sweep',
      );
      expect(JSON.parse(stdout.join(''))).toMatchObject({ action: 'sweep-list' });
    });

    it('hands the removal the sweep, with the run’s window, records and id map, for it to make before its first delete', async () => {
      // Swept after it, a task the target's automation opened under a cloned
      // contact after the run's last write kept the contact back as a record
      // that stays. Swept before the removal read the run's records, a
      // roll-up the sweep's deletes recalculated read as a change since the run.
      const path = file(runSummary());
      vi.mocked(removeRunRecords).mockImplementation(
        removalAnswering({ ...TOOK_ALL, span: FIRST_SPAN }),
      );

      expect(await run(['--remove', path, '--target', 'TGT', '--sweep', '--json'])).toBeUndefined();

      expect(removalOptions().sweep).toEqual(expect.any(Function));
      const { input, options, parts } = sweepCall();
      // It reads and asks before the removal, and deletes at its turn in it.
      expect(vi.mocked(parts.ask).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(removeRunRecords).mock.invocationCallOrder[0],
      );
      expect(vi.mocked(removeRunRecords).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(parts.first).mock.invocationCallOrder[0],
      );
      expect(input.writtenBetween).toEqual(WRITTEN_BETWEEN);
      expect(input.created).toEqual(PLAN);
      // Every record the id map holds is out of the sweep's reach: the ones
      // the run created, linked to, wrote over, and the person contact.
      for (const source of [ACCOUNT, ...CONTACTS, HELD, WRITTEN_OVER, PERSON_CONTACT]) {
        const target = TGT(source.slice(0, 3), Number(source.slice(3, 15)));
        expect(input.remap.has(target.slice(0, 15))).toBe(true);
      }
      // No removal of the run ran before it.
      expect(options).toMatchObject({ includeChanged: false, removalSpans: [] });
      expect(stderr).toContain(
        'it found 2 record(s) and would delete 2 of them, children first; per object, all it found:',
      );
      expect(JSON.parse(stdout.join(''))).toMatchObject({
        result: {
          status: 'success',
          sweep: { status: 'success' },
          // What it listed and kept is said with what it did.
          sweepListing: { found: LISTING.found },
        },
      });
      expect(removalsOf(path)).toMatchObject({
        sweep: { deleted: 2, keptChanged: 0, refused: 0 },
        removalSpans: [FIRST_SPAN],
      });
    });

    it('asks about what the target runs as the records go once the sweep has read, before it deletes anything', async () => {
      targetTriggers = [
        {
          Name: 'ContactCleanup',
          NamespacePrefix: null,
          TableEnumOrId: 'Contact',
          EntityDefinition: { QualifiedApiName: 'Contact' },
          UsageBeforeInsert: false,
          UsageAfterInsert: false,
          UsageBeforeUpdate: false,
          UsageAfterUpdate: false,
          UsageBeforeDelete: true,
          UsageAfterDelete: false,
          UsageAfterUndelete: false,
        },
      ];

      const parts = partsAnswering(SWEPT, LISTING);
      const made: SweepParts[] = [];
      vi.mocked(sweepParts).mockImplementation((org, input, options) => {
        made.push(parts(org, input, options));
        return made[0];
      });

      expect(await run(['--remove', file(runSummary()), '--target', 'TGT', '--sweep'])).toBe(1);

      expect(made[0].ask).toHaveBeenCalledTimes(1);
      expect(made[0].first).not.toHaveBeenCalled();
      expect(removeRunRecords).not.toHaveBeenCalled();
      // Said in that order: the run's plan, what the sweep found, what fires.
      const said = printed.join('\n');
      expect(said.indexOf('a removal deletes the')).toBeLessThan(said.indexOf('a sweep looks in'));
      expect(said.indexOf('a sweep looks in')).toBeLessThan(said.indexOf('removal automation:'));
    });

    it('removes none of the run’s records once a Ctrl-C stopped the sweep', async () => {
      const once = vi.spyOn(process, 'once');
      vi.mocked(sweepParts).mockImplementation((org, input, options) => {
        const parts = partsAnswering({ ...SWEPT, status: 'cancelled', objects: [] })(
          org,
          input,
          options,
        );
        return {
          ...parts,
          first: vi.fn(async () => {
            const interrupt = once.mock.calls.find(([event]) => event === 'SIGINT')?.[1];
            (interrupt as () => void)();
            return false;
          }),
        };
      });
      const path = file(runSummary());

      expect(await run(['--remove', path, '--target', 'TGT', '--sweep', '--json'])).toBe(3);

      // The removal was handed the stop, which came during its sweep.
      expect(removalOptions().signal?.aborted).toBe(true);
      expect(JSON.parse(stdout.join(''))).toMatchObject({
        result: { status: 'cancelled', objects: [], sweep: { status: 'cancelled' } },
      });
    });

    it('takes no lease, and removes nothing, once a Ctrl-C came as the sweep read', async () => {
      const acquire = vi.fn();
      const automation = {
        objectsRead: ['Contact', 'Account'],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 0,
      };
      const muted: MutedAutomation = {
        state: 'muted',
        assigned: ['PS_Bypass'],
        held: [],
        permissions: ['Bypass'],
        silenced: [],
        stillRan: [],
      };
      vi.mocked(muteForRun).mockResolvedValue({
        automation,
        muted,
        prepared: {
          plan: { assign: [], silenced: [], stillRuns: [] },
          automation,
          planned: muted,
          acquire,
        },
      });
      vi.mocked(sweepParts).mockImplementation((org, input, options) => ({
        ...partsAnswering({ ...SWEPT, status: 'cancelled', objects: [] })(org, input, options),
        ask: vi.fn(async () => {
          process.emit('SIGINT');
        }),
      }));
      vi.mocked(removeRunRecords).mockImplementation(
        removalAnswering({ ...TOOK_ALL, objects: [], cancelled: true }),
      );

      await run([
        '--remove',
        file(runSummary()),
        '--target',
        'TGT',
        '--sweep',
        '--mute-automation',
        '--json',
      ]);

      expect(acquire).not.toHaveBeenCalled();
      expect(removalOptions().signal?.aborted).toBe(true);
    });

    describe('that takes nothing, so asks nothing', () => {
      /** What it read: a task made late, one tied to nothing. */
      const KEPT: ForgeSweepListing = {
        window: LISTING.window,
        looked: ['Contact', 'Task'],
        found: [
          {
            objectApiName: 'Task',
            count: 2,
            names: ['Late call', 'Loose call'],
            classes: { made: 0, madeOver: 0, late: 1, untied: 1 },
          },
        ],
        unread: [],
        handWork: [],
        late: [{ objectApiName: 'Task', count: 1 }],
        untied: { objects: [{ objectApiName: 'Task', count: 1 }] },
      };
      const NOTHING: ForgeSweepResult = {
        status: 'success',
        objects: [],
        unread: [],
        handWork: [],
      };

      beforeEach(() => {
        vi.mocked(sweepParts).mockImplementation(partsAnswering(NOTHING, KEPT, [], true));
        vi.mocked(removeRunRecords).mockImplementation(removalAnswering(TOOK_ALL));
      });

      it('says what it kept and why, before the removal deletes', async () => {
        expect(
          await run(['--remove', file(runSummary()), '--target', 'TGT', '--sweep']),
        ).toBeUndefined();

        expect(printed).toContain(
          'it found 2 record(s) and would delete none of them; per object, all it found:',
        );
        const said = printed.join('\n');
        expect(said).toContain('kept, made late');
        expect(said).toContain('(--sweep-untied deletes them)');
      });

      it('gives it under --json with what the sweep did', async () => {
        expect(
          await run(['--remove', file(runSummary()), '--target', 'TGT', '--sweep', '--json']),
        ).toBeUndefined();

        expect(JSON.parse(stdout.join('')).result.sweepListing).toEqual(KEPT);
      });

      it('says it of a sweep that goes alone too, nothing of the run left', async () => {
        const path = file(runSummary());
        file(
          {
            tool: 'sandforge-clone',
            version: 1,
            run: runKey(PLAN),
            removalStamps: {},
            removalSpans: [FIRST_SPAN],
            removalLeft: [],
          },
          'clone-summary.removals.json',
        );

        expect(await run(['--remove', path, '--target', 'TGT', '--sweep'])).toBeUndefined();

        expect(printed.join('\n')).toContain('kept, made late');
      });

      it('says nothing of a sweep refused, whose result says why', async () => {
        vi.mocked(sweepParts).mockImplementation(
          partsAnswering(
            { status: 'refused', refusal: 'No window.', objects: [], unread: [], handWork: [] },
            { ...KEPT, found: [], refusal: 'No window.' },
            [],
            true,
          ),
        );

        expect(await run(['--remove', file(runSummary()), '--target', 'TGT', '--sweep'])).toBe(3);

        expect(printed.join('\n')).not.toContain('a sweep looks in');
        expect(printed).toContain('  No window.');
      });
    });

    it('sweeps nothing unasked', async () => {
      const path = file(runSummary());

      expect(await run(['--remove', path, '--target', 'TGT'])).toBeUndefined();

      expect(sweepParts).not.toHaveBeenCalled();
      expect(listSweep).not.toHaveBeenCalled();
    });

    it('runs alone once earlier removals took every record of the run', async () => {
      const path = file(runSummary());
      file(
        {
          tool: 'sandforge-clone',
          version: 1,
          run: runKey(PLAN),
          removalStamps: {},
          removalSpans: [FIRST_SPAN],
          removalLeft: [],
        },
        'clone-summary.removals.json',
      );

      expect(await run(['--remove', path, '--target', 'TGT', '--sweep'])).toBeUndefined();

      expect(removeRunRecords).not.toHaveBeenCalled();
      expect(sweepCall().options.removalSpans).toEqual([FIRST_SPAN]);
      expect(printed).toContain('sweep: SUCCESS');
      expect(printed).toContain('  Task: 1 deleted of 1');
      expect(printed.join('\n')).not.toContain('removal: ');
      expect(removalsOf(path)).toMatchObject({ removalLeft: [], sweep: { deleted: 2 } });
    });

    it('refuses a production org before the sweep reads anything', async () => {
      organization = { Id: TARGET_ORG, IsSandbox: false };
      const path = file(runSummary());
      file(
        {
          tool: 'sandforge-clone',
          version: 1,
          run: runKey(PLAN),
          removalStamps: {},
          removalSpans: [],
          removalLeft: [],
        },
        'clone-summary.removals.json',
      );

      expect(await run(['--remove', path, '--target', 'TGT', '--sweep'])).toBe(1);

      expect(sweepParts).not.toHaveBeenCalled();
    });

    describe('told what ties a record to the run', () => {
      /** The user the run wrote as, kept in its summary. */
      const RUN_USER = '005000000000007AAA';
      /** A task an earlier sweep found made for the run, its tie since cleared. */
      const MADE_TASK = '00T000000000901AAA';
      /** What the run's mute kept quiet, and what still ran. */
      const MUTED: Pick<MutedAutomation, 'silenced' | 'stillRan'> = {
        silenced: [
          { objectApiName: 'Contact', kind: 'flow', name: 'Welcome task', permission: 'Bypass' },
        ],
        stillRan: [
          { objectApiName: 'Contact', kind: 'trigger', name: 'ContactTrigger', why: 'noBypass' },
        ],
      };

      /** Another clone of this machine into the same org, a few seconds after the run. */
      async function anotherCloneBeside(): Promise<string> {
        const journals = nodeRunJournal(join(dir, 'journal'));
        await journals.begin('beside', TARGET_ORG, new Date('2026-10-01T10:00:20.000Z'));
        const store = journals.open('beside');
        store.beginPart(new Date('2026-10-01T10:00:20.000Z'));
        store.setMapping('created', SRC('003', 50), TGT('003', 50), 'Contact');
        store.close();
        await journals.stop('beside', 'success', 'beside#0');
        return TGT('003', 50);
      }

      it('hands the sweep the other runs of this machine in its window, its mute, its first removal, what earlier sweeps found made, and the user it wrote as', async () => {
        const besides = await anotherCloneBeside();
        const path = file(
          runSummary({ mutedAutomation: { state: 'muted', ...MUTED } }, { runUserId: RUN_USER }),
        );
        file(
          {
            tool: 'sandforge-clone',
            version: 1,
            run: runKey(PLAN),
            removalStamps: {},
            removalSpans: [SECOND_SPAN, FIRST_SPAN],
            made: [MADE_TASK],
          },
          'clone-summary.removals.json',
        );

        expect(
          await run(['--remove', path, '--target', 'TGT', '--sweep', '--json']),
        ).toBeUndefined();

        const { input } = sweepCall();
        expect(input.runUserId).toBe(RUN_USER);
        expect(input.ties).toEqual({
          otherRuns: [{ ids: [besides] }],
          muted: MUTED,
          removalBegan: FIRST_SPAN.first,
          madeEarlier: [MADE_TASK],
          // What --upsert wrote over: what automation made under it is the run's too.
          writtenOver: [{ objectApiName: 'Contact', ids: [TGT('003', 3)] }],
        });
        // The sweep's counts go five to a composite.
        const [sweptOrg] = vi.mocked(sweepParts).mock.calls[0];
        expect(sweptOrg.counts).toEqual(expect.any(Function));
        expect(removalOptions().runUserId).toBe(RUN_USER);
      });

      it('lists what a sweep would take told the same ties', async () => {
        const besides = await anotherCloneBeside();
        const path = file(runSummary({}, { runUserId: RUN_USER }));

        expect(await run(['--remove', path, '--target', 'TGT', '--sweep-list'])).toBeUndefined();

        const [sweptOrg, input] = vi.mocked(listSweep).mock.calls[0];
        expect(input.ties?.otherRuns).toEqual([{ ids: [besides] }]);
        expect(input.runUserId).toBe(RUN_USER);
        expect(sweptOrg.counts).toEqual(expect.any(Function));
      });

      it('hands the removal the sweep in its three parts: the first before its first delete, what it takes, the last once the run’s records are gone', async () => {
        const path = file(runSummary());

        expect(
          await run(['--remove', path, '--target', 'TGT', '--sweep', '--json']),
        ).toBeUndefined();

        const { parts } = sweepCall();
        const options = removalOptions();
        // What the sweep takes holds none of the run's records back: the same set, filled by its first part.
        expect(options.automationMade).toBe(parts.automationMade);
        expect(parts.first).toHaveBeenCalledTimes(1);
        expect(parts.afterRemoval).toHaveBeenCalledTimes(1);
        expect(vi.mocked(parts.first).mock.invocationCallOrder[0]).toBeLessThan(
          vi.mocked(parts.afterRemoval).mock.invocationCallOrder[0],
        );
      });

      it('takes what the sweep lists as late, or tied to nothing, only when asked', async () => {
        const path = file(runSummary());

        expect(
          await run(['--remove', path, '--target', 'TGT', '--sweep', '--json']),
        ).toBeUndefined();
        expect(sweepCall().options).not.toHaveProperty('sweepLate');
        expect(sweepCall().options).not.toHaveProperty('sweepUntied');

        vi.mocked(sweepParts).mockClear();
        vi.mocked(removeRunRecords).mockClear();
        stdout = [];
        expect(
          await run([
            '--remove',
            path,
            '--target',
            'TGT',
            '--sweep',
            '--sweep-late',
            '--sweep-untied',
            '--json',
          ]),
        ).toBeUndefined();
        expect(sweepCall().options).toMatchObject({ sweepLate: true, sweepUntied: true });
      });

      it('keeps what the sweep found made beside the summary, and tells the next removal’s sweep', async () => {
        const path = file(runSummary());
        vi.mocked(sweepParts).mockImplementation(partsAnswering(SWEPT, LISTING, [MADE_TASK]));
        // The first removal takes the contacts, and leaves the account.
        vi.mocked(removeRunRecords).mockImplementation(
          removalAnswering({ ...STOPPED_AFTER_CONTACTS, cancelled: false }),
        );

        await run(['--remove', path, '--target', 'TGT', '--sweep', '--json']);

        expect(removalsOf(path)).toMatchObject({ made: [MADE_TASK] });

        vi.mocked(sweepParts).mockClear();
        vi.mocked(removeRunRecords).mockClear();
        vi.mocked(sweepParts).mockImplementation(partsAnswering(SWEPT, LISTING));
        vi.mocked(removeRunRecords).mockImplementation(removalAnswering(TOOK_ALL));
        stdout = [];

        expect(
          await run(['--remove', path, '--target', 'TGT', '--sweep', '--json']),
        ).toBeUndefined();

        expect(sweepCall().input.ties?.madeEarlier).toEqual([MADE_TASK]);
        // Still kept: a third removal's sweep may find them again.
        expect(removalsOf(path)).toMatchObject({ made: [MADE_TASK] });
      });

      it('keeps what the sweep found made late beside the summary, and tells the next removal’s sweep, which takes it with --sweep-late', async () => {
        const LATE_TASK = '00T000000000902AAA';
        const path = file(runSummary());
        vi.mocked(sweepParts).mockImplementation((sweptOrg, input, options) => ({
          ...partsAnswering(SWEPT, LISTING)(sweptOrg, input, options),
          late: new Set([LATE_TASK]),
        }));
        vi.mocked(removeRunRecords).mockImplementation(removalAnswering(TOOK_ALL));

        await run(['--remove', path, '--target', 'TGT', '--sweep', '--json']);

        expect(removalsOf(path)).toMatchObject({ late: [LATE_TASK] });
        expect(removalsOf(path)).not.toHaveProperty('made');

        vi.mocked(sweepParts).mockClear();
        vi.mocked(sweepParts).mockImplementation(partsAnswering(SWEPT, LISTING));
        stdout = [];

        expect(
          await run(['--remove', path, '--target', 'TGT', '--sweep', '--sweep-late', '--json']),
        ).toBeUndefined();

        expect(sweepCall().input.ties?.lateEarlier).toEqual([LATE_TASK]);
        expect(sweepCall().options).toMatchObject({ sweepLate: true });
        expect(removalsOf(path)).toMatchObject({ late: [LATE_TASK] });
      });

      it('names, after a removal that left records of the run, what the automation likely made that kept them, and that --sweep takes it', async () => {
        const path = file(runSummary());
        vi.mocked(removeRunRecords).mockImplementation(
          removalAnswering({
            ...TOOK_ALL,
            objects: [
              objectResult('Contact', 2),
              objectResult('Account', 1, {
                deleted: 0,
                keptDependents: 1,
                heldBy: ['Task'],
                heldByAutomation: 1,
                automationHolders: ['Task'],
              }),
            ],
          }),
        );

        expect(await run(['--remove', path, '--target', 'TGT'])).toBe(3);

        // With what that sweep takes that may not be the run's, as
        // --sweep-list warns: said by --sweep-list alone, a contact role made
        // by hand went unwarned by the removal that offered the sweep.
        expect(printed).toContain(
          "1 record(s) of the run kept for records created under them during the run, as its user, likely by the target's automation (Task): --sweep deletes them first (--sweep-list shows them); a record made by hand as the run's user under the run's records within a minute of them reads as the automation's, and one changed by hand before the run's last write as unchanged: check the names before a --sweep",
        );
      });

      it('offers no --sweep after a removal of a run the target never dated, whose sweep is refused', async () => {
        // A sweep of a run whose window cannot be told is refused ("cannot
        // tell the window the run wrote in"): told "--sweep takes them
        // first", the reader ran a removal that took nothing more.
        const path = file(runSummary({}, { writtenBetween: undefined }));
        vi.mocked(removeRunRecords).mockImplementation(
          removalAnswering({
            ...TOOK_ALL,
            objects: [
              objectResult('Contact', 2),
              objectResult('Account', 1, {
                deleted: 0,
                keptDependents: 1,
                heldBy: ['OpportunityContactRole'],
                heldByAutomation: 1,
                automationHolders: ['OpportunityContactRole'],
              }),
            ],
          }),
        );

        expect(await run(['--remove', path, '--target', 'TGT'])).toBe(3);

        const said = printed.find((line) => line.startsWith('1 record(s) of the run kept'));
        expect(said).toContain(
          'a sweep cannot delete them, as it cannot tell the window the run wrote in now',
        );
        expect(said).not.toContain('--sweep');
      });

      it('offers --sweep after a removal by its journal while the target still dates the run, and none once the records that dated it are gone', async () => {
        // Live, the removal of a run's journal said "--sweep takes them first";
        // --sweep-list of the same journal then answered "cannot tell the
        // window the run wrote in": the records its journal dated it by had
        // gone with that removal.
        const journal = file(
          [
            {
              run: {
                journalId: 'j',
                targetOrgId: TARGET_ORG,
                startedAt: '2026-10-01T10:00:00.000Z',
              },
            },
            { part: { n: 0, startedAt: '2026-10-01T10:00:00.000Z' } },
            ['c', ACCOUNT, TGT('001', 1), 'Account'],
            ['c', CONTACTS[0], TGT('003', 1), 'Contact'],
          ]
            .map((line) => JSON.stringify(line))
            .join('\n') + '\n',
          'journal.ndjson',
        );
        let gone = false;
        // The target's own query, the dates of the records the journal names
        // answered while they are there.
        const query = vi.mocked(targetConn.query);
        const base = query.getMockImplementation();
        query.mockImplementation(((soql: string) =>
          !gone && /^SELECT CreatedDate FROM \w+ WHERE Id = /.test(soql)
            ? Promise.resolve(page([{ CreatedDate: '2026-10-01T10:00:01.000Z' }]))
            : base!(soql)) as never);
        const kept = () =>
          removalAnswering({
            ...TOOK_ALL,
            objects: [
              objectResult('Contact', 1),
              objectResult('Account', 1, {
                deleted: 0,
                keptDependents: 1,
                heldBy: ['OpportunityContactRole'],
                heldByAutomation: 1,
                automationHolders: ['OpportunityContactRole'],
              }),
            ],
          });
        const heldLine = () =>
          printed.find((line) => line.startsWith('1 record(s) of the run kept'));
        try {
          vi.mocked(removeRunRecords).mockImplementation(kept());
          expect(await run(['--remove', journal, '--target', 'TGT'])).toBe(3);
          expect(heldLine()).toContain(': --sweep deletes them first (--sweep-list shows them)');

          printed.length = 0;
          const taking = kept();
          vi.mocked(removeRunRecords).mockImplementation(async (...args) => {
            const outcome = await taking(...args);
            gone = true;
            return outcome;
          });
          expect(await run(['--remove', journal, '--target', 'TGT'])).toBe(3);
          expect(heldLine()).toContain('a sweep cannot delete them');
          expect(heldLine()).not.toContain('--sweep');
        } finally {
          query.mockImplementation(base!);
        }
      });

      it('holds the mute’s lease from the sweep’s first delete to its last part, then gives it back', async () => {
        // What the removal did, in order: the lease, each part's deletes, the release.
        const events: WritePathStep[] = [];
        const said: string[] = [];
        const muted: MutedAutomation = {
          state: 'muted',
          assigned: ['PS_Bypass'],
          held: [],
          permissions: ['Bypass'],
          silenced: [],
          stillRan: [],
        };
        vi.mocked(muteForRun).mockResolvedValue({
          automation: {
            objectsRead: ['Contact', 'Account'],
            objects: [],
            unread: [],
            conditionsNotRead: 0,
            conditionsBound: 25,
            requests: 0,
          },
          muted,
          prepared: {
            plan: { assign: [], silenced: [], stillRuns: [] },
            automation: {
              objectsRead: ['Contact', 'Account'],
              objects: [],
              unread: [],
              conditionsNotRead: 0,
              conditionsBound: 25,
              requests: 0,
            },
            planned: muted,
            acquire: async () => {
              events.push('leaseAcquire');
              said.push('lease');
              return {
                outcome: muted,
                release: async () => {
                  events.push('leaseRelease');
                  said.push('release');
                  return { ...muted, released: true };
                },
              };
            },
          },
        });
        vi.mocked(sweepParts).mockImplementation((org, input, options) => ({
          ...partsAnswering(SWEPT, LISTING)(org, input, options),
          ask: vi.fn(async () => {
            events.push('question');
            said.push('sweep asks');
          }),
          first: vi.fn(async () => {
            events.push('write');
            said.push('sweep before');
            return true;
          }),
          afterRemoval: vi.fn(async () => {
            events.push('write');
            said.push('sweep after');
            return true;
          }),
        }));
        // As the removal goes: what goes before its first write once its
        // questions are answered, then the sweep, the run's records, the rest.
        vi.mocked(removeRunRecords).mockImplementation(async (_org, _plan, options) => {
          await options.beforeFirstWrite?.();
          await options.sweep?.();
          events.push('write');
          said.push('the run’s records');
          await options.afterRemoval?.();
          return TOOK_ALL;
        });
        const path = file(runSummary());

        expect(
          await run([
            '--remove',
            path,
            '--target',
            'TGT',
            '--sweep',
            '--mute-automation',
            '--json',
          ]),
        ).toBeUndefined();

        expect(said).toEqual([
          'sweep asks',
          'lease',
          'sweep before',
          'the run’s records',
          'sweep after',
          'release',
        ]);
        expect(writePathOrderDefects(events)).toEqual([]);
      });
    });

    it('exits 3 and says partial when --sweep-untied was refused, where it ended 0 and a success', async () => {
      const sweep = refusedUntiedSweep({
        sweepParts: (
          await vi.importActual<typeof import('../src/modules/forge/ForgeRunSweep.js')>(
            '../src/modules/forge/ForgeRunSweep.js',
          )
        ).sweepParts,
        removalOrg: (
          await vi.importActual<typeof import('../src/modules/forge/ForgeRunRemoval.js')>(
            '../src/modules/forge/ForgeRunRemoval.js',
          )
        ).removalOrg,
      });
      vi.mocked(sweepParts).mockImplementation(sweep.parts);
      const path = file(runSummary());

      expect(
        await run(['--remove', path, '--target', 'TGT', '--sweep', '--sweep-untied', '--json']),
      ).toBe(3);

      expect(JSON.parse(stdout.join(''))).toMatchObject({
        result: {
          status: 'partial',
          sweep: {
            status: 'partial',
            left: [expect.objectContaining({ class: 'untied', refusal: expect.any(String) })],
          },
        },
      });
      expect(sweep.org.ids('Task')).toEqual([REFUSED_UNTIED_LOOSE]);
    });

    it('exits 3 when the sweep is refused, and records it in the audit trail', async () => {
      const path = file(runSummary());
      const auditPath = join(dir, 'audit.json');
      vi.mocked(sweepParts).mockImplementation(
        partsAnswering({
          status: 'refused',
          refusal: 'hand work, likely',
          objects: [],
          unread: [],
          handWork: [{ objectApiName: 'Opportunity', count: 1 }],
        }),
      );

      expect(
        await run(['--remove', path, '--target', 'TGT', '--sweep', '--audit', auditPath]),
      ).toBe(3);

      expect(printed).toContain('sweep: REFUSED');
      expect(printed.join('\n')).toContain('Opportunity: 1 (left)');
      const kept = JSON.parse(readFileSync(auditPath, 'utf8')) as Record<string, { value: string }>;
      const entries = JSON.parse(kept['audit:trail'].value) as Array<Record<string, unknown>>;
      expect(entries.find((entry) => String(entry.operationId).endsWith('-sweep'))).toMatchObject({
        action: 'cleanup_delete',
        outcome: 'stopped',
        details: { sweep: true, handWork: 1, code: 'SWEEP_REFUSED' },
      });
    });
  });
});

describe('sandforge-clone removals file', () => {
  it('sits beside the summary under a name of its own, never the summary itself', () => {
    expect(removalsPath('ci/clone-summary.json')).toBe('ci/clone-summary.removals.json');
    expect(removalsPath('RUN.JSON')).toBe('RUN.removals.json');
    expect(removalsPath('clone-summary')).toBe('clone-summary.removals.json');
  });

  it("reads the earlier removals of the summary's run, none without a file, and nothing of another run's", () => {
    const run = runKey(PLAN);
    const kept = (of: string) =>
      JSON.stringify({
        tool: 'sandforge-clone',
        version: 1,
        run: of,
        removalStamps: FIRST_STAMPS,
        removalSpans: [FIRST_SPAN],
      });

    expect(readEarlierRemovals(undefined, run)).toEqual({});
    // Written before removals kept what they left: read all the same.
    expect(readEarlierRemovals(kept(run), run)).toEqual({
      earlier: { removalStamps: FIRST_STAMPS, removalSpans: [FIRST_SPAN] },
    });
    const withLeft = JSON.stringify({ ...JSON.parse(kept(run)), removalLeft: [TGT('001', 1)] });
    expect(readEarlierRemovals(withLeft, run)).toEqual({
      earlier: {
        removalStamps: FIRST_STAMPS,
        removalSpans: [FIRST_SPAN],
        removalLeft: [TGT('001', 1)],
      },
    });
    expect(readEarlierRemovals(kept('another run'), run)).toEqual({ otherRun: true });
    // A clone's summary saved under that name.
    const refused = readEarlierRemovals('{"tool":"sandforge-clone","dryRun":false}', run);
    expect('refusal' in refused ? refused.refusal : '').toContain('is not overwritten');
  });

  it('names a run by the records it created, whatever their order or the length of their ids', () => {
    const reordered = [
      { objectApiName: 'Account', ids: [TGT('001', 1)] },
      { objectApiName: 'Contact', ids: [TGT('003', 1), TGT('003', 2).slice(0, 15)] },
    ];

    expect(runKey(reordered)).toBe(runKey(PLAN));
    expect(runKey([{ objectApiName: 'Account', ids: [TGT('001', 1)] }])).not.toBe(runKey(PLAN));
  });

  it('adds nothing for a removal that stamped nothing, took nothing and did not say when it ran', () => {
    expect(removalsAfter(runKey(PLAN), undefined, { stamps: {} })).toBeUndefined();
    expect(removalsAfter(runKey(PLAN), undefined, { stamps: {}, gone: [] }, PLAN)).toBeUndefined();
  });

  it('keeps the records of the run a removal set out to take less those it took, and carries them when it took none', () => {
    const after = removalsAfter(
      runKey(PLAN),
      undefined,
      { stamps: {}, gone: [TGT('003', 2)] },
      PLAN,
    );

    expect(after?.removalLeft).toEqual([TGT('003', 1), TGT('001', 1)]);
    // A later removal that took nothing keeps what the earlier left.
    expect(
      removalsAfter(
        runKey(PLAN),
        { removalStamps: {}, removalSpans: [], removalLeft: [TGT('001', 1)] },
        { stamps: {}, span: SECOND_SPAN, gone: [] },
        [{ objectApiName: 'Account', ids: [TGT('001', 1)] }],
      )?.removalLeft,
    ).toEqual([TGT('001', 1)]);
  });

  it('keeps no more what the sweep said gone, made for the run or made late, kept before or found now', () => {
    const task = (n: number): string => TGT('00T', n);
    const after = removalsAfter(
      'run',
      { removalStamps: {}, removalSpans: [], made: [task(1), task(2)], late: [task(5)] },
      { stamps: {} },
      [],
      undefined,
      [task(3)],
      [task(6)],
      [task(2), task(5), task(6)],
    );

    expect(after?.made).toEqual([task(1), task(3)]);
    expect(after).not.toHaveProperty('late');
  });

  it("adds a removal's stamps over the earlier ones for a record both stamped, and its span after theirs", () => {
    const later = { [TGT('001', 1)]: '2026-10-01T12:00:07.000+0000' };

    expect(
      removalsAfter(
        'run',
        {
          removalStamps: { ...FIRST_STAMPS, [TGT('003', 1)]: '2026-10-01T11:00:03.000+0000' },
          removalSpans: [FIRST_SPAN],
        },
        { stamps: later, span: SECOND_SPAN },
      ),
    ).toEqual({
      tool: 'sandforge-clone',
      version: 1,
      run: 'run',
      removalStamps: { ...later, [TGT('003', 1)]: '2026-10-01T11:00:03.000+0000' },
      removalSpans: [FIRST_SPAN, SECOND_SPAN],
    });
  });
});

describe('sandforge-clone removal lines', () => {
  it('names what kept the records held for those that stay, and the objects that went unchecked', () => {
    expect(
      removalLines('partial', [
        objectResult('Opportunity', 1),
        objectResult('Account', 2, {
          deleted: 0,
          alreadyGone: 1,
          keptDependents: 1,
          heldBy: ['Case'],
          unchecked: ['ActionableListMember'],
        }),
      ]),
    ).toEqual([
      'removal: PARTIAL',
      '  Opportunity: 1 deleted of 1',
      '  Account: 1 already gone, 1 kept for records that stay (Case) of 2',
      'not checked, deleted with their parent: ActionableListMember',
    ]);
  });

  it('says why a record the org alone may have dated anew stays, and what takes it, apart from those changed', () => {
    expect(
      removalLines('partial', [
        objectResult('Order', 3, { deleted: 0, keptChanged: 3, keptRedated: 1 }),
      ]),
    ).toEqual([
      'removal: PARTIAL',
      '  Order: 2 kept, changed since the run, 1 kept, dated anew since the run of 3',
      '      the org dated it anew as the user the run wrote as, as a call or an automation that ' +
        'ends late does: whether someone changed it too cannot be told, and --include-changed deletes it',
    ]);
  });

  it('says what went from under the records it kept, as the run wrote it', () => {
    const items = { count: 2, objects: ['OrderItem'] };
    expect(
      removalLines('partial', [
        objectResult('OrderItem', 2),
        objectResult('Order', 1, { deleted: 0, keptChanged: 1, takenUnderKept: items }),
        objectResult('Account', 2, {
          deleted: 0,
          keptChanged: 2,
          takenUnderKept: { count: 3, objects: ['Contact', 'Task'] },
        }),
      ]),
    ).toEqual([
      'removal: PARTIAL',
      '  OrderItem: 2 deleted of 2',
      '  Order: 1 kept, changed since the run of 1',
      '      what the run wrote under it was deleted all the same: 2 record(s) (OrderItem)',
      '  Account: 2 kept, changed since the run of 2',
      '      what the run wrote under them was deleted all the same: 3 record(s) (Contact, Task)',
    ]);
  });

  it('says a record the removal could not see is not visible, never that it went', () => {
    expect(
      removalLines('partial', [objectResult('Contact', 3, { deleted: 2, notVisible: 1 })]),
    ).toEqual([
      'removal: PARTIAL',
      '  Contact: 2 deleted, 1 not visible to this user (neither found nor in the recycle bin) of 3',
    ]);
  });

  it('names, for a removal stopped part way, what it never reached, an object it never got to too', () => {
    expect(
      removalLines('cancelled', [
        objectResult('Contact', 5, { deleted: 3, notReached: 2 }),
        objectResult('Account', 1, { deleted: 0, notReached: 1 }),
      ]),
    ).toEqual([
      'removal: CANCELLED',
      '  Contact: 3 deleted, 2 not reached of 5',
      '  Account: 1 not reached of 1',
    ]);
  });

  it('says what a removal including changes took along that the run never wrote', () => {
    expect(
      removalLines('success', [
        objectResult('Contact', 4),
        objectResult('Account', 2, { tookAlong: { count: 1, objects: ['Contact'] } }),
      ]),
    ).toEqual([
      'removal: SUCCESS',
      '  Contact: 4 deleted of 4',
      '  Account: 2 deleted of 2',
      "      also deleted 1 record(s) that were not the run's, added or changed since it: Contact",
    ]);
  });

  it('says the duplicate record sets the target’s rules made of the run’s records as theirs, not as copied lines', () => {
    expect(
      removalLines('success', [
        objectResult('DuplicateRecordSet', 2, { platformCopies: 2 }),
        objectResult('QuoteLineItem', 4, { platformCopies: 2 }),
      ]),
    ).toEqual([
      'removal: SUCCESS',
      "  DuplicateRecordSet: 2 deleted of 2 (2 the target's duplicate rules made of the run's records)",
      '  QuoteLineItem: 4 deleted of 4 (2 the run wrote, and 2 the platform copied between the ' +
        'quote the run synced and its opportunity)',
    ]);
  });

  it('says what a removal took along that came with the run’s records without the run writing it', () => {
    // Live (GC15 C1), the contact role the platform made with an opportunity
    // of the run went with the run's contact, and no line named it.
    expect(
      removalLines('success', [
        objectResult('Contact', 1, {
          cameAlong: { count: 1, objects: ['OpportunityContactRole'] },
        }),
      ]),
    ).toEqual([
      'removal: SUCCESS',
      '  Contact: 1 deleted of 1',
      '      also deleted 1 record(s) the run did not write that came with its records, made as ' +
        'it wrote: OpportunityContactRole',
    ]);
  });
});

describe('sandforge-clone removal of a run a call may have written to', () => {
  it('says the records a call of the run may have written, which the removal cannot reach', () => {
    expect(removalLines('success', [objectResult('Opportunity', 1)], 2)).toEqual([
      'removal: SUCCESS',
      '  Opportunity: 1 deleted of 1',
      'not reachable: 2 record(s) a call of the run may have written before its answer was lost ' +
        'may be in the org, under ids the run never learned; --sweep-list names, by Id and name, ' +
        "what the run's user created on those objects then and nothing ties to the run: delete in " +
        "the org those that are the run's",
    ]);
  });

  it('reads the summary of such a run', () => {
    const read = parseRunSummary(
      JSON.stringify(
        runSummary(
          {},
          { mayHaveBeenWritten: [{ objectApiName: 'Contact', sourceIds: [CONTACTS[0]] }] },
        ),
      ),
    );

    if (!('summary' in read)) throw new Error(read.refusal);
    expect(read.summary.result.mayHaveBeenWritten).toEqual([
      { objectApiName: 'Contact', sourceIds: [CONTACTS[0]] },
    ]);
  });
});

describe('sandforge-clone production guard', () => {
  const answering = (records: unknown[]) =>
    ({
      query: async () => ({ totalSize: records.length, done: true, records }),
    }) as unknown as Connection;

  it('reads an org that does not say it is a sandbox as a production org', async () => {
    expect(await typeOrg(answering([{ Id: TARGET_ORG, IsSandbox: true }]))).toEqual({
      id: TARGET_ORG,
      sandbox: true,
    });
    expect(await typeOrg(answering([{ Id: TARGET_ORG }]))).toEqual({
      id: TARGET_ORG,
      sandbox: false,
    });
    await expect(typeOrg(answering([]))).rejects.toThrow('gave no Organization record');
  });

  it('reads the edition of an org that is not a sandbox, and none when its answer says none', async () => {
    const asked: string[] = [];
    const conn = {
      query: async (soql: string) => {
        asked.push(soql);
        return soql.includes('OrganizationType')
          ? { totalSize: 1, done: true, records: [{ OrganizationType: 'Developer Edition' }] }
          : { totalSize: 1, done: true, records: [{ Id: TARGET_ORG, IsSandbox: false }] };
      },
    } as unknown as Connection;

    expect(await typeOrg(conn)).toEqual({
      id: TARGET_ORG,
      sandbox: false,
      edition: 'Developer Edition',
    });
    expect(asked).toEqual([
      'SELECT Id, IsSandbox FROM Organization LIMIT 1',
      'SELECT OrganizationType FROM Organization LIMIT 1',
    ]);
    const refusing = {
      query: async (soql: string) => {
        if (soql.includes('OrganizationType')) throw new Error('INVALID_FIELD');
        return { totalSize: 1, done: true, records: [{ Id: TARGET_ORG, IsSandbox: false }] };
      },
    } as unknown as Connection;
    expect(await typeOrg(refusing)).toEqual({ id: TARGET_ORG, sandbox: false });
  });

  it('refuses a production org for a clone and a removal, and lets a sandbox through', () => {
    const production = { id: TARGET_ORG, sandbox: false };

    expect(productionRefusal('TGT', { id: TARGET_ORG, sandbox: true }, 'clone')).toBeUndefined();
    expect(productionRefusal('TGT', production, 'clone')).toContain('Nothing was written');
    expect(productionRefusal('TGT', production, 'remove')).toContain('Nothing was deleted');
  });

  it('lets a Developer Edition org through, and still refuses an Enterprise Edition one', () => {
    // A Trailhead playground says IsSandbox false, and is a Developer Edition org.
    const developer = { id: TARGET_ORG, sandbox: false, edition: 'Developer Edition' };
    const enterprise = { id: TARGET_ORG, sandbox: false, edition: 'Enterprise Edition' };

    expect(productionRefusal('TGT', developer, 'clone')).toBeUndefined();
    expect(productionRefusal('TGT', developer, 'remove')).toBeUndefined();
    expect(productionRefusal('TGT', enterprise, 'clone')).toBe(
      'TGT is a production org (its Organization record says IsSandbox false, edition ' +
        'Enterprise Edition): sandforge clone writes to sandboxes and Developer Edition orgs ' +
        'only. Nothing was written; --dry-run, which only reads, runs against it.',
    );
  });
});
