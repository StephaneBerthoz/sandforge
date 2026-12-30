import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import '../../i18n';
import { CDCEventFeed } from './CDCEventFeed';
import { useCDCLiveStore } from '../../stores/useCDCLiveStore';
import type { CDCFeedEvent } from '../../stores/useCDCLiveStore';

vi.mock('../../hooks/useVSCodeApi', () => ({
  getVscodeApi: () => ({
    postMessage: vi.fn(),
    getState: () => undefined,
    setState: () => undefined,
  }),
}));

/**
 * Mock VirtualList to render all items directly (jsdom has no layout engine).
 */
vi.mock('../../components/ui/VirtualList', () => ({
  VirtualList: <T,>({
    items,
    renderItem,
    keyExtractor,
    emptyMessage,
  }: {
    items: T[];
    renderItem: (item: T, index: number) => React.ReactNode;
    keyExtractor: (item: T, index: number) => string;
    emptyMessage?: string;
  }) => {
    if (items.length === 0) {
      return <div data-testid="virtual-list">{emptyMessage ?? 'No items'}</div>;
    }
    return (
      <div data-testid="virtual-list" role="list">
        {items.map((item, index) => (
          <div key={keyExtractor(item, index)} role="listitem">
            {renderItem(item, index)}
          </div>
        ))}
      </div>
    );
  },
}));

function makeMockEvent(replayId: number, overrides?: Partial<CDCFeedEvent>): CDCFeedEvent {
  return {
    replayId,
    objectApiName: 'Account',
    changeType: 'UPDATE',
    recordIds: [`001${String(replayId).padStart(15, '0')}`],
    commitTimestamp: new Date().toISOString(),
    changedFields: { Name: `Test ${replayId}` },
    commitUser: '005xx000001Sv0p',
    applied: false,
    ...overrides,
  };
}

describe('CDCEventFeed', () => {
  beforeEach(() => {
    useCDCLiveStore.getState().reset();
  });

  it('should render empty state when no events', () => {
    render(<CDCEventFeed />);
    expect(screen.getByTestId('cdc-event-feed')).toBeDefined();
    expect(screen.getByText(/No change received yet/)).toBeDefined();
  });

  // "14 seconds ago" stayed on a line for as long as no other came.
  it('says how long ago each change was made as time passes, on one timer', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-30T14:32:10.000Z') });
    try {
      const { pushEvents } = useCDCLiveStore.getState();
      pushEvents([
        makeMockEvent(1, { commitTimestamp: '2026-12-30T14:32:00.000Z' }),
        makeMockEvent(2, { commitTimestamp: '2026-12-30T14:32:05.000Z' }),
      ]);
      render(<CDCEventFeed />);
      expect(screen.getByTestId('cdc-event-row-0').textContent).toContain('10 seconds ago');
      expect(vi.getTimerCount()).toBe(1);

      act(() => vi.advanceTimersByTime(4_000));
      expect(screen.getByTestId('cdc-event-row-0').textContent).toContain('14 seconds ago');
      expect(screen.getByTestId('cdc-event-row-1').textContent).toContain('9 seconds ago');

      act(() => vi.advanceTimersByTime(5 * 60_000));
      expect(screen.getByTestId('cdc-event-row-1').textContent).toContain('5 minutes ago');
      expect(vi.getTimerCount()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts the changes of each session under a head with its hour, the running one said so', () => {
    const store = useCDCLiveStore.getState();
    useCDCLiveStore.setState({ sessionStartedAt: new Date(2020, 0, 2, 9, 5).toISOString() });
    store.pushEvents([makeMockEvent(1), makeMockEvent(2)]);
    const now = new Date();
    useCDCLiveStore.setState({ sessionStartedAt: now.toISOString(), status: 'syncing' });
    // The source numbers its changes on: the new session is sent the last again.
    store.pushEvents([makeMockEvent(2)]);
    render(<CDCEventFeed />);

    const lines = screen.getAllByRole('listitem').map((line) => line.textContent ?? '');
    expect(lines).toHaveLength(5);
    expect(lines[0]).toMatch(/^Session started 1\/2\/20, 9:05/);
    expect(lines[3]).toBe(
      `Current session, started ${now.toLocaleTimeString('en', { timeStyle: 'short' })}`,
    );

    act(() => useCDCLiveStore.setState({ status: 'disconnected' }));
    expect(screen.getAllByTestId('cdc-session-head')[1].textContent).toMatch(/^Session started /);
  });

  it('heads the last column Status, in a word', () => {
    // It read "St", which says nothing to anyone.
    render(<CDCEventFeed />);

    const header = screen.getByTestId('cdc-event-feed').firstElementChild as HTMLElement;
    expect(header.lastElementChild?.textContent).toBe('Status');
  });

  it('should render event rows with correct data', () => {
    useCDCLiveStore
      .getState()
      .pushEvents([
        makeMockEvent(1, { objectApiName: 'Account', changeType: 'CREATE' }),
        makeMockEvent(2, { objectApiName: 'Contact', changeType: 'UPDATE' }),
      ]);

    render(<CDCEventFeed />);
    expect(screen.getByTestId('cdc-event-row-0')).toBeDefined();
    expect(screen.getByTestId('cdc-event-row-1')).toBeDefined();
    expect(screen.getByText('Account')).toBeDefined();
    expect(screen.getByText('Contact')).toBeDefined();
  });

  it('should render change type badges with correct variants', () => {
    useCDCLiveStore
      .getState()
      .pushEvents([
        makeMockEvent(1, { changeType: 'CREATE' }),
        makeMockEvent(2, { changeType: 'DELETE' }),
      ]);

    render(<CDCEventFeed />);
    expect(screen.getByText('Create')).toBeDefined();
    expect(screen.getByText('Delete')).toBeDefined();
  });

  it('should render applied status indicator as checkmark for applied events', () => {
    useCDCLiveStore.getState().pushEvents([makeMockEvent(1, { applied: true })]);

    render(<CDCEventFeed />);
    const row = screen.getByTestId('cdc-event-row-0');
    // Drawn: on the codicon font, which never reaches a webview, the span
    // painted nothing.
    expect(row.querySelector('[data-testid="icon-check"]')?.tagName.toLowerCase()).toBe('svg');
  });

  it('should render error status indicator for events with errors', () => {
    useCDCLiveStore.getState().pushEvents([makeMockEvent(1, { error: 'Insert failed' })]);

    render(<CDCEventFeed />);
    const row = screen.getByTestId('cdc-event-row-0');
    expect(row.querySelector('[data-testid="icon-error"]')?.tagName.toLowerCase()).toBe('svg');
  });

  it.each([
    ['applied', 'check', 'Written to the target'],
    ['watched', 'eye', 'Watched only, not written'],
    ['kept-target', 'shield', 'Not written: the target record was edited after this change'],
    ['held', 'question', 'Held for a decision under Conflicts'],
    ['deletes-off', 'circle-slash', 'Deletion not applied: deletes are off for this object'],
    ['own-write', 'reply', 'Written by this session; not applied again'],
    [
      'event-copy',
      'circle-slash',
      "Not written: the copy of an event in an invitee's calendar, which Salesforce keeps with the event",
    ],
    [
      'series',
      'circle-slash',
      'Not written: the row of a series, whose occurrences are each written on their own',
    ],
    ['nothing-to-write', 'circle-slash', 'Nothing to write in the target'],
    ['undecided', 'circle-slash', 'Not written: the session stopped before a decision'],
  ] as const)('says in words what became of a %s change', (outcome, icon, words) => {
    useCDCLiveStore.getState().pushEvents([makeMockEvent(1, { outcome })]);

    render(<CDCEventFeed />);
    const row = screen.getByTestId('cdc-event-row-0');
    expect(row.getAttribute('data-outcome')).toBe(outcome);
    const drawn = row.querySelector('[data-testid="cdc-event-outcome-icon"]');
    expect(drawn?.getAttribute('title')).toBe(words);
    expect(drawn?.querySelector(`svg[data-testid="icon-${icon}"]`)).not.toBeNull();
    expect(row.textContent).toContain(words);
  });

  it('gives a screen reader the reason a change was not written', () => {
    useCDCLiveStore
      .getState()
      .pushEvents([
        makeMockEvent(1, { outcome: 'failed', error: 'ENTITY_IS_LOCKED: the record is locked' }),
      ]);

    render(<CDCEventFeed />);
    const row = screen.getByTestId('cdc-event-row-0');
    expect(row.querySelector('[data-testid="cdc-event-outcome-icon"]')?.getAttribute('title')).toBe(
      'ENTITY_IS_LOCKED: the record is locked',
    );
    expect(row.textContent).toContain('Not written: ENTITY_IS_LOCKED: the record is locked');
  });

  it('says which fields a change was written without, and why', () => {
    useCDCLiveStore.getState().pushEvents([
      makeMockEvent(1, {
        outcome: 'applied',
        applied: true,
        leftOut: [
          { field: 'Status', reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad' },
          { field: 'AccountId' },
        ],
      }),
    ]);

    render(<CDCEventFeed />);
    const row = screen.getByTestId('cdc-event-row-0');
    const words =
      'Written to the target without Status (INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad), ' +
      'AccountId (the record it names is not in the target)';
    const drawn = row.querySelector('[data-testid="cdc-event-outcome-icon"]');
    expect(drawn?.getAttribute('title')).toBe(words);
    expect(drawn?.querySelector('svg[data-testid="icon-info"]')).not.toBeNull();
    expect(row.textContent).toContain(words);
  });

  it('keeps events of two objects apart when their replay ids meet', () => {
    // A replay id counts within its channel: Lead and Contact can each send a
    // 42. Keyed on the id alone, React takes the two rows for one and may
    // drop or reuse either on the next batch — it says so on the console.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    useCDCLiveStore
      .getState()
      .pushEvents([
        makeMockEvent(42, { objectApiName: 'Lead' }),
        makeMockEvent(42, { objectApiName: 'Contact' }),
      ]);

    render(<CDCEventFeed />);

    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    const duplicateKeys = consoleError.mock.calls.filter((args) =>
      String(args[0]).includes('same key'),
    );
    consoleError.mockRestore();
    expect(duplicateKeys).toEqual([]);
  });

  it('should show event count in footer', () => {
    useCDCLiveStore.getState().pushEvents([makeMockEvent(1), makeMockEvent(2), makeMockEvent(3)]);

    render(<CDCEventFeed />);
    const countEl = screen.getByTestId('cdc-event-count');
    expect(countEl.textContent).toContain('3');
  });

  it('should truncate record IDs with "+N more" when more than 2', () => {
    useCDCLiveStore.getState().pushEvents([
      makeMockEvent(1, {
        recordIds: ['001A', '001B', '001C', '001D'],
      }),
    ]);

    render(<CDCEventFeed />);
    const row = screen.getByTestId('cdc-event-row-0');
    expect(row.textContent).toContain('+2 more');
  });

  describe('a change whose records did not all end the same way', () => {
    const row = (event: Partial<CDCFeedEvent>): HTMLElement => {
      useCDCLiveStore.getState().pushEvents([makeMockEvent(1, event)]);
      render(<CDCEventFeed />);
      return screen.getByTestId('cdc-event-row-0');
    };
    const written = Array.from({ length: 199 }, (_, i) => `00QW${i}`);

    it('says how many were written, and names the one that was not with why', () => {
      const line = row({
        recordIds: [...written.slice(0, 40), '00QKEPT', ...written.slice(40)],
        outcome: 'in-part',
        parts: [
          { outcome: 'applied', recordIds: written },
          { outcome: 'kept-target', recordIds: ['00QKEPT'] },
        ],
      });

      expect(screen.getByTestId('cdc-event-parts').textContent).toBe(
        '199 written · 1 not written: 00QKEPT (edited in the target after this change)',
      );
      expect(line.getAttribute('data-outcome')).toBe('in-part');
      expect(line.textContent).not.toContain('Written to the target');
      expect(line.textContent).toContain('Not the same for all its records');
      expect(line.querySelector('[data-testid="icon-check"]')).toBeNull();
      expect(line.querySelector('[data-testid="icon-info"]')).not.toBeNull();
    });

    it('names two records left and counts the others, all of them on hover', () => {
      row({
        outcome: 'in-part',
        parts: [
          { outcome: 'applied', recordIds: ['00QW1', '00QW2'] },
          { outcome: 'kept-target', recordIds: ['00Q1', '00Q2', '00Q3', '00Q4'] },
        ],
      });

      const said = screen.getByTestId('cdc-event-parts');
      expect(said.textContent).toBe(
        '2 written · 4 not written: 00Q1, 00Q2 +2 more (edited in the target after this change)',
      );
      expect(said.getAttribute('title')).toBe(
        '2 written: 00QW1, 00QW2\n' +
          '4 not written: 00Q1, 00Q2, 00Q3, 00Q4 (edited in the target after this change)',
      );
    });

    it('says each way a record can end beside those written', () => {
      row({
        outcome: 'in-part',
        parts: [
          { outcome: 'applied', recordIds: ['00Q1'] },
          { outcome: 'applied', recordIds: ['00Q2'], leftOut: [{ field: 'AccountId' }] },
          { outcome: 'held', recordIds: ['00Q3', '00Q4'] },
          { outcome: 'failed', recordIds: ['00Q5'], error: 'ENTITY_IS_LOCKED: locked' },
          { outcome: 'undecided', recordIds: ['00Q6'] },
          { outcome: 'nothing-to-write', recordIds: ['00Q7'] },
        ],
      });

      expect(screen.getByTestId('cdc-event-parts').textContent?.split(' · ')).toEqual([
        '1 written',
        '1 written without AccountId (the record it names is not in the target): 00Q2',
        '2 held for a decision: 00Q3, 00Q4',
        '1 not written: 00Q5 (ENTITY_IS_LOCKED: locked)',
        '1 not written: 00Q6 (the session stopped before a decision)',
        'nothing to write for 1: 00Q7',
      ]);
    });

    it('is not said written whole when some of its records went without a field', () => {
      const line = row({
        outcome: 'applied',
        applied: true,
        parts: [
          { outcome: 'applied', recordIds: ['00Q1'] },
          {
            outcome: 'applied',
            recordIds: ['00Q2'],
            leftOut: [{ field: 'Status', reason: 'bad value' }],
          },
        ],
      });

      expect(screen.getByTestId('cdc-event-parts').textContent).toBe(
        '1 written · 1 written without Status (bad value): 00Q2',
      );
      expect(line.querySelector('[data-testid="icon-info"]')).not.toBeNull();
      expect(line.textContent).toContain('Written to the target');
    });

    it('says it whole again once its last decision wrote the others', () => {
      const line = row({
        objectApiName: 'Lead',
        recordIds: ['00Q1', '00Q2'],
        outcome: 'in-part',
        parts: [
          { outcome: 'applied', recordIds: ['00Q1'] },
          { outcome: 'held', recordIds: ['00Q2'] },
        ],
      });

      act(() =>
        useCDCLiveStore
          .getState()
          .settleEvents([
            { objectApiName: 'Lead', replayId: 1, applied: true, outcome: 'applied' },
          ]),
      );

      expect(line.getAttribute('data-outcome')).toBe('applied');
      expect(line.textContent).toContain('Written to the target');
      expect(line.textContent).toContain('00Q1, 00Q2');
      expect(screen.queryByTestId('cdc-event-parts')).toBeNull();
    });
  });
});
