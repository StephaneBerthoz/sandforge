import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { AuditLogEntry, SalesforceOrg } from '@sandforge/shared';
import {
  developerOrg,
  fakeHost,
  listEntry,
  productionOrg,
  readyCheckpoint,
} from '../pages/Checkpoint/testing/checkpointFixtures';
import type { FakeHost } from '../pages/Checkpoint/testing/checkpointFixtures';

const host = vi.hoisted(() => ({ current: null as null | FakeHost }));

vi.mock('./useVSCodeApi', () => ({
  useVSCodeApi: () => host.current?.api,
  getVscodeApi: () => host.current?.api,
}));

import { useHeroHistory } from './useHeroHistory';

/** A seed that wrote what it was asked, as the trail keeps it. */
const SEEDED: AuditLogEntry = {
  id: 'e-seed',
  action: 'seed_execute',
  module: 'seed',
  orgId: 'org-dev',
  outcome: 'success',
  details: {},
  timestamp: '2026-10-20T13:00:00.000Z',
};

/** Answer the trail's read with `entries`, and the checkpoint list with `checkpoints`. */
function answer(entries: AuditLogEntry[], checkpoints = [listEntry()]): void {
  act(() => {
    host.current?.answer('reports:audit', 'reports:audit:response', {
      entries,
      total: entries.length,
      offset: 0,
      facets: { modules: [], orgs: [] },
    });
    host.current?.answer('checkpoint:list', 'checkpoint:list:response', { checkpoints });
  });
}

describe('useHeroHistory', () => {
  beforeEach(() => {
    host.current = fakeHost();
  });
  afterEach(() => {
    host.current = null;
  });

  it('reads the last run that wrote to the org and its checkpoints, and says both once both are in', () => {
    const { result } = renderHook(() => useHeroHistory(developerOrg()));

    expect(host.current?.lastPayload('reports:audit')).toEqual({
      orgId: 'org-dev',
      writesOnly: true,
      limit: 1,
    });
    expect(host.current?.lastPayload('checkpoint:list')).toEqual({ orgId: 'org-dev' });
    expect(result.current).toBeUndefined();

    act(() =>
      host.current?.answer('checkpoint:list', 'checkpoint:list:response', {
        checkpoints: [listEntry()],
      }),
    );
    // One answer in: nothing is said of the org yet.
    expect(result.current).toBeUndefined();

    act(() =>
      host.current?.answer('reports:audit', 'reports:audit:response', {
        entries: [SEEDED],
        total: 1,
        offset: 0,
        facets: { modules: [], orgs: [] },
      }),
    );
    expect(result.current).toEqual({
      orgId: 'org-dev',
      lastRun: expect.objectContaining({
        route: 'seed',
        status: 'success',
        timestamp: Date.parse(SEEDED.timestamp),
      }),
      checkpoint: {
        checkpointId: 'ck-20261020-140512-a1b2',
        name: 'Before UAT',
        takenAt: '2026-10-20T14:06:03.000Z',
      },
    });
  });

  it('says no run and no checkpoint of an org that has neither', () => {
    const { result } = renderHook(() => useHeroHistory(developerOrg()));
    answer([], []);
    expect(result.current).toEqual({ orgId: 'org-dev' });
  });

  it('names the newest checkpoint a rewind reaches, past those it cannot', () => {
    const { result } = renderHook(() => useHeroHistory(developerOrg()));
    answer(
      [SEEDED],
      [
        listEntry(readyCheckpoint({ checkpointId: 'ck-expired' }), {
          checkpointId: 'ck-expired',
          valid: false,
          why: 'scratchExpired',
        }),
        listEntry(null, { checkpointId: 'ck-damaged', valid: false }),
        listEntry(),
      ],
    );
    expect(result.current?.checkpoint?.checkpointId).toBe('ck-20261020-140512-a1b2');
  });

  it('says nothing when either could not be read: the hero then offers the fill', () => {
    const { result } = renderHook(() => useHeroHistory(developerOrg()));
    act(() => {
      host.current?.answer('reports:audit', 'reports:error', {
        message: 'unreadable',
        retryable: false,
      });
      host.current?.answer('checkpoint:list', 'checkpoint:list:response', {
        checkpoints: [listEntry()],
      });
    });
    expect(result.current).toBeUndefined();
  });

  it('asks nothing of an org no fill is offered to: a production org, an org not connected, none', () => {
    const orgs: Array<SalesforceOrg | undefined> = [
      productionOrg(),
      developerOrg({ status: 'expired' }),
      undefined,
    ];
    for (const org of orgs) {
      const { result, unmount } = renderHook(() => useHeroHistory(org));
      expect(result.current).toBeUndefined();
      unmount();
    }
    expect(host.current?.sent('reports:audit')).toEqual([]);
    expect(host.current?.sent('checkpoint:list')).toEqual([]);
  });

  it('reads both again as a run ends, the fill among them', () => {
    renderHook(() => useHeroHistory(developerOrg()));
    answer([]);
    act(() => host.current?.push('operation:completed', { operationId: 'op-1', result: {} }));

    expect(host.current?.sent('reports:audit')).toHaveLength(2);
    expect(host.current?.sent('checkpoint:list')).toHaveLength(2);
  });
});
