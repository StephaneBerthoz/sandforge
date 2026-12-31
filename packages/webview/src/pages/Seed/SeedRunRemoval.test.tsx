import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent, act, within } from '@testing-library/react';
import type {
  BaseMessage,
  ForgeSweepListing,
  ForgeTargetAutomation,
  SalesforceOrg,
  SeedRemovalResult,
  SeedRunRemovalInfo,
} from '@sandforge/shared';
import { actNote } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';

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

import { SeedRunRemoval } from './SeedRunRemoval';
import { useOrgStore } from '../../stores/useOrgStore';
import { confirmFromTheKeyboard, keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { useRunDeletionStore } from '../../stores/useRunDeletionStore';

const DEV = {
  id: 'org-dev',
  alias: 'DEV-SANDBOX',
  status: 'connected',
} as unknown as SalesforceOrg;

/** A seed that wrote an account and two contacts in the sandbox. */
const KEPT: SeedRunRemovalInfo = {
  runId: 'op-1',
  targetOrgId: 'org-dev',
  startedAt: '2026-10-17T08:00:00.000Z',
  endedAt: '2026-10-17T08:01:00.000Z',
  created: 3,
  left: [
    { objectApiName: 'Contact', count: 2 },
    { objectApiName: 'Account', count: 1 },
  ],
};

const object = (objectApiName: string, deleted: number) => ({
  objectApiName,
  planned: deleted,
  deleted,
  alreadyGone: 0,
  keptChanged: 0,
  keptDependents: 0,
  refused: 0,
  heldBy: [],
  unchecked: [],
  reasons: [],
});

const DONE: SeedRemovalResult = {
  runId: 'op-1',
  status: 'success',
  includeChanged: false,
  finishedAt: '2026-10-17T09:00:00.000Z',
  objects: [object('Contact', 2), object('Account', 1)],
};

/** Every message of `type` the card sent through the bridge. */
function sentAll(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
  return mockPostMessage.mock.calls
    .map(
      (call) =>
        (call[0] as { payload: BaseMessage & { payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === type);
}

/** Answer the last `requestType` the card sent, correlated to it as the extension does. */
function answer(requestType: string, type: string, payload: unknown): void {
  const request = sentAll(requestType).pop();
  if (!request) throw new Error(`no '${requestType}' was sent`);
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `resp-${type}-${Math.random()}`,
          type,
          timestamp: Date.now(),
          correlationId: request.id,
          payload,
        },
      }),
    );
  });
}

function confirmRemoval(options: { includeChanged?: boolean } = {}): void {
  fireEvent.click(screen.getByTestId('seed-removal-remove'));
  if (options.includeChanged) fireEvent.click(screen.getByTestId('seed-removal-include-changed'));
  fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
  fireEvent.click(screen.getByTestId('danger-confirm-btn'));
}

describe('SeedRunRemoval', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useOrgStore.setState({ orgs: [DEV] });
  });

  it('asks what the run kept, by its id, and says what it created and where', () => {
    render(<SeedRunRemoval runId="op-1" />);
    expect(sentAll('seed:removal:info').pop()?.payload).toEqual({ runId: 'op-1' });

    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });

    expect(screen.getByTestId('seed-removal-created').textContent).toBe(
      '3 records created in DEV-SANDBOX',
    );
    expect(screen.getByTestId('seed-removal-remove').textContent).toBe(
      'Delete what this run created',
    );
  });

  // "12 records created", said the results, and the card "15 records created".
  it('says what the org made with the records its results count, which the removal takes too', () => {
    const { rerender } = render(
      <SeedRunRemoval runId="op-1" counted={[{ objectApiName: 'Account', count: 1 }]} />,
    );
    answer('seed:removal:info', 'seed:removal:info:response', {
      info: KEPT,
    });

    expect(screen.getByTestId('seed-removal-created').textContent).toBe(
      '3 records created in DEV-SANDBOX: the 1 counted above, and those the org made with them ' +
        '(Contact: 2)',
    );

    // Counted the same, or differing by another thing, it says the number alone.
    for (const counted of [KEPT.left, [{ objectApiName: 'Account', count: 9 }]]) {
      rerender(<SeedRunRemoval runId="op-1" counted={counted} />);
      expect(screen.getByTestId('seed-removal-created').textContent).toBe(
        '3 records created in DEV-SANDBOX',
      );
    }
  });

  it('lists what the removal takes and asks for the org by name before it sends anything', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });

    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Contact/)).toBeDefined();
    expect(within(dialog).getByText(/Account/)).toBeDefined();
    expect(within(dialog).getByText(/the records this seed inserted/)).toBeDefined();
    // What a colleague changed as it wrote stays; whose changes are read as the
    // automation's, what keeps one of those, and what goes from under what stays.
    expect(dialog.textContent).toContain(
      'a record changed since the seed, or by someone else while it was still writing',
    );
    expect(dialog.textContent).toContain(
      `To keep one of those records, change any field of it in ${DEV.alias} before this removal`,
    );
    expect(dialog.textContent).toContain(
      'What the run wrote under a record that is kept is deleted all the same',
    );
    expect(sentAll('seed:remove')).toEqual([]);

    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sentAll('seed:remove').pop()?.payload).toEqual({ runId: 'op-1' });
  });

  it('asks for the records changed since the run only when told to', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });

    confirmRemoval({ includeChanged: true });

    expect(sentAll('seed:remove').pop()?.payload).toEqual({ runId: 'op-1', includeChanged: true });
  });

  /** What the target runs as the seed's records go: a flow before a contact's delete, a set of the org bypasses. */
  const AUTOMATION: ForgeTargetAutomation = {
    objectsRead: ['Contact', 'Account'],
    objects: [
      {
        objectApiName: 'Contact',
        flows: [
          {
            apiName: 'Contact_Delete_Guard',
            label: 'Contact delete guard',
            timing: 'beforeDelete',
            startsOn: 'delete',
            condition: 'read',
            permissions: [{ name: 'Skip_Guard', bypass: true, held: false }],
          },
        ],
        triggers: [],
      },
      {
        objectApiName: 'Account',
        flows: [],
        triggers: [{ name: 'AccountGuard', events: ['beforeDelete'] }],
      },
    ],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 5,
    bypassGrants: [
      {
        permission: 'Skip_Guard',
        permissionSets: [{ name: 'Guard_Bypass', label: 'Guard bypass', grants: 1 }],
      },
    ],
  };
  const STEPS = { setToDraft: [], delete: ['Contact', 'Account'] };

  it('lists what the deletes fire before the org name is typed, asked by the run alone, and offers the box that mutes it, off', () => {
    // The confirmation read nothing of it: a trigger on the records the
    // removal deleted ran unannounced, and the mute was offered blind.
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    expect(sentAll('seed:remove:automation')).toEqual([]);
    fireEvent.click(screen.getByTestId('seed-removal-remove'));

    expect(sentAll('seed:remove:automation').pop()?.payload).toEqual({ runId: 'op-1' });
    answer('seed:remove:automation', 'seed:remove:automation:response', {
      runId: 'op-1',
      automation: AUTOMATION,
      steps: STEPS,
    });

    const section = screen.getByTestId('seed-removal-automation');
    expect(within(section).getByRole('heading').textContent).toBe(
      'What DEV-SANDBOX runs as the removal deletes or gives back records',
    );
    expect(
      within(section)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
        .slice(0, 2),
    ).toEqual([
      'Contact: Flow: Contact delete guard · before delete',
      'Account: Apex trigger: AccountGuard · before delete',
    ]);
    expect((screen.getByTestId('seed-removal-mute-toggle') as HTMLInputElement).checked).toBe(
      false,
    );
    expect(screen.getByTestId('seed-removal-mute-silenced-Contact').textContent).toBe(
      'Contact: Flow: Contact delete guard · bypass Skip_Guard',
    );
    expect(sentAll('seed:remove')).toEqual([]);
    fireEvent.click(screen.getByTestId('seed-removal-mute-toggle'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sentAll('seed:remove').pop()?.payload).toEqual({ runId: 'op-1', muteAutomation: true });
  });

  it('reads what fires on what the sweep’s list takes with the run’s objects', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    fireEvent.click(screen.getByTestId('seed-removal-sweep-toggle'));
    answer('seed:remove:sweep', 'seed:remove:sweep:response', {
      runId: 'op-1',
      listing: {
        looked: ['Task'],
        found: [
          {
            objectApiName: 'Task',
            count: 2,
            names: [],
            classes: { made: 2, madeOver: 0, late: 0, untied: 0 },
          },
        ],
        unread: [],
        handWork: [],
        untied: { objects: [] },
      },
    });

    expect(sentAll('seed:remove:automation').pop()?.payload).toEqual({
      runId: 'op-1',
      sweptObjects: ['Task'],
    });

    fireEvent.click(screen.getByTestId('seed-removal-sweep-toggle'));
    expect(sentAll('seed:remove:automation').pop()?.payload).toEqual({ runId: 'op-1' });
  });

  it('offers no mute in the confirmation to a user the org says cannot assign permission sets, says why, and removes unmuted', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    answer('seed:remove:automation', 'seed:remove:automation:response', {
      runId: 'op-1',
      automation: { ...AUTOMATION, cannotAssign: true },
      steps: STEPS,
    });

    expect(screen.queryByTestId('seed-removal-mute-toggle')).toBeNull();
    expect(screen.getByTestId('seed-removal-mute-no-right').textContent).toMatch(
      /^Muting isn't offered: the user the run writes as in DEV-SANDBOX can't assign permission sets/,
    );
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('seed:remove').pop()?.payload).toEqual({ runId: 'op-1' });
  });

  it('says a mute refused on a production org in the interface language', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    confirmRemoval();

    answer('seed:remove', 'seed:remove:error', {
      message:
        'The target is a production org: its automation is never muted there, whatever the setting says. Nothing was assigned; run without the option.',
      code: 'MUTE_PRODUCTION',
      retryable: false,
    });

    expect(screen.getByTestId('seed-removal-error').textContent).toContain(
      "The target's automation is never muted on a production org",
    );
  });

  it('hands the keyboard to the line of the removal while it runs, then to its report', async () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    pressFromTheKeyboard(screen.getByTestId('seed-removal-remove'));
    await confirmFromTheKeyboard(DEV.alias);
    expect(keyboardOn()).toBe('seed-removal-removing');

    answer('seed:remove', 'seed:remove:response', { result: DONE, operationId: 'req' });
    expect(document.activeElement).toBe(
      within(screen.getByTestId('forge-removal-result')).getAllByRole('heading')[0],
    );
  });

  it('says what the removal took, and reads again what the run kept', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    confirmRemoval();
    expect(screen.getByTestId('seed-removal-removing').getAttribute('role')).toBe('status');

    answer('seed:remove', 'seed:remove:response', { result: DONE, operationId: 'req' });

    expect(screen.queryByTestId('seed-removal-removing')).toBeNull();
    expect(sentAll('seed:removal:info')).toHaveLength(2);
    answer('seed:removal:info', 'seed:removal:info:response', {
      info: {
        ...KEPT,
        left: [],
        removed: {
          removedAt: '2026-10-17T09:00:00.000Z',
          status: 'success',
          deleted: 3,
          left: 0,
        },
      },
    });
    expect(screen.queryByTestId('seed-removal-remove')).toBeNull();
  });

  it('says what the removal noted beside its counts', async () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    confirmRemoval();
    const unkept =
      'What this removal did could not be kept (EACCES): the next removal of the run may set ' +
      'out to delete records already deleted.';
    answer('seed:remove', 'seed:remove:response', {
      result: { ...DONE, notices: [actNote(unkept)] },
      operationId: 'req',
    });
    expect((await screen.findByTestId('seed-removal-notes')).textContent).toBe(
      `Also noted${unkept}`,
    );
  });

  it('offers nothing on an org Production Guard allows no delete in, and says why', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', {
      info: {
        ...KEPT,
        runFile: '/home/someone/storage/seed-runs/op-1.ndjson',
        refusal: { code: 'GUARD_BLOCKED', message: 'delete is not allowed on production org' },
      },
    });

    expect(screen.queryByTestId('seed-removal-remove')).toBeNull();
    const refused = screen.getByTestId('seed-removal-refused').textContent;
    expect(refused).toContain('Production Guard allows no delete in DEV-SANDBOX');
    expect(refused).toContain('names the Id of every record the run created');
    expect(refused).toContain('/home/someone/storage/seed-runs/op-1.ndjson');
  });

  it('says a seed another window writes in one sentence, without the English of the log', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', {
      info: {
        ...KEPT,
        runningElsewhere: true,
        refusal: { code: 'RUNNING', message: 'The seed is still writing in another window.' },
      },
    });

    expect(screen.getByTestId('seed-removal-refused').textContent).toBe(
      'The run is still writing in another window: what it created can be deleted once it has ended there.',
    );
  });

  it('gives, where no delete goes, the command line that settles the call the seed stopped during', () => {
    // Refused and no more, the card left the call named with no way out.
    render(<SeedRunRemoval runId="op-1" />);
    const refused: SeedRunRemovalInfo = {
      ...CUT,
      inFlight: { objectApiName: 'Contact', rows: 20, at: '2026-10-17T08:00:30.000Z' },
      runFile: '/home/user/seed-runs/op-1.ndjson',
      refusal: { code: 'GUARD_BLOCKED', message: 'delete is not allowed on production org' },
    };
    answer('seed:removal:info', 'seed:removal:info:response', { info: refused });

    expect(screen.queryByTestId('seed-removal-remove')).toBeNull();
    const call = screen.getByTestId('seed-removal-call-production').textContent;
    expect(call).toContain(
      'The call of 20 Contact rows the run stopped during stays named: no sweep deletes in ' +
        'DEV-SANDBOX, a production org.',
    );
    // No next run waits on a seed's call.
    expect(call).not.toContain('configuration');
    expect(call).toContain(
      'sandforge seed --remove /home/user/seed-runs/op-1.ndjson --target DEV-SANDBOX --sweep-list',
    );
  });

  it('gives the word instead of the list for a seed whose user nothing tells, and nothing of the call when the org is gone', () => {
    const { unmount } = render(<SeedRunRemoval runId="op-1" />);
    const untold: SeedRunRemovalInfo = {
      ...CUT,
      inFlight: { objectApiName: 'Contact', rows: 20, at: '2026-10-17T08:00:30.000Z' },
      userUntold: true,
      runFile: '/home/user/seed-runs/op-1.ndjson',
      refusal: { code: 'GUARD_BLOCKED', message: 'delete is not allowed on production org' },
    };
    answer('seed:removal:info', 'seed:removal:info:response', { info: untold });
    const call = screen.getByTestId('seed-removal-call-production').textContent;
    expect(call).toContain('--accept-unread-call Contact@2026-10-17T08:00:30.000Z');
    expect(call).not.toContain('--sweep-list');
    unmount();

    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', {
      info: { ...untold, refusal: { code: 'ORG_GONE', message: 'gone' } },
    });
    expect(screen.queryByTestId('seed-removal-call-production')).toBeNull();
  });

  it('says so when nothing of the run is kept any more', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: null });

    expect(screen.getByTestId('seed-removal-not-kept').textContent).toContain('is no longer kept');
  });

  it('says, of a run the bound on the runs’ files dropped, what it left and where, and the line that lists it before the rewind and the emptying', () => {
    // It said the run was dropped or had created nothing, and named a rewind
    // or an emptying of its objects alone.
    const line =
      'npx sandforge cleanup --target DEV-SANDBOX --since 2026-11-02 --objects Contact,Account ' +
      '--max 1200 --dry-run';
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', {
      info: null,
      dropped: {
        runId: 'op-1',
        targetOrgId: 'org-x',
        startedAt: '2026-11-02T10:00:00.000Z',
        droppedAt: '2026-11-18T09:00:00.000Z',
        left: [
          { objectApiName: 'Contact', count: 1200 },
          { objectApiName: 'Account', count: 300 },
        ],
      },
      cleanupLine: line,
    });

    const dropped = screen.getByTestId('seed-removal-dropped');
    expect(dropped.textContent).toContain('1,500 records still in org-x (Contact and Account)');
    expect(screen.getByTestId('seed-removal-cleanup-line').textContent).toBe(line);
    expect(dropped.textContent).toContain('deletes nothing');
    expect(dropped.textContent).toContain('rewind the org to a checkpoint taken before it');
    expect(screen.queryByTestId('seed-removal-not-kept')).toBeNull();
  });

  it('says, of a dropped run left in a production org, that the line without --dry-run, a rewind and an emptying are refused there', () => {
    useOrgStore.setState({
      orgs: [
        {
          ...DEV,
          id: 'org-p',
          alias: 'PROD',
          orgType: 'Production',
          metadata: { apiVersion: '64.0', edition: 'Enterprise Edition' },
        },
      ],
    });
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', {
      info: null,
      dropped: {
        runId: 'op-1',
        targetOrgId: 'org-p',
        startedAt: '2026-11-02T10:00:00.000Z',
        droppedAt: '2026-11-18T09:00:00.000Z',
        left: [{ objectApiName: 'Account', count: 3 }],
      },
      cleanupLine: 'npx sandforge cleanup --target PROD --since 2026-11-02 --dry-run',
    });

    const dropped = screen.getByTestId('seed-removal-dropped');
    expect(dropped.textContent).toContain(
      'PROD is a production org, where that line without --dry-run is refused, as are a rewind ' +
        'and an emptying: delete those records in the org itself.',
    );
    expect(dropped.textContent).not.toContain('rewind the org to a checkpoint taken before it');
  });

  it('shows a refused removal in the card', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    confirmRemoval();

    answer('seed:remove', 'seed:remove:error', {
      message: 'What this run created is being deleted already.',
      code: 'DUPLICATE',
      retryable: false,
    });

    expect(screen.getByTestId('seed-removal-error').textContent).toContain('deleted already');
  });

  it('lists what a sweep would take once asked, and sends the removal with it', () => {
    const answered = vi.fn();
    render(<SeedRunRemoval runId="op-1" onAnswered={answered} />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });

    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    // Nothing is read of the org until the sweep is ticked.
    expect(sentAll('seed:remove:sweep')).toEqual([]);
    fireEvent.click(screen.getByTestId('seed-removal-sweep-toggle'));
    expect(sentAll('seed:remove:sweep').pop()?.payload).toEqual({ runId: 'op-1' });
    answer('seed:remove:sweep', 'seed:remove:sweep:response', {
      runId: 'op-1',
      listing: {
        looked: ['Account', 'Contact', 'Task'],
        found: [{ objectApiName: 'Task', count: 2, names: ['Welcome call'] }],
        unread: [],
        handWork: [],
        window: { from: '2026-10-17T07:59:59Z', to: '2026-10-17T08:02:00Z' },
      },
    });
    expect(screen.getByTestId('seed-removal-sweep').textContent).toContain('Welcome call');

    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('seed:remove').pop()?.payload).toEqual({ runId: 'op-1', sweep: true });

    answer('seed:remove', 'seed:remove:response', { result: DONE, operationId: 'req' });
    expect(answered).toHaveBeenCalledTimes(1);
  });

  /** What the sweep lists of the seed: what it takes, what came late, what is tied to nothing. */
  const TOLD_LISTING = {
    looked: ['Contact', 'Task'],
    found: [
      {
        objectApiName: 'Task',
        count: 3,
        names: ['Welcome call'],
        classes: { made: 1, madeOver: 0, late: 1, untied: 1 },
      },
    ],
    unread: [],
    handWork: [],
    late: [{ objectApiName: 'Task', count: 1 }],
    untied: { objects: [{ objectApiName: 'Task', count: 1 }] },
  };

  it('shows the classes of what it found, and sends what is ticked under the list', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    expect(screen.getByTestId('danger-confirm-btn').textContent).toBe('Delete 3 records');
    fireEvent.click(screen.getByTestId('seed-removal-sweep-toggle'));
    answer('seed:remove:sweep', 'seed:remove:sweep:response', {
      runId: 'op-1',
      listing: TOLD_LISTING,
    });

    expect(screen.getByTestId('forge-sweep-takes').textContent).toContain('deletes 1 record');
    expect(screen.getByTestId('forge-sweep-stays')).toBeTruthy();
    fireEvent.click(screen.getByTestId('forge-sweep-late-tick'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    expect(screen.getByTestId('danger-confirm-btn').textContent).toBe(
      'Delete 3 records and those of the sweep',
    );
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sentAll('seed:remove').pop()?.payload).toEqual({
      runId: 'op-1',
      sweep: true,
      sweepLate: true,
    });
  });

  it('keeps what is tied to nothing, with the extension’s words, when taking it is refused', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    fireEvent.click(screen.getByTestId('seed-removal-sweep-toggle'));
    answer('seed:remove:sweep', 'seed:remove:sweep:response', {
      runId: 'op-1',
      listing: {
        ...TOLD_LISTING,
        untied: { ...TOLD_LISTING.untied, refusal: 'Hand work, likely, in the same span.' },
      },
    });

    expect((screen.getByTestId('forge-sweep-untied-tick') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId('forge-sweep-untied-refused').textContent).toContain(
      'Hand work, likely, in the same span.',
    );
  });

  it('says in the page’s language why what is tied to nothing, or the whole list, is refused', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<SeedRunRemoval runId="op-1" />);
      answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
      fireEvent.click(screen.getByTestId('seed-removal-remove'));
      fireEvent.click(screen.getByTestId('seed-removal-sweep-toggle'));
      answer('seed:remove:sweep', 'seed:remove:sweep:response', {
        runId: 'op-1',
        listing: {
          ...TOLD_LISTING,
          untied: {
            ...TOLD_LISTING.untied,
            refusal: 'Another run of this machine wrote.',
            refusalReasons: [{ code: 'otherRuns', runs: 1 }, { code: 'otherMachines' }],
          },
        },
      });
      const refused = screen.getByTestId('forge-sweep-untied-refused').textContent;
      expect(refused).toContain('une autre exécution de cette machine a écrit dans la cible');
      expect(refused).not.toContain('Another run');

      // Read again, the list is refused whole.
      fireEvent.click(screen.getByTestId('seed-removal-sweep-toggle'));
      fireEvent.click(screen.getByTestId('seed-removal-sweep-toggle'));
      answer('seed:remove:sweep', 'seed:remove:sweep:error', {
        message: 'Nothing this run created is kept: there is nothing to sweep after.',
        code: 'NOT_KEPT',
        retryable: false,
      });
      expect((await screen.findByTestId('seed-sweep-error')).textContent).toContain(
        fr.runRemoval.sync.notKept,
      );
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });

  it('proposes the sweep after a removal that left records for what the automation made', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    confirmRemoval();
    answer('seed:remove', 'seed:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        objects: [
          {
            ...object('Contact', 0),
            keptDependents: 2,
            heldBy: ['Task'],
            heldByAutomation: 2,
            automationHolders: ['Task'],
          },
        ],
      },
      operationId: 'req',
    });

    expect(screen.getByTestId('forge-removal-held-by-automation').textContent).toContain('Task');
    expect(sentAll('seed:remove:sweep')).toEqual([]);
    fireEvent.click(screen.getByTestId('forge-removal-take-back-made'));

    expect((screen.getByTestId('seed-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
    expect(sentAll('seed:remove:sweep').pop()?.payload).toEqual({ runId: 'op-1' });
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('seed:remove').pop()?.payload).toEqual({ runId: 'op-1', sweep: true });
  });

  /** A seed a closed window stopped during its call of contacts, its account removed since. */
  const CUT: SeedRunRemovalInfo = {
    ...KEPT,
    created: 1,
    unfinished: true,
    left: [],
    inFlight: { objectApiName: 'Contact', rows: 20 },
    runFile: '/home/user/seed-runs/op-1.ndjson',
    removed: {
      removedAt: '2026-10-17T09:00:00.000Z',
      deleted: 1,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    },
  };

  it('tells the results beside it what the removals took, whole once no record and no call is left', () => {
    render(<SeedRunRemoval runId="op-1" />);
    const noted = () => useRunDeletionStore.getState().byRun['op-1'];
    answer('seed:removal:info', 'seed:removal:info:response', { info: CUT });
    // A call still open may have written what no count here holds.
    expect(noted()).toEqual({ at: '2026-10-17T09:00:00.000Z', whole: false });

    const settled = { ...CUT };
    delete settled.inFlight;
    cleanup();
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: settled });
    expect(noted()).toEqual({ at: '2026-10-17T09:00:00.000Z', whole: true });

    cleanup();
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    expect(noted()).toBeUndefined();
  });

  it('offers the removal of a seed whose call alone is left, its sweep ticked, and names the call it left open', () => {
    // Offered for its records alone, a seed whose records a first removal
    // took had no way out of its call, and stayed partial.
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: CUT });
    // Why it is offered, none of the seed's records left.
    const alone = screen.getByTestId('seed-removal-call-alone').textContent;
    expect(alone).toContain(
      'The call of 20 Contact rows the run stopped during is still to settle: what it ' +
        "wrote may be in DEV-SANDBOX, and no count here holds it. Delete this seed's records with “Sweep " +
        "first” ticked: the sweep looks for it in the call's window, and settles the call once " +
        'nothing of it is left there.',
    );
    // What that sweep takes and leaves: contacts nothing ties to the seed.
    expect(alone).toContain(
      'Of Contact, the sweep deletes the records it knows by the values the call sent',
    );

    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    expect((screen.getByTestId('seed-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
    const said = screen.getByRole('dialog').textContent;
    expect(said).toContain(
      'Deletes from DEV-SANDBOX only what the sweep below lists: what the call wrote, and what ' +
        "the org's automation created for it. It goes to its recycle bin.",
    );
    expect(said).not.toContain('Deletes from DEV-SANDBOX the records this run created');
    answer('seed:remove:sweep', 'seed:remove:sweep:response', {
      runId: 'op-1',
      listing: {
        looked: ['Contact'],
        found: [],
        unread: [],
        handWork: [],
        window: { from: '2026-10-17T07:59:59Z', to: '2026-10-17T08:02:00Z' },
      },
    });
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('seed:remove').pop()?.payload).toEqual({ runId: 'op-1', sweep: true });

    answer('seed:remove', 'seed:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        objects: [],
        inFlightCall: {
          objectApiName: 'Contact',
          rows: 20,
          settled: false,
          said: "the call of 20 Contact row(s) the run stopped during stays named: 2 Contact record(s) the run's user created in its window are still in the org",
          why: {
            code: 'left',
            left: { tied: 0, late: 0, untied: 0, handWork: 2, kept: 0 },
            window: { from: '2026-10-17T07:59:59Z', to: '2026-10-17T08:02:00Z' },
          },
        },
      },
      operationId: 'req',
    });
    // Said once: the result names the call now.
    expect(screen.queryByTestId('seed-removal-call-alone')).toBeNull();
    const call = screen.getByTestId('seed-removal-call').textContent;
    expect(call).toContain(
      'The call of 20 Contact rows the run stopped during stays named: what it wrote may still ' +
        'be in DEV-SANDBOX.',
    );
    expect(call).toContain('2 Contact records created from 2026-10-17');
    expect(call).not.toContain('row(s)');
    expect(call).not.toContain('configuration');
    // Partial for its call alone: never "the others stay, as listed" with none listed.
    const title = screen.getByTestId('forge-removal-result').querySelector('h4')?.textContent;
    expect(title).toBe(
      "Every record this seed's file names was deleted from DEV-SANDBOX; what is said above " +
        'may still be there.',
    );
  });

  it('lets no one confirm a removal the list of its sweep left with nothing to take, and reads the seed again as it closes', () => {
    // Confirmed, the removal answered that the seed was removed already.
    const onAnswered = vi.fn();
    render(<SeedRunRemoval runId="op-1" onAnswered={onAnswered} />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: CUT });
    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    const listing = {
      looked: ['Contact'],
      found: [],
      unread: [],
      handWork: [],
      window: { from: '2026-10-17T07:59:59Z', to: '2026-10-17T08:02:00Z' },
    };
    answer('seed:remove:sweep', 'seed:remove:sweep:response', {
      runId: 'op-1',
      listing,
      call: { objectApiName: 'Contact', rows: 20, settled: true },
    });

    expect(screen.getByTestId('danger-held').textContent).toBe(
      'The list above settled the call, and nothing else is left of this seed for a removal to ' +
        'delete. Close this window: nothing was deleted.',
    );
    expect((screen.getByTestId('danger-confirm-btn') as HTMLButtonElement).disabled).toBe(true);
    // Unticked, the sweep is not what is left to take either.
    fireEvent.click(screen.getByTestId('seed-removal-sweep-toggle'));
    expect(screen.getByTestId('danger-held')).toBeDefined();

    const before = sentAll('seed:removal:info').length;
    fireEvent.click(screen.getByTestId('danger-dismiss-btn'));
    expect(sentAll('seed:remove')).toEqual([]);
    expect(sentAll('seed:removal:info')).toHaveLength(before + 1);
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  describe('its call settled by a list that found nothing', () => {
    const looked: ForgeSweepListing = {
      looked: ['Contact'],
      found: [],
      unread: [],
      handWork: [],
      window: { from: '2026-10-17T07:59:59Z', to: '2026-10-17T08:02:00Z' },
    };
    const listed = (listing: Partial<ForgeSweepListing>): void => {
      render(<SeedRunRemoval runId="op-1" />);
      answer('seed:removal:info', 'seed:removal:info:response', { info: CUT });
      fireEvent.click(screen.getByTestId('seed-removal-remove'));
      answer('seed:remove:sweep', 'seed:remove:sweep:response', {
        runId: 'op-1',
        listing: { ...looked, ...listing },
        call: { objectApiName: 'Contact', rows: 20, settled: true },
      });
    };

    it.each<[string, Partial<ForgeSweepListing>, string]>([
      [
        'an object it could not read',
        { unread: [{ objectApiName: 'Task', reason: 'INSUFFICIENT_ACCESS' }] },
        'Not looked at, Task: INSUFFICIENT_ACCESS',
      ],
      [
        'an object past the most it looks at',
        { notLooked: ['Invoice__c'] },
        'Not looked at, past the most objects a sweep counts: Invoice__c',
      ],
      [
        'an automation it could not read',
        { automationGaps: { flowsNotRead: 0, triggers: 0, error: 'QUERY_TIMEOUT' } },
        'QUERY_TIMEOUT',
      ],
      [
        'a flow it did not read',
        { automationGaps: { flowsNotRead: 1, triggers: 0 } },
        "1 Flow on the run's objects was not read",
      ],
    ])(
      'says %s, and lets the removal be confirmed, never that nothing is left',
      (_what, listing, said) => {
        listed(listing);

        expect(screen.queryByTestId('danger-held')).toBeNull();
        expect(screen.getByTestId('seed-removal-sweep').textContent).toContain(said);
        fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
        fireEvent.click(screen.getByTestId('danger-confirm-btn'));
        expect(sentAll('seed:remove').pop()?.payload).toEqual({ runId: 'op-1', sweep: true });
      },
    );

    it('says nothing is left all the same past the file links, which no sweep ever reads by their date', () => {
      listed({
        unread: [
          { objectApiName: 'ContentDocumentLink', reason: 'It keeps no creator.', undated: true },
        ],
      });

      expect(screen.getByTestId('danger-held')).toBeDefined();
    });
  });

  it('confirms still, the call settled by the list, what that list shows the automation made', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: CUT });
    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    answer('seed:remove:sweep', 'seed:remove:sweep:response', {
      runId: 'op-1',
      listing: {
        looked: ['Contact', 'Task'],
        found: [
          {
            objectApiName: 'Task',
            count: 2,
            names: [],
            classes: { made: 2, madeOver: 0, late: 0, untied: 0 },
          },
        ],
        unread: [],
        handWork: [],
        window: { from: '2026-10-17T07:59:59Z', to: '2026-10-17T08:02:00Z' },
      },
      call: { objectApiName: 'Contact', rows: 20, settled: true },
    });

    expect(screen.queryByTestId('danger-held')).toBeNull();
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('seed:remove').pop()?.payload).toEqual({ runId: 'op-1', sweep: true });
  });

  it('goes on offering what its list showed the automation made, the call settled and the window closed, until a removal takes it', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: CUT });
    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    const listing = {
      looked: ['Contact', 'Task'],
      found: [
        {
          objectApiName: 'Task',
          count: 2,
          names: [],
          classes: { made: 2, madeOver: 0, late: 0, untied: 0 },
        },
      ],
      unread: [],
      handWork: [],
      window: { from: '2026-10-17T07:59:59Z', to: '2026-10-17T08:02:00Z' },
    };
    answer('seed:remove:sweep', 'seed:remove:sweep:response', {
      runId: 'op-1',
      listing,
      call: { objectApiName: 'Contact', rows: 20, settled: true },
    });

    // Closed without a confirmation: the seed reads again, its call settled.
    fireEvent.click(screen.getByTestId('danger-dismiss-btn'));
    const settled = { ...CUT, inFlight: undefined };
    answer('seed:removal:info', 'seed:removal:info:response', { info: settled });

    expect(screen.getByTestId('seed-removal-sweep-left').textContent).toBe(
      'The last list of the sweep shows 2 records in DEV-SANDBOX that no removal has deleted. ' +
        'Delete them with “Sweep first” ticked: the list is read again before you confirm.',
    );
    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    expect((screen.getByTestId('seed-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
    const said = screen.getByRole('dialog').textContent;
    expect(said).toContain('Delete from DEV-SANDBOX what its automation created for this run');
    expect(said).toContain(
      'Deletes from DEV-SANDBOX only what the sweep below lists; it goes to its recycle bin. ' +
        'Nothing this run created is left there.',
    );
    expect(said).not.toContain('Deletes from DEV-SANDBOX the records this');
    answer('seed:remove:sweep', 'seed:remove:sweep:response', { runId: 'op-1', listing });
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('seed:remove').pop()?.payload).toEqual({ runId: 'op-1', sweep: true });

    answer('seed:remove', 'seed:remove:response', {
      operationId: 'op-remove',
      result: {
        runId: 'op-1',
        status: 'success',
        includeChanged: false,
        finishedAt: '2026-10-17T09:00:00.000Z',
        objects: [],
        sweep: {
          status: 'success',
          looked: ['Contact', 'Task'],
          objects: [{ ...object('Task', 2), found: 2 }],
          unread: [],
          handWork: [],
        },
      },
    });
    answer('seed:removal:info', 'seed:removal:info:response', { info: settled });
    expect(screen.queryByTestId('seed-removal-sweep-left')).toBeNull();
    expect(screen.queryByTestId('seed-removal-remove')).toBeNull();
  });

  it.each([
    {
      ended: 'a success without the late ones, their tick left off',
      classes: { made: 0, madeOver: 0, late: 3, untied: 0 },
      sweep: {
        status: 'success',
        objects: [],
        left: [
          {
            class: 'late',
            objects: [{ objectApiName: 'Task', count: 3 }],
            option: '--sweep-late',
          },
        ],
      },
      shows: 'shows 3 records in DEV-SANDBOX',
    },
    {
      ended: 'partial, one refused by the org',
      classes: { made: 3, madeOver: 0, late: 0, untied: 0 },
      sweep: {
        status: 'partial',
        objects: [{ ...object('Task', 2), found: 3, refused: 1, reasons: ['locked'] }],
      },
      shows: 'shows 1 record in DEV-SANDBOX',
    },
  ])('offers and counts what the sweep of a removal left: $ended', ({ classes, sweep, shows }) => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: CUT });
    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    const listing = {
      looked: ['Contact', 'Task'],
      found: [{ objectApiName: 'Task', count: 3, names: [], classes }],
      ...(classes.late > 0 ? { late: [{ objectApiName: 'Task', count: classes.late }] } : {}),
      unread: [],
      handWork: [],
      window: { from: '2026-10-17T07:59:59Z', to: '2026-10-17T08:02:00Z' },
    };
    answer('seed:remove:sweep', 'seed:remove:sweep:response', {
      runId: 'op-1',
      listing,
      call: { objectApiName: 'Contact', rows: 20, settled: true },
    });
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('seed:remove').pop()?.payload).toEqual({ runId: 'op-1', sweep: true });
    answer('seed:remove', 'seed:remove:response', {
      operationId: 'op-remove',
      result: {
        runId: 'op-1',
        status: sweep.status,
        includeChanged: false,
        finishedAt: '2026-10-17T09:00:00.000Z',
        objects: [],
        sweep: { unread: [], handWork: [], ...sweep },
      },
    });
    answer('seed:removal:info', 'seed:removal:info:response', {
      info: { ...CUT, inFlight: undefined },
    });

    expect(screen.getByTestId('seed-removal-sweep-left').textContent).toContain(shows);
    // The button opens the list again, its sweep ticked.
    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    expect((screen.getByTestId('seed-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it('goes on offering the sweep of a run whose sweep the network kept from reading all it looks at', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    confirmRemoval();
    answer('seed:remove', 'seed:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        sweep: {
          status: 'partial',
          objects: [],
          unread: [
            {
              objectApiName: 'Note',
              reason: 'socket hang up',
              code: 'notAnswered',
              said: 'socket hang up',
              mayPass: true,
            },
          ],
          handWork: [],
        },
      },
    });
    answer('seed:removal:info', 'seed:removal:info:response', { info: { ...KEPT, left: [] } });

    expect(screen.getByTestId('forge-sweep-read-again')).toBeTruthy();
    expect(screen.queryByTestId('seed-removal-sweep-left')).toBeNull();
    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    expect((screen.getByTestId('seed-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it('says a call no sweep looked through, and one the sweep settled', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: KEPT });
    confirmRemoval();
    answer('seed:remove', 'seed:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        inFlightCall: {
          objectApiName: 'Contact',
          rows: 2,
          settled: false,
          said: '',
          unswept: true,
        },
      },
      operationId: 'req',
    });
    expect(screen.getByTestId('seed-removal-call').textContent).toBe(
      'The call of 2 Contact rows the run stopped during stays named: no sweep looked through ' +
        "its window, and what it wrote may still be in DEV-SANDBOX. Delete this seed's records again with " +
        '“Sweep first” ticked.',
    );
  });

  it('gives, of a call no sweep can check, the command line that settles it at your word', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: CUT });
    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    answer('seed:remove', 'seed:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        objects: [],
        inFlightCall: {
          objectApiName: 'Contact',
          rows: 20,
          settled: false,
          said: '',
          unchecked: {
            at: '2026-10-17T08:00:30.000Z',
            runFile: '/home/user/seed-runs/op-1.ndjson',
            why: 'runGone',
          },
        },
      },
      operationId: 'req',
    });
    expect(screen.getByTestId('seed-removal-call-unchecked').textContent).toContain(
      'sandforge seed --remove /home/user/seed-runs/op-1.ndjson --target DEV-SANDBOX ' +
        '--accept-unread-call Contact@2026-10-17T08:00:30.000Z',
    );
  });

  it('gives it, for a call whose window holds what the call or someone made, under what to look at', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', { info: CUT });
    fireEvent.click(screen.getByTestId('seed-removal-remove'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    answer('seed:remove', 'seed:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        objects: [],
        inFlightCall: {
          objectApiName: 'Contact',
          rows: 20,
          settled: false,
          said: '',
          why: {
            code: 'left',
            left: { tied: 0, late: 0, untied: 0, handWork: 2, kept: 0 },
            window: { from: '2026-10-17T07:59:59Z', to: '2026-10-17T08:10:30Z' },
          },
          unchecked: {
            at: '2026-10-17T08:00:30.000Z',
            runFile: '/home/user/seed-runs/op-1.ndjson',
            why: 'handWork',
          },
        },
      },
      operationId: 'req',
    });

    const call = screen.getByTestId('seed-removal-call').textContent ?? '';
    expect(call).toContain('2 Contact records created from 2026-10-17');
    expect(call).toContain(
      'the command line settles it at your word, deleting nothing of the call, as that removal ' +
        'deletes the rest of the seed; what stays of it is in no file, and no removal names it ' +
        'again:sandforge seed --remove /home/user/seed-runs/op-1.ndjson --target DEV-SANDBOX ' +
        '--accept-unread-call Contact@2026-10-17T08:00:30.000Z',
    );
  });

  it('says a Bulk API job no line answers and what settles it, never offering a sweep for it', () => {
    render(<SeedRunRemoval runId="op-1" />);
    answer('seed:removal:info', 'seed:removal:info:response', {
      info: {
        ...CUT,
        created: 0,
        inFlight: { objectApiName: 'Contact', rows: 300, job: true },
        jobs: [{ objectApiName: 'Contact', rows: 300, job: '750000000000001AAA', state: 'unread' }],
      },
    });

    // A job is no sweep's to settle: nothing is offered for it but the command line.
    expect(screen.queryByTestId('seed-removal-remove')).toBeNull();
    expect(screen.getByTestId('seed-removal-job-750000000000001AAA').textContent).toContain(
      'sandforge seed --remove /home/user/seed-runs/op-1.ndjson --target DEV-SANDBOX ' +
        '--accept-unread-job 750000000000001AAA',
    );
    // "0 created", while the job may have written rows no file names, read false.
    expect(screen.queryByTestId('seed-removal-created')).toBeNull();
  });
});
