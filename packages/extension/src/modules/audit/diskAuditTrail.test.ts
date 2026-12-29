import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AuditLogEntry } from '@sandforge/shared';

import {
  DISK_TRAIL_MAX_BYTES,
  appendDiskAuditEntry,
  auditTrailFileOf,
  auditTrailFolderOf,
  diskAuditTrail,
  shareRunsOnDisk,
  sharedSurfaceOf,
} from './diskAuditTrail.js';

const made: string[] = [];

/** A trail's folder of the test's own, removed once it is through. */
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-audit-'));
  made.push(dir);
  return join(dir, 'audit');
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const entry = (over: Partial<AuditLogEntry> = {}): AuditLogEntry => ({
  id: 'e-1',
  action: 'seed_execute',
  module: 'seed',
  orgId: '00D000000000001AAA',
  orgAlias: 'target-sandbox',
  outcome: 'success',
  objects: [{ objectApiName: 'Account', created: 3, updated: 0, deleted: 0, failed: 0 }],
  details: {},
  timestamp: '2026-12-01T10:00:00.000Z',
  ...over,
});

describe('auditTrailFolderOf', () => {
  it('is audit/ in the folder SANDFORGE_JOURNAL_DIR names, else in .sandforge of the home', () => {
    expect(auditTrailFolderOf({ SANDFORGE_JOURNAL_DIR: '/var/journals' })).toBe(
      join(resolve('/var/journals'), 'audit'),
    );
    expect(auditTrailFolderOf({ SANDFORGE_JOURNAL_DIR: '  ' })).toMatch(/\.sandforge[\\/]audit$/);
  });
});

describe('appendDiskAuditEntry', () => {
  it('adds one line per run, each marked by where the run was started', () => {
    const dir = folder();
    appendDiskAuditEntry(dir, entry({ id: 'a' }), 'cli');
    appendDiskAuditEntry(dir, entry({ id: 'b' }), 'mcp');

    const lines = readFileSync(auditTrailFileOf(dir), 'utf8').trim().split('\n');
    expect(lines.map((line) => JSON.parse(line) as AuditLogEntry)).toEqual([
      { ...entry({ id: 'a' }), surface: 'cli' },
      { ...entry({ id: 'b' }), surface: 'mcp' },
    ]);
  });

  it.runIf(process.platform !== 'win32')(
    'keeps the folder and the file their owner’s alone: an entry names orgs and a hash of the user',
    () => {
      const dir = folder();
      appendDiskAuditEntry(dir, entry(), 'cli');
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(auditTrailFileOf(dir)).mode & 0o777).toBe(0o600);
    },
  );

  it('reads back what the target did after a run as the run recorded it', () => {
    const dir = folder();
    const orgReaction = {
      made: [{ objectApiName: 'Task', count: 20 }],
      late: [],
      untied: [],
      jobs: [{ jobType: 'Queueable', status: 'Queued', count: 1, errors: 0 }],
      looked: 50,
      notLooked: 0,
      cut: true as const,
    };
    appendDiskAuditEntry(dir, entry({ id: 'observed', orgReaction }), 'cli');

    expect(diskAuditTrail(dir, () => undefined).read()).toEqual([
      { ...entry({ id: 'observed', orgReaction }), surface: 'cli' },
    ]);
  });

  it('sets a full trail aside as the previous one and starts the next, both still read', () => {
    const dir = folder();
    mkdirSync(dir, { recursive: true });
    const old = `${JSON.stringify({ ...entry({ id: 'old' }), surface: 'cli' })}\n`;
    writeFileSync(auditTrailFileOf(dir), old.padEnd(DISK_TRAIL_MAX_BYTES + 1, ' '));

    appendDiskAuditEntry(dir, entry({ id: 'new', timestamp: '2026-12-02T10:00:00.000Z' }), 'cli');

    expect(readFileSync(auditTrailFileOf(dir), 'utf8').split('\n').filter(Boolean)).toHaveLength(1);
    expect(existsSync(join(dir, 'trail.previous.jsonl'))).toBe(true);
    expect(
      diskAuditTrail(dir, () => undefined)
        .read()
        .map((e) => e.id),
    ).toEqual(['old', 'new']);
  });

  it('adds to the full trail rather than set it aside while another process holds it', () => {
    const dir = folder();
    mkdirSync(dir, { recursive: true });
    writeFileSync(auditTrailFileOf(dir), ''.padEnd(DISK_TRAIL_MAX_BYTES, '\n'));
    writeFileSync(join(dir, 'trail.setting-aside'), '');

    appendDiskAuditEntry(dir, entry(), 'cli');

    expect(existsSync(join(dir, 'trail.previous.jsonl'))).toBe(false);
    expect(diskAuditTrail(dir, () => undefined).read()).toHaveLength(1);
  });
});

describe('diskAuditTrail', () => {
  it('reads nothing from a folder no run wrote to', () => {
    expect(diskAuditTrail(folder(), () => undefined).read()).toEqual([]);
  });

  it('reads the entries as their runs ended, whatever order two processes added them in', () => {
    const dir = folder();
    appendDiskAuditEntry(dir, entry({ id: 'later', timestamp: '2026-12-01T11:00:00.000Z' }), 'cli');
    appendDiskAuditEntry(dir, entry({ id: 'first', timestamp: '2026-12-01T10:00:00.000Z' }), 'cli');

    expect(
      diskAuditTrail(dir, () => undefined)
        .read()
        .map((e) => e.id),
    ).toEqual(['first', 'later']);
  });

  it('reads the last line of an entry written twice, as left running and then as it ended', () => {
    const dir = folder();
    appendDiskAuditEntry(dir, entry({ id: 'deploy', outcome: 'unsettled' }), 'cli');
    appendDiskAuditEntry(dir, entry({ id: 'seed' }), 'cli');
    appendDiskAuditEntry(dir, entry({ id: 'deploy', outcome: 'success' }), 'cli');

    const read = diskAuditTrail(dir, () => undefined).read();

    expect(read.map((e) => [e.id, e.outcome])).toEqual([
      ['seed', 'success'],
      ['deploy', 'success'],
    ]);
  });

  it('passes over a line that does not read as an entry, and says so once until the file changes', () => {
    const dir = folder();
    appendDiskAuditEntry(dir, entry({ id: 'kept' }), 'pipeline');
    appendFileSync(auditTrailFileOf(dir), 'not json\n{"id":"x","surface":"panel"}\n');
    const log = vi.fn();
    const trail = diskAuditTrail(dir, log);

    expect(trail.read().map((e) => e.id)).toEqual(['kept']);
    trail.read();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toMatch(/2 line\(s\) .* do not read/);

    appendDiskAuditEntry(dir, entry({ id: 'next', timestamp: '2026-12-02T10:00:00.000Z' }), 'cli');
    expect(trail.read().map((e) => e.id)).toEqual(['kept', 'next']);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('refuses a line whose counts are not numbers: Reports renders them as counts', () => {
    const dir = folder();
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      auditTrailFileOf(dir),
      `${JSON.stringify({
        ...entry(),
        surface: 'cli',
        objects: [{ objectApiName: 'Account', created: 'many' }],
      })}\n`,
    );
    expect(diskAuditTrail(dir, () => undefined).read()).toEqual([]);
  });

  it('says a file of the trail that is there and cannot be read, by its path and the reason, once until it changes', () => {
    const dir = folder();
    appendDiskAuditEntry(dir, entry({ id: 'set-aside' }), 'cli');
    // A file that is there and cannot be read: one owned by another user, or,
    // as here on every system, a folder in its place.
    rmSync(join(dir, 'trail.jsonl'));
    mkdirSync(join(dir, 'trail.jsonl'));
    writeFileSync(
      join(dir, 'trail.previous.jsonl'),
      `${JSON.stringify({ ...entry(), surface: 'cli' })}\n`,
    );
    const log = vi.fn();
    const trail = diskAuditTrail(dir, log);

    expect(trail.read().map((e) => e.id)).toEqual(['e-1']);
    expect(trail.unread()).toEqual({ file: auditTrailFileOf(dir), code: 'EISDIR' });
    trail.read();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain(`${auditTrailFileOf(dir)} could not be read (EISDIR)`);
  });

  it('takes a trail never written for an empty one, and says nothing could not be read', () => {
    const trail = diskAuditTrail(folder(), () => undefined);

    expect(trail.read()).toEqual([]);
    expect(trail.unread()).toBeUndefined();
  });
});

describe('shareRunsOnDisk', () => {
  it('marks the stores of a command line, read as each run is recorded, and no other', () => {
    const shared = {};
    let surface: 'cli' | 'mcp' = 'cli';
    shareRunsOnDisk(shared, () => surface);

    expect(sharedSurfaceOf(shared)).toBe('cli');
    surface = 'mcp';
    expect(sharedSurfaceOf(shared)).toBe('mcp');
    expect(sharedSurfaceOf({})).toBeUndefined();
  });
});

describe('a run an earlier version filed under an alias of its org', () => {
  const NOW = '00D000000000001AAA';
  const BEFORE = '00D000000000002AAA';
  /** A restore as the command line of 1.95 filed it. */
  const restore = (id: string, timestamp: string): AuditLogEntry =>
    entry({
      id,
      action: 'backup_restore',
      module: 'dataops',
      orgId: 'UAT',
      orgAlias: 'UAT',
      timestamp,
    });

  it('is given under the org’s own id, the alias beside, and found by it', () => {
    const dir = folder();
    appendDiskAuditEntry(dir, restore('yesterday', '2026-12-10T10:00:00.000Z'), 'cli');
    appendDiskAuditEntry(
      dir,
      entry({ id: 'clone', orgId: NOW, orgAlias: 'UAT', timestamp: '2026-12-10T10:05:00.000Z' }),
      'cli',
    );
    const trail = diskAuditTrail(dir, () => undefined);

    expect(trail.read()[0]).toMatchObject({ id: 'yesterday', orgId: NOW, orgAlias: 'UAT' });
    expect(trail.ofOrg([NOW]).map(({ id }) => id)).toEqual(['yesterday', 'clone']);
    // On disk, it is as it was written.
    expect(readFileSync(auditTrailFileOf(dir), 'utf8')).toContain('"orgId":"UAT"');
  });

  /** The runs that named their org by its id and by the alias at once, each an id, an org and a time. */
  const sighted = (dir: string, runs: ReadonlyArray<readonly [string, string, string]>): void => {
    for (const [id, orgId, timestamp] of runs) {
      appendDiskAuditEntry(dir, entry({ id, orgId, orgAlias: 'UAT', timestamp }), 'cli');
    }
  };

  it('is listed with the org its alias named then, as a deduction, and counts for the one it was given to since too', () => {
    const dir = folder();
    sighted(dir, [
      ['then', BEFORE, '2026-12-09T10:00:00.000Z'],
      ['since', NOW, '2026-12-12T10:00:00.000Z'],
    ]);
    appendDiskAuditEntry(dir, restore('between', '2026-12-10T10:00:00.000Z'), 'cli');
    const trail = diskAuditTrail(dir, () => undefined);

    // When it was given to the other, between the two runs, nothing says.
    expect(trail.read().find(({ id }) => id === 'between')).toMatchObject({
      orgId: 'UAT',
      likelyOrgId: BEFORE,
    });
    expect(trail.ofOrg([NOW], 'UAT').map(({ id }) => id)).toEqual(['between', 'since']);
    expect(trail.ofOrg([BEFORE]).map(({ id }) => id)).toEqual(['then', 'between']);
  });

  it('is left out for the org its alias was given to once it had named the other after it too', () => {
    const dir = folder();
    sighted(dir, [
      ['then', BEFORE, '2026-12-09T10:00:00.000Z'],
      ['still', BEFORE, '2026-12-11T10:00:00.000Z'],
    ]);
    appendDiskAuditEntry(dir, restore('between', '2026-12-10T10:00:00.000Z'), 'cli');
    const trail = diskAuditTrail(dir, () => undefined);

    // Its alias names this one now, as the command that asks knows it.
    expect(trail.ofOrg([NOW], 'UAT')).toEqual([]);
    expect(trail.ofOrg([BEFORE]).map(({ id }) => id)).toEqual(['then', 'between', 'still']);
  });

  it('counts for the org its alias names now when nothing older tells it, and for any when nothing does', () => {
    const dir = folder();
    appendDiskAuditEntry(dir, restore('untold', '2026-12-10T10:00:00.000Z'), 'cli');
    const trail = diskAuditTrail(dir, () => undefined);

    expect(trail.ofOrg([NOW], 'UAT').map(({ id }) => id)).toEqual(['untold']);
    expect(trail.ofOrg([BEFORE], 'PREPROD').map(({ id }) => id)).toEqual(['untold']);
    expect(trail.read()[0]).toMatchObject({ orgId: 'UAT' });
    expect(trail.read()[0]).not.toHaveProperty('likelyOrgId');
  });
});
