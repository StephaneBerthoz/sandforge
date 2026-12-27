import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ForgeSentAgainForALock as SentAgainEntry } from '@sandforge/shared';
import '../../i18n';
import { ForgeSentAgainForALock, sentAgainReportLines } from './ForgeSentAgainForALock';

const POSTS: SentAgainEntry = {
  objectApiName: 'FeedItem',
  write: 'insert',
  rows: 2006,
  tries: 2,
  written: 2004,
  stillLocked: 2,
};
const LOOKUPS: SentAgainEntry = {
  objectApiName: 'Contact',
  write: 'update',
  rows: 3,
  tries: 1,
  written: 3,
  stillLocked: 0,
};

describe('<ForgeSentAgainForALock>', () => {
  it('says, per object, the records sent again for a lock and what became of them', () => {
    render(<ForgeSentAgainForALock entries={[POSTS, LOOKUPS]} />);

    const posts = screen.getByTestId('forge-results-sent-again-insert-FeedItem');
    expect(posts.textContent).toContain(
      '2,006 records the target org refused because it could not lock',
    );
    expect(posts.textContent).toContain('2,004 written. 2 still refused for the lock');
    expect(posts.closest('li')?.textContent).toMatch(/^FeedItem/);
    // The updates of rows it had written, as updates.
    expect(screen.getByTestId('forge-results-sent-again-update-Contact').textContent).toContain(
      '3 updates the target org refused',
    );
  });

  it('says nothing of a run that met no lock, or recorded before it was kept', () => {
    const { container, rerender } = render(<ForgeSentAgainForALock entries={undefined} />);
    expect(container.childElementCount).toBe(0);
    rerender(<ForgeSentAgainForALock entries={[]} />);
    expect(container.childElementCount).toBe(0);
    expect(sentAgainReportLines(undefined)).toEqual([]);
  });

  it('goes in the report the page copies, a row per object', () => {
    expect(sentAgainReportLines([POSTS, LOOKUPS])).toEqual([
      '',
      '## Sent Again for a Record Lock',
      '',
      '| Object | Write | Records | Times at most | Written | Still locked |',
      '|--------|-------|---------|---------------|---------|--------------|',
      '| FeedItem | insert | 2006 | 2 | 2004 | 2 |',
      '| Contact | update | 3 | 1 | 3 | 0 |',
    ]);
  });
});
