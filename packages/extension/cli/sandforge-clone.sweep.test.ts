import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type {
  AuditAction,
  ForgeSweepListing,
  ForgeSweepResult,
  ForgeUndoObjectResult,
} from '@sandforge/shared';

import { noteRunBegun, noteRunWritten } from '../src/modules/audit/auditTrail.js';
import { appendDiskAuditEntry } from '../src/modules/audit/diskAuditTrail.js';
import { auditTrailFileOf } from '../src/modules/audit/diskAuditTrail.js';
import { notesFileOf, storageWrittenDirIn } from '../src/modules/forge/storageWritten.js';
import { nodeRunJournal } from '../src/modules/forge/ForgeRunJournal.js';
import { noteRunsAs } from '../src/modules/forge/storageWritten.js';
import { compositeOrg } from '../src/test/compositeOrg.js';
import { parseRemoveArgs as syncRemoveArgs } from './sandforge-sync.js';
import { parseRemoveArgs as seedRemoveArgs } from './sandforge-seed.js';
import { parseArgs as frozenArgs } from './sandforge-frozen.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';
import {
  automationHeldLines,
  clonePreviewLines,
  commandSweepTies,
  otherRunsOf,
  parseRemoveArgs as cloneRemoveArgs,
  parseRunSummary,
  quoteCopiesLines,
  removalLines,
  runUserIdOf,
  sweepClassArgsOf,
  sweepListingLines,
  sweepUnsaid,
  sweepLines,
  sweepOrgOf,
  syncRunSpanOf,
} from './sandforge-clone.js';
import { heldByPartsLines, summarySweepTies, type RunSummary } from './removal/sweepCli.js';

/**
 * What a removal's command line tells its sweep of the run beside its
 * records, and what it says of what the sweep found and the removal left:
 * the pieces every command line's removal shares (the clone's, Sync's,
 * Seed's and Frozen's), each read without an org.
 */

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG = '00D000000000002AAA';
const OTHER_ORG = '00D000000000003AAA';

/** Thrown in place of `process.exit`, with its code. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** What a parse ended on: its result, or the code it exited with and what it wrote. */
function parsed<T>(parse: () => T): { value?: T; code?: number; said: string } {
  let said = '';
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    said += String(chunk);
    return true;
  });
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(typeof code === 'number' ? code : undefined);
  });
  try {
    return { value: parse(), said };
  } catch (err: unknown) {
    if (err instanceof ExitCalled) return { code: err.code, said };
    throw err;
  } finally {
    vi.restoreAllMocks();
  }
}

const line = (tool: string, ...args: string[]): string[] => ['node', `${tool}.ts`, ...args];

describe('--sweep-late and --sweep-untied', () => {
  it('are read beside --sweep, each on its own', () => {
    expect(sweepClassArgsOf(['--sweep', '--sweep-late'])).toEqual({ sweepLate: true });
    expect(sweepClassArgsOf(['--sweep', '--sweep-untied'])).toEqual({ sweepUntied: true });
    expect(sweepClassArgsOf(['--sweep'])).toEqual({});
  });

  it('are refused without --sweep or --sweep-list: a CI line that meant to take them would take nothing', () => {
    expect(sweepClassArgsOf(['--sweep-late'])).toEqual({
      refusal:
        '--sweep-late takes more of what --sweep lists: give it with --sweep, or with ' +
        '--sweep-list to see what it would delete.',
    });
    expect(sweepClassArgsOf(['--sweep-late', '--sweep-untied'])).toEqual({
      refusal:
        '--sweep-late and --sweep-untied take more of what --sweep lists: give them with ' +
        '--sweep, or with --sweep-list to see what they would delete.',
    });
  });

  it('are read beside --sweep-list, whose list then says what each would take', () => {
    expect(sweepClassArgsOf(['--sweep-list', '--sweep-late', '--sweep-untied'])).toEqual({
      sweepLate: true,
      sweepUntied: true,
    });
    const remove = ['--remove', 's.json', '--target', 'T', '--sweep-list', '--sweep-untied'];
    for (const [tool, parse] of [
      ['sandforge-clone', cloneRemoveArgs],
      ['sandforge-sync', syncRemoveArgs],
      ['sandforge-seed', seedRemoveArgs],
    ] as const) {
      expect(parsed(() => parse(line(tool, ...remove))).value).toMatchObject({
        sweepList: true,
        sweepUntied: true,
      });
    }
    expect(
      parsed(() =>
        frozenArgs(
          line(
            'sandforge-frozen',
            'remove',
            '--config',
            'c.json',
            '--target',
            'T',
            '--sweep-list',
            '--sweep-untied',
          ),
        ),
      ).value,
    ).toMatchObject({ sweepList: true, sweepUntied: true });
  });

  it('reach each command line’s removal, and are refused without --sweep, exit 2', () => {
    const remove = ['--remove', 's.json', '--target', 'T'];
    expect(
      parsed(() => cloneRemoveArgs(line('sandforge-clone', ...remove, '--sweep', '--sweep-late')))
        .value,
    ).toMatchObject({ sweep: true, sweepLate: true });
    expect(
      parsed(() => syncRemoveArgs(line('sandforge-sync', ...remove, '--sweep', '--sweep-untied')))
        .value,
    ).toMatchObject({ sweep: true, sweepUntied: true });
    expect(
      parsed(() => seedRemoveArgs(line('sandforge-seed', ...remove, '--sweep', '--sweep-late')))
        .value,
    ).toMatchObject({ sweep: true, sweepLate: true });
    expect(
      parsed(() =>
        frozenArgs(
          line(
            'sandforge-frozen',
            'remove',
            '--config',
            'c.json',
            '--target',
            'T',
            '--sweep',
            '--sweep-untied',
          ),
        ),
      ).value,
    ).toMatchObject({ sweep: true, sweepUntied: true });

    for (const [tool, parse] of [
      ['sandforge-clone', cloneRemoveArgs],
      ['sandforge-sync', syncRemoveArgs],
      ['sandforge-seed', seedRemoveArgs],
    ] as const) {
      const refused = parsed(() => parse(line(tool, ...remove, '--sweep-untied')));
      expect(refused.code).toBe(2);
      expect(refused.said).toContain('give it with --sweep');
    }
    const frozen = parsed(() =>
      frozenArgs(
        line('sandforge-frozen', 'remove', '--config', 'c.json', '--target', 'T', '--sweep-late'),
      ),
    );
    expect(frozen.code).toBe(2);
  });

  it('are refused beside the clone’s --preview, which writes nothing', () => {
    const refused = parsed(() =>
      cloneRemoveArgs(
        line('sandforge-clone', '--remove', 's.json', '--target', 'T', '--preview', '--sweep-late'),
      ),
    );
    expect(refused.code).toBe(2);
    expect(refused.said).toContain('--preview writes nothing: give it without --sweep-late');
  });
});

describe('otherRunsOf', () => {
  let dir: string;
  /** When the run being removed wrote, on this machine's clock. */
  const SPAN = { from: Date.parse('2026-10-15T09:00:00Z'), to: Date.parse('2026-10-15T09:05:00Z') };
  const OWN = { ids: [fakeId('001', 1), fakeId('003', 1)] };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-other-runs-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A clone's journal in the folder: what it created, when it began and ended. */
  async function cloneRan(
    journalId: string,
    org: string,
    from: string,
    to: string,
    created: Array<[string, string]>,
    /** The Id the org answered with, for a clone of the panel, which names it by its registered one. */
    answered?: string,
  ): Promise<string> {
    const journals = nodeRunJournal(dir);
    await journals.begin(
      journalId,
      org,
      new Date(from),
      answered === undefined
        ? undefined
        : { sourceOrgId: 'SRC', fingerprint: 'a'.repeat(64), targetSalesforceOrgId: answered },
    );
    const store = journals.open(journalId);
    store.beginPart(new Date(from));
    for (const [objectApiName, id] of created) {
      store.setMapping('created', `${id.slice(0, 3)}999${id.slice(6)}`, id, objectApiName);
    }
    store.close();
    // The end the run kept, by this machine's clock.
    writeFileSync(
      journals.pathOf(journalId).replace(/\.ndjson$/, '.end.json'),
      `${JSON.stringify({ end: { status: 'success', forgeId: `${journalId}#0`, at: to } })}\n`,
    );
    return journals.pathOf(journalId);
  }

  /** A Seed or Sync run's file in the folder. */
  function runFileOf(
    folder: 'seed-runs' | 'sync-runs',
    runId: string,
    target: { organizationId?: string; alias: string },
    from: string,
    to: string,
    created: Array<[string, string]>,
    home: string = dir,
  ): void {
    mkdirSync(join(home, folder), { recursive: true });
    const lines = [
      {
        run: {
          runId,
          configId: folder === 'seed-runs' ? 'sandforge-seed' : 'sandforge-sync',
          configName: runId,
          sourceOrgId: 'SRC',
          targetOrgId: target.alias,
          startedAt: from,
          ...(target.organizationId ? { targetOrganizationId: target.organizationId } : {}),
        },
      },
      ...created.map(([object, id]) => ({ object, created: [id], at: from })),
      { end: { at: to, status: 'success' } },
    ];
    writeFileSync(
      join(home, folder, `${runId}.ndjson`),
      `${lines.map((value) => JSON.stringify(value)).join('\n')}\n`,
    );
  }

  it('names the records of the clones, seeds and syncs of this machine that wrote to the org in the run’s window, each run apart', async () => {
    await cloneRan('beside', ORG, '2026-10-15T09:04:00Z', '2026-10-15T09:06:00Z', [
      ['Account', fakeId('001', 7)],
    ]);
    runFileOf(
      'seed-runs',
      'seed-beside',
      { organizationId: ORG, alias: 'TGT' },
      '2026-10-15T08:58:00Z',
      '2026-10-15T09:00:30Z',
      [['Contact', fakeId('003', 7)]],
    );
    // Named by its alias alone, as a Sync run of an older command line was.
    runFileOf(
      'sync-runs',
      'sync-beside',
      { alias: 'TGT' },
      '2026-10-15T09:02:00Z',
      '2026-10-15T09:03:00Z',
      [['Case', fakeId('500', 7)]],
    );

    const others = await otherRunsOf({
      organizationId: ORG,
      alias: 'TGT',
      span: SPAN,
      own: OWN,
      journalDir: dir,
    });

    expect(others).toEqual(
      expect.arrayContaining([
        { ids: [fakeId('001', 7)] },
        { ids: [fakeId('003', 7)] },
        { ids: [fakeId('500', 7)] },
      ]),
    );
    expect(others).toHaveLength(3);
  });

  it('names those of a clone of the panel into the org by the Id it answered with, not its registered one', async () => {
    const window = ['2026-10-15T09:01:00Z', '2026-10-15T09:02:00Z'] as const;
    await cloneRan('panel', OTHER_ORG, ...window, [['Account', fakeId('001', 7)]], ORG);
    await cloneRan('before', ORG, ...window, [['Account', fakeId('001', 8)]], OTHER_ORG);

    expect(
      await otherRunsOf({
        organizationId: ORG,
        alias: 'TGT',
        span: SPAN,
        own: OWN,
        journalDir: dir,
      }),
    ).toEqual([{ ids: [fakeId('001', 7)] }]);
  });

  it("names the records of the runs beside the file or the journal of the run removed, a page's in the extension's storage", async () => {
    const storage = join(dir, 'global-storage');
    const pageOrg = { alias: ORG };
    const [from, to] = ['2026-10-15T09:02:00Z', '2026-10-15T09:03:00Z'];
    runFileOf(
      'seed-runs',
      'seed-page',
      pageOrg,
      from,
      to,
      [['Contact', fakeId('003', 7)]],
      storage,
    );
    runFileOf('sync-runs', 'sync-page', pageOrg, from, to, [['Case', fakeId('500', 7)]], storage);
    const asked = { organizationId: ORG, alias: 'TGT', span: SPAN, journalDir: dir };

    // Of the command's own run, it reads its own folder alone.
    expect(await otherRunsOf({ ...asked, own: OWN })).toEqual([]);

    const runFile = join(storage, 'sync-runs', 'own.ndjson');
    expect(await otherRunsOf({ ...asked, own: { ...OWN, runFile } })).toEqual(
      expect.arrayContaining([{ ids: [fakeId('003', 7)] }, { ids: [fakeId('500', 7)] }]),
    );
    const journal = join(storage, 'forge-runs', 'own.ndjson');
    expect(await otherRunsOf({ ...asked, own: { ...OWN, journal } })).toHaveLength(2);
  });

  it('leaves out the run itself, the runs of another org, and those outside the window but for its minute after', async () => {
    const own = await cloneRan('own', ORG, '2026-10-15T09:00:00Z', '2026-10-15T09:05:00Z', [
      ['Account', fakeId('001', 1)],
    ]);
    // The same run's records, found again in a journal it does not name.
    await cloneRan('again', ORG, '2026-10-15T09:00:00Z', '2026-10-15T09:05:00Z', [
      ['Contact', fakeId('003', 1)],
    ]);
    await cloneRan('elsewhere', OTHER_ORG, '2026-10-15T09:01:00Z', '2026-10-15T09:02:00Z', [
      ['Account', fakeId('001', 8)],
    ]);
    // An hour before.
    await cloneRan('before', ORG, '2026-10-15T07:50:00Z', '2026-10-15T08:00:00Z', [
      ['Account', fakeId('001', 9)],
    ]);
    // Begun within the minute after the run's last write: what it created is in the window.
    await cloneRan('right-after', ORG, '2026-10-15T09:05:40Z', '2026-10-15T09:07:00Z', [
      ['Account', fakeId('001', 6)],
    ]);
    // Past the quarter of an hour what comes late is read in, and the minute two clocks may differ by.
    await cloneRan('later', ORG, '2026-10-15T09:21:30Z', '2026-10-15T09:22:00Z', [
      ['Account', fakeId('001', 5)],
    ]);
    runFileOf(
      'seed-runs',
      'seed-own',
      { organizationId: ORG, alias: 'TGT' },
      '2026-10-15T09:01:00Z',
      '2026-10-15T09:02:00Z',
      [['Contact', fakeId('003', 5)]],
    );

    const others = await otherRunsOf({
      organizationId: ORG,
      alias: 'TGT',
      span: SPAN,
      own: { ...OWN, journal: own, runId: 'seed-own' },
      journalDir: dir,
    });

    expect(others).toEqual([{ ids: [fakeId('001', 6)] }]);
  });

  it('reads the runs beside one killed during a call until what that call wrote landed, and from when it began', async () => {
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
    // Begun a minute into the run, over before its last call went.
    await cloneRan('beside', ORG, '2026-10-15T09:01:00Z', '2026-10-15T09:01:30Z', [
      ['Account', fakeId('001', 7)],
    ]);
    // Within the quarter of an hour of what landed, and past that of the last call.
    await cloneRan('later', ORG, '2026-10-15T09:21:00Z', '2026-10-15T09:22:00Z', [
      ['Account', fakeId('001', 5)],
    ]);
    const summary = (result: Record<string, unknown>): RunSummary => {
      const read = parseRunSummary(
        JSON.stringify({
          tool: 'sandforge-clone',
          version: 1,
          source: 'SRC',
          target: 'TGT',
          targetOrgId: ORG,
          record: fakeId('001', 1),
          dryRun: false,
          elapsedMs: 180_000,
          finishedAt: '2026-10-15T09:03:00.000Z',
          result: {
            remapTable: {},
            existingSourceIds: [],
            updatedSourceIds: [],
            createdByObject: [],
            ...result,
          },
        }),
      );
      if (!('summary' in read)) throw new Error(read.refusal);
      return read.summary;
    };
    const besides = async (result: Record<string, unknown>) =>
      (await summarySweepTies(ORG, 'TGT', summary(result), [], undefined, undefined)).otherRuns;

    const landed = { first: '2026-10-15T09:00:01.000Z', last: '2026-10-15T09:08:00.000Z' };
    expect(await besides({ writtenBetween: landed })).toEqual(
      expect.arrayContaining([
        { ids: [fakeId('001', 7)] },
        { ids: [fakeId('001', 5)], outsideWindow: true },
      ]),
    );
    expect(await besides({})).toEqual([{ ids: [fakeId('001', 7)] }]);
    vi.unstubAllEnvs();
  });

  it('says of a Sync run and a clone killed during a call which object it wrote and until when, though its file names no record', async () => {
    const at = '2026-10-15T09:03:00.000Z';
    const until = Date.parse(at) + 10 * 60_000;
    // The Sync run began and was killed during its first call, the clone too.
    mkdirSync(join(dir, 'sync-runs'), { recursive: true });
    writeFileSync(
      join(dir, 'sync-runs', 'killed.ndjson'),
      [
        {
          run: {
            runId: 'killed',
            configId: 'sandforge-sync',
            configName: 'killed',
            sourceOrgId: 'SRC',
            targetOrgId: 'TGT',
            startedAt: '2026-10-15T09:02:00.000Z',
            targetOrganizationId: ORG,
          },
        },
        { sending: { object: 'Lead', rows: 30, at } },
      ]
        .map((value) => `${JSON.stringify(value)}\n`)
        .join(''),
    );
    const journals = nodeRunJournal(dir);
    await journals.begin('cut', ORG, new Date('2026-10-15T09:02:00.000Z'));
    const store = journals.open('cut');
    store.beginPart(new Date('2026-10-15T09:02:00.000Z'));
    store.sent(
      'Account',
      ['Name'],
      [{ sourceId: fakeId('001', 3), fingerprint: '0'.repeat(14) }],
      new Date(at),
    );
    store.close();

    const others = await otherRunsOf({
      organizationId: ORG,
      alias: 'TGT',
      span: SPAN,
      own: OWN,
      journalDir: dir,
    });

    expect(others).toHaveLength(2);
    expect(others).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ids: [],
          action: 'sync_execute',
          unanswered: [{ objectApiName: 'Lead', from: Date.parse(at), to: until }],
        }),
        expect.objectContaining({
          ids: [],
          action: 'forge_execute',
          unanswered: [{ objectApiName: 'Account', from: Date.parse(at), to: until }],
        }),
      ]),
    );
  });

  it('names the records a Bulk API job of a clone wrote that no row was matched to', async () => {
    const journals = nodeRunJournal(dir);
    const from = new Date('2026-10-15T09:01:00.000Z');
    await journals.begin('beside', ORG, from);
    const store = journals.open('beside');
    store.beginPart(from);
    store.setMapping('created', fakeId('001', 90), fakeId('001', 7), 'Account');
    store.createdUnattributed('Contact', [fakeId('003', 7)]);
    store.close();

    const others = await otherRunsOf({
      organizationId: ORG,
      span: undefined,
      own: OWN,
      journalDir: dir,
    });

    expect(others.flatMap(({ ids }) => ids).sort()).toEqual([fakeId('001', 7), fakeId('003', 7)]);
  });

  it('counts a run in reach of a call the run removed was killed during, though it wrote past the run’s last write', async () => {
    await cloneRan('meanwhile', ORG, '2026-10-15T09:21:30Z', '2026-10-15T09:22:00Z', [
      ['Account', fakeId('001', 5)],
    ]);
    const call = {
      from: Date.parse('2026-10-15T09:15:00Z'),
      to: Date.parse('2026-10-15T09:25:00Z'),
    };
    const besides = (calls?: Array<{ from: number; to: number }>) =>
      otherRunsOf({
        organizationId: ORG,
        span: SPAN,
        own: OWN,
        journalDir: dir,
        ...(calls ? { calls } : {}),
      });

    expect(await besides()).toEqual([]);
    expect(await besides([call])).toEqual([{ ids: [fakeId('001', 5)], outsideWindow: true }]);
  });

  it.each([
    ['the audit trail', () => auditTrailFileOf(join(dir, 'audit'))],
    ['what the runs of the org noted', () => notesFileOf(ORG, { dir: storageWrittenDirIn(dir) })],
  ])(
    'tells beside a call no answer came for, and there alone, that %s cannot be read',
    async (_what, fileIn) => {
      // A folder where the file goes does not read as one, on every system.
      const there = String(fileIn());
      mkdirSync(there, { recursive: true });
      const besides = (calls: Array<{ from: number; to: number }>) =>
        otherRunsOf({ organizationId: ORG, span: SPAN, own: OWN, journalDir: dir, calls });

      expect(await besides([])).toEqual([]);
      expect(await besides([SPAN])).toEqual([
        expect.objectContaining({ ids: [], idsUntold: true, outsideWindow: true, notRead: there }),
      ]);
    },
  );

  it('leaves out the file of the run itself, one of another org, and one last written before the calls', async () => {
    runFileOf(
      'sync-runs',
      'itself',
      { organizationId: ORG, alias: 'TGT' },
      '2026-10-15T09:00:00Z',
      '2026-10-15T09:05:00Z',
      [],
    );
    writeFileSync(join(dir, 'sync-runs', 'itself.ndjson'), 'not what a run writes\nnor this\n');
    const old = join(dir, 'sync-runs', 'old.ndjson');
    writeFileSync(old, 'not what a run writes\nnor this\n');
    const before = new Date(SPAN.from - 30 * 60_000);
    utimesSync(old, before, before);
    await cloneRan('elsewhere', fakeId('00D', 9), '2026-10-15T09:01:00Z', '2026-10-15T09:02:00Z', [
      ['Account', fakeId('001', 5)],
    ]);

    expect(
      await otherRunsOf({
        organizationId: ORG,
        span: SPAN,
        own: { ...OWN, runId: 'itself' },
        journalDir: dir,
        calls: [SPAN],
      }),
    ).toEqual([]);
  });

  it('names the records of a run that began in the quarter of an hour what comes late is read in, as outside the window', async () => {
    await cloneRan('later', ORG, '2026-10-15T09:19:00Z', '2026-10-15T09:30:00Z', [
      ['Account', fakeId('001', 5)],
    ]);
    runFileOf(
      'seed-runs',
      'seed-later',
      { organizationId: ORG, alias: 'TGT' },
      '2026-10-15T09:07:00Z',
      '2026-10-15T09:08:00Z',
      [['Contact', fakeId('003', 5)]],
    );

    expect(
      await otherRunsOf({ organizationId: ORG, span: SPAN, own: OWN, journalDir: dir }),
    ).toEqual([
      { ids: [fakeId('001', 5)], outsideWindow: true },
      { ids: [fakeId('003', 5)], outsideWindow: true },
    ]);
  });

  it('takes every run of the org for one of the window when the run’s own span cannot be told', async () => {
    await cloneRan('before', ORG, '2026-10-15T07:50:00Z', '2026-10-15T08:00:00Z', [
      ['Account', fakeId('001', 9)],
    ]);

    expect(
      await otherRunsOf({ organizationId: ORG, span: undefined, own: OWN, journalDir: dir }),
    ).toEqual([{ ids: [fakeId('001', 9)] }]);
  });

  it('counts a Sync run that only wrote over records: it wrote in the window as much as one that created', async () => {
    mkdirSync(join(dir, 'sync-runs'), { recursive: true });
    const at = '2026-10-15T09:02:00.000Z';
    writeFileSync(
      join(dir, 'sync-runs', 'updates.ndjson'),
      [
        {
          run: {
            runId: 'updates',
            configId: 'sandforge-sync',
            configName: 'updates',
            sourceOrgId: 'SRC',
            targetOrgId: 'TGT',
            startedAt: at,
            targetOrganizationId: ORG,
          },
        },
        {
          overwriting: {
            object: 'Account',
            backup: 'sync-before-1',
            ids: [fakeId('001', 4)],
            at,
          },
        },
        { overwrote: { object: 'Account', notWritten: [], at } },
        { end: { at, status: 'success' } },
      ]
        .map((value) => JSON.stringify(value))
        .join('\n') + '\n',
    );

    expect(
      await otherRunsOf({ organizationId: ORG, span: SPAN, own: OWN, journalDir: dir }),
    ).toEqual([{ ids: [fakeId('001', 4)], wroteOver: [fakeId('001', 4)] }]);
  });

  describe('beside a restore a terminal of an earlier version filed under the org’s alias', () => {
    /** The other org the alias named before, or since. */
    const ANOTHER = '00D000000000009AAA';
    const trailed = (
      id: string,
      orgId: string,
      timestamp: string,
      action: AuditAction = 'backup_restore',
    ): void =>
      appendDiskAuditEntry(
        join(dir, 'audit'),
        {
          id,
          action,
          module:
            action === 'backup_restore' ? 'dataops' : action === 'seed_execute' ? 'seed' : 'forge',
          orgId,
          orgAlias: 'TGT',
          operationId: id,
          outcome: 'success',
          objects: [],
          details: {},
          timestamp,
        },
        'cli',
      );
    /** What the sweep of a removal typed on `alias` is told. */
    const besides = (alias: string) =>
      otherRunsOf({ organizationId: ORG, alias, span: SPAN, own: OWN, journalDir: dir });
    const COUNTED = [{ ids: [], idsUntold: true }];

    it('counts it, by the alias the removal is typed on or by what this machine saw it name', async () => {
      trailed('restore-1', 'TGT', '2026-10-15T09:04:00.000Z');
      expect(await besides('TGT')).toMatchObject(COUNTED);

      trailed('clone-1', ORG, '2026-10-15T09:05:00.000Z', 'forge_execute');
      // The same org, under another alias of it.
      expect(await besides('SAME_ORG')).toMatchObject(COUNTED);
    });

    it('counts it on an org made again under the alias, which nothing named before the restore', async () => {
      // A scratch org made again: the alias named the one before it, days ago.
      // The backup restored is in a folder of its own, and tells nothing here.
      trailed('seed-0', ANOTHER, '2026-10-01T09:00:00.000Z', 'seed_execute');
      trailed('restore-1', 'TGT', '2026-10-15T09:04:00.000Z');

      expect(await besides('TGT')).toMatchObject(COUNTED);

      // The clone removed, or another run, two hours after it, is no answer either.
      trailed('clone-2', ORG, '2026-10-15T11:04:00.000Z', 'forge_execute');
      expect(await besides('TGT')).toMatchObject(COUNTED);
      expect(await besides('SAME_ORG')).toMatchObject(COUNTED);
    });

    it('leaves it out when the alias named another org before it, and still did after', async () => {
      trailed('clone-0', ANOTHER, '2026-10-14T09:00:00.000Z', 'forge_execute');
      trailed('restore-1', 'TGT', '2026-10-15T09:04:00.000Z');
      trailed('clone-1', ANOTHER, '2026-10-15T18:00:00.000Z', 'forge_execute');
      trailed('clone-2', ORG, '2026-10-16T09:00:00.000Z', 'forge_execute');

      expect(await besides('TGT')).toEqual([]);
    });

    it('counts it when the alias changed hands about then, and when nothing tells its org', async () => {
      trailed('restore-1', 'TGT', '2026-10-15T09:04:00.000Z');
      expect(await besides('ANOTHER-ALIAS')).toMatchObject(COUNTED);

      trailed('clone-0', ANOTHER, '2026-10-14T09:00:00.000Z', 'forge_execute');
      trailed('clone-1', ORG, '2026-10-15T09:05:00.000Z', 'forge_execute');
      expect(await besides('TGT')).toMatchObject(COUNTED);
    });
  });

  describe('beside a clone of the extension, its journal in the editor’s storage', () => {
    /** A clone of the extension, noted in the folder both sides read, from a minute before the run to a minute after. */
    function extensionCloned(journalId: string): void {
      vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
      const clone = {
        action: 'forge_execute',
        orgId: ORG,
        operationId: `forge-execute-${journalId}`,
        keptAs: journalId,
      } as const;
      noteRunsAs('extension');
      try {
        noteRunBegun(clone, 0, new Date('2026-10-15T08:59:00Z'));
        noteRunWritten({ ...clone, objects: [] }, new Date('2026-10-15T09:06:00Z'));
      } finally {
        noteRunsAs('terminal');
        vi.unstubAllEnvs();
      }
    }
    const besides = (own: { ids: string[]; journal?: string }) =>
      otherRunsOf({ organizationId: ORG, span: SPAN, own, journalDir: dir });

    it('counts it for a clone that names no journal, though it spans the whole run', async () => {
      extensionCloned('forge-run-1');

      // Its note says when it ended, and not that its last call was answered.
      expect(await besides(OWN)).toEqual([
        {
          ids: [],
          idsUntold: true,
          action: 'forge_execute',
          lastCallUntold: true,
          from: Date.parse('2026-10-15T08:59:00Z'),
          to: Date.parse('2026-10-15T09:06:00Z'),
        },
      ]);
    });

    it('leaves it out when it is the run removed, by its journal, and counts another beside it', async () => {
      const editor = mkdtempSync(join(tmpdir(), 'sandforge-editor-storage-'));
      try {
        const journals = nodeRunJournal(editor);
        await journals.begin('forge-run-1', ORG, new Date(SPAN.from));
        const own = { ...OWN, journal: journals.pathOf('forge-run-1') };
        extensionCloned('forge-run-1');

        expect(await besides(own)).toEqual([]);

        extensionCloned('forge-run-2');
        expect(await besides(own)).toMatchObject([{ ids: [], idsUntold: true }]);
      } finally {
        rmSync(editor, { recursive: true, force: true });
      }
    });
  });

  it('says what a run the audit trail alone names wrote to, of one that ended well', async () => {
    appendDiskAuditEntry(
      join(dir, 'audit'),
      {
        id: 'load-1',
        action: 'frozen_load',
        module: 'frozen',
        orgId: ORG,
        operationId: 'load-1',
        outcome: 'success',
        objects: [{ objectApiName: 'Case', created: 2, updated: 0, deleted: 0, failed: 0 }],
        details: { startedAt: '2026-10-15T09:03:00.000Z' },
        timestamp: '2026-10-15T09:04:00.000Z',
      },
      'cli',
    );

    expect(
      await otherRunsOf({ organizationId: ORG, span: SPAN, own: OWN, journalDir: dir }),
    ).toEqual([expect.objectContaining({ ids: [], idsUntold: true, objects: ['Case'] })]);
  });

  it('finds none in a folder that keeps no run', async () => {
    expect(
      await otherRunsOf({
        organizationId: ORG,
        span: SPAN,
        own: OWN,
        journalDir: join(dir, 'none'),
      }),
    ).toEqual([]);
  });
});

describe('syncRunSpanOf', () => {
  it('runs from the first write to the end, or to the last write of a run that never ended', () => {
    expect(
      syncRunSpanOf({
        startedAt: '2026-10-15T09:00:00Z',
        firstWrittenAt: '2026-10-15T09:00:10Z',
        end: { at: '2026-10-15T09:05:00Z', status: 'success' },
      }),
    ).toEqual({ from: Date.parse('2026-10-15T09:00:10Z'), to: Date.parse('2026-10-15T09:05:00Z') });
    expect(
      syncRunSpanOf({ startedAt: '2026-10-15T09:00:00Z', lastWriteAt: '2026-10-15T09:03:00Z' }),
    ).toEqual({ from: Date.parse('2026-10-15T09:00:00Z'), to: Date.parse('2026-10-15T09:03:00Z') });
    expect(syncRunSpanOf({ startedAt: '2026-10-15T09:00:00Z' })).toBeUndefined();
  });
});

describe('commandSweepTies', () => {
  it('tells the sweep the other runs, the mute, when the first removal began and what earlier sweeps found made', () => {
    const muted = {
      silenced: [
        { objectApiName: 'Case', kind: 'flow' as const, name: 'Case asset', permission: 'Bypass' },
      ],
      stillRan: [
        {
          objectApiName: 'Case',
          kind: 'trigger' as const,
          name: 'CaseTrigger',
          why: 'noBypass' as const,
        },
      ],
    };
    const ties = commandSweepTies({
      otherRuns: [{ ids: [fakeId('001', 7)] }],
      muted,
      removalSpans: [
        {
          first: '2026-10-15T12:00:00.000+0000',
          last: '2026-10-15T12:01:00.000+0000',
          userId: fakeId('005', 1),
        },
        {
          first: '2026-10-15T11:00:00.000+0000',
          last: '2026-10-15T11:01:00.000+0000',
          userId: fakeId('005', 1),
        },
      ],
      made: [fakeId('00T', 1)],
    });

    expect(ties).toEqual({
      otherRuns: [{ ids: [fakeId('001', 7)] }],
      muted,
      removalBegan: '2026-10-15T11:00:00.000+0000',
      madeEarlier: [fakeId('00T', 1)],
    });
  });

  it('tells nothing more of a run never removed, unmuted, with no other run beside it', () => {
    expect(commandSweepTies({ otherRuns: [] })).toEqual({ otherRuns: [] });
  });
});

describe('runUserIdOf', () => {
  it('takes the first value that is a Salesforce id, and nothing else into a query', () => {
    expect(runUserIdOf(undefined, "005' OR Id != '", fakeId('005', 1))).toBe(fakeId('005', 1));
    expect(runUserIdOf(42, '')).toBeUndefined();
  });
});

describe('sweepOrgOf', () => {
  it('sends a sweep’s counts five to a composite, the removal’s org kept beneath it', async () => {
    const org = compositeOrg({
      tables: {
        Task: [{ Id: fakeId('00T', 1), SystemModstamp: '2026-10-15T09:00:00.000Z' }],
        Asset: [],
      },
    });
    const swept = sweepOrgOf(org.conn as unknown as Connection, 'a test');

    const counts = await swept.counts?.([
      'SELECT COUNT() FROM Task',
      'SELECT COUNT() FROM Asset',
      'SELECT COUNT() FROM Task',
      'SELECT COUNT() FROM Asset',
      'SELECT COUNT() FROM Task',
      'SELECT COUNT() FROM Asset',
      'SELECT COUNT() FROM Task',
    ]);

    expect(counts).toEqual([1, 0, 1, 0, 1, 0, 1]);
    // Seven counts, two calls of the org's day: five in one, two in the next.
    expect(org.calls.filter((call) => call.kind === 'composite')).toHaveLength(2);
    expect(org.calls.filter((call) => call.kind !== 'composite')).toEqual([]);
    expect(typeof swept.queryDeleted).toBe('function');
    expect(typeof swept.userId).toBe('function');
  });
});

/** What a sweep told the ties found: made, late and tied to nothing. */
const TIED: ForgeSweepListing = {
  window: { from: '2026-10-15T08:59:59Z', to: '2026-10-15T09:06:00Z' },
  looked: ['Account', 'Case', 'Task', 'Asset'],
  found: [
    {
      objectApiName: 'Task',
      count: 4,
      names: ['Case follow-up', 'Loose task'],
      classes: { made: 2, sameSave: 1, madeOver: 0, late: 1, untied: 1 },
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
  untied: { objects: [{ objectApiName: 'Task', count: 1 }] },
  late: [{ objectApiName: 'Task', count: 1 }],
};

describe('sweepUnsaid', () => {
  const listing = { looked: [], found: [], unread: [], handWork: [] };

  it('gives what a sweep read when its question said nothing of it', () => {
    expect(sweepUnsaid({ listing }, undefined)).toBe(listing);
  });

  it('gives nothing once it was said, for a sweep stopped before it read, or none', () => {
    expect(sweepUnsaid({ listing }, listing)).toBeUndefined();
    expect(sweepUnsaid({ listing: undefined }, undefined)).toBeUndefined();
    expect(sweepUnsaid(undefined, undefined)).toBeUndefined();
  });

  it('gives nothing of a sweep refused, whose result says why', () => {
    expect(sweepUnsaid({ listing: { ...listing, refusal: 'No window.' } }, undefined)).toBe(
      undefined,
    );
  });
});

describe('what takes what a sweep kept, as a line relayed by sandforge-env says it', () => {
  const LEFT: ForgeSweepResult = {
    status: 'success',
    objects: [],
    unread: [],
    handWork: [],
    left: [
      { class: 'late', objects: [{ objectApiName: 'Task', count: 2 }], option: '--sweep-late' },
      {
        class: 'untied',
        objects: [{ objectApiName: 'Task', count: 30 }],
        option: '--sweep-untied',
      },
    ],
  };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('says what to run again when the network kept it from looking at an object, and only then', () => {
    vi.stubEnv(RELAYED_BY_VARIABLE, '');
    const link = { objectApiName: 'ContentDocumentLink', reason: 'It keeps no creator.' };
    const cut = { objectApiName: 'Note', reason: 'socket hang up', mayPass: true as const };

    expect(sweepLines({ ...LEFT, unread: [link] }).join('\n')).not.toMatch(/run the same command/);
    const lines = sweepLines({ ...LEFT, status: 'partial', unread: [link, cut] });
    expect(lines).toContain('  not looked at: Note: socket hang up');
    expect(lines.at(-1)).toBe(
      '  what was not looked at may hold records the target made for the run: run the same ' +
        'command again once the org answers, and the sweep looks at it again',
    );
  });

  it('names the option on the script’s own output', () => {
    vi.stubEnv(RELAYED_BY_VARIABLE, '');

    expect(sweepLines(LEFT)).toContain(
      '  left, tied to nothing of the run: Task: 30 (--sweep-untied deletes them)',
    );
    expect(sweepListingLines(TIED, 'TGT').join('\n')).toContain('(--sweep-late deletes them)');
  });

  it('says, relayed, that the relaying command keeps them and that the script’s own removal takes them', () => {
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge env');

    const left = sweepLines(LEFT);
    expect(left).toContain(
      "  left, made late: Task: 2 (sandforge env keeps them; this script's own removal with " +
        '--sweep --sweep-late deletes them)',
    );
    expect(left).toContain(
      '  left, tied to nothing of the run: Task: 30 (sandforge env keeps them; this script' +
        "'s own removal with --sweep --sweep-untied deletes them)",
    );
    const listed = sweepListingLines(TIED, 'TGT', {}).join('\n');
    expect(listed).toContain(
      "(sandforge env keeps them; this script's own removal with --sweep --sweep-untied deletes them)",
    );
    expect(listed).not.toContain('(--sweep-untied deletes them)');
    expect(
      automationHeldLines([{ heldByAutomation: 1, automationHolders: ['Task'] }], {
        sweep: true,
      })[0],
    ).toContain(
      "this script's own removal with --sweep-list says why; this script's own removal with " +
        '--sweep --sweep-late deletes those it lists as late',
    );
  });

  it('names, relayed by a command that runs its removal without a sweep, the sweep this script’s own removal runs', () => {
    // Relayed by the MCP server's run_remove, which takes no sweep: "--sweep
    // takes them first" named a flag its reader could not give.
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge mcp');

    const [held] = automationHeldLines([{ heldByAutomation: 1, automationHolders: ['Task'] }], {
      sweep: false,
    });

    expect(held).toContain(
      ": this script's own removal with --sweep deletes them first (this script's own removal " +
        'with --sweep-list shows them)',
    );
    expect(held).not.toMatch(/: --sweep deletes/);

    // An environment's destroy takes --sweep itself: its reader gives it there.
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge env');
    expect(
      automationHeldLines([{ heldByAutomation: 1, automationHolders: ['Task'] }], {
        sweep: false,
      })[0],
    ).toContain(
      ": --sweep deletes them first (this script's own removal with --sweep-list shows them)",
    );

    // Its apply does not: told the same, the removal of a run it replaced said
    // "--sweep takes them first".
    for (const relay of ['sandforge env apply', 'sandforge env, relayed by sandforge mcp']) {
      vi.stubEnv(RELAYED_BY_VARIABLE, relay);
      expect(
        automationHeldLines([{ heldByAutomation: 1, automationHolders: ['Task'] }], {
          sweep: false,
        })[0],
      ).toContain(": this script's own removal with --sweep deletes them first");
    }
  });
});

describe('sweepListingLines', () => {
  it('counts what it found and what it takes, says each object’s classes, and what it lists and keeps with the flag that takes it', () => {
    const lines = sweepListingLines(TIED, 'TGT');

    expect(lines).toContain(
      'it found 5 record(s) and would delete 3 of them, children first; per object, all it found:',
    );
    expect(lines).toContain(
      '  Task: 4 — 2 made for the run (1 in the same save), 1 late, 1 tied to nothing of the run (Case follow-up, Loose task, …)',
    );
    expect(lines).toContain('  Asset: 1 — 1 made for the run (Insured risk)');
    expect(lines).toContain(
      "kept, made late — tied to the run but created more than a minute after the record it hangs from, or by the org's Automated Process user: Task: 1 (--sweep-late deletes them)",
    );
    expect(lines).toContain(
      "kept, created as the run's user in its window but tied to nothing of it: Task: 1 (--sweep-untied deletes them)",
    );
    expect(lines.at(-1)).toContain('check the names before a --sweep');
  });

  it('says apart what it knows as the call’s by the values sent, and what that cannot tell', () => {
    const lines = sweepListingLines(
      {
        ...TIED,
        found: [
          {
            objectApiName: 'Account',
            count: 31,
            names: ['Riverside Clinic'],
            classes: { made: 31, ofCall: 30, madeOver: 0, late: 0, untied: 0 },
          },
        ],
        untied: undefined,
        late: undefined,
        handWork: [
          {
            objectApiName: 'Account',
            count: 2,
            ofCalls: 0,
            records: [
              { id: '001000000000001AAA', name: 'Harbour School', alike: true },
              { id: '001000000000002AAA', name: 'Mine' },
            ],
          },
        ],
      },
      'TGT',
    );

    expect(lines).toContain(
      "  Account: 31 — 30 written by the run's call that got no answer, known by the values it sent, " +
        '1 made for the run (Riverside Clinic, …)',
    );
    const said = lines.join('\n');
    expect(said).toContain('the same rows loaded again with another tool');
    // Of a call that sent more rows than are known by their values, the others may be.
    const [found] = lines.filter((line) => line.startsWith('  Account: 31'));
    expect(found).not.toContain('at most');
    const more = sweepListingLines(
      {
        ...TIED,
        found: [
          {
            objectApiName: 'Account',
            count: 31,
            names: ['Riverside Clinic'],
            classes: { made: 31, ofCall: 30, madeOver: 0, late: 0, untied: 0 },
            ofCalls: 1,
          },
        ],
      },
      'TGT',
    );
    expect(more).toContain(
      "  Account: 31 — 30 written by the run's call that got no answer, known by the values it sent, " +
        "1 made for the run; at most 1 of the others the run's own, written in a call no answer " +
        'came for (Riverside Clinic, …)',
    );
    expect(said).toContain('Account: 2 (left): hand work, likely');
    expect(said).toContain(
      'Harbour School (001000000000001AAA) with the values of a row the call sent',
    );
  });

  it('takes what came late and what is tied to nothing when asked, and says no more that they are kept', () => {
    const lines = sweepListingLines(TIED, 'TGT', { sweepLate: true, sweepUntied: true });

    expect(lines).toContain(
      'it found 5 record(s) and would delete 5 of them, children first; per object, all it found:',
    );
    expect(lines.join('\n')).not.toContain('kept, ');
  });

  it('counts, in a list read before a sweep asked what came late and what is tied to nothing, what each would take', () => {
    const lines = sweepListingLines(TIED, 'TGT', { sweepLate: true, sweepUntied: true }, true);

    expect(lines).toContain(
      'it found 5 record(s) and would delete 5 of them, children first; per object, all it found:',
    );
    expect(lines).toContain(
      'of what it would delete, made late, which --sweep-late deletes: Task: 1',
    );
    expect(lines).toContain(
      'of what it would delete, tied to nothing of the run, which --sweep-untied deletes: Task: 1',
    );
    expect(lines.join('\n')).not.toContain('kept, ');
    expect(lines.at(-1)).toContain('check the names before a --sweep');
  });

  it('says, in a list read before a sweep asked what is tied to nothing, that it is refused and why', () => {
    const refusal = 'Another run of this machine wrote to the target in this run’s window.';
    const lines = sweepListingLines(
      { ...TIED, untied: { objects: [{ objectApiName: 'Task', count: 1 }], refusal } },
      'TGT',
      { sweepUntied: true },
      true,
    );

    expect(lines).toContain(
      'it found 5 record(s) and would delete 3 of them, children first; per object, all it found:',
    );
    expect(lines).toContain(
      `kept, tied to nothing of the run: Task: 1 — --sweep-untied is refused: ${refusal}`,
    );
  });

  it('says that what came late is refused and why, asked for or not, and counts none of it as going', () => {
    const lateRefusal = 'A run of this machine whose records nothing here names wrote by then.';
    const refused = { ...TIED, lateRefusal };
    const kept =
      "kept, made late — tied to the run but created more than a minute after the record it hangs from, or by the org's Automated Process user: Task: 1 " +
      `— --sweep-late is refused: ${lateRefusal}`;

    const lines = sweepListingLines(refused, 'TGT', { sweepLate: true }, true);
    expect(lines).toContain(
      'it found 5 record(s) and would delete 3 of them, children first; per object, all it found:',
    );
    expect(lines).toContain(kept);
    expect(lines.join('\n')).not.toContain('within a quarter of an hour with --sweep-late');
    expect(sweepListingLines(refused, 'TGT', {}, true)).toContain(kept);
  });

  it('names under each refusal the records it says to delete there, by name and Id', () => {
    const task = (n: number) => ({ id: `00T00000000000${n}AAA`, name: `Follow-up ${n}` });
    const lines = sweepListingLines(
      {
        ...TIED,
        lateRefusal: 'A load wrote by then.',
        untied: { objects: [{ objectApiName: 'Task', count: 1 }], refusal: 'Another run wrote.' },
        refusedRecords: {
          late: [{ objectApiName: 'Task', records: [task(1), { id: '00T000000000002AAA' }] }],
          untied: [
            {
              objectApiName: 'Event',
              records: Array.from({ length: 12 }, (_, n) => ({ id: `00U0000000000${10 + n}AAA` })),
            },
          ],
        },
      },
      'TGT',
    );

    const late = lines.findIndex((line) => line.includes('--sweep-late is refused'));
    expect(lines[late + 1]).toBe('    Task: Follow-up 1 (00T000000000001AAA), 00T000000000002AAA');
    const untied = lines.findIndex((line) => line.includes('--sweep-untied is refused'));
    expect(lines.slice(untied + 1, untied + 14)).toEqual([
      '    Event:',
      ...Array.from({ length: 12 }, (_, n) => `      00U0000000000${10 + n}AAA`),
    ]);
  });

  it('names each of the thirty records of a call by its Id and when it was created, and says until when it looked for them', () => {
    const callRecords = Array.from({ length: 30 }, (_, n) => ({
      id: `0010000000000${10 + n}AAA`,
      name: `Imported ${n + 1}`,
      created: '2026-09-20T10:05:45Z',
    }));
    const lines = sweepListingLines(
      {
        ...TIED,
        window: { from: '2026-09-20T10:00:00Z', to: '2026-09-20T10:05:00Z' },
        callWindows: [{ objectApiName: 'Account', until: '2026-09-20T10:12:05Z' }],
        found: [
          {
            objectApiName: 'Account',
            count: 30,
            names: ['Imported 1', 'Imported 2', 'Imported 3'],
            classes: { made: 30, ofCall: 30, madeOver: 0, late: 0, untied: 0 },
            callRecords,
          },
        ],
      },
      'TGT',
    );

    expect(lines[1]).toMatch(
      /^it looks for Account until 2026-09-20T10:12:05Z, the end of the ten/,
    );
    const object = lines.findIndex((line) => line.startsWith('  Account: 30'));
    expect(lines[object]).not.toContain('Imported 1');
    expect(lines.slice(object + 1, object + 32)).toEqual([
      '    written by that call:',
      ...callRecords.map(({ id, name }) => `      ${name} (${id}), created 2026-09-20T10:05:45Z`),
    ]);
    expect(lines.join('\n')).toContain('check the records listed as written by that call');
  });

  it('has the names checked by whoever reads the list before a sweep, not once the sweep began', () => {
    expect(sweepListingLines(TIED, 'TGT').join('\n')).toContain('check the names before a --sweep');
    expect(sweepListingLines(TIED, 'TGT', {}).join('\n')).not.toContain('check the names');
  });

  it('says, before a sweep, that a record changed by hand before the run’s last write reads as unchanged', () => {
    expect(sweepListingLines(TIED, 'TGT').at(-1)).toBe(
      "a record made by hand as the run's user under the run's records within a minute of " +
        "them reads as the automation's, and one changed by hand before the run's last write " +
        'as unchanged: check the names before a --sweep',
    );
  });

  it('says, before a sweep asked what is tied to nothing, that hand work anywhere in the window reads as the automation’s', () => {
    // Run for real on the trap org: a reload's list with --sweep-untied,
    // thirty follow-up tasks tied to nothing, said nothing of what it cannot
    // tell, and counted among them a task the load's user had edited.
    const untiedOnly: ForgeSweepListing = {
      ...TIED,
      found: [
        {
          objectApiName: 'Task',
          count: 30,
          names: [],
          classes: { made: 0, madeOver: 0, late: 0, untied: 30 },
        },
      ],
      untied: { objects: [{ objectApiName: 'Task', count: 30 }] },
      late: [],
    };

    expect(sweepListingLines(untiedOnly, 'TGT', { sweepUntied: true }, true).at(-1)).toBe(
      "a record made by hand as the run's user anywhere in the run's window with " +
        "--sweep-untied reads as the automation's, and one changed by hand before the run's " +
        'last write as unchanged: check the names before a --sweep',
    );
    // Not taken, or refused, it is no part of what the sweep would delete.
    expect(sweepListingLines(untiedOnly, 'TGT', {}, true).join('\n')).not.toContain(
      'check the names',
    );
    expect(
      sweepListingLines(
        { ...untiedOnly, untied: { ...untiedOnly.untied!, refusal: 'Another run wrote.' } },
        'TGT',
        { sweepUntied: true },
        true,
      ).join('\n'),
    ).not.toContain('check the names');
    // With what is made for the run and what came late too, each where it is made.
    expect(
      sweepListingLines(TIED, 'TGT', { sweepLate: true, sweepUntied: true }, true).at(-1),
    ).toBe(
      "a record made by hand as the run's user under the run's records within a minute of " +
        'them, or under them within a quarter of an hour with --sweep-late, or anywhere in ' +
        "the run's window with --sweep-untied, reads as the automation's, and one changed by " +
        "hand before the run's last write as unchanged: check the names before a --sweep",
    );
  });

  it('says where what came late is made, the run’s records named, when nothing is made for the run within a minute', () => {
    const lateOnly: ForgeSweepListing = {
      ...TIED,
      found: [
        {
          objectApiName: 'Task',
          count: 2,
          names: [],
          classes: { made: 0, madeOver: 0, late: 2, untied: 0 },
        },
      ],
      late: [{ objectApiName: 'Task', count: 2 }],
      untied: { objects: [] },
    };

    expect(sweepListingLines(lateOnly, 'TGT', { sweepLate: true }, true).at(-1)).toBe(
      "a record made by hand as the run's user under the run's records within a quarter of an " +
        "hour with --sweep-late reads as the automation's, and one changed by hand before the " +
        "run's last write as unchanged: check the names before a --sweep",
    );
  });

  it('says nothing of hand work in an object past the most a sweep counts, which it does not sweep, as the page does not', () => {
    const pastTheBound: ForgeSweepListing = {
      ...TIED,
      found: [
        {
          objectApiName: 'Task',
          count: 10_000,
          names: [],
          overBound: true,
          classes: { made: 10_000, madeOver: 0, late: 0, untied: 0 },
        },
      ],
      late: [],
      untied: { objects: [] },
    };

    expect(sweepListingLines(pastTheBound, 'TGT').join('\n')).not.toContain('check the names');
  });

  it('names a few of the objects it looked at: told the ties, every child of the run’s', () => {
    const looked = Array.from({ length: 12 }, (_, n) => `Obj${n}__c`);

    expect(sweepListingLines({ ...TIED, looked }, 'TGT')[0]).toContain(
      'Obj8__c, Obj9__c and 2 more',
    );
  });

  it('says why what is tied to nothing would be refused, and takes none of it even when asked', () => {
    const refusal = 'Another run of this machine wrote to the target in this run’s window.';
    const lines = sweepListingLines(
      { ...TIED, untied: { objects: [{ objectApiName: 'Task', count: 1 }], refusal } },
      'TGT',
      { sweepUntied: true },
    );

    expect(lines).toContain(
      'it found 5 record(s) and would delete 3 of them, children first; per object, all it found:',
    );
    expect(lines).toContain(
      `kept, tied to nothing of the run: Task: 1 — --sweep-untied is refused: ${refusal}`,
    );
  });

  it('names the objects past the most a sweep looks at, and what the run’s mute let run', () => {
    const lines = sweepListingLines(
      {
        ...TIED,
        notLooked: ['Obj1__c', 'Obj2__c'],
        muted: {
          silenced: [
            { objectApiName: 'Case', kind: 'flow', name: 'Case asset', permission: 'Bypass' },
          ],
          stillRan: [
            { objectApiName: 'Case', kind: 'trigger', name: 'CaseTrigger', why: 'noBypass' },
          ],
        },
      },
      'TGT',
    );

    expect(lines).toContain('not looked at, past the 300 objects a sweep counts: Obj1__c, Obj2__c');
    expect(lines).toContain(
      "the run's mute kept 1 automation(s) quiet; what still ran may have made what is listed: CaseTrigger (Case)",
    );
  });

  it('counts nothing of an object past the bound, none of whose records goes', () => {
    const lines = sweepListingLines(
      {
        window: TIED.window,
        looked: ['Task', 'FeedItem'],
        found: [
          {
            objectApiName: 'Task',
            count: 2,
            names: ['Welcome call'],
            classes: { made: 2, madeOver: 0, late: 0, untied: 0 },
          },
          { objectApiName: 'FeedItem', count: 10_000, names: [], overBound: true },
        ],
        unread: [],
        handWork: [],
      },
      'TGT',
    );
    expect(lines).toContain(
      'it found 10002 or more record(s) and would delete 2 of them, children first; per object, all it found:',
    );
    expect(lines).toContain('  FeedItem: 10000 or more (over the bound: none would be deleted)');
  });

  describe('of a list where a record changed since the run', () => {
    /**
     * A reload's list on the trap org: thirty follow-up tasks tied to nothing
     * of the load, one of them edited by the load's own user after it, and a
     * feed item made for it.
     */
    const CHANGED: ForgeSweepListing = {
      window: TIED.window,
      looked: ['Contact', 'Task', 'FeedItem'],
      found: [
        {
          objectApiName: 'Task',
          count: 30,
          names: ['Trap follow-up'],
          classes: {
            made: 0,
            madeOver: 0,
            late: 0,
            untied: 30,
            changed: 1,
            changedIn: { untied: 1 },
          },
        },
        {
          objectApiName: 'FeedItem',
          count: 1,
          names: [],
          classes: { made: 1, madeOver: 0, late: 0, untied: 0 },
        },
      ],
      untied: { objects: [{ objectApiName: 'Task', count: 30 }] },
      late: [],
      unread: [],
      handWork: [],
    };

    it('counts it out of what it would delete, as the sweep keeps it: it said 31 of 31, and the reload kept one', () => {
      const lines = sweepListingLines(CHANGED, 'TGT', { sweepUntied: true });

      expect(lines).toContain(
        'it found 31 record(s) and would delete 30 of them, children first; per object, all it found:',
      );
      expect(lines).toContain(
        '  Task: 30 — 30 tied to nothing of the run, 1 of them changed since the run, kept (Trap follow-up, …)',
      );
      expect(lines.join('\n')).not.toContain('someone else');
    });

    it('says apart what someone else changed while the run was still writing, before and after', () => {
      const [tasks, feed] = CHANGED.found;
      const during: ForgeSweepListing = {
        ...CHANGED,
        found: [
          {
            ...tasks,
            classes: {
              made: 0,
              madeOver: 0,
              late: 0,
              untied: 30,
              changed: 3,
              changedIn: { untied: 3 },
              changedDuring: 2,
            },
          },
          feed,
        ],
      };
      expect(sweepListingLines(during, 'TGT', { sweepUntied: true })).toContain(
        '  Task: 30 — 30 tied to nothing of the run, 1 of them changed since the run, kept, ' +
          '2 of them changed by someone else while the run was still writing, kept (Trap follow-up, …)',
      );
      expect(
        sweepLines({
          status: 'partial',
          objects: [
            {
              objectApiName: 'Task',
              found: 30,
              deleted: 27,
              alreadyGone: 0,
              keptChanged: 3,
              keptChangedDuring: 2,
              refused: 0,
              reasons: [],
            },
          ],
          unread: [],
          handWork: [],
        }),
      ).toContain(
        '  Task: 27 deleted, 1 kept, changed since the run, ' +
          '2 kept, changed by someone else while the run was still writing of 30',
      );
    });

    it('counts it among what goes once what changed is included', () => {
      const lines = sweepListingLines(CHANGED, 'TGT', { sweepUntied: true, includeChanged: true });

      expect(lines).toContain(
        'it found 31 record(s) and would delete 31 of them, children first; per object, all it found:',
      );
      expect(lines).toContain(
        '  Task: 30 — 30 tied to nothing of the run, 1 of them changed since the run (Trap follow-up, …)',
      );
    });

    it('counts it out of what --sweep-untied takes of what it would delete, in a list read before a sweep', () => {
      expect(sweepListingLines(CHANGED, 'TGT', { sweepUntied: true }, true)).toContain(
        'of what it would delete, tied to nothing of the run, which --sweep-untied deletes: Task: 29',
      );
      expect(
        sweepListingLines(CHANGED, 'TGT', { sweepUntied: true, includeChanged: true }, true),
      ).toContain(
        'of what it would delete, tied to nothing of the run, which --sweep-untied deletes: Task: 30',
      );
    });
  });

  it('says it deletes none of what it found, of a sweep that keeps it all', () => {
    const lines = sweepListingLines(
      {
        window: TIED.window,
        looked: ['Task'],
        found: [
          {
            objectApiName: 'Task',
            count: 1,
            names: ['Late call'],
            classes: { made: 0, madeOver: 0, late: 1, untied: 0 },
          },
        ],
        unread: [],
        handWork: [],
        late: [{ objectApiName: 'Task', count: 1 }],
        untied: { objects: [] },
      },
      'TGT',
      {},
    );
    expect(lines).toContain(
      'it found 1 record(s) and would delete none of them; per object, all it found:',
    );
    expect(lines.join('\n')).not.toContain('delete 0 ');
  });
});

describe('sweepLines', () => {
  it('says what the sweep found and left, by class, with the option that takes each, its status unchanged', () => {
    const lines = sweepLines({
      status: 'success',
      objects: [],
      unread: [],
      handWork: [],
      left: [
        { class: 'late', objects: [{ objectApiName: 'Task', count: 1 }], option: '--sweep-late' },
        {
          class: 'untied',
          objects: [
            { objectApiName: 'Task', count: 5 },
            { objectApiName: 'Note', count: 2 },
          ],
          option: '--sweep-untied',
        },
      ],
    });

    expect(lines).toEqual([
      'sweep: SUCCESS',
      '  left, made late: Task: 1 (--sweep-late deletes them)',
      '  left, tied to nothing of the run: Task: 5, Note: 2 (--sweep-untied deletes them)',
    ]);
  });

  it('says gone, not left, what was taken along with the records of the run', () => {
    // Run for real on the trap org: "left, made late: DuplicateRecordItem: 25"
    // of duplicate items the org had deleted with their contacts.
    expect(
      sweepLines({
        status: 'success',
        objects: [],
        unread: [],
        handWork: [],
        left: [
          {
            class: 'untied',
            objects: [{ objectApiName: 'Task', count: 2 }],
            option: '--sweep-untied',
          },
        ],
        goneAlong: [
          { class: 'late', objects: [{ objectApiName: 'DuplicateRecordItem', count: 25 }] },
        ],
      }),
    ).toEqual([
      'sweep: SUCCESS',
      '  left, tied to nothing of the run: Task: 2 (--sweep-untied deletes them)',
      '  made late, no longer in the org once the records of the run were gone: DuplicateRecordItem: 25',
    ]);
  });

  it('says why the option takes nothing, when it is refused', () => {
    const refusal = 'Another run of this machine wrote to the target in this run’s window.';
    const lines = sweepLines({
      status: 'success',
      objects: [],
      unread: [],
      handWork: [],
      left: [
        {
          class: 'untied',
          objects: [{ objectApiName: 'Task', count: 3 }],
          option: '--sweep-untied',
          refusal,
        },
      ],
    });

    expect(lines).toContain(
      `  left, tied to nothing of the run: Task: 3 — --sweep-untied is refused: ${refusal}`,
    );
  });

  it('says what went once the records of the run that point at it were gone', () => {
    expect(
      sweepLines({
        status: 'success',
        objects: [
          {
            objectApiName: 'Asset',
            found: 1,
            deleted: 1,
            alreadyGone: 0,
            keptChanged: 0,
            refused: 0,
            reasons: [],
            afterRemoval: 1,
          },
        ],
        unread: [],
        handWork: [],
      }),
    ).toContain(
      '  Asset: 1 deleted (1 once the records of the run that point at them were gone) of 1',
    );
  });

  it('says what it left to go with the records of the run it hung from went with them, the removal deleting those', () => {
    // Live, a contact role made by hand under the run's contact went with the
    // contact the removal deleted, and the sweep said "1 already gone" alone,
    // as if someone else had taken it.
    expect(
      sweepLines({
        status: 'success',
        objects: [
          {
            objectApiName: 'OpportunityContactRole',
            found: 1,
            deleted: 0,
            alreadyGone: 1,
            keptChanged: 0,
            refused: 0,
            reasons: [],
            withRemoval: 1,
          },
        ],
        unread: [],
        handWork: [],
      }),
    ).toContain(
      '  OpportunityContactRole: 1 already gone (1 with the records of the run they hung from, ' +
        'as the removal deleted those: the org deleted them along) of 1',
    );
  });

  it('says apart what it deleted once the removal was through that hung from a record of the run the org did not take along', () => {
    // Said "once the records of the run that point at them were gone", a
    // contact role still under the run's contact, which the removal kept,
    // read as if the contact had pointed at it and gone.
    const sweep = (afterRemovalUnder: number) => ({
      status: 'success' as const,
      objects: [
        {
          objectApiName: 'OpportunityContactRole',
          found: 2,
          deleted: 2,
          alreadyGone: 0,
          keptChanged: 0,
          refused: 0,
          reasons: [],
          afterRemoval: 2,
          afterRemovalUnder,
        },
      ],
      unread: [],
      handWork: [],
    });

    expect(sweepLines(sweep(2))).toContain(
      '  OpportunityContactRole: 2 deleted (2 once the removal was through: the org had not ' +
        'deleted them along with the records of the run they hung from) of 2',
    );
    expect(sweepLines(sweep(1))).toContain(
      '  OpportunityContactRole: 2 deleted (1 once the records of the run that point at them ' +
        'were gone; 1 once the removal was through: the org had not deleted them along with the ' +
        'records of the run they hung from) of 2',
    );
  });

  it('says what it kept for records that stay under them, and which', () => {
    expect(
      sweepLines({
        status: 'partial',
        objects: [
          {
            objectApiName: 'Asset',
            found: 2,
            deleted: 1,
            alreadyGone: 0,
            keptChanged: 0,
            refused: 0,
            reasons: [],
            keptDependents: 1,
            heldBy: ['FeedItem'],
          },
        ],
        unread: [],
        handWork: [],
      }),
    ).toContain('  Asset: 1 deleted, 1 kept for records that stay (FeedItem) of 2');
  });

  it('says of what it kept unread that what hangs from it could not be read, not that a record holds it', () => {
    expect(
      sweepLines({
        status: 'partial',
        objects: [
          {
            objectApiName: 'Asset',
            found: 2,
            deleted: 1,
            alreadyGone: 0,
            keptChanged: 0,
            refused: 0,
            reasons: [],
            keptDependents: 1,
            heldUnread: 1,
          },
        ],
        unread: [],
        handWork: [],
      }),
    ).toContain('  Asset: 1 deleted, 1 kept (what hangs from it could not be read) of 2');
  });
});

/** One object's removal, every record deleted unless said otherwise. */
const removed = (
  objectApiName: string,
  planned: number,
  overrides: Partial<ForgeUndoObjectResult> = {},
): ForgeUndoObjectResult => ({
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
});

describe('the platform’s copies of a synced quote’s lines', () => {
  it('are named beside the object’s count once a removal took them: a plan of 2 lines ended in 4 of 4', () => {
    expect(removalLines('success', [removed('QuoteLineItem', 4, { platformCopies: 2 })])).toContain(
      '  QuoteLineItem: 4 deleted of 4 (2 the run wrote, and 2 the platform copied between the quote the run synced and its opportunity)',
    );
    expect(removalLines('success', [removed('Contact', 2)])).toContain('  Contact: 2 deleted of 2');
  });

  it('are counted by the preview, before anything is deleted', () => {
    const lines = clonePreviewLines(
      {
        planned: 4,
        objects: [
          {
            objectApiName: 'QuoteLineItem',
            planned: 4,
            toDelete: 4,
            alreadyGone: 0,
            changedSince: 0,
            keptChanged: 0,
            changedBy: {},
            undeletable: 0,
            notVisible: 0,
            unread: 0,
            platformCopies: 2,
            reasons: [],
          },
        ],
        userNames: {},
      },
      [],
      [],
      false,
    );
    expect(lines).toContain(
      '  QuoteLineItem: 4 to delete of 4 (2 the run wrote, and 2 the platform copied between the quote the run synced and its opportunity)',
    );
  });

  it('are said to come by the plan of a run that created a quote and its lines, before the removal reads them', () => {
    const quote = { objectApiName: 'Quote', ids: [fakeId('0Q0', 1)] };
    expect(
      quoteCopiesLines([{ objectApiName: 'QuoteLineItem', ids: [fakeId('0QL', 1)] }, quote]),
    ).toEqual([
      '  and the lines the platform copied between a quote the run synced and its opportunity, read as the removal begins and counted apart (--preview counts them)',
    ]);
    expect(quoteCopiesLines([{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }])).toEqual([]);
    expect(quoteCopiesLines([quote])).toEqual([]);
  });
});

describe('automationHeldLines', () => {
  const held = [
    removed('Quote', 1, {
      deleted: 0,
      keptDependents: 1,
      heldBy: ['QuoteLineItem'],
      heldByAutomation: 1,
      automationHolders: ['QuoteLineItem'],
    }),
    removed('Opportunity', 5, {
      deleted: 0,
      keptDependents: 5,
      heldBy: ['Quote'],
      heldByAutomation: 5,
      automationHolders: ['QuoteLineItem', 'Task'],
    }),
  ];

  it('names what the automation likely made that kept records of the run, and that --sweep takes it first', () => {
    expect(automationHeldLines(held, {})).toEqual([
      "6 record(s) of the run kept for records created under them during the run, as its user, likely by the target's automation (QuoteLineItem, Task): --sweep deletes them first (--sweep-list shows them); a record made by hand as the run's user under the run's records within a minute of them reads as the automation's, and one changed by hand before the run's last write as unchanged: check the names before a --sweep",
    ]);
  });

  it('says, with the sweep it offers, what that sweep takes that may not be the run’s, in the words the list read before a sweep says it', () => {
    // Live, a cut part's removal offered --sweep for a contact role made by
    // hand five seconds after the part: that sweep would have deleted it,
    // and only --sweep-list said so.
    const [line] = automationHeldLines(held, {});
    const listed = sweepListingLines(TIED, 'TGT').at(-1);

    expect(listed).toMatch(/: check the names before a --sweep$/);
    expect(line.endsWith(`(--sweep-list shows them); ${listed}`)).toBe(true);
  });

  it('says what holds them was created after the run’s last write when it was — the automation run late, or a person — never during the run', () => {
    const after = held.map((object) => ({
      ...object,
      heldByAutomationAfterRun: object.heldByAutomation,
    }));

    const [line] = automationHeldLines(after, {});

    expect(line).toMatch(
      /^6 record\(s\) of the run kept for records created under them as its user after the run's last write, within a minute of them, by the target's automation or by hand \(QuoteLineItem, Task\): --sweep deletes them first/,
    );
    expect(line).not.toContain('during the run');
    // Of a run cut and taken up, its own part's last write.
    expect(automationHeldLines(after, { inParts: true })[0]).toContain(
      "after the last write of the run's part that wrote them, within a minute of them",
    );
    // Some during the run, some after: each said.
    const some = [held[0], { ...held[1], heldByAutomationAfterRun: 2 }];
    expect(automationHeldLines(some, {})[0]).toContain(
      "created under them as its user during the run or, under 2 of them, after the run's last " +
        "write, within a minute of them, by the target's automation or by hand",
    );
  });

  it('names, for another part’s records this removal took up, that part’s own sweep, never this summary’s', () => {
    const after = held.map((object) => ({
      ...object,
      heldByAutomationAfterRun: object.heldByAutomation,
    }));

    const [line] = automationHeldLines(after, { inParts: true, part: 0 });
    const [swept] = automationHeldLines(after, { sweep: true, inParts: true, part: 0 });

    expect(line).toBe(
      '6 record(s) of the run\'s part 0 (its summary\'s "part") kept for records created under ' +
        "them as its user after that part's last write, within a minute of them, by the target's " +
        'automation or by hand (QuoteLineItem, Task): a sweep of this summary looks in its own ' +
        "part's window alone, and leaves them; --remove of part 0's summary with --sweep deletes " +
        "them first (--remove of part 0's summary with --sweep-list shows them; a record made by " +
        "hand as the run's user under the run's records within a minute of them reads as the " +
        "automation's, and one changed by hand before the run's last write as unchanged: check " +
        'the names before it), or delete them by hand, then run the removal again; --preview ' +
        'says what of it their delete leaves changed since, which --include-changed deletes',
    );
    expect(swept).toContain(
      "this removal's sweep looked in its own part's window alone, and did not see them; " +
        "--remove of part 0's summary with --sweep deletes them first",
    );
    expect(swept).not.toContain('the sweep left them');
  });

  it('says that a sweep lets what hangs from them through a relationship the org deletes along go with them, never that it takes it first', () => {
    // Live, a removal said "--sweep takes them first" of a contact role made
    // by hand under the run's contact: the sweep left it to go with the
    // contact, which the removal deleted, and found it gone.
    const along = held.map((object) => ({
      ...object,
      heldByAutomationAlong: object.heldByAutomation,
    }));

    const [line] = automationHeldLines(along, {});

    expect(line).toContain(
      "(QuoteLineItem, Task): --sweep deletes them with the run's records they hang from: the " +
        'removal deletes those, and the org deletes them along (--sweep-list shows them); ',
    );
    expect(line).not.toContain('first');
    // Some of each: each said.
    const some = [held[0], { ...held[1], heldByAutomationAlong: 5 }];
    expect(automationHeldLines(some, {})[0]).toContain(
      "--sweep deletes them first, but for those under 5 of the run's records, deleted with " +
        'them: the removal deletes those, and the org deletes them along (--sweep-list shows ' +
        'them)',
    );
    // Of another part's records, that part's own sweep.
    expect(automationHeldLines(along, { inParts: true, part: 0 })[0]).toContain(
      "--remove of part 0's summary with --sweep deletes them with the run's records they hang " +
        'from: the removal deletes those, and the org deletes them along (--remove of part 0',
    );
  });

  it('says why a removal that swept left them, and what takes them', () => {
    expect(automationHeldLines(held, { sweep: true })[0]).toContain(
      'the sweep left them — --sweep-list says why; --sweep-late deletes those it lists as late',
    );
  });

  it('offers no sweep a removal could not run, for want of the window the run wrote in', () => {
    // Live, the removal of a run's journal said "--sweep takes them first" of
    // a role made by hand between its two parts, and --sweep-list of the same
    // journal answered "cannot tell the window the run wrote in".
    const [line] = automationHeldLines(held, { windowUntold: true });

    expect(line).toBe(
      '6 record(s) of the run kept for records created under them as its user, within a minute ' +
        "of them, likely by the target's automation (QuoteLineItem, Task): a sweep cannot delete " +
        'them, as it cannot tell the window the run wrote in now — delete them by hand, then run ' +
        'the removal again; --preview says what of it their delete leaves changed since, which ' +
        '--include-changed deletes',
    );
    expect(line).not.toContain('--sweep');
    expect(line).not.toContain('during the run');
  });

  it('says nothing when no record was so kept: what holds then is no one’s to guess', () => {
    expect(
      automationHeldLines(
        [removed('Contact', 2, { deleted: 1, keptDependents: 1, heldBy: ['Case'] })],
        {},
      ),
    ).toEqual([]);
  });
});

describe('heldByPartsLines', () => {
  /** A role holds the cut part's opportunity; the account goes with a contact that stays; the org refused an order. */
  const objects = [
    removed('OrderItem', 1, {
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Order'],
      heldByRefused: 1,
      refusedHolders: ['Order'],
    }),
    removed('Opportunity', 1, {
      deleted: 0,
      keptDependents: 1,
      heldBy: ['OpportunityContactRole'],
      heldByAutomation: 1,
      automationHolders: ['OpportunityContactRole'],
    }),
    removed('Account', 1, { deleted: 0, keptDependents: 1, heldBy: ['Contact'] }),
  ];
  const { heldByAutomation, automationHolders } = objects[1];
  const byPart = {
    own: [{}, {}, {}],
    others: [{ part: 0, objects: [{}, { heldByAutomation, automationHolders }, {}] }],
  };

  it('says once, for the whole run, what it kept for records that stay or for one the org refused, then part by part what the automation holds', () => {
    const lines = heldByPartsLines(objects, byPart, { inParts: true, includeChanged: false });

    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(
      /^1 record\(s\) of the run kept for records that stay \(Contact\): --include-changed deletes them/,
    );
    expect(lines[1]).toMatch(
      /^1 record\(s\) of the run kept, as they go with records of the run the org refused \(Order\): --include-changed deletes none of them; settle what is said under Order/,
    );
    expect(lines[2]).toMatch(/^1 record\(s\) of the run's part 0 .*--remove of part 0's summary/);
  });

  it('is what a removal of a run in one part says, when there are no parts', () => {
    const asked = { includeChanged: false };
    expect(heldByPartsLines(objects, undefined, asked)).toEqual(
      automationHeldLines(objects, asked),
    );
  });
});
