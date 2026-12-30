import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuditLogEntry } from '@sandforge/shared';

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import type { ConfigEntry } from '../../core/storage/ConfigStoreBackend.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from '../audit/auditTrail.js';
import { organizationKey } from '../checkpoint/OrgCheckpointStore.js';
import {
  commandLineFrozenLoadsOf,
  commandLineMaskingsOf,
  maskingsOfTrail,
  newestMaskingOf,
} from './recoveryRuns.js';

/*
 * The maskings and the frozen loads of a sandbox wherever they ran: in the
 * editor, by `sandforge dataops` in its default store, by an environment's
 * mask and frozen resources — of the org the sandbox is now by its
 * Organization Id, each run counted once, with the verification made of it.
 */

const NOW = '00Dxx00000FgHiJ';
const OTHER = '00Dxx00000AbCdE';

let dir: string;
let journal: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-recovery-runs-'));
  journal = join(dir, 'journal');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** An audit entry, as a handler records one. */
function entry(over: Partial<AuditLogEntry> & Pick<AuditLogEntry, 'action'>): AuditLogEntry {
  return {
    id: crypto.randomUUID(),
    module: 'dataops',
    outcome: 'success',
    timestamp: '2026-11-18T09:00:00.000Z',
    ...over,
  } as AuditLogEntry;
}

/** A masking run, and the verification of its snapshot. */
const masked = (runId: string, timestamp: string, orgId = 'TGT', outcome = 'success') =>
  entry({ action: 'anonymize_execute', operationId: runId, orgId, timestamp, outcome } as never);
const verified = (
  backup: string,
  timestamp: string,
  outcome: 'success' | 'partial' | 'failure',
  orgId = 'TGT',
) =>
  entry({
    action: 'masking_verify',
    orgId,
    timestamp,
    outcome,
    objects: [],
    details: {
      backup,
      verified: 2,
      valuesLeft: outcome === 'failure' ? 1 : 0,
      foundElsewhere: 0,
      recordsGone: 0,
      recordsNotRead: outcome === 'partial' ? 1 : 0,
      requests: 3,
    },
  } as never);

/** A store as the command line keeps one: a ConfigStore in a JSON file. */
function writeStore(path: string, entries: AuditLogEntry[], more: Record<string, unknown> = {}) {
  const data: Record<string, ConfigEntry> = {
    'audit:trail': { value: JSON.stringify(entries), category: 'audit' },
  };
  for (const [key, value] of Object.entries(more)) {
    data[key] = { value: JSON.stringify(value), category: 'backups' };
  }
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(data));
}

describe('the maskings of a trail', () => {
  it('keeps those that ended a success, each with the newest verification of its snapshot or its set made since', () => {
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    const trail = new AuditTrailStore(store);
    for (const one of [
      verified('run-1-snapshot', '2026-11-18T08:59:00.000Z', 'success', 'entry-uat'),
      masked('run-1', '2026-11-18T09:00:00.000Z', 'entry-uat'),
      verified('run-1-snapshot', '2026-11-18T09:05:00.000Z', 'failure', 'entry-uat'),
      verified('run-1-snapshot', '2026-11-18T09:10:00.000Z', 'success', 'entry-uat'),
      masked('run-2', '2026-11-18T10:00:00.000Z', 'entry-uat', 'partial'),
      masked('run-3', '2026-11-18T11:00:00.000Z', 'other-entry'),
    ]) {
      trail.append(one);
    }

    const maskings = maskingsOfTrail(store, 'editor', (one) => one.orgId === 'entry-uat');

    expect(maskings).toEqual([
      {
        runId: 'run-1',
        at: '2026-11-18T09:00:00.000Z',
        by: 'editor',
        verification: {
          verifiedAt: '2026-11-18T09:10:00.000Z',
          verdict: 'clean',
          verified: 2,
          valuesLeft: 0,
          foundElsewhere: 0,
          recordsGone: 0,
          recordsNotRead: 0,
        },
      },
    ]);
  });

  it('reads the fields a resume of the masking left, as its verification recorded them', () => {
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    const trail = new AuditTrailStore(store);
    const clean = verified('run-1-snapshot', '2026-11-18T09:10:00.000Z', 'success');
    trail.append(masked('run-1', '2026-11-18T09:00:00.000Z'));
    trail.append({
      ...clean,
      details: {
        ...clean.details,
        recognizedSince: 'Contact.Title, Lead.Company',
        recognizedSinceUnread: true,
      },
    });

    const [masking] = maskingsOfTrail(store, 'editor', () => true);

    expect(masking?.verification).toMatchObject({
      verdict: 'clean',
      recognizedSince: ['Contact.Title', 'Lead.Company'],
      recognizedSinceUnread: true,
    });
  });

  it('reads a verification that found values left as left, one that read part as incomplete', () => {
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    const trail = new AuditTrailStore(store);
    trail.append(masked('run-1', '2026-11-18T09:00:00.000Z'));
    trail.append(
      entry({
        action: 'anonymize_execute',
        operationId: 'run-2',
        orgId: 'TGT',
        timestamp: '2026-11-18T10:00:00.000Z',
        details: { setId: 'set-2' },
      } as never),
    );
    trail.append(verified('run-1-snapshot', '2026-11-18T09:05:00.000Z', 'failure'));
    trail.append(verified('set-2', '2026-11-18T10:05:00.000Z', 'partial'));

    const [second, first] = maskingsOfTrail(store, 'dataops', () => true);

    expect(first?.verification).toMatchObject({ verdict: 'left', valuesLeft: 1 });
    expect(second?.verification).toMatchObject({ verdict: 'incomplete', recordsNotRead: 1 });
  });

  it('says apart the records no copy was kept of, when the entry does', () => {
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    const trail = new AuditTrailStore(store);
    trail.append(masked('run-1', '2026-11-18T09:00:00.000Z'));
    const read = verified('run-1-snapshot', '2026-11-18T09:05:00.000Z', 'partial');
    trail.append({
      ...read,
      details: { ...read.details, recordsNotRead: 5, recordsNotKept: 3, tiedHolding: 7 },
    } as never);

    const [masking] = maskingsOfTrail(store, 'dataops', () => true);

    expect(masking?.verification).toMatchObject({
      recordsNotRead: 5,
      recordsNotKept: 3,
      tiedHolding: 7,
    });
  });

  it('gives a resume the verification of the snapshot the run it carries on took', () => {
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    const trail = new AuditTrailStore(store);
    trail.append(masked('run-1', '2026-11-18T09:00:00.000Z', 'TGT', 'partial'));
    trail.append(
      entry({
        action: 'anonymize_execute',
        operationId: 'run-2',
        orgId: 'TGT',
        timestamp: '2026-11-18T10:00:00.000Z',
        details: { resumes: 'run-1' },
      } as never),
    );
    trail.append(verified('run-1-snapshot', '2026-11-18T10:05:00.000Z', 'success'));

    expect(maskingsOfTrail(store, 'env', () => true)).toEqual([
      expect.objectContaining({
        runId: 'run-2',
        verification: expect.objectContaining({ verdict: 'clean' }),
      }),
    ]);
  });

  it('says of a masking that it kept no value, which no verification can read', () => {
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    const trail = new AuditTrailStore(store);
    trail.append(masked('run-2', '2026-11-18T08:00:00.000Z'));
    trail.append({
      ...masked('run-1', '2026-11-18T09:00:00.000Z'),
      details: { keptNoValues: true },
    });

    const runs = maskingsOfTrail(store, 'editor', () => true);
    expect(runs.map(({ runId, keptNoValues }) => [runId, keptNoValues])).toEqual([
      ['run-1', true],
      ['run-2', undefined],
    ]);
    expect(newestMaskingOf(runs)).toMatchObject({ keptNoValues: true });
  });

  it('takes the newest masking, counting a run once whichever store holds it', () => {
    const a = { runId: 'run-1', at: '2026-11-18T09:00:00.000Z', by: 'editor' as const };
    const b = { runId: 'run-2', at: '2026-11-18T10:00:00.000Z', by: 'env' as const };
    expect(newestMaskingOf([a], [b, { ...a, by: 'dataops' as const }])).toEqual({
      at: b.at,
      by: 'env',
    });
    expect(newestMaskingOf([], [])).toBeUndefined();
  });
});

describe('the maskings and loads the command line ran', () => {
  it('reads sandforge dataops in its default store by the Organization Id its snapshot or its set was taken of', async () => {
    writeStore(
      join(journal, 'backups', 'snapshots.json'),
      [
        masked('run-1', '2026-11-18T09:00:00.000Z'),
        masked('run-2', '2026-11-18T10:00:00.000Z'),
        entry({
          action: 'anonymize_execute',
          operationId: 'run-3',
          orgId: 'TGT',
          timestamp: '2026-11-18T11:00:00.000Z',
          details: { setId: 'set-3' },
        } as never),
        verified('run-1-snapshot', '2026-11-18T09:01:00.000Z', 'success'),
      ],
      {
        'backup:run-1-snapshot': { operationId: 'run-1-snapshot', organizationId: `${NOW}AAA` },
        'backup:run-2-snapshot': { operationId: 'run-2-snapshot', organizationId: OTHER },
        'backupSet:set-3': { setId: 'set-3', organizationId: NOW },
      },
    );

    const maskings = await commandLineMaskingsOf(journal, NOW);

    // run-2's snapshot is of another org; run-3 ran in slices, its set of this one.
    expect(maskings.map((one) => [one.runId, one.by, one.verification?.verdict])).toEqual([
      ['run-3', 'dataops', undefined],
      ['run-1', 'dataops', 'clean'],
    ]);
  });

  it('still counts a masking of sandforge dataops, with its verification, once the snapshot it took is deleted', async () => {
    // `dataops copies` prints the line that deletes the plain copy once the
    // verification is clean: the snapshot's metadata goes with it, the audit
    // entries stay, and the run names the org it ran on itself.
    writeStore(join(journal, 'backups', 'snapshots.json'), [
      entry({
        action: 'anonymize_execute',
        operationId: 'run-1',
        orgId: 'TGT',
        timestamp: '2026-11-18T09:00:00.000Z',
        details: { organizationId: `${NOW}AAA` },
      } as never),
      verified('run-1-snapshot', '2026-11-18T09:01:00.000Z', 'success'),
      // The same alias, another org: its entry says so, whatever is left on disk.
      entry({
        action: 'anonymize_execute',
        operationId: 'run-2',
        orgId: 'TGT',
        timestamp: '2026-11-18T10:00:00.000Z',
        details: { organizationId: OTHER },
      } as never),
      verified('run-2-snapshot', '2026-11-18T10:01:00.000Z', 'success'),
    ]);

    const maskings = await commandLineMaskingsOf(journal, NOW);

    expect(maskings.map((one) => [one.runId, one.by, one.verification?.verdict])).toEqual([
      ['run-1', 'dataops', 'clean'],
    ]);
  });

  it('counts a resume that finished a masking stopped part way, with the verification of the snapshot the stopped run took', async () => {
    // Stopped at the org's API limit, then carried on twice with --resume: a
    // resume takes no snapshot, and verifies the one the first run took.
    writeStore(
      join(journal, 'backups', 'snapshots.json'),
      [
        masked('run-1', '2026-11-18T09:00:00.000Z', 'TGT', 'partial'),
        entry({
          action: 'anonymize_execute',
          operationId: 'run-2',
          orgId: 'TGT',
          timestamp: '2026-11-19T09:00:00.000Z',
          outcome: 'partial',
          details: { organizationId: NOW, resumes: 'run-1' },
        } as never),
        entry({
          action: 'anonymize_execute',
          operationId: 'run-3',
          orgId: 'TGT',
          timestamp: '2026-11-20T09:00:00.000Z',
          details: { organizationId: NOW, resumes: 'run-1' },
        } as never),
        verified('run-1-snapshot', '2026-11-20T09:30:00.000Z', 'success'),
      ],
      { 'backup:run-1-snapshot': { operationId: 'run-1-snapshot', organizationId: NOW } },
    );

    const maskings = await commandLineMaskingsOf(journal, NOW);

    expect(maskings.map((one) => [one.runId, one.at, one.verification?.verdict])).toEqual([
      ['run-3', '2026-11-20T09:00:00.000Z', 'clean'],
    ]);
  });

  it('reads the mask resources of every environment applied to the org, and the frozen loads of its frozen resources', async () => {
    const folder = join(journal, 'env', organizationKey(NOW));
    writeStore(join(folder, 'uat', 'dataops', 'customers', 'snapshots.json'), [
      masked('env-run-1', '2026-11-18T12:00:00.000Z'),
      verified('env-run-1-snapshot', '2026-11-18T12:01:00.000Z', 'success'),
    ]);
    writeStore(join(folder, 'uat', 'frozen', 'reference', 'cli-store.json'), [
      entry({ action: 'frozen_load', module: 'frozen', timestamp: '2026-11-18T13:00:00.000Z' }),
      entry({
        action: 'frozen_load',
        module: 'frozen',
        timestamp: '2026-11-18T14:00:00.000Z',
        outcome: 'failure',
      }),
    ]);
    // The environments of another org are not this one's.
    writeStore(
      join(journal, 'env', organizationKey(OTHER), 'uat', 'dataops', 'x', 'snapshots.json'),
      [masked('elsewhere', '2026-11-18T15:00:00.000Z')],
    );

    const maskings = await commandLineMaskingsOf(journal, NOW);
    const loads = await commandLineFrozenLoadsOf(journal, NOW);

    expect(maskings).toEqual([
      expect.objectContaining({
        runId: 'env-run-1',
        by: 'env',
        verification: expect.objectContaining({ verdict: 'clean' }),
      }),
    ]);
    expect(loads).toEqual(['2026-11-18T13:00:00.000Z']);
  });

  it('reads nothing where the command line kept nothing, or what does not read', async () => {
    expect(await commandLineMaskingsOf(journal, NOW)).toEqual([]);
    expect(await commandLineFrozenLoadsOf(journal, NOW)).toEqual([]);
    mkdirSync(join(journal, 'backups'), { recursive: true });
    writeFileSync(join(journal, 'backups', 'snapshots.json'), '{ not json');
    expect(await commandLineMaskingsOf(journal, NOW)).toEqual([]);
    expect(await commandLineMaskingsOf(journal, 'not an id')).toEqual([]);
  });
});
