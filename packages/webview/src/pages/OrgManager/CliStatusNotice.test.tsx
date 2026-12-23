import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import { CliStatusNotice } from './CliStatusNotice';
import type { CliStatusNoticeProps } from './CliStatusNotice';

function show(props: Partial<CliStatusNoticeProps> = {}): { onCheck: ReturnType<typeof vi.fn> } {
  const onCheck = vi.fn();
  render(
    <CliStatusNotice
      state="missing"
      checking={false}
      stillMissing={false}
      onCheck={onCheck}
      {...props}
    />,
  );
  return { onCheck };
}

describe('CliStatusNotice', () => {
  it('says where to get a missing CLI, and checks again on a click', () => {
    const { onCheck } = show();

    expect(screen.getByTestId('org-cli-missing').textContent).toContain(
      'finds no Salesforce CLI (sf) it can run',
    );
    expect(screen.getByTestId('org-cli-install').getAttribute('href')).toContain('salesforcecli');
    // Nothing on restarting before a second check found nothing.
    expect(screen.queryByTestId('org-cli-restart')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  it('says to quit and reopen VS Code once a second check still finds nothing', () => {
    show({ stillMissing: true });

    expect(screen.getByTestId('org-cli-restart').textContent).toBe(
      'Just installed it? Quit VS Code completely and open it again: this window started before the install.',
    );
  });

  it('says a CLI out of its time is slow, with nothing to install or restart', () => {
    show({ state: 'timedOut', stillMissing: true });

    expect(screen.getByTestId('org-cli-missing').textContent).toContain('more than 30 seconds');
    expect(screen.queryByTestId('org-cli-install')).toBeNull();
    expect(screen.queryByTestId('org-cli-restart')).toBeNull();
  });

  it('keeps the button and its focus while a check runs, and starts no second one', () => {
    const { onCheck } = show({ checking: true, stillMissing: true });
    const button = screen.getByTestId('org-cli-check-again') as HTMLButtonElement;

    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(button);
    expect(onCheck).not.toHaveBeenCalled();
    expect(screen.queryByTestId('org-cli-restart')).toBeNull();
  });
});
