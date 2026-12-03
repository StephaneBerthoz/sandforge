import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditLogEntry } from '@sandforge/shared';

import { countsLine, main, namesOrg, parseArgs, runLine } from './sandforge-audit.js';
import { appendDiskAuditEntry } from '../src/modules/audit/diskAuditTrail.js';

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
