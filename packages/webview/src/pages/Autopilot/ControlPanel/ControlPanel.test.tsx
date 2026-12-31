import { beforeAll, describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import i18n from '../../../i18n';
import en from '../../../i18n/locales/en.json';
import fr from '../../../i18n/locales/fr.json';
import { ControlPanel } from './ControlPanel';
import { useOrgStore } from '../../../stores/useOrgStore';
import { useAppStore } from '../../../stores/useAppStore';
import { developerOrg } from '../../Checkpoint/testing/checkpointFixtures';
import { loadHintWords } from '../../../hooks/useHintWords';

/** Captured bridge messages sent by the control panel. */
const mockSendMessage = vi.fn();

vi.mock('../../../hooks/useMessageBus', () => ({
  useSendMessage: () => mockSendMessage,
}));

/** Mutable autopilot store mock (pause/resume flips executionStatus). */
let mockStoreState: Record<string, unknown>;

vi.mock('../../../stores/useAutopilotStore', () => {
  const store = Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) => selector(mockStoreState),
    { getState: () => mockStoreState },
  );
  return { useAutopilotStore: store };
});

/** What the panel asks of a rewind's mark, and what it answers. */
const mockMarkOf = vi.fn();
vi.mock('../../../hooks/useRewoundMarks', () => ({
  useRewoundMarks: () => ({ markOf: mockMarkOf, notices: undefined }),
}));

/** Open the tab of the object picked on the graph, whose detail comes in a chunk of its own. */
async function openSelectedObject(): Promise<void> {
  fireEvent.click(screen.getByTestId('control-tab-node'));
  await screen.findByTestId(/^node-detail(-empty)?$/);
}

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('ControlPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMarkOf.mockReturnValue(undefined);
    mockStoreState = {
      runEnd: null,
      liveStats: {
        recordsProcessed: 0,
        recordsTotal: 100,
        apiCallsUsed: 0,
        apiCallsEstimated: 50,
        elapsedMs: 0,
        currentWave: 0,
        totalWaves: 3,
      },
      executionStatus: 'executing',
      selectedNodeName: null,
      complianceFramework: 'none',
      graph: null,
      selectedNode: () => undefined,
      failedCount: () => 0,
      completedCount: () => 0,
      overallProgress: () => 0,
      setExecutionStatus: vi.fn(),
      updateNodeStatus: vi.fn(),
    };
  });

  describe('the checkpoint the run took first', () => {
    const RUN_END = {
      orgId: 'org-dev',
      startedAt: '2026-11-01T10:15:00.000Z',
      endedAt: '2026-11-01T10:25:00.000Z',
      objects: ['Account', 'Contact'],
    };

    beforeEach(() => {
      useOrgStore.setState({ orgs: [developerOrg()], selectedOrgId: 'org-dev' });
    });

    it('names it, and says it is the way back of a run the page has no removal of', () => {
      mockStoreState = {
        ...mockStoreState,
        runEnd: {
          ...RUN_END,
          checkpoint: {
            state: 'taken' as const,
            checkpointId: 'ck-20261101-101540-a1b2',
            name: 'Before Autopilot run 2026-11-01 10:15 UTC',
            takenAt: '2026-11-01T10:15:40.000Z',
            expiresAt: '2026-11-08T10:15:40.000Z',
            objects: ['Account', 'Contact'],
            records: 38,
            bytes: 2_100_000,
            requests: 66,
            added: [],
            notHeld: [],
          },
        },
      };
      render(<ControlPanel />);

      expect(screen.getByTestId('control-checkpoint-taken').textContent).toContain(
        '“Before Autopilot run 2026-11-01 10:15 UTC”, 38 records of Account and Contact.',
      );
      expect(screen.getByTestId('control-checkpoint-beside').textContent).toContain(
        'An Autopilot run has no removal here: rewinding to this checkpoint is the way back.',
      );
      expect(screen.getByTestId('control-checkpoint-action').textContent).toBe(
        'Rewind to before this run…',
      );
    });

    it('says a run that wrote nothing deleted it', () => {
      mockStoreState = {
        ...mockStoreState,
        runEnd: { ...RUN_END, checkpoint: { state: 'deleted', deleted: 'nothingWritten' } },
      };
      render(<ControlPanel />);
      expect(screen.getByTestId('control-checkpoint-deleted').textContent).toBe(
        'The checkpoint taken before the run was deleted: the run wrote nothing.',
      );
    });

    it('marks a run a rewind took back, by its own checkpoint', () => {
      mockMarkOf.mockReturnValue({
        kind: 'rewound',
        rewindId: 'rw-20261101-120000-aaaa',
        checkpointId: 'ck-20261101-101540-a1b2',
        checkpointName: 'Before Autopilot run 2026-11-01 10:15 UTC',
        at: '2026-11-01T12:00:00.000Z',
        leftSome: false,
        outside: [],
      });
      mockStoreState = {
        ...mockStoreState,
        runEnd: {
          ...RUN_END,
          checkpoint: {
            state: 'taken' as const,
            checkpointId: 'ck-20261101-101540-a1b2',
            name: 'Before Autopilot run 2026-11-01 10:15 UTC',
            takenAt: '2026-11-01T10:15:40.000Z',
            expiresAt: '2026-11-08T10:15:40.000Z',
            objects: ['Account', 'Contact'],
            records: 38,
            bytes: 2_100_000,
            requests: 66,
            added: [],
            notHeld: [],
          },
        },
      };
      render(<ControlPanel />);

      expect(mockMarkOf).toHaveBeenCalledWith({
        ...RUN_END,
        checkpointId: 'ck-20261101-101540-a1b2',
      });
      expect(screen.getByTestId('control-rewound').getAttribute('data-kind')).toBe('rewound');
    });

    it('opens the preview of a rewind to it with its mute ticked once the run muted, and unticked otherwise', () => {
      const checkpoint = {
        state: 'taken' as const,
        checkpointId: 'ck-20261101-101540-a1b2',
        name: 'Before Autopilot run 2026-11-01 10:15 UTC',
        takenAt: '2026-11-01T10:15:40.000Z',
        expiresAt: '2026-11-08T10:15:40.000Z',
        objects: ['Account', 'Contact'],
        records: 38,
        bytes: 2_100_000,
        requests: 66,
        added: [],
        notHeld: [],
      };
      mockStoreState = { ...mockStoreState, runEnd: { ...RUN_END, checkpoint } };
      useAppStore.setState({ currentRoute: 'autopilot', navigationIntent: null });
      const { unmount } = render(
        <ControlPanel
          mutedAutomation={{
            state: 'muted',
            assigned: ['Data_Load'],
            held: [],
            permissions: ['Load_Data'],
            silenced: [],
            stillRan: [],
            released: true,
          }}
        />,
      );
      fireEvent.click(screen.getByTestId('control-checkpoint-action'));
      expect(useAppStore.getState().navigationIntent).toEqual(
        expect.objectContaining({
          previewCheckpointId: checkpoint.checkpointId,
          previewMuted: true,
        }),
      );
      unmount();

      useAppStore.setState({ currentRoute: 'autopilot', navigationIntent: null });
      render(<ControlPanel />);
      fireEvent.click(screen.getByTestId('control-checkpoint-action'));
      expect(useAppStore.getState().navigationIntent).not.toHaveProperty('previewMuted');
    });

    it('says nothing of a run that took none, and asks no mark before one ended', () => {
      render(<ControlPanel />);
      expect(screen.queryByTestId('control-checkpoint')).toBeNull();
      expect(mockMarkOf).not.toHaveBeenCalled();
    });
  });

  it('says, once the run ended, what it muted of the target’s automation, and nothing before', () => {
    const { rerender } = render(<ControlPanel />);
    expect(screen.queryByTestId('control-muted')).toBeNull();

    rerender(
      <ControlPanel
        mutedAutomation={{
          state: 'muted',
          assigned: ['Data_Load'],
          held: [],
          permissions: ['Load_Data'],
          silenced: [],
          stillRan: [
            { objectApiName: 'Account', kind: 'trigger', name: 'AccountTrigger', why: 'noBypass' },
          ],
          released: true,
        }}
      />,
    );
    expect(screen.getByTestId('control-muted-said').textContent).toMatch(
      /^Data_Load was assigned to the user the run wrote as in .*, for the run alone\.$/,
    );
    expect(screen.getByTestId('control-muted-still-ran-Account').textContent).toBe(
      'Account: Apex trigger: AccountTrigger · nothing in it tests a bypass',
    );
  });

  it('should render without crashing', () => {
    render(<ControlPanel />);
    expect(screen.getByTestId('control-panel')).toBeDefined();
  });

  it('should show control tabs', () => {
    render(<ControlPanel />);
    expect(screen.getByTestId('control-tabs')).toBeDefined();
  });

  it('should show live stats by default', () => {
    render(<ControlPanel />);
    expect(screen.getByTestId('live-stats')).toBeDefined();
  });

  it('should show action buttons when executing', () => {
    render(<ControlPanel />);
    expect(screen.getByTestId('control-actions')).toBeDefined();
  });

  it('should post autopilot:pause when pause is clicked', () => {
    render(<ControlPanel />);
    fireEvent.click(screen.getByTestId('control-pause-resume'));
    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'autopilot:pause' }),
    );
  });

  it('names the run it pauses: another may be under way, into another org', () => {
    render(<ControlPanel runOperationId="wv-run-1" />);
    fireEvent.click(screen.getByTestId('control-pause-resume'));
    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'autopilot:pause', payload: { requestId: 'wv-run-1' } }),
    );
  });

  it('should post autopilot:resume when paused and resume is clicked', () => {
    mockStoreState.executionStatus = 'paused';
    render(<ControlPanel />);
    fireEvent.click(screen.getByTestId('control-pause-resume'));
    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'autopilot:resume' }),
    );
  });

  it('should disable skip when no node is selected', () => {
    render(<ControlPanel />);
    expect(screen.getByTestId('control-skip')).toHaveProperty('disabled', true);
  });

  describe('Stop', () => {
    it('posts execution:abort for the run, and waits for it to end', () => {
      render(<ControlPanel runOperationId="exec-1" />);

      fireEvent.click(screen.getByTestId('control-stop'));

      expect(mockSendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'execution:abort', payload: { operationId: 'exec-1' } }),
      );
      const stop = screen.getByTestId('control-stop');
      expect(stop.getAttribute('aria-disabled')).toBe('true');
      expect(stop.textContent).toBe('Stopping…');
      // Focusable all the same, and sent once.
      expect(stop).toHaveProperty('disabled', false);
      fireEvent.click(stop);
      expect(mockSendMessage).toHaveBeenCalledTimes(1);
    });

    it('is offered while the run goes or stands paused, and not once it has ended', () => {
      const { rerender } = render(<ControlPanel runOperationId="exec-1" />);
      // Named as every run's stop is.
      expect(screen.getByTestId('control-stop').textContent).toBe('Stop the run');

      mockStoreState.executionStatus = 'paused';
      rerender(<ControlPanel runOperationId="exec-1" />);
      expect(screen.getByTestId('control-stop')).toBeDefined();

      mockStoreState.executionStatus = 'completed';
      rerender(<ControlPanel runOperationId="exec-1" />);
      expect(screen.queryByTestId('control-stop')).toBeNull();
    });

    it('is not offered before the run has an id to name', () => {
      render(<ControlPanel />);
      expect(screen.queryByTestId('control-stop')).toBeNull();
    });

    it('lists the objects a stopped run did not write whole', () => {
      mockStoreState.executionStatus = 'completed';
      render(<ControlPanel runOperationId="exec-1" notWritten={['Contact', 'Case']} />);

      expect(screen.getByTestId('control-stopped').textContent).toBe(
        'Run stopped: no other record was sent after the stop, and any call already on its way ran to its end. ' +
          'Not written, or not whole: Contact, Case.',
      );
    });

    it('says of a run cut short why, what is in the target of each object, and what is not', () => {
      mockStoreState.executionStatus = 'completed';
      mockStoreState.graph = {
        nodes: [
          { objectApiName: 'Account', status: 'completed', successCount: 5 },
          { objectApiName: 'Contact', status: 'completed', successCount: 1200 },
          { objectApiName: 'Case', status: 'skipped', successCount: 0 },
        ],
      };
      render(
        <ControlPanel
          runOperationId="exec-1"
          runStatus="failure"
          diedWith="LIMIT_EXCEEDED: too many requests"
          notWritten={['Case']}
          leftByStop={[{ objectApiName: 'Contact', lookupsLeftEmpty: 2 }]}
        />,
      );

      const lines = [...screen.getByTestId('control-cut-short').querySelectorAll('p')].map(
        (line) => line.textContent,
      );
      expect(lines[0]).toBe('The run was cut short: LIMIT_EXCEEDED: too many requests');
      expect(lines[1]).toMatch(
        /^Written to .* before that, and still there: Account \(5\) and Contact \(1,200\)\.$/,
      );
      expect(lines.slice(2)).toEqual(['Not written, or not whole: Case.']);
      // Neither stopped by the user, nor a run that wrote no record.
      expect(screen.queryByTestId('control-stopped')).toBeNull();
      expect(screen.queryByTestId('control-run-status')).toBeNull();
      expect(document.body.textContent).toContain('Written, and left unfinished:');
      expect(document.body.textContent).not.toContain('by the stop');
    });

    it('gives the line that deletes what the run created, once it has ended', () => {
      mockStoreState.executionStatus = 'completed';
      const { rerender } = render(<ControlPanel runOperationId="exec-1" />);
      expect(screen.queryByTestId('control-take-back')).toBeNull();

      const line = 'npx sandforge sync --remove /runs/run-1.ndjson --target DEV --preview';
      rerender(<ControlPanel runOperationId="exec-1" takeBack={line} />);
      expect(screen.getByTestId('control-take-back').textContent).toBe(line);
      expect(screen.getByTestId('control-take-back').parentElement?.textContent).toBe(
        'To delete what this run created, run this in a terminal. It counts the records and deletes ' +
          `none; the same line without --preview deletes them: ${line}`,
      );
    });

    it('says, where no line deletes it, that what the run created stays until it is deleted in the org', () => {
      Object.assign(mockStoreState, { executionStatus: 'completed', targetOrgId: 'PROD' });
      const { rerender } = render(<ControlPanel runOperationId="exec-1" />);
      expect(screen.queryByTestId('control-delete-in-org')).toBeNull();

      rerender(<ControlPanel runOperationId="exec-1" deleteInOrg />);
      expect(screen.getByTestId('control-delete-in-org').textContent).toBe(
        'What this run created stays in PROD until you delete it in the org itself.',
      );
      expect(screen.queryByTestId('control-take-back')).toBeNull();
    });

    it.each([
      [
        'beside the objects not written whole',
        ['Contact'],
        ['Contact', 'Case'],
        'The org never answered a call with records of Contact: what it wrote of them is not known. ' +
          'Not written, or not whole: Case.',
      ],
      [
        'where nothing else is left to write',
        ['Contact', 'Lead'],
        [],
        'The org never answered calls with records of Contact, Lead: what it wrote of them is not known.',
      ],
    ])(
      'says of a call the org never answered that what it wrote is not known, not that it ran to its end, %s',
      (_, unanswered, notWritten, said) => {
        mockStoreState.executionStatus = 'completed';
        mockStoreState.graph = {
          nodes: ['Account', 'Contact', 'Lead', 'Case'].map((objectApiName) => ({
            objectApiName,
            ...(unanswered.includes(objectApiName) ? { mayHaveWritten: true } : {}),
          })),
        };
        render(<ControlPanel runOperationId="exec-1" notWritten={notWritten} />);

        expect(screen.getByTestId('control-stopped').textContent).toBe(
          `Run stopped: no other record was sent after the stop. ${said}`,
        );
      },
    );

    it('says what the stop left unfinished in the records it wrote, so the user knows what to fix', () => {
      // The stop sends neither the second pass nor the statuses set aside:
      // nothing said that accounts kept their parent empty, or orders stayed
      // drafts.
      mockStoreState.executionStatus = 'completed';
      render(
        <ControlPanel
          runOperationId="exec-1"
          notWritten={['Contact']}
          leftByStop={[
            {
              objectApiName: 'Account',
              lookupsLeftEmpty: 18,
              lookups: [
                { field: 'ParentId', records: 18 },
                { field: 'KeyContact__c', records: 2 },
              ],
            },
            { objectApiName: 'Order', lookupsLeftEmpty: 1, statusesNotGivenBack: 8 },
          ]}
        />,
      );

      const items = [...screen.getByTestId('control-stopped-left').querySelectorAll('li')];
      expect(items.map((item) => item.textContent)).toEqual([
        'Account: 18 records keep a lookup empty that the second pass would have filled. ' +
          'Lookups left empty: ParentId (18), KeyContact__c (2).',
        'Order: 1 record keeps a lookup empty that the second pass would have filled.',
        'Order: 8 records stay drafts, without the status they had in the source.',
      ]);
    });

    it('says that a stopped run is not taken up, once it wrote, and nothing of it of one that wrote nothing', () => {
      // It said what was left and nothing of the way on: run again, the
      // records it had created were there twice.
      mockStoreState.executionStatus = 'completed';
      const node = { objectApiName: 'Account', status: 'stopped' };
      mockStoreState.graph = { nodes: [{ ...node, successCount: 5 }] };
      const { rerender } = render(
        <ControlPanel runOperationId="exec-1" notWritten={['Contact']} />,
      );
      expect(screen.getByTestId('control-stopped-way-on').textContent).toBe(
        'Autopilot does not take a stopped run up: run again, it copies the records this one ' +
          'created a second time, unless you delete them first.',
      );

      mockStoreState.graph = { nodes: [{ ...node, successCount: 0 }] };
      rerender(<ControlPanel runOperationId="exec-1" notWritten={['Account', 'Contact']} />);
      expect(screen.queryByTestId('control-stopped-way-on')).toBeNull();
    });

    it('lists nothing more when the stop left nothing unfinished', () => {
      mockStoreState.executionStatus = 'completed';
      render(<ControlPanel runOperationId="exec-1" notWritten={['Contact']} leftByStop={[]} />);

      expect(screen.queryByTestId('control-stopped-left')).toBeNull();
      expect(screen.queryByTestId('control-stopped-emails-held')).toBeNull();
    });

    it('says how many emails waiting for their task the stop kept from going', () => {
      // Read, held back until the task each names was in, and never sent:
      // nothing said so, and the email node read as written.
      mockStoreState.executionStatus = 'completed';
      const { rerender } = render(
        <ControlPanel
          runOperationId="exec-1"
          notWritten={['EmailMessage']}
          emailsHeldForTheirTask={3}
        />,
      );

      expect(screen.getByTestId('control-stopped-emails-held').textContent).toBe(
        '3 emails on a case were never sent: they waited for their task to be written, and the run stopped first.',
      );

      rerender(
        <ControlPanel
          runOperationId="exec-1"
          notWritten={['EmailMessage']}
          emailsHeldForTheirTask={1}
        />,
      );
      expect(screen.getByTestId('control-stopped-emails-held').textContent).toBe(
        '1 email on a case was never sent: it waited for its task to be written, and the run stopped first.',
      );
    });
  });

  describe('the calls a limit of the target refused', () => {
    it('says per object what they cost, and nothing when no limit refused one', async () => {
      mockStoreState.executionStatus = 'completed';
      const note =
        'Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 50 at a time, 7 calls more.';
      const { rerender } = render(
        <ControlPanel
          runStatus="success"
          smallerCalls={[{ objectApiName: 'Account', write: 'insert', notes: [note] }]}
        />,
      );

      expect((await screen.findByTestId('control-smaller-calls')).textContent).toContain(
        en.runResults.smallerCalls.title,
      );
      expect(screen.getByTestId('control-smaller-calls-insert-Account').textContent).toBe(
        `Account ${en.runResults.smallerCalls.write.insert} ${note}`,
      );

      rerender(<ControlPanel runStatus="success" />);
      expect(screen.queryByTestId('control-smaller-calls')).toBeNull();
    });
  });

  describe("the target's duplicate rules on what it wrote", () => {
    it('are named once the run ends, and not at all where none watches it', () => {
      const { rerender } = render(
        <ControlPanel
          runStatus="success"
          duplicateRules={{ objects: [{ objectApiName: 'Contact', rules: ['Same contact'] }] }}
        />,
      );
      expect(screen.getByTestId('control-duplicate-rules').textContent).toContain(
        'Contact: Same contact',
      );

      rerender(<ControlPanel runStatus="success" />);
      expect(screen.queryByTestId('control-duplicate-rules')).toBeNull();
    });
  });

  describe('how the run ended', () => {
    it('says a run that ended partial, which no node said on the stats tab', () => {
      mockStoreState.executionStatus = 'completed';
      render(<ControlPanel runStatus="partial" />);

      expect(screen.getByTestId('control-run-status').textContent).toBe(
        en.autopilot.control.runPartial,
      );
      expect(screen.getByTestId('control-run-status').getAttribute('role')).toBe('status');
    });

    it('says of a run partial for an object cut short that its copy was, and that records were refused once any other was', async () => {
      mockStoreState.executionStatus = 'completed';
      mockStoreState.graph = {
        nodes: [
          { objectApiName: 'Account', status: 'completed', successCount: 4 },
          { objectApiName: 'Contact', status: 'failed', successCount: 0 },
        ],
      };
      // Three of its records in a call no answer came for: counted failed, and none refused.
      const cutShort = [
        { objectApiName: 'Contact', reason: 'ETIMEDOUT', notSent: 2, unanswered: 3 },
      ];
      const { rerender } = render(
        <ControlPanel runStatus="partial" cutShort={cutShort} failureCount={3} />,
      );
      expect(screen.getByTestId('control-run-status').textContent).toBe(
        en.autopilot.control.runPartialCutShort,
      );
      const lines = await screen.findByTestId('control-objects-cut-short');
      expect(lines.textContent).toContain('The copy of Contact was cut short: ETIMEDOUT');
      expect(lines.textContent).toContain('Account (4)');
      expect(lines.textContent).toContain('Not written: Contact (2).');

      rerender(<ControlPanel runStatus="partial" cutShort={cutShort} failureCount={4} />);
      expect(screen.getByTestId('control-run-status').textContent).toBe(
        en.autopilot.control.runPartial,
      );
    });

    it('says records were refused of a run partial for them and for names it could not read', () => {
      mockStoreState.executionStatus = 'completed';
      const namesInTexts = {
        people: 0,
        companies: 0,
        unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD' }],
      };
      const { rerender } = render(
        <ControlPanel runStatus="partial" namesInTexts={namesInTexts} failureCount={2} />,
      );
      expect(screen.getByTestId('control-run-status').textContent).toBe(
        en.autopilot.control.runPartial,
      );

      rerender(<ControlPanel runStatus="partial" namesInTexts={namesInTexts} failureCount={0} />);
      expect(screen.getByTestId('control-run-status').textContent).toBe(
        en.autopilot.control.runPartialNames,
      );
      expect(screen.getByTestId('control-one-line-texts')).toBeDefined();
    });

    it('names the keys the run wrote as read that hold personal data', async () => {
      mockStoreState.executionStatus = 'completed';
      render(<ControlPanel runStatus="success" heldInKeys={{ Case: { Ticket_Key__c: 2 } }} />);
      expect((await screen.findByTestId('held-in-keys-fields')).textContent).toBe(
        'Case.Ticket_Key__c: personal data on 2 records',
      );
    });

    it('names the texts the run cut to the length of their field', async () => {
      mockStoreState.executionStatus = 'completed';
      render(<ControlPanel runStatus="success" textsCut={{ Case: { Subject: 2 } }} />);
      expect((await screen.findByTestId('texts-cut-fields')).textContent).toBe(
        'Case.Subject: 2 texts',
      );
    });

    it('names the encrypted fields the run left out rather than copy their masks', async () => {
      mockStoreState.executionStatus = 'completed';
      render(
        <ControlPanel
          runStatus="success"
          encryptedFieldsLeftOut={[{ objectApiName: 'Contact', fields: ['Badge__c'] }]}
        />,
      );
      expect((await screen.findByTestId('control-encrypted-left-out')).textContent).toContain(
        'Contact.Badge__c',
      );
    });

    it('says a run that wrote nothing', () => {
      mockStoreState.executionStatus = 'completed';
      render(<ControlPanel runStatus="failure" />);

      expect(screen.getByTestId('control-run-status').textContent).toBe(
        en.autopilot.control.runFailure,
      );
    });

    it('adds nothing to a run that did all it set out to, or to a stopped one, which says its own end', () => {
      mockStoreState.executionStatus = 'completed';
      const { unmount } = render(<ControlPanel runStatus="success" />);
      expect(screen.queryByTestId('control-run-status')).toBeNull();
      unmount();

      render(<ControlPanel runStatus="partial" notWritten={['Contact']} />);
      expect(screen.queryByTestId('control-run-status')).toBeNull();
    });

    it('names the orders activated without all of their products', () => {
      mockStoreState.executionStatus = 'completed';
      render(
        <ControlPanel
          runStatus="partial"
          statusesGivenShort={[
            {
              objectApiName: 'Order',
              lacking: 'OrderItem',
              records: 1,
              named: [{ id: '801000000000001AAA', lacks: 1 }],
            },
          ]}
        />,
      );

      expect(screen.getByTestId('control-statuses-given-short').textContent).toContain(
        'Order: 1 record got its status back but lacks OrderItem records it has in the source: 801000000000001AAA.',
      );
    });

    it('says, object by object, how many records stayed drafts and why', () => {
      mockStoreState.executionStatus = 'completed';
      render(
        <ControlPanel
          runStatus="partial"
          statusesNotApplied={[
            {
              objectApiName: 'Order',
              records: 2,
              refusals: [
                {
                  statusCode: 'FIELD_INTEGRITY_EXCEPTION',
                  fields: ['Status'],
                  count: 2,
                  message: 'An order needs a product',
                },
              ],
            },
          ]}
        />,
      );

      expect(
        [...screen.getByTestId('control-statuses-not-applied').querySelectorAll('li')].map(
          (item) => item.textContent,
        ),
      ).toEqual([
        'Order: 2 records stay drafts: their status was refused (FIELD_INTEGRITY_EXCEPTION).',
      ]);
    });

    it('says, object by object, how many records stayed without which lookup and why', () => {
      mockStoreState.executionStatus = 'completed';
      render(
        <ControlPanel
          runStatus="partial"
          lookupsNotFilled={[
            {
              objectApiName: 'Account',
              records: 3,
              refusals: [
                {
                  statusCode: 'PARENT_REFUSED',
                  fields: ['ParentId'],
                  count: 2,
                  message: 'the Account record its ParentId names was refused in this run',
                },
                {
                  statusCode: 'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY',
                  fields: ['ParentId', 'Partner__c'],
                  count: 1,
                  message: 'insufficient access rights on cross-reference id',
                },
              ],
            },
          ]}
        />,
      );

      const items = [...screen.getByTestId('control-lookups-not-filled').querySelectorAll('li')];
      expect(items.map((item) => item.textContent)).toEqual([
        'Account: 2 records keep ParentId empty (PARENT_REFUSED).',
        'Account: 1 record keeps ParentId, Partner__c empty ' +
          '(INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY).',
      ]);
    });
  });

  describe('the relations of contacts with their own accounts', () => {
    const said = {
      records: 3,
      given: 2,
      without: { records: 1, fields: ['IsActive'], refusal: 'a direct relation stays active' },
    };

    it('are said with what they were given and the field the target refused, the run partial for them alone', async () => {
      mockStoreState.executionStatus = 'completed';
      render(<ControlPanel runStatus="partial" directRelations={said} />);

      expect(screen.getByTestId('control-run-status').textContent).toBe(
        en.autopilot.control.runPartialRelations,
      );
      const lines = (await screen.findByTestId('forge-results-direct-relations')).textContent;
      expect(lines).toContain('3 relations linked');
      expect(lines).toContain('IsActive');
      expect(lines).toContain('a direct relation stays active');
    });

    it('are followed by what someone set in the records of the run, which stays a success', async () => {
      mockStoreState.executionStatus = 'completed';
      render(
        <ControlPanel
          runStatus="success"
          valuesSetSince={[
            { objectApiName: 'Contact', field: 'ReportsToId', count: 1, recordIds: ['003A'] },
          ]}
        />,
      );

      expect(
        (await screen.findByTestId('autopilot-set-since-Contact-ReportsToId')).textContent,
      ).toContain('003A');
    });

    it('of an event went without its invitation: said, the run partial for that alone', async () => {
      mockStoreState.executionStatus = 'completed';
      render(
        <ControlPanel
          runStatus="partial"
          linkedWithout={[
            { objectApiName: 'EventRelation', field: 'IsInvitee', records: 1, why: 'fixed' },
          ]}
        />,
      );

      expect(screen.getByTestId('control-run-status').textContent).toBe(
        en.autopilot.control.runPartialInvitations,
      );
      expect((await screen.findByTestId('linked-without')).textContent).toContain(
        'linked without IsInvitee, which the target org does not let be updated',
      );
    });

    it('leave the sentence of a run with records refused as it is', () => {
      mockStoreState.executionStatus = 'completed';
      render(<ControlPanel runStatus="partial" failureCount={2} directRelations={said} />);

      expect(screen.getByTestId('control-run-status').textContent).toBe(
        en.autopilot.control.runPartial,
      );
    });

    it('say nothing of a run that had none to give', async () => {
      mockStoreState.executionStatus = 'completed';
      render(
        <ControlPanel
          runStatus="partial"
          directRelations={{ records: 3, given: 0 }}
          linkedWithout={[
            { objectApiName: 'EventRelation', field: 'IsInvitee', records: 1, why: 'fixed' },
          ]}
        />,
      );
      await screen.findByTestId('linked-without');
      expect(screen.queryByTestId('forge-results-direct-relations')).toBeNull();
    });
  });

  describe('its tabs, for the keyboard and a screen reader', () => {
    it('are tabs with the open one selected, one stop in the Tab order, its panel named after it', () => {
      // Plain buttons, the open one told by its underline alone.
      render(<ControlPanel />);
      const stats = screen.getByRole('tab', { name: 'Progress' });
      const node = screen.getByRole('tab', { name: 'Selected object' });
      expect(stats.getAttribute('aria-selected')).toBe('true');
      expect(node.getAttribute('aria-selected')).toBe('false');
      expect(stats.tabIndex).toBe(0);
      expect(node.tabIndex).toBe(-1);
      expect(screen.getByRole('tabpanel', { name: 'Progress' })).toBeDefined();
    });

    it('walk with the arrows, Home and End, the focus following the tab selected', () => {
      render(<ControlPanel />);
      const stats = screen.getByRole('tab', { name: 'Progress' });
      stats.focus();
      fireEvent.keyDown(stats, { key: 'ArrowRight' });
      const node = screen.getByRole('tab', { name: 'Selected object' });
      expect(node.getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(node);
      fireEvent.keyDown(node, { key: 'Home' });
      expect(document.activeElement).toBe(stats);
      fireEvent.keyDown(stats, { key: 'End' });
      expect(document.activeElement).toBe(node);
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Home' });
      expect(document.activeElement).toBe(stats);
    });

    it('open on the details of a node picked on the graph', () => {
      const { rerender } = render(<ControlPanel />);
      mockStoreState = { ...mockStoreState, selectedNodeName: 'Account' };
      rerender(<ControlPanel />);
      expect(
        screen.getByRole('tab', { name: 'Selected object' }).getAttribute('aria-selected'),
      ).toBe('true');
    });
  });

  describe('its two tabs, Progress and Selected object', () => {
    // Four tabs: two said "Select a node to view details" alike, and
    // Compliance said NONE beside three zeros for a run with no framework.

    const ACCOUNT = {
      objectApiName: 'Account',
      status: 'loading',
      progress: 40,
      recordCount: 10,
      successCount: 4,
      failureCount: 0,
      errors: [],
    };

    it('are two, the object picked on the graph named as an object, not a node', async () => {
      render(<ControlPanel />);

      expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
        'Progress',
        'Selected object',
      ]);
      await openSelectedObject();
      expect(screen.getByTestId('node-detail-empty').textContent).toBe(
        en.autopilot.control.noNodeSelected,
      );
      expect(en.autopilot.control.noNodeSelected).not.toMatch(/node/i);
      expect(screen.queryByTestId('anonymization-preview-empty')).toBeNull();
    });

    it('say under Progress the framework the plan anonymizes by, and nothing for a run with none', () => {
      const { rerender } = render(<ControlPanel />);
      expect(screen.queryByTestId('compliance-status')).toBeNull();

      mockStoreState = {
        ...mockStoreState,
        complianceFramework: 'gdpr',
      };
      rerender(<ControlPanel />);
      const tabpanel = screen.getByRole('tabpanel', { name: 'Progress' });
      expect(within(tabpanel).getByTestId('live-stats')).toBeDefined();
      expect(within(tabpanel).getByTestId('framework-badge').textContent).toBe('GDPR');
    });

    it('say under Selected object how its fields are anonymized, beside its details', async () => {
      mockStoreState = {
        ...mockStoreState,
        selectedNodeName: 'Account',
        selectedNode: () => ({
          ...ACCOUNT,
          anonymizationRules: [
            { objectApiName: 'Account', fieldApiName: 'Phone', method: 'fake', piiCategory: 'PII' },
          ],
        }),
      };
      render(<ControlPanel />);
      await openSelectedObject();

      const tabpanel = screen.getByRole('tabpanel', { name: 'Selected object' });
      expect(within(tabpanel).getByTestId('node-detail')).toBeDefined();
      expect(within(tabpanel).getByTestId('anonymization-preview').textContent).toContain('Phone');
    });

    it('says on Skip, with nothing picked, that it skips the object picked', () => {
      render(<ControlPanel />);
      expect(screen.getByTestId('control-skip').textContent).toBe('Skip this object');
    });
  });

  it('says on Skip which node it skips', () => {
    mockStoreState.selectedNodeName = 'Account';
    render(<ControlPanel />);
    expect(screen.getByTestId('control-skip').textContent).toBe('Skip Account');
  });

  it('should post autopilot:skip-node with the selected object when skip is clicked', () => {
    mockStoreState.selectedNodeName = 'Account';
    render(<ControlPanel />);
    fireEvent.click(screen.getByTestId('control-skip'));
    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'autopilot:skip-node',
        payload: { objectApiName: 'Account' },
      }),
    );
  });
});

describe('ControlPanel progress bars', () => {
  beforeEach(() => {
    mockStoreState = {
      liveStats: {
        recordsProcessed: 25,
        recordsTotal: 100,
        apiCallsUsed: 10,
        apiCallsEstimated: 50,
        elapsedMs: 0,
        currentWave: 0,
        totalWaves: 3,
      },
      executionStatus: 'executing',
      selectedNodeName: 'Account',
      complianceFramework: 'none',
      graph: null,
      selectedNode: () => ({
        objectApiName: 'Account',
        status: 'extracting',
        progress: 60,
        recordCount: 100,
        successCount: 60,
        failureCount: 0,
        errors: [],
      }),
      failedCount: () => 0,
      completedCount: () => 0,
      overallProgress: () => 0,
      setExecutionStatus: vi.fn(),
      updateNodeStatus: vi.fn(),
    };
  });

  it('names the live stats bars after the figure they draw', () => {
    render(<ControlPanel />);
    const records = screen.getByRole('progressbar', { name: 'Records Processed' });
    expect(records.getAttribute('aria-valuetext')).toBe('25%');
    const calls = screen.getByRole('progressbar', { name: 'API Calls' });
    expect(calls.getAttribute('aria-valuetext')).toBe('20%');
  });

  it('counts the calls the run made, and gives the plan’s calls as the estimate they are', () => {
    // The plan counts the calls of the rows the scan counted, before anything
    // is read: "10 / 50" under "API Calls" read the guess as the
    // calls the run would make, where the review had said it was estimated.
    render(<ControlPanel />);
    const calls = screen.getByTestId('live-stats-api-calls');

    expect(within(calls).getByText('10')).toBeDefined();
    expect(
      within(calls).getByText(/^About 50 expected, to read the source and write into the target\./),
    ).toBeDefined();
    expect(calls.textContent).not.toContain('/');
  });

  it('names the selected node progress bar', async () => {
    render(<ControlPanel />);
    await openSelectedObject();
    const bar = screen.getByRole('progressbar', { name: 'Progress' });
    expect(bar.getAttribute('aria-valuenow')).toBe('60');
  });

  it('tells a screen reader how far the run has got', () => {
    // A run of several minutes updated only silent DOM: nothing was spoken
    // from start to finish.
    render(<ControlPanel />);
    expect(screen.getByTestId('autopilot-progress-status').textContent).toBe(
      'Autopilot progress: 25%',
    );
  });

  it('tells a screen reader the run finished, and what it wrote', () => {
    mockStoreState = { ...mockStoreState, executionStatus: 'completed' };
    render(<ControlPanel />);
    expect(screen.getByTestId('autopilot-progress-status').textContent).toBe(
      'Autopilot finished. Written: 25 of 100.',
    );
  });

  it('never tells a screen reader a run the user stopped finished', () => {
    mockStoreState = { ...mockStoreState, executionStatus: 'completed' };
    render(<ControlPanel notWritten={['Contact']} />);
    expect(screen.getByTestId('autopilot-progress-status').textContent).toBe(
      'Autopilot stopped before its end. Written: 25 of 100.',
    );
  });
});

describe('ControlPanel node detail — what the node came to', () => {
  /** A settled Order node, as the handler reconciles it at the end of a run. */
  function settledOrder(overrides: Record<string, unknown> = {}) {
    return {
      objectApiName: 'Order',
      status: 'completed',
      progress: 100,
      recordCount: 11,
      successCount: 8,
      failureCount: 2,
      linkedCount: 1,
      errors: [],
      refusals: [
        {
          statusCode: 'INVALID_CROSS_REFERENCE_KEY',
          fields: ['Pricebook2Id'],
          count: 2,
          message: 'invalid cross reference id',
        },
      ],
      statusesApplied: 2,
      statusRefusals: [
        {
          statusCode: 'FIELD_INTEGRITY_EXCEPTION',
          fields: [],
          count: 1,
          message: 'Commande sans produit',
        },
      ],
      ...overrides,
    };
  }

  beforeEach(() => {
    mockStoreState = {
      liveStats: {
        recordsProcessed: 0,
        recordsTotal: 0,
        apiCallsUsed: 0,
        apiCallsEstimated: 0,
        elapsedMs: 0,
        currentWave: 0,
        totalWaves: 0,
      },
      executionStatus: 'completed',
      selectedNodeName: 'Order',
      complianceFramework: 'none',
      graph: null,
      selectedNode: () => settledOrder(),
      failedCount: () => 0,
      completedCount: () => 0,
      overallProgress: () => 0,
      setExecutionStatus: vi.fn(),
      updateNodeStatus: vi.fn(),
    };
  });

  it('says why records were refused: the code, the fields, how many and the message', async () => {
    render(<ControlPanel />);
    await openSelectedObject();

    const refusals = await screen.findByTestId('node-refusals');
    expect(refusals.textContent).toContain('INVALID_CROSS_REFERENCE_KEY');
    expect(refusals.textContent).toContain('Pricebook2Id');
    expect(refusals.textContent).toContain('2 records');
    expect(refusals.textContent).toContain('invalid cross reference id');
  });

  it('says under each refusal what it means and what to do, as Forge says it of the same code', async () => {
    // The list printed the code and the org's words, with no next step.
    render(<ControlPanel />);
    await openSelectedObject();

    const hint = within(await screen.findByTestId('node-refusals')).getByTestId('error-hint');
    expect(hint.textContent).toContain(en.errors.invalidCrossReferenceKey.explanation);
    expect(hint.textContent).toContain(en.errors.invalidCrossReferenceKey.action);
    expect(within(hint).getByRole('link').textContent).toBe(
      'Search Salesforce Help for INVALID_CROSS_REFERENCE_KEY',
    );
  });

  it('shows the records linked to what the target held, and the statuses given back', async () => {
    render(<ControlPanel />);
    await openSelectedObject();

    expect(screen.getByTestId('node-linked').textContent).toContain('1');
    expect(screen.getByTestId('node-statuses').textContent).toContain('2');
    const statusRefusals = await screen.findByTestId('node-status-refusals');
    expect(statusRefusals.textContent).toContain('FIELD_INTEGRITY_EXCEPTION');
    expect(statusRefusals.textContent).toContain('1 record');
  });

  it('says of events the copies and the series it left out, in words of their own', async () => {
    mockStoreState.selectedNode = () =>
      settledOrder({ objectApiName: 'Event', leftToThePlatform: 2 });
    render(<ControlPanel />);
    await openSelectedObject();

    expect(screen.getByTestId('node-left-to-the-platform').textContent).toBe(
      'Left out: copies of events in invitees’ calendars, as Autopilot invites no user in the target, and series, whose occurrences are written one by one2',
    );
  });

  it('shows the records left out because the platform writes them, or what they depend on, itself', async () => {
    // A tracked change is never sent — the platform refuses one from a copy —
    // and neither written nor refused, it would count nowhere else.
    mockStoreState.selectedNode = () =>
      settledOrder({
        leftToThePlatform: 3,
        emailRelationsUntied: 2,
      });
    render(<ControlPanel />);
    await openSelectedObject();

    const leftOut = screen.getByTestId('node-left-to-the-platform');
    expect(leftOut.textContent).toContain('the platform writes them');
    expect(leftOut.textContent).toContain('3');
    // Of them, those that named somebody the target does not hold.
    expect(screen.getByTestId('node-email-relations-untied').textContent).toContain(
      'tied to nobody, no match being found in the target for their contact, lead or user: 2',
    );
  });

  it('says apart the relations of emails nobody writes, of an address their email does not hold, and how to get them', async () => {
    mockStoreState.selectedNode = () => settledOrder({ emailRelationsWithoutAddress: 1 });
    render(<ControlPanel />);
    await openSelectedObject();

    // Not among those the platform writes itself: they are not in the target.
    expect(screen.queryByTestId('node-left-to-the-platform')).toBeNull();
    expect(screen.getByTestId('node-email-relations-without-address').textContent).toBe(
      'Email relations not written, their email in the target not holding their address, and Salesforce taking no new one on an email already saved: 1. ' +
        "The address was left out of the run or of the dataset, the run's user may not read or write it, or the target held those emails before. " +
        'Put that right, delete those emails from the target, then run again.',
    );
  });

  it('says the relations of an event to users, which no run of Autopilot writes', async () => {
    mockStoreState.selectedNode = () =>
      settledOrder({ objectApiName: 'EventRelation', namingUsers: 2 });
    render(<ControlPanel />);
    await openSelectedObject();

    expect(screen.queryByTestId('node-left-to-the-platform')).toBeNull();
    expect(screen.getByTestId('node-naming-users').textContent).toBe(
      'Not written: each names a user, and Autopilot copies none2',
    );
  });

  it('says the records written in another currency, and what became of their amounts', async () => {
    // Said by the command line alone, the panel's node showed nothing of a
    // GBP opportunity written in USD, its amounts converted.
    mockStoreState.selectedNode = () =>
      settledOrder({
        currenciesReplaced: [
          {
            objectApiName: 'Order',
            from: 'GBP',
            to: 'USD',
            chosenBy: 'corporate',
            rows: 2,
            fields: ['TotalAmount'],
          },
        ],
      });
    render(<ControlPanel />);
    await openSelectedObject();

    expect((await screen.findByTestId('forge-results-currencies-row')).textContent).toBe(
      "Order — 2 rows in GBP, written in USD, the target org's corporate currency — amounts " +
        "converted at the source org's rates: TotalAmount",
    );
  });

  it('says the prices left out for their own in the currency written, and linked to it', async () => {
    // Read with the source's own USD price of the same product, a GBP price
    // went in USD beside it, and the target refused one: DUPLICATE_VALUE.
    mockStoreState.selectedNode = () =>
      settledOrder({
        pricesSettled: [{ from: 'GBP', to: 'USD', how: 'replaced', forLines: false, prices: 2 }],
      });
    render(<ControlPanel />);
    await openSelectedObject();

    expect((await screen.findByTestId('results-price-currencies-row')).textContent).toBe(
      "2 prices in GBP, replaced by the source org's own price in USD for the same product and " +
        'price book, and linked to its copy',
    );
  });

  describe('a record held back under a parent the run did not write', () => {
    /** The node of the lines a run held back, as the handler settles it. */
    const heldLines = () =>
      settledOrder({
        objectApiName: 'OpportunityLineItem',
        refusals: [
          {
            statusCode: 'PARENT_NOT_WRITTEN',
            fields: ['OpportunityId'],
            count: 2,
            message:
              'the Opportunity record its OpportunityId names was not written: Opportunity was ' +
              'skipped in this run, and written without it this record would stand without its ' +
              'Opportunity.',
          },
          {
            statusCode: 'PARENT_NOT_WRITTEN',
            fields: ['Product2Id'],
            count: 1,
            message:
              "the Product2 record its Product2Id names was not written: the run's write of " +
              'Product2 failed, and written without it this record would stand without its Product2.',
          },
        ],
        statusRefusals: undefined,
      });

    it('says on its line why the parent was not written, and what to do about each', async () => {
      mockStoreState.selectedNode = heldLines;
      render(<ControlPanel />);
      await openSelectedObject();

      const lines = within(await screen.findByTestId('node-refusals')).getAllByRole('listitem');
      expect(lines.map((line) => line.textContent)).toEqual([
        expect.stringContaining('Opportunity was skipped in this run'),
        expect.stringContaining("the run's write of Product2 failed"),
      ]);
      const [skipped, failed] = lines.map((line) => within(line).getByTestId('error-hint'));
      expect(skipped.textContent).toContain(en.errors.parentNotWritten.skipped.explanation);
      expect(skipped.textContent).toContain(en.errors.parentNotWritten.skipped.action);
      expect(failed.textContent).toContain(en.errors.parentNotWritten.failed.explanation);
      expect(failed.textContent).toContain(en.errors.parentNotWritten.failed.action);
      // Its own code: no search of Salesforce Help for it.
      expect(within(skipped).queryByRole('link')).toBeNull();
    });

    it('says it in the panel’s language', async () => {
      mockStoreState.selectedNode = heldLines;
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await act(async () => {
        await i18n.changeLanguage('fr');
      });
      try {
        render(<ControlPanel />);
        await openSelectedObject();

        const hints = within(await screen.findByTestId('node-refusals')).getAllByTestId(
          'error-hint',
        );
        expect(hints[0].textContent).toContain(fr.errors.parentNotWritten.skipped.explanation);
        expect(hints[1].textContent).toContain(fr.errors.parentNotWritten.failed.action);
      } finally {
        await act(async () => {
          await i18n.changeLanguage('en');
        });
      }
    });
  });

  describe('a node that held back records for record types the running user cannot use', () => {
    /** Two of the deals on one closed type, one on another; the others written. */
    const heldDeals = () =>
      settledOrder({
        objectApiName: 'Opportunity',
        recordCount: 3,
        successCount: 3,
        failureCount: 3,
        linkedCount: 0,
        refusals: [
          {
            statusCode: 'RECORD_TYPE_UNAVAILABLE',
            fields: ['RecordTypeId'],
            count: 2,
            message:
              '2 Opportunity records use record type Hidden_Deal, which the running user cannot ' +
              'use in the target org. Give the running user access to record type Hidden_Deal ' +
              'on Opportunity, or map it to one they have.',
          },
          {
            statusCode: 'RECORD_TYPE_UNAVAILABLE',
            fields: ['RecordTypeId'],
            count: 1,
            message:
              '1 Opportunity record uses record type Partner_Deal, which the running user cannot ' +
              'use in the target org. Give the running user access to record type Partner_Deal ' +
              'on Opportunity, or map it to one they have.',
          },
        ],
        statusRefusals: undefined,
      });

    it('says each record type on a line of its own, with its records and what to change', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      mockStoreState.selectedNode = heldDeals;
      try {
        render(<ControlPanel />);
        await openSelectedObject();

        const lines = within(await screen.findByTestId('node-refusals')).getAllByRole('listitem');
        expect(lines.map((line) => line.textContent)).toEqual([
          expect.stringMatching(/2 records.*record type Hidden_Deal/),
          expect.stringMatching(/1 record.*record type Partner_Deal/),
        ]);
        // Both lines under one code and field: React said two children had
        // the same key, and may keep one line for the other.
        expect(consoleError.mock.calls.map(([first]) => String(first))).not.toContainEqual(
          expect.stringContaining('same key'),
        );
      } finally {
        consoleError.mockRestore();
      }
    });

    it('says under them that the records on the type were held back, not the whole object', async () => {
      // The node wrote three of six: the hint said the object was held back
      // before any of its records were written.
      mockStoreState.selectedNode = heldDeals;
      render(<ControlPanel />);
      await openSelectedObject();

      const [hint] = within(await screen.findByTestId('node-refusals')).getAllByTestId(
        'error-hint',
      );
      expect(hint.textContent).toContain(en.errors.recordTypeHeldBack.explanation);
      expect(en.errors.recordTypeHeldBack.explanation).toContain(
        'the records on it were held back',
      );
      expect(hint.textContent).not.toContain('object was held back');
      expect(hint.textContent).toContain(en.errors.recordTypeHeldBack.action);
    });
  });

  it('shows none of it for a node that wrote everything', async () => {
    mockStoreState.selectedNode = () =>
      settledOrder({
        failureCount: 0,
        linkedCount: 0,
        refusals: [],
        statusesApplied: undefined,
        statusRefusals: undefined,
      });
    render(<ControlPanel />);
    await openSelectedObject();

    expect(screen.queryByTestId('node-refusals')).toBeNull();
    expect(screen.queryByTestId('node-linked')).toBeNull();
    expect(screen.queryByTestId('node-statuses')).toBeNull();
    expect(screen.queryByTestId('node-left-to-the-platform')).toBeNull();
    expect(screen.queryByTestId('forge-results-currencies')).toBeNull();
  });
});
