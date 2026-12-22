import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import { BrowserInstead } from './BrowserInstead';

describe('BrowserInstead', () => {
  it('says which orgs refuse a password, and offers the way in that works', () => {
    const onBrowser = vi.fn();
    render(<BrowserInstead onBrowser={onBrowser} disabled={false} />);

    expect(screen.getByTestId('org-browser-instead').textContent).toContain(
      'New sandboxes, scratch orgs and Developer Editions refuse this login by default.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Log in with your browser' }));
    expect(onBrowser).toHaveBeenCalledTimes(1);
  });
});
