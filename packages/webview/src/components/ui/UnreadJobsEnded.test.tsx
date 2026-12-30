import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import '../../i18n';
import { nextScreenTakesTheKeyboard, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { UnreadJobsEnded } from './UnreadJobsEnded';

const JOBS = ['750000000000001AAA', '750000000000002AAA'];

describe('UnreadJobsEnded', () => {
  it('says where to look the jobs up, and hands them back once they are said to have ended', () => {
    const onEnded = vi.fn();
    render(<UnreadJobsEnded jobs={JOBS} orgName="DEV" act="restore" onEnded={onEnded} />);

    const said = screen.getByTestId('unread-jobs').textContent;
    for (const word of [...JOBS, 'DEV', 'Bulk Data Load Jobs']) expect(said).toContain(word);
    expect(onEnded).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /ended.*restore/i }));
    expect(onEnded).toHaveBeenCalledWith(JOBS);
  });

  it('hands the keyboard of its button, which goes as the act starts, to the line that says it is under way', () => {
    const { unmount } = render(
      <UnreadJobsEnded jobs={JOBS} orgName="DEV" act="restore" onEnded={vi.fn()} />,
    );
    pressFromTheKeyboard(screen.getByTestId('unread-jobs-ended'));
    unmount();
    expect(nextScreenTakesTheKeyboard()).toBe(true);
  });

  it('says before the button what its page says of what the job wrote', () => {
    const { rerender } = render(
      <UnreadJobsEnded jobs={JOBS} orgName="DEV" act="removal" onEnded={vi.fn()} />,
    );
    expect(screen.queryByTestId('unread-jobs-left')).toBeNull();

    rerender(
      <UnreadJobsEnded
        jobs={JOBS}
        orgName="DEV"
        act="removal"
        left="It stays in DEV."
        onEnded={vi.fn()}
      />,
    );
    const left = screen.getByTestId('unread-jobs-left');
    expect(left.textContent).toBe('It stays in DEV.');
    expect(
      left.compareDocumentPosition(screen.getByTestId('unread-jobs-ended')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([[undefined], [null], [[]], ['750000000000001AAA'], [[1]]])(
    'is not there for a refusal that names no job (%j)',
    (jobs) => {
      render(<UnreadJobsEnded jobs={jobs} orgName="DEV" act="read" onEnded={vi.fn()} />);
      expect(screen.queryByTestId('unread-jobs')).toBeNull();
    },
  );
});
