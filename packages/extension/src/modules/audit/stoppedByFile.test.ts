import { describe, expect, it } from 'vitest';
import type { AuditLogEntry } from '@sandforge/shared';
import { RUN_FILE_UNWRITTEN } from '../../core/engine/callLines.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from './auditTrail.js';
import { stoppedByFile } from './stoppedByFile.js';

/** A trail holding `entries`, each a seed of org-1 its file stopped but for what it says. */
function trailOf(...entries: Array<Partial<AuditLogEntry>>): ConfigStore {
  const store = new ConfigStore(new InMemoryConfigStoreBackend());
  store.initialize();
  const trail = new AuditTrailStore(store);
  entries.forEach((entry, n) =>
    trail.append({
      id: `entry-${n}`,
      action: 'seed_execute',
      module: 'seed',
      orgId: 'org-1',
      operationId: `op-${n}`,
      outcome: 'partial',
      details: { code: RUN_FILE_UNWRITTEN },
      timestamp: '2026-12-27T14:10:00.000Z',
      ...entry,
    } as AuditLogEntry),
  );
  return store;
}

describe('stoppedByFile', () => {
  it('names the runs recorded under the code of a refused line, and no other', () => {
    const byFile = stoppedByFile(
      trailOf({ operationId: 'op-full' }, { operationId: 'op-cancelled', details: {} }),
    );

    expect(byFile.run('op-full')).toBe(true);
    expect(byFile.run('op-cancelled')).toBe(false);
    expect(byFile.run('op-unknown')).toBe(false);
    expect(stoppedByFile(trailOf()).run('op-full')).toBe(false);
  });

  it('names a run kept under an id of its own, a real-time session, by the id its entry says', () => {
    const byFile = stoppedByFile(
      trailOf({
        action: 'realtime_sync',
        module: 'sync',
        operationId: 'req-1',
        details: { code: RUN_FILE_UNWRITTEN, keptAs: 'session-1' },
      }),
    );

    expect(byFile.run('session-1')).toBe(true);
    expect(byFile.run('session-2')).toBe(false);
  });

  it('tells a load by its org and the moment its journal began, within the span of its entry', () => {
    const byFile = stoppedByFile(
      trailOf({
        action: 'frozen_load',
        module: 'frozen',
        details: { code: RUN_FILE_UNWRITTEN, startedAt: '2026-12-27T14:05:00.000Z' },
      }),
    );

    expect(byFile.load('org-1', '2026-12-27T14:05:02.000Z')).toBe(true);
    // Into another org, or one that began before it, or after it had ended.
    expect(byFile.load('org-2', '2026-12-27T14:05:02.000Z')).toBe(false);
    expect(byFile.load('org-1', '2026-12-27T13:00:00.000Z')).toBe(false);
    expect(byFile.load('org-1', '2026-12-27T15:00:00.000Z')).toBe(false);
  });

  it('takes no seed for a load, nor an entry that says no start', () => {
    const byFile = stoppedByFile(
      trailOf(
        { details: { code: RUN_FILE_UNWRITTEN, startedAt: '2026-12-27T14:05:00.000Z' } },
        { action: 'frozen_load', module: 'frozen' },
      ),
    );

    expect(byFile.load('org-1', '2026-12-27T14:05:02.000Z')).toBe(false);
  });
});
