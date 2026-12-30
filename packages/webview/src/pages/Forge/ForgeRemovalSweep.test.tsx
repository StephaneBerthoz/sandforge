import type { ReactElement } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, renderHook, screen, act, within, fireEvent } from '@testing-library/react';
import type {
  BaseMessage,
  ForgeRunBeside,
  ForgeSweepListing,
  ForgeSweepRefusalReason,
  ForgeSweepResult,
} from '@sandforge/shared';
import i18n from '../../i18n';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';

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

import {
  ForgeRemovalSweep,
  ForgeRunSweepMark,
  ForgeRunSweepResult,
  ForgeSweepListingView,
  useRemovalSweep,
  useSweepLeft,
} from './ForgeRemovalSweep';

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

/** What a sweep found after a clone: tasks and an asset its automation created. */
const LISTING: ForgeSweepListing = {
  window: { from: '2026-10-15T08:59:59Z', to: '2026-10-15T09:03:00Z' },
  looked: ['Case', 'Task', 'FeedItem', 'Asset'],
  found: [
    { objectApiName: 'Task', count: 35, names: ['Welcome call', 'Follow up', 'Check risk'] },
    { objectApiName: 'Asset', count: 1, names: ['Insured risk'] },
  ],
  unread: [],
  handWork: [],
};

/**
 * What a sweep told the run's ties lists, as the extension classes it: tasks
 * and an asset made for the run, a task on a record it wrote over, one that
 * came late, one tied to nothing, and one someone changed since.
 */
const TOLD: ForgeSweepListing = {
  ...LISTING,
  found: [
    {
      objectApiName: 'Task',
      count: 6,
      names: ['Welcome call'],
      classes: { made: 3, sameSave: 2, madeOver: 1, late: 1, untied: 1, changed: 1 },
    },
    {
      objectApiName: 'Asset',
      count: 1,
      names: ['Insured risk'],
      classes: { made: 1, madeOver: 0, late: 0, untied: 0 },
    },
  ],
  late: [{ objectApiName: 'Task', count: 1 }],
  untied: { objects: [{ objectApiName: 'Task', count: 1 }] },
};

describe('ForgeRemovalSweep', () => {
  beforeEach(() => mockPostMessage.mockClear());

  it('says how many of an object the run may have written itself, in a call no answer came for', () => {
    const [task, asset] = TOLD.found;
    render(
      <ForgeSweepListingView listing={{ ...TOLD, found: [{ ...task, ofCalls: 4 }, asset] }} />,
    );
    expect(screen.getByTestId('forge-sweep-of-calls-Task').textContent).toBe(
      '4 of them at most are what the run itself wrote, in a call no answer came for',
    );
    expect(screen.queryByTestId('forge-sweep-of-calls-Asset')).toBeNull();
  });

  it('says it of the others, where some are known as the call’s by the values sent', () => {
    const [task] = TOLD.found;
    render(
      <ForgeSweepListingView
        listing={{
          ...TOLD,
          found: [
            {
              ...task,
              count: 5,
              classes: { made: 5, ofCall: 3, madeOver: 0, late: 0, untied: 0 },
              ofCalls: 1,
            },
          ],
        }}
      />,
    );
    expect(screen.getByTestId('forge-sweep-of-calls-Task').textContent).toBe(
      '1 of the others at most is what the run itself wrote, in a call no answer came for',
    );
  });

  it('reads, for the run named, what a sweep would take, and lists it per object', () => {
    render(<ForgeRemovalSweep forgeId="forge-1" org="DEV-SANDBOX" />);

    expect(sentAll('forge:undo-sweep:request').map((m) => m.payload)).toEqual([
      { forgeId: 'forge-1' },
    ]);
    expect(screen.getByTestId('forge-sweep-loading').textContent).toBe(
      "Reading what DEV-SANDBOX's automation created during the run…",
    );

    answer('forge:undo-sweep:request', 'forge:undo-sweep:response', {
      forgeId: 'forge-1',
      listing: LISTING,
    });

    expect(screen.getByRole('heading').textContent).toBe('What the sweep deletes from DEV-SANDBOX');
    expect(screen.getByTestId('forge-sweep-found-Task').textContent).toContain('Task: 35 records');
    expect(screen.getByTestId('forge-sweep-found-Asset').textContent).toContain('Asset: 1 record');
    // Names on demand, behind a disclosure; more than shown says so.
    const names = within(screen.getByTestId('forge-sweep-found-Task')).getByText(
      'Welcome call, Follow up, Check risk, …',
    );
    expect(names.closest('details')).not.toBeNull();
    expect(screen.getByTestId('forge-sweep-window').textContent).toContain(
      'in: Case, Task, FeedItem, Asset',
    );
  });

  it('says the read failed rather than that nothing would be swept', () => {
    render(<ForgeRemovalSweep forgeId="forge-1" org="DEV-SANDBOX" />);
    const request = sentAll('forge:undo-sweep:request').pop();
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'err',
            type: 'forge:undo-sweep:error',
            timestamp: Date.now(),
            correlationId: request?.id,
            payload: { message: 'INVALID_SESSION_ID', code: 'SWEEP_ERROR', retryable: true },
          },
        }),
      );
    });

    expect(screen.getByTestId('forge-sweep-error').textContent).toContain('INVALID_SESSION_ID');
    expect(screen.queryByTestId('forge-sweep-none')).toBeNull();
  });

  it('reads nothing while no run is named', () => {
    render(<ForgeRemovalSweep forgeId={undefined} org="DEV-SANDBOX" />);
    expect(sentAll('forge:undo-sweep:request')).toEqual([]);
    expect(screen.queryByTestId('forge-removal-sweep')).toBeNull();
  });

  it('offers the ticks it is handed under the list it read', () => {
    const onTicksChange = vi.fn();
    render(
      <ForgeRemovalSweep
        forgeId="forge-1"
        org="DEV-SANDBOX"
        ticks={{}}
        onTicksChange={onTicksChange}
      />,
    );
    answer('forge:undo-sweep:request', 'forge:undo-sweep:response', {
      forgeId: 'forge-1',
      listing: TOLD,
    });

    fireEvent.click(screen.getByTestId('forge-sweep-late-tick'));
    expect(onTicksChange).toHaveBeenCalledWith({ sweepLate: true });
  });
});

describe('useRemovalSweep', () => {
  it('asks nothing of a sweep that is not ticked, a tick left under it included', () => {
    const { result } = renderHook(() => useRemovalSweep());
    expect(result.current.sweep).toBe(false);
    expect(result.current.asked).toEqual({});

    act(() => result.current.setTicks({ sweepLate: true }));
    expect(result.current.asked).toEqual({});
  });

  it('asks the sweep with its ticks once it is ticked', () => {
    const { result } = renderHook(() => useRemovalSweep());
    act(() => result.current.setSweep(true));
    expect(result.current.asked).toEqual({ sweep: true });

    act(() => result.current.setTicks({ sweepLate: true, sweepUntied: true }));
    expect(result.current.asked).toEqual({ sweep: true, sweepLate: true, sweepUntied: true });
  });

  // A tick answers the list read for this opening: left on for the next, it
  // deleted what nobody had looked at.
  it('sets both ticks back whenever the sweep is ticked or unticked', () => {
    const { result } = renderHook(() => useRemovalSweep());
    act(() => result.current.setSweep(true));
    act(() => result.current.setTicks({ sweepUntied: true }));

    act(() => result.current.setSweep(false));
    expect(result.current.ticks).toEqual({});
    act(() => result.current.setSweep(true));
    expect(result.current.asked).toEqual({ sweep: true });
  });
});

describe('useSweepLeft', () => {
  const found: ForgeSweepListing['found'] = [
    { objectApiName: 'Task', count: 2, names: [] },
    { objectApiName: 'Event', count: 1, names: [] },
  ];
  /** What a removal of the run answered of its sweep. */
  const answered = (sweep: Partial<ForgeSweepResult>, runId = 'run-1') => ({
    runId,
    sweep: { status: 'success' as const, objects: [], unread: [], handWork: [], ...sweep },
  });
  /** What a sweep did to an object's records, those it left refused by the org. */
  const took = (objectApiName: string, count: number, deleted: number, alreadyGone = 0) => ({
    objectApiName,
    found: count,
    deleted,
    alreadyGone,
    keptChanged: 0,
    refused: count - deleted - alreadyGone,
    reasons: [],
  });
  const card = () => {
    const initialProps: { runId: string; removed?: ReturnType<typeof answered> } = {
      runId: 'run-1',
    };
    return renderHook(({ runId, removed }) => useSweepLeft(runId, removed), { initialProps });
  };

  it('counts what the last list showed, until a list shows nothing or a sweep took it', () => {
    const { result, rerender } = card();
    expect(result.current.left).toBe(0);
    act(() => result.current.note({ found }));
    expect(result.current.left).toBe(3);
    act(() => result.current.note({ found: [] }));
    expect(result.current.left).toBe(0);

    act(() => result.current.note({ found }));
    rerender({
      runId: 'run-1',
      removed: answered({ objects: [took('Task', 2, 1, 1), took('Event', 1, 1)] }),
    });
    expect(result.current.left).toBe(0);
  });

  it('says a sweep that could not read all it looks at, until one that did', () => {
    const { result, rerender } = card();
    expect(result.current.notAllRead).toBe(false);
    const unread = [{ objectApiName: 'Note', reason: 'x', mayPass: true as const }];
    rerender({ runId: 'run-1', removed: answered({ status: 'partial', unread }) });
    expect(result.current).toMatchObject({ left: 0, notAllRead: true });

    // What the org refuses each time is no read another sweep makes.
    rerender({
      runId: 'run-1',
      removed: answered({ unread: [{ objectApiName: 'Note', reason: 'refused' }] }),
    });
    expect(result.current.notAllRead).toBe(false);
  });

  it('counts, after a sweep that took a part, what it left alone', () => {
    const { result, rerender } = card();
    act(() => result.current.note({ found }));
    rerender({
      runId: 'run-1',
      removed: answered({
        status: 'partial',
        objects: [took('Task', 2, 1), took('Event', 1, 0, 1)],
      }),
    });
    expect(result.current.left).toBe(1);
  });

  it('goes on counting what a sweep that ended a success left for a tick', () => {
    const { result, rerender } = card();
    act(() => result.current.note({ found }));
    rerender({
      runId: 'run-1',
      removed: answered({
        objects: [took('Event', 1, 1)],
        left: [
          {
            class: 'late',
            objects: [{ objectApiName: 'Task', count: 2 }],
            option: '--sweep-late',
          },
        ],
      }),
    });
    expect(result.current.left).toBe(2);
  });

  it('keeps the count of an object the sweep could not read, and all of it when it took nothing in', () => {
    const { result, rerender } = card();
    act(() => result.current.note({ found }));
    rerender({
      runId: 'run-1',
      removed: answered({ status: 'refused', refusal: 'declined' }),
    });
    expect(result.current.left).toBe(3);
    rerender({ runId: 'run-1', removed: answered({ status: 'cancelled' }) });
    expect(result.current.left).toBe(3);
    rerender({
      runId: 'run-1',
      removed: answered({
        objects: [took('Event', 1, 1)],
        unread: [{ objectApiName: 'Task', reason: 'the org did not answer' }],
      }),
    });
    expect(result.current.left).toBe(2);
  });

  it('counts once an object the sweep read and could not read a lookup of, or could not read twice', () => {
    const { result, rerender } = card();
    act(() => result.current.note({ found }));
    const lookup = { objectApiName: 'Task', reason: 'what its WhatId points at could not be read' };
    rerender({
      runId: 'run-1',
      removed: answered({
        objects: [took('Task', 2, 2), took('Event', 1, 1)],
        unread: [lookup, lookup],
      }),
    });
    expect(result.current.left).toBe(0);

    act(() => result.current.note({ found }));
    rerender({
      runId: 'run-1',
      removed: answered({ objects: [took('Event', 1, 1)], unread: [lookup, lookup] }),
    });
    expect(result.current.left).toBe(2);
  });

  it('counts nothing no sweep takes: an object past the bound, a class its list says cannot be asked for', () => {
    const { result, rerender } = card();
    act(() =>
      result.current.note({
        found: [
          { objectApiName: 'FeedItem', count: 10001, names: [], overBound: true },
          {
            objectApiName: 'Task',
            count: 6,
            names: [],
            classes: { made: 1, madeOver: 0, late: 2, untied: 3 },
          },
        ],
        untied: { objects: [{ objectApiName: 'Task', count: 3 }], refusal: 'hand work, likely' },
        lateRefusal: 'a Frozen load wrote by then',
      }),
    );
    expect(result.current.left).toBe(1);
    rerender({
      runId: 'run-1',
      removed: answered({
        objects: [took('Task', 1, 1)],
        left: [
          {
            class: 'untied',
            objects: [{ objectApiName: 'Task', count: 3 }],
            option: '--sweep-untied',
            refusal: 'hand work, likely',
          },
        ],
      }),
    });
    expect(result.current.left).toBe(0);
  });

  it('says nothing of another run', () => {
    const { result, rerender } = card();
    act(() => result.current.note({ found }));
    rerender({ runId: 'run-2' });
    expect(result.current.left).toBe(0);
    rerender({
      runId: 'run-2',
      removed: answered({ status: 'partial', objects: [took('Task', 2, 1)] }),
    });
    expect(result.current.left).toBe(0);
  });
});

describe('ForgeSweepListingView', () => {
  it('says the refusal and the hand work behind it, and lists nothing to delete', () => {
    render(
      <ForgeSweepListingView
        listing={{
          ...LISTING,
          found: [],
          handWork: [{ objectApiName: 'Opportunity', count: 2 }],
          refusal: 'hand work, likely',
        }}
      />,
    );

    expect(screen.getByTestId('forge-sweep-hand-work-Opportunity').textContent).toContain(
      'Opportunity: 2 records',
    );
    expect(screen.getByTestId('forge-sweep-refusal').textContent).toBe(
      'The sweep is refused, and deletes nothing: hand work, likely',
    );
    expect(screen.queryByTestId('forge-sweep-none')).toBeNull();
  });

  it('says what it leaves whatever is ticked: records of an object never deleted there', () => {
    render(
      <ForgeSweepListingView
        listing={{
          ...LISTING,
          leftInPlace: [
            { objectApiName: 'Contact', count: 2 },
            { objectApiName: 'Task', count: 1 },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('forge-sweep-left-in-place').textContent).toBe(
      'Left, whatever the sweep is asked — records of an object the configuration deactivates ' +
        'and never deletes, and what hangs from them alone: Contact (2), Task (1)',
    );
  });

  it('names the first records of the hand work it found, by name and Id, and how many more', () => {
    // Told to look at them, the person had a count and nothing to find them by.
    // As many as one call writes: past them, their count.
    const records = Array.from({ length: 202 }, (_, n) => ({
      id: `500${String(n + 1).padStart(12, '0')}AAA`,
      ...(n === 1 ? {} : { name: `0000${n + 1}` }),
    }));
    render(
      <ForgeSweepListingView
        listing={{
          ...LISTING,
          found: [],
          handWork: [
            { objectApiName: 'Case', count: 202, ofCalls: 200, records },
            { objectApiName: 'Asset', count: 1 },
          ],
        }}
      />,
    );

    const said = screen.getByTestId('forge-sweep-hand-work-Case').textContent ?? '';
    expect(said).toContain('00001 (500000000000001AAA), 500000000000002AAA, 00003 (');
    expect(said).toContain('(500000000000200AAA) and 2 more');
    expect(said).not.toContain('500000000000201AAA');
    expect(screen.getByTestId('forge-sweep-hand-work-Asset').querySelector('details')).toBeNull();
  });

  it('says which it knows as the call’s by the values sent, and what the match cannot tell', () => {
    render(
      <ForgeSweepListingView
        listing={{
          ...LISTING,
          found: [
            {
              objectApiName: 'Account',
              count: 32,
              names: ['Riverside Clinic'],
              classes: { made: 32, ofCall: 30, madeOver: 0, late: 0, untied: 0 },
            },
          ],
        }}
      />,
    );

    const said = screen.getByTestId('forge-sweep-found-Account').textContent ?? '';
    expect(said).toContain(
      "30 written by the run's call that got no answer, known by the values the call sent",
    );
    // The two others are its automation's, and warned about as such.
    expect(said).toContain('2 made for the run');
    expect(screen.getByTestId('forge-sweep-own-work')).toBeDefined();
    expect(screen.getByTestId('forge-sweep-own-work-of-call').textContent).toContain(
      "the two could not be told apart: check the records listed as the call's before you confirm",
    );
  });

  it('warns of nothing made under the run’s records when all it takes is the call’s', () => {
    render(
      <ForgeSweepListingView
        listing={{
          ...LISTING,
          found: [
            {
              objectApiName: 'Account',
              count: 30,
              names: [],
              classes: { made: 30, ofCall: 30, madeOver: 0, late: 0, untied: 0 },
            },
          ],
        }}
      />,
    );

    expect(screen.queryByTestId('forge-sweep-own-work')).toBeNull();
    expect(screen.getByTestId('forge-sweep-own-work-of-call')).toBeDefined();
  });

  it('names each record of the call by its name, its Id and when it was created, two hundred at most, and says until when it looked for them', () => {
    const records = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: `001${String(i + 1).padStart(12, '0')}AAA`,
        ...(i === 1 ? {} : { name: `Imported Account ${i + 1}` }),
        created: '2026-09-20T10:05:45Z',
      }));
    const listed = (count: number) =>
      render(
        <ForgeSweepListingView
          listing={{
            ...LISTING,
            found: [
              {
                objectApiName: 'Account',
                count,
                names: ['Imported Account 1', 'Imported Account 3', 'Imported Account 4'],
                classes: { made: count, ofCall: count, madeOver: 0, late: 0, untied: 0 },
                callRecords: records(count),
              },
            ],
            callWindows: [{ objectApiName: 'Account', until: '2026-09-20T10:12:05Z' }],
          }}
        />,
      );
    const { unmount } = listed(30);

    const list = screen.getByTestId('forge-sweep-call-records-Account');
    expect(list.querySelector('summary')?.textContent).toBe(
      "What the run's call wrote, by name, Id and time of creation",
    );
    const lines = [...list.querySelectorAll('li')].map((line) => line.textContent ?? '');
    expect(lines).toHaveLength(30);
    expect(lines[0]).toMatch(
      /^Imported Account 1 \(001000000000001AAA\), created 2026-09-20 \d\d:05:45$/,
    );
    expect(lines[1]).toMatch(/^001000000000002AAA, created 2026-09-20 \d\d:05:45$/);
    // Three of them by name under it said nothing more.
    expect(screen.queryByText('A few of them by name')).toBeNull();
    expect(screen.getByTestId('forge-sweep-call-window-Account').textContent).toMatch(
      /^Account: looked for until 2026-09-20 \d\d:12:05, the end of the ten minutes the org lets a call last/,
    );
    unmount();

    listed(230);
    const more = screen.getByTestId('forge-sweep-call-records-Account');
    expect(more.querySelectorAll('li')).toHaveLength(201);
    expect(more.querySelector('li:last-child')?.textContent).toBe('and 30 more');
  });

  it('names the run of this machine that may have written the rows the call sent, and what to do', () => {
    const beside = (runs: ForgeRunBeside[], count = 30) =>
      render(
        <ForgeSweepListingView
          listing={{
            ...LISTING,
            found: [],
            callsBeside: [{ objectApiName: 'Account', count, runs }],
          }}
        />,
      );
    const from = '2026-09-20T10:04:30.000Z';
    const to = '2026-09-20T10:05:30.000Z';
    const { unmount } = beside([
      { action: 'seed_csv_import', from, to },
      { action: 'sync_execute', from, to, unanswered: true },
      { to },
      { to, notRead: '/runs/unread.ndjson' },
    ]);

    const said = screen.getByTestId('forge-sweep-calls-beside-Account').textContent ?? '';
    expect(said).toContain('Account: 30 records hold the values of rows the call sent');
    expect(said).toMatch(
      /CSV import, from 2026-09-20 \d\d:04:30 to 2026-09-20 \d\d:05:30; Sync run, one of whose own calls, sent 2026-09-20 \d\d:04:30, got no answer; a run nothing here names, until 2026-09-20 \d\d:05:30; a run kept in \/runs\/unread\.ndjson, which cannot be read\. They are left/,
    );
    expect(said).toContain('delete in the org those this run wrote, then ask for the list again');
    unmount();
    beside([{ action: 'seed_execute' }], 1);
    expect(screen.getByTestId('forge-sweep-calls-beside-Account').textContent).toContain(
      'another run of this machine may have written it: seed. It is left',
    );
  });

  it('marks, among what stays, a record that holds the values of a row the call sent', () => {
    render(
      <ForgeSweepListingView
        listing={{
          ...LISTING,
          found: [],
          handWork: [
            {
              objectApiName: 'Account',
              count: 2,
              ofCalls: 1,
              records: [
                { id: '001000000000001AAA', name: 'Riverside Clinic', alike: true },
                { id: '001000000000002AAA', name: 'Harbour School' },
              ],
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('forge-sweep-hand-work-Account').textContent).toContain(
      'Riverside Clinic (001000000000001AAA), which holds the values of a row the call sent; ' +
        'Harbour School (001000000000002AAA)',
    );
  });

  it('says what of the automation it could not read, and the objects it could not look at', () => {
    render(
      <ForgeSweepListingView
        listing={{
          ...LISTING,
          found: [],
          unread: [{ objectApiName: 'ContentDocumentLink', reason: 'It keeps no creator.' }],
          automationGaps: { flowsNotRead: 3, triggers: 1, error: 'INSUFFICIENT_ACCESS' },
        }}
      />,
    );

    expect(screen.getByTestId('forge-sweep-none').textContent).toBe(
      'Nothing found for the sweep to delete.',
    );
    expect(screen.getByTestId('forge-sweep-flows-not-read').textContent).toBe(
      "3 Flows on the run's objects were not read: what they create is not looked at.",
    );
    expect(screen.getByTestId('forge-sweep-triggers').textContent).toBe(
      "1 Apex trigger on the run's objects: no metadata says what it creates.",
    );
    expect(screen.getByTestId('forge-sweep-automation-error').textContent).toContain(
      'INSUFFICIENT_ACCESS',
    );
    expect(screen.getByTestId('forge-sweep-unread-ContentDocumentLink').textContent).toBe(
      'Not looked at, ContentDocumentLink: It keeps no creator.',
    );
  });

  it('gives the reasons of its own in the language of the page, and the words of the org as they are', async () => {
    const reason = 'said in English';
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(
        <ForgeSweepListingView
          listing={{
            ...LISTING,
            unread: [
              { objectApiName: 'ContentDocumentLink', reason, code: 'undated', undated: true },
              { objectApiName: 'Order', reason, code: 'notQueryable' },
              { objectApiName: 'Quote', reason, code: 'notDeletable' },
              { objectApiName: 'Risk__c', reason, code: 'noSuchObject' },
              { objectApiName: 'Relation', reason, code: 'flagUnread', field: 'IsDirect' },
              {
                objectApiName: 'Contact',
                reason,
                code: 'tieUnread',
                field: 'Case__c',
                said: 'INVALID_FIELD',
              },
              { objectApiName: 'Lead', reason, code: 'tieUnread', said: 'UNKNOWN_EXCEPTION' },
              { objectApiName: 'FeedItem', reason, code: 'overBound', bound: 10_000 },
              { objectApiName: 'Asset', reason: 'INSUFFICIENT_ACCESS' },
            ],
          }}
        />,
      );

      const said = (name: string) =>
        screen.getByTestId(`forge-sweep-unread-${name}`).textContent?.replace(/\s/g, ' ');
      expect(said('ContentDocumentLink')).toBe(
        "Non examiné, ContentDocumentLink : il ne garde ni créateur ni date de création qui diraient ce que l'utilisateur de l'exécution a créé dans la plage horaire de celle-ci : ses enregistrements sont supprimés avec ceux auxquels ils appartiennent.",
      );
      expect(said('Order')).toContain("l'org ne permet pas de l'interroger");
      expect(said('Quote')).toContain("l'org ne permet pas de supprimer ses enregistrements");
      expect(said('Risk__c')).toContain("l'org n'a pas cet objet");
      expect(said('Relation')).toContain('ne peut pas lire IsDirect');
      expect(said('Contact')).toContain('son champ Case__c');
      expect(said('Contact')).toContain('(INVALID_FIELD)');
      expect(said('Lead')).toContain('ses champs de référence');
      expect(said('Lead')).toContain('(UNKNOWN_EXCEPTION)');
      expect(said('FeedItem')).toContain('plus de 10 000 enregistrements');
      expect(said('Asset')).toBe('Non examiné, Asset : INSUFFICIENT_ACCESS');
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });

  describe('refused, on a page in French', () => {
    const english = 'said in English';

    /** The text of `testId` once `view` is rendered in French, its spaces plain. */
    const inFrench = async (view: ReactElement, testId: string): Promise<string> => {
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        const { unmount } = render(view);
        const said = screen.getByTestId(testId).textContent?.replace(/\s/g, ' ') ?? '';
        unmount();
        return said;
      } finally {
        await act(() => i18n.changeLanguage('en'));
      }
    };

    it.each<[ForgeSweepRefusalReason, string]>([
      [{ code: 'undatedRun' }, "la cible n'a pas daté les écritures de cette exécution"],
      [{ code: 'userUntold' }, "l'exécution n'a rien créé"],
      [{ code: 'severalUsers', users: 2 }, 'ont été créés par 2 utilisateurs différents'],
      [{ code: 'userUnread', said: 'QUERY_TIMEOUT' }, "l'exécution a écrit (QUERY_TIMEOUT)"],
      [{ code: 'userGone' }, 'ni dans sa corbeille pour le dire. Le balayage'],
      [{ code: 'userGone', said: 'NO_ACCESS' }, 'ni dans sa corbeille pour le dire (NO_ACCESS)'],
      [{ code: 'idsGone' }, 'étaient gardés dans son journal'],
      [{ code: 'guardBlocked', said: 'une production' }, "l'a refusé : une production"],
      [{ code: 'declined' }, 'il a été annulé à la confirmation de Production Guard'],
    ])('says why the whole sweep is: %o', async (reason, words) => {
      const refused = { refusal: english, refusalReasons: [reason] };

      const listed = await inFrench(
        <ForgeSweepListingView listing={{ ...LISTING, found: [], ...refused }} />,
        'forge-sweep-refusal',
      );
      const ended = await inFrench(
        <ForgeRunSweepResult
          result={{ status: 'refused', objects: [], unread: [], handWork: [], ...refused }}
          org="DEV-SANDBOX"
        />,
        'forge-sweep-refusal',
      );

      expect(listed).toMatch(/^Le balayage est refusé et ne supprime rien : \S/);
      expect(listed).toContain(words);
      expect(ended).toBe(listed);
    });

    it('says why what is tied to nothing is, each reason a sentence', async () => {
      const refused = {
        refusal: english,
        refusalReasons: [
          { code: 'handWork', objects: [{ objectApiName: 'Asset', count: 2 }] },
          { code: 'otherRuns', runs: 1 },
          { code: 'otherMachines' },
        ] satisfies ForgeSweepRefusalReason[],
      };

      const ticked = await inFrench(
        <ForgeSweepListingView
          listing={{ ...TOLD, untied: { ...TOLD.untied!, ...refused } }}
          ticks={{}}
          onTicksChange={vi.fn()}
        />,
        'forge-sweep-untied-refused',
      );
      const left = await inFrench(
        <ForgeRunSweepResult
          result={{
            status: 'partial',
            objects: [],
            unread: [],
            handWork: [],
            left: [
              {
                class: 'untied',
                objects: [{ objectApiName: 'Task', count: 1 }],
                option: '--sweep-untied',
                ...refused,
              },
            ],
          }}
          org="DEV-SANDBOX"
        />,
        'forge-sweep-left-untied',
      );

      expect(ticked).toMatch(/^Ce choix est refusé : l'utilisateur de l'exécution a créé/);
      expect(ticked).toContain("sur des objets que l'on remplit à la main (Asset (2))");
      expect(ticked).toContain('. Une autre exécution de cette machine a écrit dans la cible');
      expect(ticked).toMatch(/\. Les exécutions d'une autre machine .* ne sont pas vues\.$/);
      expect(left).toContain(ticked);
    });

    it('names the runs beside it that never said they ended, when each began and up to when it counts', async () => {
      const at = (time: string): string => new Date(`2026-12-29T${time}`).toISOString();
      const unended = [
        {
          action: 'backup_restore',
          begunAt: at('13:21:04'),
          countedTo: at('13:56:03'),
          stopped: true as const,
        },
        { action: 'checkpoint_rewind', begunAt: at('13:50:00'), countedTo: at('14:10:00') },
        {
          action: 'checkpoint_undo',
          begunAt: at('14:20:00'),
          countedTo: at('14:30:00'),
          stopped: true as const,
          finishedAt: at('14:21:30'),
        },
      ];
      const untied = {
        refusal: english,
        refusalReasons: [
          { code: 'otherRuns', runs: 2, unended },
        ] satisfies ForgeSweepRefusalReason[],
      };
      const listing = {
        ...TOLD,
        untied: { ...TOLD.untied!, ...untied },
        lateRefusal: english,
        lateRefusalReasons: [
          { code: 'lateOfAnotherRun', unended },
        ] satisfies ForgeSweepRefusalReason[],
      };
      const view = <ForgeSweepListingView listing={listing} ticks={{}} onTicksChange={vi.fn()} />;
      const named =
        'Une exécution commencée le 2026-12-29 13:21 (restauration) a été arrêtée avant ' +
        "de signaler sa fin : elle compte jusqu'au 2026-12-29 13:56, car elle a pu écrire jusque-là. " +
        'Une exécution commencée le 2026-12-29 13:50 (retour arrière) ' +
        "n'a pas signalé sa fin : elle écrit peut-être encore, et compte jusqu'au 2026-12-29 14:10 au plus. " +
        "Une exécution commencée le 2026-12-29 14:20 (annulation d'un retour arrière) a été arrêtée " +
        "en cours de route, et une autre l'a terminée le 2026-12-29 14:21 : elle compte jusqu'au " +
        '2026-12-29 14:30, car son dernier appel a pu écrire jusque-là.';

      const said = await inFrench(view, 'forge-sweep-untied-refused');
      expect(said).toContain(`et est laissé. ${named} Supprimez à la main, parmi`);
      const late = await inFrench(view, 'forge-sweep-late-refused');
      expect(late?.endsWith(named), String(late)).toBe(true);
    });

    it('says why what came late is', async () => {
      const said = await inFrench(
        <ForgeSweepListingView
          listing={{
            ...TOLD,
            lateRefusal: english,
            lateRefusalReasons: [{ code: 'lateOfAnotherRun' }],
          }}
          ticks={{}}
          onTicksChange={vi.fn()}
        />,
        'forge-sweep-late-refused',
      );

      expect(said).toMatch(
        /^Ce choix est refusé : une exécution de cette machine dont rien ici ne nomme/,
      );
      expect(said).not.toContain(english);
    });
  });

  it('says an object over the bound is not swept', () => {
    render(
      <ForgeSweepListingView
        listing={{
          ...LISTING,
          found: [{ objectApiName: 'FeedItem', count: 10_000, names: [], overBound: true }],
        }}
      />,
    );
    expect(screen.getByTestId('forge-sweep-found-FeedItem').textContent).toBe(
      'FeedItem: more than 10,000 records, none deleted',
    );
  });

  it('says what it takes with no more asked, as the extension classed the records', () => {
    render(<ForgeSweepListingView listing={TOLD} />);

    // Made and made on what it wrote over, in every object: nothing late, nothing untied.
    expect(screen.getByTestId('forge-sweep-takes').textContent).toBe(
      'With no more asked, the sweep deletes 5 records it ties to the run.',
    );
    expect(screen.getByTestId('forge-sweep-classes-Task').textContent).toBe(
      [
        '3 made for the run',
        '2 of them within two seconds of their record, the surest',
        '1 made on a record it wrote over',
        '1 came late, kept unless asked',
        '1 tied to nothing of the run, kept unless asked',
        // Said of a task the run's own user edited after the run as much as a colleague's.
        '1 changed since the run, kept unless you include what changed',
      ].join(' · '),
    );
    expect(screen.getByTestId('forge-sweep-classes-Asset').textContent).toBe('1 made for the run');
  });

  it('says apart, before and after, what someone else changed while the run was still writing', () => {
    const during: ForgeSweepListing = {
      ...TOLD,
      found: [
        {
          objectApiName: 'Task',
          count: 3,
          names: [],
          classes: {
            made: 3,
            madeOver: 0,
            late: 0,
            untied: 0,
            changed: 2,
            changedIn: { made: 2 },
            changedDuring: 1,
          },
        },
      ],
    };
    const words =
      '1 kept, changed since the run · 1 kept, changed by someone else while the run was still writing';
    const { unmount } = render(<ForgeSweepListingView listing={during} />);
    expect(screen.getByTestId('forge-sweep-classes-Task').textContent).toBe(
      '3 made for the run · 1 changed since the run, kept unless you include what changed · ' +
        '1 changed by someone else while the run was still writing, kept unless you include what changed',
    );
    unmount();

    render(
      <ForgeRunSweepResult
        org="DEV-SANDBOX"
        result={{
          status: 'partial',
          objects: [
            {
              objectApiName: 'Task',
              found: 3,
              deleted: 1,
              alreadyGone: 0,
              keptChanged: 2,
              keptChangedDuring: 1,
              refused: 0,
              reasons: [],
            },
          ],
          unread: [],
          handWork: [],
        }}
      />,
    );
    expect(screen.getByTestId('forge-sweep-result-Task').textContent).toBe(
      `Task: 1 deleted · ${words}`,
    );

    render(
      <ForgeRunSweepMark
        mark={{
          sweptAt: '2026-10-15T09:30:00.000Z',
          deleted: 1,
          keptChanged: 2,
          keptChangedDuring: 1,
          refused: 0,
        }}
      />,
    );
    expect(screen.getByTestId('forge-sweep-mark').textContent).toContain(`1 deleted · ${words}`);
  });

  it('names, before and after, the user the target’s automation works as, of the classes it takes', () => {
    const INTEGRATION = '005000000000066AAA';
    const by = (count: number) => ({ count, users: [INTEGRATION] });
    const listing: ForgeSweepListing = {
      ...TOLD,
      late: [{ objectApiName: 'Task', count: 2 }],
      found: [
        {
          objectApiName: 'Task',
          count: 6,
          names: [],
          classes: {
            made: 3,
            madeOver: 1,
            late: 2,
            untied: 0,
            redatedByAutomation: {
              made: by(2),
              madeOver: by(1),
              late: { ...by(2), afterRun: 2 },
            },
          },
        },
        {
          objectApiName: 'Asset',
          count: 1,
          names: [],
          classes: { made: 1, madeOver: 0, late: 0, untied: 0 },
        },
      ],
      userNames: { [INTEGRATION]: 'Data Integration' },
    };
    const said = (count: number, who: string, when = 'as the run wrote'): string =>
      `${count} last changed ${when} by ${who}, who changed nearly all it wrote, or ` +
      "nearly all of one object as it wrote it: read as the target's automation, and not kept for it";
    const line = 'forge-sweep-redated-by-automation-Task';
    const { rerender, unmount } = render(<ForgeSweepListingView listing={listing} />);
    expect(screen.getByTestId(line).textContent).toBe(said(3, 'Data Integration'));
    expect(screen.queryByTestId('forge-sweep-redated-by-automation-Asset')).toBeNull();
    rerender(
      <ForgeSweepListingView
        listing={listing}
        ticks={{ sweepLate: true }}
        onTicksChange={() => {}}
      />,
    );
    expect(screen.getByTestId(line).textContent).toBe(
      said(
        5,
        'Data Integration',
        'as the run wrote, or within 10 s of being created once it had ended,',
      ),
    );
    unmount();

    render(
      <ForgeRunSweepResult
        org="DEV-SANDBOX"
        userNames={listing.userNames}
        result={{
          status: 'success',
          objects: [
            {
              objectApiName: 'Task',
              found: 3,
              deleted: 3,
              alreadyGone: 0,
              keptChanged: 0,
              redatedByAutomation: by(2),
              refused: 0,
              reasons: [],
            },
          ],
          unread: [],
          handWork: [],
        }}
      />,
    );
    expect(screen.getByTestId('forge-sweep-result-redated-by-automation-Task').textContent).toBe(
      said(2, 'Data Integration'),
    );
  });

  // Counted as the records are read: of 29, the org refused to delete 15, and
  // German said they had not been kept.
  it.each([
    ['en', en, 'and not kept for it'],
    ['fr', fr, "ce qui n'est pas une raison de le"],
    ['de', de, 'was kein Grund zum Behalten ist'],
    ['es', es, 'lo que no es motivo para conservarlo'],
    ['pt-BR', ptBR, 'o que não é motivo para mantê-lo'],
    ['ja', ja, '残す理由にはしていません'],
  ])(
    'says of them that it is no reason to keep them, never that they went: %s',
    (_language, bundle, noReason) => {
      const sentences = Object.entries(bundle.runRemoval).filter(([key]) =>
        key.startsWith('resultRedatedByAutomation'),
      );
      expect(sentences.length).toBeGreaterThan(1);
      for (const [key, sentence] of sentences)
        expect([key, sentence]).toEqual([key, expect.stringContaining(noReason)]);
    },
  );

  it('counts out of what it takes with no more asked what changed since the run, which it keeps', () => {
    // Run for real on the trap org: a list counted among what the sweep took a
    // task changed since the run, which the sweep then kept.
    const changedOne: ForgeSweepListing = {
      ...TOLD,
      found: [
        {
          objectApiName: 'Task',
          count: 4,
          names: [],
          classes: { made: 3, madeOver: 1, late: 0, untied: 0, changed: 1, changedIn: { made: 1 } },
        },
        TOLD.found[1],
      ],
    };
    render(<ForgeSweepListingView listing={changedOne} />);

    expect(screen.getByTestId('forge-sweep-takes').textContent).toBe(
      'With no more asked, the sweep deletes 4 records it ties to the run.',
    );
  });

  it('says it takes nothing when all it ties to the run changed since, and still has the names checked', () => {
    render(
      <ForgeSweepListingView
        listing={{
          ...TOLD,
          found: [
            {
              objectApiName: 'Task',
              count: 1,
              names: ['Welcome call'],
              classes: {
                made: 1,
                madeOver: 0,
                late: 0,
                untied: 0,
                changed: 1,
                changedIn: { made: 1 },
              },
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('forge-sweep-takes').textContent).toBe(
      'With no more asked, the sweep deletes nothing: what it ties to the run changed since, and ' +
        'stays unless you include what changed.',
    );
    expect(screen.getByTestId('forge-sweep-own-work')).toBeTruthy();
  });

  it('counts no record past the bound among what it takes', () => {
    render(
      <ForgeSweepListingView
        listing={{
          ...TOLD,
          found: [
            ...TOLD.found,
            {
              objectApiName: 'FeedItem',
              count: 10_000,
              names: [],
              overBound: true,
              classes: { made: 10_000, madeOver: 0, late: 0, untied: 0 },
            },
          ],
        }}
      />,
    );
    expect(screen.getByTestId('forge-sweep-takes').textContent).toContain('deletes 5 records');
  });

  it('says it takes nothing when it ties none of what it found to the run', () => {
    render(
      <ForgeSweepListingView
        listing={{
          ...TOLD,
          found: [
            {
              objectApiName: 'Task',
              count: 1,
              names: [],
              classes: { made: 0, madeOver: 0, late: 0, untied: 1 },
            },
          ],
        }}
      />,
    );
    expect(screen.getByTestId('forge-sweep-takes').textContent).toBe(
      'With no more asked, the sweep deletes nothing: it ties none of these records to the run.',
    );
    expect(screen.queryByTestId('forge-sweep-own-work')).toBeNull();
  });

  it('warns that a record made by hand under the run reads as the automation’s, and shows names, never ids', () => {
    const { container } = render(<ForgeSweepListingView listing={TOLD} />);

    expect(screen.getByTestId('forge-sweep-own-work').textContent).toContain(
      'check the names before you confirm',
    );
    expect(screen.getByTestId('forge-sweep-found-Task').textContent).toContain('Welcome call');
    expect(container.textContent).not.toMatch(/\b[a-zA-Z0-9]{5}0[a-zA-Z0-9]{9,12}\b/);
  });

  it('warns once what is tied to nothing is ticked that a record made by hand during the run reads as the automation’s, though the sweep ties nothing to the run', () => {
    const untiedOnly: ForgeSweepListing = {
      ...TOLD,
      found: [
        {
          objectApiName: 'Task',
          count: 1,
          names: ['Call back'],
          classes: { made: 0, madeOver: 0, late: 0, untied: 1 },
        },
      ],
      late: [],
      untied: { objects: [{ objectApiName: 'Task', count: 1 }] },
    };
    const { rerender } = render(
      <ForgeSweepListingView listing={untiedOnly} ticks={{}} onTicksChange={vi.fn()} />,
    );
    expect(screen.queryByTestId('forge-sweep-own-work')).toBeNull();

    rerender(
      <ForgeSweepListingView
        listing={untiedOnly}
        ticks={{ sweepUntied: true }}
        onTicksChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId('forge-sweep-own-work').textContent).toBe(
      "As you also delete what is tied to nothing of the run, records you created yourself as the run's " +
        "user during the run, or under its records within a minute of them, read as the automation's, " +
        "and a record you changed before the run's last write reads as unchanged: check the names " +
        'before you confirm.',
    );
  });

  it("warns once what came late is ticked that a record made by hand under the run's records within a quarter of an hour reads as the automation’s", () => {
    const lateOnly: ForgeSweepListing = {
      ...TOLD,
      found: [
        {
          objectApiName: 'Task',
          count: 1,
          names: ['Call back'],
          classes: { made: 0, madeOver: 0, late: 1, untied: 0 },
        },
      ],
      late: [{ objectApiName: 'Task', count: 1 }],
      untied: { objects: [] },
    };
    const { rerender } = render(
      <ForgeSweepListingView listing={lateOnly} ticks={{}} onTicksChange={vi.fn()} />,
    );
    expect(screen.queryByTestId('forge-sweep-own-work')).toBeNull();

    rerender(
      <ForgeSweepListingView
        listing={lateOnly}
        ticks={{ sweepLate: true }}
        onTicksChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId('forge-sweep-own-work').textContent).toBe(
      "As you also delete what came late, records you created yourself as the run's user under the " +
        "run's records within a quarter of an hour of them read as the automation's, and a record you " +
        "changed before the run's last write reads as unchanged: check the names before you confirm.",
    );
  });

  it('widens the warning to what both ticks take, and keeps it to the run’s ties when the second is refused', () => {
    const { rerender } = render(
      <ForgeSweepListingView
        listing={TOLD}
        ticks={{ sweepLate: true, sweepUntied: true }}
        onTicksChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId('forge-sweep-own-work').textContent).toBe(
      'As you also delete what came late and what is tied to nothing of the run, records you created ' +
        "yourself as the run's user during the run, or under its records within a quarter of an hour " +
        "of them, read as the automation's, and a record you changed before the run's last write reads " +
        'as unchanged: check the names before you confirm.',
    );

    // A refused box takes nothing, ticked or not: what the warning names is what the sweep takes.
    rerender(
      <ForgeSweepListingView
        listing={{ ...TOLD, untied: { ...TOLD.untied!, refusal: 'Hand work was seen.' } }}
        ticks={{ sweepUntied: true }}
        onTicksChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId('forge-sweep-own-work').textContent).toMatch(
      /^Records you created yourself as the run's user under the run's records within a minute/,
    );
  });

  it('offers both ticks unticked, and says what each takes', () => {
    render(<ForgeSweepListingView listing={TOLD} ticks={{}} onTicksChange={vi.fn()} />);

    const late = screen.getByTestId('forge-sweep-late-tick') as HTMLInputElement;
    const untied = screen.getByTestId('forge-sweep-untied-tick') as HTMLInputElement;
    expect(late.checked).toBe(false);
    expect(untied.checked).toBe(false);
    expect(late.closest('label')?.textContent).toBe(
      "Also delete 1 record that came late (Task (1)): tied to the run's records, but created more than a minute after them, or by the org's Automated Process user",
    );
    expect(untied.closest('label')?.textContent).toBe(
      "Also delete 1 record tied to nothing of the run (Task (1)): the run's user created it during the run, and nothing links it to the run's records",
    );
  });

  it('hands each tick on with the other as it stands', () => {
    const onTicksChange = vi.fn();
    const { rerender } = render(
      <ForgeSweepListingView listing={TOLD} ticks={{}} onTicksChange={onTicksChange} />,
    );
    fireEvent.click(screen.getByTestId('forge-sweep-untied-tick'));
    expect(onTicksChange).toHaveBeenLastCalledWith({ sweepUntied: true });

    rerender(
      <ForgeSweepListingView
        listing={TOLD}
        ticks={{ sweepUntied: true }}
        onTicksChange={onTicksChange}
      />,
    );
    fireEvent.click(screen.getByTestId('forge-sweep-late-tick'));
    expect(onTicksChange).toHaveBeenLastCalledWith({ sweepLate: true, sweepUntied: true });

    rerender(
      <ForgeSweepListingView
        listing={TOLD}
        ticks={{ sweepLate: true, sweepUntied: true }}
        onTicksChange={onTicksChange}
      />,
    );
    fireEvent.click(screen.getByTestId('forge-sweep-untied-tick'));
    expect(onTicksChange).toHaveBeenLastCalledWith({ sweepLate: true });
  });

  it('refuses what is tied to nothing in the extension’s words: the box stays, off, and says why', () => {
    const refusal = 'Another run of this machine wrote to the target in this run’s window.';
    const onTicksChange = vi.fn();
    render(
      <ForgeSweepListingView
        listing={{ ...TOLD, untied: { ...TOLD.untied!, refusal } }}
        ticks={{ sweepUntied: true }}
        onTicksChange={onTicksChange}
      />,
    );

    const tick = screen.getByTestId('forge-sweep-untied-tick') as HTMLInputElement;
    expect(tick.disabled).toBe(true);
    expect(tick.checked).toBe(false);
    const reason = screen.getByTestId('forge-sweep-untied-refused');
    expect(reason.textContent).toBe(`This cannot be asked for: ${refusal}`);
    expect(tick.getAttribute('aria-describedby')).toBe(reason.id);
    // What came late is not refused for it.
    expect((screen.getByTestId('forge-sweep-late-tick') as HTMLInputElement).disabled).toBe(false);
  });

  it('refuses what came late in the extension’s words: the box stays, off, and says why', () => {
    const lateRefusal = 'A run of this machine whose records nothing here names wrote by then.';
    render(
      <ForgeSweepListingView
        listing={{ ...TOLD, lateRefusal }}
        ticks={{ sweepLate: true }}
        onTicksChange={vi.fn()}
      />,
    );

    const tick = screen.getByTestId('forge-sweep-late-tick') as HTMLInputElement;
    expect(tick.disabled).toBe(true);
    expect(tick.checked).toBe(false);
    const reason = screen.getByTestId('forge-sweep-late-refused');
    expect(reason.textContent).toBe(`This cannot be asked for: ${lateRefusal}`);
    expect(tick.getAttribute('aria-describedby')).toBe(reason.id);
    // Neither what the sweep takes nor its warning speaks of what stays.
    expect(screen.getByTestId('forge-sweep-own-work').textContent).toMatch(
      /under the run's records within a minute of them read as/,
    );
    expect((screen.getByTestId('forge-sweep-untied-tick') as HTMLInputElement).disabled).toBe(
      false,
    );
  });

  it('names what each refused box keeps by name and Id, all the records a call can hold', () => {
    const contacts = Array.from({ length: 200 }, (_, n) => ({
      id: `003000000000${String(n).padStart(3, '0')}AAA`,
      name: `Contact ${n}`,
    }));
    render(
      <ForgeSweepListingView
        listing={{
          ...TOLD,
          lateRefusal: 'a load wrote by then',
          untied: { ...TOLD.untied!, refusal: 'another run wrote by then' },
          refusedRecords: {
            late: [{ objectApiName: 'Task', records: [{ id: '00T000000000001AAA' }] }],
            untied: [{ objectApiName: 'Contact', records: contacts }],
          },
        }}
        ticks={{}}
        onTicksChange={vi.fn()}
      />,
    );

    expect(screen.getByTestId('forge-sweep-late-refused-records-Task').textContent).toContain(
      '00T000000000001AAA',
    );
    const untied = screen.getByTestId('forge-sweep-untied-refused-records-Contact').textContent;
    expect(untied).toContain('Contact 0 (003000000000000AAA)');
    expect(untied).toContain('Contact 199 (003000000000199AAA)');
    expect(untied).not.toMatch(/ more$/);
  });

  it('offers no tick for what it does not keep, nor under a sweep refused whole', () => {
    const { rerender } = render(
      <ForgeSweepListingView
        listing={{ ...TOLD, late: [], untied: { objects: [] } }}
        ticks={{}}
        onTicksChange={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('forge-sweep-late-tick')).toBeNull();
    expect(screen.queryByTestId('forge-sweep-untied-tick')).toBeNull();

    rerender(
      <ForgeSweepListingView
        listing={{ ...TOLD, refusal: 'The run’s user could not be told.' }}
        ticks={{}}
        onTicksChange={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('forge-sweep-late-tick')).toBeNull();
    expect(screen.queryByTestId('forge-sweep-takes')).toBeNull();
  });

  it('says what stays whatever is ticked, and why, on demand', () => {
    render(<ForgeSweepListingView listing={TOLD} />);

    const stays = screen.getByTestId('forge-sweep-stays');
    expect(stays.tagName).toBe('DETAILS');
    expect(stays.querySelector('summary')?.textContent).toBe('What stays, and why');
    const lines = within(stays)
      .getAllByRole('listitem', { hidden: true })
      .map((item) => item.textContent);
    expect(lines).toHaveLength(10);
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.stringContaining('What another user created'),
        expect.stringContaining('tied to nothing the run created or wrote over'),
        expect.stringContaining('more than 15 minutes after its record'),
        // The run's own user's change is kept as a colleague's is.
        expect.stringContaining("What was changed after the run's last write, by anyone"),
        expect.stringContaining('cannot read or delete'),
        expect.stringContaining('What the org refuses'),
        expect.stringContaining('changed or deleted rather than created'),
        expect.stringContaining('What left the org'),
        expect.stringContaining('More than 10,000 records of one object'),
        expect.stringContaining('another machine or a CI'),
      ]),
    );
  });

  it('names a dozen objects at most, and how many more', () => {
    const many = Array.from({ length: 300 }, (_, at) => `Object${at}__c`);
    render(<ForgeSweepListingView listing={{ ...TOLD, looked: many, notLooked: many }} />);

    expect(screen.getByTestId('forge-sweep-window').textContent).toContain(
      'Object11__c and 288 more',
    );
    expect(screen.getByTestId('forge-sweep-window').textContent).not.toContain('Object12__c');
    expect(screen.getByTestId('forge-sweep-not-looked').textContent).toBe(
      `Not looked at, past the most objects a sweep counts: ${many.slice(0, 12).join(', ')} and 288 more`,
    );
  });

  it('says what the run’s mute kept quiet, what still ran, and what no bypass silences', () => {
    render(
      <ForgeSweepListingView
        listing={{
          ...TOLD,
          muted: {
            silenced: [
              { objectApiName: 'Contact', kind: 'flow', name: 'Welcome', permission: 'Skip_Flows' },
            ],
            stillRan: [
              { objectApiName: 'Case', kind: 'trigger', name: 'CaseAudit', why: 'noBypass' },
            ],
          },
        }}
      />,
    );

    expect(screen.getByTestId('forge-sweep-muted-silenced-Contact').textContent).toContain(
      'Welcome',
    );
    expect(screen.getByTestId('forge-sweep-muted-still-ran-Case').textContent).toContain(
      'CaseAudit',
    );
    expect(screen.getByTestId('forge-sweep-muted').textContent).toContain(
      'No bypass keeps quiet the lines the platform copies onto a synced quote',
    );
  });

  it('says nothing of what a sweep keeps when it does not tell the records apart: it takes them all', () => {
    render(<ForgeSweepListingView listing={LISTING} ticks={{}} onTicksChange={vi.fn()} />);

    expect(screen.queryByTestId('forge-sweep-takes')).toBeNull();
    expect(screen.queryByTestId('forge-sweep-classes-Task')).toBeNull();
    expect(screen.queryByTestId('forge-sweep-stays')).toBeNull();
    expect(screen.queryByTestId('forge-sweep-own-work')).toBeNull();
  });
});

describe('ForgeRunSweepResult', () => {
  const RESULT: ForgeSweepResult = {
    status: 'partial',
    objects: [
      {
        objectApiName: 'Task',
        found: 3,
        deleted: 2,
        alreadyGone: 0,
        keptChanged: 1,
        refused: 0,
        reasons: [],
      },
      {
        objectApiName: 'Asset',
        found: 1,
        deleted: 0,
        alreadyGone: 0,
        keptChanged: 0,
        refused: 1,
        reasons: ['DELETE_FAILED: held'],
      },
    ],
    unread: [],
    handWork: [],
  };

  it('says how it ended, and per object what became of what it found', () => {
    render(<ForgeRunSweepResult result={RESULT} org="DEV-SANDBOX" />);

    expect(screen.getByRole('heading').textContent).toBe(
      'The sweep deleted records from DEV-SANDBOX; the others stay, as listed.',
    );
    expect(screen.getByTestId('forge-sweep-result-Task').textContent).toBe(
      'Task: 2 deleted · 1 kept, changed since the run',
    );
    expect(screen.getByTestId('forge-sweep-result-Asset').textContent).toBe(
      'Asset: 1 refusedDELETE_FAILED: held',
    );
  });

  it('says first that it could not read everything when that alone kept it from success, and what to do', () => {
    const unread: ForgeSweepResult['unread'] = [
      {
        objectApiName: 'EmailMessage',
        reason: 'request to https://org.invalid/ failed, reason: socket hang up',
        code: 'notAnswered',
        said: 'socket hang up',
        mayPass: true,
      },
      {
        objectApiName: 'Contact',
        reason: 'x',
        code: 'childrenUnread',
        said: 'socket hang up',
        mayPass: true,
      },
      {
        objectApiName: 'Contact',
        reason: 'x',
        code: 'tieUnread',
        said: 'timed out',
        mayPass: true,
      },
    ];
    const [task] = RESULT.objects;
    const { rerender } = render(
      <ForgeRunSweepResult
        result={{ ...RESULT, objects: [{ ...task, deleted: 3, keptChanged: 0 }], unread }}
        org="DEV-SANDBOX"
      />,
    );

    expect(screen.getByRole('heading').textContent).toBe(
      'The sweep could not read everything in DEV-SANDBOX: what it did not look at is named below.',
    );
    expect(screen.getByTestId('forge-sweep-unread-EmailMessage').textContent).toBe(
      'Not looked at, EmailMessage: No answer came to the read of its records (socket hang up): ' +
        'what it holds is not known.',
    );
    expect(screen.getAllByTestId('forge-sweep-unread-Contact')).toHaveLength(2);
    expect(screen.getByTestId('forge-sweep-read-again').textContent).toContain(
      'once DEV-SANDBOX answers, ask for the deletion with its sweep again',
    );

    // Records left too: the title says so, and what was not read is said all the same.
    rerender(<ForgeRunSweepResult result={{ ...RESULT, unread }} org="DEV-SANDBOX" />);
    expect(screen.getByRole('heading').textContent).toContain('the others stay, as listed');
    expect(screen.getByTestId('forge-sweep-read-again')).toBeTruthy();
  });

  it('asks for no sweep again over an object the org always refuses to read', () => {
    render(
      <ForgeRunSweepResult
        result={{ ...RESULT, unread: [{ objectApiName: 'Note', reason: 'INSUFFICIENT_ACCESS' }] }}
        org="DEV-SANDBOX"
      />,
    );
    expect(screen.queryByTestId('forge-sweep-read-again')).toBeNull();
  });

  it('says what it found and left, by class, and what takes it: a success that leaves records says so first', () => {
    render(
      <ForgeRunSweepResult
        result={{
          status: 'success',
          objects: [
            {
              objectApiName: 'Event',
              found: 1,
              deleted: 1,
              alreadyGone: 0,
              keptChanged: 0,
              refused: 0,
              reasons: [],
            },
          ],
          unread: [],
          handWork: [],
          left: [
            {
              class: 'late',
              objects: [{ objectApiName: 'Task', count: 1 }],
              option: '--sweep-late',
            },
            {
              class: 'untied',
              objects: [
                { objectApiName: 'Task', count: 5 },
                { objectApiName: 'Note', count: 2 },
              ],
              option: '--sweep-untied',
            },
          ],
        }}
        org="DEV-SANDBOX"
      />,
    );

    expect(screen.getByRole('heading').textContent).toBe(
      'What the sweep deleted is gone from DEV-SANDBOX; what it left stays, as said below.',
    );
    expect(screen.getByTestId('forge-sweep-left-late').textContent).toBe(
      "1 record that came late stays (Task (1)).A tick under the sweep's list deletes them too.",
    );
    expect(screen.getByTestId('forge-sweep-left-untied').textContent).toBe(
      "7 records tied to nothing of the run stay (Task (5), Note (2)).A tick under the sweep's list deletes them too.",
    );
  });

  it('never says nothing it found is left over records it names left, nor that a person made what the run may have', () => {
    // Live, a page said "Nothing the sweep found is left" over the 25 leads
    // of the call the run was cut during, which it called hand work.
    render(
      <ForgeRunSweepResult
        result={{
          status: 'success',
          objects: [],
          unread: [],
          handWork: [
            { objectApiName: 'Lead', count: 30, ofCalls: 25 },
            { objectApiName: 'Case', count: 1 },
          ],
        }}
        org="DEV-SANDBOX"
      />,
    );

    expect(screen.getByRole('heading').textContent).toBe(
      'The sweep deleted nothing in DEV-SANDBOX: what it found stays, as said below.',
    );
    expect(screen.getByTestId('forge-sweep-hand-work-Lead').textContent).toBe(
      "Lead: 30 records the run's user created in the window, tied to nothing of the run, are " +
        'left: hand work, or, for 25 of them at most, what the run itself wrote in a call no ' +
        'answer came for',
    );
    expect(screen.getByTestId('forge-sweep-hand-work-Case').textContent).toContain(
      'is left: hand work, likely',
    );
  });

  it('refuses what is tied to nothing without calling hand work what the run may have written', () => {
    render(
      <ForgeRunSweepResult
        result={{
          status: 'success',
          objects: [],
          unread: [],
          handWork: [{ objectApiName: 'Lead', count: 25, ofCalls: 25 }],
          left: [
            {
              class: 'untied',
              objects: [{ objectApiName: 'Task', count: 2 }],
              option: '--sweep-untied',
              refusal: 'host words',
              refusalReasons: [
                {
                  code: 'handWork',
                  objects: [{ objectApiName: 'Lead', count: 25, ofCalls: 25 }],
                },
              ],
            },
          ],
        }}
        org="DEV-SANDBOX"
      />,
    );

    const left = screen.getByTestId('forge-sweep-left-untied').textContent;
    expect(left).toContain('(Lead (25)): hand work, or what the run itself wrote in a call');
    expect(left).not.toContain('hand work, likely');
  });

  it("says what it found and kept that went with the run's records, no longer in the org", () => {
    // Run for real on the trap org: 25 duplicate record items the sweep kept
    // as made late went with their contacts, which the command line said and
    // the page did not.
    render(
      <ForgeRunSweepResult
        result={{
          status: 'success',
          objects: [],
          unread: [],
          handWork: [],
          goneAlong: [
            { class: 'late', objects: [{ objectApiName: 'DuplicateRecordItem', count: 25 }] },
          ],
        }}
        org="DEV-SANDBOX"
      />,
    );

    expect(screen.getByTestId('forge-sweep-gone-along-late').textContent).toBe(
      "25 records that came late were deleted with the run's records: they are no longer in DEV-SANDBOX " +
        '(DuplicateRecordItem (25)).',
    );
    expect(screen.queryByTestId('forge-sweep-left-late')).toBeNull();
    expect(screen.getByRole('heading').textContent).toBe(
      'Nothing the sweep found is left in DEV-SANDBOX.',
    );
  });

  it('says why what is tied to nothing cannot be asked for, when it cannot', () => {
    render(
      <ForgeRunSweepResult
        result={{
          status: 'success',
          objects: [],
          unread: [],
          handWork: [],
          left: [
            {
              class: 'untied',
              objects: [{ objectApiName: 'Task', count: 1 }],
              option: '--sweep-untied',
              refusal: 'Hand work, likely.',
            },
          ],
        }}
        org="DEV-SANDBOX"
      />,
    );

    expect(screen.getByTestId('forge-sweep-left-untied').textContent).toBe(
      '1 record tied to nothing of the run stays (Task (1)).This cannot be asked for: Hand work, likely.',
    );
  });

  it('says nothing the sweep found is left only when nothing is', () => {
    render(
      <ForgeRunSweepResult
        result={{ status: 'success', objects: [], unread: [], handWork: [] }}
        org="DEV-SANDBOX"
      />,
    );

    expect(screen.getByRole('heading').textContent).toBe(
      'Nothing the sweep found is left in DEV-SANDBOX.',
    );
    expect(screen.queryByTestId('forge-sweep-left-untied')).toBeNull();
  });

  it('says of what it deleted what waited for the records of the run that point at it', () => {
    render(
      <ForgeRunSweepResult
        result={{
          ...RESULT,
          objects: [
            {
              objectApiName: 'Asset',
              found: 2,
              deleted: 2,
              alreadyGone: 0,
              keptChanged: 0,
              refused: 0,
              reasons: [],
              afterRemoval: 1,
            },
          ],
        }}
        org="DEV-SANDBOX"
      />,
    );
    expect(screen.getByTestId('forge-sweep-result-Asset').textContent).toBe(
      'Asset: 2 deleted · 1 of them once the records of the run that point at it were gone',
    );
  });

  it('says of what it found gone what went with the records of the run it hung from, as the removal deleted those', () => {
    // Live, a contact role made by hand went with the run's contact the
    // removal deleted, and the sweep said "1 already gone" alone.
    render(
      <ForgeRunSweepResult
        result={{
          ...RESULT,
          objects: [
            {
              objectApiName: 'OpportunityContactRole',
              found: 1,
              deleted: 0,
              alreadyGone: 1,
              keptChanged: 0,
              refused: 0,
              reasons: [],
              withRemoval: 1,
            },
          ],
        }}
        org="DEV-SANDBOX"
      />,
    );
    expect(screen.getByTestId('forge-sweep-result-OpportunityContactRole').textContent).toBe(
      'OpportunityContactRole: 1 already gone · 1 of them deleted by the org with the record of the run ' +
        'it hung from, as the removal deleted it',
    );
  });

  it('says apart what it deleted once the removal was through that still hung from a record of the run, and what it kept for records that stay', () => {
    // Said "once the records of the run that point at it were gone", a
    // contact role under a contact the removal kept read as if the contact
    // had pointed at it.
    render(
      <ForgeRunSweepResult
        result={{
          ...RESULT,
          objects: [
            {
              objectApiName: 'OpportunityContactRole',
              found: 3,
              deleted: 2,
              alreadyGone: 0,
              keptChanged: 0,
              refused: 0,
              reasons: [],
              afterRemoval: 2,
              afterRemovalUnder: 1,
              keptDependents: 1,
              heldBy: ['CampaignMember'],
            },
          ],
        }}
        org="DEV-SANDBOX"
      />,
    );
    expect(screen.getByTestId('forge-sweep-result-OpportunityContactRole').textContent).toBe(
      'OpportunityContactRole: 2 deleted · 1 of them once the records of the run that point at ' +
        'it were gone · 1 of them once the removal was through: the org had not deleted it with ' +
        'the record of the run it hung from · 1 kept, records of CampaignMember that stay depend ' +
        'on it',
    );
  });

  it('says of what it kept unread that what depends on it could not be read, naming no object', () => {
    render(
      <ForgeRunSweepResult
        result={{
          ...RESULT,
          objects: [
            {
              objectApiName: 'Asset',
              found: 1,
              deleted: 0,
              alreadyGone: 0,
              keptChanged: 0,
              refused: 0,
              reasons: [],
              keptDependents: 1,
              heldBy: [],
              heldUnread: 1,
            },
          ],
        }}
        org="DEV-SANDBOX"
      />,
    );
    expect(screen.getByTestId('forge-sweep-result-Asset').textContent).toBe(
      'Asset: 1 kept: what depends on it could not be read',
    );
  });

  it('says a refused sweep deleted nothing, and why', () => {
    render(
      <ForgeRunSweepResult
        result={{ ...RESULT, status: 'refused', objects: [], refusal: 'hand work, likely' }}
        org="DEV-SANDBOX"
      />,
    );
    expect(screen.getByRole('heading').textContent).toBe(
      'The sweep was refused, and deleted nothing.',
    );
    expect(screen.getByTestId('forge-sweep-refusal').textContent).toContain('hand work, likely');
  });
});

describe('ForgeRunSweepMark', () => {
  it('says when the run was swept and what every sweep deleted', () => {
    render(
      <ForgeRunSweepMark
        mark={{ sweptAt: '2026-10-15T09:30:00.000Z', deleted: 36, keptChanged: 0, refused: 1 }}
      />,
    );
    expect(screen.getByTestId('forge-sweep-mark').textContent).toMatch(
      /^What the sweep did on 2026-10-15 \d\d:30: 36 deleted · 1 refused$/,
    );
  });

  it('says how many objects the last sweep could not read', () => {
    render(
      <ForgeRunSweepMark
        mark={{
          sweptAt: '2026-10-15T09:30:00.000Z',
          deleted: 2,
          keptChanged: 0,
          refused: 0,
          notRead: 4,
        }}
      />,
    );
    expect(screen.getByTestId('forge-sweep-mark').textContent).toMatch(
      /2 deleted · 4 objects the last sweep could not read$/,
    );
  });
});
