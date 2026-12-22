import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import { BrowserSignInWait } from './BrowserSignInWait';

describe('BrowserSignInWait', () => {
  it('takes the focus on what it says, and cancels', () => {
    const onCancel = vi.fn();
    render(<BrowserSignInWait onCancel={onCancel} />);

    const said = screen.getByRole('status');
    expect(said.textContent).toContain('up to two minutes');
    expect(document.activeElement).toBe(said);

    fireEvent.click(screen.getByTestId('org-web-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
