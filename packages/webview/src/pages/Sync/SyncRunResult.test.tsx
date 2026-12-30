import { describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { SyncExecutionResult, SyncObjectResult } from '@sandforge/shared';
import '../../i18n';
import { useRunDeletionStore } from '../../stores/useRunDeletionStore';
import { SyncRunResult } from './SyncRunResult';

/** An object of 100 records, all written, with nothing more to say of it. */
function written(objectApiName: string, more: Partial<SyncObjectResult> = {}): SyncObjectResult {
  return {
    objectApiName,
    operation: 'upsert',
    processed: 100,
    success: 100,
    failed: 0,
    skipped: 0,
    conflictCount: 0,
    errors: [],
    ...more,
  };
}

function runOf(
  objects: readonly SyncObjectResult[],
  more: Partial<SyncExecutionResult> = {},
): SyncExecutionResult {
  return {
    configId: 'cfg',
    operationId: 'op',
    status: 'success',
    objectResults: [...objects],
    totalProcessed: 200,
    totalSuccess: 200,
    totalFailed: 0,
    totalSkipped: 0,
    duration: 1,
    timestamp: '2026-11-17T10:00:01.000Z',
    ...more,
  };
}

describe('<SyncRunResult>', () => {
  it('says the run in one sentence with its target, then each object with what it did of it', () => {
    render(
      <SyncRunResult
        result={runOf([
          written('Account', {
            delta: {
              read: 'delta',
              changed: 4,
              deletionsChecked: true,
              deleted: 0,
              deleteFailed: 0,
            },
          }),
          written('Contact'),
        ])}
        targetOrg="TGT-DEV"
        targetOrgId="org-2"
      />,
    );

    expect(screen.getByTestId('sync-result-sentence').textContent).toContain('TGT-DEV');
    expect(screen.getByText('Account')).toBeDefined();
    expect(screen.getByText('Contact')).toBeDefined();
    expect(screen.getByTestId('sync-result-delta-Account')).toBeDefined();
    // An object with nothing more to say of it has its counts alone.
    expect(screen.queryByTestId('sync-result-delta-Contact')).toBeNull();
    expect(screen.queryByTestId('sync-result-written-Contact')).toBeNull();
  });

  it('says of a run deleted from its results that it is, and offers no verification of what is gone', async () => {
    render(
      <SyncRunResult
        result={runOf([written('Account')], {
          created: {
            runId: 'run-1',
            objects: [{ objectApiName: 'Account', count: 100 }],
            files: 0,
          },
        })}
        targetOrg="TGT-DEV"
        targetOrgId="org-2"
      />,
    );
    expect(await screen.findByTestId('sync-result-verify')).toBeDefined();
    expect(await screen.findByTestId('sync-result-reaction')).toBeDefined();
    expect(screen.queryByTestId('sync-result-deleted')).toBeNull();
    const { note } = useRunDeletionStore.getState();

    // Part of it taken back: what is left can still be verified.
    act(() => note('run-1', { at: '2026-12-30T10:00:00.000Z', whole: false }));
    expect(screen.getByTestId('sync-result-deleted').textContent).toContain('Part of the records');
    expect(screen.getByTestId('sync-result-verify')).toBeDefined();

    act(() => note('run-1', { at: '2026-12-30T10:05:00.000Z', whole: true, gaveBack: true }));
    expect(screen.getByTestId('sync-result-deleted').textContent).toContain(
      'What this run wrote was undone on',
    );
    expect(screen.queryByTestId('sync-result-verify')).toBeNull();
    expect(screen.queryByTestId('sync-result-reaction')).toBeNull();
    act(() => useRunDeletionStore.setState({ byRun: {} }));
  });

  it('offers the rewind of the checkpoint a run took, whatever else it wrote', () => {
    render(
      <SyncRunResult
        result={runOf([written('Account')], {
          checkpoint: {
            state: 'taken',
            checkpointId: 'ck-20261101-101500-a1b2',
            name: 'Before Sync run 2026-11-01 10:15 UTC',
            takenAt: '2026-11-01T10:15:00.000Z',
            expiresAt: '2026-11-08T10:15:00.000Z',
            objects: ['Account'],
            records: 38,
            bytes: 2_200_000,
            requests: 68,
            added: [],
            notHeld: [],
          },
        })}
        targetOrg="TGT-DEV"
        targetOrgId="org-2"
      />,
    );

    expect(screen.getByTestId('sync-result-checkpoint-taken')).toBeDefined();
  });
});
