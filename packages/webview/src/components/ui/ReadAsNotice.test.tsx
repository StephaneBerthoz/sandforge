import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';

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

  it('says nothing of a user who sees every record, or of a read nobody made', () => {
    const { container, rerender } = render(
      <ReadAsNotice readAs={{ viewAllData: true }} org="SRC-SB" testId="read-as" />,
    );
    expect(container).toBeEmptyDOMElement();

    rerender(<ReadAsNotice org="SRC-SB" testId="read-as" />);
    expect(container).toBeEmptyDOMElement();
  });
});
