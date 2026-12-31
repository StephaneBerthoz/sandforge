import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import type {
  BaseMessage,
  ForgeExecutionResult,
  ForgeUndoResult,
  SalesforceOrg,
} from '@sandforge/shared';
import { callNote } from '@sandforge/shared';
import '../../i18n';

const mockPostMessage = vi.fn();
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { ForgeResultsRemoval } from './ForgeResultsRemoval';
import { useOrgStore } from '../../stores/useOrgStore';
import { useRunDeletionStore } from '../../stores/useRunDeletionStore';
import { REMOVAL_TIMEOUT_MS } from '../../hooks/writeRunTimeout';
import {
  confirmFromTheKeyboard,
  keyboardOn,
  keyboardWentOnTo,
  pressFromTheKeyboard,
} from '../../test/keyboardFocus';

/*
 * The removal of the run on screen, from its results: the removal and the
 * confirmation the history of runs offers, and what it did said in place.
 */

/** A fake record id: the object's prefix, then a counter. */
const rid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const sid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}SRC`;

/** The sandbox the run wrote to, as the org store knows it. */
const DEV = { id: 'org-dev', alias: 'DEV-SANDBOX', username: 'dev@example.com' } as SalesforceOrg;

/** The run on screen: an account and two contacts created, an account linked to. */
const RUN: ForgeExecutionResult = {
  forgeId: 'forge-on-screen',
  status: 'success',
  graph: { nodes: [], edges: [], totalRecords: 0, estimatedSizeMB: 0, estimatedDurationSeconds: 0 },
  duration: 1000,
  timestamp: '2026-10-01T08:00:00.000Z',
  idRemapCount: 4,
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
};

/** What the extension answers once a contact was removed and the rest kept. */
const PARTIAL_ANSWER: ForgeUndoResult = {
  forgeId: 'forge-on-screen',
  status: 'partial',
  includeChanged: false,
  finishedAt: '2026-10-01T09:00:00.000Z',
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

/** The run as the history holds it after that removal: what it left, and when. */
const RUN_AFTER: ForgeExecutionResult = {
  ...RUN,
  targetOrgId: DEV.id,
  undo: { removedAt: '2026-10-01T09:00:00.000Z', deleted: 1, alreadyGone: 0, kept: 2, refused: 0 },
  removalLeft: [rid('003', 1), rid('001', 1)],
};

/** Every message of `type` the component sent through the bridge. */
function sentAll(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
  return mockPostMessage.mock.calls
    .map(
      (call) =>
        (call[0] as { payload: BaseMessage & { payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === type);
}

/** Answer the last `requestType` message on `type`, correlated as the handler does. */
function answer(requestType: string, type: string, payload: unknown): void {
  const request = sentAll(requestType).pop();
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

/** Open the confirmation and type the org's name into it. */
function confirmRemoval(options: { includeChanged?: boolean; sweep?: true } = {}): void {
  fireEvent.click(screen.getByTestId('forge-results-remove'));
  if (options.sweep) fireEvent.click(screen.getByTestId('forge-removal-sweep-toggle'));
  if (options.includeChanged) fireEvent.click(screen.getByTestId('forge-removal-include-changed'));
  fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
  fireEvent.click(screen.getByTestId('danger-confirm-btn'));
}

describe('ForgeResultsRemoval', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useOrgStore.setState({ orgs: [DEV] });
  });

  it('offers the removal of the records the run created', () => {
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);

    expect(screen.getByTestId('forge-results-remove').textContent).toBe(
      'Delete the records this run created',
    );
  });

  it('confirms it as the history does: the org named and typed, the records per object, the linked ones kept', () => {
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);

    fireEvent.click(screen.getByTestId('forge-results-remove'));

    expect(screen.getByTestId('danger-title').textContent).toBe(
      "Delete this run's records from DEV-SANDBOX",
    );
    expect(
      within(screen.getByTestId('forge-removal-plan'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Contact: 2 records', 'Account: 1 record']);
    expect(screen.getByTestId('forge-removal-linked').textContent).toBe('1 linked record is kept.');
    expect(sentAll('forge:undo')).toEqual([]);
  });

  it('lists in the confirmation what the target runs as the records go, read for the run on screen', () => {
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);

    fireEvent.click(screen.getByTestId('forge-results-remove'));
    expect(sentAll('forge:undo-automation:request').map((message) => message.payload)).toEqual([
      { forgeId: 'forge-on-screen' },
    ]);
    answer('forge:undo-automation:request', 'forge:undo-automation:response', {
      forgeId: 'forge-on-screen',
      automation: {
        objectsRead: ['Contact', 'Account'],
        objects: [
          {
            objectApiName: 'Account',
            flows: [],
            triggers: [{ name: 'AccountCleanup', events: ['afterDelete'] }],
          },
        ],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 5,
      },
      drafted: [],
    });

    expect(screen.getByTestId('forge-removal-automation-delete-Account').textContent).toBe(
      'Account: Apex trigger: AccountCleanup · after delete',
    );
    expect(sentAll('forge:undo')).toEqual([]);
  });

  describe('the box that mutes what the removal fires', () => {
    /** What the target runs as the account goes: a flow a set of it silences, and a trigger. */
    function readMutable(): void {
      answer('forge:undo-automation:request', 'forge:undo-automation:response', {
        forgeId: 'forge-on-screen',
        automation: {
          objectsRead: ['Contact', 'Account'],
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
              triggers: [{ name: 'AccountCleanup', events: ['afterDelete'] }],
            },
          ],
          bypassGrants: [
            {
              permission: 'Skip_Flows',
              permissionSets: [{ name: 'Skip_Automation', label: 'Skip automation', grants: 1 }],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 25,
          requests: 5,
        },
        drafted: [],
      });
    }

    it('is offered unticked once the read finds what a set silences, and the removal goes unmuted then', () => {
      render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
      fireEvent.click(screen.getByTestId('forge-results-remove'));
      expect(screen.queryByTestId('forge-removal-automation-mute')).toBeNull();
      readMutable();

      expect(screen.getByTestId('forge-removal-automation-mute-silenced-Account').textContent).toBe(
        'Account: Flow: Account goodbye · bypass Skip_Flows',
      );
      expect(
        screen.getByTestId('forge-removal-automation-mute-still-runs-Account').textContent,
      ).toBe('Account: Apex trigger: AccountCleanup · nothing in it tests a bypass');
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sentAll('forge:undo').map((message) => message.payload)).toEqual([
        { forgeId: 'forge-on-screen', includeChanged: false },
      ]);
    });

    it('mutes the removal once ticked', () => {
      render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
      fireEvent.click(screen.getByTestId('forge-results-remove'));
      readMutable();
      fireEvent.click(screen.getByTestId('forge-removal-automation-mute-toggle'));
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sentAll('forge:undo').map((message) => message.payload)).toEqual([
        { forgeId: 'forge-on-screen', includeChanged: false, muteAutomation: true },
      ]);
    });

    it('is not offered when nothing the removal fires has a bypass a set holds', () => {
      render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
      fireEvent.click(screen.getByTestId('forge-results-remove'));
      answer('forge:undo-automation:request', 'forge:undo-automation:response', {
        forgeId: 'forge-on-screen',
        automation: {
          objectsRead: ['Contact', 'Account'],
          objects: [
            {
              objectApiName: 'Account',
              flows: [],
              triggers: [{ name: 'AccountCleanup', events: ['afterDelete'] }],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 25,
          requests: 5,
        },
        drafted: [],
      });

      expect(screen.getByTestId('forge-removal-automation-delete-Account')).toBeDefined();
      expect(screen.queryByTestId('forge-removal-automation-mute')).toBeNull();
    });

    it('says a mute the org refused in the interface language, nothing removed', () => {
      render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
      confirmRemoval();
      answer('forge:undo', 'forge:undo:error', {
        message:
          "The target's automation cannot be muted: the user the run writes as cannot assign permission sets (neither Assign Permission Sets nor Manage Users). Nothing was assigned.",
        code: 'MUTE_NO_RIGHT',
        retryable: false,
      });

      expect(screen.getByTestId('forge-results-remove-error').textContent).toContain(
        "The target's automation can't be muted: the user the run writes as can't assign permission sets (that takes Assign Permission Sets or Manage Users), or the org wouldn't say. Nothing was assigned and nothing written.",
      );
    });

    it('says what the removal muted under what it did', () => {
      render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
      confirmRemoval();
      answer('forge:undo', 'forge:undo:response', {
        operationId: 'op-1',
        result: {
          forgeId: 'forge-on-screen',
          status: 'success',
          includeChanged: false,
          objects: [],
          mutedAutomation: {
            state: 'muted',
            assigned: ['Skip_Automation'],
            held: [],
            permissions: ['Skip_Flows'],
            silenced: [
              {
                objectApiName: 'Account',
                kind: 'flow',
                name: 'Account goodbye',
                permission: 'Skip_Flows',
              },
            ],
            stillRan: [
              {
                objectApiName: 'Account',
                kind: 'trigger',
                name: 'AccountCleanup',
                why: 'noBypass',
              },
            ],
            released: true,
          },
        },
      });

      expect(screen.getByTestId('forge-removal-result-muted-said').textContent).toBe(
        'Skip_Automation was assigned to the user the run wrote as in DEV-SANDBOX, for the run alone.',
      );
      expect(screen.getByTestId('forge-removal-result-muted-still-ran-Account').textContent).toBe(
        'Account: Apex trigger: AccountCleanup · nothing in it tests a bypass',
      );
    });
  });

  it('sends the run, never its records, once the org name is typed', () => {
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);

    confirmRemoval({ includeChanged: true });

    expect(sentAll('forge:undo').map((message) => message.payload)).toEqual([
      { forgeId: 'forge-on-screen', includeChanged: true },
    ]);
    expect(screen.getByTestId('forge-results-removing').textContent).toBe(
      'Deleting the records this run created…',
    );
  });

  it('asks the removal again as it was, once a job the org would not let be read is said to have ended', () => {
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
    confirmRemoval({ includeChanged: true });
    const asked = sentAll('forge:undo')[0]?.payload;
    answer('forge:undo', 'forge:undo:error', {
      message: 'Bulk API job 750000000000001AAA could not be read back. Nothing was deleted.',
      code: 'JOB_UNDERWAY',
      retryable: false,
      unreadJobs: ['750000000000001AAA'],
    });
    expect(screen.getByTestId('unread-jobs').textContent).toContain('750000000000001AAA');

    fireEvent.click(screen.getByTestId('unread-jobs-ended'));

    expect(sentAll('forge:undo')[1]?.payload).toEqual({
      ...(asked as object),
      includeChanged: true,
      acceptUnreadJobs: ['750000000000001AAA'],
    });
    expect(screen.queryByTestId('unread-jobs')).toBeNull();
  });

  it('says beside that button that what the job wrote stays, and has it looked for once the sweep is ticked', () => {
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
    const refused = (): void =>
      answer('forge:undo', 'forge:undo:error', {
        message: 'Bulk API job 750000000000001AAA could not be read back. Nothing was deleted.',
        code: 'JOB_UNDERWAY',
        retryable: false,
        unreadJobs: ['750000000000001AAA'],
      });
    confirmRemoval();
    refused();
    expect(screen.getByTestId('unread-jobs-left').textContent).toContain(
      'What such a job wrote stays in DEV-SANDBOX',
    );

    // The way out that sentence names: the removal again, its sweep ticked.
    confirmRemoval({ sweep: true });
    refused();
    expect(screen.getByTestId('unread-jobs-left').textContent).toContain(
      'the sweep ticked with it looks for what such a job wrote',
    );
    fireEvent.click(screen.getByTestId('unread-jobs-ended'));

    expect(sentAll('forge:undo').at(-1)?.payload).toMatchObject({
      sweep: true,
      acceptUnreadJobs: ['750000000000001AAA'],
    });
  });

  it('stops the removal from the card, naming the request the extension runs it under', () => {
    // Before, only Live Operations could stop it: the card said "Removing…" and nothing else.
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
    confirmRemoval();
    const [request] = sentAll('forge:undo');

    fireEvent.click(screen.getByTestId('forge-results-removing-stop'));

    expect(sentAll('execution:abort').map((message) => message.payload)).toEqual([
      { operationId: request?.id },
    ]);
    expect(screen.getByTestId('forge-results-removing').textContent).toBe(
      'Stopping: the removal ends once the call under way is answered. What it deleted by then is listed; the rest stays in the org, and a later removal deletes it.',
    );
  });

  it('hands the keyboard to the line of the removal while it runs, then to its report', async () => {
    // The button that asked stops answering as the removal starts: the focus
    // fell to the page until the report, seconds or minutes later.
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
    pressFromTheKeyboard(screen.getByTestId('forge-results-remove'));
    await confirmFromTheKeyboard(DEV.alias);

    expect(keyboardOn()).toBe('forge-results-removing');

    answer('forge:undo', 'forge:undo:response', { result: PARTIAL_ANSWER });
    expect(document.activeElement).toBe(
      within(screen.getByTestId('forge-removal-result')).getAllByRole('heading')[0],
    );
  });

  it('leaves the keyboard on the Stop someone moved it to, until that button goes', async () => {
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
    pressFromTheKeyboard(screen.getByTestId('forge-results-remove'));
    await confirmFromTheKeyboard(DEV.alias);

    pressFromTheKeyboard(screen.getByTestId('forge-results-removing-stop'));
    expect(screen.getByTestId('forge-results-removing').textContent).toContain('Stopping');
    expect(keyboardOn()).toBe('forge-results-removing-stop');

    answer('forge:undo', 'forge:undo:response', { result: PARTIAL_ANSWER });
    expect(document.activeElement).toBe(
      within(screen.getByTestId('forge-removal-result')).getAllByRole('heading')[0],
    );
  });

  it('waits on the removal past ten minutes, and at its time-out says it may still be deleting', () => {
    vi.useFakeTimers();
    try {
      render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
      confirmRemoval();

      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1);
      });
      expect(screen.getByTestId('forge-results-removing')).toBeDefined();
      expect(screen.queryByTestId('forge-results-remove-error')).toBeNull();

      act(() => {
        vi.advanceTimersByTime(REMOVAL_TIMEOUT_MS);
      });
      expect(screen.getByTestId('forge-results-remove-error').textContent).toContain(
        'the run may still be writing',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows what the removal did in place, then offers to remove what it left', () => {
    const onRemoved = vi.fn();
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} onRemoved={onRemoved} />);
    confirmRemoval();

    answer('forge:undo', 'forge:undo:response', {
      result: PARTIAL_ANSWER,
      operationId: 'forge-undo-1',
    });

    expect(screen.getByTestId('forge-removal-result').textContent).toContain(
      'Records this run created were deleted from DEV-SANDBOX; the others stay, as listed.',
    );
    expect(screen.getByTestId('forge-removal-result-Contact').textContent).toBe(
      'Contact: 1 deleted · 1 kept, changed since the run',
    );
    // Nothing more is offered until the history says what the removal left.
    expect(screen.queryByTestId('forge-results-remove')).toBeNull();
    expect(sentAll('forge:history:list')).toHaveLength(1);
    expect(onRemoved).not.toHaveBeenCalled();

    answer('forge:history:list', 'forge:history:list:response', { history: [RUN_AFTER] });

    expect(screen.getByTestId('forge-results-remove').textContent).toBe(
      "Delete what is left of this run's records",
    );
    expect(screen.getByTestId('forge-removal-mark').textContent).toContain('1 deleted · 2 kept');
    expect(onRemoved).toHaveBeenCalledTimes(1);
    expect(useRunDeletionStore.getState().byRun['forge-on-screen']?.whole).toBe(false);

    fireEvent.click(screen.getByTestId('forge-results-remove'));
    expect(
      within(screen.getByTestId('forge-removal-plan'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Contact: 1 record', 'Account: 1 record']);
    expect(screen.getByTestId('forge-removal-left-by')).toBeDefined();
  });

  it('says what the removal noted beside its counts, the calls it looked for among it', async () => {
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
    confirmRemoval();
    answer('forge:undo', 'forge:undo:response', {
      result: {
        ...PARTIAL_ANSWER,
        notices: [callNote('foundRemoval', { org: 'DEV-SANDBOX', each: '12 Contact, 3 Case' })],
      },
      operationId: 'forge-undo-1',
    });
    expect((await screen.findByTestId('forge-removal-notes')).textContent).toContain(
      'Found in DEV-SANDBOX, kept as written by the run and deleted with its records: Contact (12) and Case (3).',
    );
  });

  it('says the history was not read back after a removal, and reads it again when asked, the keyboard kept', async () => {
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
    confirmRemoval();
    answer('forge:undo', 'forge:undo:response', {
      result: PARTIAL_ANSWER,
      operationId: 'forge-undo-1',
    });
    expect(screen.queryByTestId('forge-results-history-error')).toBeNull();

    answer('forge:history:list', 'forge:error', { message: 'The history cannot be read.' });

    expect(screen.getByTestId('forge-results-history-error').textContent).toContain(
      'The history cannot be read.',
    );
    expect(screen.queryByTestId('forge-results-remove')).toBeNull();

    pressFromTheKeyboard(screen.getByTestId('forge-results-history-retry'));
    expect(sentAll('forge:history:list')).toHaveLength(2);
    expect(keyboardOn()).toBe('forge-results-history-retry');
    expect(screen.getByTestId('forge-results-history-error').textContent).toContain(
      'The history cannot be read.',
    );
    answer('forge:history:list', 'forge:history:list:response', { history: [RUN_AFTER] });
    expect(screen.queryByTestId('forge-results-history-error')).toBeNull();
    expect(screen.getByTestId('forge-results-remove')).toBeDefined();
    await keyboardWentOnTo();
    expect(screen.getByTestId('forge-results-removal').contains(document.activeElement)).toBe(true);
  });

  it('offers nothing more once a removal took every record the run created', () => {
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
    confirmRemoval();
    answer('forge:undo', 'forge:undo:response', {
      result: { ...PARTIAL_ANSWER, status: 'success' },
      operationId: 'forge-undo-2',
    });

    answer('forge:history:list', 'forge:history:list:response', {
      history: [
        {
          ...RUN_AFTER,
          undo: {
            removedAt: '2026-10-01T09:00:00.000Z',
            deleted: 3,
            alreadyGone: 0,
            kept: 0,
            refused: 0,
          },
          removalLeft: [],
        },
      ],
    });

    expect(screen.queryByTestId('forge-results-remove')).toBeNull();
    expect(screen.getByTestId('forge-removal-mark').textContent).toContain('3 deleted');
    // Told to the results above the card, which offered them still.
    expect(useRunDeletionStore.getState().byRun['forge-on-screen']).toEqual({
      at: '2026-10-01T09:00:00.000Z',
      whole: true,
    });
  });

  it('says why the extension refused the removal, and offers it again', () => {
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
    confirmRemoval();

    answer('forge:undo', 'forge:undo:error', {
      message: 'This run is no longer in the Forge history.',
      code: 'NOT_FOUND',
      retryable: false,
    });

    expect(screen.getByTestId('forge-results-remove-error').textContent).toContain(
      'This run is no longer in the Forge history.',
    );
    expect(screen.getByTestId('forge-results-remove')).toBeDefined();
  });

  it('says a removal refused by what it names, in place of the English of the log and of a hint', () => {
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
    confirmRemoval();

    answer('forge:undo', 'forge:undo:error', {
      message: 'The run forge-run-1 still writes this journal: started from the command line.',
      code: 'RUN_WRITING',
      retryable: false,
      writing: { by: 'thisWindow' },
    });
    expect(screen.getByTestId('forge-results-remove-error').textContent).toBe(
      'A run of this window still writes, taking this one up where it stopped: try again once it has ended, or stop it on the Forge page.',
    );

    confirmRemoval();
    answer('forge:undo', 'forge:undo:error', {
      message: 'DEV could not be read for the insert calls this run had under way (ECONNREFUSED).',
      code: 'IN_FLIGHT_UNREAD',
      retryable: false,
      reason: 'ECONNREFUSED',
    });
    const said = screen.getByTestId('forge-results-remove-error').textContent ?? '';
    expect(said).toContain('The org answered: ECONNREFUSED.');
    expect(said).not.toContain('DEV could not be read');
    // Once, where the hint repeated it under the message.
    expect(said.split('Nothing was deleted.')).toHaveLength(2);
  });

  it('offers no removal when the org the run wrote to is no longer registered, and says so', () => {
    useOrgStore.setState({ orgs: [] });
    render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);

    expect(screen.queryByTestId('forge-results-remove')).toBeNull();
    expect(screen.getByTestId('forge-results-remove-org-gone').textContent).toBe(
      'The org this run wrote to is no longer registered: its records cannot be deleted from here.',
    );
  });

  it('shows nothing for a run that created no record', () => {
    render(
      <ForgeResultsRemoval
        run={{ ...RUN, idRemapCreated: [], createdCount: 0 }}
        targetOrgId={DEV.id}
      />,
    );

    expect(screen.queryByTestId('forge-results-removal')).toBeNull();
  });

  it('says of a run that created nothing what the run it took up still holds, read from the history', () => {
    const cut: ForgeExecutionResult = { ...RUN, forgeId: 'forge-cut', targetOrgId: DEV.id };
    const resumed: ForgeExecutionResult = {
      ...RUN,
      targetOrgId: DEV.id,
      idRemapCreated: [],
      createdCount: 0,
      retryOf: 'forge-cut',
      resumed: true,
    };
    render(<ForgeResultsRemoval run={resumed} targetOrgId={DEV.id} />);

    expect(screen.queryByTestId('forge-results-other-parts')).toBeNull();
    answer('forge:history:list', 'forge:history:list:response', { history: [resumed, cut] });

    expect(screen.getByTestId('forge-results-other-parts').textContent).toBe(
      'This run went in parts, one taking up or retrying another: the others still hold 3 records ' +
        'in DEV-SANDBOX. Delete them from the part that wrote them, on its own line in the history.',
    );
    expect(screen.queryByTestId('forge-results-remove')).toBeNull();
  });

  describe('of a run that created nothing and only lost the answer of its calls', () => {
    const LOST: ForgeExecutionResult = {
      ...RUN,
      targetOrgId: DEV.id,
      status: 'failure',
      idRemapTable: {},
      idRemapExisting: [],
      idRemapCreated: [],
      createdCount: 0,
      mayHaveBeenWritten: [{ objectApiName: 'Contact', sourceIds: [sid('003', 1)] }],
    };

    it('offers to look for its records, the sweep ticked, and nothing more once they are settled', () => {
      render(<ForgeResultsRemoval run={LOST} targetOrgId={DEV.id} />);

      expect(screen.queryByTestId('forge-results-remove')).toBeNull();
      fireEvent.click(screen.getByTestId('forge-results-unanswered'));
      expect(screen.getByRole('dialog').textContent).toContain(
        'This run got no answer for 1 record it sent.',
      );
      expect((screen.getByTestId('forge-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
        true,
      );
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sentAll('forge:undo').map((message) => message.payload)).toEqual([
        { forgeId: 'forge-on-screen', includeChanged: false, sweep: true },
      ]);
      answer('forge:undo', 'forge:undo:response', {
        result: {
          forgeId: 'forge-on-screen',
          status: 'success',
          includeChanged: false,
          finishedAt: '2026-10-01T09:00:00.000Z',
          objects: [],
          sweep: { status: 'success', objects: [], unread: [], handWork: [] },
        },
        operationId: 'forge-undo-1',
      });
      answer('forge:history:list', 'forge:history:list:response', {
        history: [{ ...LOST, mayHaveBeenWritten: [] }],
      });

      expect(screen.queryByTestId('forge-results-unanswered')).toBeNull();
      expect(screen.queryByTestId('forge-removal-unreachable')).toBeNull();
    });

    it('opens the sweep’s list on what is left of them, though the target dated none of its writes', () => {
      render(<ForgeResultsRemoval run={LOST} targetOrgId={DEV.id} />);
      fireEvent.click(screen.getByTestId('forge-results-unanswered'));
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      answer('forge:undo', 'forge:undo:response', {
        result: {
          forgeId: 'forge-on-screen',
          status: 'success',
          includeChanged: false,
          finishedAt: '2026-10-01T09:00:00.000Z',
          objects: [],
          mayHaveBeenWritten: 1,
          sweep: { status: 'success', objects: [], unread: [], handWork: [] },
        },
        operationId: 'forge-undo-1',
      });
      answer('forge:history:list', 'forge:history:list:response', { history: [LOST] });
      const asked = sentAll('forge:undo-sweep:request').length;

      fireEvent.click(screen.getByTestId('forge-removal-list-calls'));

      expect(sentAll('forge:undo-sweep:request')).toHaveLength(asked + 1);
    });

    it('says beside it what the run it took up still holds', () => {
      const cut: ForgeExecutionResult = { ...RUN, forgeId: 'forge-cut', targetOrgId: DEV.id };
      const resumed: ForgeExecutionResult = { ...LOST, retryOf: 'forge-cut', resumed: true };
      render(<ForgeResultsRemoval run={resumed} targetOrgId={DEV.id} />);
      answer('forge:history:list', 'forge:history:list:response', { history: [resumed, cut] });

      expect(screen.getByTestId('forge-results-unanswered')).toBeDefined();
      expect(screen.getByTestId('forge-results-other-parts').textContent).toContain('3 records');
    });
  });

  describe('the relations it filled of contacts the org held', () => {
    const directRelations = {
      records: 2,
      given: 2,
      filled: {
        records: 2,
        relations: [
          { id: rid('07k', 1), fields: ['Roles'] },
          { id: rid('07k', 2), fields: ['Roles'] },
        ],
      },
    };
    /** What a removal that emptied one and kept the other answers. */
    const ONE_KEPT = {
      ...PARTIAL_ANSWER,
      objects: [],
      relations: {
        planned: 2,
        givenBack: 1,
        alreadyEmpty: 0,
        keptChanged: 1,
        refused: 0,
        reasons: [],
      },
    };

    it('says in the confirmation that they are emptied again beside the records removed', () => {
      render(<ForgeResultsRemoval run={{ ...RUN, directRelations }} targetOrgId={DEV.id} />);
      fireEvent.click(screen.getByTestId('forge-results-remove'));

      expect(screen.getByTestId('danger-title').textContent).toBe(
        "Delete this run's records from DEV-SANDBOX",
      );
      expect(screen.getByTestId('forge-removal-relations').textContent).toContain(
        '2 relations of contacts DEV-SANDBOX already held are emptied again',
      );
      expect(screen.getByTestId('danger-confirm-btn').textContent).toBe('Delete 3 records');
    });

    it('offers to take back a run that created nothing and filled some, in words that delete nothing', () => {
      render(
        <ForgeResultsRemoval
          run={{ ...RUN, idRemapCreated: [], createdCount: 0, directRelations }}
          targetOrgId={DEV.id}
        />,
      );

      const button = screen.getByTestId('forge-results-remove');
      expect(button.textContent).toBe('Empty again what this run filled');
      fireEvent.click(button);
      expect(screen.getByTestId('danger-title').textContent).toBe(
        'Empty again what this run filled in DEV-SANDBOX',
      );
      expect(screen.getByTestId('danger-confirm-btn').textContent).toBe('Empty 2 relations again');
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sentAll('forge:undo').map((m) => m.payload)).toEqual([
        { forgeId: 'forge-on-screen', includeChanged: false },
      ]);
    });

    it('says what one kept as changed since, blames no record, and offers the run for it', () => {
      render(<ForgeResultsRemoval run={{ ...RUN, directRelations }} targetOrgId={DEV.id} />);
      confirmRemoval();
      answer('forge:undo', 'forge:undo:response', { result: ONE_KEPT, operationId: 'undo' });
      answer('forge:history:list', 'forge:history:list:response', {
        history: [
          {
            ...RUN_AFTER,
            directRelations,
            undo: { ...RUN_AFTER.undo, deleted: 3, kept: 0, relationsLeft: 1 },
            removalLeft: [],
          },
        ],
      });

      const result = screen.getByTestId('forge-removal-result').textContent;
      expect(result).toContain('No record this run created is left in DEV-SANDBOX, but');
      expect(result).toContain('1 emptied again · 1 kept, changed since the run');
      expect(screen.getByTestId('forge-removal-mark').textContent).toContain(
        '3 deleted · 1 relation still holds what the run filled',
      );
      expect(screen.getByTestId('forge-results-remove').textContent).toBe(
        'Empty again what this run filled',
      );
    });

    it('offers nothing more once they are all emptied again, and dates it', () => {
      render(
        <ForgeResultsRemoval
          run={{
            ...RUN,
            idRemapCreated: [],
            createdCount: 0,
            directRelations,
            undo: {
              removedAt: '2026-10-01T09:00:00.000Z',
              deleted: 0,
              alreadyGone: 0,
              kept: 0,
              refused: 0,
              relationsLeft: 0,
            },
          }}
          targetOrgId={DEV.id}
        />,
      );

      expect(screen.queryByTestId('forge-results-remove')).toBeNull();
      expect(screen.getByTestId('forge-removal-mark').textContent).toMatch(
        /^Relations it had filled emptied again on 2026-10-01 /,
      );
    });
  });

  describe('the sweep beside the removal', () => {
    /** The run as the history holds it once every record it created is gone. */
    const REMOVED: ForgeExecutionResult = {
      ...RUN,
      targetOrgId: DEV.id,
      writtenBetween: { first: '2026-10-01T07:59:00.000Z', last: '2026-10-01T08:00:00.000Z' },
      undo: {
        removedAt: '2026-10-01T09:00:00.000Z',
        deleted: 3,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      },
      removalLeft: [],
    };

    it('is offered unticked, lists what it would take once ticked, and goes with the removal', () => {
      render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
      fireEvent.click(screen.getByTestId('forge-results-remove'));

      const toggle = screen.getByTestId('forge-removal-sweep-toggle') as HTMLInputElement;
      expect(toggle.checked).toBe(false);
      expect(sentAll('forge:undo-sweep:request')).toEqual([]);

      fireEvent.click(toggle);
      expect(sentAll('forge:undo-sweep:request').map((m) => m.payload)).toEqual([
        { forgeId: 'forge-on-screen' },
      ]);
      answer('forge:undo-sweep:request', 'forge:undo-sweep:response', {
        forgeId: 'forge-on-screen',
        listing: {
          looked: ['Contact', 'Account', 'Task'],
          found: [{ objectApiName: 'Task', count: 2, names: ['Welcome call'] }],
          unread: [],
          handWork: [],
        },
      });
      expect(screen.getByTestId('forge-sweep-found-Task').textContent).toContain('Task: 2 records');

      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      expect(sentAll('forge:undo').map((message) => message.payload)).toEqual([
        { forgeId: 'forge-on-screen', includeChanged: false, sweep: true },
      ]);
    });

    /** What the sweep lists of the run: what it takes, what came late, what is tied to nothing. */
    const TOLD_LISTING = {
      looked: ['Contact', 'Account', 'Task'],
      found: [
        {
          objectApiName: 'Task',
          count: 4,
          names: ['Welcome call'],
          classes: { made: 2, madeOver: 0, late: 1, untied: 1 },
        },
      ],
      unread: [],
      handWork: [],
      late: [{ objectApiName: 'Task', count: 1 }],
      untied: { objects: [{ objectApiName: 'Task', count: 1 }] },
    };

    it('sends what is ticked under the list, and neither tick unasked', () => {
      render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
      fireEvent.click(screen.getByTestId('forge-results-remove'));
      fireEvent.click(screen.getByTestId('forge-removal-sweep-toggle'));
      answer('forge:undo-sweep:request', 'forge:undo-sweep:response', {
        forgeId: 'forge-on-screen',
        listing: TOLD_LISTING,
      });

      fireEvent.click(screen.getByTestId('forge-sweep-late-tick'));
      fireEvent.click(screen.getByTestId('forge-sweep-untied-tick'));
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      expect(screen.getByTestId('danger-confirm-btn').textContent).toBe(
        'Delete 3 records and those of the sweep',
      );
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sentAll('forge:undo').map((message) => message.payload)).toEqual([
        {
          forgeId: 'forge-on-screen',
          includeChanged: false,
          sweep: true,
          sweepLate: true,
          sweepUntied: true,
        },
      ]);
    });

    it('sends no tick for what is refused, and none once the sweep is unticked', () => {
      render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
      fireEvent.click(screen.getByTestId('forge-results-remove'));
      fireEvent.click(screen.getByTestId('forge-removal-sweep-toggle'));
      answer('forge:undo-sweep:request', 'forge:undo-sweep:response', {
        forgeId: 'forge-on-screen',
        listing: {
          ...TOLD_LISTING,
          untied: { ...TOLD_LISTING.untied, refusal: 'Another run of this machine wrote.' },
        },
      });
      expect((screen.getByTestId('forge-sweep-untied-tick') as HTMLInputElement).disabled).toBe(
        true,
      );
      fireEvent.click(screen.getByTestId('forge-sweep-late-tick'));
      fireEvent.click(screen.getByTestId('forge-removal-sweep-toggle'));
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      expect(screen.getByTestId('danger-confirm-btn').textContent).toBe('Delete 3 records');
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sentAll('forge:undo').map((message) => message.payload)).toEqual([
        { forgeId: 'forge-on-screen', includeChanged: false },
      ]);
    });

    /** The removal answered: it kept the account for tasks likely made by the automation. */
    function keptForTheAutomation(): void {
      confirmRemoval();
      answer('forge:undo', 'forge:undo:response', {
        result: {
          ...PARTIAL_ANSWER,
          objects: [
            {
              ...PARTIAL_ANSWER.objects[1],
              heldBy: ['Task'],
              heldByAutomation: 1,
              automationHolders: ['Task'],
            },
          ],
        },
        operationId: 'forge-undo-4',
      });
    }

    it('proposes the sweep once the history says what is left, ticked by that gesture and its list read', () => {
      render(<ForgeResultsRemoval run={{ ...RUN, targetOrgId: DEV.id }} targetOrgId={DEV.id} />);
      keptForTheAutomation();
      expect(screen.getByTestId('forge-removal-held-by-automation').textContent).toContain('Task');
      // What is left is not known yet: nothing is offered meanwhile.
      expect(screen.queryByTestId('forge-removal-take-back-made')).toBeNull();

      answer('forge:history:list', 'forge:history:list:response', { history: [RUN_AFTER] });
      expect(sentAll('forge:undo-sweep:request')).toEqual([]);
      fireEvent.click(screen.getByTestId('forge-removal-take-back-made'));

      expect((screen.getByTestId('forge-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
        true,
      );
      expect(sentAll('forge:undo-sweep:request').map((m) => m.payload)).toEqual([
        { forgeId: 'forge-on-screen' },
      ]);
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      expect(sentAll('forge:undo').pop()?.payload).toEqual({
        forgeId: 'forge-on-screen',
        includeChanged: false,
        sweep: true,
      });
    });

    it('opens the sweep’s list on what a call of the run may have written, once the history says the run’s dates', () => {
      render(<ForgeResultsRemoval run={{ ...RUN, targetOrgId: DEV.id }} targetOrgId={DEV.id} />);
      confirmRemoval();
      answer('forge:undo', 'forge:undo:response', {
        result: { ...PARTIAL_ANSWER, mayHaveBeenWritten: 2 },
        operationId: 'forge-undo-9',
      });
      expect(screen.queryByTestId('forge-removal-list-calls')).toBeNull();
      const writtenBetween = {
        first: '2026-09-01T08:00:00.000Z',
        last: '2026-09-01T08:01:00.000Z',
      };
      answer('forge:history:list', 'forge:history:list:response', {
        history: [{ ...RUN_AFTER, writtenBetween }],
      });

      fireEvent.click(screen.getByTestId('forge-removal-list-calls'));

      expect(sentAll('forge:undo-sweep:request').map((m) => m.payload)).toEqual([
        { forgeId: 'forge-on-screen' },
      ]);
    });

    it('leaves the sweep unticked on the plain removal of what is left', () => {
      render(<ForgeResultsRemoval run={{ ...RUN, targetOrgId: DEV.id }} targetOrgId={DEV.id} />);
      keptForTheAutomation();
      answer('forge:history:list', 'forge:history:list:response', { history: [RUN_AFTER] });

      fireEvent.click(screen.getByTestId('forge-results-remove'));

      expect((screen.getByTestId('forge-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
        false,
      );
      expect(sentAll('forge:undo-sweep:request')).toEqual([]);
    });

    it('proposes no sweep once the history no longer holds the run: nothing can follow', () => {
      render(<ForgeResultsRemoval run={{ ...RUN, targetOrgId: DEV.id }} targetOrgId={DEV.id} />);
      keptForTheAutomation();
      answer('forge:history:list', 'forge:history:list:response', { history: [] });

      expect(screen.getByTestId('forge-removal-held-by-automation')).toBeDefined();
      expect(screen.queryByTestId('forge-removal-take-back-made')).toBeNull();
    });

    it('shows what the sweep did after what the removal did', () => {
      render(<ForgeResultsRemoval run={RUN} targetOrgId={DEV.id} />);
      confirmRemoval();
      answer('forge:undo', 'forge:undo:response', {
        result: {
          ...PARTIAL_ANSWER,
          status: 'success',
          sweep: {
            status: 'success',
            objects: [
              {
                objectApiName: 'Task',
                found: 2,
                deleted: 2,
                alreadyGone: 0,
                keptChanged: 0,
                refused: 0,
                reasons: [],
              },
            ],
            unread: [],
            handWork: [],
          },
        },
        operationId: 'forge-undo-3',
      });

      expect(screen.getByTestId('forge-removal-result-Contact')).toBeDefined();
      expect(screen.getByTestId('forge-sweep-result-Task').textContent).toBe('Task: 2 deleted');
    });

    it('is offered alone for a run whose records are all removed, when the target dated its writes', () => {
      render(<ForgeResultsRemoval run={REMOVED} targetOrgId={DEV.id} />);

      expect(screen.queryByTestId('forge-results-remove')).toBeNull();
      fireEvent.click(screen.getByTestId('forge-results-sweep'));
      expect((screen.getByTestId('forge-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
        true,
      );
      // No record of the run is left: "Remove 0 records" would be false.
      expect(screen.getByTestId('danger-confirm-btn').textContent).toBe(
        'Delete the records of the sweep',
      );
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sentAll('forge:undo').map((message) => message.payload)).toEqual([
        { forgeId: 'forge-on-screen', includeChanged: false, sweep: true },
      ]);
    });

    it('is not offered alone for a run whose writes the target did not date', () => {
      render(
        <ForgeResultsRemoval
          run={{ ...REMOVED, writtenBetween: undefined }}
          targetOrgId={DEV.id}
        />,
      );
      expect(screen.queryByTestId('forge-results-sweep')).toBeNull();
    });

    it('shows what every sweep of the run took', () => {
      render(
        <ForgeResultsRemoval
          run={{
            ...REMOVED,
            sweep: { sweptAt: '2026-10-01T09:05:00.000Z', deleted: 2, keptChanged: 0, refused: 0 },
          }}
          targetOrgId={DEV.id}
        />,
      );
      expect(screen.getByTestId('forge-sweep-mark').textContent).toContain('2 deleted');
    });
  });
});
