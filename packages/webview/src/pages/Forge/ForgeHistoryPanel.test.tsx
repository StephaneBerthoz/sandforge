import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { format } from 'date-fns';
import type {
  BaseMessage,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeRemovalPlan,
  ForgeUndoResult,
  SalesforceOrg,
} from '@sandforge/shared';
import { callNote } from '@sandforge/shared';
import '../../i18n';

const mockPostMessage = vi.fn();

/** Stable identity so useSendMessage's useCallback does not re-fire. */
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { ForgeHistoryPanel } from './ForgeHistoryPanel';
import { wholeOrgSampleResult } from './testing/wholeOrg';
import { useOrgStore } from '../../stores/useOrgStore';
import { developerOrg } from '../Checkpoint/testing/checkpointFixtures';
import { useForgeStore } from '../../stores/useForgeStore';
import { confirmFromTheKeyboard, keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';

/**
 * The re-use affordance over the runs the extension persisted.
 *
 * History was write-only: the last 20 runs were stored with the config that
 * produced them and no screen could replay one. Each entry here refills the
 * Forge form — it does not launch a clone, because Forge runs discover ->
 * plan -> execute and the user confirms the plan before anything is written.
 *
 * Entries are whole `ForgeExecutionResult` values: an entry the extension
 * writes carries a full graph, an id-remap table and per-object errors, and
 * a three-field stub would not catch a component reading a field that a real
 * reply shapes differently.
 */

const GRAPH: ForgeGraph = {
  nodes: [
    {
      objectApiName: 'Account',
      recordCount: 120,
      fieldCount: 68,
      status: 'done',
      progress: 100,
      included: true,
      piiFields: ['Phone'],
      anonymizeFields: ['Phone'],
      level: 0,
      successCount: 120,
      failureCount: 0,
      errors: [],
      createableFieldCount: 54,
      estimatedSizeMB: 0.4,
      estimatedApiCalls: 2,
      batchStrategy: 'auto',
    },
    {
      objectApiName: 'Contact',
      recordCount: 310,
      fieldCount: 74,
      status: 'done',
      progress: 100,
      included: true,
      piiFields: ['Email'],
      anonymizeFields: ['Email'],
      level: 1,
      successCount: 305,
      failureCount: 5,
      errors: ['REQUIRED_FIELD_MISSING: LastName'],
      createableFieldCount: 61,
      estimatedSizeMB: 1.1,
      estimatedApiCalls: 4,
      batchStrategy: 'bulk',
    },
  ],
  edges: [
    {
      sourceObject: 'Account',
      targetObject: 'Contact',
      relationshipName: 'Contacts',
      type: 'lookup',
    },
  ],
  totalRecords: 430,
  estimatedSizeMB: 1.5,
  estimatedDurationSeconds: 88,
  truncated: false,
};

const RECORD_RUN: ForgeExecutionResult = {
  forgeId: 'forge-record',
  status: 'partial',
  graph: GRAPH,
  duration: 96_413,
  timestamp: '2026-03-01T09:24:00.000Z',
  idRemapCount: 425,
  idRemapTable: { '0011t00000AbCdEAAV': '0015g00000ZzXyWAAV' },
  errors: [
    {
      objectApiName: 'Contact',
      stage: 'insert',
      failedCount: 5,
      attemptedCount: 310,
      samples: [
        {
          recordSummary: 'FirstName=Ada LastName= Email=ada@example.com',
          messages: ['REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]'],
        },
      ],
    },
  ],
  config: {
    inputMode: 'record',
    recordId: '0011t00000AbCdEAAV',
    depth: 'custom',
    customDepth: 4,
    anonymizePII: true,
    skipEmpty: true,
    expandOrphanParents: true,
    maxRecordsPerObject: 100,
    batchSize: 'auto',
  },
};

const SOQL_RUN: ForgeExecutionResult = {
  forgeId: 'forge-soql',
  status: 'success',
  graph: GRAPH,
  duration: 41_002,
  timestamp: '2026-02-14T17:02:00.000Z',
  idRemapCount: 120,
  idRemapTable: {},
  errors: [],
  config: {
    inputMode: 'soql',
    soqlQuery: 'SELECT Id, Name FROM Account',
    depth: 'direct',
    anonymizePII: false,
    skipEmpty: false,
    expandOrphanParents: false,
    maxRecordsPerObject: 200,
    batchSize: 'auto',
  },
};

/** Written before configs were persisted — inspectable, not repeatable. */
const LEGACY_RUN: ForgeExecutionResult = {
  forgeId: 'forge-legacy',
  status: 'failure',
  graph: GRAPH,
  duration: 12_000,
  timestamp: '2025-11-30T08:00:00.000Z',
  idRemapCount: 0,
};

describe('ForgeHistoryPanel', () => {
  it('stays out of the form when there is no run and nothing went wrong', () => {
    const { container } = render(
      <ForgeHistoryPanel entries={[]} error={null} onReuseConfig={vi.fn()} />,
    );

    expect(container.firstChild).toBeNull();
  });

  it('says so when the history could not be loaded', () => {
    render(<ForgeHistoryPanel entries={[]} error="bridge timed out" onReuseConfig={vi.fn()} />);

    expect(screen.getByTestId('forge-history-error').textContent).toBe(
      'Run history could not be loaded.',
    );
  });

  it('lists one row per run, with what it was run from', () => {
    render(
      <ForgeHistoryPanel
        entries={[RECORD_RUN, SOQL_RUN, LEGACY_RUN]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    expect(screen.getByTestId('forge-history-entry-forge-record').textContent).toContain(
      '0011t00000AbCdEAAV',
    );
    expect(screen.getByTestId('forge-history-entry-forge-record').textContent).toContain(
      'Custom depth',
    );
    expect(screen.getByTestId('forge-history-entry-forge-soql').textContent).toContain(
      'SELECT Id, Name FROM Account',
    );
    expect(screen.getByTestId('forge-history-entry-forge-record').textContent).toMatch(
      /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/,
    );
    expect(screen.getByTestId('forge-history-entry-forge-legacy')).toBeDefined();
  });

  it('hands the stored configuration back when a run is re-used', () => {
    const onReuseConfig = vi.fn();
    render(
      <ForgeHistoryPanel
        entries={[RECORD_RUN, SOQL_RUN]}
        error={null}
        onReuseConfig={onReuseConfig}
      />,
    );

    fireEvent.click(screen.getByTestId('forge-history-rerun-forge-soql'));

    expect(onReuseConfig).toHaveBeenCalledTimes(1);
    // The whole stored config, not the fields the panel happens to display.
    expect(onReuseConfig).toHaveBeenCalledWith(SOQL_RUN.config);
  });

  // A clone of the whole org starts from no tab and walks no depth: named
  // by what it cloned, its line said nothing at all.
  it('names a clone of the whole org by what it cloned, and its depth ALL', () => {
    const wholeOrg: ForgeExecutionResult = {
      ...RECORD_RUN,
      forgeId: 'forge-all',
      config: {
        inputMode: 'org',
        depth: 'all',
        anonymizePII: true,
        skipEmpty: false,
        batchSize: 'auto',
      },
    };
    render(<ForgeHistoryPanel entries={[wholeOrg]} error={null} onReuseConfig={vi.fn()} />);

    expect(screen.getByTestId('forge-history-entry-forge-all').textContent).toContain(
      'Whole org · ALL',
    );
  });

  it('says which sample of the whole org a run copied', () => {
    const sampled: ForgeExecutionResult = {
      ...RECORD_RUN,
      forgeId: 'forge-sample',
      config: {
        inputMode: 'org',
        depth: 'all',
        anonymizePII: true,
        skipEmpty: false,
        batchSize: 'auto',
        sample: {},
      },
      sample: wholeOrgSampleResult({ share: 0.67, seed: 2 }),
    };
    render(<ForgeHistoryPanel entries={[sampled]} error={null} onReuseConfig={vi.fn()} />);

    expect(screen.getByTestId('forge-history-sample-forge-sample').textContent).toBe(
      'Sample: 67 % of the roots, seed 2, spread over the org',
    );
    expect(screen.queryByTestId('forge-history-sample-roots-forge-sample')).toBeNull();
  });

  it('says a sample drawn the oldest first, how its roots were chosen, and that a window of the last days follows the day', () => {
    const sampled: ForgeExecutionResult = {
      ...RECORD_RUN,
      forgeId: 'forge-oldest',
      config: {
        inputMode: 'org',
        depth: 'all',
        anonymizePII: true,
        skipEmpty: false,
        batchSize: 'auto',
        sample: { draw: 'oldest' },
      },
      sample: wholeOrgSampleResult({
        share: 0.5,
        draw: 'oldest',
        roots: {
          window: { field: 'LastModifiedDate', lastDays: 30, from: '2026-10-15T10:00:00Z' },
          whereObjects: ['Account'],
          strataFields: ['Lead.Status'],
        },
      }),
    };
    render(<ForgeHistoryPanel entries={[sampled]} error={null} onReuseConfig={vi.fn()} />);

    expect(screen.getByTestId('forge-history-sample-forge-oldest').textContent).toBe(
      'Sample: 50 % of the roots, seed 1, the oldest first',
    );
    expect(screen.getByTestId('forge-history-sample-roots-forge-oldest').textContent).toBe(
      'Roots: roots last modified in the last 30 days, from Oct 15, 2026, 10:00 AM UTC; the roots of Account filtered; stratified by Lead.Status — run again, the window follows the day',
    );
  });

  it('says how many records a clone from a query chose, of which object, and how many of them are in the target', () => {
    const fromQuery: ForgeExecutionResult = {
      ...RECORD_RUN,
      forgeId: 'forge-roots',
      config: {
        inputMode: 'soql',
        soqlQuery: "SELECT Id FROM Account WHERE Industry = 'Energy'",
        queryScope: 'records',
        maxRoots: 200,
        depth: 'full',
        anonymizePII: false,
        skipEmpty: false,
        batchSize: 'auto',
      },
      roots: {
        objectApiName: 'Account',
        from: 'query',
        cap: 200,
        asked: 37,
        read: 37,
        gone: [],
        written: 35,
        linked: 1,
        failed: [{ id: '001000000000038AAA', reason: 'REQUIRED_FIELD_MISSING' }],
        sha256: 'a'.repeat(64),
        readAt: '2026-11-14T14:02:00.000Z',
      },
    };
    render(<ForgeHistoryPanel entries={[fromQuery]} error={null} onReuseConfig={vi.fn()} />);

    expect(screen.getByTestId('forge-history-roots-forge-roots').textContent).toBe(
      '37 Account records its query chose, 36 of them in the target',
    );
  });

  it('confirms the refill instead of leaving the button silent', () => {
    render(<ForgeHistoryPanel entries={[RECORD_RUN]} error={null} onReuseConfig={vi.fn()} />);

    expect(screen.queryByTestId('forge-history-reused')).toBeNull();
    fireEvent.click(screen.getByTestId('forge-history-rerun-forge-record'));

    const confirmation = screen.getByTestId('forge-history-reused');
    expect(confirmation.getAttribute('role')).toBe('status');
    expect(confirmation.textContent).toMatch(/^Form refilled from the run of \d{4}-\d{2}-\d{2}/);
  });

  it('cannot re-use a run recorded before configurations were kept', () => {
    const onReuseConfig = vi.fn();
    render(<ForgeHistoryPanel entries={[LEGACY_RUN]} error={null} onReuseConfig={onReuseConfig} />);

    const button = screen.getByTestId('forge-history-rerun-forge-legacy') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toBe(
      'Recorded before run configurations were kept — nothing to refill.',
    );

    fireEvent.click(button);
    expect(onReuseConfig).not.toHaveBeenCalled();
  });

  it('shows each run its own outcome', () => {
    render(
      <ForgeHistoryPanel
        entries={[RECORD_RUN, SOQL_RUN, LEGACY_RUN]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    expect(screen.getByTestId('forge-history-entry-forge-record').textContent).toContain('Partial');
    expect(screen.getByTestId('forge-history-entry-forge-soql').textContent).toContain('Success');
    expect(screen.getByTestId('forge-history-entry-forge-legacy').textContent).toContain('Failed');
  });

  it('says its own journal stopped a run and what to do, and nothing of a run its org refused rows of', () => {
    const [refused] = RECORD_RUN.errors ?? [];
    const stopped: ForgeExecutionResult = {
      ...RECORD_RUN,
      forgeId: 'forge-full',
      errors: [
        {
          objectApiName: '',
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: '(the run stopped)',
              messages: [
                "The run's journal could not take a line (ENOSPC: no space left on device, " +
                  'write): the run stopped there, and sent no call after it.',
              ],
            },
          ],
        },
        refused,
      ],
    };
    render(
      <ForgeHistoryPanel entries={[stopped, RECORD_RUN]} error={null} onReuseConfig={vi.fn()} />,
    );

    expect(screen.getByTestId('forge-history-stopped-by-file-forge-full').textContent).toContain(
      'It stopped by itself: its journal on this machine took no more lines',
    );
    expect(screen.queryByTestId('forge-history-stopped-by-file-forge-record')).toBeNull();
  });

  it('reads a run a cancel stopped as cancelled, not as the partial status it was stored with', () => {
    render(
      <ForgeHistoryPanel
        entries={[{ ...RECORD_RUN, cancelled: true }]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    const entry = screen.getByTestId('forge-history-entry-forge-record');
    expect(entry.textContent).toContain('Cancelled');
    expect(entry.textContent).not.toContain('Partial');
  });

  it('lists a run whose stored time is not a date, and says it is unknown', () => {
    // Formatting it threw "Invalid time value", and the history did not render.
    render(
      <ForgeHistoryPanel
        entries={[{ ...SOQL_RUN, timestamp: 'not a date' }, RECORD_RUN]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    const entry = screen.getByTestId('forge-history-entry-forge-soql');
    expect(entry.textContent).toContain('unknown');
    expect(entry.textContent).toContain('Success');
    expect(screen.getByTestId('forge-history-entry-forge-record')).toBeDefined();
  });
});

/** A fake record id: the object's prefix, then a counter. */
const rid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const sid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}SRC`;

/** The sandbox the removable run wrote to, as the org store knows it. */
const DEV = { id: 'org-dev', alias: 'DEV-SANDBOX', username: 'dev@example.com' } as SalesforceOrg;

/** A run that created an account and two contacts, and linked an account the org held. */
const REMOVABLE_RUN: ForgeExecutionResult = {
  ...SOQL_RUN,
  forgeId: 'forge-removable',
  createdCount: 3,
  linkedExistingCount: 1,
  idRemapTable: {
    [sid('001', 1)]: rid('001', 1),
    [sid('001', 2)]: rid('001', 9),
    [sid('003', 1)]: rid('003', 1),
    [sid('003', 2)]: rid('003', 2),
  },
  idRemapExisting: [sid('001', 2)],
  idRemapCreated: [
    { objectApiName: 'Account', sourceIds: [sid('001', 1)] },
    { objectApiName: 'Contact', sourceIds: [sid('003', 1), sid('003', 2)] },
  ],
  targetOrgId: DEV.id,
};

/** What the extension answers once a contact was removed and the rest kept. */
const PARTIAL_ANSWER: ForgeUndoResult = {
  forgeId: 'forge-removable',
  status: 'partial',
  includeChanged: false,
  finishedAt: '2026-09-23T10:00:00.000Z',
  objects: [
    {
      objectApiName: 'Contact',
      planned: 2,
      deleted: 1,
      alreadyGone: 0,
      keptChanged: 1,
      keptDependents: 0,
      refused: 0,
      heldBy: [],
      unchecked: [],
      reasons: [],
    },
    {
      objectApiName: 'Account',
      planned: 1,
      deleted: 0,
      alreadyGone: 0,
      keptChanged: 0,
      keptDependents: 1,
      refused: 0,
      heldBy: ['Contact'],
      unchecked: [],
      reasons: [],
    },
  ],
};

/** The last message of `type` the panel sent through the bridge. */
function sent(type: string): (BaseMessage & { payload: Record<string, unknown> }) | undefined {
  return mockPostMessage.mock.calls
    .map(
      (call) =>
        (call[0] as { payload: BaseMessage & { payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === type)
    .pop();
}

/** Answer the panel's `forge:undo`, correlated to it as the handler does. */
function answerRemoval(type: string, payload: unknown): void {
  const request = sent('forge:undo');
  if (!request) throw new Error("no 'forge:undo' was sent");
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `resp-${type}`,
          type,
          timestamp: Date.now(),
          correlationId: request.id,
          payload,
        },
      }),
    );
  });
}

/** Open the confirmation of the removable run and type the org's name into it. */
function confirmRemoval(options: { includeChanged?: boolean; sweep?: true } = {}): void {
  fireEvent.click(screen.getByTestId('forge-history-remove-forge-removable'));
  if (options.sweep) fireEvent.click(screen.getByTestId('forge-removal-sweep-toggle'));
  if (options.includeChanged) {
    fireEvent.click(screen.getByTestId('forge-removal-include-changed'));
  }
  fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
  fireEvent.click(screen.getByTestId('danger-confirm-btn'));
}

describe('ForgeHistoryPanel — removing the records a run created', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useOrgStore.setState({ orgs: [DEV] });
  });

  it('offers the removal for a run that created records', () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);

    expect(screen.getByTestId('forge-history-remove-forge-removable').textContent).toBe(
      'Delete the records this run created',
    );
  });

  it('names the org and the records per object, children first, and keeps the linked ones', () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);

    fireEvent.click(screen.getByTestId('forge-history-remove-forge-removable'));

    const dialog = screen.getByRole('dialog');
    expect(screen.getByTestId('danger-title').textContent).toBe(
      "Delete this run's records from DEV-SANDBOX",
    );
    // What goes and what stays, before anything else; the rules under Details.
    const said = dialog.textContent ?? '';
    const goes = said.indexOf(
      'Deletes from DEV-SANDBOX the records below; they go to its recycle bin.',
    );
    const stays = said.indexOf(
      'Stays in DEV-SANDBOX: what someone changed since the run or added records to, unless ' +
        'you include it below, and what a record that stays depends on.',
    );
    expect(goes).toBeGreaterThan(-1);
    expect(stays).toBeGreaterThan(goes);
    expect(said.indexOf('Contact: 2 records')).toBeGreaterThan(goes);
    expect(said.indexOf('Contact: 2 records')).toBeLessThan(stays);
    const more = screen.getByTestId('danger-more') as HTMLDetailsElement;
    expect(more.open).toBe(false);
    expect(said.replace(more.textContent ?? '', '')).not.toContain("the target's automation, and");
    expect(more.textContent).toContain(
      'Records the run linked to, which DEV-SANDBOX already held, are kept, and so is a record that records staying in DEV-SANDBOX depend on.',
    );
    expect(more.textContent).toContain(
      'A record changed since the run ended, or by someone else while it was still writing, or one that records added since depend on, is kept unless you include it below.' +
        "What was changed as the run wrote, or within 10 s of being created once it had ended, by a user who changed nearly all it wrote, or nearly all of one object as it wrote it, is read as the target's automation, and is deleted, the result naming that user." +
        'To keep one of those records, change any field of it in DEV-SANDBOX before this removal: a record changed since the run stays, whoever changed it.' +
        'What the run wrote under a record that is kept is deleted all the same, such as the lines of an order in Draft someone changed; ' +
        'the lines of an activated order stay with it.',
    );
    // Of a run removed a part at a time, the one thing its removal takes of another part.
    expect(more.textContent).toContain(
      'Of a run stopped and taken up, what its other part wrote under an order or a contract of this one that is no longer a draft is deleted with it, unless someone changed it since.',
    );
    expect(
      within(screen.getByTestId('forge-removal-plan'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Contact: 2 records', 'Account: 1 record']);
    expect(screen.getByTestId('forge-removal-linked').textContent).toBe('1 linked record is kept.');
    // Nothing leaves before the org's name is typed.
    expect(sent('forge:undo')).toBeUndefined();
  });

  it('does not count as kept the contact the platform wrote with a person account the run created', () => {
    // The platform deletes it with its account: said to be kept, it was not.
    const withAPerson: ForgeExecutionResult = {
      ...REMOVABLE_RUN,
      idRemapTable: { ...REMOVABLE_RUN.idRemapTable, [sid('003', 3)]: rid('003', 3) },
      idRemapExisting: [sid('001', 2), sid('003', 3)],
      idRemapWithTheirRecord: [sid('003', 3)],
    };
    render(<ForgeHistoryPanel entries={[withAPerson]} error={null} onReuseConfig={vi.fn()} />);

    fireEvent.click(screen.getByTestId('forge-history-remove-forge-removable'));

    expect(screen.getByTestId('forge-removal-linked').textContent).toBe('1 linked record is kept.');
  });

  it('sends the run, never its records, once the org name is typed', () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);

    confirmRemoval();

    expect(sent('forge:undo')?.payload).toEqual({
      forgeId: 'forge-removable',
      includeChanged: false,
    });
  });

  it('stops the removal from under its run, naming the request the extension runs it under', () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);
    confirmRemoval();
    const request = sent('forge:undo');

    expect(screen.getByTestId('forge-history-removing').textContent).toBe(
      'Deleting the records this run created…',
    );
    fireEvent.click(screen.getByTestId('forge-history-removing-stop'));

    expect(sent('execution:abort')?.payload).toEqual({ operationId: request?.id });
    expect(screen.getByTestId('forge-history-removing').textContent).toContain('Stopping');
  });

  it('hands the keyboard to the line of the removal while it runs, then to its report', async () => {
    // Its button stops answering as it starts, and the focus fell to the page.
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);
    pressFromTheKeyboard(screen.getByTestId('forge-history-remove-forge-removable'));
    await confirmFromTheKeyboard(DEV.alias);

    expect(keyboardOn()).toBe('forge-history-removing');

    answerLast('forge:undo', 'forge:undo:error', { message: 'The org did not answer.' });
    expect(keyboardOn()).toBe('forge-history-remove-error');
  });

  it('sends a sweep with the removal once it is ticked, and none unticked', () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);

    fireEvent.click(screen.getByTestId('forge-history-remove-forge-removable'));
    fireEvent.click(screen.getByTestId('forge-removal-sweep-toggle'));
    expect(sent('forge:undo-sweep:request')?.payload).toEqual({ forgeId: 'forge-removable' });
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sent('forge:undo')?.payload).toEqual({
      forgeId: 'forge-removable',
      includeChanged: false,
      sweep: true,
    });
  });

  /** Answer the last `requestType` the panel sent, correlated as the handler does. */
  function answerLast(requestType: string, type: string, payload: unknown): void {
    const request = sent(requestType);
    if (!request) throw new Error(`no '${requestType}' was sent`);
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: `resp-${type}`,
            type,
            timestamp: Date.now(),
            correlationId: request.id,
            payload,
          },
        }),
      );
    });
  }

  it('sends what is ticked under the sweep’s list, and says so on its button', () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);
    fireEvent.click(screen.getByTestId('forge-history-remove-forge-removable'));
    fireEvent.click(screen.getByTestId('forge-removal-sweep-toggle'));
    answerLast('forge:undo-sweep:request', 'forge:undo-sweep:response', {
      forgeId: 'forge-removable',
      listing: {
        looked: ['Account', 'Task'],
        found: [
          {
            objectApiName: 'Task',
            count: 2,
            names: [],
            classes: { made: 1, madeOver: 0, late: 1, untied: 0 },
          },
        ],
        unread: [],
        handWork: [],
        late: [{ objectApiName: 'Task', count: 1 }],
        untied: { objects: [] },
      },
    });

    fireEvent.click(screen.getByTestId('forge-sweep-late-tick'));
    expect(screen.getByTestId('danger-confirm-btn').textContent).toMatch(
      /^Delete \d+ records? and those of the sweep$/,
    );
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sent('forge:undo')?.payload).toEqual({
      forgeId: 'forge-removable',
      includeChanged: false,
      sweep: true,
      sweepLate: true,
    });
  });

  it('says under the run what its removal noted beside its counts', async () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);
    confirmRemoval();
    answerRemoval('forge:undo:response', {
      result: {
        forgeId: 'forge-removable',
        status: 'success',
        includeChanged: false,
        finishedAt: '2026-09-02T08:00:00.000Z',
        objects: [],
        notices: [callNote('lookedFor', { count: 1, org: DEV.alias })],
      },
      operationId: 'req',
    });
    expect((await screen.findByTestId('forge-history-removal-notes')).textContent).toContain(
      '1 insert or upsert call was under way when the run stopped',
    );
  });

  it('proposes the sweep under a removal that left records for what the automation made', () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);
    confirmRemoval();
    answerRemoval('forge:undo:response', {
      result: {
        forgeId: 'forge-removable',
        status: 'partial',
        includeChanged: false,
        finishedAt: '2026-09-02T08:00:00.000Z',
        objects: [
          {
            objectApiName: 'Account',
            planned: 1,
            deleted: 0,
            alreadyGone: 0,
            keptChanged: 0,
            keptDependents: 1,
            refused: 0,
            heldBy: ['Task'],
            heldByAutomation: 1,
            automationHolders: ['Task'],
            unchecked: [],
            reasons: [],
          },
        ],
      },
      operationId: 'req',
    });

    expect(screen.getByTestId('forge-removal-held-by-automation').textContent).toContain('Task');
    fireEvent.click(screen.getByTestId('forge-removal-take-back-made'));

    expect((screen.getByTestId('forge-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
    expect(sent('forge:undo-sweep:request')?.payload).toEqual({ forgeId: 'forge-removable' });
  });

  it('opens the sweep’s list on what a call of the run may have written, once its records are gone too', () => {
    const { rerender } = render(
      <ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />,
    );
    confirmRemoval();
    answerRemoval('forge:undo:response', {
      result: {
        forgeId: 'forge-removable',
        status: 'success',
        includeChanged: false,
        finishedAt: '2026-09-02T08:00:00.000Z',
        objects: [],
        mayHaveBeenWritten: 2,
      },
      operationId: 'req',
    });
    // Its writes dated, as the target dates them: without, no sweep lists for it.
    expect(screen.queryByTestId('forge-removal-list-calls')).toBeNull();
    const writtenBetween = {
      first: '2026-09-01T08:00:00.000Z',
      last: '2026-09-01T08:01:00.000Z',
    };
    rerender(
      <ForgeHistoryPanel
        entries={[{ ...REMOVABLE_RUN, writtenBetween }]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('forge-removal-list-calls'));

    expect((screen.getByTestId('forge-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
    expect(sent('forge:undo-sweep:request')?.payload).toEqual({ forgeId: 'forge-removable' });
  });

  it('names what held an older run back, but proposes no sweep: its id map is not kept', () => {
    render(
      <ForgeHistoryPanel
        entries={[]}
        olderRuns={[OLDER_RUN]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId(`forge-history-remove-${OLDER_RUN.forgeId}`));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    answerRemoval('forge:undo:response', {
      result: {
        forgeId: OLDER_RUN.forgeId,
        status: 'partial',
        includeChanged: false,
        finishedAt: '2026-09-02T08:00:00.000Z',
        objects: [
          {
            objectApiName: 'Account',
            planned: 1,
            deleted: 0,
            alreadyGone: 0,
            keptChanged: 0,
            keptDependents: 1,
            refused: 0,
            heldBy: ['Task'],
            heldByAutomation: 1,
            automationHolders: ['Task'],
            unchecked: [],
            reasons: [],
          },
        ],
      },
      operationId: 'req',
    });

    expect(screen.getByTestId('forge-removal-held-by-automation')).toBeDefined();
    expect(screen.queryByTestId('forge-removal-take-back-made')).toBeNull();
  });

  it('mutes the removal once the box beside what it fires is ticked, and not before', () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);
    fireEvent.click(screen.getByTestId('forge-history-remove-forge-removable'));
    const read = sent('forge:undo-automation:request');
    if (!read) throw new Error("no 'forge:undo-automation:request' was sent");
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'resp-automation',
            type: 'forge:undo-automation:response',
            timestamp: Date.now(),
            correlationId: read.id,
            payload: {
              forgeId: 'forge-removable',
              automation: {
                objectsRead: ['Account'],
                objects: [
                  {
                    objectApiName: 'Account',
                    flows: [
                      {
                        apiName: 'Account_Goodbye',
                        label: 'Account goodbye',
                        timing: 'beforeSave',
                        startsOn: 'delete',
                        condition: 'read',
                        permissions: [{ name: 'Skip_Flows', bypass: true, held: false }],
                      },
                    ],
                    triggers: [],
                  },
                ],
                bypassGrants: [
                  {
                    permission: 'Skip_Flows',
                    permissionSets: [{ name: 'Skip_Automation', label: 'Skip', grants: 1 }],
                  },
                ],
                unread: [],
                conditionsNotRead: 0,
                conditionsBound: 25,
                requests: 3,
              },
              drafted: [],
            },
          },
        }),
      );
    });
    fireEvent.click(screen.getByTestId('forge-removal-automation-mute-toggle'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sent('forge:undo')?.payload).toEqual({
      forgeId: 'forge-removable',
      includeChanged: false,
      muteAutomation: true,
    });
  });

  it('offers the sweep alone for a run whose records went, and says what it took', () => {
    const removed: ForgeExecutionResult = {
      ...REMOVABLE_RUN,
      writtenBetween: { first: '2026-09-01T07:59:00.000Z', last: '2026-09-01T08:00:00.000Z' },
      undo: {
        removedAt: '2026-09-02T08:00:00.000Z',
        deleted: 3,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      },
      removalLeft: [],
      sweep: { sweptAt: '2026-09-02T08:01:00.000Z', deleted: 4, keptChanged: 0, refused: 0 },
    };
    render(<ForgeHistoryPanel entries={[removed]} error={null} onReuseConfig={vi.fn()} />);

    expect(screen.queryByTestId('forge-history-remove-forge-removable')).toBeNull();
    expect(screen.getByTestId('forge-sweep-mark').textContent).toContain('4 deleted');
    fireEvent.click(screen.getByTestId('forge-history-sweep-forge-removable'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sent('forge:undo')?.payload).toEqual({
      forgeId: 'forge-removable',
      includeChanged: false,
      sweep: true,
    });
  });

  describe('of a run that created nothing and only lost the answer of its calls', () => {
    /** Two contacts sent, no answer: the target may hold them, under ids no one knows. */
    const LOST: ForgeExecutionResult = {
      ...REMOVABLE_RUN,
      status: 'failure',
      idRemapCount: 0,
      createdCount: 0,
      linkedExistingCount: 0,
      idRemapTable: {},
      idRemapExisting: [],
      idRemapCreated: [],
      mayHaveBeenWritten: [{ objectApiName: 'Contact', sourceIds: [sid('003', 1), sid('003', 2)] }],
    };
    const SWEPT = { sweptAt: '2026-09-02T08:01:00.000Z', deleted: 0, keptChanged: 0, refused: 0 };
    const offered = () => screen.getByTestId('forge-history-unanswered-forge-removable');

    it('offers to look for its records, the sweep ticked, and says how many got no answer', () => {
      render(<ForgeHistoryPanel entries={[LOST]} error={null} onReuseConfig={vi.fn()} />);

      expect(screen.queryByTestId('forge-history-remove-forge-removable')).toBeNull();
      expect(offered().textContent).toBe(
        'Look for the records it got no answer for, and delete them',
      );
      fireEvent.click(offered());

      expect(screen.getByRole('dialog').textContent).toContain(
        'This run got no answer for 2 records it sent. Those recognized in DEV-SANDBOX are deleted, ' +
          'and so is what the sweep below lists to delete; they go to its recycle bin.',
      );
      expect(sent('forge:undo-sweep:request')?.payload).toEqual({ forgeId: 'forge-removable' });
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sent('forge:undo')?.payload).toEqual({
        forgeId: 'forge-removable',
        includeChanged: false,
        sweep: true,
      });
    });

    it('is held without the sweep, which looks for them', () => {
      render(<ForgeHistoryPanel entries={[LOST]} error={null} onReuseConfig={vi.fn()} />);
      fireEvent.click(offered());
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('forge-removal-sweep-toggle'));

      expect(screen.getByTestId('danger-confirm-btn').hasAttribute('disabled')).toBe(true);
      expect(screen.getByRole('dialog').textContent).toContain(
        'Tick “Sweep first” below: it looks for the records this run got no answer for.',
      );
    });

    it('says what of them it could not tell, and opens the sweep’s list on them', () => {
      render(<ForgeHistoryPanel entries={[LOST]} error={null} onReuseConfig={vi.fn()} />);
      fireEvent.click(offered());
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      answerRemoval('forge:undo:response', {
        result: {
          forgeId: 'forge-removable',
          status: 'success',
          includeChanged: false,
          finishedAt: '2026-09-02T08:01:00.000Z',
          objects: [],
          mayHaveBeenWritten: 2,
          sweep: {
            status: 'success',
            objects: [],
            unread: [],
            handWork: [{ objectApiName: 'Contact', count: 2, ofCalls: 2 }],
          },
        },
        operationId: 'forge-undo-1',
      });

      expect(screen.getByTestId('forge-removal-unreachable').textContent).toContain('2 records');
      const asked = mockPostMessage.mock.calls.length;
      fireEvent.click(screen.getByTestId('forge-removal-list-calls'));
      expect(mockPostMessage.mock.calls.length).toBeGreaterThan(asked);
      expect(sent('forge:undo-sweep:request')?.payload).toEqual({ forgeId: 'forge-removable' });
    });

    it('stays offered once swept, for the ticks of its list, and not once its rows are settled', () => {
      const { rerender } = render(
        <ForgeHistoryPanel
          entries={[{ ...LOST, sweep: SWEPT }]}
          error={null}
          onReuseConfig={vi.fn()}
        />,
      );
      expect(offered()).toBeDefined();
      expect(screen.getByTestId('forge-sweep-mark')).toBeDefined();

      rerender(
        <ForgeHistoryPanel
          entries={[{ ...LOST, mayHaveBeenWritten: [] }]}
          error={null}
          onReuseConfig={vi.fn()}
        />,
      );
      expect(screen.queryByTestId('forge-history-unanswered-forge-removable')).toBeNull();
    });
  });

  it('offers again a run whose records all went, its last removal keeping the duplicate record sets made of them, and reads them again once the records changed since are included', () => {
    // Live, the removal took every record of the run and kept the set the
    // target's Contact rule made of its contacts, as changed since the run;
    // the panel offered the sweep alone, and the set stayed, empty.
    const setKept: ForgeExecutionResult = {
      ...REMOVABLE_RUN,
      runUserId: rid('005', 7),
      writtenBetween: { first: '2026-09-01T07:59:00.000Z', last: '2026-09-01T08:00:00.000Z' },
      undo: {
        removedAt: '2026-09-02T08:00:00.000Z',
        deleted: 3,
        alreadyGone: 0,
        kept: 1,
        refused: 0,
      },
      removalLeft: [],
    };
    render(<ForgeHistoryPanel entries={[setKept]} error={null} onReuseConfig={vi.fn()} />);

    expect(screen.queryByTestId('forge-history-sweep-forge-removable')).toBeNull();
    expect(screen.getByTestId('forge-history-remove-sets-forge-removable').textContent).toBe(
      "Delete what is left of this run's records",
    );
    fireEvent.click(screen.getByTestId('forge-history-remove-sets-forge-removable'));
    expect(screen.getByRole('dialog').textContent).toContain(
      'None of the records this run created is left in DEV-SANDBOX. What the last removal kept ' +
        "are the duplicate record sets DEV-SANDBOX's duplicate rules made of them, which no list " +
        'names: with the records changed since included below, this removal reads them ' +
        'again and deletes them.',
    );
    // Held, the org's name typed, until the records changed since are included.
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    expect(screen.getByTestId('danger-confirm-btn').hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByTestId('forge-removal-include-changed'));
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sent('forge:undo')?.payload).toEqual({
      forgeId: 'forge-removable',
      includeChanged: true,
    });
  });

  it('offers the sweep alone, as before, for a run whose last removal took all it set out to', () => {
    render(
      <ForgeHistoryPanel
        entries={[
          {
            ...REMOVABLE_RUN,
            runUserId: rid('005', 7),
            writtenBetween: {
              first: '2026-09-01T07:59:00.000Z',
              last: '2026-09-01T08:00:00.000Z',
            },
            undo: {
              removedAt: '2026-09-02T08:00:00.000Z',
              deleted: 4,
              alreadyGone: 0,
              kept: 0,
              refused: 0,
            },
            removalLeft: [],
          },
        ]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('forge-history-remove-sets-forge-removable')).toBeNull();
    expect(screen.getByTestId('forge-history-sweep-forge-removable')).toBeDefined();
  });

  it('asks for the records changed since the run too when the box is ticked', () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);

    confirmRemoval({ includeChanged: true });

    expect(sent('forge:undo')?.payload).toEqual({
      forgeId: 'forge-removable',
      includeChanged: true,
    });
  });

  it('shows what the removal did per object, and reads the history again', () => {
    const onHistoryChanged = vi.fn();
    render(
      <ForgeHistoryPanel
        entries={[REMOVABLE_RUN]}
        error={null}
        onReuseConfig={vi.fn()}
        onHistoryChanged={onHistoryChanged}
      />,
    );
    confirmRemoval();

    answerRemoval('forge:undo:response', { result: PARTIAL_ANSWER, operationId: 'forge-undo-7' });

    const result = screen.getByTestId('forge-removal-result');
    expect(within(result).getByRole('heading').textContent).toBe(
      'Records this run created were deleted from DEV-SANDBOX; the others stay, as listed.',
    );
    expect(screen.getByTestId('forge-removal-result-Contact').textContent).toBe(
      'Contact: 1 deleted · 1 kept, changed since the run',
    );
    expect(screen.getByTestId('forge-removal-result-Account').textContent).toBe(
      'Account: 1 kept, records of Contact that stay depend on it',
    );
    expect(onHistoryChanged).toHaveBeenCalledTimes(1);
  });

  it("lists the org's reasons under the object it refused", () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);
    confirmRemoval();

    answerRemoval('forge:undo:response', {
      operationId: 'forge-undo-7',
      result: {
        ...PARTIAL_ANSWER,
        status: 'failure',
        objects: [
          {
            ...PARTIAL_ANSWER.objects[0],
            deleted: 0,
            keptChanged: 0,
            refused: 2,
            reasons: ['DELETE_FAILED: Your attempt to delete this record could not be completed.'],
          },
        ],
      },
    });

    const contact = screen.getByTestId('forge-removal-result-Contact');
    expect(contact.textContent).toContain('2 refused');
    expect(within(contact).getByRole('listitem').textContent).toBe(
      'DELETE_FAILED: Your attempt to delete this record could not be completed.',
    );
  });

  it('asks the removal again as it was, once a job the org would not let be read is said to have ended', () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);
    confirmRemoval({ includeChanged: true });
    const asked = sent('forge:undo')?.payload;
    answerRemoval('forge:undo:error', {
      message: 'Bulk API job 750000000000001AAA could not be read back. Nothing was deleted.',
      code: 'JOB_UNDERWAY',
      retryable: false,
      unreadJobs: ['750000000000001AAA'],
    });
    mockPostMessage.mockClear();

    fireEvent.click(screen.getByTestId('unread-jobs-ended'));

    expect(sent('forge:undo')?.payload).toEqual({
      ...(asked as object),
      includeChanged: true,
      acceptUnreadJobs: ['750000000000001AAA'],
    });
    expect(screen.queryByTestId('unread-jobs')).toBeNull();
  });

  it('says beside that button that what the job wrote stays, and has it looked for once the sweep is ticked', () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);
    const refused = (): void =>
      answerRemoval('forge:undo:error', {
        message: 'Bulk API job 750000000000001AAA could not be read back. Nothing was deleted.',
        code: 'JOB_UNDERWAY',
        retryable: false,
        unreadJobs: ['750000000000001AAA'],
        jobsUnread: [{ jobId: '750000000000001AAA', objectApiName: 'Contact', rows: 2 }],
      });
    confirmRemoval();
    refused();
    expect(screen.getByTestId('unread-jobs-left').textContent).toContain(
      'What such a job wrote stays in DEV-SANDBOX',
    );
    expect(screen.getByTestId('forge-history-remove-error').textContent).not.toContain(
      'deletes everything the job wrote',
    );

    // The way out that sentence names: the removal again, its sweep ticked.
    mockPostMessage.mockClear();
    confirmRemoval({ sweep: true });
    refused();
    expect(screen.getByTestId('unread-jobs-left').textContent).toContain(
      'the sweep ticked with it looks for what such a job wrote',
    );
    mockPostMessage.mockClear();
    fireEvent.click(screen.getByTestId('unread-jobs-ended'));

    expect(sent('forge:undo')?.payload).toMatchObject({
      sweep: true,
      acceptUnreadJobs: ['750000000000001AAA'],
    });
  });

  it('shows a refusal of the whole removal under the run', () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);
    confirmRemoval();

    answerRemoval('forge:undo:error', {
      message: 'Operation blocked by Production Guard: delete is not allowed on production org',
      code: 'GUARD_BLOCKED',
      retryable: false,
    });

    // Said by its code in the interface language, the guard's reason after it.
    const refusal = screen.getByTestId('forge-history-remove-error').textContent;
    expect(refusal).toContain(
      'Production Guard refused this operation, and nothing was changed in the org.',
    );
    expect(refusal).toContain('delete is not allowed on production org');
  });

  it('does not offer it again once a removal took all its records: says when', () => {
    render(
      <ForgeHistoryPanel
        entries={[
          {
            ...REMOVABLE_RUN,
            undo: {
              removedAt: '2026-09-23T10:00:00.000Z',
              deleted: 2,
              alreadyGone: 1,
              kept: 0,
              refused: 0,
            },
          },
        ]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('forge-history-remove-forge-removable')).toBeNull();
    expect(screen.getByTestId('forge-removal-mark').textContent).toMatch(
      /^Records deleted on \d{4}-\d{2}-\d{2} \d{2}:\d{2}: 2 deleted · 1 already gone$/,
    );
  });

  describe('once a removal left records in the org', () => {
    /** The first removal deleted a contact, and kept the other, changed since, and its account. */
    const PARTLY_REMOVED: ForgeExecutionResult = {
      ...REMOVABLE_RUN,
      undo: {
        removedAt: '2026-09-23T10:00:00.000Z',
        deleted: 1,
        alreadyGone: 0,
        kept: 2,
        refused: 0,
      },
      removalLeft: [rid('003', 1), rid('001', 1)],
    };

    it('says what that removal did, and offers to remove what it left', () => {
      render(<ForgeHistoryPanel entries={[PARTLY_REMOVED]} error={null} onReuseConfig={vi.fn()} />);

      expect(screen.getByTestId('forge-removal-mark').textContent).toMatch(
        /^Records deleted on \d{4}-\d{2}-\d{2} \d{2}:\d{2}: 1 deleted · 2 kept$/,
      );
      expect(screen.getByTestId('forge-history-remove-forge-removable').textContent).toBe(
        "Delete what is left of this run's records",
      );
    });

    it('names only what is left in its confirmation, and which removal left it', () => {
      render(<ForgeHistoryPanel entries={[PARTLY_REMOVED]} error={null} onReuseConfig={vi.fn()} />);

      fireEvent.click(screen.getByTestId('forge-history-remove-forge-removable'));

      expect(screen.getByTestId('forge-removal-left-by').textContent).toMatch(
        /^The removal of \d{4}-\d{2}-\d{2} \d{2}:\d{2} left these records:$/,
      );
      expect(
        within(screen.getByTestId('forge-removal-plan'))
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['Contact: 1 record', 'Account: 1 record']);
    });

    it('sends the run, with or without the records changed since', () => {
      render(<ForgeHistoryPanel entries={[PARTLY_REMOVED]} error={null} onReuseConfig={vi.fn()} />);

      confirmRemoval({ includeChanged: true });

      expect(sent('forge:undo')?.payload).toEqual({
        forgeId: 'forge-removable',
        includeChanged: true,
      });
    });

    it('says, of the answer, that it picked up where that removal left off', () => {
      render(<ForgeHistoryPanel entries={[PARTLY_REMOVED]} error={null} onReuseConfig={vi.fn()} />);
      confirmRemoval({ includeChanged: true });

      answerRemoval('forge:undo:response', {
        operationId: 'forge-undo-8',
        result: {
          ...PARTIAL_ANSWER,
          status: 'success',
          includeChanged: true,
          leftBy: '2026-09-23T10:00:00.000Z',
          objects: [
            { ...PARTIAL_ANSWER.objects[0], planned: 1, deleted: 1, keptChanged: 0 },
            { ...PARTIAL_ANSWER.objects[1], deleted: 1, keptDependents: 0, heldBy: [] },
          ],
        },
      });

      expect(screen.getByTestId('forge-removal-result-left-by').textContent).toMatch(
        /^Picked up where the removal of \d{4}-\d{2}-\d{2} \d{2}:\d{2} left off\.$/,
      );
    });
  });

  it('offers what a cancelled removal did not reach, and says what it took', () => {
    render(
      <ForgeHistoryPanel
        entries={[
          {
            ...REMOVABLE_RUN,
            undo: {
              removedAt: '2026-09-30T09:10:00.000Z',
              deleted: 2,
              alreadyGone: 0,
              kept: 0,
              refused: 0,
              notReached: 1,
            },
            removalLeft: [rid('001', 1)],
          },
        ]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    expect(screen.getByTestId('forge-removal-mark').textContent).toMatch(
      /^Records deleted on \d{4}-\d{2}-\d{2} \d{2}:\d{2}: 2 deleted · 1 not reached before the cancel$/,
    );
    fireEvent.click(screen.getByTestId('forge-history-remove-forge-removable'));
    expect(
      within(screen.getByTestId('forge-removal-plan'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Account: 1 record']);
  });

  it('says when records were removed is unknown when the stored time is not a date', () => {
    render(
      <ForgeHistoryPanel
        entries={[
          {
            ...REMOVABLE_RUN,
            undo: { removedAt: 'not a date', deleted: 2, alreadyGone: 0, kept: 1, refused: 0 },
          },
        ]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    expect(screen.getByTestId('forge-removal-mark').textContent).toBe(
      'Records deleted on unknown: 2 deleted · 1 kept',
    );
  });

  it('says why a run recorded before runs kept what they created offers none', () => {
    render(<ForgeHistoryPanel entries={[RECORD_RUN]} error={null} onReuseConfig={vi.fn()} />);

    expect(screen.queryByTestId('forge-history-remove-forge-record')).toBeNull();
    const unrecorded =
      screen.getByTestId('forge-history-remove-unrecorded-forge-record').textContent ?? '';
    expect(unrecorded).toContain(
      'Recorded before runs kept what they created: its records cannot be deleted from here.',
    );
    // Said with what still takes them back: it named none.
    expect(unrecorded).toContain('Checkpoints → Rewind…');
    expect(unrecorded).toContain('DataOps → Emptying → Empty objects');
    expect(unrecorded).toContain('not this run');
  });

  it('says why a run whose org is no longer registered offers none', () => {
    useOrgStore.setState({ orgs: [] });
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);

    expect(screen.queryByTestId('forge-history-remove-forge-removable')).toBeNull();
    expect(screen.getByTestId('forge-history-remove-org-gone-forge-removable')).toBeDefined();
  });

  it('offers nothing, and says nothing, for a run that created no record', () => {
    render(
      <ForgeHistoryPanel
        entries={[{ ...REMOVABLE_RUN, idRemapCreated: [], createdCount: 0 }]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    const entry = screen.getByTestId('forge-history-entry-forge-removable');
    expect(within(entry).queryByRole('button', { name: /Remove/ })).toBeNull();
    expect(screen.queryByTestId('forge-history-remove-unrecorded-forge-removable')).toBeNull();
  });

  it('says under a run that created nothing what the run it took up still holds, and where that goes', () => {
    const resumed: ForgeExecutionResult = {
      ...REMOVABLE_RUN,
      forgeId: 'forge-resumed',
      idRemapCreated: [],
      createdCount: 0,
      retryOf: 'forge-removable',
      resumed: true,
    };
    const { rerender } = render(
      <ForgeHistoryPanel entries={[resumed, REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />,
    );

    expect(screen.getByTestId('forge-history-other-parts-forge-resumed').textContent).toBe(
      'This run went in parts, one taking up or retrying another: the others still hold 3 records ' +
        'in DEV-SANDBOX. Delete them from the part that wrote them, on its own line in the history.',
    );
    // The run that holds them offers its own removal.
    expect(screen.queryByTestId('forge-history-other-parts-forge-removable')).toBeNull();
    expect(screen.getByTestId('forge-history-remove-forge-removable')).toBeDefined();

    // Once that run is removed, nothing of either is left to say.
    const removed: ForgeExecutionResult = {
      ...REMOVABLE_RUN,
      undo: {
        removedAt: '2026-10-01T09:00:00.000Z',
        deleted: 3,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      },
    };
    rerender(
      <ForgeHistoryPanel entries={[resumed, removed]} error={null} onReuseConfig={vi.fn()} />,
    );
    expect(screen.queryByTestId('forge-history-other-parts-forge-resumed')).toBeNull();
  });

  describe('a run that took a checkpoint first', () => {
    beforeEach(() => {
      useOrgStore.setState({ orgs: [developerOrg({ id: DEV.id, alias: DEV.alias })] });
    });

    const TOOK_ONE: ForgeExecutionResult = {
      ...REMOVABLE_RUN,
      checkpoint: {
        state: 'taken',
        checkpointId: 'ck-20260214-170000-a1b2',
        name: 'Before Forge run 2026-02-14 17:00 UTC',
        takenAt: '2026-02-14T17:00:00.000Z',
        expiresAt: '2026-02-21T17:00:00.000Z',
        objects: ['Account', 'Contact'],
        records: 38,
        bytes: 2_100_000,
        requests: 66,
        added: [],
        notHeld: [],
      },
    };

    it('names it on its line, with the way to a rewind, under the removal', () => {
      render(<ForgeHistoryPanel entries={[TOOK_ONE]} error={null} onReuseConfig={vi.fn()} />);

      const line = screen.getByTestId(`forge-history-checkpoint-${TOOK_ONE.forgeId}`);
      expect(line.textContent).toContain('“Before Forge run 2026-02-14 17:00 UTC”');
      expect(
        screen.getByTestId(`forge-history-checkpoint-${TOOK_ONE.forgeId}-action`).textContent,
      ).toBe('Rewind to before this run…');
      const removal = screen.getByTestId(`forge-history-remove-${TOOK_ONE.forgeId}`);
      expect(removal.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // On a line: what the rewind does beside the removal is the result's to say.
      expect(
        screen.queryByTestId(`forge-history-checkpoint-${TOOK_ONE.forgeId}-beside`),
      ).toBeNull();
    });

    it('says a removal that kept records leaves them to the rewind', () => {
      render(
        <ForgeHistoryPanel
          entries={[
            {
              ...TOOK_ONE,
              undo: {
                removedAt: '2026-02-15T13:00:00.000Z',
                deleted: 1,
                alreadyGone: 0,
                kept: 2,
                refused: 0,
              },
            },
          ]}
          error={null}
          onReuseConfig={vi.fn()}
        />,
      );
      expect(
        screen.getByTestId(`forge-history-checkpoint-${TOOK_ONE.forgeId}-after-removal`)
          .textContent,
      ).toBe('What the removal kept, a rewind to this checkpoint deletes or sets back.');
    });

    it('says one that wrote nothing deleted it', () => {
      render(
        <ForgeHistoryPanel
          entries={[
            { ...REMOVABLE_RUN, checkpoint: { state: 'deleted', deleted: 'nothingWritten' } },
          ]}
          error={null}
          onReuseConfig={vi.fn()}
        />,
      );
      expect(
        screen.getByTestId(`forge-history-checkpoint-${REMOVABLE_RUN.forgeId}-deleted`).textContent,
      ).toBe('The checkpoint taken before the run was deleted: the run wrote nothing.');
    });

    it('marks it rewound whole by a rewind to that checkpoint, its reads begun before the take', async () => {
      render(<ForgeHistoryPanel entries={[TOOK_ONE]} error={null} onReuseConfig={vi.fn()} />);
      const request = sent('checkpoint:rewinds');
      if (!request) throw new Error("no 'checkpoint:rewinds' was sent");
      const ended = Date.parse(TOOK_ONE.timestamp);
      const rewound = new Date(ended + 3_600_000).toISOString();
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'resp-rewinds',
              type: 'checkpoint:rewinds:response',
              timestamp: Date.now(),
              correlationId: request.id,
              payload: {
                rewinds: [
                  {
                    kind: 'rewind',
                    rewindId: 'rw-20260215-100000-aaaa',
                    checkpointId: 'ck-20260214-170000-a1b2',
                    checkpointName: 'Before Forge run 2026-02-14 17:00 UTC',
                    organizationId: '00D000000000001AAA',
                    mode: 'picked',
                    objects: ['Account', 'Contact'],
                    // Taken as the run began: its dates alone read it as running then.
                    readFrom: new Date(ended - 60_000).toISOString(),
                    takenAt: new Date(ended - 30_000).toISOString(),
                    startedAt: rewound,
                    endedAt: rewound,
                    status: 'success',
                    totals: { deleted: 3, restored: 0, undeleted: 0, recreated: 0 },
                    orgIds: [DEV.id],
                  },
                ],
                notices: [
                  {
                    code: 'actNotes.ledgerLinesUnread',
                    params: { count: 2, org: 'UAT' },
                    message: 'left',
                  },
                ],
              },
            },
          }),
        );
      });
      // What of them does not read: a run one of those undid has no mark.
      expect((await screen.findByTestId('forge-history-rewinds')).textContent).toContain('2 lines');
      expect(
        screen.getByTestId(`forge-history-rewound-${TOOK_ONE.forgeId}`).getAttribute('data-kind'),
      ).toBe('rewound');
    });
  });

  describe('a run whose removal found its records gone, a rewind having deleted them', () => {
    /** The run of 14 February at 17:02; its removal at 13:00 the next day found them all gone. */
    const REMOVED: ForgeExecutionResult = {
      ...REMOVABLE_RUN,
      undo: {
        removedAt: '2026-02-15T13:00:00.000Z',
        deleted: 0,
        alreadyGone: 3,
        kept: 0,
        refused: 0,
      },
      removalLeft: [],
    };
    /** The ledger: a checkpoint taken the morning of the run, rewound at 10:00 the next day, undone at `undoneAt`. */
    function ledger(undoneAt: string): void {
      const request = sent('checkpoint:rewinds');
      if (!request) throw new Error("no 'checkpoint:rewinds' was sent");
      const rewindId = 'rw-20260215-100000-aaaa';
      const checkpointId = 'ck-20260214-080000-aaaa';
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'resp-rewinds',
              type: 'checkpoint:rewinds:response',
              timestamp: Date.now(),
              correlationId: request.id,
              payload: {
                rewinds: [
                  {
                    kind: 'rewind',
                    rewindId,
                    checkpointId,
                    checkpointName: 'Sprint start',
                    organizationId: '00D000000000001AAA',
                    mode: 'everything',
                    objects: ['Account', 'Contact'],
                    readFrom: '2026-02-14T08:00:00.000Z',
                    takenAt: '2026-02-14T08:05:00.000Z',
                    startedAt: '2026-02-15T10:00:00.000Z',
                    endedAt: '2026-02-15T10:10:00.000Z',
                    status: 'success',
                    totals: { deleted: 3, restored: 0, undeleted: 0, recreated: 0 },
                    orgIds: [DEV.id],
                  },
                  {
                    kind: 'undo',
                    rewindId,
                    checkpointId,
                    organizationId: '00D000000000001AAA',
                    status: 'success',
                    undoneAt,
                    orgIds: [DEV.id],
                  },
                ],
              },
            },
          }),
        );
      });
    }

    it('says the undo brought them back after its removal, and removes every record it created again', () => {
      render(<ForgeHistoryPanel entries={[REMOVED]} error={null} onReuseConfig={vi.fn()} />);
      ledger('2026-02-15T14:00:00.000Z');

      expect(screen.getByTestId('forge-history-rewound-forge-removable').textContent).toContain(
        'Its records came back with the undo of',
      );
      expect(screen.queryByTestId('forge-history-remove-forge-removable')).toBeNull();
      fireEvent.click(screen.getByTestId('forge-history-remove-again-forge-removable'));

      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByTestId('forge-removal-again-note').textContent).toContain(
        'Every record this run created is read again',
      );
      expect(within(dialog).getByTestId('forge-removal-plan-Contact').textContent).toBe(
        'Contact: 2 records',
      );
      expect(within(dialog).getByTestId('forge-removal-plan-Account').textContent).toBe(
        'Account: 1 record',
      );
      expect(within(dialog).queryByTestId('forge-removal-left-by')).toBeNull();
      expect(sent('forge:undo-automation:request')?.payload).toEqual({
        forgeId: 'forge-removable',
        again: true,
      });
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sent('forge:undo')?.payload).toEqual({
        forgeId: 'forge-removable',
        includeChanged: false,
        again: true,
      });
    });

    it('offers nothing again when no undo came after the removal', () => {
      // Undone at noon, the records were back: the removal at 13:00 deleted them.
      const deleted = { ...REMOVED, undo: { ...REMOVED.undo!, deleted: 3, alreadyGone: 0 } };
      render(<ForgeHistoryPanel entries={[deleted]} error={null} onReuseConfig={vi.fn()} />);
      ledger('2026-02-15T12:00:00.000Z');

      expect(screen.getByTestId('forge-history-rewound-forge-removable').textContent).toContain(
        'undone on',
      );
      expect(screen.queryByTestId('forge-history-remove-again-forge-removable')).toBeNull();
      expect(screen.queryByTestId('forge-history-remove-forge-removable')).toBeNull();
    });
  });
});

/** The plan the extension kept of a run the history dropped: two contacts and their account. */
const OLDER_RUN: ForgeRemovalPlan = {
  forgeId: 'forge-older',
  targetOrgId: DEV.id,
  timestamp: '2026-08-01T09:00:00.000Z',
  duration: 12_000,
  status: 'success',
  objects: [
    { objectApiName: 'Contact', ids: [rid('003', 2), rid('003', 1)] },
    { objectApiName: 'Account', ids: [rid('001', 1)] },
  ],
  linked: 1,
};

describe('ForgeHistoryPanel — the values of a run that anonymized', () => {
  it('offers their verification under such a run alone', async () => {
    const anonymized: ForgeExecutionResult = {
      ...REMOVABLE_RUN,
      forgeId: 'forge-anonymized',
      config: { ...REMOVABLE_RUN.config!, anonymizePII: true },
    };
    render(
      <ForgeHistoryPanel
        entries={[anonymized, REMOVABLE_RUN]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    const line = screen.getByTestId('forge-history-entry-forge-anonymized');
    expect(await within(line).findByTestId('forge-results-masking-run')).toBeDefined();
    expect(screen.getAllByTestId('forge-results-masking-run')).toHaveLength(1);
  });
});

describe('ForgeHistoryPanel — older runs', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useOrgStore.setState({ orgs: [DEV] });
  });

  it('lists a run the history dropped whose records are still to remove, with how many and where', () => {
    render(
      <ForgeHistoryPanel
        entries={[REMOVABLE_RUN]}
        olderRuns={[OLDER_RUN]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    const older = screen.getByTestId('forge-history-older');
    expect(older.textContent).toContain('Older runs');
    const run = screen.getByTestId('forge-history-older-forge-older');
    expect(run.textContent).toContain('2026-08-01');
    expect(run.textContent).toContain('Success');
    expect(run.textContent).toContain('3 records to delete from DEV-SANDBOX');
    expect(within(run).getByRole('button', { name: 'Delete the records this run created' }));
  });

  it('offers a run with relations it filled left to empty alone, listed or dropped from the history', () => {
    const filled = { records: 2, relations: [{ id: rid('07k', 1), fields: ['Roles'] }] };
    render(
      <ForgeHistoryPanel
        entries={[
          {
            ...REMOVABLE_RUN,
            idRemapCreated: [],
            directRelations: { records: 2, given: 2, filled },
          },
        ]}
        olderRuns={[{ ...OLDER_RUN, objects: [], relationsFilled: filled }]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    expect(screen.getByTestId(`forge-history-remove-${REMOVABLE_RUN.forgeId}`).textContent).toBe(
      'Empty again what this run filled',
    );
    const older = screen.getByTestId('forge-history-older-forge-older');
    expect(older.textContent).toContain('2 relations to empty again in DEV-SANDBOX');
    expect(older.textContent).not.toContain('0 records');
    fireEvent.click(within(older).getByTestId('forge-history-remove-forge-older'));
    expect(screen.getByTestId('danger-confirm-btn').textContent).toBe('Empty 2 relations again');
  });

  it('offers no sweep for a run the history dropped: its id map is not kept', () => {
    render(
      <ForgeHistoryPanel
        entries={[]}
        olderRuns={[OLDER_RUN]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    // Nor names one where a job of it the org would not let be read holds its removal back.
    fireEvent.click(screen.getByTestId('forge-history-remove-forge-older'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    answerRemoval('forge:undo:error', {
      message: 'Bulk API job 750000000000001AAA could not be read back. Nothing was deleted.',
      code: 'JOB_UNDERWAY',
      retryable: false,
      unreadJobs: ['750000000000001AAA'],
    });
    expect(screen.getByTestId('unread-jobs-left').textContent).toContain(
      'no sweep is offered for this run',
    );

    fireEvent.click(screen.getByTestId('forge-history-remove-forge-older'));

    expect(screen.queryByTestId('forge-removal-sweep-toggle')).toBeNull();
  });

  it('confirms with the records the plan names and the linked ones it keeps, and sends the run alone', () => {
    render(
      <ForgeHistoryPanel
        entries={[]}
        olderRuns={[OLDER_RUN]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('forge-history-remove-forge-older'));
    expect(
      within(screen.getByTestId('forge-removal-plan'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Contact: 2 records', 'Account: 1 record']);
    expect(screen.getByTestId('forge-removal-linked').textContent).toBe('1 linked record is kept.');
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sent('forge:undo')?.payload).toEqual({ forgeId: 'forge-older', includeChanged: false });
  });

  it('says what a removal of an older run could not see, and offers what it left', () => {
    render(
      <ForgeHistoryPanel
        entries={[]}
        olderRuns={[
          {
            ...OLDER_RUN,
            undo: {
              removedAt: '2026-09-23T10:00:00.000Z',
              deleted: 2,
              alreadyGone: 0,
              kept: 0,
              refused: 0,
              notVisible: 1,
            },
            removalLeft: [rid('003', 2)],
          },
        ]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    expect(screen.getByTestId('forge-removal-mark').textContent).toContain(
      '1 not visible to this user (neither found nor in the recycle bin)',
    );
    expect(screen.getByTestId('forge-history-older-forge-older').textContent).toContain(
      '1 record to delete from DEV-SANDBOX',
    );
    expect(screen.getByTestId('forge-history-remove-forge-older').textContent).toBe(
      "Delete what is left of this run's records",
    );
  });

  it('lists no older run section when there is none', () => {
    render(<ForgeHistoryPanel entries={[REMOVABLE_RUN]} error={null} onReuseConfig={vi.fn()} />);

    expect(screen.queryByTestId('forge-history-older')).toBeNull();
  });

  it('marks a run a rewind took back, an older one among them, and none that ended before the checkpoint', () => {
    const later: ForgeExecutionResult = {
      ...REMOVABLE_RUN,
      forgeId: 'forge-later',
      timestamp: '2026-08-02T10:00:00.000Z',
    };
    render(
      <ForgeHistoryPanel
        entries={[later, REMOVABLE_RUN]}
        olderRuns={[OLDER_RUN]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );
    const request = sent('checkpoint:rewinds');
    if (!request) throw new Error("no 'checkpoint:rewinds' was sent");
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'resp-rewinds',
            type: 'checkpoint:rewinds:response',
            timestamp: Date.now(),
            correlationId: request.id,
            payload: {
              rewinds: [
                {
                  kind: 'rewind',
                  rewindId: 'rw-20260803-090000-aaaa',
                  checkpointId: 'ck-20260731-090000-aaaa',
                  checkpointName: 'Sprint start',
                  organizationId: '00D000000000001AAA',
                  mode: 'picked',
                  objects: ['Account'],
                  readFrom: '2026-07-31T09:00:00.000Z',
                  takenAt: '2026-07-31T09:02:00.000Z',
                  startedAt: '2026-08-03T09:00:00.000Z',
                  endedAt: '2026-08-03T09:04:00.000Z',
                  status: 'success',
                  totals: { deleted: 3, restored: 0, undeleted: 0, recreated: 0 },
                  orgIds: [DEV.id],
                },
                {
                  kind: 'undo',
                  rewindId: 'rw-20260803-090000-aaaa',
                  checkpointId: 'ck-20260731-090000-aaaa',
                  organizationId: '00D000000000001AAA',
                  status: 'success',
                  undoneAt: '2026-08-03T11:00:00.000Z',
                  orgIds: [DEV.id],
                },
              ],
            },
          },
        }),
      );
    });

    for (const forgeId of ['forge-later', 'forge-older']) {
      const mark = screen.getByTestId(`forge-history-rewound-${forgeId}`);
      expect(mark.textContent).toContain('to “Sprint start”');
      expect(mark.textContent).toContain('undone on');
      // The run's contacts: the checkpoint held accounts alone.
      expect(mark.textContent).toContain('Not rewound: Contact, outside the checkpoint');
    }
    // Run in February: the checkpoint of July holds what it created.
    expect(screen.queryByTestId('forge-history-rewound-forge-removable')).toBeNull();
  });
});

describe('ForgeHistoryPanel — a run whose ids are in its journal', () => {
  /** A run past the bound: its counts, and none of its ids. */
  const IN_JOURNAL: ForgeExecutionResult = {
    ...SOQL_RUN,
    forgeId: 'forge-journal',
    idRemapCount: 60_002,
    idRemapTable: {},
    idRemapExisting: [],
    idRemapCreated: [],
    idRemapByObject: [
      { objectApiName: 'Account', created: 10_000, linked: 2 },
      { objectApiName: 'Contact', created: 50_000, linked: 0 },
    ],
    createdCount: 60_000,
    linkedExistingCount: 2,
    remapInJournal: true,
    journalId: 'forge-run-1',
    journalPart: 0,
    targetOrgId: DEV.id,
  };

  beforeEach(() => {
    mockPostMessage.mockClear();
    useOrgStore.setState({ orgs: [DEV] });
  });

  it('offers its removal, and confirms it with the records it counts per object, children first', () => {
    render(<ForgeHistoryPanel entries={[IN_JOURNAL]} error={null} onReuseConfig={vi.fn()} />);

    fireEvent.click(screen.getByTestId('forge-history-remove-forge-journal'));

    expect(
      within(screen.getByTestId('forge-removal-plan'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Contact: 50,000 records', 'Account: 10,000 records']);
    expect(screen.getByTestId('forge-removal-linked').textContent).toBe(
      '2 linked records are kept.',
    );
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sent('forge:undo')?.payload).toEqual({
      forgeId: 'forge-journal',
      includeChanged: false,
    });
  });

  it('counts what a removal left once one did', () => {
    render(
      <ForgeHistoryPanel
        entries={[
          {
            ...IN_JOURNAL,
            undo: {
              removedAt: '2026-10-14T11:00:00.000Z',
              deleted: 59_997,
              alreadyGone: 0,
              kept: 0,
              refused: 3,
            },
            removalLeftByObject: [{ objectApiName: 'Contact', count: 3 }],
          },
        ]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('forge-history-remove-forge-journal'));

    expect(
      within(screen.getByTestId('forge-removal-plan'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Contact: 3 records']);
  });

  it('says its journal is gone, and offers no removal', () => {
    render(
      <ForgeHistoryPanel
        entries={[{ ...IN_JOURNAL, journalGone: true }]}
        olderRuns={[
          {
            ...OLDER_RUN,
            objects: [],
            inJournal: {
              journalId: 'forge-run-2',
              part: 0,
              left: [{ objectApiName: 'Contact', count: 7 }],
            },
            journalGone: true,
          },
        ]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('forge-history-remove-forge-journal')).toBeNull();
    const gone = screen.getByTestId('forge-history-journal-gone-forge-journal').textContent ?? '';
    expect(gone).toContain(
      "The ids of this run's records were kept in its journal, which is gone: they can no longer be deleted, verified, retried against or saved from here.",
    );
    expect(gone).toContain('Checkpoints → Rewind…');
    expect(gone).toContain('DataOps → Emptying → Empty objects');
    expect(screen.queryByTestId('forge-history-remove-forge-older')).toBeNull();
    expect(screen.getByTestId('forge-history-older-forge-older').textContent).toContain(
      '7 records to delete from DEV-SANDBOX',
    );
    expect(screen.getByTestId('forge-history-journal-gone-forge-older')).toBeTruthy();
  });

  it('lists an older run whose plan names its journal with what it counts', () => {
    render(
      <ForgeHistoryPanel
        entries={[]}
        olderRuns={[
          {
            ...OLDER_RUN,
            objects: [],
            inJournal: {
              journalId: 'forge-run-2',
              part: 0,
              left: [
                { objectApiName: 'Contact', count: 50_000 },
                { objectApiName: 'Account', count: 1 },
              ],
            },
          },
        ]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );

    expect(screen.getByTestId('forge-history-older-forge-older').textContent).toContain(
      '50,001 records to delete from DEV-SANDBOX',
    );
    fireEvent.click(screen.getByTestId('forge-history-remove-forge-older'));
    expect(
      within(screen.getByTestId('forge-removal-plan'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Contact: 50,000 records', 'Account: 1 record']);
  });
});

describe('ForgeHistoryPanel — taking a run up where it stopped', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useForgeStore.getState().reset();
  });

  /** A run of whole tables a cancel stopped, the extension says it can be taken up. */
  const STOPPED: ForgeExecutionResult = {
    ...SOQL_RUN,
    forgeId: 'forge-stopped',
    status: 'partial',
    cancelled: true,
    resumable: true,
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    journalId: 'forge-run-1',
  };

  it('takes it up on the execution screen, as the run was set up, by its id alone', () => {
    render(<ForgeHistoryPanel entries={[STOPPED]} error={null} onReuseConfig={vi.fn()} />);

    const button = screen.getByTestId('forge-history-resume-forge-stopped');
    expect(button.textContent).toBe('Resume');
    expect(button.getAttribute('title')).toBe(
      'Take this run up where it stopped: nothing it wrote is written again',
    );
    fireEvent.click(button);

    const request = sent('forge:resume-run');
    expect(request?.payload).toEqual({ forgeId: 'forge-stopped' });
    const forge = useForgeStore.getState();
    expect(forge.phase).toBe('execution');
    expect(forge.executionRequestId).toBe(request?.id);
    expect(forge.config).toMatchObject({
      soqlQuery: 'SELECT Id, Name FROM Account',
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
    });
    // A run from its first status: the graph's nodes back to idle.
    expect(forge.graph?.nodes.map((node) => node.status)).toEqual(['idle', 'idle']);
  });

  it('offers it only for a run the extension says can be taken up', () => {
    render(
      <ForgeHistoryPanel
        entries={[{ ...STOPPED, resumable: undefined }, SOQL_RUN]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('forge-history-resume-forge-stopped')).toBeNull();
    expect(screen.queryByTestId('forge-history-resume-forge-soql')).toBeNull();
  });

  it('says a run a closed window stopped was interrupted', () => {
    render(
      <ForgeHistoryPanel
        entries={[{ ...STOPPED, cancelled: undefined, interrupted: true }]}
        error={null}
        onReuseConfig={vi.fn()}
      />,
    );
    expect(
      within(screen.getByTestId('forge-history-entry-forge-stopped')).getByText('Interrupted'),
    ).toBeTruthy();
  });
});

describe('ForgeHistoryPanel — running the failures of a run again', () => {
  /** A partial run, its contacts refused, kept with what it wrote and what it was asked. */
  const PARTIAL: ForgeExecutionResult = {
    ...RECORD_RUN,
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    choices: { muteAutomation: true },
  };
  const show = (entries: ForgeExecutionResult[]): void =>
    void render(<ForgeHistoryPanel entries={entries} error={null} onReuseConfig={vi.fn()} />);
  const retry = (forgeId = 'forge-record'): HTMLElement | null =>
    screen.queryByTestId(`forge-history-retry-${forgeId}`);

  beforeEach(() => {
    mockPostMessage.mockClear();
    useForgeStore.getState().reset();
    useOrgStore
      .getState()
      .setOrgs([
        developerOrg({ id: 'src-org', alias: 'SRC' }),
        developerOrg({ id: 'tgt-org', alias: 'TGT' }),
      ]);
  });

  it('runs them between the orgs of the run, against what it wrote, muted as it was', () => {
    // The results alone offered it: left, or the window reloaded, the clone
    // run again wrote a second time every record the run had.
    show([PARTIAL]);

    expect(retry()?.textContent).toBe('Run the failures again');
    expect(screen.queryByTestId('forge-history-retry-hint-forge-record')).toBeNull();
    fireEvent.click(retry()!);

    const request = sent('forge:execute');
    expect(request?.payload).toMatchObject({
      retryOf: 'forge-record',
      config: { sourceOrgId: 'src-org', targetOrgId: 'tgt-org', depth: 'custom' },
      muteAutomation: true,
    });
    expect(useForgeStore.getState()).toMatchObject({
      phase: 'execution',
      executionRequestId: request?.id,
    });
  });

  it('offers to write the rest of a run that stopped before its end', () => {
    show([{ ...PARTIAL, interrupted: true, errors: [] }]);
    expect(retry()?.textContent).toBe('Write the rest');
  });

  // The retry goes with the run's own Anonymize box: said of every run, the
  // default methods were promised over names and emails it then copied.
  it.each([
    [
      true,
      'it copies no file, mutes no automation and replaces personal data by the default methods.',
    ],
    [
      false,
      'it copies no file and mutes no automation. It copies personal data as the source holds ' +
        'it, as the run did.',
    ],
  ])(
    'says what the retry of a run recorded without its choices does, anonymized: %s',
    (anonymizePII, does) => {
      const config = { ...PARTIAL.config!, anonymizePII };
      show([{ ...PARTIAL, config, choices: undefined }]);
      const hint = screen.getByTestId('forge-history-retry-hint-forge-record');
      expect(hint.textContent).toBe(
        'Recorded before runs kept the choices made beside their configuration: run again from ' +
          `here, ${does}`,
      );
      expect(retry()?.getAttribute('aria-describedby')).toBe(hint.id);
      fireEvent.click(retry()!);
      expect(sent('forge:execute')?.payload).toMatchObject({ config: { anonymizePII } });
    },
  );

  it('says why there is none while an org of the run is not registered', () => {
    useOrgStore.getState().setOrgs([developerOrg({ id: 'src-org', alias: 'SRC' })]);
    show([PARTIAL]);
    expect(retry()).toBeNull();
    expect(screen.getByTestId('forge-history-retry-hint-forge-record').textContent).toContain(
      'no longer registered',
    );
  });

  it('is not offered of a run that wrote it all, nor of one gone on with since', () => {
    const since: ForgeExecutionResult = {
      ...PARTIAL,
      forgeId: 'forge-since',
      retryOf: 'forge-record',
      timestamp: '2026-03-01T10:24:00.000Z',
    };
    show([since, PARTIAL, SOQL_RUN]);
    expect(retry()).toBeNull();
    expect(retry('forge-soql')).toBeNull();
    expect(retry('forge-since')).toBeTruthy();
  });

  /**
   * The ledger's answer: the run's org rewound since, to a checkpoint of that
   * morning or the one taken when told, that rewind undone when told so.
   */
  function rewound(
    undoneAt?: string,
    [readFrom, takenAt] = ['2026-03-01T08:00:00.000Z', '2026-03-01T08:05:00.000Z'],
  ): void {
    const request = sent('checkpoint:rewinds');
    if (!request) throw new Error("no 'checkpoint:rewinds' was sent");
    const of = {
      rewindId: 'rw-20260302-100000-aaaa',
      checkpointId: 'ck-20260301-080000-aaaa',
      organizationId: '00D000000000001AAA',
      status: 'success',
      orgIds: ['tgt-org'],
    };
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'resp-rewinds',
            type: 'checkpoint:rewinds:response',
            timestamp: Date.now(),
            correlationId: request.id,
            payload: {
              rewinds: [
                {
                  ...of,
                  kind: 'rewind',
                  checkpointName: 'Sprint start',
                  mode: 'everything',
                  objects: ['Account', 'Contact'],
                  readFrom,
                  takenAt,
                  startedAt: '2026-03-02T10:00:00.000Z',
                  endedAt: '2026-03-02T10:10:00.000Z',
                  totals: { deleted: 425, restored: 0, undeleted: 0, recreated: 0 },
                },
                ...(undoneAt ? [{ ...of, kind: 'undo', undoneAt }] : []),
              ],
            },
          },
        }),
      );
    });
  }

  it('is not of a run a rewind took back, what it wrote gone, until that rewind is undone', () => {
    const { unmount } = render(
      <ForgeHistoryPanel entries={[PARTIAL]} error={null} onReuseConfig={vi.fn()} />,
    );
    rewound();
    expect(screen.getByTestId('forge-history-rewound-forge-record')).toBeTruthy();
    expect(retry()).toBeNull();
    unmount();

    mockPostMessage.mockClear();
    show([PARTIAL]);
    rewound('2026-03-02T14:00:00.000Z');
    expect(retry()).toBeTruthy();
  });

  describe('gone on with since, by a run then taken back', () => {
    /** Its retry, an hour later, which left something too. */
    const SINCE: ForgeExecutionResult = {
      ...PARTIAL,
      forgeId: 'forge-since',
      retryOf: 'forge-record',
      timestamp: '2026-03-01T10:24:00.000Z',
    };
    const hint = (): string | undefined =>
      screen.queryByTestId('forge-history-retry-hint-forge-record')?.textContent ?? undefined;
    const DELETE_FIRST =
      `The run of ${format(new Date(SINCE.timestamp), 'yyyy-MM-dd HH:mm')} went on from this one, ` +
      'and records of this clone were deleted or rewound since: that run cannot be gone on with. ' +
      'Delete what is left of its records, from its line: the failures of this run can then be ' +
      'run again from here.';

    it('offers the retry of the first run once a rewind took the later one back, until it is undone', () => {
      // The first run named the later one, whose records were gone: neither
      // had a retry, and the configuration used again wrote it all twice.
      const between: [string, string] = ['2026-03-01T10:00:00.000Z', '2026-03-01T10:05:00.000Z'];
      const { unmount } = render(
        <ForgeHistoryPanel entries={[SINCE, PARTIAL]} error={null} onReuseConfig={vi.fn()} />,
      );
      expect(retry()).toBeNull();
      rewound(undefined, between);
      expect(retry('forge-since')).toBeNull();
      expect(hint()).toBeUndefined();
      fireEvent.click(retry()!);
      expect(sent('forge:execute')?.payload).toMatchObject({ retryOf: 'forge-record' });
      unmount();

      mockPostMessage.mockClear();
      show([SINCE, PARTIAL]);
      rewound('2026-03-02T14:00:00.000Z', between);
      expect(retry()).toBeNull();
      expect(retry('forge-since')).toBeTruthy();
    });

    it('says what of the later run to delete first, when a rewind or a deletion may have left some of it', () => {
      const undo = {
        removedAt: '2026-03-02T09:00:00.000Z',
        deleted: 3,
        alreadyGone: 0,
        kept: 1,
        refused: 0,
      };
      const { unmount } = render(
        <ForgeHistoryPanel
          entries={[{ ...SINCE, undo }, PARTIAL]}
          error={null}
          onReuseConfig={vi.fn()}
        />,
      );
      expect(retry()).toBeNull();
      expect(hint()).toBe(DELETE_FIRST);
      unmount();

      // A checkpoint taken from the results of the run as it ended, and the
      // retry asked at once: by their dates, both read as rewound in part.
      mockPostMessage.mockClear();
      const atOnce = { ...SINCE, timestamp: '2026-03-01T09:28:00.000Z' };
      const taken: [string, string] = ['2026-03-01T09:24:20.000Z', '2026-03-01T09:25:00.000Z'];
      const second = render(
        <ForgeHistoryPanel entries={[atOnce, PARTIAL]} error={null} onReuseConfig={vi.fn()} />,
      );
      rewound(undefined, taken);
      expect(retry()).toBeNull();
      expect(retry('forge-since')).toBeNull();
      expect(hint()).toContain('Delete what is left of its records');
      second.unmount();

      // What was left of it deleted, the first run is the one to go on from.
      mockPostMessage.mockClear();
      show([{ ...atOnce, undo: { ...undo, kept: 0, alreadyGone: 1 } }, PARTIAL]);
      rewound(undefined, taken);
      expect(retry()).toBeTruthy();
      expect(hint()).toBeUndefined();
    });
  });

  /*
   * The history keeps such a run without the relations between its objects:
   * its results offer to clone the whole org again, its line said nothing.
   */
  it('says why a clone of the whole org has no retry, and what to do instead', () => {
    const wholeOrg: ForgeExecutionResult = {
      ...PARTIAL,
      graph: { ...GRAPH, edges: [], withoutEdges: true },
      config: {
        inputMode: 'org',
        depth: 'all',
        anonymizePII: true,
        skipEmpty: true,
        batchSize: 'auto',
      },
    };
    const said = (): string | undefined =>
      screen.queryByTestId('forge-history-retry-hint-forge-record')?.textContent ?? undefined;
    const reuse = vi.fn();
    const { unmount } = render(
      <ForgeHistoryPanel entries={[wholeOrg]} error={null} onReuseConfig={reuse} />,
    );
    expect(retry()).toBeNull();
    expect(said()).toBe(
      'A clone of the whole org cannot be retried from here: the history keeps it without the ' +
        'relations between its objects, which order what a run writes. Delete the records it ' +
        'created, and those of the other runs of this clone, then choose Reuse configuration to clone ' +
        'the whole org again: beside them, the clone would write them a second time.',
    );
    fireEvent.click(screen.getByTestId('forge-history-rerun-forge-record'));
    expect(reuse).toHaveBeenCalledWith(wholeOrg.config);
    unmount();

    const undo = {
      removedAt: '2026-03-02T09:00:00.000Z',
      deleted: 4,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    };
    for (const nothingToSay of [
      { ...wholeOrg, errors: [], status: 'success' as const },
      { ...wholeOrg, resumable: true as const },
      { ...wholeOrg, undo },
    ]) {
      const shown = render(
        <ForgeHistoryPanel entries={[nothingToSay]} error={null} onReuseConfig={reuse} />,
      );
      expect(said()).toBeUndefined();
      shown.unmount();
    }
  });
});
