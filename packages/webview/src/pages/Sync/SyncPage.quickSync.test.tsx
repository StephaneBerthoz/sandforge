import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { sandboxOrg, settle } from '../../hooks/testing/hostDouble';
import { useAppStore } from '../../stores/useAppStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useSyncHistoryStore } from '../../stores/useSyncHistoryStore';
import { SyncPage } from './SyncPage';

/*
 * Quick Sync on the page, with the hooks that ask the extension and keep the
 * panel's state: what becomes of its run when the page shows something else.
 */
const host = await vi.hoisted(async () =>
  (await import('../../hooks/testing/hostDouble')).createHostDouble(),
);
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.api,
  getVscodeApi: () => host.api,
}));

/** The question Stop asks, which breaks as it is drawn when set. */
const stopQuestion = vi.hoisted(() => ({ breaks: false }));
vi.mock('../../components/ui/DangerConfirm', async (original) => {
  const { DangerConfirm } = await original<typeof import('../../components/ui/DangerConfirm')>();
  return {
    DangerConfirm: (props: React.ComponentProps<typeof DangerConfirm>) => {
      if (stopQuestion.breaks) throw new Error('The question stopped on an error');
      return <DangerConfirm {...props} />;
    },
  };
});

const PREVIEW = {
  objects: [
    { objectApiName: 'Account', recordCount: 12, estimatedApiCalls: 1, isParentDependency: false },
  ],
  totalRecords: 12,
  totalApiCalls: 1,
  estimatedDurationSec: 2,
};

const CONFIG = {
  id: 'cfg-1',
  name: 'Quick Sync',
  sourceOrgId: 'org-1',
  targetOrgId: 'org-2',
  direction: 'source_to_target',
  mode: 'full',
  objects: [{ objectApiName: 'Account', operation: 'insert' }],
  conflictStrategy: 'source_wins',
};

const RESULT = {
  configId: 'cfg-1',
  operationId: 'op-1',
  status: 'success',
  objectResults: [],
  totalProcessed: 12,
  totalSuccess: 12,
  totalFailed: 0,
  totalSkipped: 0,
  duration: 1200,
  timestamp: '2026-01-01T00:00:00Z',
};

/** The page, Quick Sync open on its estimate. */
async function openOnPreview(step = 'preview'): Promise<void> {
  host.persisted = {
    quickSyncDraft: {
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      selectedObjects: ['Account'],
      parentObjects: [],
    },
    quickSyncStep: step,
    quickSyncPreview: PREVIEW,
  };
  render(<SyncPage />);
  fireEvent.click(screen.getByTestId('quick-sync-start-btn'));
  // The flow is a chunk of its own: the first test of the file waits for its
  // first load, which a cold transform takes past a settle.
  await screen.findByTestId('quick-sync-flow');
  await settle();
}

/** Go pressed and the configuration prepared: the run is sent. */
function startRun(): void {
  fireEvent.click(screen.getByTestId('quick-sync-go-btn'));
  host.answerLast('quicksync:execute', 'quicksync:execute:response', {
    syncConfig: CONFIG,
    objectCount: 1,
  });
}

describe('SyncPage with a Quick Sync run under way', () => {
  beforeEach(() => {
    host.clear();
    useOrgStore.setState({
      orgs: [sandboxOrg('org-1', 'uat'), sandboxOrg('org-2', 'dev')],
      selectedOrgId: null,
    });
    useAppStore.setState({ currentRoute: 'sync', navigationIntent: null });
  });
  afterEach(() => {
    cleanup();
  });

  it('says where the question of Stop broke that the run waits for Production Guard, then that it goes on once begun', async () => {
    const reportedError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stopQuestion.breaks = true;
    try {
      await openOnPreview();
      startRun();
      fireEvent.click(screen.getByTestId('sync-cancel'));
      const failed = await screen.findByTestId('sync-stop-failed');
      expect(failed.textContent).toContain('has not started: it waits for Production Guard');

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'started',
              type: 'operation:started',
              timestamp: 1,
              payload: {
                operationId: host.sent('sync:execute')[0].id,
                module: 'sync',
                description: 'Sync 1 object(s)',
              },
            },
          }),
        );
      });
      expect(screen.getByTestId('sync-stop-failed').textContent).toContain(
        'The run goes on in the extension',
      );
    } finally {
      stopQuestion.breaks = false;
      reportedError.mockRestore();
    }
  });

  it('finds the run again, and its result, after another tab was opened', async () => {
    await openOnPreview();
    startRun();
    expect(host.sent('sync:execute')).toHaveLength(1);

    fireEvent.click(screen.getByTestId('tab-history'));
    await settle();
    expect(screen.getByTestId('quick-sync-executing')).not.toBeVisible();
    fireEvent.click(screen.getByTestId('tab-sync'));
    await settle();
    expect(screen.getByTestId('quick-sync-executing')).toBeVisible();
    expect(screen.queryByTestId('quick-sync-go-btn')).toBeNull();

    fireEvent.click(screen.getByTestId('tab-history'));
    host.answerLast('sync:execute', 'sync:execute:response', RESULT);
    fireEvent.click(screen.getByTestId('tab-sync'));
    await settle();

    expect(screen.getByTestId('quick-sync-result-summary').textContent).toContain(
      'Total success: 12',
    );
    expect(host.sent('sync:execute')).toHaveLength(1);
  });

  it('sends the run it said it started, the tab left while it was prepared', async () => {
    await openOnPreview();
    fireEvent.click(screen.getByTestId('quick-sync-go-btn'));
    fireEvent.click(screen.getByTestId('tab-history'));
    await settle();

    host.answerLast('quicksync:execute', 'quicksync:execute:response', {
      syncConfig: CONFIG,
      objectCount: 1,
    });

    expect(host.sent('sync:execute')).toHaveLength(1);
  });

  it('says why the run stopped, the tab left meanwhile', async () => {
    await openOnPreview();
    startRun();
    fireEvent.click(screen.getByTestId('tab-history'));
    host.answerLast('sync:execute', 'sync:error', { message: 'The target refused the login' });
    fireEvent.click(screen.getByTestId('tab-sync'));
    await settle();

    expect(within(screen.getByTestId('sync-quick')).getByRole('alert').textContent).toContain(
      'The target refused the login',
    );
    // Back on the estimate, with Go for another try.
    expect(screen.getByTestId('quick-sync-go-btn')).toBeEnabled();
  });

  it('says a run cut once it had written would insert its records again, and leads to it in History', async () => {
    await openOnPreview();
    startRun();
    host.answerLast('sync:execute', 'sync:error', {
      message: 'read ECONNRESET',
      code: 'UNKNOWN',
      wroteBeforeCut: true,
    });
    await settle();

    // Go is back beside it: pressed, it inserts every record once more.
    expect(screen.getByTestId('quick-sync-go-btn')).toBeEnabled();
    const cut = screen.getByTestId('quick-sync-wrote-before-cut');
    expect(cut.textContent).toContain('Quick Sync would insert them a second time');

    const runId = host.sent('sync:execute').at(-1)?.id;
    fireEvent.click(within(cut).getByRole('button', { name: 'See this run in History' }));
    await settle();
    expect(screen.getByTestId('tab-history')).toHaveAttribute('aria-selected', 'true');
    expect(useSyncHistoryStore.getState().pendingRun).toBe(runId);
  });

  it('shows what a run the org ended had written by then, beside the error, until it is sent again', async () => {
    await openOnPreview();
    startRun();
    host.answerLast('sync:execute', 'sync:error', {
      message: 'TotalRequests Limit exceeded.',
      result: {
        ...RESULT,
        status: 'failure',
        error: 'TotalRequests Limit exceeded.',
        objectResults: [
          {
            objectApiName: 'Account',
            operation: 'insert',
            processed: 12,
            success: 12,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
          },
        ],
        created: { runId: 'op-1', files: 0, objects: [{ objectApiName: 'Account', count: 12 }] },
      },
    });
    await settle();

    const run = screen.getByTestId('sync-result');
    expect(run.textContent).toContain('12/12');
    await waitFor(() => expect(host.sent('sync:removal:info')).toHaveLength(1));
    host.answerLast('sync:removal:info', 'sync:removal:info:response', {
      info: {
        runId: 'op-1',
        configId: 'cfg-1',
        configName: 'Quick Sync',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        startedAt: '2026-01-01T00:00:00.000Z',
        endedAt: '2026-01-01T00:01:00.000Z',
        created: 12,
        left: [{ objectApiName: 'Account', count: 12 }],
      },
    });
    expect(screen.getByRole('button', { name: 'Delete what this run created' })).toBeVisible();
    expect(screen.queryByTestId('sync-result-why')).toBeNull();

    startRun();
    expect(screen.queryByTestId('sync-result')).toBeNull();
  });

  it('says nothing of a cut for a run the target refused, nor once the run is sent again', async () => {
    await openOnPreview();
    startRun();
    host.answerLast('sync:execute', 'sync:error', { message: 'Refused' });
    await settle();
    expect(screen.queryByTestId('quick-sync-wrote-before-cut')).toBeNull();

    startRun();
    host.answerLast('sync:execute', 'sync:error', {
      message: 'read ECONNRESET',
      wroteBeforeCut: true,
    });
    expect(screen.getByTestId('quick-sync-wrote-before-cut')).toBeVisible();

    // Sent again, the run says its own end.
    startRun();
    expect(screen.queryByTestId('quick-sync-wrote-before-cut')).toBeNull();
  });

  it('offers no way back to the wizard over a run, and one again once it ended', async () => {
    await openOnPreview();
    expect(screen.getByTestId('quick-sync-back-to-wizard')).toBeVisible();

    fireEvent.click(screen.getByTestId('quick-sync-go-btn'));
    expect(screen.queryByTestId('quick-sync-back-to-wizard')).toBeNull();
    host.answerLast('quicksync:execute', 'quicksync:execute:response', {
      syncConfig: CONFIG,
      objectCount: 1,
    });
    expect(screen.queryByTestId('quick-sync-back-to-wizard')).toBeNull();

    host.answerLast('sync:execute', 'sync:execute:response', RESULT);
    expect(screen.getByTestId('quick-sync-back-to-wizard')).toBeVisible();
  });

  it('offers no Open of a saved configuration over the run, which Open would put away', async () => {
    await openOnPreview();
    startRun();
    fireEvent.click(screen.getByTestId('tab-schedules'));
    // Asked by the tab's part once its chunk is in, which a loaded machine takes past a settle.
    await waitFor(() => expect(host.sent('sync:config:list')).not.toHaveLength(0));
    host.answerLast('sync:config:list', 'sync:config:list:response', {
      configs: [
        { id: 'cfg-saved', name: 'Nightly', description: '', updatedAt: '2026-01-01T00:00:00Z' },
      ],
    });
    await settle();
    expect(screen.getByTestId('open-saved-config-cfg-saved')).toBeDisabled();

    host.answerLast('sync:execute', 'sync:execute:response', RESULT);
    await settle();
    expect(screen.getByTestId('open-saved-config-cfg-saved')).toBeEnabled();
  });

  it('says a run may still be writing once its page was closed, and leads to Live Operations', async () => {
    await openOnPreview();
    startRun();
    cleanup();

    render(<SyncPage />);
    fireEvent.click(screen.getByTestId('quick-sync-start-btn'));
    await settle();

    const left = screen.getByTestId('quick-sync-left-running');
    expect(left.textContent).toContain('may still be writing');
    // Said up to the button that would start it again, and gone once it is.
    fireEvent.click(screen.getByTestId('quick-sync-org-next'));
    expect(screen.getByTestId('quick-sync-left-running')).toBeVisible();

    fireEvent.click(screen.getByTestId('quick-sync-left-running-monitor'));
    expect(useAppStore.getState().currentRoute).toBe('monitor');
  });

  it('says nothing of a run on a page closed after its run was refused', async () => {
    await openOnPreview();
    startRun();
    host.answerLast('sync:execute', 'sync:error', { message: 'Refused' });
    cleanup();

    render(<SyncPage />);
    fireEvent.click(screen.getByTestId('quick-sync-start-btn'));
    await settle();

    expect(screen.queryByTestId('quick-sync-left-running')).toBeNull();
    expect(screen.getByTestId('quick-sync-go-btn')).toBeEnabled();
  });
});

describe('SyncPage with a Quick Sync estimate', () => {
  beforeEach(() => {
    host.clear();
    useOrgStore.setState({
      orgs: [sandboxOrg('org-1', 'uat'), sandboxOrg('org-2', 'dev')],
      selectedOrgId: null,
    });
  });
  afterEach(() => {
    cleanup();
  });

  it('shows no figure of the last pick for a new one, and holds Go until its own are read', async () => {
    await openOnPreview();
    expect(screen.getByTestId('quick-sync-preview-summary').textContent).toContain('12');

    fireEvent.click(screen.getByTestId('quick-sync-preview-back'));
    fireEvent.click(screen.getByTestId('quick-sync-object-next'));

    expect(screen.queryByTestId('quick-sync-preview-summary')).toBeNull();
    expect(screen.getByTestId('quick-sync-preview-reading').textContent).toBe(
      'Counting the records to copy…',
    );
    expect(screen.getByTestId('quick-sync-go-btn')).toBeDisabled();

    host.answerLast('quicksync:preview', 'quicksync:error', { message: 'The count was refused' });
    expect(screen.queryByTestId('quick-sync-preview-summary')).toBeNull();
    expect(screen.queryByTestId('quick-sync-preview-reading')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('The count was refused');
  });

  it('holds Go while the pick has no estimate, says Back then Next reads it again, and asks for the earlier copies once it is read', async () => {
    await openOnPreview();
    fireEvent.click(screen.getByTestId('quick-sync-checkpoint-first-toggle'));
    fireEvent.click(screen.getByTestId('quick-sync-preview-back'));
    fireEvent.click(screen.getByTestId('quick-sync-object-next'));
    host.answerLast('quicksync:preview', 'quicksync:error', { message: 'The count was refused' });
    await settle();

    // Nothing said of the copies the last run left, nor the box ticked
    // before: Go would have inserted again with neither on screen.
    expect(screen.queryByTestId('quick-sync-checkpoint-first')).toBeNull();
    expect(screen.getByTestId('quick-sync-preview-unread').textContent).toBe(
      'No estimate was read for these objects, and the run waits for one. Back, then Next, reads it again.',
    );
    expect(screen.getByTestId('quick-sync-go-btn')).toBeDisabled();
    fireEvent.click(screen.getByTestId('quick-sync-go-btn'));
    expect(host.sent('quicksync:execute')).toHaveLength(0);

    const asked = host.sent('sync:earlier-copies').length;
    fireEvent.click(screen.getByTestId('quick-sync-preview-back'));
    fireEvent.click(screen.getByTestId('quick-sync-object-next'));
    host.answerLast('quicksync:preview', 'quicksync:preview:response', { preview: PREVIEW });
    await settle();

    expect(screen.queryByTestId('quick-sync-preview-unread')).toBeNull();
    expect(screen.getByTestId('quick-sync-go-btn')).toBeEnabled();
    expect(host.sent('sync:earlier-copies')).toHaveLength(asked + 1);
    expect(screen.getByTestId('quick-sync-checkpoint-first-toggle')).toBeChecked();
  });

  it('goes back to the objects when the page closed before the estimate was read', async () => {
    await openOnPreview();
    fireEvent.click(screen.getByTestId('quick-sync-preview-back'));
    fireEvent.click(screen.getByTestId('quick-sync-object-next'));
    cleanup();

    render(<SyncPage />);
    fireEvent.click(screen.getByTestId('quick-sync-start-btn'));
    await settle();

    expect(screen.queryByTestId('quick-sync-go-btn')).toBeNull();
    expect(screen.getByTestId('quick-sync-object-next')).toBeVisible();
  });
});
