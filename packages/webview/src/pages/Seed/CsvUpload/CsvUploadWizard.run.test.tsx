import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import i18n from '../../../i18n';
import fr from '../../../i18n/locales/fr.json';
import en from '../../../i18n/locales/en.json';
import { useOrgStore } from '../../../stores/useOrgStore';
import { useRunDeletionStore } from '../../../stores/useRunDeletionStore';
import { useAppStore } from '../../../stores/useAppStore';
import { useAnonymizationModeStore } from '../../../stores/useAnonymizationModeStore';
import { developerOrg, productionOrg } from '../../Checkpoint/testing/checkpointFixtures';
import type { CsvImportState } from './useCsvImport';

/*
 * The CSV import once it is asked to run: what the execute step offers, the
 * way out it hides while the import writes, and how a stopped import reads.
 * The hook stands in, so the step is drawn as each state leaves it.
 */

/** The state the wizard reads, set by each test. */
let csvState: Partial<CsvImportState>;

vi.mock('./useCsvImport', () => ({
  useCsvImport: () => csvState,
}));

/** What `useBridgeQuery` answers, per type asked, and what it was asked. */
let queried: Record<string, unknown> = {};
const asked: Array<{ type: string; payload: unknown }> = [];
vi.mock('../../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string, payload: unknown) => {
    asked.push({ type, payload });
    return { data: queried[type] ?? null, loading: false, error: null, refetch: vi.fn() };
  },
}));

/** `execution:abort`, which Stop sends. */
const mockAbortMutate = vi.fn();
vi.mock('../../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: () => ({
    mutate: mockAbortMutate,
    data: null,
    loading: false,
    error: null,
    reset: vi.fn(),
  }),
}));

import { CsvUploadWizard } from './CsvUploadWizard';

/** The execute step, with three rows parsed, in `executionStatus`. */
function executeStep(over: Partial<CsvImportState>): Partial<CsvImportState> {
  return {
    step: 'execute',
    executionStatus: 'idle',
    parsedRows: [{ Name: 'a' }, { Name: 'b' }, { Name: 'c' }],
    executionResult: null,
    runRequestId: null,
    handleExecute: vi.fn(),
    setStep: vi.fn(),
    keepContactPoints: false,
    setKeepContactPoints: vi.fn(),
    ...over,
  };
}

/** What the extension kept of an import of two accounts. */
const KEPT_IMPORT = {
  'seed:removal:info': {
    info: {
      runId: 'req-csv-7',
      origin: 'csv',
      targetOrgId: 'org-1',
      startedAt: '2026-10-21T10:00:00.000Z',
      endedAt: '2026-10-21T10:01:00.000Z',
      created: 2,
      left: [{ objectApiName: 'Account', count: 2 }],
    },
  },
};

describe('CsvUploadWizard, once the import is asked to run', () => {
  beforeEach(() => {
    mockAbortMutate.mockClear();
    queried = {};
    asked.length = 0;
    useAnonymizationModeStore.setState({ setting: undefined });
  });

  it('offers before Execute to keep the emails and phone numbers as the file holds them, off, and says what it does off', () => {
    // The import wrote the file's addresses and numbers as they were: the
    // target's flows emailed and texted the real people an export named.
    const setKeepContactPoints = vi.fn();
    csvState = executeStep({ setKeepContactPoints });
    render(<CsvUploadWizard onBack={vi.fn()} />);

    const box = screen.getByRole('checkbox', { name: en.runResults.contactPoints.keep });
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText(en.seed.csv.wizard.keepContactPointsHint)).toBeDefined();
    fireEvent.click(box);
    expect(setKeepContactPoints).toHaveBeenCalledWith(true);
  });

  it('warns once Keep emails and phone numbers as they are is ticked', () => {
    csvState = executeStep({ keepContactPoints: true });
    render(<CsvUploadWizard onBack={vi.fn()} />);

    expect(screen.getByTestId('csv-keep-contact-points-warning').textContent).toBe(
      en.runResults.contactPoints.keepWarning,
    );
  });

  it('says before Execute, in the mode everything alone, that the import writes the file’s personal data as it holds it', () => {
    useAnonymizationModeStore.setState({ setting: 'everything' });
    csvState = executeStep({});
    const { unmount } = render(<CsvUploadWizard onBack={vi.fn()} />);
    expect(screen.getByTestId('csv-copied-as-held').textContent).toBe(
      en.anonymizationMode.copiedAsHeld.seedCsv,
    );
    unmount();

    useAnonymizationModeStore.setState({ setting: 'standard' });
    render(<CsvUploadWizard onBack={vi.fn()} />);
    expect(screen.queryByTestId('csv-copied-as-held')).toBeNull();
  });

  it('says on its results what it did with the emails and phone numbers, field by field', () => {
    csvState = executeStep({
      executionStatus: 'complete',
      executionResult: {
        insertedCount: 2,
        failedCount: 0,
        errors: [],
        contactPoints: {
          neutralized: true,
          fields: [
            { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 2 },
            { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 1 },
          ],
          values: 3,
        },
      },
    });
    render(<CsvUploadWizard onBack={vi.fn()} />);

    expect(screen.getByTestId('forge-results-contact-points-summary').textContent).toContain(
      'Neutralized before writing: 3 values in 2 fields',
    );
    expect(
      screen.getAllByTestId('forge-results-contact-points-row').map((row) => row.textContent),
    ).toEqual(['Contact.Email — 2 values', 'Contact.Phone — 1 value']);
  });

  it('says in the language of the page which row it did not send, for which column', async () => {
    const said = 'Row 2 was not sent: its column "Amount" takes a number.';
    csvState = executeStep({
      executionStatus: 'complete',
      executionResult: {
        insertedCount: 1,
        failedCount: 2,
        errors: ['REQUIRED_FIELD_MISSING', said],
        rowsNotSent: [{ said, row: 2, column: 'Amount', expected: 'number' }],
      },
    });
    const { unmount } = render(<CsvUploadWizard onBack={vi.fn()} />);
    expect(screen.queryByText(said)).toBeNull();
    // What the org answered stays in its own words.
    expect(screen.getByText('REQUIRED_FIELD_MISSING')).toBeDefined();
    expect(
      screen.getByText(
        'Row 2 was not sent, for its column Amount. Write the number with a dot and no spaces: 1234.56',
      ),
    ).toBeDefined();
    unmount();

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<CsvUploadWizard onBack={vi.fn()} />);
      expect(
        screen.getByText(/^La ligne 2 n’a pas été envoyée, à cause de sa colonne Amount\. Écrivez/),
      ).toBeDefined();
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('no longer says before Execute that SandForge cannot take back what the import writes', () => {
    csvState = executeStep({});
    render(<CsvUploadWizard onBack={vi.fn()} />);

    expect(screen.queryByTestId('csv-no-way-back')).toBeNull();
    expect(screen.queryByText(en.common.noWayBack)).toBeNull();
    expect(screen.getByTestId('execute-button').getAttribute('aria-describedby')).toBeNull();
  });

  it('offers before Execute the checkpoint first of the org it writes to, off', () => {
    useOrgStore.setState({ orgs: [developerOrg()] });
    const setCheckpointFirst = vi.fn();
    csvState = executeStep({ targetOrgId: 'org-dev', checkpointFirst: false, setCheckpointFirst });
    render(<CsvUploadWizard onBack={vi.fn()} />);

    const toggle = screen.getByTestId('csv-checkpoint-first-toggle') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.getByTestId('csv-checkpoint-first-cost-said').textContent).toContain(
      'the question before the first write',
    );
    fireEvent.click(toggle);
    expect(setCheckpointFirst).toHaveBeenCalledWith(true);
  });

  it('names on its results the checkpoint the import took, and says one was deleted', () => {
    useOrgStore.setState({ orgs: [developerOrg()] });
    csvState = executeStep({
      targetOrgId: 'org-dev',
      executionStatus: 'complete',
      executionResult: {
        insertedCount: 3,
        failedCount: 0,
        errors: [],
        runId: 'op-1',
        checkpoint: {
          state: 'taken',
          checkpointId: 'ck-20261101-101500-a1b2',
          name: 'Before Seed run 2026-11-01 10:15 UTC',
          takenAt: '2026-11-01T10:15:00.000Z',
          expiresAt: '2026-11-08T10:15:00.000Z',
          objects: ['Account'],
          records: 38,
          bytes: 2_200_000,
          requests: 68,
          added: [],
          notHeld: [],
        },
      },
    });
    const { unmount } = render(<CsvUploadWizard onBack={vi.fn()} />);
    expect(screen.getByTestId('csv-result-checkpoint-action').textContent).toBe(
      'Rewind to before this run…',
    );
    unmount();

    csvState = executeStep({
      targetOrgId: 'org-dev',
      executionStatus: 'error',
      stoppedCheckpoint: { state: 'deleted', deleted: 'nothingWritten' },
    });
    render(<CsvUploadWizard onBack={vi.fn()} />);
    expect(screen.getByTestId('csv-error-checkpoint-deleted').textContent).toBe(
      'The checkpoint taken before the run was deleted: the run wrote nothing.',
    );
  });

  it('shows under the error of an import that failed once it had written what it created, and its removal', () => {
    queried = KEPT_IMPORT;
    csvState = executeStep({
      executionStatus: 'error',
      error: 'INVALID_SESSION_ID: Session expired or invalid',
      stoppedRunId: 'req-csv-7',
    });
    render(<CsvUploadWizard onBack={vi.fn()} />);

    expect(screen.getByTestId('csv-error').textContent).toContain('INVALID_SESSION_ID');
    expect(asked).toContainEqual({ type: 'seed:removal:info', payload: { runId: 'req-csv-7' } });
    expect(screen.getByTestId('seed-removal-created').textContent).toBe(
      '2 records created in org-1',
    );
    expect(screen.getByTestId('seed-removal-remove')).toBeDefined();
  });

  it('offers on its results the removal of what the import created, by the id it is kept under', () => {
    queried = KEPT_IMPORT;
    csvState = executeStep({
      executionStatus: 'complete',
      executionResult: { insertedCount: 2, failedCount: 0, errors: [], runId: 'req-csv-7' },
    });
    render(<CsvUploadWizard onBack={vi.fn()} />);

    expect(asked).toContainEqual({ type: 'seed:removal:info', payload: { runId: 'req-csv-7' } });
    expect(screen.getByTestId('seed-removal-created').textContent).toBe(
      '2 records created in org-1',
    );
    expect(screen.getByTestId('seed-removal-remove')).toBeDefined();
  });

  describe('Take a checkpoint now', () => {
    beforeEach(() => {
      useOrgStore.setState({ orgs: [developerOrg(), productionOrg()], selectedOrgId: null });
      useAppStore.setState({ currentRoute: 'seed', navigationIntent: null });
    });

    it('offers, above Done, a checkpoint of the org the import filled, opening its take', () => {
      csvState = executeStep({
        targetOrgId: 'org-dev',
        executionStatus: 'complete',
        executionResult: { insertedCount: 2, failedCount: 0, errors: [] },
      });
      render(<CsvUploadWizard onBack={vi.fn()} />);
      const offer = screen.getByTestId('csv-checkpoint-now');
      expect(
        offer.compareDocumentPosition(screen.getByTestId('done-button')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      fireEvent.click(screen.getByTestId('csv-checkpoint-now-action'));
      expect(useAppStore.getState().navigationIntent).toEqual({
        route: 'checkpoint',
        takeCheckpoint: true,
        targetOrgId: 'org-dev',
      });
    });

    it('offers none of an import deleted since, and says its records are gone', () => {
      csvState = executeStep({
        targetOrgId: 'org-dev',
        executionStatus: 'complete',
        executionResult: { insertedCount: 2, failedCount: 0, errors: [], runId: 'req-csv-7' },
      });
      useRunDeletionStore.setState({
        byRun: { 'req-csv-7': { at: '2026-12-30T10:00:00.000Z', whole: true } },
      });
      render(<CsvUploadWizard onBack={vi.fn()} />);
      expect(screen.getByTestId('csv-result-deleted').textContent).toContain(
        'The records this run created were deleted on',
      );
      expect(screen.queryByTestId('csv-checkpoint-now')).toBeNull();
      expect(screen.queryByTestId('csv-result-reaction')).toBeNull();
      useRunDeletionStore.setState({ byRun: {} });
    });

    it('offers none after an import that inserted nothing', () => {
      csvState = executeStep({
        targetOrgId: 'org-dev',
        executionStatus: 'complete',
        executionResult: { insertedCount: 0, failedCount: 1, errors: ['REQUIRED_FIELD_MISSING'] },
      });
      render(<CsvUploadWizard onBack={vi.fn()} />);
      expect(screen.queryByTestId('csv-checkpoint-now')).toBeNull();
    });

    it('offers none for a production org, which a checkpoint refuses', () => {
      csvState = executeStep({
        targetOrgId: 'org-prod',
        executionStatus: 'complete',
        executionResult: { insertedCount: 2, failedCount: 0, errors: [] },
      });
      render(<CsvUploadWizard onBack={vi.fn()} />);
      expect(screen.queryByTestId('csv-checkpoint-now')).toBeNull();
    });
  });

  it.each([
    ['what an import wrote as a success', 3, 1, true],
    ['an import whose rows were all refused as none', 0, 4, false],
  ])('shows %s', (_, insertedCount, failedCount, success) => {
    // "0 records inserted" stood on the green of an import that went through.
    csvState = executeStep({
      executionStatus: 'complete',
      executionResult: { insertedCount, failedCount, errors: ['REQUIRED_FIELD_MISSING'] },
    });
    render(<CsvUploadWizard onBack={vi.fn()} />);

    const inserted = within(screen.getByTestId('csv-outcome')).getByText(/inserted/);
    expect(inserted.classList.contains('bg-status-success')).toBe(success);
  });

  it('offers no removal of an import that created nothing', () => {
    csvState = executeStep({
      executionStatus: 'complete',
      executionResult: { insertedCount: 0, failedCount: 1, errors: ['REQUIRED_FIELD_MISSING'] },
    });
    render(<CsvUploadWizard onBack={vi.fn()} />);

    expect(asked.some((query) => query.type === 'seed:removal:info')).toBe(false);
    expect(screen.queryByTestId('seed-removal')).toBeNull();
  });

  it('stops a running import by the id of its request, and hides the Cancel that only left the wizard', () => {
    // The Cancel went back to the gallery and sent nothing: every row was
    // still written, and the import's answer was lost with the wizard.
    const onRunningChange = vi.fn();
    csvState = executeStep({ executionStatus: 'executing', runRequestId: 'req-csv-7' });
    render(<CsvUploadWizard onBack={vi.fn()} onRunningChange={onRunningChange} />);

    expect(screen.queryByTestId('csv-cancel-button')).toBeNull();
    expect(onRunningChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByTestId('csv-stop'));

    expect(mockAbortMutate).toHaveBeenCalledWith({ operationId: 'req-csv-7' });
    expect(screen.getByTestId('csv-stopping').textContent).toBe(en.common.runStopping);
    expect(screen.getByTestId('csv-stop').getAttribute('aria-disabled')).toBe('true');
  });

  it('reads a stopped import as cancelled, with the rows it left in the org, not as a success', () => {
    const onRunningChange = vi.fn();
    csvState = executeStep({
      executionStatus: 'complete',
      executionResult: { insertedCount: 2, failedCount: 0, errors: [], cancelled: true },
    });
    render(<CsvUploadWizard onBack={vi.fn()} onRunningChange={onRunningChange} />);

    expect(screen.getByTestId('csv-cancelled').textContent).toBe(
      'Cancelled: 2 records imported before the stop stay in the org',
    );
    expect(screen.queryByText('2 records inserted')).toBeNull();
    expect(screen.queryByTestId('csv-never-sent')).toBeNull();
    expect(screen.getByTestId('csv-cancel-button')).toBeDefined();
    expect(onRunningChange).toHaveBeenLastCalledWith(false);
  });

  it('says how many rows of the file a stop kept from being sent, beside those it let in', () => {
    // Read alone, the two imported were the whole file.
    csvState = executeStep({
      executionStatus: 'complete',
      executionResult: {
        insertedCount: 2,
        failedCount: 1,
        errors: ['REQUIRED_FIELD_MISSING: Name'],
        cancelled: true,
        notSent: 7,
      },
    });
    render(<CsvUploadWizard onBack={vi.fn()} />);

    expect(screen.getByTestId('csv-never-sent').textContent).toBe('7 rows of the file never sent');
  });

  it('says an import its own file stopped was stopped, and why, where it read as cancelled by the person', () => {
    const why = 'The file of the run could not take the line of a call of Account (ENOSPC).';
    csvState = executeStep({
      executionStatus: 'complete',
      executionResult: {
        insertedCount: 2,
        failedCount: 1,
        errors: [why, 'REQUIRED_FIELD_MISSING'],
        cancelled: true,
        stoppedFor: [why],
      },
    });
    render(<CsvUploadWizard onBack={vi.fn()} />);

    expect(screen.queryByTestId('csv-cancelled')).toBeNull();
    expect(screen.queryByText(/Cancelled/)).toBeNull();
    expect(screen.getByTestId('csv-stopped').textContent).toBe(
      'Stopped: 2 records imported before the stop stay in the org',
    );
    const said = screen.getByTestId('csv-stopped-why').textContent;
    // Its file cut short, the results name no run to take back from here.
    expect(said).toContain(
      'The last records it wrote may be missing from that file. If History on the Seed page lists this import, delete its records there with “Sweep first” ticked: the sweep counts what it finds of those records, and what it does not delete, you delete by hand. Then import the file again.',
    );
    expect(said).toContain(why);
    // Said once, apart from what refused the rows.
    expect(screen.getAllByText(new RegExp('ENOSPC'))).toHaveLength(1);
    expect(screen.getByText('REQUIRED_FIELD_MISSING')).toBeDefined();
  });

  it('still reads an import that ran to its end as inserted', () => {
    csvState = executeStep({
      executionStatus: 'complete',
      executionResult: { insertedCount: 3, failedCount: 0, errors: [] },
    });
    render(<CsvUploadWizard onBack={vi.fn()} />);

    expect(screen.getByText('3 records inserted')).toBeDefined();
    expect(screen.queryByTestId('csv-cancelled')).toBeNull();
    expect(screen.queryByTestId('csv-notes')).toBeNull();
  });

  it('says what a limit of the target’s automation cost the import under its counts, apart from its errors', () => {
    csvState = executeStep({
      executionStatus: 'complete',
      executionResult: {
        insertedCount: 600,
        failedCount: 0,
        errors: [],
        limitCost: {
          automation: 'Ledger_Trigger',
          limit: 'Too many SOQL queries',
          from: 200,
          size: 50,
          extraCalls: 19,
          refusedAlone: 0,
          notTried: 0,
          allowed: 500,
        },
      },
    });
    render(<CsvUploadWizard onBack={vi.fn()} />);

    expect(screen.getByText('600 records inserted')).toBeDefined();
    const note = screen.getByTestId('csv-notes');
    expect(note.textContent).toContain('sent them again 50 at a time');
    expect(note.className).not.toContain('status-error');
  });
});
