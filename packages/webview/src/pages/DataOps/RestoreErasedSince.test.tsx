import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { RestoreErasedSince } from './RestoreErasedSince';

const ERASED = { objects: ['Account', 'Contact'], at: '2026-12-03T14:42:47.871Z' };

describe('RestoreErasedSince', () => {
  it('names the objects erased since the backup, and the box that brings the people back, unticked', () => {
    const onAccept = vi.fn();
    render(<RestoreErasedSince erasedSince={ERASED} accepted={false} onAccept={onAccept} />);

    const section = screen.getByTestId('restore-erased-since');
    expect(screen.getByRole('heading', { name: en.dataops.restoreConfirm.erasedSince.title })).toBe(
      section.querySelector('h3'),
    );
    expect(section.textContent).toContain(
      "DataOps on this machine erased a person's records from Account and Contact after this " +
        'backup was taken',
    );
    const box = screen.getByLabelText(en.dataops.restoreConfirm.erasedSince.accept);
    expect(box).toBe(screen.getByTestId('restore-accept-erased'));
    expect((box as HTMLInputElement).checked).toBe(false);

    fireEvent.click(box);
    expect(onAccept).toHaveBeenCalledWith(true);
  });

  it('shows the box ticked once the restore is to bring them back', () => {
    render(<RestoreErasedSince erasedSince={ERASED} accepted onAccept={vi.fn()} />);
    expect((screen.getByTestId('restore-accept-erased') as HTMLInputElement).checked).toBe(true);
  });

  it('says the restore was refused over this list, until its box is ticked', () => {
    const list = (accepted: boolean) => (
      <RestoreErasedSince
        erasedSince={ERASED}
        accepted={accepted}
        outdated={!accepted}
        refused
        onAccept={vi.fn()}
      />
    );
    const { rerender } = render(list(false));
    expect(screen.getByRole('alert').textContent).toBe(
      en.dataops.restoreConfirm.erasedSince.refused,
    );
    // The refusal says why the box is unticked: no second reason beside it.
    expect(screen.queryByTestId('restore-erased-unticked')).toBeNull();

    rerender(list(true));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
