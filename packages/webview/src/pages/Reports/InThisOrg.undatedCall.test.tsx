import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import '../../i18n';
import type { InventoryRow, OrgInventory } from '@sandforge/shared';

import { atTheClock } from '../../test/atTheClock';
import { InThisOrg } from './InThisOrg';

/*
 * "In this org" of a Frozen load nothing of which dates the window of the
 * call it stopped during: killed during its first call, listed by that call
 * alone, or taken back whole since, its call still open. No sweep can check
 * that window; said with the words of a call a sweep settles, the tab sent
 * the user to a --sweep-list that shows nothing of it.
 */

const SAS = '/home/someone/.sandforge-sas';

const loadOf = (over: Partial<InventoryRow>): InventoryRow => ({
  kind: 'frozen',
  module: 'frozen',
  runId: '2026-12-04T10:00:00.000Z',
  startedAt: '2026-12-04T10:00:00.000Z',
  state: 'unfinished',
  objects: [],
  inFlightCall: { objectApiName: 'Contact', rows: 150, at: '2026-12-04T10:01:00.000Z' },
  takeBack: {
    command: {
      tool: 'frozen',
      words: [
        'remove',
        '--config',
        '<frozen.json>',
        '--sas-dir',
        SAS,
        '--target',
        'TGT',
        '--preview',
      ],
    },
  },
  ...over,
});

const inventory = (rows: InventoryRow[], over: Partial<OrgInventory> = {}): OrgInventory => ({
  readAt: '2026-12-04T12:00:00.000Z',
  rows,
  notTracked: [],
  unread: [],
  panelRead: true,
  organizationIdKnown: true,
  ...over,
});

const show = (rows: InventoryRow[], over: Partial<OrgInventory> = {}) =>
  render(
    <InThisOrg
      org="TGT"
      inventory={inventory(rows, over)}
      loading={false}
      onRetry={vi.fn()}
      recountRequests={0}
      maxRequests={50}
      recounting={false}
      onRecount={vi.fn()}
      onExport={vi.fn()}
      onOpen={vi.fn()}
    />,
  );

describe('InThisOrg, Frozen loads recorded in a sas it does not read', () => {
  it('says how many folders hold them and gives the command that reads one', () => {
    show([], {
      unread: [
        {
          store: 'sas',
          folder: 'elsewhere',
          reason: '2 other folder(s), the last load on 2026-12-02 UTC',
          loads: { folders: 2, lastAt: '2026-12-02T10:00:00.000Z' },
        },
      ],
    });

    const unread = screen.getByTestId('in-this-org-unread').textContent;
    expect(unread).toContain('are recorded in 2 other sas folders');
    expect(screen.getByTestId('in-this-org-summary').textContent).toBe(
      'Nothing left in TGT was found in what was read; what was not is listed below.',
    );
    expect(unread).toContain('npx sandforge audit --org TGT --left --sas-dir "<folder>"');
  });
});

describe('InThisOrg, a load of an environment', () => {
  const env = (load: InventoryRow): InventoryRow => ({
    kind: 'environment',
    module: 'env',
    surface: 'env',
    runId: 'qa',
    state: 'ended',
    objects: [],
    runs: [{ ...load, surface: 'env' }],
    takeBack: { command: { tool: 'env', words: ['destroy', '--org', 'TGT'] } },
  });

  it('gives the line that settles the call that is all it left, with the word it takes', () => {
    show([env(loadOf({}))]);

    const load = screen.getByTestId('in-this-org-row-frozen');
    expect(load.textContent).toContain('--accept-unread-call Contact@2026-12-04T10:01:00.000Z');
    expect(within(load).getByTestId('in-this-org-row-frozen-line').textContent).toContain(
      `--sas-dir ${SAS}`,
    );
    expect(load.textContent).not.toContain('Taken back with its environment');
  });

  it('says of a load whose records are left that it is taken back with the environment', () => {
    show([env(loadOf({ objects: [{ objectApiName: 'Contact', left: 2 }], takeBack: {} }))]);

    const load = screen.getByTestId('in-this-org-row-frozen');
    expect(within(load).queryByTestId('in-this-org-row-frozen-line')).toBeNull();
    expect(load.textContent).not.toContain('--accept-unread-call');
  });
});

describe('InThisOrg, a clone and a replay stopped during a call', () => {
  const call = { objectApiName: 'Contact', rows: 150, at: '2026-12-04T10:01:00.000Z' };
  const inFlight = (kind: string) => screen.getByTestId(`in-this-org-row-${kind}-in-flight`);

  it('says of a clone’s call, and of its job, that the removal looks for the rows in the org', () => {
    show([
      {
        kind: 'forge',
        module: 'forge',
        surface: 'panel',
        runId: 'clone-1',
        state: 'unfinished',
        objects: [],
        inFlightCall: call,
        jobsUnanswered: [{ job: '750000000000001AAA', ...call }],
        takeBack: { page: 'forge' },
      },
    ]);

    for (const text of [
      inFlight('forge').textContent,
      screen.getByTestId('in-this-org-row-forge-job').textContent,
    ]) {
      expect(text).toContain('The removal of the clone looks for those rows in the org first');
      expect(text).not.toContain('Nothing in the panel settles it');
    }
  });

  it('lists the replays of a checkpoint, and gives of a call alone the line that settles it, no file to delete', () => {
    const replay: InventoryRow = {
      kind: 'replay',
      module: 'checkpoint',
      runId: 'ck-20261110-091400-a1b2',
      state: 'unfinished',
      objects: [],
      inFlightCall: { ...call, journal: 'load-1796378400000.ndjson' },
      settle: {
        tool: 'checkpoint',
        words: [
          'replay',
          '--checkpoint',
          'ck-20261110-091400-a1b2',
          '--target',
          'TGT',
          '--remove',
          '--accept-unread-call',
          'Contact@2026-12-04T10:01:00.000Z',
        ],
      },
      takeBack: {},
    };
    show([replay]);

    const section = screen.getByTestId('in-this-org-kind-replay');
    expect(within(section).getByText('Checkpoint replays')).toBeTruthy();
    const said = inFlight('replay').textContent;
    expect(said).toContain('in the ten minutes after, the longest a call runs');
    expect(said).toContain(
      'npx sandforge checkpoint replay --checkpoint ck-20261110-091400-a1b2 --target TGT ' +
        '--remove --accept-unread-call Contact@2026-12-04T10:01:00.000Z',
    );
    // Deleted by hand, the file no longer refused the next replay, which wrote them again.
    expect(said).not.toContain('load-1796378400000');
  });
});

describe('InThisOrg, a replay stopped during a call its journal dates', () => {
  it('gives the line whose sweep lists what the call wrote', () => {
    const loadedAt = '2026-12-04T10:01:00.000Z';
    const words = ['replay', '--checkpoint', 'ck-1', '--target', 'TGT', '--remove'];
    show([
      {
        kind: 'replay',
        module: 'checkpoint',
        runId: 'ck-1',
        state: 'unfinished',
        objects: [],
        inFlightCall: { objectApiName: 'Contact', rows: 150, at: loadedAt, loadedAt },
        settle: { tool: 'checkpoint', words: [...words, '--loaded-at', loadedAt, '--sweep-list'] },
        takeBack: {},
      },
    ]);

    const said = screen.getByTestId('in-this-org-row-replay-in-flight').textContent;
    expect(said).toContain('with --sweep in place of --sweep-list it deletes what is the call');
    expect(said).toContain(
      `checkpoint replay --checkpoint ck-1 --target TGT --remove --loaded-at ${loadedAt} --sweep-list`,
    );
  });
});

describe('InThisOrg, an org whose Organization Id is not known', () => {
  it('never says nothing is left: nothing was found under its names', () => {
    render(
      <InThisOrg
        org="TGT"
        inventory={{ ...inventory([]), organizationIdKnown: false }}
        loading={false}
        onRetry={vi.fn()}
        recounting={false}
        onRecount={vi.fn()}
        onExport={vi.fn()}
        onOpen={vi.fn()}
      />,
    );

    const summary = screen.getByTestId('in-this-org-summary').textContent;
    expect(summary).toContain('Nothing found under the names of TGT');
    expect(summary).not.toContain('Nothing left');
  });
});

describe('InThisOrg, a Frozen load nothing of which dates its call', () => {
  it('names the call, says no sweep can check it, and gives the word that settles it, never --sweep-list', () => {
    for (const row of [
      loadOf({}),
      // Taken back whole since, its call still open.
      loadOf({ endedAt: '2026-12-04T10:05:00.000Z', state: 'ended' }),
    ]) {
      const { unmount } = show([row]);

      const text = within(screen.getByTestId('in-this-org-kind-frozen')).getByTestId(
        'in-this-org-row-frozen-in-flight',
      ).textContent;
      expect(text).toContain(
        `Stopped during a call of Contact — rows: 150, sent ${atTheClock('2026-12-04T10:01:00.000Z', 'short')}.`,
      );
      expect(text).toContain(
        "Nothing of its load dates the call's window, and no sweep can check it.",
      );
      expect(text).toContain(
        'settle it at your word, deleting nothing: on the card of that load, on the Load tab of ' +
          'Frozen Dataset, or with --accept-unread-call Contact@2026-12-04T10:01:00.000Z added ' +
          "to its removal's line.",
      );
      expect(text).not.toContain('--sweep-list');
      expect(text).not.toContain('Nothing in the panel settles it');
      unmount();
    }
  });

  it('names, of a call something dates, the card and the options that take what it wrote, and no word', () => {
    const loadedAt = '2026-12-04T10:01:00.000Z';
    const call = { objectApiName: 'Contact', rows: 150, at: loadedAt, loadedAt };
    show([loadOf({ inFlightCall: call })]);

    const text = screen.getByTestId('in-this-org-row-frozen-in-flight').textContent;
    expect(text).toContain('The card of that load, on the Load tab of Frozen Dataset, lists what');
    expect(text).toContain(`add --loaded-at ${loadedAt} --sweep-list to its removal's line`);
    expect(text).not.toContain('--accept-unread-call');
  });

  it('keeps for the call of a load that named records the words of a call its removal settles', () => {
    show([
      loadOf({
        endedAt: '2026-12-04T10:05:00.000Z',
        state: 'ended',
        objects: [{ objectApiName: 'Account', left: 1 }],
      }),
    ]);

    const text = within(screen.getByTestId('in-this-org-kind-frozen')).getByTestId(
      'in-this-org-row-frozen-in-flight',
    ).textContent;
    expect(text).toContain("Its removal's --sweep-list shows what the run's user created then");
    expect(text).not.toContain('--accept-unread-call');
  });
});
