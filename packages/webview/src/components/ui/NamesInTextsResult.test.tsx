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
        'and 1 company on the records tied to them. The first or last name alone of someone the ' +
        'record is not about stays, but for a last name after a title such as Mrs, and so does ' +
        'the name of someone the run does not copy and none of its records points at.',
    );
    expect(screen.queryByTestId('names-in-texts-past')).toBeNull();
    expect(screen.queryByTestId('names-in-texts-unread')).toBeNull();
    expect(screen.getByTestId('names-in-texts').textContent).not.toContain('Verify the values');
  });

  it('says that the names of users stay where the run keeps the same owners, and only there', () => {
    const { rerender } = render(<NamesInTextsResult report={{ people: 5, companies: 1 }} />);
    expect(screen.queryByTestId('names-in-texts-owners-kept')).toBeNull();

    rerender(<NamesInTextsResult report={{ people: 5, companies: 1, ownersKept: true }} />);
    expect(textOf('names-in-texts-owners-kept')).toBe(
      'The names of users stay in the texts, those the records point at included: the run keeps ' +
        'the same owners. To have them replaced, give the records to the user the run writes as.',
    );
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

  it('says those of records the run does not copy with them, of a run that read them in whole tables', () => {
    const report = { people: 1234, companies: 1, wholeTables: true as const };
    const { rerender } = render(<NamesInTextsResult report={report} />);
    expect(textOf('names-in-texts-read')).toBe(
      'Every text was also read for 1,234 people by first and last name, and 1 company on the ' +
        'records tied to them: the names the run read in the source, those of records it does ' +
        'not copy included. The first or last name alone of someone the record is not about ' +
        'stays, but for a last name after a title such as Mrs, and so does a name it did not read.',
    );

    rerender(<NamesInTextsResult report={report} simulation />);
    expect(textOf('names-in-texts-read')).toMatch(
      /^A real run would also read every text .* those of records it does not copy included\./,
    );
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
    expect(textOf('names-in-texts-past')).toContain('the source holds more');
    expect(textOf('names-in-texts-unread')).toContain('Lead (INVALID_FIELD)');
    expect(textOf('names-in-texts')).toContain('Verify the values finds the full names left');

    // A simulation left no copy to verify.
    rerender(<NamesInTextsResult report={report} simulation />);
    expect(textOf('names-in-texts-read')).toMatch(/^A real run would also read every text/);
    expect(textOf('names-in-texts')).not.toContain('Verify the values');
  });

  it('gives the access that has a hidden name looked for, and promises no verification of it', () => {
    const report = {
      people: 3,
      companies: 0,
      unread: [
        { objectApiName: 'Contact', code: 'INVALID_FIELD' },
        { objectApiName: 'Lead', code: 'INVALID_FIELD' },
      ],
    };
    const { rerender } = render(<NamesInTextsResult report={report} />);

    expect(textOf('names-in-texts-hidden')).toBe(
      'Contact, Lead: the user this run reads with does not see a field that holds these names, ' +
        'the first or the last name of a person. Give them Read access to both (field-level ' +
        'security) to have these names looked for. What this run wrote keeps its texts until a ' +
        'run writes them again.',
    );
    // A verification reads what the user sees: it finds no full name either.
    expect(textOf('names-in-texts')).not.toContain('Verify the values');

    rerender(<NamesInTextsResult report={report} simulation />);
    expect(textOf('names-in-texts-hidden')).toMatch(/to have these names looked for\.$/);

    rerender(
      <NamesInTextsResult
        report={{ ...report, unread: [{ objectApiName: 'Lead', code: 'REQUEST_LIMIT_EXCEEDED' }] }}
      />,
    );
    expect(screen.queryByTestId('names-in-texts-hidden')).toBeNull();
    expect(textOf('names-in-texts')).toContain('Verify the values');

    // A sync says why, and gives the access with the texts it did not write.
    rerender(<NamesInTextsResult report={{ ...report, textsLeft: 2 }} />);
    expect(textOf('names-in-texts-hidden')).toMatch(/the first or the last name of a person\.$/);
    expect(textOf('names-in-texts-next')).toMatch(/give the user read access to these objects/);
    rerender(<NamesInTextsResult report={{ ...report, textsLeft: 0 }} />);
    expect(textOf('names-in-texts-hidden')).toMatch(/to have these names looked for\.$/);

    // A delta run says the access to give with what its next run does.
    rerender(
      <NamesInTextsResult
        report={{ ...report, unread: [{ ...report.unread[0], next: 'changed' as const }] }}
      />,
    );
    expect(screen.queryByTestId('names-in-texts-hidden')).toBeNull();
  });
});
