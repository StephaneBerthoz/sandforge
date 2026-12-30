import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TIED_PAST_BOUND } from '@sandforge/shared';
import '../../i18n';
import { TiedRecords, TiedRecordsFound } from './TiedRecords';

afterEach(cleanup);

describe('TiedRecords', () => {
  it('counts before a run what it leaves as it is, with what masks it and what is left to do', () => {
    render(
      <TiedRecords
        testId="tied"
        tied={[
          { objectApiName: 'Task', records: 1200 },
          { objectApiName: 'Case', records: 3 },
          { objectApiName: 'EmailMessage', records: 40, atLeast: true, neverChanged: true },
        ]}
      />,
    );

    const said = screen.getByTestId('tied').textContent;
    expect(said).toContain('1,200 Task, 3 Case, at least 40 EmailMessage.');
    expect(said).toContain('Recognized personal fields (automatic) masks Task, Case in one run');
    expect(said).toContain('Salesforce lets no one change an email sent or received');
    expect(said).toContain('in the Emptying tab');
    // Nothing is masked yet: there is nothing to restore first.
    expect(said).not.toContain('restore the values');
  });

  it('says once a run ended that the people it masked have another name by now', () => {
    const tied = [{ objectApiName: 'Task', records: 1200 }];
    const { rerender } = render(<TiedRecords testId="tied" kept tied={tied} />);
    const said = screen.getByTestId('tied').textContent;
    expect(said).toContain('masks Task in one run');
    expect(said).toContain('restore the values it kept first');
    expect(said).not.toContain('Salesforce lets no one change');

    // It kept none: there is nothing to restore, and no masking finds those names again.
    rerender(<TiedRecords testId="tied" kept={false} tied={tied} />);
    const lost = screen.getByTestId('tied').textContent;
    expect(lost).toContain('Task keep the names of the people this run masked');
    expect(lost).toContain('Correct them by hand, or make the copy again, anonymized.');
    expect(lost).not.toMatch(/restore|Recognized personal fields/);
  });

  it('names an object it could not count, by the bound or by the code of the refusal', () => {
    render(
      <TiedRecords
        testId="tied"
        tied={[
          { objectApiName: 'Task', records: null, unread: TIED_PAST_BOUND },
          { objectApiName: 'Case', records: null, unread: 'INVALID_TYPE' },
        ]}
      />,
    );
    const said = screen.getByTestId('tied').textContent;
    expect(said).toContain('Task not counted (the bound of requests came first)');
    expect(said).toContain('Case not counted (INVALID_TYPE)');
    // None is known to be there: no way to mask or delete them is given.
    expect(said).toContain('may hold a name or an address of the people masked');
    expect(said).not.toContain('Recognized personal fields');
  });

  it('says a count made in part with its code, never at least none, and no way out for none found', () => {
    const emails = { objectApiName: 'EmailMessage', atLeast: true, neverChanged: true } as const;
    const { rerender } = render(
      <TiedRecords testId="tied" tied={[{ ...emails, records: 0, unread: 'QUERY_TIMEOUT' }]} />,
    );
    const none = screen.getByTestId('tied').textContent;
    expect(none).toContain('EmailMessage not counted whole (QUERY_TIMEOUT)');
    expect(none).not.toContain('at least');
    expect(none).not.toContain('Salesforce lets no one change');

    rerender(
      <TiedRecords testId="tied" tied={[{ ...emails, records: 5, unread: 'QUERY_TIMEOUT' }]} />,
    );
    const some = screen.getByTestId('tied').textContent;
    expect(some).toContain('at least 5 EmailMessage (not counted whole: QUERY_TIMEOUT)');
    expect(some).toContain('Salesforce lets no one change an email sent or received');
  });

  it('says nothing when no record is tied', () => {
    const { container, rerender } = render(<TiedRecords testId="tied" tied={undefined} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<TiedRecords testId="tied" tied={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('TiedRecordsFound', () => {
  it('says object by object what still holds a value taken away, and opens the records', () => {
    const onOpen = vi.fn();
    render(
      <TiedRecordsFound
        org="DevSandbox"
        onOpen={onOpen}
        tied={[
          {
            objectApiName: 'Task',
            read: 8,
            holding: 2,
            fields: [
              { fieldApiName: 'Description', as: 'name', records: 2, ids: ['00T000000000001'] },
            ],
            toReadAgain: [
              { fieldApiName: 'Subject', as: 'words', records: 1, ids: ['00T000000000002'] },
            ],
          },
          { objectApiName: 'Case', read: 3, holding: 0, fields: [] },
          {
            objectApiName: 'EmailMessage',
            read: 200,
            holding: 0,
            fields: [],
            unread: TIED_PAST_BOUND,
            neverChanged: true,
          },
        ]}
      />,
    );

    const task = screen.getByTestId('masking-verify-tied-Task').textContent;
    expect(task).toContain(
      'Task: 8 read. Still holding a name, an address or a number the masking took away: 2.',
    );
    expect(task).toContain("Task.Description holds a person's name on 2 records");
    expect(task).toContain('Task.Subject holds words that may be the name of someone anonymized');
    fireEvent.click(screen.getAllByTestId('masking-verify-open')[0]!);
    expect(onOpen).toHaveBeenCalledWith('00T000000000001');
    expect(screen.getByTestId('masking-verify-tied-EmailMessage').textContent).toContain(
      'not read to the end (the bound of requests came first), so more may hold one',
    );
    const all = screen.getByTestId('masking-verify-tied').textContent;
    expect(all).toContain('masks Task in one run');
    // No email was found holding one: how to delete them is not said for nothing.
    expect(all).not.toContain('Salesforce lets no one change');
  });

  it('says that none is tied, and nothing of a verification that did not look', () => {
    const { container, rerender } = render(
      <TiedRecordsFound tied={[]} org="DevSandbox" onOpen={vi.fn()} />,
    );
    expect(screen.getByTestId('masking-verify-tied-none').textContent).toBe(
      'No record of another object is tied to them.',
    );
    rerender(<TiedRecordsFound tied={undefined} org="DevSandbox" onOpen={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
