import { describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';

import { ReadAsNotice } from './ReadAsNotice';

describe('ReadAsNotice', () => {
  it('says that what a user without View All Data cannot see is neither counted nor copied, naming the org', () => {
    render(<ReadAsNotice readAs={{ viewAllData: false }} org="SRC-SB" testId="read-as" />);

    expect(screen.getByTestId('read-as')).toHaveTextContent(
      'The user SandForge reads SRC-SB as has no View All Data: what that user cannot see is ' +
        'neither counted nor copied.',
    );
    expect(screen.getByRole('note')).toBe(screen.getByTestId('read-as'));
  });

  it('says the permissions were not read, and why, rather than nothing', () => {
    render(
      <ReadAsNotice readAs={{ unread: 'REQUEST_LIMIT_EXCEEDED' }} org="SRC-SB" testId="read-as" />,
    );

    expect(screen.getByTestId('read-as')).toHaveTextContent(
      'Permissions not read: whether the user SandForge reads SRC-SB as has View All Data is ' +
        'not known (REQUEST_LIMIT_EXCEEDED). Without it, what that user cannot see is neither ' +
        'counted nor copied.',
    );
  });

  it('says in the page’s language a read SandForge stopped waiting for, the English kept for the logs', async () => {
    // "no answer within 10 s" went into the French sentence as it was.
    const readAs = {
      unread: 'no answer within 10 s',
      code: 'NO_ANSWER_WITHIN',
      limit: 10,
    } as const;
    const { unmount } = render(<ReadAsNotice readAs={readAs} org="SRC-SB" testId="read-as" />);
    expect(screen.getByTestId('read-as')).toHaveTextContent('not known (no answer within 10 s).');
    unmount();
    try {
      await act(async () => {
        i18n.addResourceBundle('fr', 'translation', fr, true, true);
        await i18n.changeLanguage('fr');
      });
      render(<ReadAsNotice readAs={readAs} org="SRC-SB" testId="read-as" />);
      expect(screen.getByTestId('read-as')).toHaveTextContent(
        fr.readAs.unread
          .replace('{{org}}', 'SRC-SB')
          .replace('{{reason}}', fr.readAs.noAnswerWithin.replace('{{limit}}', '10')),
      );
      expect(screen.getByTestId('read-as').textContent).not.toContain('no answer within');
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('says nothing of a user who sees every record, or of a read nobody made', () => {
    const { container, rerender } = render(
      <ReadAsNotice readAs={{ viewAllData: true }} org="SRC-SB" testId="read-as" />,
    );
    expect(container).toBeEmptyDOMElement();

    rerender(<ReadAsNotice org="SRC-SB" testId="read-as" />);
    expect(container).toBeEmptyDOMElement();
  });
});
