import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { NamesInTextsResult } from './NamesInTextsResult';

const textOf = (testId: string): string | null => screen.getByTestId(testId).textContent;

describe('NamesInTextsResult', () => {
  it('says how many names the texts were read for, and what stays', () => {
    render(<NamesInTextsResult report={{ people: 1234, companies: 1 }} />);

    expect(screen.getByRole('heading', { name: 'Names in the texts' })).toBeDefined();
    expect(textOf('names-in-texts-read')).toBe(
      'Every text was also read for the names of the run: 1,234 people by first and last name, ' +
        'and 1 company on the records tied to them. A last name alone stays, and so ' +
        'do the first name alone of someone the record is not about and the name of someone the ' +
        'run does not copy.',
    );
    expect(screen.queryByTestId('names-in-texts-past')).toBeNull();
    expect(screen.queryByTestId('names-in-texts-unread')).toBeNull();
    expect(screen.getByTestId('names-in-texts').textContent).not.toContain('Verify the values');
  });

  it('says how many names were looked for in the texts about their own message alone', () => {
    const { rerender } = render(<NamesInTextsResult report={{ people: 5, companies: 1 }} />);
    expect(screen.queryByTestId('names-in-texts-senders-apart')).toBeNull();

    rerender(<NamesInTextsResult report={{ people: 5, companies: 1, sendersApart: 1 }} />);
    expect(textOf('names-in-texts-senders-apart')).toBe(
      "1 name given on a web form or by an email's sender, with an address that does not say it is " +
        'theirs, is looked for in the texts about that message alone: a text about something else ' +
        'may still say it.',
    );
    rerender(<NamesInTextsResult report={{ people: 5000, companies: 1, sendersApart: 1200 }} />);
    expect(textOf('names-in-texts-senders-apart')).toMatch(/^1,200 names given on a web form/);
  });

  it('says the names past those it keeps and those the org refused, and what finds one left', () => {
    const report = {
      people: 200_000,
      companies: 3,
      past: { most: 200_000, people: true as const },
      unread: [{ objectApiName: 'Lead', code: 'INVALID_FIELD' }],
    };
    const { rerender } = render(<NamesInTextsResult report={report} />);

    expect(textOf('names-in-texts-past')).toContain('200,000 people');
    expect(textOf('names-in-texts-unread')).toContain('Lead (INVALID_FIELD)');
    expect(textOf('names-in-texts')).toContain('Verify the values finds the full names left');

    // A simulation left no copy to verify.
    rerender(<NamesInTextsResult report={report} simulation />);
    expect(textOf('names-in-texts-read')).toMatch(/^A real run would also read every text/);
    expect(textOf('names-in-texts')).not.toContain('Verify the values');
  });
});
