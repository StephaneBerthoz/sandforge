import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { AuditLogEntry } from '@sandforge/shared';

const calls: Array<{ requestType: string; payload: Record<string, unknown> | undefined }> = [];
const refetch = vi.fn();
let recentAnswer: { entries: AuditLogEntry[]; total: number } | null = null;
let weekAnswer: { entries: AuditLogEntry[]; total: number } | null = null;
let failed = false;

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (requestType: string, payload?: Record<string, unknown>) => {
    calls.push({ requestType, payload });
    const week = payload?.['since'] !== undefined;
    return {
      data: week ? weekAnswer : recentAnswer,
      loading: false,
      error: failed ? 'unreadable' : null,
      errorCode: null,
      refetch,
    };
  },
}));

import { useOrgRuns } from './useOrgRuns';

const entry: AuditLogEntry = {
  id: 'e-1',
  action: 'sync_execute',
  module: 'sync',
  orgId: 'org-1',
  outcome: 'failure',
  details: {},
  timestamp: '2026-12-01T10:00:00.000Z',
};

/** Deliver a message from the extension, as the panel receives it. */
function fromExtension(data: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data }));
  });
}

beforeEach(() => {
  calls.length = 0;
  refetch.mockClear();
  recentAnswer = null;
  weekAnswer = null;
  failed = false;
});

describe('useOrgRuns', () => {
  it('reads the newest runs of the org and those of its last seven days from the audit trail', () => {
    recentAnswer = { entries: [entry], total: 1 };
    weekAnswer = { entries: [entry], total: 4 };

    const { result } = renderHook(() => useOrgRuns('org-1'));

    expect(result.current.lastWeek).toBe(4);
    expect(result.current.recent).toEqual([
      expect.objectContaining({ id: 'e-1', route: 'sync', status: 'failed' }),
    ]);
    expect(calls.map((call) => call.payload)).toContainEqual({
      orgId: 'org-1',
      writesOnly: true,
      limit: 5,
    });
    expect(
      calls.some((call) => call.payload?.['orgId'] === 'org-1' && 'since' in (call.payload ?? {})),
    ).toBe(true);
  });

  it('asks for the runs that wrote alone, for the KPI as for the list: a verification, a take and a refused run counted as runs that wrote', () => {
    renderHook(() => useOrgRuns('org-1'));

    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.payload?.['writesOnly'] === true)).toBe(true);
  });

  it('reads every org’s when none is selected, and says nothing while the trail is read', () => {
    const { result } = renderHook(() => useOrgRuns(null));

    expect(result.current).toEqual({ recent: undefined, lastWeek: undefined });
    expect(calls.map((call) => call.payload)).toContainEqual({ writesOnly: true, limit: 5 });
  });

  it('says a read that failed apart from one that found nothing', () => {
    failed = true;

    const { result } = renderHook(() => useOrgRuns('org-1'));

    expect(result.current).toEqual({ recent: null, lastWeek: null });
  });

  it('reads again as a run of this window ends, the seven days moved on', () => {
    renderHook(() => useOrgRuns('org-1'));
    const weekReads = () => calls.filter((call) => call.payload?.['since'] !== undefined);
    const before = weekReads().at(-1)?.payload?.['since'];

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60_000);
    try {
      fromExtension({
        type: 'operation:completed',
        id: 'm-1',
        timestamp: Date.now(),
        payload: { operationId: 'op-1', result: {} },
      });
    } finally {
      vi.useRealTimers();
    }

    expect(refetch).toHaveBeenCalled();
    expect(weekReads().at(-1)?.payload?.['since']).not.toBe(before);
  });
});
