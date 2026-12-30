import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import { CoverageUnread } from './CoverageUnread';

afterEach(cleanup);

describe('CoverageUnread', () => {
  it('says that what a masking changes was not counted, why, and asks again', () => {
    const refetch = vi.fn();
    const failed = { error: 'No answer in 120 s.', loading: false, refetch };
    const { rerender } = render(<CoverageUnread orgName="DEV" coverage={failed} />);
    expect(screen.getByRole('alert').textContent).toContain(
      'What a masking changes in DEV was not counted, nor compared with its latest backup: No answer in 120 s.',
    );
    fireEvent.click(screen.getByTestId('coverage-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
    // Held while it is asked again, the keyboard on its button.
    rerender(<CoverageUnread orgName="DEV" coverage={{ error: null, loading: true, refetch }} />);
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('says nothing once the counts are in, nor while they are first read', () => {
    const refetch = vi.fn();
    const { container, rerender } = render(
      <CoverageUnread orgName="DEV" coverage={{ error: null, loading: true, refetch }} />,
    );
    expect(container.textContent).toBe('');
    rerender(<CoverageUnread orgName="DEV" coverage={{ error: null, loading: false, refetch }} />);
    expect(container.textContent).toBe('');
  });
});
