import { describe, it, expect } from 'vitest';
import type { AuditLogEntry } from '@sandforge/shared';
import { lastRunAnswerOf, recordedRunOf } from './auditRuns';

const entry = (over: Partial<AuditLogEntry> = {}): AuditLogEntry => ({
  id: 'e-1',
  action: 'seed_execute',
  module: 'seed',
  outcome: 'success',
  details: {},
  timestamp: '2026-12-01T10:00:00.000Z',
  ...over,
});

describe('recordedRunOf', () => {
  it('opens the page of the module that ran it, and Reports for a module no page goes by', () => {
    expect(recordedRunOf(entry()).route).toBe('seed');
    expect(recordedRunOf(entry({ module: 'clone' })).route).toBe('seed');
    expect(recordedRunOf(entry({ module: 'empty' })).route).toBe('dataops');
    expect(recordedRunOf(entry({ module: 'frozendataset' })).route).toBe('frozen');
    expect(recordedRunOf(entry({ module: 'realtime' })).route).toBe('sync');
    expect(recordedRunOf(entry({ module: 'cli' })).route).toBe('reports');
    // No id reaches what an object inherits.
    expect(recordedRunOf(entry({ module: 'constructor' })).route).toBe('reports');
  });

  it('says how it ended in a run’s words, a failure as failed, and nothing when its entry says nothing', () => {
    expect(recordedRunOf(entry({ outcome: 'failure' })).status).toBe('failed');
    expect(recordedRunOf(entry({ outcome: 'stopped' })).status).toBe('stopped');
    expect(recordedRunOf(entry({ outcome: 'unsettled' })).status).toBe('unsettled');
    expect(recordedRunOf(entry({ outcome: undefined }))).not.toHaveProperty('status');
  });

  it('keeps what the run did: a removal files under the module of the run it takes back', () => {
    expect(recordedRunOf(entry()).action).toBe('seed_execute');
    expect(recordedRunOf(entry({ action: 'cleanup_delete' })).action).toBe('cleanup_delete');
  });

  it('keeps the org it wrote to, and the name it was recorded with', () => {
    expect(recordedRunOf(entry({ orgId: 'org-1', orgAlias: 'DEV' }))).toMatchObject({
      orgId: 'org-1',
      orgAlias: 'DEV',
    });
    expect(recordedRunOf(entry())).not.toHaveProperty('orgId');
  });

  it('dates it in epoch milliseconds, as a run in flight is dated', () => {
    expect(recordedRunOf(entry()).timestamp).toBe(Date.parse('2026-12-01T10:00:00.000Z'));
  });
});

describe('lastRunAnswerOf', () => {
  it('reads the org and its last run, or the org alone, and nothing of what is not an answer', () => {
    expect(
      lastRunAnswerOf({
        orgId: 'org-1',
        run: {
          id: 'e-1',
          module: 'sync',
          outcome: 'partial',
          timestamp: '2026-12-01T10:00:00.000Z',
        },
      }),
    ).toEqual({
      orgId: 'org-1',
      run: {
        id: 'e-1',
        module: 'sync',
        route: 'sync',
        status: 'partial',
        timestamp: Date.parse('2026-12-01T10:00:00.000Z'),
      },
    });
    expect(lastRunAnswerOf({ orgId: 'org-2' })).toEqual({ orgId: 'org-2' });
    // What the run did, when the extension says it; a word that is not one is no answer.
    expect(
      lastRunAnswerOf({
        orgId: 'org-1',
        run: {
          id: 'e-2',
          action: 'cleanup_delete',
          module: 'seed',
          outcome: 'success',
          timestamp: '2026-12-01T11:00:00.000Z',
        },
      })?.run,
    ).toMatchObject({ action: 'cleanup_delete', route: 'seed' });
    expect(
      lastRunAnswerOf({
        orgId: 'org-1',
        run: { id: 'e-2', action: 7, module: 'seed', timestamp: '2026-12-01T11:00:00.000Z' },
      }),
    ).toBeUndefined();
    expect(lastRunAnswerOf({ orgId: 7 })).toBeUndefined();
    expect(lastRunAnswerOf({ orgId: 'org-1', run: { id: 'e-1', module: 'seed' } })).toBeUndefined();
    expect(
      lastRunAnswerOf({
        orgId: 'org-1',
        run: { id: 'e-1', module: 'seed', outcome: 'won', timestamp: '2026-12-01T10:00:00.000Z' },
      }),
    ).toBeUndefined();
  });
});
