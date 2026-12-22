import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import { BrowserLoginChoice, LOGIN_PRODUCTION, LOGIN_SANDBOX } from './BrowserLoginChoice';
import type { BrowserLoginChoiceProps } from './BrowserLoginChoice';

function show(props: Partial<BrowserLoginChoiceProps> = {}): BrowserLoginChoiceProps {
  const all: BrowserLoginChoiceProps = {
    alias: '',
    onAlias: vi.fn(),
    onStart: vi.fn(),
    onCustom: vi.fn(),
    onCancel: vi.fn(),
    disabled: false,
    lastStarted: null,
    startRef: createRef<HTMLButtonElement>(),
    ...props,
  };
  render(<BrowserLoginChoice {...all} />);
  return all;
}

describe('BrowserLoginChoice', () => {
  it('opens the login page of the kind of org clicked, and picks none before', () => {
    const { onStart } = show();
    const group = screen.getByRole('group', { name: 'Which org do you log in to?' });
    expect(group.querySelectorAll('button')).toHaveLength(2);
    expect(onStart).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('org-web-sandbox'));
    fireEvent.click(screen.getByTestId('org-web-developer'));
    expect(vi.mocked(onStart).mock.calls).toEqual([[LOGIN_SANDBOX], [LOGIN_PRODUCTION]]);
  });

  it('leaves the custom login page a click away', () => {
    const { onCustom } = show();
    fireEvent.click(screen.getByTestId('org-web-custom'));
    expect(onCustom).toHaveBeenCalledTimes(1);
  });

  it('gives the page the button the last sign-in started from', () => {
    const startRef = createRef<HTMLButtonElement>();
    show({ startRef, lastStarted: LOGIN_PRODUCTION });
    expect(startRef.current).toBe(screen.getByTestId('org-web-developer'));
  });
});
