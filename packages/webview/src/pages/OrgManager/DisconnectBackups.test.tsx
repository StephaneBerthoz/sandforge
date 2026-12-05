import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, renderHook, act } from '@testing-library/react';
import type { ReactElement } from 'react';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { DisconnectBackups, DisconnectCheckpoints, useKeptListing } from './DisconnectBackups';

/** What `backup:list` and `checkpoint:list` answer, and how they were asked. */
const listed = vi.hoisted(() => ({
  data: null as { backups: Array<{ operationId: string }> } | null,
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
      <DisconnectBackups orgId="org-1" checked={false} onChange={onChange} onListing={vi.fn()} />,
    );

    expect(listed.asked).toContainEqual({ type: 'backup:list', payload: { orgId: 'org-1' } });
    const box = screen.getByRole('checkbox', {
      name: en.org.disconnectDeleteBackups_other.replace('{{count}}', '2'),
    }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('asks nothing of an org with no backup on this machine', () => {
    listed.data = { backups: [] };
    render(
      <DisconnectBackups orgId="org-1" checked={false} onChange={vi.fn()} onListing={vi.fn()} />,
    );

    expect(screen.queryByTestId('disconnect-delete-backups')).toBeNull();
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
      <DisconnectBackups orgId="org-1" checked={false} onChange={vi.fn()} onListing={onListing} />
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
      <DisconnectBackups orgId="org-1" checked={false} onChange={vi.fn()} onListing={onListing} />,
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
