/**
 * The lists a store keeps whole under one key, each added to by whatever run
 * ends: another command adds its own line to the same store at the moment
 * this one begins its change. Read before the store is held, the list was
 * written back without that line.
 */
import type { AlertInstance, AuditLogEntry, DataLineageGraph } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { LineageStore } from '../../modules/audit/lineage.js';
import { SubjectRequestLog } from '../../modules/dataops/SubjectRequestLog.js';
import { AlertStateStore } from '../../modules/monitor/AlertStateStore.js';
import { TrendStorage } from '../../modules/monitor/TrendStorage.js';
import { asOneChange, ConfigStore } from './ConfigStore.js';
import type { ConfigEntry, ConfigStoreBackend } from './ConfigStoreBackend.js';

/** A store another command writes just before each change of this one begins. */
class SharedBackend implements ConfigStoreBackend {
  private data: Record<string, ConfigEntry> = {};
  private held = false;
  /** What the other command writes, once, as this one waits for its turn. */
  meanwhile: (() => void) | undefined;

  getData(): Record<string, ConfigEntry> {
    return this.data;
  }

  setData(data: Record<string, ConfigEntry>): void {
    this.data = data;
  }

  exclusively<T>(change: () => T): T {
    if (this.held) return change();
    const theirs = this.meanwhile;
    this.meanwhile = undefined;
    theirs?.();
    this.held = true;
    try {
      return change();
    } finally {
      this.held = false;
    }
  }
}

const AT = new Date().toISOString();

/** Each list: how a command adds its nth line, and how many lines are listed. */
const LISTS: [string, (store: ConfigStore, n: number) => void, (store: ConfigStore) => number][] = [
  [
    'the audit trail',
    (store, n) =>
      new AuditTrailStore(store).append({
        id: `run-${n}`,
        action: 'data_modification',
        module: 'dataops',
        description: 'A masking',
        details: {},
        severity: 'info',
        timestamp: AT,
      } as unknown as AuditLogEntry),
    (store) => new AuditTrailStore(store).read().length,
  ],
  [
    'the lineage',
    (store, n) =>
      new LineageStore(store).save({
        nodes: [],
        edges: [],
        operationId: `run-${n}`,
        generatedAt: AT,
      } as DataLineageGraph),
    (store) => new LineageStore(store).runs().length,
  ],
  [
    'the requests of a person',
    (store, n) =>
      new SubjectRequestLog(store).record(`request-${n}`, '00D000000000001AAA', {
        kind: 'exported',
        at: AT,
        records: 1,
      }),
    (store) => new SubjectRequestLog(store).list().length,
  ],
  [
    'the alerts raised',
    (store, n) =>
      new AlertStateStore(store).saveHistory([
        { id: `alert-${n}`, status: 'active', triggeredAt: AT } as AlertInstance,
      ]),
    (store) => new AlertStateStore(store).loadHistory().length,
  ],
];

describe.each(LISTS)('%s of a store two commands share', (_list, add, listed) => {
  it('keeps the line another command added as this one waited for its turn', () => {
    const backend = new SharedBackend();
    const store = new ConfigStore(backend);
    store.initialize();
    add(store, 0);
    expect(listed(store)).toBe(1);

    backend.meanwhile = () => add(store, 1);
    add(store, 2);

    expect(listed(store)).toBe(3);
  });
});

describe('the limits of an org over time, of a store two commands share', () => {
  it('keeps the reading another command took as this one waited for its turn', () => {
    const backend = new SharedBackend();
    const store = new ConfigStore(backend);
    store.initialize();
    const reading = (used: number) => ({
      orgId: '00D000000000001AAA',
      timestamp: AT,
      limits: [{ name: 'DailyApiRequests', max: 100, remaining: 100 - used, usedPercent: used }],
    });
    // Each command has its own memory of when it last kept one.
    backend.meanwhile = () => new TrendStorage(store).record('00D000000000001AAA', reading(10));

    new TrendStorage(store).recordAndGetTrends('00D000000000001AAA', reading(20), []);
    expect(store.get<unknown[]>('trend:00D000000000001AAA')).toHaveLength(2);

    backend.meanwhile = () => new TrendStorage(store).record('00D000000000001AAA', reading(30));
    new TrendStorage(store).record('00D000000000001AAA', reading(40));
    expect(store.get<unknown[]>('trend:00D000000000001AAA')).toHaveLength(4);
  });
});

describe('asOneChange', () => {
  it('runs the change as it is where the store cannot tell processes apart', () => {
    expect(asOneChange({}, () => 'made')).toBe('made');
  });
});
