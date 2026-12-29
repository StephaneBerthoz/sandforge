import { describe, it, expect, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditLogEntry } from '@sandforge/shared';

import { lastRunOf, machineTrail } from './machineTrail.js';
import { AuditTrailStore } from './auditTrail.js';
import { appendDiskAuditEntry, auditTrailFileOf } from './diskAuditTrail.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';

const made: string[] = [];

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-machine-'));
  made.push(dir);
  return join(dir, 'audit');
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function openStore(): ConfigStore {
  const store = new ConfigStore(new InMemoryConfigStoreBackend());
  store.initialize();
  return store;
}

const TARGET = '00D000000000001AAA';
const OTHER = '00D000000000002AAA';

const entry = (over: Partial<AuditLogEntry> = {}): AuditLogEntry => ({
  id: 'e-1',
  action: 'seed_execute',
  module: 'seed',
  orgId: TARGET,
  outcome: 'success',
  objects: [],
  details: {},
  timestamp: '2026-12-01T10:00:00.000Z',
  ...over,
});

describe('machineTrail', () => {
  it("lists the panel's runs and the command line's together, newest first, each under where it was started", () => {
    const store = openStore();
    const dir = folder();
    new AuditTrailStore(store).append(
      entry({ id: 'panel', timestamp: '2026-12-01T10:00:00.000Z' }),
    );
    appendDiskAuditEntry(dir, entry({ id: 'cli', timestamp: '2026-12-01T11:00:00.000Z' }), 'cli');
    appendDiskAuditEntry(dir, entry({ id: 'mcp', timestamp: '2026-12-01T09:00:00.000Z' }), 'mcp');

    const page = machineTrail(store, { folder: dir, log: () => undefined }).list();

    expect(page.entries.map((e) => [e.id, e.surface])).toEqual([
      ['cli', 'cli'],
      ['panel', 'panel'],
      ['mcp', 'mcp'],
    ]);
    expect(page.total).toBe(3);
  });

  it('lists an entry held by both stores once', () => {
    const store = openStore();
    const dir = folder();
    new AuditTrailStore(store).append(entry({ id: 'same' }));
    appendDiskAuditEntry(dir, entry({ id: 'same' }), 'cli');

    expect(machineTrail(store, { folder: dir, log: () => undefined }).list().total).toBe(1);
  });

  it('filters on the org, the module and the time on, over both stores, and offers both stores’ orgs', () => {
    const store = openStore();
    const dir = folder();
    new AuditTrailStore(store).append(entry({ id: 'old', timestamp: '2026-11-01T10:00:00.000Z' }));
    appendDiskAuditEntry(dir, entry({ id: 'other-org', orgId: OTHER }), 'cli');
    appendDiskAuditEntry(dir, entry({ id: 'sync', module: 'sync' }), 'pipeline');
    appendDiskAuditEntry(dir, entry({ id: 'kept' }), 'cli');

    const page = machineTrail(store, { folder: dir, log: () => undefined }).list({
      orgId: TARGET,
      module: 'seed',
      since: '2026-11-26T00:00:00.000Z',
    });

    expect(page.entries.map((e) => e.id)).toEqual(['kept']);
    expect(page.facets.orgs.map((o) => o.orgId).sort()).toEqual([TARGET, OTHER]);
    expect(page.facets.modules).toEqual(['seed', 'sync']);
  });

  describe('a command line’s run an earlier version filed under an alias', () => {
    const filed = entry({
      id: 'cli',
      orgId: 'uat',
      orgAlias: 'uat',
      timestamp: '2026-12-01T09:00:00.000Z',
    });

    it('is listed under the org the panel’s runs say the alias named, which is offered once', () => {
      const store = openStore();
      const dir = folder();
      new AuditTrailStore(store).append(entry({ id: 'panel', orgAlias: 'uat' }));
      appendDiskAuditEntry(dir, filed, 'cli');

      const trail = machineTrail(store, { folder: dir, log: () => undefined });

      expect(trail.list().facets.orgs).toEqual([{ orgId: TARGET, orgAlias: 'uat' }]);
      expect(trail.list({ orgId: TARGET }).entries.map((e) => e.id)).toEqual(['panel', 'cli']);
    });

    it('stays under its alias when only the window says what that names, listed with that org and never counted as its own', () => {
      const dir = folder();
      appendDiskAuditEntry(dir, filed, 'cli');
      const trail = machineTrail(openStore(), {
        folder: dir,
        log: () => undefined,
        orgs: () => [{ alias: 'uat', username: 'someone@uat.example.com', orgId: TARGET }],
      });

      // Offered once, and found under the org that bears the name.
      expect(trail.list().facets.orgs).toEqual([{ orgId: TARGET, orgAlias: 'uat' }]);
      const listed = trail.list({ orgId: TARGET }).entries;
      expect(listed).toEqual([
        expect.objectContaining({ id: 'cli', orgId: 'uat', orgAlias: 'uat', likelyOrgId: TARGET }),
      ]);
      // Neither Home nor the launcher says that org was written to.
      expect(trail.list({ orgId: TARGET, writesOnly: true }).total).toBe(0);
      expect(trail.list({ writesOnly: true }).total).toBe(1);
      expect(lastRunOf(trail, [TARGET])).toBeUndefined();
    });

    it('says of a scratch org made again under its name that the restore into the one before it may be another’s', () => {
      const store = openStore();
      const dir = folder();
      // Restored in July into the org "dev" named then, of which nothing is left here.
      appendDiskAuditEntry(
        dir,
        entry({
          id: 'july',
          action: 'backup_restore',
          module: 'dataops',
          orgId: 'dev',
          orgAlias: 'dev',
          timestamp: '2026-07-01T10:00:00.000Z',
        }),
        'cli',
      );
      // Its first seed, months later, into the one that bears the name since.
      new AuditTrailStore(store).append(entry({ id: 'first', orgAlias: 'dev' }));
      const trail = machineTrail(store, {
        folder: dir,
        log: () => undefined,
        orgs: () => [{ alias: 'dev', orgId: TARGET }],
      });

      expect(trail.entries().find(({ id }) => id === 'july')).toMatchObject({
        orgId: 'dev',
        orgAlias: 'dev',
        likelyOrgId: TARGET,
      });
      expect(trail.list({ orgId: TARGET, writesOnly: true }).entries.map((e) => e.id)).toEqual([
        'first',
      ]);
    });

    it('is told by the window when it was filed under a username, which is one org’s alone', () => {
      const dir = folder();
      appendDiskAuditEntry(
        dir,
        entry({ id: 'by-username', orgId: 'someone@uat.example.com' }),
        'cli',
      );
      const window = [{ alias: 'uat', username: 'someone@uat.example.com', orgId: TARGET }];
      const trail = machineTrail(openStore(), {
        folder: dir,
        log: () => undefined,
        orgs: () => window,
      });

      expect(trail.list({ orgId: TARGET }).entries[0]).not.toHaveProperty('likelyOrgId');
      expect(lastRunOf(trail, [TARGET])?.id).toBe('by-username');
      window.splice(0);
      expect(trail.list({ orgId: TARGET }).total).toBe(0);
    });

    it('stays with the org the alias named then, whatever the window has under it since', () => {
      const store = openStore();
      const dir = folder();
      new AuditTrailStore(store).append(
        entry({
          id: 'before',
          orgId: OTHER,
          orgAlias: 'uat',
          timestamp: '2026-11-30T10:00:00.000Z',
        }),
      );
      appendDiskAuditEntry(dir, filed, 'cli');

      const trail = machineTrail(store, {
        folder: dir,
        log: () => undefined,
        orgs: () => [{ alias: 'uat', orgId: TARGET }],
      });

      expect(trail.list({ orgId: OTHER }).entries.map((e) => e.id)).toEqual(['cli', 'before']);
      expect(trail.list({ orgId: TARGET }).total).toBe(0);
      // When the alias changed hands, nothing says: it is not counted as either's.
      expect(lastRunOf(trail, [OTHER])?.id).toBe('before');
    });
  });

  it('names the last run that wrote to an org, wherever it was started, and none for an org with none', () => {
    const store = openStore();
    const dir = folder();
    new AuditTrailStore(store).append(
      entry({ id: 'panel', timestamp: '2026-12-01T10:00:00.000Z' }),
    );
    appendDiskAuditEntry(
      dir,
      entry({
        id: 'cli',
        module: 'sync',
        outcome: 'partial',
        timestamp: '2026-12-02T10:00:00.000Z',
      }),
      'cli',
    );
    const trail = machineTrail(store, { folder: dir, log: () => undefined });

    expect(lastRunOf(trail, [TARGET])).toEqual({
      id: 'cli',
      action: 'seed_execute',
      module: 'sync',
      outcome: 'partial',
      timestamp: '2026-12-02T10:00:00.000Z',
    });
    expect(lastRunOf(trail, [OTHER])).toBeUndefined();
  });

  it("names a refreshed sandbox's last run by any of its keys, and passes over a run that wrote nothing", () => {
    const store = openStore();
    const dir = folder();
    // The sandbox was TARGET when it was registered, and OTHER since its refresh.
    new AuditTrailStore(store).append(
      entry({ id: 'panel', timestamp: '2026-12-01T10:00:00.000Z' }),
    );
    appendDiskAuditEntry(
      dir,
      entry({ id: 'cli', orgId: OTHER, module: 'sync', timestamp: '2026-12-02T10:00:00.000Z' }),
      'cli',
    );
    new AuditTrailStore(store).append(
      entry({
        id: 'verify',
        action: 'sync_verify',
        module: 'sync',
        timestamp: '2026-12-03T10:00:00.000Z',
      }),
    );
    new AuditTrailStore(store).append(
      entry({ id: 'refused', outcome: 'stopped', timestamp: '2026-12-03T11:00:00.000Z' }),
    );
    const trail = machineTrail(store, { folder: dir, log: () => undefined });

    expect(lastRunOf(trail, [TARGET, OTHER.slice(0, 15)])?.id).toBe('cli');
    expect(lastRunOf(trail, [TARGET])?.id).toBe('panel');
  });

  it('names the action of the last run, so a removal of a seed is not read as a seed', () => {
    // A removal files under the module of the run it takes back: the module
    // alone said "seed" of the run that emptied the org again.
    const store = openStore();
    const dir = folder();
    new AuditTrailStore(store).append(entry({ id: 'seed', timestamp: '2026-12-01T10:00:00.000Z' }));
    new AuditTrailStore(store).append(
      entry({ id: 'removal', action: 'cleanup_delete', timestamp: '2026-12-01T11:00:00.000Z' }),
    );
    const trail = machineTrail(store, { folder: dir, log: () => undefined });

    expect(lastRunOf(trail, [TARGET])).toMatchObject({
      id: 'removal',
      action: 'cleanup_delete',
      module: 'seed',
    });
  });

  it('names no last run when the trail on disk could not be read: the one listed may not be the last', () => {
    const store = openStore();
    new AuditTrailStore(store).append(entry({ id: 'panel' }));
    const dir = folder();
    // There and not a file that reads: a folder in its place, on every system.
    mkdirSync(auditTrailFileOf(dir), { recursive: true });
    const trail = machineTrail(store, { folder: dir, log: () => undefined });

    expect(() => lastRunOf(trail, [TARGET])).toThrow(auditTrailFileOf(dir));
    // Nor "no run" for an org the panel recorded none of.
    expect(() => lastRunOf(trail, [OTHER])).toThrow(auditTrailFileOf(dir));
  });

  it('reads the trail on disk again once a run has added to it', () => {
    const store = openStore();
    const dir = folder();
    const trail = machineTrail(store, { folder: dir, log: () => undefined });
    expect(trail.entries()).toEqual([]);

    appendDiskAuditEntry(dir, entry({ id: 'later' }), 'cli');

    expect(trail.entries().map((e) => e.id)).toEqual(['later']);
  });
});
