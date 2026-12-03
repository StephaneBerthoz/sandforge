import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { CheckpointsBeforeErasure } from './CheckpointsBeforeErasure';

/** What `checkpoint:list` answers, and how it was asked. */
const listed = vi.hoisted(() => ({
  data: null as { checkpoints: Array<{ checkpointId: string }> } | null,
  asked: [] as unknown[],
}));
/** What `checkpoint:delete` answers, and what it was sent. */
const deletion = vi.hoisted(() => ({
  mutate: vi.fn(),
  data: null as { deleted: string[] } | null,
  error: null as string | null,
  asked: [] as unknown[],
}));

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string, payload: unknown, options: unknown) => {
    listed.asked.push({ type, payload, options });
    return { data: listed.data, loading: false, error: null, refetch: vi.fn() };
  },
}));
vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string, options: unknown) => {
    deletion.asked.push({ type, options });
    return {
      mutate: deletion.mutate,
      data: deletion.data,
      loading: false,
      error: deletion.error,
      errorCode: null,
      reset: vi.fn(),
    };
  },
}));

describe('CheckpointsBeforeErasure', () => {
  beforeEach(() => {
    listed.data = null;
    listed.asked.length = 0;
    deletion.mutate.mockClear();
    deletion.data = null;
    deletion.error = null;
    deletion.asked.length = 0;
  });

  it('says the checkpoints taken before the erasure bring the person back, and deletes them once asked', () => {
    listed.data = { checkpoints: [{ checkpointId: 'ck-1' }, { checkpointId: 'ck-2' }] };
    render(<CheckpointsBeforeErasure orgId="org-1" />);

    expect(listed.asked[0]).toMatchObject({ type: 'checkpoint:list', payload: { orgId: 'org-1' } });
    expect(deletion.asked[0]).toMatchObject({ type: 'checkpoint:delete' });
    expect(screen.getByTestId('dsr-checkpoints-before').textContent).toContain(
      en.dataops.dsr.checkpointsBefore_other.replace('{{count}}', '2'),
    );
    fireEvent.click(screen.getByTestId('dsr-checkpoints-delete'));
    expect(deletion.mutate).not.toHaveBeenCalled();
    expect(screen.getByTestId('dsr-checkpoints-delete-question').textContent).toContain(
      en.dataops.dsr.checkpointsDeleteConfirm_other.replace('{{count}}', '2'),
    );
    fireEvent.click(screen.getByTestId('dsr-checkpoints-delete-confirm'));
    expect(deletion.mutate).toHaveBeenCalledWith({ checkpointIds: ['ck-1', 'ck-2'] });
  });

  it('keeps them when the question is cancelled', () => {
    listed.data = { checkpoints: [{ checkpointId: 'ck-1' }] };
    render(<CheckpointsBeforeErasure orgId="org-1" />);

    fireEvent.click(screen.getByTestId('dsr-checkpoints-delete'));
    fireEvent.click(screen.getByTestId('dsr-checkpoints-delete-cancel'));

    expect(deletion.mutate).not.toHaveBeenCalled();
    expect(screen.getByTestId('dsr-checkpoints-delete')).toHaveFocus();
  });

  it('says how many were deleted once they are', () => {
    deletion.data = { deleted: ['ck-1', 'ck-2', 'ck-3'] };
    render(<CheckpointsBeforeErasure orgId="org-1" />);

    expect(screen.getByTestId('dsr-checkpoints-deleted').textContent).toBe(
      en.dataops.dsr.checkpointsDeleted_other.replace('{{count}}', '3'),
    );
  });

  it('says why a deletion was refused, and offers it again', () => {
    listed.data = { checkpoints: [{ checkpointId: 'ck-1' }] };
    deletion.error = 'A rewind is writing to DEV-SB.';
    render(<CheckpointsBeforeErasure orgId="org-1" />);

    expect(screen.getByTestId('dsr-checkpoints-delete-error').textContent).toContain(
      'A rewind is writing to DEV-SB.',
    );
    expect(screen.getByTestId('dsr-checkpoints-delete')).toBeInTheDocument();
  });

  it('says nothing when the org has no checkpoint on this machine', () => {
    listed.data = { checkpoints: [] };
    const { container } = render(<CheckpointsBeforeErasure orgId="org-1" />);
    expect(container.textContent).toBe('');
  });
});
