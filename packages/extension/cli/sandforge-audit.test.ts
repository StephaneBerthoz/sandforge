import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditLogEntry } from '@sandforge/shared';
import { tallyInForce } from '../src/core/connection/requestTally.js';
import { memoryPermissionOrg } from '../src/test/memoryPermissionOrg.js';
import { muteOrgOf } from '../src/modules/forge/AutomationMuteLease.js';

import { ANOTHER_PID } from '../src/test/otherProcesses.js';
import {
  countsLine,
  main,
  namesOrg,
  parseArgs,
  runLine,
  takeBackLine,
  type LeftDeps,
} from './sandforge-audit.js';
import { appendDiskAuditEntry } from '../src/modules/audit/diskAuditTrail.js';
import {
  cloneKilledDuringCall,
  cloneRan,
  envSeeded,
  fakeId,
  frozenLoad,
  muteJournal,
  removedFromJournal,
  replayed,
  runFile,
  usersRun,
} from '../src/modules/audit/orgInventory.fixtures.js';
import { indexLoad, sasMarkOf } from '../src/modules/frozendataset/otherSasLoads.js';
import { readOrgInventory } from '../src/modules/audit/orgInventory.js';
import { journalRemovalPlan } from '../src/modules/forge/cloneRunRemovals.js';
import { nodeRunJournal } from '../src/modules/forge/ForgeRunJournal.js';
import { lockForgeRun } from '../src/modules/forge/ForgeRunLock.js';
import { organizationKey } from '../src/modules/checkpoint/OrgCheckpointStore.js';
import {
  parseRemoveArgs as cloneRemoveArgs,
  removalPlan,
  runSummaryOfFile,
} from './sandforge-clone.js';
import { parseRemoveArgs as seedRemoveArgs } from './sandforge-seed.js';
import { parseRemoveArgs as syncRemoveArgs } from './sandforge-sync.js';
import { parseArgs as frozenArgs } from './sandforge-frozen.js';
import { parseArgs as usersArgs } from './sandforge-users.js';
import { parseArgs as envArgs } from './sandforge-env.js';
import { parseArgs as checkpointArgs } from './sandforge-checkpoint.js';

const TARGET = '00D000000000001AAA';
const OTHER = '00D000000000002AAA';

const entry = (over: Partial<AuditLogEntry> = {}): AuditLogEntry => ({
  id: 'e-1',
  action: 'seed_execute',
  module: 'seed',
  orgId: TARGET,
  orgAlias: 'TGT',
  outcome: 'success',
  objects: [
    { objectApiName: 'Account', created: 3, updated: 0, deleted: 0, failed: 1 },
    { objectApiName: 'Contact', created: 9, updated: 0, deleted: 0, failed: 0 },
  ],
  details: {},
  timestamp: '2026-12-01T10:00:00.000Z',
  ...over,
});

class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${code}`);
  }
}

let dir: string;
let out: string;
let err: string;
const before = process.env['SANDFORGE_JOURNAL_DIR'];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-audit-cli-'));
  process.env['SANDFORGE_JOURNAL_DIR'] = dir;
  out = '';
  err = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    out += chunk;
    return true;
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    err += chunk;
    return true;
  }) as never);
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Exited(code);
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  if (before === undefined) delete process.env['SANDFORGE_JOURNAL_DIR'];
  else process.env['SANDFORGE_JOURNAL_DIR'] = before;
  rmSync(dir, { recursive: true, force: true });
});

const argv = (...words: string[]): string[] => ['node', 'sandforge-audit.ts', ...words];

/** Record runs as the commands record them, in the test's journal folder. */
function recorded(...runs: Array<[AuditLogEntry, 'cli' | 'mcp' | 'pipeline']>): void {
  for (const [run, surface] of runs) appendDiskAuditEntry(join(dir, 'audit'), run, surface);
}

describe('parseArgs', () => {
  it('reads the org, the module, the limit and --json, twenty runs by default', () => {
    expect(parseArgs(argv())).toEqual({ limit: 20, json: false });
    expect(parseArgs(argv('--org', 'TGT', '--module', 'seed', '--limit', '5', '--json'))).toEqual({
      org: 'TGT',
      module: 'seed',
      limit: 5,
      json: true,
    });
  });

  it('refuses a limit that is not a whole number from 1, and a flag it does not read, exit 2', () => {
    expect(() => parseArgs(argv('--limit', '0'))).toThrow(new Exited(2));
    expect(err).toContain('--limit takes a whole number from 1.');
    expect(() => parseArgs(argv('--target', 'TGT'))).toThrow(new Exited(2));
  });
});

describe('namesOrg', () => {
  it('matches the alias the entry named the org with, or its own id in fifteen letters or eighteen', () => {
    expect(namesOrg(entry(), 'TGT')).toBe(true);
    expect(namesOrg(entry(), TARGET)).toBe(true);
    expect(namesOrg(entry(), TARGET.slice(0, 15))).toBe(true);
    expect(namesOrg(entry(), OTHER)).toBe(false);
    expect(namesOrg(entry(), 'SRC')).toBe(false);
  });

  it('matches a run filed under an alias alone by the org that alias has named since, its line saying so', () => {
    const filed = entry({ orgId: 'TGT', likelyOrgId: OTHER });
    expect(namesOrg(filed, OTHER)).toBe(true);
    expect(namesOrg(filed, 'TGT')).toBe(true);
    expect(namesOrg(filed, TARGET)).toBe(false);
    expect(runLine(filed)).toMatch(
      new RegExp(
        ` TGT   .* · filed under its alias alone, which has named ${OTHER}, maybe not then$`,
      ),
    );
    expect(runLine(entry())).not.toContain('alias');
  });
});

describe('runLine', () => {
  it('says when, from where, what, how it ended and on which org, and its counts summed', () => {
    expect(runLine({ ...entry(), surface: 'mcp' })).toBe(
      '2026-12-01 10:00:00 UTC mcp      seed_execute       success    TGT   12 created · 1 failed, 2 object(s)',
    );
    expect(countsLine(entry({ objects: [] }))).toBe('nothing written');
  });

  it('adds what the target did after the run, as its entry keeps it, or that it was not observed', () => {
    const orgReaction = {
      made: [{ objectApiName: 'Task', count: 20 }],
      late: [],
      untied: [],
      jobs: [{ jobType: 'Queueable', status: 'Failed', count: 1, errors: 1 }],
      looked: 50,
      notLooked: 0,
    };
    expect(runLine({ ...entry({ orgReaction }), surface: 'cli' })).toBe(
      '2026-12-01 10:00:00 UTC cli      seed_execute       success    TGT   12 created · 1 failed, ' +
        '2 object(s) · after: Task: 20 made by automation, 1 Apex job(s) (1 failed)',
    );
    expect(
      runLine({
        ...entry({ orgReaction: { ...orgReaction, made: [], jobs: [], notObserved: 'stopped' } }),
        surface: 'cli',
      }),
    ).toMatch(/ · after: not observed$/);
  });

  it('says the records the org took back with what the run deleted apart from the deleted', () => {
    expect(
      countsLine(
        entry({
          action: 'users_apply',
          objects: [
            {
              objectApiName: 'PermissionSetAssignment',
              created: 0,
              updated: 0,
              deleted: 1,
              failed: 0,
            },
            {
              objectApiName: 'PermissionSetLicenseAssign',
              created: 0,
              updated: 0,
              deleted: 0,
              failed: 0,
              goneWithTheRun: 1,
            },
          ],
        }),
      ),
    ).toBe('1 deleted · 1 taken back by the org with them, 2 object(s)');
  });

  it('names a deployment by its Id and where the org says its end, never as nothing written', () => {
    const deployment = (over: Partial<AuditLogEntry>) =>
      entry({ action: 'metadata_deploy', module: 'compare', objects: [], ...over });
    const details = { deployId: '0Af000000000002AAA' };
    const where = 'deployment 0Af000000000002AAA, in Setup > Deployment Status';

    expect(runLine({ ...deployment({ outcome: 'unsettled', details }), surface: 'cli' })).toBe(
      `2026-12-01 10:00:00 UTC cli      metadata_deploy    unsettled  TGT   ${where}`,
    );
    expect(countsLine(deployment({ details }))).toBe(where);
    expect(
      countsLine(
        deployment({
          details,
          objects: [
            { objectApiName: 'ApexClass', created: 1, updated: 1, deleted: 0, failed: 0 },
            { objectApiName: 'Layout', created: 0, updated: 1, deleted: 0, failed: 0 },
          ],
        }),
      ),
    ).toBe(`1 created · 2 updated, 2 object(s) · ${where}`);
    // Let go before the org gave its Id, and one stopped before it was sent.
    expect(countsLine(deployment({ outcome: 'unsettled', details: {} }))).toBe(
      'deployment, no Id kept, in Setup > Deployment Status',
    );
    expect(countsLine(deployment({ outcome: 'stopped', details: {} }))).toBe('nothing deployed');
  });

  it('says what a restore brought back from the recycle bin, though it wrote nothing', () => {
    const contacts = { objectApiName: 'Contact', created: 0, updated: 0, deleted: 0, failed: 0 };
    expect(countsLine(entry({ objects: [{ ...contacts, broughtBack: 800 }] }))).toBe(
      '800 brought back from the recycle bin, 1 object(s)',
    );
    const stopped = entry({
      objects: [{ ...contacts, broughtBack: 200 }],
      details: { broughtBackAtLeast: true },
    });
    expect(countsLine(stopped)).toBe('at least 200 brought back from the recycle bin, 1 object(s)');
  });

  it('names the code a run was stopped under', () => {
    expect(
      runLine({
        ...entry({ outcome: 'stopped', objects: [], details: { code: 'X' } }),
        surface: 'cli',
      }),
    ).toContain('stopped (X)');
  });
});

describe('main', () => {
  it("lists the runs of the org asked, newest first, from this machine's trail", async () => {
    recorded(
      [entry({ id: 'a', timestamp: '2026-12-01T10:00:00.000Z' }), 'cli'],
      [entry({ id: 'b', orgId: OTHER, orgAlias: 'OTHER' }), 'cli'],
      [
        entry({
          id: 'c',
          action: 'sync_execute',
          module: 'sync',
          timestamp: '2026-12-02T10:00:00.000Z',
        }),
        'pipeline',
      ],
    );

    await main(argv('--org', 'TGT'));

    const lines = out.trim().split('\n');
    expect(lines[0]).toMatch(
      /^2 of the 2 run\(s\) recorded for TGT, as .*trail\.jsonl keeps them, newest first:$/,
    );
    expect(lines[1]).toMatch(/^2026-12-02 10:00(?::00)? UTC/);
    expect(lines.slice(1).map((line) => line.split(/ +/)[3])).toEqual(['pipeline', 'cli']);
  });

  it('gives the entries as JSON, a module alone, as many as asked', async () => {
    recorded(
      [entry({ id: 'a', timestamp: '2026-12-01T10:00:00.000Z' }), 'cli'],
      [entry({ id: 'b', timestamp: '2026-12-02T10:00:00.000Z' }), 'mcp'],
      [entry({ id: 'c', module: 'sync', action: 'sync_execute' }), 'cli'],
    );

    await main(argv('--module', 'seed', '--limit', '1', '--json'));

    const answer = JSON.parse(out) as { total: number; entries: AuditLogEntry[]; module: string };
    expect(answer).toMatchObject({ module: 'seed', total: 2 });
    expect(answer.entries.map((e) => [e.id, e.surface])).toEqual([['b', 'mcp']]);
  });

  it('says where it looked and where the panel’s runs are when the trail holds none, exit 0', async () => {
    await main(argv('--org', 'TGT'));

    expect(out).toContain('No run for TGT is recorded in');
    expect(out).toContain('Reports -> Audit trail');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('says a trail it cannot read, by its path and the reason, and exits 1: it said no run was recorded, exit 0', async () => {
    // A file that is there and cannot be read: one owned by another user, or,
    // as here on every system, a folder in its place.
    mkdirSync(join(dir, 'audit', 'trail.jsonl'), { recursive: true });

    await main(argv('--org', 'TGT'));

    expect(out).not.toContain('No run');
    expect(err).toContain(`${join(dir, 'audit', 'trail.jsonl')} could not be read (EISDIR)`);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  it('says it in the JSON too, beside what it read', async () => {
    mkdirSync(join(dir, 'audit', 'trail.jsonl'), { recursive: true });

    await main(argv('--json'));

    expect(JSON.parse(out)).toMatchObject({
      total: 0,
      unread: { file: join(dir, 'audit', 'trail.jsonl'), code: 'EISDIR' },
    });
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });
});

describe('--left: parseArgs', () => {
  it('reads --left, --recount, --max-requests and --out, each only where it means something', () => {
    expect(
      parseArgs(
        argv('--org', 'TGT', '--left', '--recount', '--max-requests', '9', '--out', 'left.md'),
      ),
    ).toEqual({
      org: 'TGT',
      limit: 20,
      json: false,
      left: true,
      recount: true,
      maxRequests: 9,
      out: 'left.md',
    });
  });

  it('reads --sas-dir once a folder', () => {
    expect(
      parseArgs(argv('--org', 'TGT', '--left', '--sas-dir', 'one', '--sas-dir', 'two')).sasDirs,
    ).toEqual(['one', 'two']);
  });

  it.each([
    [['--org', 'TGT', '--sas-dir', 'one'], '--sas-dir names a sas --left reads the loads of'],
    [['--org', 'TGT', '--left', '--sas-dir'], '--sas-dir'],
    [
      ['--org', 'TGT', '--left', '--release-mute', '--sas-dir', 'one'],
      '--sas-dir is not taken with it.',
    ],
    [['--left'], '--left lists what was left in one org: give --org <alias>.'],
    [['--org', 'TGT', '--left', '--limit', '5'], '--limit is not taken with it.'],
    [['--org', 'TGT', '--recount'], '--recount reads what --left lists: give --left with it.'],
    [
      ['--org', 'TGT', '--left', '--max-requests', '5'],
      '--max-requests is the budget of --recount',
    ],
    // Loading the org is counted: a bound it may take whole reads nothing.
    [
      ['--org', 'TGT', '--left', '--recount', '--max-requests', '7'],
      '--max-requests 7 leaves nothing to read: connecting to the org is counted in it. Give 8 or more',
    ],
    [['--org', 'TGT', '--out', 'left.md'], '--out writes what --left lists'],
    [['--org', 'TGT', '--left', '--out', 'left.json'], 'name a .md file'],
  ])('refuses %j, exit 2', (words, said) => {
    expect(() => parseArgs(argv(...words))).toThrow(new Exited(2));
    expect(err).toContain(said);
  });
});

describe('--left', () => {
  const ORG = TARGET;
  let sas: string;
  let leases: string;
  let session: {
    sent: string[];
    query: (
      soql: string,
    ) => Promise<{ totalSize: number; records: Array<Record<string, unknown>> }>;
  };

  /** sf and this user's folders, the test's own. */
  const deps = (over: Partial<LeftDeps> = {}): LeftDeps => ({
    organizationIdOf: () => Promise.resolve(ORG),
    sessionOf: () => Promise.resolve(session),
    sasDirs: () => [sas],
    muteLeasesDir: () => leases,
    ...over,
  });

  beforeEach(() => {
    sas = join(dir, 'sas');
    leases = join(dir, 'mute-leases');
    session = {
      sent: [],
      query: (soql) => {
        session.sent.push(soql);
        // Every record is there but the second contact, deleted by hand.
        const records = [...soql.matchAll(/'([A-Za-z0-9]{18})'/g)]
          .map((match) => match[1] ?? '')
          .filter((id) => id !== fakeId('003', 2))
          .map((id) => ({ Id: id, LastModifiedDate: '2026-12-01T10:05:00.000+0000' }));
        return Promise.resolve({ totalSize: records.length, records });
      },
    };
  });

  afterEach(() => {
    process.exitCode = undefined;
  });

  /** What a day of runs left in the org on this machine: a seed, a sync, a clone, and a Frozen load. */
  async function aDayOfRuns(): Promise<{ seed: string; sync: string; clone: string }> {
    const target = { targetOrgId: ORG, targetAlias: 'TGT', targetOrganizationId: ORG };
    const seed = runFile(dir, 'seed-runs', 'seed-1', target, [
      ['Contact', [fakeId('003', 1), fakeId('003', 2)]],
    ]);
    const sync = runFile(dir, 'sync-runs', 'sync-1', target, [['Case', [fakeId('500', 1)]]]);
    const clone = await cloneRan(dir, 'clone-1', ORG, [['Account', fakeId('001', 1)]]);
    frozenLoad(sas, ORG, { 'ref-1': fakeId('001', 2) });
    return { seed, sync, clone };
  }

  it('lists each run left in the org with the line that takes it back, and exits 1', async () => {
    const { seed, clone } = await aDayOfRuns();

    await main(argv('--org', 'TGT', '--left'), deps());

    expect(out).toContain(
      `What SandForge left in TGT, as this machine keeps it in ${dir}, newest first.`,
    );
    expect(out).toContain('Reports -> In this org lists them with these.');
    expect(out).toContain('left: Contact 2');
    expect(out).toContain(
      `delete: ${takeBackLine({ tool: 'seed', words: ['--remove', seed, '--target', 'TGT', '--preview'] })}`,
    );
    expect(out).toContain(
      `delete: ${takeBackLine({ tool: 'clone', words: ['--remove', clone, '--target', 'TGT', '--preview'] })}`,
    );
    expect(out).toContain('Left: 4 run(s), 5 record(s).');
    expect(process.exitCode).toBe(1);
  });

  it('says of the line of a sync that it deletes or gives back, and of a users run that it undoes', async () => {
    const { sync } = await aDayOfRuns();
    usersRun(dir, ORG, 1, [{ id: fakeId('0Pa', 1), what: 'permissionSet' }]);

    await main(argv('--org', 'TGT', '--left'), deps());

    const said = out.split('\n').map((line) => line.trim());
    expect(said).toContain(
      `delete or give back: ${takeBackLine({ tool: 'sync', words: ['--remove', sync, '--target', 'TGT', '--preview'] })}`,
    );
    expect(said).toContain(
      `undo: ${takeBackLine({ tool: 'users', words: ['remove', '--org', 'TGT', '--run', '1'] })}`,
    );
  });

  it('says of the line of an Autopilot run that it deletes, though it is the removal of a sync', async () => {
    const target = { targetOrgId: ORG, targetAlias: 'TGT', targetOrganizationId: ORG };
    const file = runFile(dir, 'autopilot-runs', 'sandforge-autopilot-1', target, [
      ['Account', [fakeId('001', 1)]],
    ]);

    await main(argv('--org', 'TGT', '--left', '--module', 'autopilot'), deps());

    const said = out.split('\n').map((line) => line.trim());
    expect(said).toContain(
      `delete: ${takeBackLine({ tool: 'sync', words: ['--remove', file, '--target', 'TGT', '--preview'] })}`,
    );
    expect(out).not.toContain('Not tracked');
    expect(out).toContain('Left: 1 run(s), 1 record(s).');
  });

  it('says under a take-back line that ends with --preview that it only previews, and that the same line without it runs the removal', async () => {
    await aDayOfRuns();

    await main(argv('--org', 'TGT', '--left'), deps());

    const lines = out.split('\n');
    const takes = lines.flatMap((line, i) => (line.includes('delete: ') ? [i] : []));
    expect(takes.length).toBeGreaterThan(0);
    for (const i of takes) {
      expect(lines[i]).toContain('--preview');
      expect(lines[i + 1]?.trim()).toBe(
        '--preview: this line only previews the removal, writing nothing; the same line ' +
          'without --preview runs it',
      );
    }
  });

  it('gives a clone whose last removal kept records changed since the run --include-changed, and says what it takes', async () => {
    const clone = await cloneRan(dir, 'clone-1', ORG, [
      ['Account', fakeId('001', 1)],
      ['Contact', fakeId('003', 1)],
    ]);
    await removedFromJournal(dir, clone, [fakeId('001', 1)], {
      status: 'partial',
      keptChanged: 1,
    });

    await main(argv('--org', 'TGT', '--left'), deps());

    expect(out).toContain('its last removal ended partial, 1 change(s) kept');
    expect(out).toContain(
      `delete: ${takeBackLine({ tool: 'clone', words: ['--remove', clone, '--target', 'TGT', '--preview', '--include-changed'] })}`,
    );
    expect(out).toContain(
      '--include-changed: records changed since the run are deleted too, and what was added to them since',
    );
  });

  it('says nothing is left, exit 0, once the runs were taken back', async () => {
    runFile(
      dir,
      'seed-runs',
      'seed-1',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [['Contact', [fakeId('003', 1)]]],
      {
        removal: {
          undo: {
            removedAt: '2026-12-02T10:00:00.000Z',
            deleted: 1,
            alreadyGone: 0,
            kept: 0,
            refused: 0,
          },
        },
      },
    );
    const clone = await cloneRan(dir, 'clone-1', ORG, [['Account', fakeId('001', 1)]]);
    await removedFromJournal(dir, clone, []);

    await main(argv('--org', 'TGT', '--left'), deps());

    expect(out).toContain('Nothing left in TGT, as this machine keeps it.');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('says so from a folder no repository holds too, where it said none was found and exited 1', async () => {
    // Exit 1 is what a pipeline reads as something left in the org.
    vi.spyOn(process, 'cwd').mockReturnValue(dir);

    await main(argv('--org', 'TGT', '--left'), deps());

    expect(out).toContain('Nothing left in TGT, as this machine keeps it.');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('says a clone at work runs now, with no line that takes it back, and ends on 3, never on nothing left', async () => {
    const clone = await cloneRan(dir, 'clone-1', ORG, [['Account', fakeId('001', 1)]], false);
    const held = lockForgeRun(clone, { journalId: 'clone-1', ranFrom: 'commandLine' });

    await main(argv('--org', 'TGT', '--left'), deps());
    if ('lock' in held) held.lock.release();

    expect(out).toContain('running now: nothing of it is deleted while it runs');
    expect(out).not.toMatch(/(?:take back|delete):/);
    // What it leaves is not known yet: never nothing, never exit 0.
    expect(out).not.toContain('Nothing left in TGT, as this machine keeps it.');
    expect(out).toContain(
      'Nothing left in TGT was found apart from 1 run(s) running now: what they leave is known once they end.',
    );
    expect(process.exitCode).toBe(3);
  });

  it('exits 1 on a clone killed during its first call, and says its removal looks for the call’s rows', async () => {
    const clone = await cloneKilledDuringCall(dir, 'clone-1', ORG, {
      objectApiName: 'Account',
      rows: 200,
      at: '2026-12-02T09:01:30.000Z',
    });

    await main(argv('--org', 'TGT', '--left'), deps());

    expect(out).toContain(
      'stopped during a call of 200 Account row(s), 2026-12-02 09:01 UTC, whose answer never came ' +
        'back: its removal looks for those rows in the org first',
    );
    expect(out).not.toContain('--sweep-list');
    expect(out).toContain(
      `delete: ${takeBackLine({ tool: 'clone', words: ['--remove', clone, '--target', 'TGT', '--preview'] })}`,
    );
    expect(out).toContain('Left: 1 run(s), 0 record(s).');
    expect(process.exitCode).toBe(1);
    // The line is one the removal takes: the journal names no record, and is read.
    const summary = await runSummaryOfFile(clone, readFileSync(clone, 'utf8'), 'TGT');
    expect(summary).not.toHaveProperty('refusal');
  });

  it('exits 1 on what the replays of a checkpoint left, with the line that deletes them', async () => {
    const checkpointId = 'ck-20261110-091400-a1b2';
    replayed(dir, OTHER, checkpointId, ORG, {
      Account: Array.from({ length: 37 }, (_, i) => fakeId('001', i + 1)),
    });

    await main(argv('--org', 'TGT', '--left'), deps());

    expect(out).toContain('left: Account 37');
    const line = {
      tool: 'checkpoint' as const,
      words: ['replay', '--checkpoint', checkpointId, '--target', 'TGT', '--remove', '--preview'],
    };
    expect(out).toContain(`delete: ${takeBackLine(line)}`);
    expect(checkpointArgs(argv(...line.words))).toMatchObject({
      replay: { action: 'remove', checkpoint: checkpointId, target: 'TGT', preview: true },
    });
    expect(process.exitCode).toBe(1);
  });

  it('gives the replays of a checkpoint kept with --store, that store given, the line that names it', async () => {
    const checkpointId = 'ck-20261110-091400-a1b2';
    const store = join(dir, 'kept elsewhere');
    frozenLoad(
      join(store, '.replays', organizationKey(OTHER), checkpointId),
      organizationKey(ORG),
      { 'Account:1': fakeId('001', 1) },
    );

    await main(argv('--org', 'TGT', '--left', '--sas-dir', store), deps());

    const line = {
      tool: 'checkpoint' as const,
      words: [
        'replay',
        '--checkpoint',
        checkpointId,
        '--target',
        'TGT',
        '--store',
        store,
        '--remove',
        '--preview',
      ],
    };
    expect(out).toContain(`delete: ${takeBackLine(line)}`);
    expect(out).not.toContain('--config naming the Frozen configuration');
    expect(checkpointArgs(argv(...line.words))).toMatchObject({
      storeRoot: store,
      storeNamed: true,
      replay: { action: 'remove', checkpoint: checkpointId, target: 'TGT', preview: true },
    });
  });

  it('says nothing left, exit 0, once the replay of a checkpoint is taken back whole, its load in the index read with it', async () => {
    const checkpointId = 'ck-20261110-091400-a1b2';
    const folder = replayed(dir, OTHER, checkpointId, ORG, { Account: [fakeId('001', 1)] });
    // The line the load of the replay adds to the index, as the Frozen command adds it.
    indexLoad(dir, {
      organizationId: ORG,
      sas: sasMarkOf(folder),
      startedAt: '2026-12-02T14:59:00.000Z',
      endedAt: '2026-12-02T15:00:00.000Z',
    });

    await main(argv('--org', 'TGT', '--left'), deps());
    expect(out).toContain('left: Account 1');
    expect(out).not.toContain('Not read');
    expect(process.exitCode).toBe(1);

    replayed(dir, OTHER, checkpointId, ORG, { Account: [] });
    out = '';
    process.exitCode = undefined;
    await main(argv('--org', 'TGT', '--left'), deps());

    expect(out).toContain('Nothing left in TGT, as this machine keeps it.');
    expect(out).not.toContain('Not read');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('never says nothing is left when sf could not give the Organization Id: nothing found by the name alone, exit 3', async () => {
    await cloneRan(dir, 'clone-1', ORG, [['Account', fakeId('001', 1)]]);

    await main(
      argv('--org', 'TGT', '--left'),
      deps({
        organizationIdOf: () => Promise.reject(new Error('No authorization information found')),
      }),
    );

    expect(out).not.toContain('Nothing left');
    expect(out).toContain(
      'Nothing found under the name TGT alone: what is filed under its Organization Id was not looked for.',
    );
    expect(process.exitCode).toBe(3);

    // The way it names: the org's own id finds the clone.
    out = '';
    process.exitCode = undefined;
    await main(argv('--org', ORG, '--left'), deps());
    expect(out).toContain('clone-1');
    expect(process.exitCode).toBe(1);
  });

  it('exits 3 when a store could not be read and nothing left was found in the others', async () => {
    const folder = join(dir, 'env', organizationKey(ORG), 'broken');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'state.json'), '{ not json');

    await main(argv('--org', 'TGT', '--left'), deps());

    expect(out).toContain(
      `Not read: env in ${join(dir, 'env')} (does not parse): what it holds is not listed.`,
    );
    expect(process.exitCode).toBe(3);
  });

  it('exits 3 on a Frozen load kept in another sas, and reads it once --sas-dir names it', async () => {
    const other = join(dir, 'another sas');
    frozenLoad(other, ORG, { 'ref-1': fakeId('001', 1) });
    indexLoad(dir, {
      organizationId: ORG,
      sas: sasMarkOf(other),
      endedAt: '2026-12-03T08:00:00.000Z',
    });

    await main(argv('--org', 'TGT', '--left'), deps());

    expect(out).toContain('Nothing left in TGT was found in what was read; what was not is below.');
    expect(out).toContain(
      'Not read: Frozen loads into the org are recorded in 1 other sas folder(s), the last on ' +
        '2026-12-03 08:00 UTC, and what they created is not listed: --sas-dir <folder> reads',
    );
    expect(out).not.toContain('another sas');
    expect(process.exitCode).toBe(3);

    out = '';
    process.exitCode = undefined;
    await main(argv('--org', 'TGT', '--left', '--sas-dir', other), deps());
    expect(out).toContain('left: Account 1');
    expect(out).not.toContain('Not read');
    expect(process.exitCode).toBe(1);
  });

  it('refuses a --sas-dir that is not there, exit 2, where it read as a sas with nothing left', async () => {
    await expect(
      main(argv('--org', 'TGT', '--left', '--sas-dir', join(dir, 'mistyped')), deps()),
    ).rejects.toThrow(new Exited(2));

    expect(err).toContain(`--sas-dir ${join(dir, 'mistyped')}: no such folder.`);
    expect(out).toBe('');
  });

  it('looks under the alias alone, and says so, when sf cannot give the Organization Id', async () => {
    runFile(dir, 'seed-runs', 'by-alias', { targetOrgId: 'TGT' }, [
      ['Contact', [fakeId('003', 1)]],
    ]);
    runFile(dir, 'seed-runs', 'by-id', { targetOrgId: ORG, targetOrganizationId: ORG }, [
      ['Contact', [fakeId('003', 2)]],
    ]);

    await main(
      argv('--org', 'TGT', '--left'),
      deps({
        organizationIdOf: () => Promise.reject(new Error('No authorization information found')),
      }),
    );

    expect(err).toContain(
      'sf could not give the Organization Id of TGT (No authorization information found).',
    );
    expect(out).toContain(
      'the runs filed under it are not looked for, only those filed under TGT.',
    );
    expect(out).toContain('by-alias');
    expect(out).not.toContain('by-id');
  });

  it('prints as JSON what it lists, with no record Id, no username and no Organization Id', async () => {
    await aDayOfRuns();
    usersRun(dir, ORG, 1, [{ id: fakeId('0Pa', 1), what: 'permissionSet' }]);
    muteJournal(leases, ORG, [
      { runId: 'muted-run', pid: ANOTHER_PID, live: false, created: [fakeId('0Pa', 2)] },
    ]);

    await main(argv('--org', 'qa@example.com.test', '--left', '--json'), deps());

    const answer = JSON.parse(out) as {
      mode: string;
      org: string;
      rows: Array<{ takeBack: { line?: string } }>;
    };
    expect(answer).toMatchObject({ tool: 'sandforge-audit', mode: 'left', org: '<alias>' });
    expect(answer.rows.length).toBe(6);
    expect(answer.rows.some((row) => row.takeBack.line?.includes('--target <alias>'))).toBe(true);
    expect(out).not.toContain('@');
    expect(out).not.toContain('00D');
    expect(out).not.toMatch(/\b(?:001|003|006|500|0Pa)[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?\b/);
  });

  it('recounts in the org within its budget, says the requests it sent, and what it found', async () => {
    await aDayOfRuns();

    await main(argv('--org', 'TGT', '--left', '--recount'), deps());

    expect(err).toContain('Recounting in TGT: about 4 request(s), read only.');
    expect(session.sent).toHaveLength(4);
    expect(out).toContain('left: Contact 2 (1 present, 1 not found)');
    expect(out).toContain('Recounted in the org: 4 request(s) of 50.');
  });

  it('stops at --max-requests, and says what it did not recount', async () => {
    await aDayOfRuns();

    // An org loaded for seven of them: one is left to read with.
    const loaded = deps();
    loaded.sessionOf = async () => {
      tallyInForce()?.add(7);
      return {
        query: (soql) => {
          tallyInForce()?.add(1);
          return session.query(soql);
        },
      };
    };

    await main(argv('--org', 'TGT', '--left', '--recount', '--max-requests', '8'), loaded);

    expect(session.sent).toHaveLength(1);
    expect(err).toContain('Recounting in TGT: about 8 request(s) of the 11 it would take');
    expect(out).toContain('Recounted in the org: 8 request(s) of 8. The budget ran out');
    expect(out).toContain('not recounted');
  });

  it('writes the attestation in Markdown, its owner’s alone, with no Id, no path and no username', async () => {
    await aDayOfRuns();
    const file = join(dir, 'left.md');

    await main(argv('--org', 'TGT', '--left', '--out', file), deps());

    const text = readFileSync(file, 'utf8');
    expect(text).toContain('# What SandForge left in TGT');
    expect(text).toContain('**Left: 4 run(s), 5 record(s).**');
    expect(text).not.toContain(dir);
    expect(text).not.toContain('@');
    expect(text).not.toContain('00D');
    expect(text).not.toMatch(/\b(?:001|003|006|500)[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?\b/);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('prints take-back lines each command reads as its own, with no org reached', async () => {
    await aDayOfRuns();
    usersRun(dir, ORG, 1, [{ id: fakeId('0Pa', 1), what: 'permissionSet' }]);
    runFile(dir, 'seed-runs', 'env-seed', { targetOrgId: ORG, targetOrganizationId: ORG }, [
      ['Contact', [fakeId('003', 9)]],
    ]);
    envSeeded(dir, ORG, 'qa', 'env-seed', 'applied');

    const held = await readOrgInventory(
      {
        panelIds: [],
        organizationId: ORG,
        formerOrganizationIds: [],
        names: ['TGT'],
        lineAlias: 'TGT',
      },
      { journalRoot: dir, sasDirs: [sas], muteLeasesDir: leases, trail: [] },
    );

    expect(held.rows.map((row) => row.kind).sort()).toEqual([
      'environment',
      'forge',
      'frozen',
      'seed',
      'sync',
      'users',
    ]);
    // Read back as each command reads its line: the words after its script.
    for (const row of held.rows) {
      const command = row.takeBack.command;
      if (!command) throw new Error(`${row.runId} has no line`);
      const line = ['node', `sandforge-${command.tool}.ts`, ...command.words];
      switch (command.tool) {
        case 'seed':
          expect(seedRemoveArgs(line)).toMatchObject({
            target: 'TGT',
            summaryPath: command.words[1],
          });
          break;
        case 'sync':
          expect(syncRemoveArgs(line)).toMatchObject({
            target: 'TGT',
            summaryPath: command.words[1],
          });
          break;
        case 'clone':
          expect(cloneRemoveArgs(line)).toMatchObject({
            target: 'TGT',
            summaryPath: command.words[1],
          });
          break;
        case 'frozen':
          expect(frozenArgs(line)).toMatchObject({ step: 'remove', target: 'TGT' });
          break;
        case 'users':
          expect(usersArgs(command.words)).toMatchObject({ verb: 'remove', org: 'TGT', run: 1 });
          break;
        case 'env':
          expect(envArgs(line)).toMatchObject({ command: 'destroy', org: 'TGT' });
          break;
        default:
          throw new Error(`no parser for ${command.tool}`);
      }
    }
  });

  it('plans a clone’s journal as sandforge clone --remove <journal> does, the key of its removals file the same', async () => {
    const path = await cloneRan(dir, 'clone-1', ORG, [
      ['Account', fakeId('001', 1)],
      ['Contact', fakeId('003', 1)],
    ]);
    const journals = nodeRunJournal(dir);
    const read = await journals.readAt(path, 'all');
    if (!read) throw new Error('no journal');

    const asTheCommand = await runSummaryOfFile(path, readFileSync(path, 'utf8'), 'TGT', journals);
    if ('refusal' in asTheCommand) throw new Error(asTheCommand.refusal);

    expect(journalRemovalPlan(read)).toEqual(removalPlan(asTheCommand.summary));
  });
});

describe('--left --release-mute: parseArgs', () => {
  it('reads --release-mute with --left, and --yes with it', () => {
    expect(parseArgs(argv('--org', 'TGT', '--left', '--release-mute', '--yes'))).toEqual({
      org: 'TGT',
      limit: 20,
      json: false,
      left: true,
      releaseMute: true,
      yes: true,
    });
  });

  it.each([
    [['--org', 'TGT', '--release-mute'], '--release-mute takes back what --left lists'],
    [['--org', 'TGT', '--left', '--release-mute', '--recount'], '--recount, --out and --module'],
    [['--org', 'TGT', '--left', '--release-mute', '--module', 'mute'], '--module are not taken'],
    [
      ['--org', '00D000000000001AAA', '--left', '--release-mute'],
      'the alias sf signs in to it with, not its Organization Id',
    ],
    [['--org', 'TGT', '--left', '--yes'], '--yes answers the question of --release-mute'],
  ])('refuses %j, exit 2', (words, said) => {
    expect(() => parseArgs(argv(...words))).toThrow(new Exited(2));
    expect(err).toContain(said);
  });
});

/*
 * The assignments a run's mute made, left by a run killed under it, had no
 * command: the line said the next run that muted the org as the same user
 * took them back, and that user kept the bypass until then.
 */
describe('--left --release-mute', () => {
  const ORG = TARGET;
  const SET_FLOW = '0PSxx0000000001AAA';
  const SET_VR = '0PSxx0000000002AAA';
  /** The process of a run that mutes the org now; every other is gone. */
  const AT_WORK = 4343;
  let leases: string;
  let org: ReturnType<typeof memoryPermissionOrg>;

  beforeEach(() => {
    leases = join(dir, 'mute-leases');
    org = memoryPermissionOrg({
      organizationId: ORG,
      sets: [
        { id: SET_FLOW, name: 'PS_BypassFlow' },
        { id: SET_VR, name: 'PS_BypassVR' },
      ],
    });
  });

  afterEach(() => {
    process.exitCode = undefined;
  });

  /** The journal of the org's user, a lease per run: `pid` the run's process, `created` what it assigned. */
  function journalOf(
    runs: Array<{
      runId: string;
      pid: number;
      created: Array<{ id: string; setId: string; set: string }>;
      assigning?: string[];
    }>,
    userId: string = org.userId,
  ): string {
    mkdirSync(leases, { recursive: true });
    const file = join(leases, `${ORG.slice(0, 15)}-${userId.slice(0, 15)}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        organizationId: ORG,
        userId,
        leases: runs.map(({ runId, pid, created, assigning }) => ({
          runId,
          host: hostname(),
          pid,
          hostStartedAt: '2026-12-04T11:00:00.000Z',
          acquiredAt: '2026-12-04T11:30:00.000Z',
          endsAt: '2099-01-01T00:00:00.000Z',
          needs: created.map((one) => one.setId),
          assigning: assigning ?? [],
          created: created.map((one) => ({
            id: one.id,
            permissionSetId: one.setId,
            permissionSet: one.set,
          })),
        })),
      }),
    );
    return file;
  }

  /** A run killed under its mute, and one that mutes the org now. */
  function aKilledRunAndOneAtWork(): { killed: string; atWork: string } {
    const killed = org.assign(SET_FLOW);
    const atWork = org.assign(SET_VR);
    journalOf([
      {
        runId: 'killed-run',
        pid: ANOTHER_PID,
        created: [{ id: killed, setId: SET_FLOW, set: 'PS_BypassFlow' }],
      },
      {
        runId: 'run-at-work',
        pid: AT_WORK,
        created: [{ id: atWork, setId: SET_VR, set: 'PS_BypassVR' }],
      },
    ]);
    return { killed, atWork };
  }

  /** sf, the terminal and this user's folders, the test's own. */
  const deps = (over: Partial<LeftDeps> = {}): LeftDeps => ({
    organizationIdOf: () => Promise.resolve(ORG),
    sessionOf: () => Promise.reject(new Error('nothing is recounted here')),
    sasDirs: () => [],
    muteLeasesDir: () => leases,
    muteOrgOf: vi.fn(() =>
      Promise.resolve({ org: muteOrgOf(org.connection), username: 'qa@example.com.test' }),
    ),
    ask: vi.fn(() => Promise.resolve('TGT')),
    checks: { isAlive: (pid) => pid === AT_WORK, bootedAt: () => 0 },
    ...over,
  });

  it('says what the mutes of runs that ended left, asks for the alias, and takes back only what their leases created', async () => {
    const { killed, atWork } = aKilledRunAndOneAtWork();
    const given = deps();

    await main(argv('--org', 'TGT', '--left', '--release-mute'), given);

    expect(out).toContain("What the mutes of this machine's runs that ended left assigned in TGT");
    expect(out).toContain('  killed-run  muted 2026-12-04 11:30 UTC: PS_BypassFlow');
    expect(out).toContain('1 run(s) of this machine mute TGT now: never touched');
    // Said before the question: what this machine does not see.
    expect(out).toContain(
      'A run that mutes TGT from another machine, a CI job or another SANDFORGE_MUTE_LEASES_DIR ' +
        'is not seen from here: one that counts on these assignments loses them.',
    );
    expect(given.ask).toHaveBeenCalledWith('Type TGT to take them back:');
    expect(org.writes).toEqual([{ kind: 'delete', id: killed }]);
    expect(org.assignments().map((a) => a.id)).toEqual([atWork]);
    expect(out).toContain('  killed-run: taken back PS_BypassFlow');
    expect(out).toContain('Taken back: 1 assignment(s) of 1 mute(s) that ended.');
    expect(process.exitCode ?? 0).toBe(0);
    // A write to the org, added to this machine's trail: counts, never an Id.
    const trail = readFileSync(join(dir, 'audit', 'trail.jsonl'), 'utf8');
    expect(JSON.parse(trail.trim().split('\n').at(-1) ?? '{}')).toMatchObject({
      action: 'cleanup_delete',
      module: 'mute',
      orgId: ORG,
      objects: [{ objectApiName: 'PermissionSetAssignment', deleted: 1, failed: 0 }],
    });
    expect(trail).not.toContain(killed);
  });

  it('deletes nothing when what was typed is not the alias, exit 1', async () => {
    aKilledRunAndOneAtWork();

    await main(
      argv('--org', 'TGT', '--left', '--release-mute'),
      deps({ ask: () => Promise.resolve('tgt') }),
    );

    expect(org.writes).toEqual([]);
    expect(out).toContain('Nothing was deleted: what was typed is not the org --org names.');
    expect(process.exitCode).toBe(1);
  });

  it('stops, exit 2, deleting nothing, when no terminal is there to ask on and --yes is not given', async () => {
    aKilledRunAndOneAtWork();
    const { ask: _ask, ...withoutTerminal } = deps();
    void _ask;

    await expect(
      main(argv('--org', 'TGT', '--left', '--release-mute'), withoutTerminal),
    ).rejects.toThrow(new Exited(2));

    expect(err).toContain('give --yes to go ahead without the question');
    expect(org.writes).toEqual([]);
  });

  it('refuses a production org before it asks, and deletes nothing, exit 1', async () => {
    org = memoryPermissionOrg({
      organizationId: ORG,
      sandbox: false,
      edition: 'Enterprise Edition',
      sets: [{ id: SET_FLOW, name: 'PS_BypassFlow' }],
    });
    const killed = org.assign(SET_FLOW);
    journalOf([
      {
        runId: 'killed-run',
        pid: ANOTHER_PID,
        created: [{ id: killed, setId: SET_FLOW, set: 'PS_BypassFlow' }],
      },
    ]);
    const given = deps();

    await expect(main(argv('--org', 'TGT', '--left', '--release-mute'), given)).rejects.toThrow(
      new Exited(1),
    );

    expect(err).toContain('refused (MUTE_PRODUCTION): The org is a production org');
    expect(given.ask).not.toHaveBeenCalled();
    expect(org.writes).toEqual([]);
  });

  it('takes them back without the question with --yes, and prints as JSON what it did, with no Id', async () => {
    const { killed } = aKilledRunAndOneAtWork();
    const given = deps();

    await main(
      argv('--org', 'qa@example.com.test', '--left', '--release-mute', '--yes', '--json'),
      given,
    );

    expect(given.ask).not.toHaveBeenCalled();
    expect(org.writes).toEqual([{ kind: 'delete', id: killed }]);
    expect(JSON.parse(out)).toEqual({
      tool: 'sandforge-audit',
      mode: 'release-mute',
      org: '<alias>',
      released: [
        {
          runId: 'killed-run',
          acquiredAt: '2026-12-04T11:30:00.000Z',
          takenBack: ['PS_BypassFlow'],
          passed: [],
          notTakenBack: [],
          found: [],
        },
      ],
      kept: 1,
      otherUser: [],
      endedSince: [],
      failed: [],
    });
    expect(out + err).not.toContain('@');
    expect(out).not.toContain('00D');
    expect(out).not.toContain('0Pa');
  });

  it('says nothing that ended is left, and reaches no org, when only a run at work holds a mute', async () => {
    const atWork = org.assign(SET_VR);
    journalOf([
      {
        runId: 'run-at-work',
        pid: AT_WORK,
        created: [{ id: atWork, setId: SET_VR, set: 'PS_BypassVR' }],
      },
    ]);
    const given = deps();

    await main(argv('--org', 'TGT', '--left', '--release-mute'), given);

    expect(out).toContain(
      'No mute of a run of this machine that ended left anything assigned in TGT',
    );
    expect(given.muteOrgOf).not.toHaveBeenCalled();
    expect(given.ask).not.toHaveBeenCalled();
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('exits 3 when the org would not look up the set a killed run was assigning, and keeps its lease', async () => {
    const found = org.assign(SET_FLOW);
    journalOf([{ runId: 'killed-run', pid: ANOTHER_PID, created: [], assigning: [SET_FLOW] }]);
    const lease = muteOrgOf(org.connection);

    await main(
      argv('--org', 'TGT', '--left', '--release-mute', '--yes'),
      deps({
        muteOrgOf: () =>
          Promise.resolve({
            org: {
              ...lease,
              query: (soql: string) =>
                /FROM PermissionSetAssignment/.test(soql)
                  ? Promise.reject(
                      new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.'),
                    )
                  : lease.query(soql),
            },
            username: 'qa@example.com.test',
          }),
      }),
    );

    expect(out).toContain(
      '  killed-run: the set its process was assigning as it ended could not be looked up by ' +
        'user and set (REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.): its lease stays, ' +
        'and --release-mute run again tries again',
    );
    expect(org.assignments().map((a) => a.id)).toEqual([found]);
    expect(process.exitCode).toBe(3);
  });

  it('takes back only what was muted as the user the session signs in as, and names another user’s, exit 3', async () => {
    const OTHER_USER = '005xx0000000009AAA';
    const { killed } = aKilledRunAndOneAtWork();
    const theirs = org.assign(SET_FLOW, OTHER_USER);
    journalOf(
      [
        {
          runId: 'their-run',
          pid: 5152,
          created: [{ id: theirs, setId: SET_FLOW, set: 'PS_BypassFlow' }],
        },
      ],
      OTHER_USER,
    );
    const given = deps();

    await main(argv('--org', 'TGT', '--left', '--release-mute'), given);

    expect(out).toContain(
      '  their-run  muted 2026-12-04 11:30 UTC: muted as another user: run it with the alias that ' +
        'signs in as that user',
    );
    expect(given.ask).toHaveBeenCalledTimes(1);
    expect(org.writes).toEqual([{ kind: 'delete', id: killed }]);
    expect(org.assignments().map((a) => a.id)).toContain(theirs);
    expect(process.exitCode).toBe(3);
  });

  /*
   * A run that died while the question waited had its bypass taken back,
   * unsaid, under a line that said it was never touched.
   */
  it('takes back none of a run that ended while the question waited, and says it ended since, exit 3', async () => {
    const { killed, atWork } = aKilledRunAndOneAtWork();
    let alive = true;
    const given = deps({
      checks: { isAlive: (pid) => alive && pid === AT_WORK, bootedAt: () => 0 },
      ask: () => {
        alive = false;
        return Promise.resolve('TGT');
      },
    });

    await main(argv('--org', 'TGT', '--left', '--release-mute'), given);

    expect(out).toContain('1 run(s) of this machine mute TGT now: never touched');
    expect(org.writes).toEqual([{ kind: 'delete', id: killed }]);
    expect(org.assignments().map((a) => a.id)).toEqual([atWork]);
    expect(out).toContain(
      '  run-at-work: ended since this list was said: run --release-mute again to take it back',
    );
    expect(out).not.toContain('run-at-work: taken back');
    expect(process.exitCode).toBe(3);
  });

  it('exits 3 when the org would not delete an assignment, and says the lease stays for the next try', async () => {
    org = memoryPermissionOrg({
      organizationId: ORG,
      sets: [{ id: SET_FLOW, name: 'PS_BypassFlow' }],
      refuseDeleting: { '0Paxx0000000001AAA': 'UNABLE_TO_LOCK_ROW' },
    });
    const killed = org.assign(SET_FLOW);
    journalOf([
      {
        runId: 'killed-run',
        pid: ANOTHER_PID,
        created: [{ id: killed, setId: SET_FLOW, set: 'PS_BypassFlow' }],
      },
    ]);

    await main(argv('--org', 'TGT', '--left', '--release-mute', '--yes'), deps());

    expect(out).toContain(
      '  killed-run: PS_BypassFlow could not be taken back (The org refused the delete: ' +
        'UNABLE_TO_LOCK_ROW): its lease stays, and --release-mute run again tries again',
    );
    expect(process.exitCode).toBe(3);
  });

  it('lists the lease of a run killed as it assigned a set, its count unknown, and the line whose release takes what it made', async () => {
    // Skipped, a lease that named no assignment made was never listed, its
    // user holding the bypass.
    org.assign(SET_FLOW);
    journalOf([{ runId: 'killed-run', pid: ANOTHER_PID, created: [], assigning: [SET_FLOW] }]);

    await main(argv('--org', 'TGT', '--left'), deps());

    expect(out).toContain(
      'left, count unknown: PermissionSetAssignment — its run stopped as it assigned a ' +
        'permission set, made or not, or is assigning one this instant',
    );
    expect(out).toContain(
      `take back: ${takeBackLine({ tool: 'audit', words: ['--left', '--release-mute', '--org', 'TGT'] })}`,
    );
    expect(out).toContain('Left: 1 run(s), 0 record(s).');

    // The line's way out: the release looks the set up by user and set, and takes it.
    await main(argv('--org', 'TGT', '--left', '--release-mute', '--yes'), deps());
    expect(org.assignments()).toEqual([]);
    out = '';
    await main(argv('--org', 'TGT', '--left'), deps());
    expect(out).toContain('Nothing left in TGT, as this machine keeps it.');
  });

  it('gives --left the line that takes back a mute of a run that ended, which the command reads as its own', async () => {
    aKilledRunAndOneAtWork();

    await main(argv('--org', 'TGT', '--left'), deps());

    const line = takeBackLine({
      tool: 'audit',
      words: ['--left', '--release-mute', '--org', 'TGT'],
    });
    expect(out).toContain(`take back: ${line}`);
    expect(out).toContain(
      'it says them and asks first, and leaves assigned what a run of this machine that mutes ' +
        'TGT now needs',
    );
    expect(out).not.toContain('no command takes them back');
    expect(
      parseArgs(['node', 'sandforge-audit.ts', '--left', '--release-mute', '--org', 'TGT']),
    ).toMatchObject({ left: true, releaseMute: true, org: 'TGT' });
  });
});

describe('--left: a run stopped during a call', () => {
  it('names the call, whose records no file names, and the listing that shows them', async () => {
    const file = runFile(
      dir,
      'seed-runs',
      'cut',
      { targetOrgId: TARGET, targetOrganizationId: TARGET },
      [],
      {
        ended: false,
        lines: [{ sending: { object: 'Task', rows: 20, at: '2026-12-01T10:02:00.000Z' } }],
      },
    );

    await main(argv('--org', 'TGT', '--left'), {
      organizationIdOf: () => Promise.resolve(TARGET),
      sessionOf: () => Promise.reject(new Error('nothing is recounted here')),
      sasDirs: () => [],
      muteLeasesDir: () => join(dir, 'mute-leases'),
    });

    expect(out).toContain(
      'stopped during a call of 20 Task row(s), 2026-12-01 10:02 UTC: what the org took of it is in ' +
        "no file; --sweep-list of its removal shows what the run's user created then, and " +
        '--sweep deletes what it ties to the run',
    );
    expect(out).toContain(
      `delete: ${takeBackLine({ tool: 'seed', words: ['--remove', file, '--target', 'TGT', '--sweep-list'] })}`,
    );
    expect(
      seedRemoveArgs([
        'node',
        'sandforge-seed.ts',
        '--remove',
        file,
        '--target',
        'TGT',
        '--sweep-list',
      ]),
    ).toMatchObject({ summaryPath: file, target: 'TGT', sweepList: true });
    process.exitCode = undefined;
  });

  it('names the Bulk API job of a run killed while it ran, and counts it, where it said 0 records left', async () => {
    // Run for real: a seed of 250 tasks killed as its job ran. The job ended
    // in the org with them all; --left said "Left: 2 run(s), 0 record(s)."
    // and named no job.
    const job = fakeId('750', 1);
    const file = runFile(
      dir,
      'seed-runs',
      'cut-job',
      { targetOrgId: TARGET, targetOrganizationId: TARGET },
      [],
      {
        ended: false,
        lines: [
          { sending: { object: 'Task', rows: 250, at: '2026-12-01T10:02:00.000Z' } },
          { sending: { object: 'Task', rows: 250, at: '2026-12-01T10:02:00.000Z', job } },
        ],
      },
    );

    await main(argv('--org', 'TGT', '--left'), {
      organizationIdOf: () => Promise.resolve(TARGET),
      sessionOf: () => Promise.reject(new Error('nothing is recounted here')),
      sasDirs: () => [],
      muteLeasesDir: () => join(dir, 'mute-leases'),
    });

    expect(out).toContain(
      `Bulk API job ${job} of 250 Task row(s), 2026-12-01 10:02 UTC, not read back: what it wrote is ` +
        'in no file; its removal reads it back by its id first, and deletes what it created; one ' +
        `the org can no longer be asked about is settled by --accept-unread-job ${job} of the ` +
        'removal alone, once you are sure nothing of it is left: its --sweep-list looks at Task ' +
        "in the run's window, from its first write to a minute after its last, and sees no " +
        'record the job dated later, nor one created since a removal began',
    );
    expect(out).toContain('Left: 1 run(s), 0 record(s), 1 job(s) not read back.');
    expect(out).toContain(
      `delete: ${takeBackLine({ tool: 'seed', words: ['--remove', file, '--target', 'TGT', '--preview'] })}`,
    );
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  it('says of a run that ended the window of its records alone, which may end before its job went, or be none', async () => {
    // A seed whose run threw ends in failure, its job no line answers.
    const job = fakeId('750', 2);
    runFile(
      dir,
      'seed-runs',
      'failed-job',
      { targetOrgId: TARGET, targetOrganizationId: TARGET },
      [],
      {
        lines: [{ sending: { object: 'Task', rows: 250, at: '2026-12-01T10:03:00.000Z', job } }],
      },
    );

    await main(argv('--org', 'TGT', '--left'), {
      organizationIdOf: () => Promise.resolve(TARGET),
      sessionOf: () => Promise.reject(new Error('nothing is recounted here')),
      sasDirs: () => [],
      muteLeasesDir: () => join(dir, 'mute-leases'),
    });

    expect(out).toContain(
      "its --sweep-list looks at Task in the window of the run's records alone, which may end " +
        'before the job went, or be none, and sees no record the job dated later',
    );
    process.exitCode = undefined;
  });
});
