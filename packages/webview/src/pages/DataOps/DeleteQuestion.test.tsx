import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import { DeleteQuestion } from './DeleteQuestion';

describe('DeleteQuestion', () => {
  it('asks its question, its delete button saying what it deletes and described by the question', () => {
    render(
      <DeleteQuestion
        id="q-1"
        question="Delete the template “Support desk”? Its rules are gone from this machine."
        confirmLabel="Delete template"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        testId="delete-template"
      />,
    );

    expect(screen.getByTestId('delete-template-question').querySelector('p')?.id).toBe('q-1');
    const confirm = screen.getByTestId('delete-template-confirm');
    expect(confirm.textContent).toBe('Delete template');
    expect(confirm.getAttribute('aria-describedby')).toBe('q-1');
    expect(screen.getByTestId('delete-template-cancel').textContent).toBe('Cancel');
  });

  it('answers yes or no through the button pressed', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <DeleteQuestion
        id="q-2"
        question="Delete this backup?"
        confirmLabel="Delete"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    fireEvent.click(screen.getByTestId('delete-backup-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('delete-backup-confirm'));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith({});
  });

  it('waits for the box that says what a deletion costs a masking, which describes its button, and has none while that one writes', () => {
    const awaitedBy = { id: 'm-1', templateId: 'tpl-1', objects: ['Contact', 'Lead'], resume: {} };
    const onConfirm = vi.fn();
    const drawn = (goesOn: boolean) => (
      <DeleteQuestion
        id="q-3"
        question="Delete this backup?"
        confirmLabel="Delete"
        awaitedBy={[goesOn ? { ...awaitedBy, goesOn: true } : awaitedBy]}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    const { rerender } = render(drawn(false));
    const confirm = screen.getByTestId('delete-backup-confirm');
    expect(confirm.getAttribute('aria-describedby')).toBe('q-3 q-3-awaited');
    expect(document.getElementById('q-3-awaited')?.textContent).toContain('Contact and Lead');
    expect(confirm.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByTestId('delete-backup-accept-awaited'));
    expect(confirm.getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith({ acceptWaitingMasking: true });

    rerender(drawn(true));
    expect(screen.queryByTestId('delete-backup-accept-awaited')).toBeNull();
    expect(screen.getByTestId('delete-backup-writing').textContent).toContain('is still going on');
    fireEvent.click(screen.getByTestId('delete-backup-confirm'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
