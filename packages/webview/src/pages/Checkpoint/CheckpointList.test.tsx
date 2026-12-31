import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { CheckpointList } from './CheckpointList';
import { listEntry, polyfillDialog, readyCheckpoint } from './testing/checkpointFixtures';

/** The list rendered with spies for what it asks the page to do. */
function renderList(entries = [listEntry()], focusRewind?: string, exporting?: string) {
  const onRename = vi.fn();
  const onKeep = vi.fn();
  const onDelete = vi.fn();
  const onRewind = vi.fn();
  const onUndo = vi.fn();
  const onStopComparing = vi.fn();
  const onExport = vi.fn();
  const onReplay = vi.fn();
  render(
    <CheckpointList
      entries={entries}
      orgName="DEV-SB"
      onRename={onRename}
      onKeep={onKeep}
      onDelete={onDelete}
      onRewind={onRewind}
      onUndo={onUndo}
      onStopComparing={onStopComparing}
      onExport={onExport}
      onReplay={onReplay}
      {...(exporting ? { exporting } : {})}
      {...(focusRewind ? { focusRewind } : {})}
    />,
  );
  return { onRename, onKeep, onDelete, onRewind, onUndo, onStopComparing, onExport, onReplay };
}

/** A checkpoint whose org's last rewind was made to it, and which can still be undone. */
function rewoundEntry(endedAt: string | null = '2026-10-22T12:05:00.000Z') {
  return listEntry(
    readyCheckpoint({
      lastRewind: {
        rewindId: 'rw-20261022-100000-beef',
        ...(endedAt ? { endedAt } : {}),
        undoUntil: '2026-11-06T10:05:00.000Z',
      },
    }),
    { undo: { rewindId: 'rw-20261022-100000-beef', until: '2026-11-06T10:05:00.000Z' } },
  );
}

const ID = 'ck-20261020-140512-a1b2';

describe('CheckpointList', () => {
  beforeEach(() => {
    polyfillDialog();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-22T14:06:03.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says of each checkpoint when it was taken, the records it holds, its size and how long it is kept', () => {
    renderList();
    const row = screen.getByTestId(`checkpoint-row-${ID}`);
    expect(within(row).getByRole('heading', { name: 'Before UAT' })).toBeInTheDocument();
    expect(screen.getByTestId(`checkpoint-row-facts-${ID}`).textContent).toBe(
      'Taken 2 days ago · 2,412 records (Contact and Account) · 2.3 MB · Kept until Nov 19, 2026',
    );
  });

  it('counts the objects of a checkpoint past three, and names none of one that holds no record', () => {
    const [account] = readyCheckpoint().objects;
    if (!account) throw new Error('the fixture holds an object');
    const facts = (names: string[], records: number): string | null => {
      renderList([
        listEntry(
          readyCheckpoint({
            objects: names.map((objectApiName) => ({ ...account, objectApiName, records })),
          }),
        ),
      ]);
      const said = screen.getByTestId(`checkpoint-row-facts-${ID}`).textContent;
      cleanup();
      return said;
    };
    expect(facts(['Account', 'Case', 'Contact', 'Lead'], 2)).toContain('8 records (4 objects)');
    expect(facts(['Account'], 0)).toContain(' · 0 records · ');
  });

  it('says a checkpoint kept until it is deleted is kept so, with its box ticked', () => {
    renderList([listEntry(readyCheckpoint({ expiresAt: null }))]);
    expect(screen.getByTestId(`checkpoint-row-facts-${ID}`).textContent).toContain(
      'Kept until I delete it',
    );
    expect(screen.getByTestId(`checkpoint-keep-${ID}`)).toBeChecked();
  });

  it('keeps a checkpoint until it is deleted, or gives it back its expiry, from its box', () => {
    const { onKeep } = renderList();
    const box = screen.getByTestId(`checkpoint-keep-${ID}`);
    expect(box).not.toBeChecked();
    // Each control of a row says which checkpoint it acts on.
    expect(box).toHaveAccessibleDescription('Before UAT');
    fireEvent.click(box);
    expect(onKeep).toHaveBeenCalledWith(ID, true);
  });

  it('opens what a rewind to a checkpoint would do from its Rewind…, which names the checkpoint', () => {
    const { onRewind } = renderList();
    const rewind = screen.getByTestId(`checkpoint-rewind-${ID}`);
    expect(rewind.textContent).toBe('Rewind…');
    expect(rewind).toHaveAccessibleDescription('Before UAT');
    fireEvent.click(rewind);
    expect(onRewind).toHaveBeenCalledWith(ID);
  });

  it('hands the keyboard to the Rewind… of the checkpoint whose preview was just left', () => {
    const other = listEntry(readyCheckpoint({ checkpointId: 'ck-20261021-090000-0001' }));
    renderList([other, listEntry()], ID);
    expect(screen.getByTestId(`checkpoint-rewind-${ID}`)).toHaveFocus();
  });

  it.each([
    ['damaged', null, 'Its file cannot be read: this checkpoint can only be deleted.'],
    [
      'taking',
      readyCheckpoint({ status: 'taking' }),
      'Not finished: a take of it is under way, or one stopped before it ended. It can only be deleted.',
    ],
    [
      'failed',
      readyCheckpoint({ status: 'failed' }),
      'Its take failed: this checkpoint can only be deleted.',
    ],
  ] as const)(
    'says why a %s checkpoint can only be deleted, and offers only Delete',
    (why, checkpoint, said) => {
      const entry = listEntry(checkpoint, { valid: false, why });
      renderList([entry]);
      expect(screen.getByTestId(`checkpoint-why-${entry.checkpointId}`).textContent).toBe(said);
      expect(screen.queryByTestId(`checkpoint-keep-${entry.checkpointId}`)).toBeNull();
      expect(screen.queryByTestId(`checkpoint-rename-${entry.checkpointId}`)).toBeNull();
      expect(screen.queryByTestId(`checkpoint-rewind-${entry.checkpointId}`)).toBeNull();
      expect(screen.queryByTestId(`checkpoint-export-${entry.checkpointId}`)).toBeNull();
      expect(screen.getByTestId(`checkpoint-delete-${entry.checkpointId}`)).toBeInTheDocument();
    },
  );

  it('offers no Export… for a checkpoint being taken, one whose take failed, nor one whose file cannot be read', () => {
    const taking = readyCheckpoint({ checkpointId: 'ck-20261021-090000-aaaa', status: 'taking' });
    const failed = readyCheckpoint({ checkpointId: 'ck-20261021-090000-bbbb', status: 'failed' });
    renderList([
      listEntry(taking, { valid: false, why: 'taking' }),
      listEntry(failed, { valid: false, why: 'failed' }),
      listEntry(null, { checkpointId: 'ck-20261019-090000-dead', valid: false, why: 'damaged' }),
      listEntry(),
    ]);
    fireEvent.click(screen.getByTestId(`checkpoint-more-${ID}`));
    expect(screen.getAllByRole('button', { name: 'Export…' })).toHaveLength(1);
    expect(screen.getByTestId(`checkpoint-export-${ID}`)).toHaveAccessibleDescription('Before UAT');
  });

  it('shows Rewind…, Keep and More on the row, and Rename, Replay into an org…, Export…, Stop comparing fields… and Delete under More', () => {
    // Each row put up to six controls on one wrapping line, the expert fix
    // that matters only after a rewind met automation among them; Delete
    // stood beside Rewind… while Rename waited under More.
    renderList();
    const row = screen.getByTestId(`checkpoint-row-${ID}`);
    const shown = (): string[] =>
      within(row)
        .getAllByRole('button')
        .map((button) => button.textContent ?? '');
    expect(shown()).toEqual(['Rewind…', 'More']);
    expect(within(row).getByRole('checkbox', { name: 'Keep until I delete it' })).toBeVisible();

    const more = screen.getByTestId(`checkpoint-more-${ID}`);
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(more).toHaveAccessibleDescription('Before UAT');
    expect(document.getElementById(more.getAttribute('aria-controls') ?? '')).toHaveAttribute(
      'hidden',
    );

    fireEvent.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    expect(shown()).toEqual([
      'Rewind…',
      'More',
      'Rename',
      'Replay into an org…',
      'Export…',
      'Stop comparing fields…',
      'Delete',
    ]);
    expect(screen.getByTestId(`checkpoint-delete-${ID}`)).toHaveAccessibleDescription('Before UAT');

    fireEvent.click(more);
    expect(shown()).toEqual(['Rewind…', 'More']);
  });

  it('keeps Export… in sight while its export runs, for the keyboard to come back to', () => {
    renderList([listEntry()], undefined, ID);
    const more = screen.getByTestId(`checkpoint-more-${ID}`);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Export…' })).toBeVisible();
    fireEvent.click(more);
    expect(screen.getByRole('button', { name: 'Export…' })).toBeVisible();
  });

  it('asks the page to export the checkpoint of the row', () => {
    const { onExport } = renderList();
    fireEvent.click(screen.getByTestId(`checkpoint-export-${ID}`));
    expect(onExport).toHaveBeenCalledWith(ID);
  });

  it('says an export under way on its Export…, kept focusable, and holds the others until it ends', () => {
    const other = readyCheckpoint({ checkpointId: 'ck-20261021-090000-cccc', name: 'Before demo' });
    const { onExport } = renderList([listEntry(), listEntry(other)], undefined, ID);
    const running = screen.getByTestId(`checkpoint-export-${ID}`);
    const waiting = screen.getByTestId('checkpoint-export-ck-20261021-090000-cccc');
    expect(running).toHaveAttribute('aria-disabled', 'true');
    expect(running).not.toHaveAttribute('disabled');
    expect(waiting).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(running);
    fireEvent.click(waiting);
    expect(onExport).not.toHaveBeenCalled();
  });

  it('lists a checkpoint whose file cannot be read by its folder’s name', () => {
    renderList([
      listEntry(null, { checkpointId: 'ck-20261019-090000-dead', valid: false, why: 'damaged' }),
    ]);
    expect(screen.getByRole('heading', { name: 'ck-20261019-090000-dead' })).toBeInTheDocument();
  });

  it('says a checkpoint of a sandbox refreshed since is of the org before it, with the date when known', () => {
    renderList([
      listEntry(readyCheckpoint(), {
        valid: false,
        why: 'refreshed',
        refreshedAt: '2026-10-15T12:00:00.000Z',
      }),
    ]);
    expect(screen.getByTestId(`checkpoint-why-${ID}`).textContent).toBe(
      'DEV-SB was refreshed on Oct 15, 2026: this checkpoint is of the org before it, and rewinds nothing any more.',
    );
  });

  it('renames a checkpoint to a name of one line, trimmed, and refuses a blank one', () => {
    const { onRename } = renderList();
    fireEvent.click(screen.getByTestId(`checkpoint-rename-${ID}`));
    const field = screen.getByTestId('checkpoint-rename-input');
    expect(field).toHaveValue('Before UAT');

    fireEvent.change(field, { target: { value: '   ' } });
    expect(screen.getByTestId('checkpoint-rename-save')).toBeDisabled();
    expect(
      screen.getByText('A name is one line of text, of 120 characters at most.'),
    ).toBeInTheDocument();

    fireEvent.change(field, { target: { value: '  Clean baseline ' } });
    fireEvent.click(screen.getByTestId('checkpoint-rename-save'));
    expect(onRename).toHaveBeenCalledWith(ID, 'Clean baseline');
  });

  it('deletes a checkpoint once its deletion is confirmed, saying the org is not touched', () => {
    const { onDelete } = renderList();
    fireEvent.click(screen.getByTestId(`checkpoint-more-${ID}`));
    fireEvent.click(screen.getByTestId(`checkpoint-delete-${ID}`));
    expect(screen.getByTestId('danger-title').textContent).toBe('Delete “Before UAT”?');
    expect(
      screen.getByText(
        'Deletes “Before UAT” from this machine: DEV-SB can no longer be rewound to it. The org is not touched.',
      ),
    ).toBeInTheDocument();
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(onDelete).toHaveBeenCalledWith(ID);
  });

  it('says a deletion takes the Undo of its rewind with it, while that rewind can be undone', () => {
    renderList([
      listEntry(
        readyCheckpoint({
          lastRewind: {
            rewindId: 'rw-20261022-100000-beef',
            endedAt: '2026-10-22T12:05:00.000Z',
            undoUntil: '2026-11-06T10:05:00.000Z',
          },
        }),
        { undo: { rewindId: 'rw-20261022-100000-beef', until: '2026-11-06T10:05:00.000Z' } },
      ),
    ]);
    fireEvent.click(screen.getByTestId(`checkpoint-delete-${ID}`));
    expect(
      screen.getByText(
        'Deletes “Before UAT” from this machine: DEV-SB can no longer be rewound to it, and the rewind of Oct 22, 2026 can no longer be undone. The org is not touched.',
      ),
    ).toBeInTheDocument();
  });

  it('leaves a checkpoint whose deletion is not confirmed', () => {
    const { onDelete } = renderList();
    fireEvent.click(screen.getByTestId(`checkpoint-delete-${ID}`));
    fireEvent.click(screen.getByTestId('danger-dismiss-btn'));
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('says nothing beneath a checkpoint the store says nothing of', () => {
    renderList();
    expect(screen.queryByTestId(`checkpoint-expires-${ID}`)).toBeNull();
    expect(screen.queryByTestId(`checkpoint-bin-reach-${ID}`)).toBeNull();
    expect(screen.queryByTestId(`checkpoint-rewound-${ID}`)).toBeNull();
    // Taken with View All Data and Modify All Data, as before 1.70.
    expect(screen.queryByTestId(`checkpoint-per-object-${ID}`)).toBeNull();
  });

  it('says a checkpoint taken without View All Data and Modify All Data was taken with View All and Modify All per object', () => {
    const checkpoint = readyCheckpoint();
    renderList([
      listEntry(
        readyCheckpoint({
          takenBy: { ...checkpoint.takenBy, viewAllData: false, modifyAllData: false },
          objects: checkpoint.objects.map((object) => ({ ...object, access: 'object' })),
        }),
      ),
    ]);
    expect(screen.getByTestId(`checkpoint-per-object-${ID}`).textContent).toBe(
      'Taken with View All and Modify All per object, without View All Data and Modify All Data: it holds only the objects its user saw whole.',
    );
    // Within its row, beneath its facts.
    expect(
      within(screen.getByTestId(`checkpoint-row-${ID}`)).getByTestId(`checkpoint-per-object-${ID}`),
    ).toBeInTheDocument();
  });

  it('says a checkpoint expires within days, and that its one Keep keeps it', () => {
    // The box, and a Keep button on this line: two controls for one act.
    const { onKeep } = renderList([
      listEntry(readyCheckpoint({ expiresAt: '2026-10-24T14:06:03.000Z' }), {
        expiresSoon: true,
      }),
    ]);
    const line = screen.getByTestId(`checkpoint-expires-${ID}`);
    expect(line.textContent).toBe('Expires in 2 days: Keep until I delete it keeps it.');
    expect(within(line).queryByRole('button')).toBeNull();
    const row = screen.getByTestId(`checkpoint-row-${ID}`);
    expect(within(row).getAllByRole('checkbox', { name: /Keep/ })).toHaveLength(1);
    expect(within(row).queryByRole('button', { name: /Keep/ })).toBeNull();
    fireEvent.click(within(row).getByRole('checkbox', { name: 'Keep until I delete it' }));
    expect(onKeep).toHaveBeenCalledWith(ID, true);
  });

  it('warns, before its scratch org expires, that its checkpoints will only be deleted, and what keeps its data for another org', () => {
    renderList([
      listEntry(
        readyCheckpoint({
          org: { ...readyCheckpoint().org, tier: 'scratch', scratchExpiresAt: '2026-10-24' },
        }),
        { scratchExpiresSoon: true },
      ),
    ]);
    expect(screen.getByTestId(`checkpoint-scratch-expires-${ID}`).textContent).toBe(
      'This scratch org expires on Oct 24, 2026: its checkpoints then rewind nothing, whatever ' +
        'Keep says. They still replay in another org: Replay into an org… sets their records ' +
        'up there again, with new Ids.',
    );
  });

  it.each([
    // Of the sandbox before its refresh: the replay goes back into that
    // sandbox, refreshed, as a rule, and "another org" sent the eye elsewhere.
    ['refreshed', { refreshedAt: '2026-10-15T12:00:00.000Z' }, 'Replay into DEV-SB, refreshed…'],
    ['scratchExpired', {}, 'Replay into an org…'],
  ] as const)(
    'offers a %s checkpoint, which rewinds nothing, to replay in another org, to keep, rename and export, and no Rewind…',
    (why, more, label) => {
      const entry = listEntry(readyCheckpoint(), { valid: false, why, ...more });
      const { onReplay, onKeep, onExport } = renderList([entry]);
      expect(screen.getByTestId(`checkpoint-elsewhere-${ID}`).textContent).toBe(
        'It no longer brings its org back, and it replays in another org: its records are created ' +
          'there again, with new Ids.',
      );
      expect(screen.queryByTestId(`checkpoint-frozen-${ID}`)).toBeNull();
      expect(screen.queryByTestId(`checkpoint-rewind-${ID}`)).toBeNull();
      expect(screen.queryByTestId(`checkpoint-stop-comparing-${ID}`)).toBeNull();
      expect(screen.getByTestId(`checkpoint-replay-${ID}`).textContent).toBe(label);
      fireEvent.click(screen.getByTestId(`checkpoint-replay-${ID}`));
      expect(onReplay).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByTestId(`checkpoint-keep-${ID}`));
      expect(onKeep).toHaveBeenCalledWith(ID, true);
      fireEvent.click(screen.getByTestId(`checkpoint-more-${ID}`));
      expect(screen.getByTestId(`checkpoint-rename-${ID}`)).toBeVisible();
      expect(screen.getByTestId(`checkpoint-delete-${ID}`)).toBeVisible();
      fireEvent.click(screen.getByTestId(`checkpoint-export-${ID}`));
      expect(onExport).toHaveBeenCalledWith(ID);
    },
  );

  it('offers a checkpoint that rewinds its org to replay in another org too, under More', () => {
    const { onReplay } = renderList();
    expect(screen.getByTestId(`checkpoint-replay-${ID}`)).not.toBeVisible();
    fireEvent.click(screen.getByTestId(`checkpoint-more-${ID}`));
    expect(screen.getByTestId(`checkpoint-replay-${ID}`).textContent).toBe('Replay into an org…');
    fireEvent.click(screen.getByTestId(`checkpoint-replay-${ID}`));
    expect(onReplay).toHaveBeenCalledTimes(1);
  });

  it('names the replays a checkpoint left in other orgs, and its deletion says it leaves them', () => {
    const entry = listEntry(readyCheckpoint(), {
      replays: [
        {
          target: { organizationId: '00D000000000022EAA', name: 'QA', orgId: 'org-qa' },
          replayedAt: '2026-10-21T10:00:00.000Z',
          inPlace: 412,
        },
        {
          target: { organizationId: '00D000000000033EAA', name: 'UAT' },
          replayedAt: '2026-10-20T10:00:00.000Z',
          inPlace: 0,
          removed: true,
        },
      ],
    });
    const { onDelete } = renderList([entry]);
    expect(screen.getByTestId(`checkpoint-replays-${ID}`).textContent).toBe(
      'Replays still in place: QA (412).',
    );
    fireEvent.click(screen.getByTestId(`checkpoint-delete-${ID}`));
    expect(screen.getByRole('dialog').textContent).toContain(
      'Its replays stay where they are: QA (412). The records of each can still be deleted without the checkpoint.',
    );
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('says nothing of replays a checkpoint never made, or that were all removed', () => {
    renderList([
      listEntry(readyCheckpoint(), {
        replays: [
          {
            target: { organizationId: '00D000000000033EAA', name: 'UAT' },
            inPlace: 0,
            removed: true,
          },
        ],
      }),
    ]);
    expect(screen.queryByTestId(`checkpoint-replays-${ID}`)).toBeNull();
  });

  it('says from which date records deleted can no longer come back, once the store says so', () => {
    renderList([listEntry(readyCheckpoint(), { binReachSince: '2026-10-07T14:06:03.000Z' })]);
    expect(screen.getByTestId(`checkpoint-bin-reach-${ID}`).textContent).toBe(
      'Records deleted before Oct 7, 2026 cannot come back with their Id: the recycle bin keeps them 15 days, less if it fills. A rewind makes them again, with new Ids.',
    );
  });

  it('says when the org’s last rewind was made to a checkpoint and until when it can be undone, with Undo', () => {
    const entry = rewoundEntry();
    const { onUndo } = renderList([entry]);
    const line = screen.getByTestId(`checkpoint-rewound-${ID}`);
    expect(line.textContent).toBe(
      'Rewound on Oct 22, 2026: it can be undone until Nov 6, 2026, sooner if the recycle bin fills.' +
        'Undo this rewind',
    );
    fireEvent.click(within(line).getByRole('button', { name: 'Undo this rewind' }));
    expect(onUndo).toHaveBeenCalledWith(entry);
  });

  it('offers the Undo of a rewind stopped part way, which has no end date', () => {
    renderList([rewoundEntry(null)]);
    expect(screen.getByTestId(`checkpoint-rewound-${ID}`).textContent).toContain(
      'Rewound: it can be undone until Nov 6, 2026, sooner if the recycle bin fills.',
    );
  });

  it('offers no Undo once the store no longer does, whatever the checkpoint remembers', () => {
    const { checkpoint } = rewoundEntry();
    renderList([listEntry(checkpoint ?? null)]);
    expect(screen.queryByTestId(`checkpoint-rewound-${ID}`)).toBeNull();
  });

  it('opens the fields a checkpoint compares from its Stop comparing fields…', () => {
    const { onStopComparing } = renderList();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop comparing fields…' }));
    expect(onStopComparing).toHaveBeenCalledWith(readyCheckpoint());
  });

  it('names beside a checkpoint the run that took it before its first write, whatever it is called since', () => {
    renderList([
      listEntry(
        readyCheckpoint({
          name: 'Kept for the demo',
          beforeRun: { module: 'frozen', operationId: 'op-frozen-1', tool: 'cli' },
        }),
      ),
    ]);
    expect(screen.getByTestId(`checkpoint-row-before-run-${ID}`).textContent).toBe(
      'Before Frozen Dataset load',
    );
  });

  it('names Forge, Sync, Seed and Autopilot runs and checkpoint replays alike, and nothing on a checkpoint no run took', () => {
    for (const [module, words] of [
      ['forge', 'Before Forge run'],
      ['sync', 'Before Sync run'],
      ['seed', 'Before Seed run'],
      ['autopilot', 'Before Autopilot run'],
      ['replay', 'Before checkpoint replay'],
    ] as const) {
      const { unmount } = render(
        <CheckpointList
          entries={[
            listEntry(
              readyCheckpoint({
                beforeRun: { module, operationId: `op-${module}`, tool: 'panel' },
              }),
            ),
          ]}
          orgName="DEV-SB"
          onRename={vi.fn()}
          onKeep={vi.fn()}
          onDelete={vi.fn()}
          onRewind={vi.fn()}
          onUndo={vi.fn()}
          onStopComparing={vi.fn()}
          onExport={vi.fn()}
          onReplay={vi.fn()}
        />,
      );
      expect(screen.getByTestId(`checkpoint-row-before-run-${ID}`).textContent).toBe(words);
      unmount();
    }
    renderList();
    expect(screen.queryByTestId(`checkpoint-row-before-run-${ID}`)).toBeNull();
  });

  it('offers neither Undo nor Stop comparing for a checkpoint that can only be deleted', () => {
    renderList([
      listEntry(readyCheckpoint(), {
        valid: false,
        why: 'failed',
        undo: { rewindId: 'rw-20261022-100000-beef', until: '2026-11-06T10:05:00.000Z' },
      }),
    ]);
    expect(screen.queryByTestId(`checkpoint-rewound-${ID}`)).toBeNull();
    expect(screen.queryByTestId(`checkpoint-stop-comparing-${ID}`)).toBeNull();
  });
});
