import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { RewindPlatformRows } from './RewindPlatformRows';

const LINES = [
  { objectApiName: 'Case', outside: 'FeedItem', count: 627, parents: 627 },
  { objectApiName: 'Contact', outside: 'DuplicateRecordItem', count: 2, parents: 2 },
  { objectApiName: 'Contact', outside: 'DuplicateRecordSet', count: 1, parents: 2 },
];

const lineOf = (object: string, written: string): string | null =>
  screen.getByTestId(`checkpoint-preview-platform-rows-${object}-${written}`).textContent;

afterEach(cleanup);

describe('RewindPlatformRows', () => {
  it('says what Salesforce wrote about the records a rewind deletes, each in its own words, with nothing to accept', () => {
    render(<RewindPlatformRows lines={LINES} keeps={false} />);

    expect(lineOf('Case', 'FeedItem')).toBe(
      '627 posts Salesforce wrote as 627 Case records the rewind deletes were created or changed, that no one commented or liked',
    );
    expect(lineOf('Contact', 'DuplicateRecordItem')).toBe(
      '2 DuplicateRecordItem records Salesforce wrote about 2 Contact records the rewind deletes',
    );
    expect(lineOf('Contact', 'DuplicateRecordSet')).toContain(
      'an undo brings it back without its items',
    );
    expect(screen.getByTestId('checkpoint-preview-platform-rows')).toHaveTextContent(
      'They are deleted with the records they are about: there is nothing to accept.',
    );
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('says that what was written about a record the rewind keeps stays with it', () => {
    render(<RewindPlatformRows lines={LINES.slice(0, 1)} keeps />);

    expect(screen.getByTestId('checkpoint-preview-platform-rows')).toHaveTextContent(
      'those of a record this rewind keeps stay with it',
    );
  });

  it('shows nothing when Salesforce wrote nothing about them', () => {
    const { container } = render(<RewindPlatformRows lines={[]} keeps={false} />);

    expect(container).toBeEmptyDOMElement();
  });
});
