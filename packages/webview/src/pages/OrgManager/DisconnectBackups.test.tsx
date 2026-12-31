import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, renderHook, act } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { MaskingWaiting } from '@sandforge/shared';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import {
  BACKUPS_STAY,
  DisconnectBackups,
  DisconnectCheckpoints,
  useKeptListing,
} from './DisconnectBackups';

/** What `backup:list` and `checkpoint:list` answer, and how they were asked. */
const listed = vi.hoisted(() => ({
  data: null as {
    backups: Array<{ operationId: string; awaitedBy?: MaskingWaiting }>;
    sets?: Array<{ setId: string; awaitedBy?: MaskingWaiting }>;
  } | null,
  checkpoints: null as { checkpoints: Array<{ checkpointId: string }> } | null,
  /** Why a list failed, by its request: a timeout, an unreadable store. */
  failed: {} as Record<string, string>,
  asked: [] as unknown[],
}));

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string, payload: unknown) => {
    listed.asked.push({ type, payload });
    const data = type === 'checkpoint:list' ? listed.checkpoints : listed.data;
    return { data, loading: false, error: listed.failed[type] ?? null, refetch: vi.fn() };
  },
}));

describe('DisconnectBackups', () => {
  beforeEach(() => {
    listed.data = null;
    listed.failed = {};
    listed.asked.length = 0;
  });

  it('asks whether the org’s backups go with it, off until ticked', () => {
    listed.data = { backups: [{ operationId: 'bk-1' }, { operationId: 'bk-2' }] };
    const onChange = vi.fn();
    render(
      <DisconnectBackups
        orgId="org-1"
        going={BACKUPS_STAY}
        onChange={onChange}
        onListing={vi.fn()}
      />,
    );

    expect(listed.asked).toContainEqual({ type: 'backup:list', payload: { orgId: 'org-1' } });
    const box = screen.getByRole('checkbox', {
      name: en.org.disconnectDeleteBackups_other.replace('{{count}}', '2'),
    }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith({ going: true });
  });

  it('asks nothing of an org with no backup on this machine', () => {
    listed.data = { backups: [] };
    render(
      <DisconnectBackups
        orgId="org-1"
        going={BACKUPS_STAY}
        onChange={vi.fn()}
        onListing={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('disconnect-delete-backups')).toBeNull();
  });

  it('counts the backups in slices too, asked about when the org has nothing else', () => {
    listed.data = { backups: [], sets: [{ setId: 'set-1' }] };
    render(
      <DisconnectBackups
        orgId="org-1"
        going={BACKUPS_STAY}
        onChange={vi.fn()}
        onListing={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('checkbox', { name: en.org.disconnectDeleteBackups_one }),
    ).toBeDefined();
  });

  it('asks for a box of its own once ticked, when a masking that stopped reads one of them to go on', () => {
    const awaitedBy = { id: 'mask-1', templateId: 'tpl-1', objects: ['Contact'], resume: {} };
    listed.data = { backups: [{ operationId: 'mask-1-snapshot', awaitedBy }] };
    const onChange = vi.fn();
    const drawn = (going = BACKUPS_STAY) => (
      <DisconnectBackups orgId="org-1" going={going} onChange={onChange} onListing={vi.fn()} />
    );
    const { rerender } = render(drawn());

    expect(screen.queryByTestId('disconnect-awaited')).toBeNull();
    fireEvent.click(screen.getByTestId('disconnect-delete-backups'));
    const held = { going: true, held: 'awaited' as const };
    expect(onChange).toHaveBeenLastCalledWith(held);

    rerender(drawn(held));
    expect(screen.getByTestId('disconnect-awaited').textContent).toContain(
      en.orgManager.disconnect.awaited_one.replace('{{objects}}', 'Contact'),
    );
    // One whose objects this machine did not keep is not said to be of nothing.
    listed.data = { backups: [{ operationId: 'b', awaitedBy: { ...awaitedBy, objects: [] } }] };
    rerender(drawn(held));
    expect(screen.getByTestId('disconnect-awaited').textContent).toContain(
      en.orgManager.disconnect.awaited_one.replace('{{objects}}', en.common.masking.someObjects),
    );
    fireEvent.click(screen.getByTestId('disconnect-accept-awaited'));
    const accepted = { going: true, acceptWaitingMasking: true as const };
    expect(onChange).toHaveBeenLastCalledWith(accepted);

    rerender(drawn(accepted));
    fireEvent.click(screen.getByTestId('disconnect-accept-awaited'));
    expect(onChange).toHaveBeenLastCalledWith(held);
  });

  it('offers no such box while the masking still writes to them', () => {
    const awaitedBy = {
      id: 'mask-1',
      templateId: 'tpl-1',
      objects: ['Contact'],
      goesOn: true as const,
    };
    listed.data = { backups: [{ operationId: 'mask-1-snapshot', awaitedBy }] };
    const onChange = vi.fn();
    const drawn = (going = BACKUPS_STAY) => (
      <DisconnectBackups orgId="org-1" going={going} onChange={onChange} onListing={vi.fn()} />
    );
    const { rerender } = render(drawn());

    fireEvent.click(screen.getByTestId('disconnect-delete-backups'));
    const held = { going: true, held: 'writing' as const };
    expect(onChange).toHaveBeenLastCalledWith(held);
    rerender(drawn(held));
    expect(screen.queryByTestId('disconnect-awaited')).toBeNull();
  });
});

describe('DisconnectCheckpoints', () => {
  beforeEach(() => {
    listed.checkpoints = null;
    listed.failed = {};
    listed.asked.length = 0;
  });

  it('asks whether the org’s checkpoints go with it, off until ticked, and names every one it lists', () => {
    listed.checkpoints = {
      checkpoints: [
        { checkpointId: 'ck-20261020-140512-a1b2' },
        { checkpointId: 'ck-20261019-090000-dead' },
      ],
    };
    const onChange = vi.fn();
    const { rerender } = render(
      <DisconnectCheckpoints orgId="org-1" checked={[]} onChange={onChange} onListing={vi.fn()} />,
    );

    expect(listed.asked).toContainEqual({ type: 'checkpoint:list', payload: { orgId: 'org-1' } });
    const box = screen.getByRole('checkbox', {
      name: "Also delete this org's 2 checkpoints kept on this machine, which hold its records' values unencrypted, and the Undo of their rewinds",
    }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(onChange).toHaveBeenLastCalledWith([
      'ck-20261020-140512-a1b2',
      'ck-20261019-090000-dead',
    ]);

    rerender(
      <DisconnectCheckpoints
        orgId="org-1"
        checked={['ck-20261020-140512-a1b2', 'ck-20261019-090000-dead']}
        onChange={onChange}
        onListing={vi.fn()}
      />,
    );
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('asks nothing of an org with no checkpoint on this machine', () => {
    listed.checkpoints = { checkpoints: [] };
    render(
      <DisconnectCheckpoints orgId="org-1" checked={[]} onChange={vi.fn()} onListing={vi.fn()} />,
    );

    expect(screen.queryByTestId('disconnect-delete-checkpoints')).toBeNull();
  });
});

// A disconnection asked before these lists answered forgot the org with one
// click, its backups and checkpoints in clear left where no page lists them.
describe('where the lists of what an org keeps stand', () => {
  beforeEach(() => {
    listed.data = null;
    listed.checkpoints = null;
    listed.failed = {};
  });

  it('the backups say they are read until their list answers, then listed', () => {
    const onListing = vi.fn();
    const draw = (): ReactElement => (
      <DisconnectBackups
        orgId="org-1"
        going={BACKUPS_STAY}
        onChange={vi.fn()}
        onListing={onListing}
      />
    );
    const { rerender } = render(draw());
    expect(onListing).toHaveBeenLastCalledWith('reading');

    listed.data = { backups: [] };
    rerender(draw());
    expect(onListing).toHaveBeenLastCalledWith('listed');
  });

  it('the checkpoints say they are read until their list answers, then listed', () => {
    const onListing = vi.fn();
    const draw = (): ReactElement => (
      <DisconnectCheckpoints orgId="org-1" checked={[]} onChange={vi.fn()} onListing={onListing} />
    );
    const { rerender } = render(draw());
    expect(onListing).toHaveBeenLastCalledWith('reading');

    listed.checkpoints = { checkpoints: [] };
    rerender(draw());
    expect(onListing).toHaveBeenLastCalledWith('listed');
  });

  it('says the backups could not be listed, and that the disconnection keeps them', () => {
    listed.failed = { 'backup:list': 'The request timed out.' };
    const onListing = vi.fn();
    render(
      <DisconnectBackups
        orgId="org-1"
        going={BACKUPS_STAY}
        onChange={vi.fn()}
        onListing={onListing}
      />,
    );

    expect(onListing).toHaveBeenLastCalledWith('unread');
    expect(screen.getByTestId('disconnect-backups-unread').textContent).toBe(
      "This org's DataOps backups kept on this machine could not be listed: disconnecting keeps them, and no page lists them once the org is gone.",
    );
    expect(screen.queryByTestId('disconnect-delete-backups')).toBeNull();
  });

  it('says the checkpoints could not be listed, and that the disconnection keeps them', () => {
    listed.failed = { 'checkpoint:list': 'The request timed out.' };
    const onListing = vi.fn();
    render(
      <DisconnectCheckpoints orgId="org-1" checked={[]} onChange={vi.fn()} onListing={onListing} />,
    );

    expect(onListing).toHaveBeenLastCalledWith('unread');
    expect(screen.getByTestId('disconnect-checkpoints-unread').textContent).toBe(
      "This org's checkpoints kept on this machine could not be listed: disconnecting keeps them, and the Checkpoints page no longer lists them once the org is gone.",
    );
  });

  // The dialog plays its way out with the parts of the question before: what
  // they report then is of another disconnection.
  it('reads a report only from the disconnection asked now', () => {
    const { result, rerender } = renderHook(({ asking }) => useKeptListing(asking), {
      initialProps: { asking: 1 },
    });
    const earlier = result.current[1];
    act(() => earlier('listed'));
    expect(result.current[0]).toBe('listed');

    rerender({ asking: 2 });
    expect(result.current[0]).toBe('reading');
    act(() => earlier('listed'));
    expect(result.current[0]).toBe('reading');
    act(() => result.current[1]('unread'));
    expect(result.current[0]).toBe('unread');
  });
});
