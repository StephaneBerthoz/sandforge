import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, type Mock } from 'vitest';
import type { AuditLogEntry, SalesforceOrg } from '@sandforge/shared';

import {
  AUDIT_TRAIL_LIMIT,
  AuditTrailStore,
  auditEntryOf,
  auditUserKey,
  emptyCounts,
  endRunBegun,
  noteRunBegun,
  noteRunWritten,
  onRunRecorded,
  pageOf,
  recordRunUnderWay,
  recordWriteRun,
  wroteToOrg,
} from './auditTrail.js';
import type { AuditDeps, WriteRun } from './auditTrail.js';
import { diskAuditTrail, shareRunsOnDisk } from './diskAuditTrail.js';
import { LineageStore } from './lineage.js';
import { othersNotedIn, runsNotedIn, uncountedWritesOf } from '../forge/storageWritten.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';

const TARGET = '00D000000000001AAA';
const SOURCE = '00D000000000002AAA';

/** A ConfigStore over a backend the test keeps, to reopen it as a restart would. */
function openStore(backend = new InMemoryConfigStoreBackend()): ConfigStore {
  const store = new ConfigStore(backend);
  store.initialize();
  return store;
}

function makeDeps(configStore = openStore()): AuditDeps & { log: Mock<(msg: string) => void> } {
  const aliases: Record<string, string> = { [TARGET]: 'target-sandbox', [SOURCE]: 'source-uat' };
  return {
    configStore,
    orgManager: {
      getOrg: (id: string) =>
        aliases[id] ? ({ id, alias: aliases[id] } as unknown as SalesforceOrg) : undefined,
    },
    log: vi.fn(),
  };
}

const entry = (over: Partial<AuditLogEntry> = {}): AuditLogEntry => ({
  id: 'e-1',
  action: 'sync_execute',
  module: 'sync',
  orgId: TARGET,
  details: {},
  timestamp: '2026-09-01T10:00:00.000Z',
  ...over,
});

const run = (over: Partial<WriteRun> = {}): WriteRun => ({
  action: 'forge_execute',
  module: 'forge',
  operationId: 'op-1',
  orgId: TARGET,
  outcome: 'success',
  objects: [{ ...emptyCounts('Account'), created: 3, failed: 1 }],
  source: { origin: 'org', orgId: SOURCE },
  ...over,
});

describe('AuditTrailStore', () => {
  it('lists entries newest first', () => {
    const store = new AuditTrailStore(openStore());
    store.append(entry({ id: 'old' }));
    store.append(entry({ id: 'new' }));

    expect(store.list().entries.map((e) => e.id)).toEqual(['new', 'old']);
  });

  it('keeps the newest entries past its bound and drops the oldest', () => {
    const store = new AuditTrailStore(openStore(), 3);
    for (const id of ['1', '2', '3', '4', '5']) store.append(entry({ id }));

    const page = store.list();
    expect(page.entries.map((e) => e.id)).toEqual(['5', '4', '3']);
    expect(page.total).toBe(3);
  });

  it('is bounded at two thousand entries by default', () => {
    expect(AUDIT_TRAIL_LIMIT).toBe(2_000);
  });

  it('survives a restart: a store reopened over the same backend reads what was written', () => {
    // ConfigStore is globalState in the product; a new instance over the same
    // backend is what the next activation sees.
    const backend = new InMemoryConfigStoreBackend();
    new AuditTrailStore(openStore(backend)).append(entry({ id: 'kept' }));

    const reopened = new AuditTrailStore(openStore(backend));

    expect(reopened.list().entries.map((e) => e.id)).toEqual(['kept']);
  });

  it('filters by module and by org, and says how many match before paging', () => {
    const store = new AuditTrailStore(openStore());
    store.append(entry({ id: 'a', module: 'sync' }));
    store.append(entry({ id: 'b', module: 'forge' }));
    store.append(entry({ id: 'c', module: 'sync', orgId: SOURCE }));
    store.append(entry({ id: 'd', module: 'sync' }));

    const bySync = store.list({ module: 'sync' });
    expect(bySync.entries.map((e) => e.id)).toEqual(['d', 'c', 'a']);
    expect(bySync.total).toBe(3);

    const bySyncOnTarget = store.list({ module: 'sync', orgId: TARGET });
    expect(bySyncOnTarget.entries.map((e) => e.id)).toEqual(['d', 'a']);
  });

  it('keeps the entries from a time on when asked, and counts those alone: what Home counts over seven days', () => {
    const store = new AuditTrailStore(openStore());
    store.append(entry({ id: 'week-before', timestamp: '2026-11-20T10:00:00.000Z' }));
    store.append(entry({ id: 'this-week', timestamp: '2026-11-30T10:00:00.000Z' }));
    store.append(entry({ id: 'today', timestamp: '2026-12-03T09:00:00.000Z' }));

    const week = store.list({ since: '2026-11-26T09:00:00.000Z', limit: 1 });

    expect(week.entries.map((e) => e.id)).toEqual(['today']);
    expect(week.total).toBe(2);
  });

  it('pages through the matching entries', () => {
    const store = new AuditTrailStore(openStore());
    for (const id of ['1', '2', '3', '4', '5']) store.append(entry({ id }));

    const second = store.list({ offset: 2, limit: 2 });

    expect(second.entries.map((e) => e.id)).toEqual(['3', '2']);
    expect(second.total).toBe(5);
    expect(second.offset).toBe(2);
  });

  it('offers every module and org of the trail, whatever the filter, under the latest alias', () => {
    const store = new AuditTrailStore(openStore());
    store.append(entry({ id: 'a', module: 'sync', orgAlias: 'renamed-before' }));
    store.append(entry({ id: 'b', module: 'forge', orgId: SOURCE, orgAlias: 'source-uat' }));
    store.append(entry({ id: 'c', module: 'sync', orgAlias: 'target-sandbox' }));

    const { facets } = store.list({ module: 'forge' });

    expect(facets.modules).toEqual(['forge', 'sync']);
    expect(facets.orgs).toEqual([
      { orgId: TARGET, orgAlias: 'target-sandbox' },
      { orgId: SOURCE, orgAlias: 'source-uat' },
    ]);
  });

  it('skips a stored value it cannot read instead of handing it to the page', () => {
    const configStore = openStore();
    configStore.set('audit:trail', [{ nonsense: true }, entry({ id: 'fine' }), 'text'], 'audit');

    expect(new AuditTrailStore(configStore).list().entries.map((e) => e.id)).toEqual(['fine']);
  });
});

describe('pageOf', () => {
  /** The org a refreshed sandbox became: a command line files its runs under it. */
  const REFRESHED = '00D000000000003AAA';

  it("keeps the entries of any of an org's keys, an Organization Id in either form: a refreshed sandbox's command-line runs with its panel runs", () => {
    const page = pageOf(
      [
        entry({ id: 'cli-after-refresh', orgId: REFRESHED }),
        entry({ id: 'other-org', orgId: SOURCE }),
        entry({ id: 'panel', orgId: TARGET }),
        entry({ id: 'cli-fifteen', orgId: TARGET.slice(0, 15) }),
      ],
      { orgIds: [TARGET, REFRESHED.slice(0, 15)] },
    );

    expect(page.entries.map((e) => e.id)).toEqual(['cli-after-refresh', 'panel', 'cli-fifteen']);
    expect(page.total).toBe(3);
  });

  it('keeps, asked for the runs that wrote, neither a verification, a rehearsal, a take nor a run stopped before it wrote', () => {
    const newestFirst = [
      entry({ id: 'sync', action: 'sync_execute', outcome: 'success' }),
      entry({ id: 'sync-verify', action: 'sync_verify', outcome: 'success' }),
      entry({ id: 'masking-verify', action: 'masking_verify', outcome: 'success' }),
      entry({ id: 'forge-verify', action: 'forge_verify', outcome: 'success' }),
      entry({ id: 'rehearsal', action: 'forge_rehearse', outcome: 'success' }),
      entry({ id: 'take', action: 'checkpoint_take', outcome: 'success' }),
      entry({ id: 'export', action: 'checkpoint_export', outcome: 'success' }),
      entry({ id: 'refused', action: 'seed_execute', outcome: 'stopped' }),
      entry({ id: 'masking', action: 'anonymize_execute', outcome: 'partial' }),
      entry({ id: 'deploy', action: 'metadata_deploy', outcome: 'failure' }),
      entry({ id: 'users', action: 'users_apply', outcome: 'cancelled' }),
      entry({ id: 'cleanup', action: 'cleanup_delete', outcome: 'success' }),
    ];

    const wrote = pageOf(newestFirst, { writesOnly: true });

    expect(wrote.entries.map((e) => e.id)).toEqual([
      'sync',
      'masking',
      'deploy',
      'users',
      'cleanup',
    ]);
    expect(pageOf(newestFirst).total).toBe(newestFirst.length);
  });
});

describe('wroteToOrg', () => {
  it('says a run of an action that writes wrote, unless it was stopped before it did', () => {
    expect(wroteToOrg({ action: 'seed_execute', outcome: 'failure' })).toBe(true);
    expect(wroteToOrg({ action: 'seed_execute' })).toBe(true);
    expect(wroteToOrg({ action: 'seed_execute', outcome: 'stopped' })).toBe(false);
    expect(wroteToOrg({ action: 'sync_verify', outcome: 'success' })).toBe(false);
  });
});

describe('recordWriteRun', () => {
  it('records one entry with the org, its alias, the source, the outcome and the counts', () => {
    const deps = makeDeps();

    recordWriteRun(deps, run({ guard: 'confirmed' }), new Date('2026-09-02T08:00:00.000Z'));

    const [recorded] = new AuditTrailStore(deps.configStore).list().entries;
    expect(recorded).toMatchObject({
      action: 'forge_execute',
      module: 'forge',
      orgId: TARGET,
      orgAlias: 'target-sandbox',
      sourceOrgId: SOURCE,
      sourceOrgAlias: 'source-uat',
      operationId: 'op-1',
      outcome: 'success',
      guard: 'confirmed',
      objects: [{ objectApiName: 'Account', created: 3, updated: 0, deleted: 0, failed: 1 }],
      timestamp: '2026-09-02T08:00:00.000Z',
    });
    expect(typeof recorded.id).toBe('string');
  });

  it('keeps what the run says of itself beside its counts, and its code with it', () => {
    const deps = makeDeps();
    const details = { contactPoints: 'neutralized', contactPointFields: 2, contactPointValues: 7 };

    recordWriteRun(deps, run({ details }));
    recordWriteRun(deps, run({ operationId: 'op-2', details, code: 'RUN_CANCELLED' }));

    const [second, first] = new AuditTrailStore(deps.configStore).list().entries;
    expect(first.details).toEqual(details);
    expect(second.details).toEqual({ ...details, code: 'RUN_CANCELLED' });
  });

  it('names the user the run wrote as by a short hash of the username, never by the username', () => {
    const deps = makeDeps();
    deps.orgManager = {
      getOrg: (id: string) =>
        ({ id, alias: 'target-sandbox', username: 'Qa.Runner@Example.test' }) as SalesforceOrg,
    };

    recordWriteRun(deps, run());

    const [recorded] = new AuditTrailStore(deps.configStore).list().entries;
    const expected = `sha256:${createHash('sha256').update('qa.runner@example.test').digest('hex').slice(0, 12)}`;
    expect(recorded.userId).toBe(expected);
    expect(JSON.stringify(recorded)).not.toMatch(/runner|example/i);
  });

  it('names an org whose alias the registry gave its username by its own name, else its Organization Id', () => {
    const deps = makeDeps();
    deps.orgManager = {
      getOrg: (id: string) =>
        ({
          id,
          alias: 'qa.runner@example.test',
          username: 'qa.runner@example.test',
          orgId: id === TARGET ? '00D000000000001AAA' : '00D000000000002AAA',
          ...(id === TARGET ? { organizationName: 'Example Target' } : {}),
        }) as SalesforceOrg,
    };

    recordWriteRun(deps, run());

    const [recorded] = new AuditTrailStore(deps.configStore).list().entries;
    expect(recorded).toMatchObject({
      orgAlias: 'Example Target',
      sourceOrgAlias: '00D000000000002AAA',
    });
    expect(JSON.stringify(recorded)).not.toMatch(/runner/i);
  });

  it('names no user when the registry holds no username for the org', () => {
    const deps = makeDeps();

    recordWriteRun(deps, run());

    expect(new AuditTrailStore(deps.configStore).list().entries[0]).not.toHaveProperty('userId');
    expect(auditUserKey('   ')).toBeUndefined();
  });

  it('gives the same user the same key whatever the case of the username', () => {
    expect(auditUserKey('Admin@Example.test')).toBe(auditUserKey('admin@example.test'));
    expect(auditUserKey('admin@example.test')).not.toBe(auditUserKey('other@example.test'));
  });

  it('keeps how the run was set up, as the path said it, and nothing for a path that says nothing', () => {
    const deps = makeDeps();
    const context = {
      anonymized: true,
      contactPoints: 'neutralized' as const,
      reviewSkipped: true,
      rehearsedMinutesBefore: 4,
      confirmed: ['automation' as const],
      decisions: [{ kind: 'map_value' as const, count: 2, rows: 9 }],
    };

    recordWriteRun(deps, run({ context }));
    recordWriteRun(deps, run({ operationId: 'op-2', action: 'sync_execute' }));

    const [second, first] = new AuditTrailStore(deps.configStore).list().entries;
    expect(first.context).toEqual(context);
    expect(second).not.toHaveProperty('context');
  });

  it('names the checkpoint a run took before its first write, the run a take was made for, and the fit of a run, and nothing of them for a run without', () => {
    const deps = makeDeps();

    recordWriteRun(deps, run({ checkpointId: 'ck-20261101-090000-a1b2' }));
    recordWriteRun(
      deps,
      run({
        action: 'checkpoint_take',
        module: 'checkpoint',
        operationId: 'op-take',
        source: undefined,
        objects: [],
        beforeRun: { module: 'forge', operationId: 'op-1' },
      }),
    );
    recordWriteRun(
      deps,
      run({
        action: 'seed_execute',
        module: 'seed',
        operationId: 'op-seed',
        fit: { module: 'seed', share: 0.21, kept: 1597, inSource: 7600 },
      }),
    );
    recordWriteRun(deps, run({ operationId: 'op-plain' }));

    const [plain, seeded, take, forge] = new AuditTrailStore(deps.configStore).list().entries;
    expect(forge).toMatchObject({ checkpointId: 'ck-20261101-090000-a1b2' });
    expect(take).toMatchObject({
      action: 'checkpoint_take',
      beforeRun: { module: 'forge', operationId: 'op-1' },
    });
    expect(seeded.fit).toEqual({ module: 'seed', share: 0.21, kept: 1597, inSource: 7600 });
    for (const key of ['checkpointId', 'beforeRun', 'fit']) {
      expect(plain, key).not.toHaveProperty(key);
    }
  });

  it('keeps what the target did after a command-line run, as counts, and nothing of it for a run without', () => {
    const deps = makeDeps();
    const orgReaction = {
      made: [{ objectApiName: 'Task', count: 20 }],
      late: [],
      untied: [{ objectApiName: 'Task', count: 2 }],
      jobs: [{ jobType: 'Queueable', status: 'Failed', count: 1, errors: 1 }],
      looked: 50,
      notLooked: 112,
    };

    recordWriteRun(deps, run({ operationId: 'op-observed', orgReaction }));
    recordWriteRun(deps, run({ operationId: 'op-plain' }));

    const [plain, observed] = new AuditTrailStore(deps.configStore).list().entries;
    expect(observed.orgReaction).toEqual(orgReaction);
    expect(plain).not.toHaveProperty('orgReaction');
  });

  it('says a removal took up what an earlier one left, and when that one ended', () => {
    const deps = makeDeps();

    recordWriteRun(
      deps,
      run({
        action: 'cleanup_delete',
        objects: [{ ...emptyCounts('Order'), deleted: 2 }],
        source: undefined,
        leftBy: '2026-09-29T15:51:27.295Z',
      }),
    );
    recordWriteRun(deps, run({ action: 'cleanup_delete', operationId: 'op-2', source: undefined }));

    const [second, first] = new AuditTrailStore(deps.configStore).list().entries;
    expect(first).toMatchObject({ action: 'cleanup_delete', leftBy: '2026-09-29T15:51:27.295Z' });
    expect(second).not.toHaveProperty('leftBy');
  });

  it('keeps the lineage of a run that carried records: source, one node per object, target', () => {
    const deps = makeDeps();

    recordWriteRun(deps, run());

    const lineage = new LineageStore(deps.configStore).get('op-1');
    expect(lineage?.nodes.map((n) => [n.type, n.label, n.recordCount])).toEqual([
      ['source', 'source-uat', undefined],
      ['object', 'Account', 3],
      ['destination', 'target-sandbox', undefined],
    ]);
  });

  it('counts the lineage from the run’s own id map when it hands one over', () => {
    const deps = makeDeps();

    recordWriteRun(deps, run({ carried: { Account: 5 } }));

    const lineage = new LineageStore(deps.configStore).get('op-1');
    expect(lineage?.nodes.find((n) => n.type === 'object')?.recordCount).toBe(5);
  });

  it('keeps no lineage for a run the guard stopped: nothing moved', () => {
    const deps = makeDeps();

    recordWriteRun(
      deps,
      run({ outcome: 'stopped', guard: 'refused', objects: [], source: undefined }),
    );

    expect(new AuditTrailStore(deps.configStore).list().entries[0]).toMatchObject({
      outcome: 'stopped',
      guard: 'refused',
      objects: [],
    });
    expect(new LineageStore(deps.configStore).get()).toBeNull();
  });

  describe('with sandforge.safety.auditLogging off', () => {
    /** Settings where the switch reads `value`. */
    const settings = (value: boolean): AuditDeps['services'] => ({
      getSandforgeSetting: <T>(key: string, fallback: T): T =>
        (key === 'safety.auditLogging' ? value : fallback) as T,
    });

    it('records a run without the decision the guard took about it', () => {
      const deps = { ...makeDeps(), services: settings(false) };

      recordWriteRun(deps, run({ guard: 'confirmed' }));

      const [recorded] = new AuditTrailStore(deps.configStore).list().entries;
      expect(recorded.outcome).toBe('success');
      expect(recorded).not.toHaveProperty('guard');
    });

    it('records nothing of a run the guard stopped: it was only a decision', () => {
      const deps = { ...makeDeps(), services: settings(false) };

      recordWriteRun(deps, run({ outcome: 'stopped', guard: 'refused', objects: [] }));

      expect(new AuditTrailStore(deps.configStore).list().total).toBe(0);
    });

    it('records a run a check of its own stopped, with its code: that was no decision', () => {
      const deps = { ...makeDeps(), services: settings(false) };

      recordWriteRun(
        deps,
        run({ outcome: 'stopped', objects: [], source: undefined, code: 'NOT_INITIALIZED' }),
      );

      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({ outcome: 'stopped', details: { code: 'NOT_INITIALIZED' } }),
      ]);
    });

    it('ends what a run the guard stopped had noted as begun, though nothing of it is recorded', () => {
      // Its entry was its end: returned before it, the run stayed "still
      // writing" to the storage gates of its org for as long as its process ran.
      const org = '00D000000000006AAA';
      const deps = { ...makeDeps(), services: settings(false) };
      noteRunBegun({ action: 'frozen_load', orgId: org, operationId: 'op-stopped' }, 4);

      recordWriteRun(
        deps,
        run({ orgId: org, operationId: 'op-stopped', outcome: 'stopped', objects: [] }),
      );

      expect(new AuditTrailStore(deps.configStore).list().total).toBe(0);
      expect(uncountedWritesOf(org, 50, (_object, rows) => rows * 1024 * 1024)).toBeUndefined();
    });

    it('keeps both when the switch is on, as it is by default', () => {
      const deps = { ...makeDeps(), services: settings(true) };

      recordWriteRun(deps, run({ outcome: 'stopped', guard: 'refused', objects: [] }));

      expect(new AuditTrailStore(deps.configStore).list().entries[0].guard).toBe('refused');
    });
  });

  it('notes what a run created and deleted in its org for the next storage gate, and nothing for a run that wrote no record', () => {
    // An org of its own: the other tests of this file record runs into theirs.
    const org = '00D000000000009AAA';
    const records = (orgId: string) =>
      uncountedWritesOf(orgId, 5, (_object, rows) => rows * 1024 * 1024);
    const deps = makeDeps();
    recordWriteRun(deps, run({ orgId: org, action: 'compare_execute', module: 'compare' }));
    recordWriteRun(deps, run({ orgId: org, outcome: 'stopped', objects: [] }));
    // A rehearsal rolls back what it creates.
    recordWriteRun(deps, run({ orgId: org, action: 'forge_rehearse' }));
    expect(records(org)).toBeUndefined();

    recordWriteRun(deps, run({ orgId: org }));
    expect(records(org)).toMatchObject({ mb: 3, runs: 1 });
    // A removal of them: what the run wrote, freed.
    recordWriteRun(
      deps,
      run({
        orgId: org,
        action: 'delete_execute',
        objects: [{ ...emptyCounts('Account'), deleted: 3 }],
      }),
    );
    expect(records(org)).toBeUndefined();
  });

  it('notes what a run let through is about to write, until its entry, written or stopped, closes it', () => {
    const org = '00D000000000008AAA';
    const records = (orgId: string) =>
      uncountedWritesOf(orgId, 50, (_object, rows) => rows * 1024 * 1024);
    const deps = makeDeps();

    noteRunBegun({ action: 'forge_execute', orgId: org, operationId: 'op-a' }, 4);
    // A deploy or a rehearsal writes no record a gate counts.
    noteRunBegun({ action: 'forge_rehearse', orgId: org, operationId: 'op-r' }, 9);
    expect(records(org)).toMatchObject({ mb: 4, runs: 1, writing: 1 });

    // Failed before it wrote: its entry ends it, nothing left to take off.
    recordWriteRun(deps, run({ orgId: org, operationId: 'op-a', outcome: 'failure', objects: [] }));
    expect(records(org)).toBeUndefined();
  });

  it('ends, once its operation is over, a run this window noted as begun and never as ended, taken for what it was let through', () => {
    // A run of the panel whose path never recorded it stayed "still writing"
    // for a day: its process, the window's, ran on.
    const org = '00D000000000007AAA';
    const records = (orgId: string) =>
      uncountedWritesOf(orgId, 50, (_object, rows) => rows * 1024 * 1024);
    const deps = makeDeps();

    noteRunBegun({ action: 'seed_execute', orgId: org, operationId: 'op-lost' }, 4);
    endRunBegun('op-lost');
    expect(records(org)).toEqual({ mb: 4, runs: 1, minutes: 1 });

    // A run whose entry ended it is left as its entry says: 3 MB written.
    noteRunBegun({ action: 'seed_execute', orgId: org, operationId: 'op-kept' }, 9);
    recordWriteRun(deps, run({ orgId: org, operationId: 'op-kept' }));
    endRunBegun('op-kept');
    // Nor is an operation that noted nothing touched.
    endRunBegun('op-never-begun');
    expect(records(org)).toEqual({ mb: 7, runs: 2, minutes: 1 });
  });

  it('dates a run from when it was let through to write, for the sweep of another run to tell when it wrote', () => {
    // A restore begun in the window of a clone and ended an hour after it was
    // dated by its end alone, and the sweep of the clone's removal took what
    // the restore had brought back under the clone's records.
    const deps = makeDeps();
    const detailsOf = (operationId: string) =>
      new AuditTrailStore(deps.configStore)
        .list()
        .entries.find((entry) => entry.operationId === operationId)?.details;
    const began = new Date('2026-10-15T09:04:00.000Z');
    const ended = new Date('2026-10-15T10:04:00.000Z');
    for (const action of ['backup_restore', 'anonymize_execute'] as const) {
      noteRunBegun({ action, orgId: 'org-t', operationId: `op-${action}` }, 0, began);
      // Noted again as it goes on: it began at the first.
      noteRunBegun({ action, orgId: 'org-t', operationId: `op-${action}` }, 0, ended);
      recordWriteRun(deps, run({ action, operationId: `op-${action}` }), ended);
      expect(detailsOf(`op-${action}`)).toEqual({ startedAt: began.toISOString() });
    }

    // One that says itself when it began is dated as it says.
    noteRunBegun({ action: 'frozen_load', orgId: 'org-t', operationId: 'op-load' }, 4, ended);
    const details = { startedAt: began.toISOString() };
    recordWriteRun(deps, run({ action: 'frozen_load', operationId: 'op-load', details }), ended);
    expect(detailsOf('op-load')).toEqual(details);

    // Stopped before it wrote, or another entry under its operation: no date.
    noteRunBegun({ action: 'seed_execute', orgId: 'org-t', operationId: 'op-stop' }, 0, began);
    recordWriteRun(deps, run({ action: 'checkpoint_take', operationId: 'op-stop' }), ended);
    expect(detailsOf('op-stop')).toEqual({});
    recordWriteRun(
      deps,
      run({ action: 'seed_execute', operationId: 'op-stop', outcome: 'stopped', objects: [] }),
      ended,
    );
    expect(detailsOf('op-stop')).toEqual({});
  });

  it('notes a masking as it begins and as it ends, for the sweep of a run beside it, and no storage check weighs it', () => {
    // Named by the trail alone, once it ended, a masking still running or
    // killed was no run of the window to the removal of a clone.
    const org = '00D000000000006AAA';
    const masking = { action: 'anonymize_execute', orgId: org, operationId: 'op-mask' } as const;
    const began = new Date('2026-10-15T09:04:00.000Z');

    noteRunBegun(masking, 0, began);
    const now = { now: new Date('2026-10-15T09:10:00.000Z') };
    expect(runsNotedIn(org, now)).toMatchObject([
      { id: 'op-mask', action: 'anonymize_execute', from: began.getTime(), to: now.now.getTime() },
    ]);
    expect(uncountedWritesOf(org, 5, () => 1024, now)).toBeUndefined();

    recordWriteRun(makeDeps(), run({ ...masking, module: 'dataops', objects: [] }), now.now);
    expect(runsNotedIn(org, now)).toMatchObject([{ id: 'op-mask', ended: true }]);
  });

  it("weighs a run's end as its gate weighed each record of it, when the gate says", () => {
    // 10 person accounts let through at 4 KB each, ended as 10 accounts.
    const org = '00D000000000005AAA';
    const deps = makeDeps();
    noteRunBegun(
      { action: 'sync_execute', orgId: org, operationId: 'op-persons' },
      { mb: (10 * 4) / 1024, rowBytes: { Account: 4 * 1024 } },
    );
    recordWriteRun(
      deps,
      run({
        orgId: org,
        operationId: 'op-persons',
        action: 'sync_execute',
        module: 'sync',
        objects: [{ ...emptyCounts('Account'), created: 10 }],
      }),
    );

    expect(uncountedWritesOf(org, 50, (_object, rows) => rows * 2 * 1024)).toEqual({
      mb: (10 * 4) / 1024,
      runs: 1,
      minutes: 1,
    });
  });

  it('logs a store that cannot be written instead of failing the run it records', () => {
    const deps = makeDeps();
    deps.configStore = {
      get: () => undefined,
      set: () => {
        throw new Error('disk full');
      },
    };

    expect(() => recordWriteRun(deps, run())).not.toThrow();
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('disk full'));
  });

  it("adds a command line's run to this machine's trail on disk, marked by where it was started, and the panel's to its store alone", () => {
    const folder = mkdtempSync(join(tmpdir(), 'sandforge-journal-'));
    const before = process.env['SANDFORGE_JOURNAL_DIR'];
    process.env['SANDFORGE_JOURNAL_DIR'] = folder;
    try {
      const commandLine = makeDeps();
      shareRunsOnDisk(commandLine.configStore, () => 'mcp');
      recordWriteRun(commandLine, run({ operationId: 'op-cli' }));
      recordWriteRun(makeDeps(), run({ operationId: 'op-panel' }));

      const onDisk = diskAuditTrail(join(folder, 'audit'), () => undefined).read();
      expect(onDisk.map((e) => [e.operationId, e.surface, e.orgAlias])).toEqual([
        ['op-cli', 'mcp', 'target-sandbox'],
      ]);
      // The same entry in the command's own store, which no other reads.
      expect(new AuditTrailStore(commandLine.configStore).list().entries[0]?.id).toBe(
        onDisk[0]?.id,
      );
    } finally {
      if (before === undefined) delete process.env['SANDFORGE_JOURNAL_DIR'];
      else process.env['SANDFORGE_JOURNAL_DIR'] = before;
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('keeps the entry in the store and says so apart when the trail on disk cannot be written', () => {
    const folder = mkdtempSync(join(tmpdir(), 'sandforge-journal-'));
    const before = process.env['SANDFORGE_JOURNAL_DIR'];
    // A file where the trail's folder goes: nothing can be made under it.
    writeFileSync(join(folder, 'audit'), '');
    process.env['SANDFORGE_JOURNAL_DIR'] = folder;
    try {
      const deps = makeDeps();
      shareRunsOnDisk(deps.configStore, () => 'cli');
      recordWriteRun(deps, run());

      expect(new AuditTrailStore(deps.configStore).list().total).toBe(1);
      expect(deps.log).toHaveBeenCalledWith(
        expect.stringMatching(/was not added to this machine's trail/),
      );
      expect(deps.log).not.toHaveBeenCalledWith(expect.stringMatching(/was not recorded/));
    } finally {
      if (before === undefined) delete process.env['SANDFORGE_JOURNAL_DIR'];
      else process.env['SANDFORGE_JOURNAL_DIR'] = before;
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('tells each entry it keeps to whoever listens, until they stop, and a run the guard stopped unrecorded to none', () => {
    const told: AuditLogEntry[] = [];
    const stop = onRunRecorded((recorded) => told.push(recorded));
    try {
      recordWriteRun(makeDeps(), run({ action: 'seed_execute', module: 'seed' }));
      const deps = {
        ...makeDeps(),
        services: { getSandforgeSetting: <T>(): T => false as T },
      };
      recordWriteRun(deps, run({ outcome: 'stopped', guard: 'declined' }));
    } finally {
      stop();
    }
    recordWriteRun(makeDeps(), run());

    expect(told.map((e) => [e.action, e.outcome])).toEqual([['seed_execute', 'success']]);
  });
});

describe('recordRunUnderWay', () => {
  const deployment = (over: Partial<WriteRun> = {}): WriteRun =>
    run({ action: 'metadata_deploy', module: 'compare', objects: [], ...over });

  it('keeps a run the org goes on with as left running, until its end takes its place', () => {
    const deps = makeDeps();
    const store = new AuditTrailStore(deps.configStore);

    const underWay = recordRunUnderWay(
      deps,
      deployment({ details: { deployId: '0Af000000000002' } }),
      new Date('2026-12-01T10:00:00.000Z'),
    );
    recordWriteRun(deps, run({ operationId: 'op-2' }), new Date('2026-12-01T10:01:00.000Z'));

    expect(store.list().entries.map((e) => [e.operationId, e.outcome])).toEqual([
      ['op-2', 'success'],
      ['op-1', 'unsettled'],
    ]);

    recordWriteRun(
      deps,
      deployment({ outcome: 'failure', ...(underWay !== undefined ? { replaces: underWay } : {}) }),
      new Date('2026-12-01T10:02:00.000Z'),
    );

    // Listed once, where it ended.
    expect(store.list().entries.map((e) => [e.id === underWay, e.operationId, e.outcome])).toEqual([
      [true, 'op-1', 'failure'],
      [false, 'op-2', 'success'],
    ]);
  });

  it('tells no one listening and keeps no lineage: the run has not ended', () => {
    const deps = makeDeps();
    const told = vi.fn();
    const stop = onRunRecorded(told);

    recordRunUnderWay(deps, deployment());
    stop();

    expect(told).not.toHaveBeenCalled();
    expect(new LineageStore(deps.configStore).runs()).toEqual([]);
  });

  it("puts both in a command line's trail on disk, which reads as the end alone", () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-audit-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
    try {
      const deps = makeDeps();
      shareRunsOnDisk(deps.configStore, () => 'cli');
      const read = () =>
        diskAuditTrail(join(dir, 'audit'), () => undefined)
          .read()
          .map((e) => e.outcome);

      const underWay = recordRunUnderWay(deps, deployment());
      expect(read()).toEqual(['unsettled']);

      recordWriteRun(
        deps,
        deployment({ ...(underWay !== undefined ? { replaces: underWay } : {}) }),
      );
      expect(read()).toEqual(['success']);
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('logs a store that cannot be written instead of failing the run, whose end is then recorded on its own', () => {
    const deps = makeDeps();
    vi.spyOn(deps.configStore, 'set').mockImplementationOnce(() => {
      throw new Error('disk full');
    });

    expect(recordRunUnderWay(deps, deployment())).toBeUndefined();
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('disk full'));

    recordWriteRun(deps, deployment());
    expect(new AuditTrailStore(deps.configStore).list().entries).toHaveLength(1);
  });
});

describe('noteRunWritten', () => {
  it('names the objects a run changed records of, beside those it made', () => {
    noteRunWritten({
      action: 'sync_execute',
      orgId: TARGET,
      operationId: 'op-1',
      objects: [
        { ...emptyCounts('Account'), created: 3 },
        { ...emptyCounts('Contact'), updated: 2 },
        { ...emptyCounts('Case'), created: 1, deleted: 1 },
        { ...emptyCounts('Lead'), failed: 4 },
      ],
    });

    const { objects, every } = othersNotedIn(TARGET, 'another');
    expect([...objects].sort()).toEqual(['Account', 'Case', 'Contact']);
    expect(every).toBe(true);
  });

  it('names all it wrote to of a run that ended well, and of no other', () => {
    const wrote = (outcome: WriteRun['outcome']) => {
      const operationId = `op-${outcome}`;
      const load = { action: 'frozen_load', orgId: SOURCE, operationId } as const;
      noteRunBegun(load, 0);
      noteRunWritten({
        ...load,
        outcome,
        objects: [
          { ...emptyCounts('Account'), created: 3 },
          { ...emptyCounts('Contact'), updated: 2 },
        ],
      });
      return runsNotedIn(SOURCE).find(({ id }) => id === operationId);
    };

    expect(wrote('success')).toMatchObject({ ended: true, objects: ['Account', 'Contact'] });
    expect(wrote('partial')).toMatchObject({ ended: true });
    expect(wrote('partial')).not.toHaveProperty('objects');
  });

  it.each(['made', 'late', 'untied', 'ofCalls'] as const)(
    'does not say all that was written of a run whose read after it found records under %s',
    (found) => {
      const wrote = (operationId: string, count: number) => {
        const seed = { action: 'seed_execute', orgId: SOURCE, operationId } as const;
        noteRunBegun(seed, 0);
        noteRunWritten({
          ...seed,
          outcome: 'success',
          objects: [{ ...emptyCounts('Account'), created: 3 }],
          orgReaction: {
            made: [],
            late: [],
            untied: [],
            jobs: [],
            looked: 50,
            notLooked: 0,
            ...(count > 0 ? { [found]: [{ objectApiName: 'Task', count }] } : {}),
          },
        });
        return runsNotedIn(SOURCE).find(({ id }) => id === operationId);
      };

      expect(wrote(`quiet-${found}`, 0)).toMatchObject({ ended: true, objects: ['Account'] });
      expect(wrote(`busy-${found}`, 3)).toMatchObject({ ended: true });
      expect(wrote(`busy-${found}`, 3)).not.toHaveProperty('objects');
    },
  );
});

describe('auditEntryOf', () => {
  it('is the entry recordWriteRun keeps, and nothing for a run the guard stopped while decisions are not kept', () => {
    const now = new Date('2026-12-01T10:00:00.000Z');
    const built = auditEntryOf(makeDeps(), run(), now);
    const deps = makeDeps();
    recordWriteRun(deps, run(), now);
    const kept = new AuditTrailStore(deps.configStore).list().entries[0];

    expect({ ...built, id: 'x' }).toEqual({ ...kept, id: 'x' });
    expect(
      auditEntryOf(
        { ...makeDeps(), services: { getSandforgeSetting: <T>(): T => false as T } },
        run({ outcome: 'stopped', guard: 'refused' }),
      ),
    ).toBeUndefined();
  });
});
