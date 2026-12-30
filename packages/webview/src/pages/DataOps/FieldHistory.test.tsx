import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { MaskingHistoryObject } from '@sandforge/shared';
import '../../i18n';
import { FieldHistoryNotice, FieldHistoryResult } from './FieldHistory';

const contact: MaskingHistoryObject = {
  objectApiName: 'Contact',
  historyObject: 'ContactHistory',
  trackedFields: ['Email', 'Phone'],
  rows: 12,
  deletable: true,
};

describe('FieldHistoryNotice', () => {
  it('says the fields the history tracks, the lines that hold their values, and what a run adds', () => {
    render(<FieldHistoryNotice history={[contact]} testId="h" />);
    expect(screen.getByTestId('h-Contact').textContent).toBe(
      'Contact: its field history (ContactHistory) keeps Email, Phone. Each record masked adds ' +
        'a line per field it changes, the original value with it. 12 lines already hold their ' +
        'values for these records.',
    );
  });

  it('says at least past the records counted, and what the org would not tell', () => {
    render(
      <FieldHistoryNotice
        history={[{ ...contact, trackedFields: [], rows: 1, atLeast: true, unread: 'View Setup' }]}
        testId="h"
      />,
    );
    const line = screen.getByTestId('h-Contact').textContent ?? '';
    expect(line).toContain('which fields its history (ContactHistory) keeps was not read');
    expect(line).toContain('At least 1 line already holds');
    expect(line).toContain('The org said: View Setup');
  });

  it('says once which part was not read, where the extension said it over the org', () => {
    const unreadIs = (unread: string): string => {
      const { unmount } = render(
        <FieldHistoryNotice
          history={[{ ...contact, trackedFields: [], unread }]}
          testId={`h-${unread.length}`}
        />,
      );
      const said = screen.getByTestId(`h-${unread.length}-Contact`).textContent ?? '';
      unmount();
      return said;
    };
    const tracked = unreadIs('which fields its history tracks was not read: View Setup');
    expect(tracked).toContain('The org said: View Setup');
    expect(tracked).not.toContain('tracks');
    expect(unreadIs('ContactHistory was not read: INVALID_TYPE')).toContain(
      'ContactHistory could not be read: INVALID_TYPE',
    );
    expect(unreadIs('its lines were not counted: QUERY_TIMEOUT')).toContain(
      'Its lines could not be counted: There is too much for Salesforce to read at once (QUERY_TIMEOUT).',
    );
  });

  it('offers the box that deletes the lines, unticked, where every one can be deleted', () => {
    const onPurgeChange = vi.fn();
    render(<FieldHistoryNotice history={[contact]} onPurgeChange={onPurgeChange} testId="h" />);
    const box = screen.getByTestId('h-purge') as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByLabelText(/Then delete the field history of what this run masks/)).toBe(box);
    fireEvent.click(box);
    expect(onPurgeChange).toHaveBeenCalledWith({ history: true, commentedPosts: false });
    expect(screen.queryByTestId('h-not-deletable')).toBeNull();
  });

  it('offers no box where a line cannot be deleted, and names the two gestures in Setup', () => {
    render(
      <FieldHistoryNotice
        history={[
          contact,
          { ...contact, objectApiName: 'Lead', historyObject: 'LeadHistory', deletable: false },
        ]}
        onPurgeChange={vi.fn()}
        testId="h"
      />,
    );
    expect(screen.queryByTestId('h-purge')).toBeNull();
    const gestures = screen.getByTestId('h-not-deletable').textContent ?? '';
    expect(gestures).toContain('Enable Delete from Field History');
    expect(gestures).toContain('Delete From Field History');
  });

  it('says a long text tracked without its value, and asks no delete nor gesture for it', () => {
    // As Case tracks Description: the org writes its line with no old value nor new.
    render(
      <FieldHistoryNotice
        history={[
          {
            objectApiName: 'Case',
            historyObject: 'CaseHistory',
            trackedFields: [],
            withoutValue: ['Description'],
            rows: 0,
            deletable: false,
          },
        ]}
        onPurgeChange={vi.fn()}
        testId="h"
      />,
    );
    expect(screen.getByTestId('h-Case').textContent).toContain(
      'Case: its field history (CaseHistory) has Description tracked without its value',
    );
    expect(screen.queryByTestId('h-purge')).toBeNull();
    expect(screen.queryByTestId('h-not-deletable')).toBeNull();
  });

  it('says it beside the fields tracked with their value, whose delete the box still offers', () => {
    render(
      <FieldHistoryNotice
        history={[{ ...contact, withoutValue: ['Description'] }]}
        onPurgeChange={vi.fn()}
        testId="h"
      />,
    );
    expect(screen.getByTestId('h-Contact').textContent).toContain(
      'Description: tracked without its value. Those lines hold none',
    );
    expect(screen.getByTestId('h-purge')).toBeDefined();
  });

  it('names the erasure in its box', () => {
    render(
      <FieldHistoryNotice history={[contact]} onPurgeChange={vi.fn()} act="erasure" testId="h" />,
    );
    expect(screen.getByText(/what this erasure overwrites/)).toBeDefined();
  });

  it('shows nothing where no object keeps history of what is written', () => {
    const { container } = render(<FieldHistoryNotice history={[]} testId="h" />);
    expect(container.textContent).toBe('');
  });
});

describe('FieldHistoryNotice, of the feed', () => {
  const feed: MaskingHistoryObject = {
    objectApiName: 'Contact',
    historyObject: 'ContactFeed',
    feed: true,
    trackedFields: ['LastName'],
    rows: 4,
    deletable: true,
  };
  const HISTORY = { history: true, commentedPosts: false };

  it('says the posts beside the lines, and one box deletes both, its hint saying what stays', () => {
    render(
      <FieldHistoryNotice
        history={[contact, feed]}
        onPurgeChange={vi.fn()}
        act="masking"
        testId="h"
      />,
    );
    expect(screen.getByTestId('h-Contact').textContent).toContain('ContactHistory');
    expect(screen.getByTestId('h-Contact-feed').textContent).toBe(
      'Contact: Salesforce made posts in its feed (ContactFeed) as LastName changed, each with ' +
        'the value before and the one after. 4 posts already hold their values for these ' +
        'records. Salesforce is asked to make no post of what is written. It makes one all the ' +
        'same of a followed text of 255 characters or fewer that is redacted, of a value that ' +
        'holds a control character, and of every record where the org refuses its SOAP API to ' +
        'this user.',
    );
    const box = screen.getByLabelText(/what this run masks, and the posts of its feed/);
    expect(box).toBe(screen.getByTestId('h-purge'));
    expect(document.getElementById(box.getAttribute('aria-describedby')!)?.textContent).toContain(
      'A post a person wrote stays, with its comments and its files.',
    );
  });

  it('says nothing of a feed that holds no value, and leaves the box as it was', () => {
    render(
      <FieldHistoryNotice
        history={[contact, { ...feed, rows: 0, trackedFields: [], deletable: false }]}
        onPurgeChange={vi.fn()}
        testId="h"
      />,
    );
    expect(screen.queryByTestId('h-Contact-feed')).toBeNull();
    expect(screen.getByLabelText(/^Then delete the field history of what this run masks \(/)).toBe(
      screen.getByTestId('h-purge'),
    );
    const { container } = render(
      <FieldHistoryNotice history={[{ ...feed, rows: 0 }]} testId="none" />,
    );
    expect(container.textContent).toBe('');
  });

  it('asks apart for the posts people commented on, once the first box is ticked, and drops it with the first', () => {
    const onPurgeChange = vi.fn();
    const talked = [contact, { ...feed, commented: 1 }];
    const { rerender } = render(
      <FieldHistoryNotice history={talked} onPurgeChange={onPurgeChange} testId="h" />,
    );
    expect(screen.getByTestId('h-Contact-feed').textContent).toContain(
      '1 of them has comments of people.',
    );
    expect(screen.queryByTestId('h-purge-commented')).toBeNull();
    rerender(
      <FieldHistoryNotice
        history={talked}
        purge={HISTORY}
        onPurgeChange={onPurgeChange}
        testId="h"
      />,
    );
    const second = screen.getByLabelText(/posts people commented on as well/) as HTMLInputElement;
    expect(second.checked).toBe(false);
    fireEvent.click(second);
    expect(onPurgeChange).toHaveBeenLastCalledWith({ history: true, commentedPosts: true });
    rerender(
      <FieldHistoryNotice
        history={talked}
        purge={{ history: true, commentedPosts: true }}
        onPurgeChange={onPurgeChange}
        testId="h"
      />,
    );
    fireEvent.click(screen.getByTestId('h-purge'));
    expect(onPurgeChange).toHaveBeenLastCalledWith({ history: false, commentedPosts: false });
  });

  it('names the access and the permission it takes where the user may not delete a post, and offers no box', () => {
    render(
      <FieldHistoryNotice
        history={[contact, { ...feed, deletable: false }]}
        onPurgeChange={vi.fn()}
        testId="h"
      />,
    );
    expect(screen.queryByTestId('h-purge')).toBeNull();
    expect(screen.queryByTestId('h-not-deletable')).toBeNull();
    expect(screen.getByTestId('h-feed-not-deletable').textContent).toContain('Moderate Chatter');
  });
});

describe('FieldHistoryResult', () => {
  it('says the lines deleted, refused and left, and the records a stop came before', () => {
    render(
      <FieldHistoryResult
        run={{
          purge: true,
          objects: [
            {
              objectApiName: 'Contact',
              historyObject: 'ContactHistory',
              trackedFields: ['Email'],
              deleted: 9,
              refused: 1,
              left: 1,
              notReached: 2,
            },
          ],
        }}
        testId="r"
      />,
    );
    const line = screen.getByTestId('r-Contact').textContent ?? '';
    expect(line).toContain(
      'ContactHistory: 9 deleted, 1 refused by the org, 1 left holding a value',
    );
    expect(line).toContain('The history of 2 masked records was not reached');
  });

  it('says not known, never none left, of the records whose lines the org would not read', () => {
    const lines = {
      objectApiName: 'Contact',
      historyObject: 'ContactHistory',
      trackedFields: ['Email'],
      ...{ deleted: 0, refused: 0, notRead: 200, unread: 'QUERY_TIMEOUT' },
    };
    render(<FieldHistoryResult run={{ purge: true, objects: [lines] }} testId="r" />);
    const said = screen.getByTestId('r-Contact').textContent ?? '';
    expect(said).toContain('ContactHistory: 0 deleted, 0 refused by the org');
    expect(said).not.toContain('left holding a value');
    expect(said).toContain('Whether the history of 200 records still holds a value is not known');
    expect(said).toContain('QUERY_TIMEOUT');
  });

  it('says the run stopped before it counted the posts of a feed, and never that the org would not read it', () => {
    const feed = {
      objectApiName: 'Lead',
      historyObject: 'LeadFeed',
      feed: true as const,
      trackedFields: ['LastName'],
      notRead: 400,
    };
    const { rerender } = render(
      <FieldHistoryResult
        run={{ purge: false, objects: [{ ...feed, stopped: true }] }}
        testId="r"
      />,
    );
    const said = () => screen.getByTestId('r-Lead-feed').textContent ?? '';
    expect(said()).toContain(
      'Whether the feed of 400 records still holds a value is not known: the run stopped before ' +
        'it counted their posts.',
    );
    expect(said()).not.toContain('would not read');

    rerender(
      <FieldHistoryResult
        run={{ purge: false, objects: [{ ...feed, unread: 'QUERY_TIMEOUT' }] }}
        testId="r"
      />,
    );
    expect(said()).toContain('the org would not read it.');
    expect(said()).not.toContain('stopped before');
  });

  it('shows nothing for a run that deleted no history', () => {
    const { container } = render(
      <FieldHistoryResult run={{ purge: false, objects: [] }} testId="r" />,
    );
    expect(container.textContent).toBe('');
  });
});
