import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import '../../i18n';
import type { InventoryRow, OrgInventory } from '@sandforge/shared';

import { atTheClock } from '../../test/atTheClock';
import { InThisOrg } from './InThisOrg';
import type { InThisOrgProps } from './InThisOrg';
import { keyboardWentOnTo, pressFromTheKeyboard } from '../../test/keyboardFocus';

/*
 * Reports' "In this org": what SandForge left in the selected org, as this
 * machine keeps it, each run with how it is taken back — its page in the
 * panel, or the line of the command line that does, copied, never run.
 */

const RUN_FILE = '/home/someone/.sandforge/seed-runs/seed-cli.ndjson';

const panelSeed: InventoryRow = {
  kind: 'seed',
  module: 'seed',
  surface: 'panel',
  runId: 'seed-panel',
  startedAt: '2026-12-01T10:00:00.000Z',
  endedAt: '2026-12-01T10:05:00.000Z',
  state: 'ended',
  objects: [{ objectApiName: 'Account', left: 3 }],
  takeBack: { page: 'seed' },
};

const cliSeed: InventoryRow = {
  ...panelSeed,
  surface: 'cli',
  runId: 'seed-cli',
  objects: [{ objectApiName: 'Contact', left: 2 }],
  takeBack: {
    command: { tool: 'seed', words: ['--remove', RUN_FILE, '--target', 'TGT', '--preview'] },
  },
};

const inventory = (over: Partial<OrgInventory> = {}): OrgInventory => ({
  readAt: '2026-12-04T12:00:00.000Z',
  rows: [panelSeed, cliSeed],
  localCopies: { checkpoints: 1, rewinds: 0, snapshots: 2, backups: 0, environments: 0 },
  notTracked: [],
  unread: [],
  panelRead: true,
  organizationIdKnown: true,
  ...over,
});

const props = (over: Partial<InThisOrgProps> = {}): InThisOrgProps => ({
  org: 'TGT',
  inventory: inventory(),
  loading: false,
  onRetry: vi.fn(),
  recountRequests: 2,
  maxRequests: 50,
  recounting: false,
  onRecount: vi.fn(),
  onExport: vi.fn(),
  onOpen: vi.fn(),
  ...over,
});

describe('InThisOrg', () => {
  it('says what is left as this machine keeps it, the runs of other machines not here', () => {
    render(<InThisOrg {...props()} />);

    expect(screen.getByTestId('in-this-org-header').textContent).toContain(
      'As this machine keeps it. Runs of other machines, CI jobs and teammates are not here.',
    );
    expect(screen.getByTestId('in-this-org-summary').textContent).toContain(
      'Left in TGT, as this machine keeps it — runs: 2, records: 5.',
    );
    expect(screen.getByTestId('in-this-org-kind-seed').textContent).toContain('Seed runs');
  });

  it('opens the page of a run of the panel, and shows and copies the line of a run of the command line', () => {
    const onOpen = vi.fn();
    render(<InThisOrg {...props({ onOpen })} />);
    const [panel, cli] = screen.getAllByTestId('in-this-org-row-seed');

    fireEvent.click(within(panel as HTMLElement).getByTestId('in-this-org-row-seed-open'));
    expect(onOpen).toHaveBeenCalledWith('seed');
    expect(within(panel as HTMLElement).queryByTestId('in-this-org-row-seed-line')).toBeNull();

    const line = within(cli as HTMLElement).getByTestId('in-this-org-row-seed-line');
    expect(line.textContent).toContain(
      `npx sandforge seed --remove ${RUN_FILE} --target TGT --preview`,
    );
    expect(within(line).getByTestId('in-this-org-row-seed-copy').textContent).toContain(
      'Copy the command line',
    );
    expect(within(cli as HTMLElement).queryByTestId('in-this-org-row-seed-open')).toBeNull();
  });

  it('says that nothing of SandForge deletes in a production org, with no line, and keeps the page of a run of the panel', () => {
    const copy: InventoryRow = {
      ...panelSeed,
      kind: 'autopilot',
      module: 'autopilot',
      runId: 'copy',
      takeBack: { none: 'production' },
    };
    const seed: InventoryRow = { ...panelSeed, takeBack: { page: 'seed', none: 'production' } };
    render(<InThisOrg {...props({ inventory: inventory({ rows: [copy, seed] }) })} />);

    const said =
      'SandForge deletes nothing in a production org: what it left stays there until you delete ' +
      'it in the org itself.';
    const autopilot = screen.getByTestId('in-this-org-row-autopilot');
    expect(within(autopilot).getByTestId('in-this-org-row-autopilot-none').textContent).toBe(said);
    expect(autopilot.textContent).not.toContain('npx sandforge');
    expect(screen.getByTestId('in-this-org-row-seed-none').textContent).toBe(said);
    expect(screen.queryByTestId('in-this-org-row-seed-open')).not.toBeNull();
  });

  it('gives of a run cut short in a production org the line that lists what its user created then, and no word of a sweep that deletes', () => {
    const cut: InventoryRow = {
      ...panelSeed,
      kind: 'autopilot',
      module: 'autopilot',
      runId: 'cut',
      state: 'unfinished',
      objects: [],
      inFlightCall: { objectApiName: 'Task', rows: 20, at: '2026-12-01T10:02:00.000Z' },
      jobsUnanswered: [
        { job: '750A', objectApiName: 'Case', rows: 300, at: '2026-12-01T10:03:00.000Z' },
      ],
      takeBack: {
        command: {
          tool: 'sync',
          words: ['--remove', RUN_FILE, '--target', 'TGT', '--sweep-list'],
        },
        none: 'production',
      },
    };
    render(<InThisOrg {...props({ inventory: inventory({ rows: [cut] }) })} />);

    const row = screen.getByTestId('in-this-org-row-autopilot');
    const byHand =
      "Look for its records among those the run's user created from then, and delete them in the " +
      'org itself.';
    expect(within(row).getByTestId('in-this-org-row-autopilot-in-flight').textContent).toContain(
      byHand,
    );
    expect(within(row).getByTestId('in-this-org-row-autopilot-job').textContent).toContain(byHand);
    const line = within(row).getByTestId('in-this-org-row-autopilot-line');
    expect(line.textContent).toContain('this line deletes nothing');
    expect(line.textContent).toContain(
      `npx sandforge sync --remove ${RUN_FILE} --target TGT --sweep-list`,
    );
    expect(row.textContent).not.toMatch(/--sweep deletes|deletes what it created/);
    expect(within(row).queryByTestId('in-this-org-row-autopilot-none')).not.toBeNull();
  });

  it('says under a line that ends with --preview that it only previews, and that the same line without it runs the removal', () => {
    const cliSync: InventoryRow = {
      ...cliSeed,
      kind: 'sync',
      module: 'sync',
      runId: 'sync-cli',
      takeBack: {
        command: { tool: 'sync', words: ['--remove', RUN_FILE, '--target', 'TGT', '--preview'] },
      },
    };
    const cliUsers: InventoryRow = {
      ...cliSeed,
      kind: 'users',
      module: 'users',
      runId: 'users-cli',
      takeBack: { command: { tool: 'users', words: ['--remove', RUN_FILE, '--target', 'TGT'] } },
    };
    render(<InThisOrg {...props({ inventory: inventory({ rows: [cliSync, cliUsers] }) })} />);

    expect(screen.getByTestId('in-this-org-row-sync-line').textContent).toContain(
      'This line only previews the removal, writing nothing: the same line without --preview runs it.',
    );
    expect(screen.getByTestId('in-this-org-row-users-line').textContent).not.toContain(
      'only previews',
    );
  });

  it('groups the Autopilot runs, and gives one of the panel the line that deletes what it created', () => {
    const autopilot: InventoryRow = {
      ...panelSeed,
      kind: 'autopilot',
      module: 'autopilot',
      runId: 'autopilot-panel',
      takeBack: {
        command: { tool: 'sync', words: ['--remove', RUN_FILE, '--target', 'TGT', '--preview'] },
      },
    };
    render(<InThisOrg {...props({ inventory: inventory({ rows: [autopilot] }) })} />);

    expect(screen.getByTestId('in-this-org-kind-autopilot').textContent).toContain(
      'Autopilot runs',
    );
    expect(screen.getByTestId('in-this-org-row-autopilot').textContent).toContain('Account');
    expect(screen.getByTestId('in-this-org-row-autopilot-line').textContent).toContain(
      `npx sandforge sync --remove ${RUN_FILE} --target TGT --preview`,
    );
  });

  it('says under the line of a run whose saved configuration it could not name to add its folder', () => {
    const sync = (runId: string, over: Partial<InventoryRow> = {}): InventoryRow => ({
      ...cliSeed,
      kind: 'sync',
      module: 'sync',
      runId,
      takeBack: {
        command: { tool: 'sync', words: ['--remove', RUN_FILE, '--target', 'TGT', '--preview'] },
      },
      ...over,
    });
    render(
      <InThisOrg
        {...props({
          inventory: inventory({
            rows: [sync('sync-1', { configurationUntold: true }), sync('sync-2')],
          }),
        })}
      />,
    );

    const [untold, told] = screen.getAllByTestId('in-this-org-row-sync-line');
    expect(untold?.textContent).toContain(
      'Add --store with the folder its saved configuration is kept in now',
    );
    expect(told?.textContent).not.toContain('--store');
  });

  it('says the copies kept of the org and opens DataOps on them', () => {
    const onOpen = vi.fn();
    render(<InThisOrg {...props({ onOpen })} />);

    expect(screen.getByTestId('in-this-org-copies').textContent).toContain('checkpoints: 1');
    fireEvent.click(screen.getByTestId('in-this-org-copies-open'));
    expect(onOpen).toHaveBeenCalledWith('dataops');
  });

  it('states the requests a recount takes before it reads, and what it found once it did', () => {
    const onRecount = vi.fn();
    const { rerender } = render(<InThisOrg {...props({ onRecount })} />);

    expect(screen.getByTestId('in-this-org-recount').textContent).toContain(
      'Recount in the org (about 2 requests)',
    );
    expect(screen.getByTestId('in-this-org-recount-note').textContent).toContain(
      '50 requests at most',
    );
    fireEvent.click(screen.getByTestId('in-this-org-recount'));
    expect(onRecount).toHaveBeenCalledTimes(1);

    rerender(
      <InThisOrg
        {...props({
          inventory: inventory({
            rows: [
              {
                ...cliSeed,
                objects: [{ objectApiName: 'Contact', left: 2, present: 1, notFound: 1 }],
              },
            ],
            recount: { requests: 1, maxRequests: 50, at: '2026-12-04T12:01:00.000Z' },
          }),
        })}
      />,
    );

    expect(screen.getByTestId('in-this-org-recounted').textContent).toContain(
      'Recounted in the org — requests sent: 1, of 50 allowed.',
    );
    expect(screen.getByTestId('in-this-org-row-seed-objects').textContent).toContain(
      'Contact — left: 2 — present: 1, changed since: 0, not found: 1, not recounted: 0',
    );
    expect(screen.queryByTestId('in-this-org-recount-note')).toBeNull();
  });

  it('exports the attestation on asking', () => {
    const onExport = vi.fn();
    render(<InThisOrg {...props({ onExport })} />);

    fireEvent.click(screen.getByTestId('in-this-org-export'));

    expect(onExport).toHaveBeenCalledTimes(1);
  });

  it('says nothing is left, and offers no recount of nothing', () => {
    render(<InThisOrg {...props({ inventory: inventory({ rows: [] }), recountRequests: 0 })} />);

    expect(screen.getByTestId('in-this-org-summary').textContent).toContain(
      'Nothing left in TGT, as this machine keeps it.',
    );
    expect(screen.queryByTestId('in-this-org-recount')).toBeNull();
  });

  it('never says nothing is left while a run runs: nothing found apart from it, known once it ends', () => {
    render(
      <InThisOrg
        {...props({
          inventory: inventory({
            rows: [
              { ...cliSeed, runId: 'running', state: 'running', takeBack: { none: 'running' } },
            ],
          }),
        })}
      />,
    );

    const summary = screen.getByTestId('in-this-org-summary').textContent;
    expect(summary).not.toContain('Nothing left in TGT, as this machine keeps it.');
    expect(summary).toContain(
      'Nothing left in TGT was found apart from the runs running now (1): what they leave is known once they end.',
    );
  });

  it('never offers to take back a run that runs, and says one of before a refresh is gone', () => {
    render(
      <InThisOrg
        {...props({
          inventory: inventory({
            rows: [
              { ...cliSeed, runId: 'running', state: 'running', takeBack: { none: 'running' } },
              {
                ...cliSeed,
                kind: 'mute',
                module: 'mute',
                runId: 'muted',
                state: 'unfinished',
                takeBack: { none: 'nextMute' },
              },
            ],
          }),
        })}
      />,
    );

    expect(screen.getByTestId('in-this-org-row-seed-none').textContent).toContain(
      'Nothing of it is deleted while it runs.',
    );
    expect(screen.queryByTestId('in-this-org-row-seed-line')).toBeNull();
    expect(screen.getByTestId('in-this-org-row-mute-none').textContent).toContain(
      'the next run that mutes this org',
    );
    // A run that runs is not counted as left.
    expect(screen.getByTestId('in-this-org-summary').textContent).toContain('runs: 1, records: 2.');
  });

  it('says of an Autopilot run into a production org that it is deleted in the org itself, with no line', () => {
    render(
      <InThisOrg
        {...props({
          inventory: inventory({
            rows: [
              {
                ...cliSeed,
                kind: 'autopilot',
                module: 'autopilot',
                runId: 'panel-1',
                takeBack: { none: 'production' },
              },
            ],
          }),
        })}
      />,
    );

    expect(screen.getByTestId('in-this-org-row-autopilot-none').textContent).toBe(
      'SandForge deletes nothing in a production org: what it left stays there until you delete it in the org itself.',
    );
    expect(screen.queryByTestId('in-this-org-row-autopilot-line')).toBeNull();
  });

  it('lists the runs no store keeps the ids of, and the stores it could not read', () => {
    render(
      <InThisOrg
        {...props({
          inventory: inventory({
            notTracked: [
              {
                module: 'autopilot',
                surface: 'cli',
                at: '2026-12-03T15:00:00.000Z',
                objects: [{ objectApiName: 'Account', created: 3 }],
                hint: {
                  tool: 'cleanup',
                  words: ['--target', 'TGT', '--since', '2026-12-03', '--dry-run'],
                },
              },
            ],
            unread: [
              { store: 'users', folder: '/home/someone/.sandforge/users', reason: 'EACCES' },
              {
                store: 'env',
                folder: '/home/someone/.sandforge/env',
                reason: 'does not parse',
              },
              { store: 'copies', folder: '/home/someone/.sandforge/checkpoints', reason: 'EIO' },
            ],
          }),
        })}
      />,
    );

    expect(screen.getByTestId('in-this-org-not-tracked').textContent).toContain(
      'npx sandforge cleanup --target TGT --since 2026-12-03 --dry-run',
    );
    const unread = screen.getByTestId('in-this-org-unread').textContent;
    for (const said of [
      '/home/someone/.sandforge/users could not be read: you do not have the right to read it (EACCES). What it holds is not listed.',
      '/home/someone/.sandforge/env could not be read: a file in it does not parse. What it holds is not listed.',
      '/home/someone/.sandforge/checkpoints could not be read: EIO. What it holds is not listed.',
    ]) {
      expect(unread).toContain(said);
    }
  });

  it('says in words where a resource stands and how the last removal of a run of users ended', () => {
    const resource = (
      name: string,
      status: string,
    ): { name: string; kind: string; status: string } => ({
      name,
      kind: 'seed',
      status,
    });
    render(
      <InThisOrg
        {...props({
          inventory: inventory({
            rows: [
              {
                ...panelSeed,
                kind: 'environment',
                module: 'env',
                resources: [
                  resource('cases', 'applied'),
                  resource('orders', 'partial'),
                  resource('assets', 'destroying'),
                ],
              },
              {
                ...panelSeed,
                kind: 'users',
                module: 'users',
                runId: '4',
                lastRemoval: { status: 'partial', kept: 2 },
              },
            ],
          }),
        })}
      />,
    );

    expect(screen.getByTestId('in-this-org-row-environment').textContent).toContain(
      'Resources not destroyed: cases (seed, applied), orders (seed, applied in part), assets (seed, deletion begun)',
    );
    expect(screen.getByTestId('in-this-org-row-users').textContent).toContain(
      'How its last removal ended: Partial; changes kept: 2',
    );
  });

  it('shows the call a run stopped during and the Bulk API job no line answers, each with what settles it', () => {
    // No page read the call: a run killed during one read as a run that
    // left nothing, and its jobs were named nowhere.
    const JOB = '750000000000001AAA';
    const cut: InventoryRow = {
      ...cliSeed,
      runId: 'seed-cut',
      state: 'unfinished',
      objects: [],
      inFlightCall: { objectApiName: 'Contact', rows: 20, at: '2026-12-01T10:02:00.000Z' },
      jobsUnanswered: [
        { job: JOB, objectApiName: 'Task', rows: 250, at: '2026-12-01T10:03:00.000Z' },
      ],
      takeBack: {
        command: { tool: 'seed', words: ['--remove', RUN_FILE, '--target', 'TGT', '--sweep-list'] },
      },
    };
    const panelCut: InventoryRow = {
      ...panelSeed,
      kind: 'sync',
      module: 'sync',
      runId: 'sync-cut',
      state: 'unfinished',
      inFlightCall: { objectApiName: 'Case', rows: 5, at: '2026-12-01T09:00:00.000Z' },
      jobsUnanswered: [
        { job: JOB, objectApiName: 'Case', rows: 300, at: '2026-12-01T09:01:00.000Z' },
      ],
      takeBack: { page: 'sync' },
    };
    render(<InThisOrg {...props({ inventory: inventory({ rows: [cut, panelCut] }) })} />);

    const seedRow = within(screen.getByTestId('in-this-org-kind-seed'));
    expect(seedRow.getByTestId('in-this-org-row-seed-in-flight').textContent).toBe(
      `Stopped during a call of Contact — rows: 20, sent ${atTheClock('2026-12-01T10:02:00.000Z', 'short')}. What the org took ` +
        "of it is in no file.Its removal's --sweep-list shows what the run's user created then, " +
        "and --sweep deletes what it ties to the run; once nothing of it is left in the call's " +
        'window, the call is settled and named no more.',
    );
    expect(seedRow.getByTestId('in-this-org-row-seed-job').textContent).toBe(
      `Bulk API job ${JOB} of Task — rows: 250, sent ${atTheClock('2026-12-01T10:03:00.000Z', 'short')}, not read back. What it ` +
        'wrote is in no file.Its removal reads the job back by its id first, and deletes what it ' +
        'created.',
    );
    expect(seedRow.getByTestId('in-this-org-row-seed-line').textContent).toContain(
      `npx sandforge seed --remove ${RUN_FILE} --target TGT --sweep-list`,
    );
    const syncRow = within(screen.getByTestId('in-this-org-kind-sync'));
    // Sync's page settles the call: Sweep first lists the call's window.
    expect(syncRow.getByTestId('in-this-org-row-sync-in-flight').textContent).toContain(
      "Its page's removal, with Sweep first ticked, lists what the run's user created then; " +
        "once nothing of it is left in the call's window, the call is settled and named no more.",
    );
    expect(syncRow.getByTestId('in-this-org-row-sync-in-flight').textContent).not.toContain(
      'Nothing in the panel settles it',
    );
    expect(syncRow.getByTestId('in-this-org-row-sync-job').textContent).toContain(
      'Its page reads the job back by its id when it lists the run, and its removal deletes what ' +
        'it created.',
    );
  });

  it("says of a Seed run's call that its page's removal, Sweep first ticked, settles it", () => {
    const panelCut: InventoryRow = {
      ...panelSeed,
      runId: 'seed-panel-cut',
      state: 'unfinished',
      inFlightCall: { objectApiName: 'Contact', rows: 5, at: '2026-12-01T09:00:00.000Z' },
      takeBack: { page: 'seed' },
    };
    render(<InThisOrg {...props({ inventory: inventory({ rows: [panelCut] }) })} />);

    const row = within(screen.getByTestId('in-this-org-kind-seed'));
    const text = row.getByTestId('in-this-org-row-seed-in-flight').textContent;
    expect(text).toContain(
      "Its page's removal, with Sweep first ticked, settles it once its sweep finds nothing of " +
        "it left in the call's window; until then it stays named here.",
    );
    expect(text).not.toContain('Nothing in the panel settles it');
  });

  it('says a call that broke once out of a run that ended as broken, not as a stop', () => {
    const broke: InventoryRow = {
      ...cliSeed,
      runId: 'seed-broke',
      state: 'ended',
      objects: [],
      inFlightCall: {
        objectApiName: 'Contact',
        rows: 2,
        at: '2026-12-01T10:02:00.000Z',
        broke: true,
      },
      takeBack: {
        command: { tool: 'seed', words: ['--remove', RUN_FILE, '--target', 'TGT', '--sweep-list'] },
      },
    };
    render(<InThisOrg {...props({ inventory: inventory({ rows: [broke] }) })} />);

    const row = within(screen.getByTestId('in-this-org-kind-seed'));
    expect(row.getByTestId('in-this-org-row-seed-in-flight').textContent).toContain(
      `A call of Contact broke once it was out — rows: 2, sent ${atTheClock('2026-12-01T10:02:00.000Z', 'short')}. What the org ` +
        'took of it is in no file.',
    );
  });

  it('says of a mute that stopped as it assigned a set that how many it left is not known', () => {
    const mute: InventoryRow = {
      kind: 'mute',
      module: 'mute',
      runId: 'killed-assigning',
      startedAt: '2026-12-04T11:30:00.000Z',
      state: 'unfinished',
      objects: [],
      leftUncounted: ['PermissionSetAssignment'],
      takeBack: {
        command: { tool: 'audit', words: ['--left', '--release-mute', '--org', 'TGT'] },
      },
    };
    render(<InThisOrg {...props({ inventory: inventory({ rows: [mute] }) })} />);

    expect(screen.getByTestId('in-this-org-row-mute-uncounted').textContent).toBe(
      'PermissionSetAssignment — left: not known. Its run stopped as it assigned a permission ' +
        'set, made or not, or is assigning one this instant.',
    );
    const row = screen.getByTestId('in-this-org-row-mute');
    expect(row.textContent).toContain('Automation mute');
    expect(row.textContent).not.toMatch(/^mute/);
    expect(screen.queryByTestId('in-this-org-row-mute-objects')).toBeNull();
    expect(screen.getByTestId('in-this-org-row-mute-line').textContent).toContain(
      'npx sandforge audit --left --release-mute --org TGT',
    );
  });

  it('says what a clone filled of relations it did not make, when that is all it left', () => {
    const clone: InventoryRow = {
      ...panelSeed,
      kind: 'forge',
      module: 'forge',
      objects: [],
      relationsLeft: 2,
      takeBack: { page: 'forge' },
    };
    render(<InThisOrg {...props({ inventory: inventory({ rows: [clone, panelSeed] }) })} />);

    expect(screen.getByTestId('in-this-org-row-forge').textContent).toContain(
      'Relations of contacts it did not make, still holding what it filled: 2',
    );
    expect(screen.getByTestId('in-this-org-row-seed').textContent).not.toContain('Relations');
  });

  it('says a read that failed, with a retry, and a read under way, which has its keyboard', async () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <InThisOrg {...props({ inventory: undefined, error: 'EACCES', onRetry })} />,
    );

    expect(screen.getByTestId('in-this-org-error').textContent).toContain(
      'What is left in the org could not be read: EACCES',
    );
    pressFromTheKeyboard(screen.getByTestId('in-this-org-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(<InThisOrg {...props({ inventory: undefined, loading: true })} />);
    expect(await keyboardWentOnTo()).toBe('in-this-org-loading');
  });
});
