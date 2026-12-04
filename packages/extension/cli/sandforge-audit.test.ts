import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditLogEntry } from '@sandforge/shared';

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
  cloneRan,
  envSeeded,
  fakeId,
  frozenLoad,
  muteJournal,
  removedFromJournal,
  runFile,
  usersRun,
} from '../src/modules/audit/orgInventory.fixtures.js';
import { readOrgInventory } from '../src/modules/audit/orgInventory.js';
import { journalRemovalPlan } from '../src/modules/forge/cloneRunRemovals.js';
import { nodeRunJournal } from '../src/modules/forge/ForgeRunJournal.js';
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
});

describe('runLine', () => {
  it('says when, from where, what, how it ended and on which org, and its counts summed', () => {
    expect(runLine({ ...entry(), surface: 'mcp' })).toBe(
      '2026-12-01 10:00:00 mcp      seed_execute       success    TGT   12 created · 1 failed, 2 object(s)',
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
      '2026-12-01 10:00:00 cli      seed_execute       success    TGT   12 created · 1 failed, ' +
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
    expect(lines.slice(1).map((line) => line.split(/ +/)[2])).toEqual(['pipeline', 'cli']);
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
        argv('--org', 'TGT', '--left', '--recount', '--max-requests', '7', '--out', 'left.md'),
      ),
    ).toEqual({
      org: 'TGT',
      limit: 20,
      json: false,
      left: true,
      recount: true,
      maxRequests: 7,
      out: 'left.md',
    });
  });

  it.each([
    [['--left'], '--left lists what was left in one org: give --org <alias>.'],
    [['--org', 'TGT', '--left', '--limit', '5'], '--limit is not taken with it.'],
    [['--org', 'TGT', '--recount'], '--recount reads what --left lists: give --left with it.'],
    [
      ['--org', 'TGT', '--left', '--max-requests', '5'],
      '--max-requests is the budget of --recount',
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
  async function aDayOfRuns(): Promise<{ seed: string; clone: string }> {
    const target = { targetOrgId: ORG, targetAlias: 'TGT', targetOrganizationId: ORG };
    const seed = runFile(dir, 'seed-runs', 'seed-1', target, [
      ['Contact', [fakeId('003', 1), fakeId('003', 2)]],
    ]);
    runFile(dir, 'sync-runs', 'sync-1', target, [['Case', [fakeId('500', 1)]]]);
    const clone = await cloneRan(dir, 'clone-1', ORG, [['Account', fakeId('001', 1)]]);
    frozenLoad(sas, ORG, { 'ref-1': fakeId('001', 2) });
    return { seed, clone };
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
      `take back: ${takeBackLine({ tool: 'seed', words: ['--remove', seed, '--target', 'TGT', '--preview'] })}`,
    );
    expect(out).toContain(
      `take back: ${takeBackLine({ tool: 'clone', words: ['--remove', clone, '--target', 'TGT', '--preview'] })}`,
    );
    expect(out).toContain('Left: 4 run(s), 5 record(s).');
    expect(process.exitCode).toBe(1);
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
      `take back: ${takeBackLine({ tool: 'clone', words: ['--remove', clone, '--target', 'TGT', '--preview', '--include-changed'] })}`,
    );
    expect(out).toContain(
      '--include-changed: records changed since the run go too, and what was added to them since',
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
      { runId: 'muted-run', pid: 5151, live: false, created: [fakeId('0Pa', 2)] },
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

    await main(argv('--org', 'TGT', '--left', '--recount', '--max-requests', '1'), deps());

    expect(session.sent).toHaveLength(1);
    expect(out).toContain('Recounted in the org: 1 request(s) of 1. The budget ran out');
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
