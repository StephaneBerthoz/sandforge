import { beforeAll, describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent, act } from '@testing-library/react';
import i18n from '../../i18n';
import { OrgSafetyTier } from '@sandforge/shared';
import type { LiveOperationSnapshot, SalesforceOrg } from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { MonitorPage } from './MonitorPage';
import { loadHintWords } from '../../hooks/useHintWords';

/*
 * Live-operation controls.
 *
 * The operations listed are Seed and Sync runs. Cancel goes out on
 * `execution:abort`, which reaches the AbortController each run registers.
 * A Sync run can be paused and resumed as well, on `sync:pause` and
 * `sync:resume`, the channels its page uses; the extension marks it
 * `pausable`, and a run it does not mark — a seed, a sync's simulation — is
 * offered neither. Every reply is read: a run the extension no longer knows
 * is refused, the page says so, and the list is read again either way.
 */

vi.mock('../../stores/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ navigate: vi.fn(), currentRoute: 'monitor' }),
}));

vi.mock('recharts', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('recharts');
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <div style={{ width: 400, height: 200 }}>{children}</div>
    ),
  };
});

vi.mock('../../bridge/sendBridgeMessage', () => ({
  sendBridgeMessage: vi.fn(),
  postEnvelopedMessage: vi.fn(),
}));

let monitorPayload = {
  limits: [{ name: 'DailyApiRequests', max: 15000, remaining: 2550, usedPercent: 83 }],
  jobs: [],
  healthScore: 78,
  lastUpdated: '2026-09-15T10:00:00.000Z',
};

/** Reads `monitor:live-operations` again. */
const mockLiveOpsRefetch = vi.fn();
const mockAbortMutate = vi.fn();

/** The extension's answer to the last `execution:abort`, as the page sees it. */
let abortReply: { success: boolean; operationId?: string; error?: string } | null = null;

const mockPauseMutate = vi.fn();
const mockResumeMutate = vi.fn();
const mockForgeResumeMutate = vi.fn();
const mockResumeRunMutate = vi.fn();

/** The code of the extension's refusal of the last `forge:resume-run`, as the page sees it. */
let resumeRunCode: string | null = null;
/** The extension's words for that refusal, when a test gives them. */
let resumeRunError: string | null = null;
/** What that refusal carries, when a test gives it: a run at work, by name. */
let resumeRunPayload: Record<string, unknown> | null = null;

/** The extension's answer to the last `sync:pause`, as the page sees it. */
let pauseReply: { success: boolean; operationId: string; paused: boolean; error?: string } | null =
  null;

function makeOperation(overrides: Partial<LiveOperationSnapshot> = {}): LiveOperationSnapshot {
  return {
    operationId: 'op-1',
    module: 'sync',
    description: 'Syncing Account',
    status: 'running',
    percentage: 50,
    processedRecords: 250,
    totalRecords: 500,
    currentStep: 'Processing batch 3/6',
    startedAt: new Date().toISOString(),
    elapsedMs: 15000,
    recordsPerSecond: 17,
    ...overrides,
  };
}

const liveOperations = [
  makeOperation({ operationId: 'op-1', status: 'running', pausable: true }),
  makeOperation({ operationId: 'op-2', module: 'seed', status: 'paused' }),
  makeOperation({ operationId: 'op-3', status: 'paused', pausable: true }),
  makeOperation({ operationId: 'op-4', description: 'Simulation of a sync', status: 'running' }),
  makeOperation({
    operationId: 'op-5',
    module: 'forge',
    description: 'Executing forge operation',
    status: 'cancelled',
    resumeRun: 'forge-77',
  }),
  makeOperation({
    operationId: 'op-6',
    module: 'forge',
    description: 'Executing forge operation',
    status: 'paused',
    pausable: true,
  }),
];

/** The query's answer, one object as a hook's state is: a new one each render read as a new answer. */
const liveOpsAnswer = { operations: liveOperations };

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string) => {
    if (type === 'monitor:refresh') {
      return { data: monitorPayload, loading: false, error: null, refetch: vi.fn() };
    }
    if (type === 'monitor:live-operations') {
      return {
        data: liveOpsAnswer,
        loading: false,
        error: null,
        refetch: mockLiveOpsRefetch,
      };
    }
    if (type === 'monitor:alerts') {
      return { data: { alerts: [] }, loading: false, error: null, refetch: vi.fn() };
    }
    return { data: null, loading: false, error: null, refetch: vi.fn() };
  },
}));

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => {
    if (type === 'execution:abort') {
      return {
        mutate: mockAbortMutate,
        data: abortReply,
        loading: false,
        error: null,
        reset: vi.fn(),
      };
    }
    if (type === 'sync:pause') {
      return {
        mutate: mockPauseMutate,
        data: pauseReply,
        loading: false,
        error: null,
        reset: vi.fn(),
      };
    }
    if (type === 'sync:resume') {
      return { mutate: mockResumeMutate, data: null, loading: false, error: null, reset: vi.fn() };
    }
    if (type === 'forge:resume') {
      return {
        mutate: mockForgeResumeMutate,
        data: null,
        loading: false,
        error: null,
        reset: vi.fn(),
      };
    }
    if (type === 'forge:resume-run') {
      return {
        mutate: mockResumeRunMutate,
        data: null,
        loading: false,
        error: resumeRunCode ? (resumeRunError ?? 'refused') : null,
        errorCode: resumeRunCode,
        errorPayload: resumeRunPayload,
        reset: vi.fn(),
      };
    }
    return { mutate: vi.fn(), data: null, loading: false, error: null, reset: vi.fn() };
  },
}));

const mockOrg: SalesforceOrg = {
  id: 'org-1',
  alias: 'DevSandbox',
  username: 'admin@dev.sandbox',
  instanceUrl: 'https://dev-sandbox.salesforce.com',
  orgId: '00D000000000001',
  orgType: 'Sandbox',
  authMethod: 'oauth_web',
  safetyTier: OrgSafetyTier.LOW,
  appearance: { color: '#3B82F6', icon: 'cloud', position: 0 },
  metadata: { apiVersion: '59.0', edition: 'Developer' },
  status: 'connected',
  lastConnected: '2024-01-01T00:00:00Z',
  tags: [],
};

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('MonitorPage live-operation controls', () => {
  // The panel comes in a chunk of its own with the first run listed, and is drawn at once from then on.
  beforeAll(async () => {
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [mockOrg] });
    render(<MonitorPage />);
    expect(screen.queryByTestId('live-ops-panel')).toBeNull();
    await screen.findByTestId('live-ops-panel');
    cleanup();
  });

  beforeEach(() => {
    mockLiveOpsRefetch.mockClear();
    mockAbortMutate.mockClear();
    mockPauseMutate.mockClear();
    mockResumeMutate.mockClear();
    mockForgeResumeMutate.mockClear();
    mockResumeRunMutate.mockClear();
    resumeRunError = null;
    resumeRunPayload = null;
    resumeRunCode = null;
    abortReply = null;
    pauseReply = null;
    monitorPayload = { ...monitorPayload, lastUpdated: '2026-09-15T10:00:00.000Z' };
    useNotificationStore.getState().clearAll();
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [mockOrg] });
  });

  it('cancels the clicked operation on execution:abort, where Seed and Sync runs stop', () => {
    render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('cancel-op-1'));
    expect(mockAbortMutate).toHaveBeenCalledWith({ operationId: 'op-1' });
  });

  it('pauses a running sync on sync:pause, the channel its page uses', () => {
    render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('pause-op-1'));
    expect(mockPauseMutate).toHaveBeenCalledWith({ operationId: 'op-1' });
    expect(screen.queryByTestId('resume-op-1')).toBeNull();
  });

  it('resumes a paused sync on sync:resume', () => {
    render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('resume-op-3'));
    expect(mockResumeMutate).toHaveBeenCalledWith({ operationId: 'op-3' });
    expect(screen.queryByTestId('pause-op-3')).toBeNull();
  });

  it('lets go on, on its own channel, a clone paused from a page closed since', () => {
    // Listed paused, it had no way but Stop: its Resume went with its page.
    render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('resume-op-6'));
    expect(mockForgeResumeMutate).toHaveBeenCalledWith({ operationId: 'op-6' });
    expect(mockResumeMutate).not.toHaveBeenCalled();
  });

  it('offers no pause nor resume on a run the extension does not say can pause', () => {
    // A paused seed, and a sync's simulation, which has no pause.
    render(<MonitorPage />);
    expect(screen.getByTestId('cancel-op-2')).toBeTruthy();
    expect(screen.queryByTestId('resume-op-2')).toBeNull();
    expect(screen.queryByTestId('pause-op-2')).toBeNull();
    expect(screen.getByTestId('cancel-op-4')).toBeTruthy();
    expect(screen.queryByTestId('pause-op-4')).toBeNull();
  });

  it('takes a stopped clone up on forge:resume-run, by the run it names, and reads the list again', () => {
    render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('resume-run-op-5'));
    expect(mockResumeRunMutate).toHaveBeenCalledWith({ forgeId: 'forge-77' });
    expect(mockLiveOpsRefetch).toHaveBeenCalledTimes(1);
  });

  it('says why the extension refused to take the clone up', () => {
    const { rerender } = render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('resume-run-op-5'));

    resumeRunCode = 'RESUME_TARGET_CHANGED';
    rerender(<MonitorPage />);

    const [notification] = useNotificationStore.getState().notifications;
    expect(notification?.level).toBe('warning');
    expect(notification?.title).toBe('The clone could not be taken up');
    expect(notification?.message).toMatch(
      /^The org this run wrote to was refreshed or replaced since/,
    );
  });

  it('says a resume refused because the target could not be read, and to reconnect it', () => {
    // Refused under this code, the page showed nothing at all.
    const { rerender } = render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('resume-run-op-5'));

    resumeRunCode = 'RESUME_TARGET_UNREAD';
    rerender(<MonitorPage />);

    const [notification] = useNotificationStore.getState().notifications;
    expect(notification?.title).toBe('The clone could not be taken up');
    expect(notification?.message).toBe(
      'The target could not be read for the insert calls the run had under way when it ' +
        'stopped: taken up without them, it would write their records twice. Reconnect the org ' +
        'on Organizations if its session expired, then resume the run again. Nothing was written.',
    );
  });

  it.each(['RUN_WRITING'])(
    'names the run still at work a resume waits for, refused as %s',
    (code) => {
      const { rerender } = render(<MonitorPage />);
      fireEvent.click(screen.getByTestId('resume-run-op-5'));

      resumeRunCode = code;
      resumeRunPayload = {
        writing: {
          by: 'commandLine',
          since: '2026-11-14T14:02:00.000Z',
          pid: 4242,
          host: 'laptop',
        },
      };
      rerender(<MonitorPage />);

      const [notification] = useNotificationStore.getState().notifications;
      expect(notification?.title).toBe('The clone could not be taken up');
      expect(notification?.message).toMatch(
        /^The run still writes, started from a command line on .* \(process 4242 on laptop\): try again once it has ended, or stop it with Ctrl-C in its terminal\.$/,
      );
    },
  );

  it.each([
    ['RESUME_ENDED', 'errors.runWentOnSince.explanation'],
    ['RESUME_REMOVED', 'errors.retryUnavailable.explanation'],
    ['RUN_NOT_IN_HISTORY', 'errors.runNotInHistory.explanation'],
    ['FORGE_RUNNING', 'errors.forgeRunning.explanation'],
    ['GUARD_DECLINED', 'errors.guardDeclined.explanation'],
  ])('says a resume refused as %s, which showed nothing', (code, key) => {
    const { rerender } = render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('resume-run-op-5'));

    resumeRunCode = code;
    rerender(<MonitorPage />);

    const [notification] = useNotificationStore.getState().notifications;
    expect(notification?.title).toBe('The clone could not be taken up');
    expect(notification?.message).toContain(i18n.t(key));
  });

  it('says what Production Guard refused, in its own words after the page’s', () => {
    const { rerender } = render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('resume-run-op-5'));

    resumeRunCode = 'GUARD_BLOCKED';
    resumeRunError = 'Operation blocked by Production Guard: PRD is a production org.';
    rerender(<MonitorPage />);

    const [notification] = useNotificationStore.getState().notifications;
    expect(notification?.message).toContain('PRD is a production org.');
  });

  it('says what the org answered when the code is none of these', () => {
    const { rerender } = render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('resume-run-op-5'));

    resumeRunCode = 'FORGE_EXECUTE_ERROR';
    resumeRunError = 'INVALID_SESSION_ID: Session expired or invalid';
    rerender(<MonitorPage />);

    const [notification] = useNotificationStore.getState().notifications;
    expect(notification?.message).toBe('INVALID_SESSION_ID: Session expired or invalid');
  });

  it('says nothing of a clone taken up that then wrote and stopped, or was stopped by the user', () => {
    const { rerender } = render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('resume-run-op-5'));

    resumeRunCode = 'FORGE_EXECUTE_ERROR';
    resumeRunError = 'INVALID_SESSION_ID: Session expired or invalid';
    resumeRunPayload = { result: { forgeId: 'forge-78' } };
    rerender(<MonitorPage />);
    resumeRunPayload = null;
    resumeRunCode = 'RUN_CANCELLED';
    rerender(<MonitorPage />);

    expect(useNotificationStore.getState().notifications).toEqual([]);
  });

  it('says a resume refused because its journal could not be opened, with the folder and why', () => {
    const { rerender } = render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('resume-run-op-5'));

    resumeRunCode = 'JOURNAL_UNAVAILABLE';
    resumeRunError =
      'The journal of the run to resume, in /home/me/.sandforge/journal, could not be opened ' +
      '(the disk is full). Free some space on that disk, then resume it again. Nothing was written.';
    rerender(<MonitorPage />);

    const [notification] = useNotificationStore.getState().notifications;
    expect(notification?.title).toBe('The clone could not be taken up');
    expect(notification?.message).toBe(
      "The run's journal on this machine's disk could not be opened. " + resumeRunError,
    );
  });

  it('warns when the extension refuses the pause, and reads the list again', () => {
    const { rerender } = render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('pause-op-1'));

    pauseReply = {
      success: false,
      operationId: 'op-1',
      paused: false,
      error: 'No sync with this id is running',
    };
    rerender(<MonitorPage />);

    const [notification] = useNotificationStore.getState().notifications;
    expect(notification?.level).toBe('warning');
    expect(notification?.title).toBe('Could not pause or resume the run');
    expect(mockLiveOpsRefetch).toHaveBeenCalledTimes(1);
  });

  it('reads the list again after an accepted pause, without a warning', () => {
    const { rerender } = render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('pause-op-1'));

    pauseReply = { success: true, operationId: 'op-1', paused: true };
    rerender(<MonitorPage />);

    expect(useNotificationStore.getState().notifications).toEqual([]);
    expect(mockLiveOpsRefetch).toHaveBeenCalledTimes(1);
  });

  it('warns when the extension refuses the cancel, and reads the list again', () => {
    const { rerender } = render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('cancel-op-1'));

    abortReply = { success: false, error: 'Operation not found: op-1' };
    rerender(<MonitorPage />);

    const [notification] = useNotificationStore.getState().notifications;
    expect(notification?.level).toBe('warning');
    expect(notification?.title).toBe('Could not stop the run');
    expect(mockLiveOpsRefetch).toHaveBeenCalledTimes(1);
  });

  it('reads the list again after an accepted cancel, without a warning', () => {
    const { rerender } = render(<MonitorPage />);
    fireEvent.click(screen.getByTestId('cancel-op-1'));

    abortReply = { success: true, operationId: 'op-1' };
    rerender(<MonitorPage />);

    expect(useNotificationStore.getState().notifications).toEqual([]);
    expect(mockLiveOpsRefetch).toHaveBeenCalledTimes(1);
  });

  it('shows the list the extension pushes as runs start and end, with no refresh of the org', () => {
    render(<MonitorPage />);
    expect(screen.queryByTestId('cancel-op-9')).toBeNull();

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'ext-push-1',
            type: 'monitor:live-operations:changed',
            timestamp: Date.now(),
            payload: {
              operations: [
                makeOperation({
                  operationId: 'op-9',
                  module: 'autopilot',
                  description: 'Autopilot run',
                }),
              ],
            },
          },
        }),
      );
    });

    // A run started after the Monitor opened is listed, with its Cancel, and
    // its module read by the navigation's name.
    expect(screen.getByTestId('cancel-op-9')).toBeTruthy();
    expect(screen.getByText('Autopilot')).toBeTruthy();
    // The list it replaced is gone: op-1 ended meanwhile.
    expect(screen.queryByTestId('cancel-op-1')).toBeNull();
    expect(mockLiveOpsRefetch).not.toHaveBeenCalled();
  });

  it('reads the list again on each dashboard refresh, not on the first one', () => {
    const { rerender } = render(<MonitorPage />);
    rerender(<MonitorPage />);
    expect(mockLiveOpsRefetch).not.toHaveBeenCalled();

    monitorPayload = { ...monitorPayload, lastUpdated: '2026-09-15T10:00:30.000Z' };
    rerender(<MonitorPage />);
    expect(mockLiveOpsRefetch).toHaveBeenCalledTimes(1);
  });
});
