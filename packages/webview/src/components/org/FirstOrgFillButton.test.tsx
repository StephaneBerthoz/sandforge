import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { FirstOrgFillButton } from './FirstOrgFillButton';
import type { CliOrgImportState, NewCliOrg } from './useNewCliOrgImport';

const SCRATCH: NewCliOrg = {
  username: 'scratch@acme.test',
  name: 'feature-x',
  presumed: 'scratch',
};

/** The button on `org`, with the import state given. */
function renderOn(org: NewCliOrg, importing: CliOrgImportState | null = null) {
  const start = vi.fn();
  render(<FirstOrgFillButton org={org} cliImport={{ importing, start }} />);
  return start;
}

describe('FirstOrgFillButton', () => {
  it('names the org and its kind, and starts its import on the click', () => {
    const start = renderOn(SCRATCH);

    const button = screen.getByRole('button', { name: /Import and fill feature-x/ });
    expect(button).toHaveTextContent('SCRATCH');
    expect(button).toHaveAttribute('title', expect.stringContaining('Nothing is written'));

    fireEvent.click(button);
    expect(start).toHaveBeenCalledWith(SCRATCH);
  });

  it('names a Developer Edition as one', () => {
    renderOn({ username: 'dev@acme.test', name: 'my-dev', presumed: 'developer' });
    expect(screen.getByTestId('sidepanel-first-org-fill')).toHaveTextContent('DEVELOPER');
  });

  it('holds the button while the import runs', () => {
    const start = renderOn(SCRATCH, {
      username: SCRATCH.username,
      name: 'feature-x',
      state: 'importing',
    });

    const button = screen.getByTestId('sidepanel-first-org-fill');
    // Held, never disabled: the Enter that pressed it keeps the keyboard there.
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveTextContent('Importing feature-x…');
    fireEvent.click(button);
    expect(start).not.toHaveBeenCalled();
  });

  it('says why the import failed, and lets the click try again', () => {
    const start = renderOn(SCRATCH, {
      username: SCRATCH.username,
      name: 'feature-x',
      state: 'failed',
      reason: 'the words of the extension',
      facts: { failure: { code: 'importTimedOut', params: { seconds: 120 } } },
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'feature-x was not imported: the Salesforce CLI did not give the org within 120 seconds.',
    );
    fireEvent.click(screen.getByTestId('sidepanel-first-org-fill'));
    expect(start).toHaveBeenCalledWith(SCRATCH);
  });
});
