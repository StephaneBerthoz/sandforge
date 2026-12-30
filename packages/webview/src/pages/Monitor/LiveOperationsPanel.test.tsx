import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { LiveOperationsPanel } from './LiveOperationsPanel';
import type { LiveOperationSnapshot } from '@sandforge/shared';

// Inline defaults as the component writes them; a count, through the English
// catalogue, which is where its singular and plural live.
vi.mock('react-i18next', async () => {
  const { createInstance } = await import('i18next');
  const { default: en } = await import('../../i18n/locales/en.json');
  const english = createInstance();
  await english.init({ lng: 'en', resources: { en: { translation: en } } });
  return {
    initReactI18next: { type: '3rdParty', init: () => undefined },
    useTranslation: () => ({
      t: (key: string, fallback?: string | Record<string, unknown>) =>
        typeof fallback === 'string' ? fallback : english.t(key, fallback),
    }),
  };
});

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

describe('LiveOperationsPanel', () => {
  it('reads a run that ended partial as neither succeeded nor failed, and sends it to its results', () => {
    render(
      <LiveOperationsPanel
        operations={[makeOperation({ status: 'partial', percentage: 80 })]}
        onCancel={vi.fn()}
      />,
    );

    const row = screen.getByTestId('live-op-op-1');
    // In words as well as by its icon, which is named by its status.
    expect(within(row).getByRole('img', { name: 'Partial' })).toBeTruthy();
    expect(within(row).getByText('Partial')).toBeTruthy();
    expect(within(row).queryByRole('img', { name: 'Succeeded' })).toBeNull();
    expect(within(row).queryByRole('img', { name: 'Failed' })).toBeNull();
    expect(screen.getByTestId('live-op-partial-op-1').textContent).toBe(
      'Not everything went through: its results say what was left.',
    );
    expect(row.className).toContain('border-status-warning/30');
    expect(row.className).not.toContain('border-status-error');
  });

  it.each([
    { as: 'stopped before its end by itself, beside its partial result', status: 'partial' },
    { as: 'failed', status: 'failed' },
  ] as const)('says in full why a run $as', ({ status }) => {
    const why =
      "The run's file could not take the line of a call (ENOSPC: no space left on device): the " +
      'call was not sent, nor any after it, and the run stopped there. Free some disk space, or ' +
      "restore the right to write in SandForge's storage folder, before you run it again.";
    render(
      <LiveOperationsPanel
        operations={[makeOperation({ status, percentage: 80, error: why })]}
        onCancel={vi.fn()}
      />,
    );

    const said = screen.getByText(/^The call was not sent, nor any after it/);
    // In the words of the page: the sentence stood in English beside them.
    expect(said.textContent).toContain('The disk is full (ENOSPC).');
    expect(said.textContent).toContain('Free some disk space, or restore the right to write');
    expect(said.textContent).not.toContain('could not take the line');
    // Cut to one line, it said that the file refused a line, and neither that
    // the run stopped there nor what to do before the next one.
    expect(said.className).not.toContain('truncate');
    expect(said.className).toContain('break-words');
    // Drawn as an error only when the run failed.
    expect(said.className.includes('text-status-error')).toBe(status === 'failed');
  });

  it('counts a partial run as ended, and offers it no Cancel', () => {
    render(
      <LiveOperationsPanel
        operations={[
          makeOperation({ operationId: 'op-done', status: 'partial' }),
          makeOperation({ operationId: 'op-going', status: 'running' }),
        ]}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('cancel-op-done')).toBeNull();
    expect(screen.getByTestId('cancel-op-going')).toBeTruthy();
    expect(screen.getByText('1 active')).toBeTruthy();
  });

  it('renders empty state when no operations', () => {
    render(<LiveOperationsPanel operations={[]} />);
    expect(screen.getByTestId('live-ops-empty')).toBeTruthy();
  });

  it('renders operations list', () => {
    const ops = [
      makeOperation({ operationId: 'op-1' }),
      makeOperation({ operationId: 'op-2', module: 'seed', description: 'Seeding Contact' }),
    ];
    render(<LiveOperationsPanel operations={ops} />);
    expect(screen.getByTestId('live-ops-panel')).toBeTruthy();
    expect(screen.getByTestId('live-op-op-1')).toBeTruthy();
    expect(screen.getByTestId('live-op-op-2')).toBeTruthy();
  });

  it('displays active count badge', () => {
    const ops = [
      makeOperation({ operationId: 'op-1', status: 'running' }),
      makeOperation({ operationId: 'op-2', status: 'completed' }),
    ];
    render(<LiveOperationsPanel operations={ops} />);
    expect(screen.getByText('1 active')).toBeTruthy();
  });

  it('offers no pause or resume on a run the extension does not say can pause, only cancel', () => {
    // A seed, and a sync's simulation, which has no pause to hold.
    render(
      <LiveOperationsPanel
        operations={[
          makeOperation({ operationId: 'op-1', module: 'seed', status: 'running' }),
          makeOperation({ operationId: 'op-2', module: 'sync', status: 'running' }),
          makeOperation({ operationId: 'op-3', module: 'seed', status: 'paused' }),
        ]}
        onCancel={vi.fn()}
        onPause={vi.fn()}
        onResume={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('pause-op-1')).toBeNull();
    expect(screen.queryByTestId('pause-op-2')).toBeNull();
    expect(screen.queryByTestId('resume-op-3')).toBeNull();
    expect(screen.getByTestId('cancel-op-1')).toBeTruthy();
    expect(screen.getByTestId('cancel-op-2')).toBeTruthy();
  });

  it('offers Pause on a running Sync run and Resume on a paused one, by name', () => {
    const onPause = vi.fn();
    const onResume = vi.fn();
    render(
      <LiveOperationsPanel
        operations={[
          makeOperation({ operationId: 'op-1', status: 'running', pausable: true }),
          makeOperation({ operationId: 'op-2', status: 'paused', pausable: true }),
        ]}
        onCancel={vi.fn()}
        onPause={onPause}
        onResume={onResume}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /pause/i }));
    fireEvent.click(screen.getByRole('button', { name: /resume/i }));

    expect(onPause).toHaveBeenCalledWith('op-1');
    expect(onResume).toHaveBeenCalledWith('op-2');
    expect(screen.queryByTestId('resume-op-1')).toBeNull();
    expect(screen.queryByTestId('pause-op-2')).toBeNull();
  });

  it('shows cancel button for active operations', () => {
    const onCancel = vi.fn();
    render(
      <LiveOperationsPanel
        operations={[makeOperation({ status: 'running' })]}
        onCancel={onCancel}
      />,
    );
    const cancelBtn = screen.getByTestId('cancel-op-1');
    fireEvent.click(cancelBtn);
    expect(onCancel).toHaveBeenCalledWith('op-1');
  });

  it('names the stop of a run as the run screens do, beside Pause and Resume', () => {
    // It read "Cancel", where every run screen's button says Stop the run.
    render(
      <LiveOperationsPanel
        operations={[
          makeOperation({ status: 'running', pausable: true }),
          makeOperation({ operationId: 'op-2', status: 'paused', pausable: true }),
        ]}
        onCancel={vi.fn()}
        onPause={vi.fn()}
        onResume={vi.fn()}
      />,
    );
    expect(screen.getByTestId('cancel-op-1').textContent).toBe('Stop the run');
    expect(screen.getByTestId('cancel-op-2').textContent).toBe('Stop the run');
    expect(screen.getByTestId('pause-op-1').textContent).toBe('Pause');
    expect(screen.getByTestId('resume-op-2').textContent).toBe('Resume');
  });

  it('does not show action buttons for completed operations', () => {
    render(
      <LiveOperationsPanel
        operations={[makeOperation({ status: 'completed' })]}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('cancel-op-1')).toBeNull();
  });

  it('shows error message for failed operations', () => {
    render(
      <LiveOperationsPanel
        operations={[makeOperation({ status: 'failed', error: 'Connection timeout' })]}
      />,
    );
    expect(screen.getByText('Connection timeout')).toBeTruthy();
  });

  it('displays progress stats', () => {
    render(
      <LiveOperationsPanel
        operations={[
          makeOperation({
            processedRecords: 250,
            totalRecords: 500,
            percentage: 50,
            recordsPerSecond: 17,
          }),
        ]}
      />,
    );
    expect(screen.getByText('50%')).toBeTruthy();
    expect(screen.getByText('17 rec/s')).toBeTruthy();
  });
});

describe('LiveOperationsPanel rows of every write run', () => {
  it('names each run by its module as the product names it', () => {
    render(
      <LiveOperationsPanel
        operations={[
          makeOperation({ operationId: 'op-forge', module: 'forge' }),
          makeOperation({ operationId: 'op-clone', module: 'clone' }),
          makeOperation({ operationId: 'op-csv', module: 'csv' }),
          makeOperation({ operationId: 'op-frozen', module: 'frozen' }),
          makeOperation({ operationId: 'op-checkpoint', module: 'checkpoint' }),
          makeOperation({ operationId: 'op-other', module: 'backup' }),
        ]}
      />,
    );

    expect(screen.getByTestId('live-op-op-forge').textContent).toContain('Forge');
    expect(screen.getByTestId('live-op-op-clone').textContent).toContain('Record Clone');
    expect(screen.getByTestId('live-op-op-csv').textContent).toContain('CSV Import');
    expect(screen.getByTestId('live-op-op-frozen').textContent).toContain('Frozen Dataset');
    expect(screen.getByTestId('live-op-op-checkpoint').textContent).toContain('Checkpoints');
    // A module the product has no name for shows as the extension sent it.
    expect(screen.getByTestId('live-op-op-other').textContent).toContain('backup');
  });

  it('says how each run stands in words, not by the shape and colour of its icon alone', () => {
    render(
      <LiveOperationsPanel
        operations={[
          makeOperation({ operationId: 'op-1', status: 'running' }),
          makeOperation({ operationId: 'op-2', status: 'completed' }),
          makeOperation({ operationId: 'op-3', status: 'failed' }),
          makeOperation({ operationId: 'op-4', status: 'cancelled' }),
        ]}
      />,
    );

    const status = (id: string): string | null =>
      screen
        .getByTestId(`live-op-${id}`)
        .querySelector('[role="img"]')
        ?.getAttribute('aria-label') ?? null;
    expect(status('op-1')).toBe('Running');
    expect(status('op-2')).toBe('Succeeded');
    expect(status('op-3')).toBe('Failed');
    expect(status('op-4')).toBe('Cancelled');
  });

  it.each([
    ['paused', 'Paused'],
    ['completed', 'Succeeded'],
    ['partial', 'Partial'],
    ['failed', 'Failed'],
    ['cancelled', 'Cancelled'],
  ] as const)('writes the state of a run %s where everyone reads it', (status, word) => {
    render(<LiveOperationsPanel operations={[makeOperation({ status })]} />);

    // A grey cross held the word in its label alone.
    expect(within(screen.getByTestId('live-op-op-1')).getByText(word)).toBeTruthy();
  });

  it.each(['partial', 'failed', 'cancelled'] as const)(
    'says what a run ended %s went through and the last step it was at, and no speed',
    (status) => {
      render(
        <LiveOperationsPanel
          operations={[
            makeOperation({
              status,
              percentage: 50,
              processedRecords: 1_250,
              totalRecords: 2_500,
              recordsPerSecond: 9,
              currentStep: 'Insert Contact',
              atEnd: { records: 1_250, of: 2_500 },
            }),
          ]}
        />,
      );

      const row = screen.getByTestId('live-op-op-1');
      expect(within(row).getByText('1,250 of 2,500 records handled')).toBeTruthy();
      expect(within(row).getByText('Last step: Inserting Contact records')).toBeTruthy();
      // "9 rec/s · Inserting Contact records" read as a run going on.
      expect(row.textContent).not.toContain('rec/s');
      expect(within(row).queryByText('Inserting Contact records')).toBeNull();
    },
  );

  it('counts the records of a run that does not know how many it had, or that did them all', () => {
    render(
      <LiveOperationsPanel
        operations={[
          makeOperation({ operationId: 'op-1', status: 'cancelled', atEnd: { records: 1 } }),
          makeOperation({ operationId: 'op-2', status: 'failed', atEnd: { records: 0 } }),
          makeOperation({
            operationId: 'op-3',
            status: 'completed',
            atEnd: { records: 150, of: 150 },
          }),
        ]}
      />,
    );

    const row = (id: string) => within(screen.getByTestId(`live-op-${id}`));
    expect(row('op-1').getByText('1 record handled')).toBeTruthy();
    expect(row('op-2').getByText('0 records handled')).toBeTruthy();
    expect(row('op-3').getByText('150 records handled')).toBeTruthy();
  });

  it('names no last step of a run that ended at its first', () => {
    render(
      <LiveOperationsPanel
        operations={[
          makeOperation({ status: 'cancelled', currentStep: 'Syncing Account', percentage: 0 }),
        ]}
      />,
    );

    expect(screen.getByTestId('live-op-op-1').textContent).not.toContain('Last step');
  });

  it('shows no record count for a run that counts none, as a Frozen load goes by phases', () => {
    render(
      <LiveOperationsPanel
        operations={[
          makeOperation({
            operationId: 'op-frozen',
            module: 'frozen',
            percentage: 40,
            processedRecords: 0,
            totalRecords: 0,
            recordsPerSecond: 0,
            currentStep: 'Inserting Account',
          }),
        ]}
      />,
    );

    const row = screen.getByTestId('live-op-op-frozen');
    expect(row.textContent).toContain('40%');
    expect(row.textContent).toContain('Inserting Account');
    expect(row.textContent).not.toContain('rec/s');
  });
});

describe('LiveOperationsPanel progress bars', () => {
  it('names each bar after the operation on its row', () => {
    render(
      <LiveOperationsPanel
        operations={[makeOperation({ operationId: 'op-9', description: 'Seeding Contact' })]}
      />,
    );
    expect(screen.getByRole('progressbar', { name: 'Seeding Contact' })).toBeDefined();
  });

  it('offers to take up a Forge clone that stopped, by the run it names, and no run still going', () => {
    const onResumeRun = vi.fn();
    render(
      <LiveOperationsPanel
        operations={[
          makeOperation({
            operationId: 'op-forge',
            module: 'forge',
            description: 'Executing forge operation',
            status: 'cancelled',
            resumeRun: 'forge-123',
          }),
          makeOperation({ operationId: 'op-running', module: 'forge', resumeRun: 'forge-456' }),
          makeOperation({ operationId: 'op-failed', module: 'forge', status: 'failed' }),
        ]}
        onCancel={vi.fn()}
        onResumeRun={onResumeRun}
      />,
    );

    const button = screen.getByTestId('resume-run-op-forge');
    expect(button.textContent).toBe('Resume');
    expect(button.getAttribute('title')).toBe('Take this clone up where it stopped');
    fireEvent.click(button);
    expect(onResumeRun).toHaveBeenCalledWith('forge-123');
    expect(screen.queryByTestId('resume-run-op-running')).toBeNull();
    expect(screen.queryByTestId('resume-run-op-failed')).toBeNull();
  });
});
