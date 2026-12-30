import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import '../../i18n';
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

  it.each([[undefined], [null], [[]], ['750000000000001AAA'], [[1]]])(
    'is not there for a refusal that names no job (%j)',
    (jobs) => {
      render(<UnreadJobsEnded jobs={jobs} orgName="DEV" act="read" onEnded={vi.fn()} />);
      expect(screen.queryByTestId('unread-jobs')).toBeNull();
    },
  );
});
