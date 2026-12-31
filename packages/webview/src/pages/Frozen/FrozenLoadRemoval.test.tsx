import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent, act, within } from '@testing-library/react';
import type {
  BaseMessage,
  ForgeTargetAutomation,
  FrozenLoadRecordsInfo,
  FrozenLoadReportInfo,
  FrozenRemovalResult,
  SalesforceOrg,
} from '@sandforge/shared';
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

import { FrozenLoadRemoval, FrozenReloadSweep, deletedSinceReport } from './FrozenLoadRemoval';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { developerOrg } from '../Checkpoint/testing/checkpointFixtures';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { confirmFromTheKeyboard, keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';

const DEV = {
  id: 'org-dev',
  alias: 'DEV-SANDBOX',
  status: 'connected',
} as unknown as SalesforceOrg;

/** A load that created an account and two contacts, and matched the standard book. */
const LOADED: FrozenLoadRecordsInfo = {
  orgId: 'org-dev',
  loadedAt: '2026-09-24T10:05:00.000Z',
  created: [
    { objectApiName: 'Contact', count: 2 },
    { objectApiName: 'Account', count: 1 },
  ],
  linked: 1,
  recorded: true,
};

const PARTIAL: FrozenRemovalResult = {
  status: 'partial',
  includeChanged: false,
  finishedAt: '2026-09-24T11:00:00.000Z',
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

/** The last message of `type` the card sent through the bridge. */
function sent(type: string): (BaseMessage & { payload: Record<string, unknown> }) | undefined {
  return mockPostMessage.mock.calls
    .map(
      (call) =>
        (call[0] as { payload: BaseMessage & { payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === type)
    .pop();
}

/** Answer the card's `frozen:remove`, correlated to it as the handler does. */
function answerRemoval(type: string, payload: unknown): void {
  const request = sent('frozen:remove');
  if (!request) throw new Error("no 'frozen:remove' was sent");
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

/** Answer the last `requestType` the card sent, correlated to it as the extension does. */
function answer(requestType: string, type: string, payload: unknown): void {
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

/**
 * Answer what fires as the removal and its sweep delete: nothing, read on the
 * load's objects and on `takes`, as the confirmation waits for before a sweep
 * can be confirmed.
 */
function answerWhatFires(takes: readonly string[]): void {
  answer('frozen:remove:automation', 'frozen:remove:automation:response', {
    loadedAt: LOADED.loadedAt,
    automation: { objectsRead: [], objects: [], unread: [] },
    steps: { setToDraft: [], delete: ['Contact', 'Account', ...takes] },
  });
}

/** Open the confirmation and type the org's name into it. */
function confirmRemoval(options: { includeChanged?: boolean } = {}): void {
  fireEvent.click(screen.getByTestId('frozen-removal-remove'));
  if (options.includeChanged) {
    fireEvent.click(screen.getByTestId('frozen-removal-include-changed'));
  }
  fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
  fireEvent.click(screen.getByTestId('danger-confirm-btn'));
}

describe('FrozenLoadRemoval', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useOrgStore.setState({ orgs: [DEV] });
  });

  it('shows nothing when no load wrote a mapping', () => {
    const { container } = render(<FrozenLoadRemoval records={undefined} onAnswered={vi.fn()} />);
    expect(container.textContent).toBe('');
  });

  it('names the last load and offers to remove what it created', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);

    expect(screen.getByTestId('frozen-removal-loaded').textContent).toMatch(
      /^Loaded into DEV-SANDBOX on 2026-09-24 \d\d:\d\d$/,
    );
    expect(screen.getByTestId('frozen-removal-remove').textContent).toBe(
      'Delete the records this load created',
    );
  });

  it('names the org and the records per object, and keeps the linked ones', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);

    fireEvent.click(screen.getByTestId('frozen-removal-remove'));

    const dialog = screen.getByRole('dialog');
    expect(screen.getByTestId('danger-title').textContent).toBe(
      "Delete this load's records from DEV-SANDBOX",
    );
    expect(dialog.textContent).toContain(
      'Records the load linked to or reused, which DEV-SANDBOX already held, are kept',
    );
    expect(
      within(screen.getByTestId('forge-removal-plan'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Contact: 2 records', 'Account: 1 record']);
    expect(screen.getByTestId('forge-removal-linked').textContent).toBe('1 linked record is kept.');
    // Nothing leaves before the org's name is typed.
    expect(sent('frozen:remove')).toBeUndefined();
  });

  it('says, before anything goes, that after a reload it takes what earlier loads created and the reload kept', () => {
    // A reload keeps as its own the records earlier loads created that it
    // finds again, and its removal takes them: the card spoke only of the
    // records "this load created".
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);

    fireEvent.click(screen.getByTestId('frozen-removal-remove'));

    expect(screen.getByRole('dialog').textContent).toContain(
      'After a reload, these include the records earlier loads created that the reload found ' +
        'again and kept as its own.',
    );
  });

  it('sends the load, never its records, once the org name is typed', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);

    confirmRemoval();

    expect(sent('frozen:remove')?.payload).toEqual({
      targetOrgId: 'org-dev',
      loadedAt: '2026-09-24T10:05:00.000Z',
    });
  });

  it('offers a sweep never ticked unasked, and lists what it would take once ticked', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);

    fireEvent.click(screen.getByTestId('frozen-removal-remove'));
    const toggle = screen.getByTestId('frozen-removal-sweep-toggle') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(sent('frozen:remove:sweep')).toBeUndefined();

    fireEvent.click(toggle);
    expect(sent('frozen:remove:sweep')?.payload).toEqual({
      targetOrgId: 'org-dev',
      loadedAt: '2026-09-24T10:05:00.000Z',
    });
    expect(screen.getByTestId('frozen-sweep-loading').textContent).toBe(
      "Reading what DEV-SANDBOX's automation created during the load…",
    );
    answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
      loadedAt: '2026-09-24T10:05:00.000Z',
      listing: {
        looked: ['Contact', 'Task'],
        found: [{ objectApiName: 'Task', count: 3, names: ['Call'], overBound: false }],
        unread: [],
        handWork: [],
      },
    });

    expect(screen.getByTestId('forge-sweep-found-Task').textContent).toContain('Task: 3 records');
  });

  describe('what the target runs as the load is taken back', () => {
    const LOADED_AT = '2026-09-24T10:05:00.000Z';
    const AUTOMATION: ForgeTargetAutomation = {
      objectsRead: ['Contact', 'Account', 'Order'],
      objects: [
        {
          objectApiName: 'Order',
          flows: [
            {
              apiName: 'Order_Update',
              label: 'Order update',
              timing: 'afterSave',
              startsOn: 'update',
              condition: 'read',
              permissions: [],
            },
          ],
          triggers: [],
        },
        {
          objectApiName: 'Contact',
          flows: [
            {
              apiName: 'Contact_Audit',
              label: 'Contact audit',
              timing: 'afterSave',
              startsOn: 'delete',
              condition: 'read',
              permissions: [],
            },
          ],
          triggers: [{ name: 'AccountGuard', events: ['beforeDelete'] }],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 6,
    } as unknown as ForgeTargetAutomation;
    const STEPS = { setToDraft: ['Order'], delete: ['Contact', 'Account', 'Order'] };
    /** The Flow on the contact goes quiet for the holder of a set the org holds. */
    const MUTABLE = {
      ...AUTOMATION,
      objects: AUTOMATION.objects.map((object) =>
        object.objectApiName === 'Contact'
          ? {
              ...object,
              flows: object.flows.map((flow) => ({
                ...flow,
                permissions: [{ name: 'Skip_Audit', bypass: true, held: false }],
              })),
            }
          : object,
      ),
      bypassGrants: [
        {
          permission: 'Skip_Audit',
          permissionSets: [{ name: 'Audit_Bypass', label: 'Audit bypass', grants: 1 }],
        },
      ],
    } as unknown as ForgeTargetAutomation;
    /** What the sweep would take: a task of the load, and an asset that came late. */
    const LISTING = {
      looked: ['Account', 'Asset', 'Task'],
      found: [
        {
          objectApiName: 'Asset',
          count: 1,
          names: [],
          classes: { made: 0, madeOver: 0, late: 1, untied: 0 },
        },
        {
          objectApiName: 'Task',
          count: 1,
          names: [],
          classes: { made: 1, madeOver: 0, late: 0, untied: 0 },
        },
      ],
      unread: [],
      handWork: [],
      late: [{ objectApiName: 'Asset', count: 1 }],
      untied: { objects: [] },
    };

    it('asks for it by the load alone as the confirmation opens, and lists it step by step before the org name is typed', () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      expect(sent('frozen:remove:automation')).toBeUndefined();

      fireEvent.click(screen.getByTestId('frozen-removal-remove'));

      expect(sent('frozen:remove:automation')?.payload).toEqual({
        targetOrgId: 'org-dev',
        loadedAt: LOADED_AT,
      });
      expect(screen.getByTestId('frozen-removal-automation-loading').textContent).toBe(
        "Reading what DEV-SANDBOX runs as this load's records are deleted…",
      );
      answer('frozen:remove:automation', 'frozen:remove:automation:response', {
        loadedAt: LOADED_AT,
        automation: AUTOMATION,
        steps: STEPS,
      });

      const section = screen.getByTestId('frozen-removal-automation');
      expect(within(section).getByRole('heading').textContent).toBe(
        "What DEV-SANDBOX runs as this load's records are deleted",
      );
      expect(
        within(section)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual([
        'Order: Flow: Order update · as the removal sets it back to Draft to delete it',
        'Contact: Apex trigger: AccountGuard · before delete',
        'Contact: Flow: Contact audit · after delete',
      ]);
      expect(sent('frozen:remove')).toBeUndefined();
    });

    it('says when nothing fires, and offers no box', () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      fireEvent.click(screen.getByTestId('frozen-removal-remove'));

      answer('frozen:remove:automation', 'frozen:remove:automation:response', {
        loadedAt: LOADED_AT,
        automation: { ...AUTOMATION, objects: [] },
        steps: STEPS,
      });

      expect(screen.getByTestId('frozen-removal-automation-none').textContent).toBe(
        "Nothing DEV-SANDBOX automates runs as this load's records are deleted.",
      );
      expect(screen.queryByTestId('frozen-removal-automation-mute')).toBeNull();
    });

    it('says a read that failed, and reads again when asked', () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      fireEvent.click(screen.getByTestId('frozen-removal-remove'));

      answer('frozen:remove:automation', 'frozen:remove:automation:error', {
        message: 'REQUEST_LIMIT_EXCEEDED',
        code: 'AUTOMATION_ERROR',
        retryable: true,
      });

      expect(screen.getByTestId('frozen-removal-automation-error').textContent).toBe(
        "What DEV-SANDBOX runs as this load's records are deleted could not be read: REQUEST_LIMIT_EXCEEDED",
      );
      const first = sent('frozen:remove:automation')?.id;
      fireEvent.click(screen.getByTestId('frozen-removal-automation-read-again'));
      expect(sent('frozen:remove:automation')?.id).not.toBe(first);
    });

    it('reads what fires on what the sweep’s list takes, what is ticked under it, and on the load’s objects alone once it is unticked', () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      fireEvent.click(screen.getByTestId('frozen-removal-remove'));
      fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
      answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
        loadedAt: LOADED_AT,
        listing: LISTING,
      });

      expect(sent('frozen:remove:automation')?.payload).toEqual({
        targetOrgId: 'org-dev',
        loadedAt: LOADED_AT,
        sweptObjects: ['Task'],
      });

      fireEvent.click(screen.getByTestId('forge-sweep-late-tick'));
      expect(sent('frozen:remove:automation')?.payload).toMatchObject({
        sweptObjects: ['Asset', 'Task'],
      });

      fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
      expect(sent('frozen:remove:automation')?.payload).toEqual({
        targetOrgId: 'org-dev',
        loadedAt: LOADED_AT,
      });
    });

    it('lists what it takes for each other load it sweeps, by the load’s date, and reads what fires on what they take too', () => {
      // Run for real, the tasks a reload's sweep left of a load it replaced
      // were reached by no removal: the removal sweeps that load too.
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      fireEvent.click(screen.getByTestId('frozen-removal-remove'));
      fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
      answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
        loadedAt: LOADED_AT,
        listing: LISTING,
        otherLoads: [
          {
            loadedAt: '2026-09-23T10:05:00.000Z',
            listing: {
              looked: ['Note', 'Task'],
              found: [
                {
                  objectApiName: 'Note',
                  count: 2,
                  names: ['Follow-up'],
                  classes: { made: 2, madeOver: 0, late: 0, untied: 0 },
                },
              ],
              unread: [],
              handWork: [],
              untied: { objects: [] },
            },
          },
        ],
      });

      const other = screen.getByTestId('frozen-removal-sweep-other-load');
      expect(other.textContent).toMatch(/^For the load of 2026-09-23 \d\d:\d\d/);
      expect(within(other).getByTestId('forge-sweep-found-Note').textContent).toContain(
        'Note: 2 records',
      );
      expect(sent('frozen:remove:automation')?.payload).toEqual({
        targetOrgId: 'org-dev',
        loadedAt: LOADED_AT,
        sweptObjects: ['Task', 'Note'],
      });
    });

    describe('a sweep ticked with it', () => {
      const confirmButton = () => screen.getByTestId('danger-confirm-btn') as HTMLButtonElement;

      /** The confirmation open, nothing firing on the load's objects, its sweep ticked and the org's name typed. */
      function tickTheSweep(): void {
        render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
        fireEvent.click(screen.getByTestId('frozen-removal-remove'));
        answer('frozen:remove:automation', 'frozen:remove:automation:response', {
          loadedAt: LOADED_AT,
          automation: { ...AUTOMATION, objects: [] },
          steps: STEPS,
        });
        fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
        fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      }

      it('cannot be confirmed before its list is read, nor once that read failed: unticked, the removal can', () => {
        // The automation section read the load's objects alone, said nothing
        // ran, and the typed name sent a sweep whose tasks fired their flows.
        tickTheSweep();

        expect(confirmButton().disabled).toBe(true);
        expect(screen.getByTestId('danger-held').textContent).toBe(
          'Waiting for what the sweep deletes, and for what DEV-SANDBOX runs as it deletes it: the removal can be confirmed once both are read.',
        );
        answer('frozen:remove:sweep', 'frozen:remove:sweep:error', {
          message: 'REQUEST_LIMIT_EXCEEDED',
          code: 'SWEEP_ERROR',
          retryable: true,
        });
        expect(confirmButton().disabled).toBe(true);
        expect(screen.getByTestId('danger-held').textContent).toBe(
          'What the sweep would delete could not be read, nor what DEV-SANDBOX runs as it deletes it: a removal with this sweep cannot be confirmed.',
        );
        fireEvent.click(confirmButton());
        expect(sent('frozen:remove')).toBeUndefined();

        fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
        expect(screen.queryByTestId('danger-held')).toBeNull();
        fireEvent.click(confirmButton());
        expect(sent('frozen:remove')?.payload).toEqual({
          targetOrgId: 'org-dev',
          loadedAt: LOADED_AT,
        });
      });

      it('cannot be confirmed until what fires on what it takes is read, the last read having said nothing ran', () => {
        tickTheSweep();
        answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
          loadedAt: LOADED_AT,
          listing: LISTING,
        });

        expect(sent('frozen:remove:automation')?.payload).toMatchObject({ sweptObjects: ['Task'] });
        expect(confirmButton().disabled).toBe(true);
        answer('frozen:remove:automation', 'frozen:remove:automation:response', {
          loadedAt: LOADED_AT,
          automation: { ...AUTOMATION, objects: [] },
          steps: { setToDraft: ['Order'], delete: ['Contact', 'Account', 'Order', 'Task'] },
        });

        expect(screen.queryByTestId('danger-held')).toBeNull();
        fireEvent.click(confirmButton());
        expect(sent('frozen:remove')?.payload).toEqual({
          targetOrgId: 'org-dev',
          loadedAt: LOADED_AT,
          sweep: true,
        });
      });

      it('can be confirmed once the read of what it takes failed: the section says it', () => {
        tickTheSweep();
        answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
          loadedAt: LOADED_AT,
          listing: LISTING,
        });
        answer('frozen:remove:automation', 'frozen:remove:automation:error', {
          message: 'REQUEST_LIMIT_EXCEEDED',
          code: 'AUTOMATION_ERROR',
          retryable: true,
        });

        expect(screen.getByTestId('frozen-removal-automation-error')).toBeTruthy();
        expect(confirmButton().disabled).toBe(false);
      });
    });

    it('offers the box that mutes it once a set silences something, and says what still runs', () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      fireEvent.click(screen.getByTestId('frozen-removal-remove'));
      answer('frozen:remove:automation', 'frozen:remove:automation:response', {
        loadedAt: LOADED_AT,
        automation: MUTABLE,
        steps: STEPS,
      });

      expect(
        screen.getByTestId('frozen-removal-automation-mute-silenced-Contact').textContent,
      ).toBe('Contact: Flow: Contact audit · bypass Skip_Audit');
      expect(screen.getByTestId('frozen-removal-automation-mute-still-runs').textContent).toContain(
        'Contact: Apex trigger: AccountGuard',
      );
    });

    it('sends the removal muted once ticked, and takes the box back at the next confirmation', () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      fireEvent.click(screen.getByTestId('frozen-removal-remove'));
      answer('frozen:remove:automation', 'frozen:remove:automation:response', {
        loadedAt: LOADED_AT,
        automation: MUTABLE,
        steps: STEPS,
      });
      fireEvent.click(screen.getByTestId('frozen-removal-automation-mute-toggle'));

      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sent('frozen:remove')?.payload).toEqual({
        targetOrgId: 'org-dev',
        loadedAt: LOADED_AT,
        muteAutomation: true,
      });

      answerRemoval('frozen:remove:response', { result: PARTIAL, operationId: 'op-1' });
      fireEvent.click(screen.getByTestId('frozen-removal-remove'));
      answer('frozen:remove:automation', 'frozen:remove:automation:response', {
        loadedAt: LOADED_AT,
        automation: MUTABLE,
        steps: STEPS,
      });
      expect(
        (screen.getByTestId('frozen-removal-automation-mute-toggle') as HTMLInputElement).checked,
      ).toBe(false);
    });

    it('shows what the removal muted, under its result', () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      confirmRemoval();

      answerRemoval('frozen:remove:response', {
        result: {
          ...PARTIAL,
          mutedAutomation: {
            state: 'muted',
            assigned: ['Audit_Bypass'],
            held: [],
            permissions: ['Skip_Audit'],
            silenced: [],
            stillRan: [],
            released: true,
          },
        },
        operationId: 'op-1',
      });

      expect(screen.getByTestId('forge-removal-result-muted')).toBeTruthy();
    });
  });

  it("does not present as a success a removal whose sweep failed, the load's records gone", () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
    confirmRemoval();

    answerRemoval('frozen:remove:response', {
      result: {
        status: 'partial',
        includeChanged: false,
        finishedAt: '2026-09-24T11:00:00.000Z',
        objects: [
          {
            objectApiName: 'Contact',
            planned: 2,
            deleted: 2,
            alreadyGone: 0,
            keptChanged: 0,
            keptDependents: 0,
            refused: 0,
            heldBy: [],
            unchecked: [],
            reasons: [],
          },
        ],
        sweep: {
          status: 'failure',
          objects: [
            {
              objectApiName: 'Asset',
              found: 1,
              deleted: 0,
              alreadyGone: 0,
              keptChanged: 0,
              refused: 1,
              reasons: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no'],
            },
          ],
          unread: [],
          handWork: [],
        },
      },
      operationId: 'op-1',
    });

    const result = screen.getByTestId('forge-removal-result');
    expect(within(result).getAllByRole('heading')[0]?.textContent).toBe(
      'No record this load created is left in DEV-SANDBOX, but the sweep did not delete all it was asked to, as listed below.',
    );
    expect(within(result).getAllByRole('heading')[0]?.className).toContain('text-status-warning');
    expect(screen.getByTestId('forge-sweep-result').textContent).toContain(
      'FIELD_CUSTOM_VALIDATION_EXCEPTION',
    );
  });

  it('says what its sweep took and left for each other load it swept, under its result', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
    confirmRemoval();

    answerRemoval('frozen:remove:response', {
      result: {
        status: 'partial',
        includeChanged: false,
        finishedAt: '2026-09-24T11:00:00.000Z',
        objects: [],
        sweep: { status: 'success', objects: [], unread: [], handWork: [] },
        otherLoadSweeps: [
          {
            loadedAt: '2026-09-23T10:05:00.000Z',
            result: {
              status: 'failure',
              objects: [],
              unread: [],
              handWork: [],
              left: [
                {
                  class: 'untied',
                  objects: [{ objectApiName: 'Task', count: 30 }],
                  option: '--sweep-untied',
                  refusal: 'Another run of this machine wrote to the target in this run’s window.',
                },
              ],
            },
          },
        ],
      },
      operationId: 'op-1',
    });

    const others = screen.getByTestId('frozen-removal-other-sweeps');
    expect(others.textContent).toMatch(/^What the sweep did for the load of 2026-09-23 \d\d:\d\d/);
    expect(within(others).getByTestId('forge-sweep-result').textContent).toContain(
      'The sweep deleted nothing from DEV-SANDBOX.',
    );
    expect(within(others).getByTestId('forge-sweep-left-untied').textContent).toContain(
      'Another run of this machine',
    );
  });

  /** What the sweep lists of the load: what it takes, what came late, what is tied to nothing. */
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
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
    fireEvent.click(screen.getByTestId('frozen-removal-remove'));
    expect(screen.getByTestId('danger-confirm-btn').textContent).toBe('Delete 3 records');
    fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
    answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
      loadedAt: LOADED.loadedAt,
      listing: TOLD_LISTING,
    });

    expect(screen.getByTestId('forge-sweep-takes').textContent).toContain('deletes 1 record');
    expect(screen.getByTestId('forge-sweep-stays')).toBeTruthy();
    fireEvent.click(screen.getByTestId('forge-sweep-untied-tick'));
    answerWhatFires(['Task']);
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sent('frozen:remove')?.payload).toEqual({
      targetOrgId: 'org-dev',
      loadedAt: LOADED.loadedAt,
      sweep: true,
      sweepUntied: true,
    });
  });

  it('says in the page’s language why what is tied to nothing, or the whole list, is refused', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      fireEvent.click(screen.getByTestId('frozen-removal-remove'));
      fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
      answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
        loadedAt: LOADED.loadedAt,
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
      fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
      fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
      answer('frozen:remove:sweep', 'frozen:remove:sweep:error', {
        message: 'No load into this org was recorded in this sas: there is nothing to sweep.',
        code: 'NO_LOAD',
        retryable: false,
      });
      expect((await screen.findByTestId('frozen-sweep-error')).textContent).toContain(
        fr.frozen.refusal.noLoad.explanation,
      );
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });

  it('says what a sweep asked with a reload cannot list, another load recorded since', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(
        <FrozenReloadSweep
          orgId={LOADED.orgId}
          loadedAt={LOADED.loadedAt}
          org="DEV"
          ticks={{}}
          onTicksChange={vi.fn()}
          onListings={vi.fn()}
        />,
      );
      answer('frozen:remove:sweep', 'frozen:remove:sweep:error', {
        message: 'Another load was recorded since this one was shown.',
        code: 'LOAD_CHANGED',
        retryable: false,
      });

      expect((await screen.findByTestId('frozen-reload-sweep-error')).textContent).toContain(
        fr.frozen.load.reloadConfirm.loadChanged,
      );
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });

  it('keeps what is tied to nothing, with the extension’s words, when taking it is refused', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
    fireEvent.click(screen.getByTestId('frozen-removal-remove'));
    fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
    answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
      loadedAt: LOADED.loadedAt,
      listing: {
        ...TOLD_LISTING,
        untied: { ...TOLD_LISTING.untied, refusal: 'Another run of this machine wrote.' },
      },
    });

    expect((screen.getByTestId('forge-sweep-untied-tick') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId('forge-sweep-untied-refused').textContent).toContain(
      'Another run of this machine wrote.',
    );
  });

  describe('a removal that left records for what the automation made', () => {
    const HELD: FrozenRemovalResult = {
      ...PARTIAL,
      objects: [
        {
          ...PARTIAL.objects[1]!,
          heldBy: ['FeedItem'],
          heldByAutomation: 1,
          automationHolders: ['FeedItem'],
        },
      ],
    };

    it('names it in a load’s words, and proposes the sweep ticked by that gesture', () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      confirmRemoval();
      answerRemoval('frozen:remove:response', { result: HELD, operationId: 'req' });

      expect(screen.getByTestId('forge-removal-held-by-automation').textContent).toContain(
        '1 record of this load was kept for records created under it during the load',
      );
      expect(sent('frozen:remove:sweep')).toBeUndefined();
      fireEvent.click(screen.getByTestId('forge-removal-take-back-made'));

      expect((screen.getByTestId('frozen-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
        true,
      );
      expect(sent('frozen:remove:sweep')?.payload).toEqual({
        targetOrgId: 'org-dev',
        loadedAt: LOADED.loadedAt,
      });
      answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
        loadedAt: LOADED.loadedAt,
        listing: TOLD_LISTING,
      });
      answerWhatFires(['Task']);
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      expect(sent('frozen:remove')?.payload).toEqual({
        targetOrgId: 'org-dev',
        loadedAt: LOADED.loadedAt,
        sweep: true,
      });
    });

    it('proposes no sweep while a load runs from the page', () => {
      const { rerender } = render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      confirmRemoval();
      answerRemoval('frozen:remove:response', { result: HELD, operationId: 'req' });

      rerender(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} busy />);

      expect(screen.getByTestId('forge-removal-held-by-automation')).toBeTruthy();
      expect(screen.queryByTestId('forge-removal-take-back-made')).toBeNull();
    });
  });

  it('asks for the sweep with the removal when it is ticked', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);

    fireEvent.click(screen.getByTestId('frozen-removal-remove'));
    fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
    answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
      loadedAt: LOADED.loadedAt,
      listing: TOLD_LISTING,
    });
    answerWhatFires(['Task']);
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sent('frozen:remove')?.payload).toMatchObject({ sweep: true });
  });

  it('asks for the records changed since the load too when the box is ticked', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);

    confirmRemoval({ includeChanged: true });

    expect(sent('frozen:remove')?.payload).toMatchObject({ includeChanged: true });
  });

  it('shows what the removal did per object, and reads the status again once', () => {
    const onAnswered = vi.fn();
    const { rerender } = render(<FrozenLoadRemoval records={LOADED} onAnswered={onAnswered} />);
    confirmRemoval();

    answerRemoval('frozen:remove:response', { result: PARTIAL, operationId: 'frozen-remove-7' });

    const result = screen.getByTestId('forge-removal-result');
    expect(within(result).getByRole('heading').textContent).toBe(
      'Records this load created were deleted from DEV-SANDBOX; the others stay, as listed.',
    );
    expect(screen.getByTestId('forge-removal-result-Contact').textContent).toBe(
      'Contact: 1 deleted · 1 kept, changed since the load',
    );
    // A page that hands a new callback on every render is still asked once.
    rerender(<FrozenLoadRemoval records={LOADED} onAnswered={() => onAnswered()} />);
    rerender(<FrozenLoadRemoval records={LOADED} onAnswered={() => onAnswered()} />);
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it('shows a refusal of the whole removal under the load', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
    confirmRemoval();

    answerRemoval('frozen:remove:error', {
      message: 'The target org was refreshed after the load',
      code: 'TARGET_REFRESHED',
      retryable: false,
    });

    expect(screen.getByTestId('frozen-removal-error').textContent).toContain(
      'refreshed after the load',
    );
  });

  it('says a refusal of its own in the panel’s language, what it asks of the host’s English gone', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      confirmRemoval();

      answerRemoval('frozen:remove:error', {
        message: 'Another load was recorded since this one was shown, and nothing was deleted.',
        code: 'LOAD_CHANGED',
        retryable: false,
      });

      expect((await screen.findByTestId('frozen-removal-error')).textContent).toContain(
        fr.frozen.refusal.loadChanged.explanation,
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says a load being deleted already as that, never as a run sent twice', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
    confirmRemoval();

    answerRemoval('frozen:remove:error', {
      message: 'The records of this load are being deleted already.',
      code: 'DUPLICATE',
      retryable: false,
    });

    const said = screen.getByTestId('frozen-removal-error').textContent ?? '';
    expect(said).toContain('is being deleted already: a second removal would ask');
    expect(said).not.toContain('within a minute of writing');
  });

  it('keeps what the org answered, which is not the panel’s to say', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
    confirmRemoval();

    answerRemoval('frozen:remove:error', {
      message: 'INVALID_SESSION_ID: Session expired or invalid',
      code: 'REMOVE_ERROR',
      retryable: true,
    });

    expect(screen.getByTestId('frozen-removal-error').textContent).toContain('INVALID_SESSION_ID');
  });

  it('says a removal Production Guard refused in the panel’s language, with the guard’s reason, not the English sentence', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    try {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      confirmRemoval();

      answerRemoval('frozen:remove:error', {
        message: 'Operation blocked by Production Guard: delete is not allowed on production',
        code: 'GUARD_BLOCKED',
        retryable: false,
      });

      const banner = screen.getByTestId('frozen-removal-error').textContent ?? '';
      expect(banner).toContain(
        "Production Guard a refusé cette opération, et rien n'a été modifié dans l'org.",
      );
      expect(banner).toContain('delete is not allowed on production');
      expect(banner).not.toContain('Operation blocked by Production Guard');
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('reads the status again once when a removal is refused', () => {
    // Refused for a load recorded since it was shown, the card went on
    // offering the one it showed, and nothing read the status again.
    const onAnswered = vi.fn();
    const { rerender } = render(<FrozenLoadRemoval records={LOADED} onAnswered={onAnswered} />);
    confirmRemoval();

    answerRemoval('frozen:remove:error', {
      message: 'Another load was recorded since this one was shown, and nothing was deleted.',
      code: 'LOAD_CHANGED',
      retryable: false,
    });

    rerender(<FrozenLoadRemoval records={LOADED} onAnswered={() => onAnswered()} />);
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it('does not offer it twice: a load whose records were removed says when', () => {
    render(
      <FrozenLoadRemoval
        records={{
          ...LOADED,
          created: [],
          removed: {
            removedAt: '2026-09-24T11:00:00.000Z',
            deleted: 3,
            alreadyGone: 0,
            kept: 0,
            refused: 0,
          },
        }}
        onAnswered={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('frozen-removal-remove')).toBeNull();
    expect(screen.getByTestId('forge-removal-mark').textContent).toMatch(
      /^Records deleted on 2026-09-24 \d\d:\d\d: 3 deleted$/,
    );
  });

  describe('a load whose records all went', () => {
    const LOADED_AT = '2026-09-24T10:05:00.000Z';
    const GONE: FrozenLoadRecordsInfo = {
      ...LOADED,
      created: [],
      removed: {
        removedAt: '2026-09-24T11:00:00.000Z',
        deleted: 3,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      },
    };
    /** What the sweep's list answers: what the automation made, by object. */
    const listing = (objectApiName: string) => ({
      loadedAt: LOADED_AT,
      listing: {
        looked: [objectApiName],
        found: [
          {
            objectApiName,
            count: 1,
            names: ['Risk'],
            classes: { made: 1, madeOver: 0, late: 0, untied: 0 },
          },
        ],
        unread: [],
        handWork: [],
      },
    });

    it('offers the sweep alone, ticked by that gesture, and sends it once the org name is typed', () => {
      render(<FrozenLoadRemoval records={GONE} onAnswered={vi.fn()} />);

      fireEvent.click(screen.getByTestId('frozen-removal-sweep-alone'));
      expect(screen.queryByTestId('frozen-removal-sweep-toggle')).toBeNull();
      expect(sent('frozen:remove:sweep')?.payload).toEqual({
        targetOrgId: 'org-dev',
        loadedAt: LOADED_AT,
      });
      answer('frozen:remove:sweep', 'frozen:remove:sweep:response', listing('Asset'));
      expect(screen.getByTestId('danger-confirm-btn').textContent).toContain(
        'Delete the records of the sweep',
      );
      answerWhatFires(['Asset']);
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sent('frozen:remove')?.payload).toEqual({
        targetOrgId: 'org-dev',
        loadedAt: LOADED_AT,
        sweep: true,
      });
    });

    it("says it deletes what the sweep takes, never the load's records, which went", () => {
      // Its confirmation kept the removal's words: the load's records to
      // delete, and "the removal of … left these records:" over no record.
      render(<FrozenLoadRemoval records={GONE} onAnswered={vi.fn()} />);

      fireEvent.click(screen.getByTestId('frozen-removal-sweep-alone'));

      expect(screen.getByTestId('danger-title').textContent).toBe(
        'Delete from DEV-SANDBOX what its automation created for this load',
      );
      expect(screen.getByRole('dialog').textContent).toContain(
        'Nothing this load created is left in DEV-SANDBOX. This deletes only the records of the sweep below:',
      );
      // The load's records went: nothing is said of which of them stay.
      expect(screen.getByRole('dialog').textContent).not.toContain('To keep one of those records');
      expect(screen.queryByTestId('forge-removal-left-by')).toBeNull();
      expect(screen.queryByTestId('forge-removal-plan')).toBeNull();
    });

    it('reads what fires on what the sweep’s list takes alone, never on the load, whose records went', () => {
      render(<FrozenLoadRemoval records={GONE} onAnswered={vi.fn()} />);

      fireEvent.click(screen.getByTestId('frozen-removal-sweep-alone'));
      expect(sent('frozen:remove:automation')).toBeUndefined();
      answer('frozen:remove:sweep', 'frozen:remove:sweep:response', listing('Asset'));

      expect(sent('frozen:remove:automation')?.payload).toEqual({
        targetOrgId: 'org-dev',
        loadedAt: LOADED_AT,
        sweptObjects: ['Asset'],
      });
    });

    it('offers no sweep of a load that created nothing, of an org gone, or while a load runs', () => {
      const { rerender } = render(
        <FrozenLoadRemoval records={{ ...LOADED, created: [] }} onAnswered={vi.fn()} />,
      );
      expect(screen.queryByTestId('frozen-removal-sweep-alone')).toBeNull();

      rerender(<FrozenLoadRemoval records={GONE} onAnswered={vi.fn()} busy />);
      expect((screen.getByTestId('frozen-removal-sweep-alone') as HTMLButtonElement).disabled).toBe(
        true,
      );

      useOrgStore.setState({ orgs: [] });
      rerender(<FrozenLoadRemoval records={GONE} onAnswered={vi.fn()} />);
      expect(screen.queryByTestId('frozen-removal-sweep-alone')).toBeNull();
    });
  });

  describe('once a removal left records in the org', () => {
    /** The first removal deleted a contact, and kept the other, changed since, and its account. */
    const PARTLY_REMOVED: FrozenLoadRecordsInfo = {
      ...LOADED,
      created: [
        { objectApiName: 'Contact', count: 1 },
        { objectApiName: 'Account', count: 1 },
      ],
      removed: {
        removedAt: '2026-09-24T11:00:00.000Z',
        deleted: 1,
        alreadyGone: 0,
        kept: 2,
        refused: 0,
      },
    };

    it('says what that removal did, and offers to remove what it left', () => {
      render(<FrozenLoadRemoval records={PARTLY_REMOVED} onAnswered={vi.fn()} />);

      expect(screen.getByTestId('forge-removal-mark').textContent).toMatch(
        /^Records deleted on 2026-09-24 \d\d:\d\d: 1 deleted · 2 kept$/,
      );
      expect(screen.getByTestId('frozen-removal-remove').textContent).toBe(
        "Delete what is left of this load's records",
      );
    });

    it('names only what is left in its confirmation, and which removal left it', () => {
      render(<FrozenLoadRemoval records={PARTLY_REMOVED} onAnswered={vi.fn()} />);

      fireEvent.click(screen.getByTestId('frozen-removal-remove'));

      expect(screen.getByTestId('forge-removal-left-by').textContent).toMatch(
        /^The removal of 2026-09-24 \d\d:\d\d left these records:$/,
      );
      expect(
        within(screen.getByTestId('forge-removal-plan'))
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['Contact: 1 record', 'Account: 1 record']);
    });

    it('sends the load, and says of the answer that it picked up where that removal left off', () => {
      render(<FrozenLoadRemoval records={PARTLY_REMOVED} onAnswered={vi.fn()} />);
      confirmRemoval({ includeChanged: true });

      expect(sent('frozen:remove')?.payload).toEqual({
        targetOrgId: 'org-dev',
        loadedAt: '2026-09-24T10:05:00.000Z',
        includeChanged: true,
      });
      answerRemoval('frozen:remove:response', {
        operationId: 'frozen-remove-8',
        result: {
          ...PARTIAL,
          status: 'success',
          includeChanged: true,
          leftBy: '2026-09-24T11:00:00.000Z',
          objects: [
            { ...PARTIAL.objects[0], planned: 1, deleted: 1, keptChanged: 0 },
            { ...PARTIAL.objects[1], deleted: 1, keptDependents: 0, heldBy: [] },
          ],
        },
      });

      expect(screen.getByTestId('forge-removal-result-left-by').textContent).toMatch(
        /^Picked up where the removal of 2026-09-24 \d\d:\d\d left off\.$/,
      );
    });
  });

  it('says why a load recorded before loads kept what they created can neither be removed nor reloaded', () => {
    render(
      <FrozenLoadRemoval
        records={{ ...LOADED, created: [], linked: 0, recorded: false }}
        onAnswered={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('frozen-removal-remove')).toBeNull();
    // A reload replaces the loads before it, and is refused for this one.
    expect(screen.getByTestId('frozen-removal-not-recorded').textContent).toContain(
      'nor replaced by a reload, which would delete what someone changed since.',
    );
  });

  describe('a reload refused for the records it would leave', () => {
    const refusal = (onDismiss = vi.fn()) => ({
      message: 'A removal of the loads this reload replaces would leave 1 of their records.',
      onDismiss,
    });

    /** What the refusal read that stays of an object: `count`, but for what a tick takes of it. */
    const left = (
      objectApiName: string,
      count: number,
      takes: { withSweep?: number; withChanged?: number; withBoth?: number } = {},
    ) => {
      const { withSweep = count, withChanged = count } = takes;
      return {
        objectApiName,
        count,
        withSweep,
        withChanged,
        withBoth: takes.withBoth ?? Math.min(withSweep, withChanged),
      };
    };
    /** The question of the removal of the load but these, its answer to what stays being `objects`. */
    const askLeaving = (objects: Array<ReturnType<typeof left>>) => {
      const leaves = [{ loadedAt: LOADED.loadedAt, objects }];
      render(
        <FrozenLoadRemoval
          records={LOADED}
          onAnswered={vi.fn()}
          reloadRefusal={{ ...refusal(), leaves }}
        />,
      );
      fireEvent.click(screen.getByTestId('frozen-reload-take-back-leaving'));
    };
    /** What the question lists as deleted, what it lists as staying, and its button. */
    const listed = () => {
      const lines = (testId: string) =>
        LOADED.created.flatMap(({ objectApiName }) => {
          const line = screen.queryByTestId(`${testId}-${objectApiName}`)?.textContent;
          return line ? [line] : [];
        });
      return {
        goes: lines('forge-removal-plan'),
        stays: lines('frozen-removal-stays'),
        button: screen.getByTestId('danger-confirm-btn').textContent,
      };
    };

    it('says so above what the card offers, and opens the removal from it with the records changed since ticked', () => {
      const onDismiss = vi.fn();
      render(
        <FrozenLoadRemoval
          records={LOADED}
          onAnswered={vi.fn()}
          reloadRefusal={refusal(onDismiss)}
        />,
      );

      fireEvent.click(screen.getByTestId('frozen-reload-take-back'));
      const dialog = screen.getByRole('dialog');
      expect(
        (within(dialog).getByTestId('frozen-removal-include-changed') as HTMLInputElement).checked,
      ).toBe(true);
      expect(onDismiss).not.toHaveBeenCalled();
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sent('frozen:remove')?.payload).toEqual({
        targetOrgId: 'org-dev',
        loadedAt: LOADED.loadedAt,
        includeChanged: true,
      });
      expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('opens the removal that leaves the records changed since from the first way out, unticked, and sends it so', () => {
      const onDismiss = vi.fn();
      render(
        <FrozenLoadRemoval
          records={LOADED}
          onAnswered={vi.fn()}
          reloadRefusal={refusal(onDismiss)}
        />,
      );

      fireEvent.click(screen.getByTestId('frozen-reload-take-back-leaving'));
      expect(
        (screen.getByTestId('frozen-removal-include-changed') as HTMLInputElement).checked,
      ).toBe(false);
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sent('frozen:remove')?.payload).toEqual({
        targetOrgId: 'org-dev',
        loadedAt: LOADED.loadedAt,
      });
      expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('lists what stays apart from what goes, as the refusal read it, and counts on its button what goes alone', () => {
      // "Delete 3 records" over "Account: 1 record", the very one the refusal
      // said stays: nothing told the list of what goes from that of what stays.
      const leaves = [
        { loadedAt: LOADED.loadedAt, objects: [left('Account', 1, { withChanged: 0 })] },
        { loadedAt: '2026-09-23T10:05:00.000Z', objects: [left('Contact', 2)] },
      ];
      render(
        <FrozenLoadRemoval
          records={LOADED}
          onAnswered={vi.fn()}
          reloadRefusal={{ ...refusal(), leaves }}
        />,
      );

      fireEvent.click(screen.getByTestId('frozen-reload-take-back-leaving'));
      const plan = screen.getByTestId('forge-removal-plan');
      expect(screen.queryByTestId('forge-removal-plan-Account')).toBeNull();
      expect(screen.getByTestId('forge-removal-plan-Contact').textContent).toBe(
        'Contact: 2 records',
      );
      expect(within(plan).getByTestId('forge-removal-stays').textContent).toBe(
        'These stay in DEV-SANDBOX, as the refused reload said, with what was changed and ' +
          'added since:Account: 1 record',
      );
      expect(screen.getByTestId('danger-confirm-btn').textContent).toBe('Delete 2 records');

      // Included, they go: one list again, and the button counts them.
      fireEvent.click(screen.getByTestId('frozen-removal-include-changed'));
      expect(screen.getByTestId('forge-removal-plan-Account').textContent).toBe(
        'Account: 1 record',
      );
      expect(screen.queryByTestId('frozen-removal-stays-Account')).toBeNull();
      expect(screen.getByTestId('danger-confirm-btn').textContent).toBe('Delete 3 records');
    });

    it('says nothing is deleted when all that is left of the load stays', () => {
      render(
        <FrozenLoadRemoval
          records={LOADED}
          onAnswered={vi.fn()}
          reloadRefusal={{
            ...refusal(),
            leaves: [
              {
                loadedAt: LOADED.loadedAt,
                objects: LOADED.created.map(({ objectApiName, count }) =>
                  left(objectApiName, count, { withChanged: 0 }),
                ),
              },
            ],
          }}
        />,
      );

      fireEvent.click(screen.getByTestId('frozen-reload-take-back-leaving'));
      expect(screen.getByRole('dialog').textContent).toContain(
        'Deletes nothing from DEV-SANDBOX unless you include the records below: all that is ' +
          'left of this load stays.',
      );
      expect(screen.getByTestId('danger-confirm-btn').textContent).toBe('Confirm');
    });

    it('keeps among what stays, the sweep ticked alone, all that the sweep does not take', () => {
      // Ticking the sweep put an account someone had changed back among what
      // is deleted, and on the button: the sweep takes nothing of that.
      askLeaving([left('Account', 1, { withChanged: 0 })]);
      const asOpened = {
        goes: ['Contact: 2 records'],
        stays: ['Account: 1 record'],
        button: 'Delete 2 records',
      };
      expect(listed()).toEqual(asOpened);

      fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
      expect(listed()).toEqual({
        ...asOpened,
        button: 'Delete 2 records and those of the sweep',
      });
    });

    it('takes off what stays the records the sweep frees, and no other', () => {
      askLeaving([
        left('Contact', 2, { withSweep: 1, withChanged: 1, withBoth: 0 }),
        left('Account', 1, { withSweep: 0 }),
      ]);
      expect(listed()).toMatchObject({ goes: [], button: 'Confirm' });

      fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
      expect(listed()).toEqual({
        goes: ['Contact: 1 record', 'Account: 1 record'],
        stays: ['Contact: 1 record'],
        button: 'Delete 2 records and those of the sweep',
      });

      fireEvent.click(screen.getByTestId('frozen-removal-include-changed'));
      expect(listed()).toMatchObject({
        goes: ['Contact: 2 records', 'Account: 1 record'],
        stays: [],
      });
    });

    it('says of a record the user may not delete that it stays, whatever is ticked', () => {
      askLeaving([left('Contact', 1), left('Account', 1)]);
      const asOpened = {
        goes: ['Contact: 1 record'],
        stays: ['Contact: 1 record', 'Account: 1 record'],
        button: 'Delete 1 record',
      };
      expect(listed()).toEqual(asOpened);

      fireEvent.click(screen.getByTestId('frozen-removal-include-changed'));
      expect(listed()).toEqual(asOpened);
      expect(screen.getByTestId('forge-removal-stays').textContent).toContain(
        'These stay in DEV-SANDBOX all the same, because your user may not delete or read them, ' +
          'or because a record that stays depends on them:',
      );
    });

    it('offers no tick as a way to delete what none takes, when all that is left stays', () => {
      askLeaving(LOADED.created.map(({ objectApiName, count }) => left(objectApiName, count)));

      const said = screen.getByRole('dialog').textContent;
      expect(said).toContain(
        "Deletes none of this load's records from DEV-SANDBOX: all that is left of it stays.",
      );
      expect(said).not.toContain('unless you include the records below');
      expect(screen.getByTestId('danger-confirm-btn').textContent).toBe('Confirm');
    });

    it('keeps the records changed since out of a removal asked from its own button', () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} reloadRefusal={refusal()} />);

      fireEvent.click(screen.getByTestId('frozen-reload-take-back'));
      fireEvent.click(screen.getByTestId('danger-dismiss-btn'));
      fireEvent.click(screen.getByTestId('frozen-removal-remove'));

      expect(
        (screen.getByTestId('frozen-removal-include-changed') as HTMLInputElement).checked,
      ).toBe(false);
    });

    it('offers no take-back while a load runs, or for a load it cannot remove', () => {
      const { rerender } = render(
        <FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} busy reloadRefusal={refusal()} />,
      );
      expect(screen.queryByTestId('frozen-reload-take-back')).toBeNull();

      rerender(
        <FrozenLoadRemoval
          records={{ ...LOADED, created: [], recorded: false }}
          onAnswered={vi.fn()}
          reloadRefusal={refusal()}
        />,
      );
      expect(screen.queryByTestId('frozen-reload-take-back')).toBeNull();
      expect(screen.getByTestId('frozen-reload-cancel')).toBeTruthy();
    });
  });

  it('titles a load before the last one as one to remove, and offers to remove what it created', () => {
    render(<FrozenLoadRemoval records={{ ...LOADED, earlier: true }} onAnswered={vi.fn()} />);

    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(
      "Delete an earlier load's records",
    );
    expect(screen.getByTestId('frozen-removal-earlier').textContent).toBe(
      'A load before the last one: the loads after it left its records in DEV-SANDBOX.',
    );
    confirmRemoval();
    expect(sent('frozen:remove')?.payload).toEqual({
      targetOrgId: 'org-dev',
      loadedAt: '2026-09-24T10:05:00.000Z',
    });
  });

  it('titles the last load by what the card does with it: "Last load" said nothing of taking it back', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);

    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(
      "Delete the last load's records",
    );
    expect(screen.queryByTestId('frozen-removal-earlier')).toBeNull();
  });

  it('says so when the org the load wrote to is no longer registered', () => {
    useOrgStore.setState({ orgs: [] });
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);

    expect(screen.queryByTestId('frozen-removal-remove')).toBeNull();
    expect(screen.getByTestId('frozen-removal-org-gone')).toBeDefined();
  });

  it('says a load that created nothing has nothing to remove', () => {
    render(<FrozenLoadRemoval records={{ ...LOADED, created: [] }} onAnswered={vi.fn()} />);

    expect(screen.queryByTestId('frozen-removal-remove')).toBeNull();
    expect(screen.getByTestId('frozen-removal-nothing')).toBeDefined();
  });

  it('says which records the load created that no removal takes, the platform deleting none', () => {
    render(
      <FrozenLoadRemoval
        records={{ ...LOADED, keptByThePlatform: [{ objectApiName: 'BusinessHours', count: 1 }] }}
        onAnswered={vi.fn()}
      />,
    );

    expect(screen.getByTestId('frozen-removal-kept').textContent).toBe(
      'Kept in DEV-SANDBOX by any removal — the platform does not delete these records the load created: BusinessHours (1)',
    );
    // What a removal takes is still offered.
    expect(screen.getByTestId('frozen-removal-remove')).toBeDefined();
  });

  it('says it keeps them rather than that the load created nothing, when they are all it created', () => {
    render(
      <FrozenLoadRemoval
        records={{
          ...LOADED,
          created: [],
          keptByThePlatform: [{ objectApiName: 'BusinessHours', count: 1 }],
        }}
        onAnswered={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('frozen-removal-nothing')).toBeNull();
    expect(screen.queryByTestId('frozen-removal-remove')).toBeNull();
    expect(screen.getByTestId('frozen-removal-kept')).toBeDefined();
  });

  it('removes nothing while a load runs from the page', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} busy />);

    expect((screen.getByTestId('frozen-removal-remove') as HTMLButtonElement).disabled).toBe(true);
  });

  describe('cancelling the removal under way', () => {
    // Only Live Operations could stop a removal: the card said it was
    // removing, and offered nothing to stop it.

    /** A removal stopped after the contacts went: the account was not reached. */
    const CANCELLED: FrozenRemovalResult = {
      status: 'cancelled',
      includeChanged: false,
      finishedAt: '2026-09-24T11:00:00.000Z',
      objects: [
        {
          objectApiName: 'Contact',
          planned: 2,
          deleted: 2,
          alreadyGone: 0,
          keptChanged: 0,
          keptDependents: 0,
          refused: 0,
          heldBy: [],
          unchecked: [],
          reasons: [],
        },
      ],
    };

    beforeEach(() => {
      useNotificationStore.setState({ notifications: [] });
    });

    it('offers no cancel while no removal runs', () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);

      expect(screen.queryByTestId('frozen-removal-cancel')).toBeNull();
    });

    it('sends execution:abort with the id of the removal, says it is stopping, and is not offered twice', () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      confirmRemoval();
      const removalId = sent('frozen:remove')?.id;

      const cancel = screen.getByTestId('frozen-removal-cancel');
      expect(cancel.textContent).toBe('Stop the removal');
      fireEvent.click(cancel);

      expect(sent('execution:abort')?.payload).toEqual({ operationId: removalId });
      expect(screen.getByTestId('frozen-removal-cancel').getAttribute('aria-disabled')).toBe(
        'true',
      );
      expect(screen.getByTestId('frozen-removal-removing').textContent).toBe(
        'Stopping: the removal ends once the call under way is answered. What it deleted by then is listed; the rest stays in the org, and a later removal deletes it.',
      );
      fireEvent.click(screen.getByTestId('frozen-removal-cancel'));
      const aborts = mockPostMessage.mock.calls.filter(
        (call) => (call[0] as { payload: BaseMessage }).payload.type === 'execution:abort',
      );
      expect(aborts).toHaveLength(1);
    });

    it('says what went and what stays once the removal stopped, and reads the status again', () => {
      const onAnswered = vi.fn();
      render(<FrozenLoadRemoval records={LOADED} onAnswered={onAnswered} />);
      confirmRemoval();
      fireEvent.click(screen.getByTestId('frozen-removal-cancel'));
      answer('execution:abort', 'execution:abort:response', { success: true });

      answer('frozen:remove', 'frozen:remove:response', {
        result: CANCELLED,
        operationId: sent('frozen:remove')?.id,
      });

      const result = screen.getByTestId('forge-removal-result');
      expect(within(result).getByRole('heading').textContent).toBe(
        'Stopped before the end: what was done by then is listed, and the rest is still in DEV-SANDBOX.',
      );
      expect(screen.getByTestId('forge-removal-result-Contact').textContent).toBe(
        'Contact: 2 deleted',
      );
      expect(screen.queryByTestId('frozen-removal-cancel')).toBeNull();
      expect(onAnswered).toHaveBeenCalledTimes(1);
    });

    it('hands the keyboard to the line of the removal while it runs, then to its report', async () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      pressFromTheKeyboard(screen.getByTestId('frozen-removal-remove'));
      await confirmFromTheKeyboard(DEV.alias);
      expect(keyboardOn()).toBe('frozen-removal-removing');

      answer('frozen:remove', 'frozen:remove:response', {
        result: CANCELLED,
        operationId: sent('frozen:remove')?.id,
      });
      expect(document.activeElement).toBe(
        within(screen.getByTestId('forge-removal-result')).getAllByRole('heading')[0],
      );
    });

    it('says so when the extension refuses the cancel, and offers it again', () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
      confirmRemoval();
      fireEvent.click(screen.getByTestId('frozen-removal-cancel'));

      answer('execution:abort', 'execution:abort:response', {
        success: false,
        error: 'Operation not found',
      });

      expect(useNotificationStore.getState().notifications).toEqual([
        expect.objectContaining({
          level: 'warning',
          title: 'Could not stop the removal',
          // A Cancel sent before the removal started is taken now: a refused
          // one is of a removal that is over.
          message: 'The removal is no longer in progress, or it was not started from this window.',
        }),
      ]);
      expect(screen.getByTestId('frozen-removal-cancel').getAttribute('aria-disabled')).toBeNull();
      expect(screen.getByTestId('frozen-removal-removing').textContent).toBe(
        'Deleting the records this load created…',
      );
    });

    it('says it in the language the panel is set to', async () => {
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} />);
        confirmRemoval();
        expect(screen.getByTestId('frozen-removal-cancel').textContent).toBe(
          fr.frozen.removal.cancel,
        );
        fireEvent.click(screen.getByTestId('frozen-removal-cancel'));
        expect(screen.getByTestId('frozen-removal-removing').textContent).toBe(
          fr.frozen.removal.stopping,
        );
      } finally {
        await i18n.changeLanguage('en');
      }
    });
  });

  describe('the load’s checkpoint and the rewinds of it', () => {
    /** The report of the load the card shows, as this tab heard it. */
    const REPORT = {
      status: 'completed',
      orgId: 'org-dev',
      mode: { pilot: false, reload: false },
      startedAt: '2026-09-24T10:00:00.000Z',
      durationMs: 300_000,
      perObject: [{ objectApiName: 'Account' }, { objectApiName: 'Contact' }],
      checkpoint: {
        state: 'taken',
        checkpointId: 'ck-20260924-100000-a1b2',
        name: 'Before Frozen load 2026-09-24 10:00 UTC',
        takenAt: '2026-09-24T10:00:30.000Z',
        expiresAt: '2026-10-01T10:00:30.000Z',
        objects: ['Account', 'Contact'],
        records: 3,
        bytes: 2_048,
        requests: 8,
        added: [],
        notHeld: [],
      },
    } as unknown as FrozenLoadReportInfo;

    beforeEach(() => {
      mockPostMessage.mockClear();
      useOrgStore.setState({ orgs: [developerOrg({ id: 'org-dev', alias: 'DEV-SANDBOX' })] });
    });

    it('leaves the rewind to the report until a removal ended, then offers it under it', () => {
      const { rerender } = render(
        <FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} lastReport={REPORT} />,
      );
      expect(screen.queryByTestId('frozen-removal-checkpoint')).toBeNull();

      rerender(
        <FrozenLoadRemoval
          records={{
            ...LOADED,
            removed: {
              removedAt: '2026-09-24T11:00:00.000Z',
              deleted: 1,
              alreadyGone: 0,
              kept: 2,
              refused: 0,
            },
          }}
          onAnswered={vi.fn()}
          lastReport={REPORT}
        />,
      );
      expect(screen.getByTestId('frozen-removal-checkpoint-after-removal').textContent).toBe(
        'What the removal kept, a rewind to this checkpoint deletes or sets back.',
      );
      expect(screen.getByTestId('frozen-removal-checkpoint-action').textContent).toBe(
        'Rewind to before this load…',
      );
    });

    it('opens the preview of a rewind to it with its mute ticked when the load muted', () => {
      useAppStore.setState({ currentRoute: 'frozen', navigationIntent: null });
      render(
        <FrozenLoadRemoval
          records={{
            ...LOADED,
            removed: {
              removedAt: '2026-09-24T11:00:00.000Z',
              deleted: 1,
              alreadyGone: 0,
              kept: 2,
              refused: 0,
            },
          }}
          onAnswered={vi.fn()}
          lastReport={{
            ...REPORT,
            mutedAutomation: {
              state: 'muted',
              assigned: ['Data_Load'],
              held: [],
              permissions: ['Load_Data'],
              silenced: [],
              stillRan: [],
              released: true,
            },
          }}
        />,
      );
      fireEvent.click(screen.getByTestId('frozen-removal-checkpoint-action'));
      expect(useAppStore.getState().navigationIntent).toEqual(
        expect.objectContaining({
          previewCheckpointId: 'ck-20260924-100000-a1b2',
          previewMuted: true,
        }),
      );
    });

    it('holds nothing of a report of another load: the mapping keeps no checkpoint', () => {
      render(
        <FrozenLoadRemoval
          records={{
            ...LOADED,
            loadedAt: '2026-09-23T10:05:00.000Z',
            removed: {
              removedAt: '2026-09-24T11:00:00.000Z',
              deleted: 1,
              alreadyGone: 0,
              kept: 0,
              refused: 0,
            },
          }}
          onAnswered={vi.fn()}
          lastReport={REPORT}
        />,
      );
      expect(screen.queryByTestId('frozen-removal-checkpoint')).toBeNull();
    });

    it('marks the load a rewind to its own checkpoint took back', () => {
      render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} lastReport={REPORT} />);
      const asked = mockPostMessage.mock.calls
        .map((call) => (call[0] as { payload: BaseMessage }).payload)
        .find((message) => message.type === 'checkpoint:rewinds');
      if (!asked) throw new Error('the rewinds were not read');
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'resp-rewinds',
              type: 'checkpoint:rewinds:response',
              timestamp: Date.now(),
              correlationId: asked.id,
              payload: {
                rewinds: [
                  {
                    kind: 'rewind',
                    rewindId: 'rw-20260924-120000-aaaa',
                    checkpointId: 'ck-20260924-100000-a1b2',
                    checkpointName: 'Before Frozen load 2026-09-24 10:00 UTC',
                    organizationId: '00D000000000001AAA',
                    mode: 'picked',
                    objects: ['Account', 'Contact'],
                    readFrom: '2026-09-24T10:00:10.000Z',
                    takenAt: '2026-09-24T10:00:30.000Z',
                    startedAt: '2026-09-24T12:00:00.000Z',
                    endedAt: '2026-09-24T12:05:00.000Z',
                    status: 'success',
                    totals: { deleted: 3, restored: 0, undeleted: 0, recreated: 0 },
                    orgIds: ['org-dev'],
                  },
                ],
              },
            },
          }),
        );
      });
      expect(screen.getByTestId('frozen-removal-rewound').getAttribute('data-kind')).toBe(
        'rewound',
      );
    });
  });
});

describe('deletedSinceReport', () => {
  const report = {
    orgId: 'org-dev',
    startedAt: '2026-09-24T10:00:00.000Z',
    durationMs: 300_000,
    perObject: [{ objectApiName: 'Account', inserted: 2 }],
  } as unknown as FrozenLoadReportInfo;
  const load = {
    orgId: 'org-dev',
    loadedAt: '2026-09-24T10:04:00.000Z',
    created: [{ objectApiName: 'Account', count: 2 }],
    linked: 0,
    recorded: true,
  };
  const removed = {
    removedAt: '2026-09-24T11:00:00.000Z',
    deleted: 2,
    alreadyGone: 0,
    kept: 0,
    refused: 0,
  };

  it('says nothing while no removal took records of the load the report is of', () => {
    expect(deletedSinceReport(undefined, report)).toBeUndefined();
    expect(deletedSinceReport(load, report)).toBeUndefined();
    expect(deletedSinceReport({ ...load, orgId: 'org-qa', removed }, report)).toBeUndefined();
    // The mark of the load before, read again after the report came.
    expect(
      deletedSinceReport(
        { ...load, loadedAt: '2026-09-20T10:00:00.000Z', created: [], removed },
        report,
      ),
    ).toBeUndefined();
  });

  it('tells all of them gone from part of them, what the platform keeps being part', () => {
    expect(deletedSinceReport({ ...load, removed }, report)).toBe('part');
    expect(deletedSinceReport({ ...load, created: [], removed }, report)).toBe('whole');
    expect(
      deletedSinceReport(
        {
          ...load,
          created: [],
          removed,
          keptByThePlatform: [{ objectApiName: 'BusinessHours', count: 1 }],
        },
        report,
      ),
    ).toBe('part');
  });

  it('reads the load before it on the card as its own records all gone, when it created some', () => {
    const before = { ...load, loadedAt: '2026-09-20T10:00:00.000Z', earlier: true as const };
    expect(deletedSinceReport(before, report)).toBe('whole');
    expect(
      deletedSinceReport(before, {
        ...report,
        perObject: [{ objectApiName: 'Account', inserted: 0 }],
      } as unknown as FrozenLoadReportInfo),
    ).toBeUndefined();
  });
});

describe('FrozenLoadRemoval of a replay of a checkpoint', () => {
  const REPLAY = { organizationId: '00D000000000011EAA', checkpointId: 'ck-20261020-140512-a1b2' };

  beforeEach(() => {
    mockPostMessage.mockClear();
    useOrgStore.setState({ orgs: [DEV] });
  });

  it('says the replay where a load’s card says the load, and names no dataset', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} replay={REPLAY} />);

    expect(screen.getByRole('heading', { name: 'Last replay' })).toBeTruthy();
    expect(screen.getByTestId('frozen-removal-loaded').textContent).toMatch(
      /^Replayed into DEV-SANDBOX on 2026-09-24 \d\d:\d\d$/,
    );
    expect(screen.getByTestId('frozen-removal-remove').textContent).toBe(
      "Delete this replay's records",
    );
    fireEvent.click(screen.getByTestId('frozen-removal-remove'));
    expect(screen.getByTestId('danger-title').textContent).toBe(
      "Delete this replay's records from DEV-SANDBOX",
    );
    const dialog = screen.getByRole('dialog').textContent ?? '';
    expect(dialog).toContain('Deletes from DEV-SANDBOX the records this replay created');
    expect(dialog).toContain(
      'A record changed since the replay, or by someone else while it was still writing',
    );
    expect(dialog).toContain('What was changed as the replay wrote');
    expect(dialog).toContain(
      'To keep one of those records, change any field of it in DEV-SANDBOX before this removal',
    );
    expect(dialog).not.toMatch(/dataset|this load/i);
  });

  it('names the replay in its removal, what fires as it goes and what its sweep takes, read from its checkpoint’s replays', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} replay={REPLAY} />);

    fireEvent.click(screen.getByTestId('frozen-removal-remove'));
    expect(sent('frozen:remove:automation')?.payload).toEqual({
      targetOrgId: 'org-dev',
      loadedAt: '2026-09-24T10:05:00.000Z',
      replay: REPLAY,
    });
    fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
    expect(sent('frozen:remove:sweep')?.payload).toEqual({
      targetOrgId: 'org-dev',
      loadedAt: '2026-09-24T10:05:00.000Z',
      replay: REPLAY,
    });
    expect(screen.getByTestId('frozen-sweep-loading').textContent).toBe(
      'Reading what DEV-SANDBOX’s automation created during the replay…',
    );
    fireEvent.click(screen.getByTestId('frozen-removal-sweep-toggle'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sent('frozen:remove')?.payload).toEqual({
      targetOrgId: 'org-dev',
      loadedAt: '2026-09-24T10:05:00.000Z',
      replay: REPLAY,
    });
  });

  it('says what the removal took back as a replay’s, never as a load’s', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} replay={REPLAY} />);
    confirmRemoval();
    answerRemoval('frozen:remove:response', {
      result: {
        ...PARTIAL,
        objects: [{ ...PARTIAL.objects[1]!, heldByAutomation: 1, automationHolders: ['Task'] }],
      },
      operationId: 'req',
    });

    expect(screen.getByRole('heading', { name: /were deleted from/ }).textContent).toBe(
      'Records this replay created were deleted from DEV-SANDBOX; the others stay, as listed.',
    );
    const said = screen.getByTestId('frozen-removal').textContent ?? '';
    expect(said).toContain('1 record of this replay was kept');
    expect(said).not.toMatch(/\bload\b|dataset/i);
  });

  it('words a refusal of the replay’s removal as a replay’s', () => {
    render(<FrozenLoadRemoval records={LOADED} onAnswered={vi.fn()} replay={REPLAY} />);
    confirmRemoval();
    answerRemoval('frozen:remove:error', {
      code: 'ALREADY_REMOVED',
      message: 'host words',
      retryable: false,
    });
    expect(screen.getByTestId('frozen-removal-error').textContent).toContain(
      'The records this replay created were deleted already, and nothing was deleted.',
    );
  });
});

describe('FrozenLoadRemoval, of a load killed during a call', () => {
  /** The load killed during its call of 150 contacts, its account still in the org. */
  const CALL = { objectApiName: 'Contact', rows: 150, at: '2026-09-24T10:05:00.000Z' };
  const CALLED: FrozenLoadRecordsInfo = { ...LOADED, inFlightCall: { ...CALL, datable: true } };
  const TOOK_ALL: FrozenRemovalResult = {
    status: 'success',
    includeChanged: false,
    finishedAt: '2026-09-24T11:00:00.000Z',
    objects: [],
  };

  beforeEach(() => {
    mockPostMessage.mockClear();
    useOrgStore.setState({ orgs: [DEV] });
  });

  /** Open the removal, its sweep ticked; read what the sweep takes and what fires; confirm. */
  function confirmWithItsSweep(): void {
    fireEvent.click(screen.getByTestId('frozen-removal-remove'));
    answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
      loadedAt: LOADED.loadedAt,
      listing: {
        window: { from: '2026-09-24T10:00:00Z', to: '2026-09-24T10:06:00Z' },
        looked: ['Contact', 'Account'],
        found: [],
        unread: [],
        handWork: [],
      },
    });
    answerWhatFires([]);
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
  }

  it('names the call with the words of Seed and Sync, the loads it refuses, and the sweep that settles it', () => {
    render(<FrozenLoadRemoval records={CALLED} onAnswered={vi.fn()} />);

    const call = screen.getByTestId('frozen-removal-call');
    expect(call.textContent).toContain(
      'The call of 150 Contact rows this load stopped during: what DEV-SANDBOX took of it is in ' +
        'no file, and stays. Every load of the same data into DEV-SANDBOX is refused while the ' +
        'call stays named, a reload included.',
    );
    expect(screen.getByTestId('frozen-removal-call-sweep').textContent).toBe(
      'Delete it with “Sweep first” ticked: once the call can no longer run, the sweep deletes ' +
        'the records it knows by the values the call sent, lists the others made in the call’s ' +
        'window, and settles the call once nothing of it is left there.',
    );
    expect(screen.queryByTestId('frozen-removal-call-word')).toBeNull();
  });

  it('opens the removal with its sweep ticked, and lists what the sweep takes', () => {
    render(<FrozenLoadRemoval records={CALLED} onAnswered={vi.fn()} />);

    fireEvent.click(screen.getByTestId('frozen-removal-remove'));

    expect((screen.getByTestId('frozen-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
    expect(sent('frozen:remove:sweep')?.payload).toEqual({
      targetOrgId: 'org-dev',
      loadedAt: LOADED.loadedAt,
    });
  });

  it('names the word that settles it, here and on the command line, once nothing of the load dates its window', () => {
    render(
      <FrozenLoadRemoval
        records={{ ...CALLED, created: [], inFlightCall: { ...CALL, datable: false } }}
        onAnswered={vi.fn()}
      />,
    );

    expect(screen.getByTestId('frozen-removal-call-word').textContent).toContain(
      'Nothing the load created is left in DEV-SANDBOX to set the call in its window by, and no ' +
        'sweep settles it.',
    );
    expect(screen.getByTestId('frozen-removal-call').textContent).toContain(
      'sandforge frozen remove --config <file>.sandforge-frozen.json --target DEV-SANDBOX ' +
        `--accept-unread-call Contact@${CALL.at}`,
    );
    expect(screen.queryByTestId('frozen-removal-call-sweep')).toBeNull();
  });

  it('names the word, the load taken back first, for a call that may have gone as a Bulk API job', () => {
    render(
      <FrozenLoadRemoval
        records={{ ...CALLED, inFlightCall: { ...CALL, rows: 5_000, datable: false, job: true } }}
        onAnswered={vi.fn()}
      />,
    );

    expect(screen.getByTestId('frozen-removal-call-word').textContent).toBe(
      'It may have gone as a Bulk API job, which DEV-SANDBOX runs on to its end whatever stopped ' +
        'the load, and which nothing names by its id: no sweep settles it. Once you have dealt ' +
        'with what it left, delete every record of the load, then settle it here at your word: ' +
        'nothing more is deleted.',
    );
    expect(screen.queryByTestId('frozen-removal-call-sweep')).toBeNull();
    // Not ticked for it: no sweep settles it.
    fireEvent.click(screen.getByTestId('frozen-removal-remove'));
    expect((screen.getByTestId('frozen-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      false,
    );
  });

  it('names each call of a load that left several, one that broke said so, and a job by its id', () => {
    render(
      <FrozenLoadRemoval
        records={{
          ...CALLED,
          otherCalls: [
            { ...CALL, rows: 200, at: '2026-09-24T10:03:00.000Z', broke: true, datable: true },
            { ...CALL, rows: 900, jobId: '750000000000001AAA', datable: false },
          ],
        }}
        onAnswered={vi.fn()}
      />,
    );

    const [stopped, broke, job] = screen.getAllByTestId('frozen-removal-call');
    expect(stopped?.textContent).toContain('this load stopped during');
    expect(broke?.textContent).toContain(
      'The call of 200 Contact rows of this load whose answer never came back: what DEV-SANDBOX ' +
        'took of it is in no file, and stays.',
    );
    expect(job?.textContent).toContain(
      'Bulk API job 750000000000001AAA of Contact: DEV-SANDBOX runs it on to its end, whatever ' +
        'became of the load. Removing the load, or loading the same data again, reads it back by ' +
        "its id first, and what it created then counts among this load's records.",
    );
    expect(job?.textContent).toContain('--accept-unread-job 750000000000001AAA');
    expect(job?.textContent).not.toContain('--accept-unread-call');
  });

  it('says what the sweep made of each call of the load', () => {
    render(<FrozenLoadRemoval records={CALLED} onAnswered={vi.fn()} />);
    confirmWithItsSweep();

    answerRemoval('frozen:remove:response', {
      operationId: 'op-1',
      result: {
        ...TOOK_ALL,
        inFlightCall: { ...CALL, datable: true, settled: false, said: 'why' },
        otherCalls: [
          {
            ...CALL,
            at: '2026-09-24T10:03:00.000Z',
            broke: true,
            datable: true,
            settled: true,
            said: '',
          },
        ],
      },
    });

    const [left, settled] = screen.getAllByTestId('frozen-removal-call-result');
    expect(left?.textContent).toContain('stays named');
    expect(settled?.textContent).toContain('whose answer never came back is settled');
  });

  it('says a Bulk API job of the load ended since, and to look again before confirming', () => {
    render(<FrozenLoadRemoval records={CALLED} onAnswered={vi.fn()} />);
    confirmWithItsSweep();

    answerRemoval('frozen:remove:error', {
      code: 'LOAD_JOB_ENDED',
      message: 'host words',
      retryable: false,
    });

    expect(screen.getByTestId('frozen-removal-error').textContent).toContain(
      'A Bulk API job of this load had not answered: read back now, it has ended, and what it ' +
        'created is named with this load. Nothing was deleted. Check what a removal deletes now, ' +
        'then confirm it again.',
    );
  });

  it('offers the removal of a load taken back while its Bulk API job ran, and says to wait while it runs on', () => {
    // Its records gone, the card named the job and offered nothing that reads it back.
    render(
      <FrozenLoadRemoval
        records={{
          ...CALLED,
          created: [],
          removed: {
            removedAt: '2026-09-24T10:10:00.000Z',
            deleted: 3,
            alreadyGone: 0,
            kept: 0,
            refused: 0,
          },
          inFlightCall: { ...CALL, rows: 900, jobId: '750000000000001AAA', datable: false },
        }}
        onAnswered={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('frozen-removal-remove'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sent('frozen:remove')?.payload).not.toHaveProperty('sweep');

    answerRemoval('frozen:remove:error', {
      code: 'JOB_UNDERWAY',
      message: 'host words',
      retryable: false,
    });

    expect(screen.getByTestId('frozen-removal-error').textContent).toContain(
      'A Bulk API job of this load has not ended in the org, and what it writes after a removal ' +
        'would stay. Nothing was deleted. Wait for the job to end, then run the removal again: ' +
        'it deletes what the job wrote.',
    );
  });

  it('says the call settled once the removal’s sweep left nothing of it in its window', () => {
    render(<FrozenLoadRemoval records={CALLED} onAnswered={vi.fn()} />);
    confirmWithItsSweep();
    expect(sent('frozen:remove')?.payload).toMatchObject({ sweep: true });

    answerRemoval('frozen:remove:response', {
      operationId: 'op-1',
      result: {
        ...TOOK_ALL,
        inFlightCall: { ...CALL, datable: true, settled: true, said: 'the call … is settled' },
      },
    });

    expect(screen.getByTestId('frozen-removal-call-result').textContent).toBe(
      'The call of 150 Contact rows this load stopped during is settled: the sweep found nothing ' +
        'of it left in its window, and no load into DEV-SANDBOX is refused for it any more.',
    );
    expect(screen.queryByTestId('frozen-removal-call')).toBeNull();
  });

  it('says why the call stays named in the page’s words, a load’s own reasons with what settles it', () => {
    const resultOf = (
      call: Partial<NonNullable<FrozenRemovalResult['inFlightCall']>>,
    ): string | null => {
      cleanup();
      mockPostMessage.mockClear();
      render(<FrozenLoadRemoval records={CALLED} onAnswered={vi.fn()} />);
      confirmWithItsSweep();
      answerRemoval('frozen:remove:response', {
        operationId: 'op-1',
        result: {
          ...TOOK_ALL,
          inFlightCall: {
            ...CALL,
            datable: true,
            settled: false,
            said: 'the call of 150 Contact row(s) the run stopped during stays named: …',
            ...call,
          },
        },
      });
      return screen.getByTestId('frozen-removal-call-result').textContent;
    };

    const left = resultOf({
      why: {
        code: 'left',
        left: { tied: 0, late: 0, untied: 0, handWork: 25, kept: 0 },
        window: { from: '2026-09-24T09:59:59Z', to: '2026-09-24T10:03:00Z' },
      },
    });
    expect(left).toContain('25 Contact records created from 2026-09-24');
    expect(left).not.toContain('--accept-unread-call');
    // Looked through and left to the person: the word settles it.
    const judged = resultOf({
      why: {
        code: 'left',
        left: { tied: 0, late: 0, untied: 0, handWork: 25, kept: 0 },
        window: { from: '2026-09-24T09:59:59Z', to: '2026-09-24T10:12:00Z' },
      },
      unchecked: 'handWork',
    });
    expect(judged).toContain('25 Contact records created from 2026-09-24');
    expect(judged).toContain(
      'Look in DEV-SANDBOX at the Contact records the call may have written, and delete there ' +
        'only those you know are its own.',
    );
    expect(judged).toContain(`--accept-unread-call Contact@${CALL.at}`);
    const gone = resultOf({ why: { code: 'runGone' } });
    expect(gone).toContain('Nothing the load created is left in DEV-SANDBOX');
    expect(gone).toContain(`--accept-unread-call Contact@${CALL.at}`);
    const job = resultOf({ why: { code: 'job' }, jobId: '750000000000001AAA' });
    expect(job).toContain('--accept-unread-job 750000000000001AAA');
    const unread = resultOf({ why: { code: 'recordsUnread', said: 'EBUSY' } });
    expect(unread).toContain('could not be read from the sas');
    expect(unread).toContain('EBUSY');
    for (const words of [left, gone, job, unread]) expect(words).not.toContain('row(s)');

    // What the org answered has no words of the page.
    expect(resultOf({ why: { code: 'failed', said: 'INVALID_SESSION_ID' } })).toContain(
      'INVALID_SESSION_ID',
    );
  });

  it('shows the log’s line of a call left named when nothing else says why', () => {
    render(<FrozenLoadRemoval records={CALLED} onAnswered={vi.fn()} />);
    confirmWithItsSweep();
    const why =
      'the call of 150 Contact row(s) the run stopped during stays named: the org’s clock could ' +
      'not be read';

    answerRemoval('frozen:remove:response', {
      operationId: 'op-1',
      result: { ...TOOK_ALL, inFlightCall: { ...CALL, datable: true, settled: false, said: why } },
    });

    const result = screen.getByTestId('frozen-removal-call-result');
    expect(result.textContent).toContain(
      'The call of 150 Contact rows this load stopped during stays named, and every load of the ' +
        'same data into DEV-SANDBOX stays refused for it.',
    );
    expect(result.textContent).toContain(why);
  });

  it('titles a removal partial for its call alone by what is said above it, never by records listed', () => {
    // Every record of the load went: "the others stay, as listed", with none listed.
    const [Contact] = [
      {
        objectApiName: 'Contact',
        planned: 2,
        deleted: 2,
        alreadyGone: 0,
        keptChanged: 0,
        keptDependents: 0,
        refused: 0,
        reasons: [],
        unchecked: [],
      },
    ];
    render(<FrozenLoadRemoval records={CALLED} onAnswered={vi.fn()} />);
    confirmWithItsSweep();

    answerRemoval('frozen:remove:response', {
      operationId: 'op-1',
      result: {
        ...TOOK_ALL,
        status: 'partial',
        objects: [Contact],
        inFlightCall: { ...CALL, datable: true, settled: false, said: 'why' },
      },
    });

    expect(screen.getByTestId('forge-removal-result').textContent).toContain(
      'Every record this load names was deleted from DEV-SANDBOX; what is said above may still ' +
        'be there.',
    );
  });

  it('says a replay’s call as the replay’s', () => {
    render(
      <FrozenLoadRemoval
        records={CALLED}
        onAnswered={vi.fn()}
        replay={{ organizationId: '00D000000000001AAA', checkpointId: 'cp-1' }}
      />,
    );

    expect(screen.getByTestId('frozen-removal-call').textContent).toContain(
      'The call of 150 Contact rows this replay stopped during',
    );
  });
});
