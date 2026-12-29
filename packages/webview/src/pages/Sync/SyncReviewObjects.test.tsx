import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import '../../i18n';
import { SyncReviewObjects } from './SyncReviewObjects';
import type { ObjectSetEntry } from './ObjectSetEditor';

const entry = (
  objectApiName: string,
  operation: ObjectSetEntry['operation'],
  externalIdField = '',
): ObjectSetEntry => ({ objectApiName, operation, externalIdField, batchSize: 200, where: '' });

/** Added in the list's alphabetical order: Account, Case, Contact. */
const ENTRIES = [
  entry('Account', 'upsert', 'Ext_Id__c'),
  entry('Case', 'insert'),
  entry('Contact', 'insert'),
];

describe('SyncReviewObjects', () => {
  it('says an object matched on fields is read in the target by them, and that they go as read', () => {
    render(
      <SyncReviewObjects
        entries={[
          { ...entry('Product2', 'upsert'), keyMode: 'fields', matchKey: 'ProductCode' },
          { ...entry('Asset', 'update'), keyMode: 'fields', matchKey: 'SerialNumber, Name' },
        ]}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved={false}
      />,
    );

    const said = screen.getByTestId('sync-review-objects').textContent ?? '';
    expect(said).toContain(
      'Upsert, matched on ProductCode: the run reads the target by them before it writes; a ' +
        'record found is updated, one not found is created.',
    );
    expect(said).toContain('Update, matched on SerialNumber, Name:');
    expect(said).toContain('one not found is refused');
    expect(screen.getByTestId('sync-review-matched-as-read').textContent).toContain(
      'a personal field among them, or the name of a person one holds, is copied as read',
    );
  });

  it('says it of the External ID of an upsert too, which an update or an insert does not match on', () => {
    const review = (...entries: ObjectSetEntry[]) =>
      render(
        <SyncReviewObjects
          entries={entries}
          order={null}
          orderLoading={false}
          orderUnread={false}
          saved
        />,
      );
    const { unmount } = review(entry('Opportunity', 'upsert', 'Name'));
    expect(screen.getByTestId('sync-review-matched-as-read')).toBeTruthy();
    unmount();

    review(
      entry('Account', 'upsert', 'Id'),
      entry('Case', 'update', 'Subject'),
      entry('Contact', 'insert', 'LastName'),
      entry('Lead', 'upsert'),
    );
    expect(screen.queryByTestId('sync-review-matched-as-read')).toBeNull();
  });

  it('says, apart from the list, each object the run matches in the target and never writes', () => {
    render(
      <SyncReviewObjects
        entries={ENTRIES}
        matchedOnly={[{ objectApiName: 'Pricebook2', matchKey: ['Name', 'Code__c'] }]}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved
      />,
    );

    expect(screen.getAllByRole('listitem')).toHaveLength(ENTRIES.length);
    expect(screen.getByTestId('sync-review-matched-only-Pricebook2').textContent).toBe(
      'Pricebook2 — Matched on Name, Code__c, never written: the lookups of the objects above ' +
        'name the record the target holds.',
    );
  });

  it('says of an object read for its related records that the others are not', () => {
    render(
      <SyncReviewObjects
        entries={[entry('Account', 'insert'), { ...entry('Contact', 'insert'), relatedOnly: true }]}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved
      />,
    );

    const words = 'Only the records related to those of the other objects are read.';
    expect(screen.getByTestId('sync-review-object-Contact').textContent).toContain(words);
    expect(screen.getByTestId('sync-review-object-Account').textContent).not.toContain(words);
  });

  it('says nothing of the fields matched on where no object is matched on any', () => {
    render(
      <SyncReviewObjects
        entries={ENTRIES.slice(1)}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved={false}
      />,
    );

    expect(screen.queryByTestId('sync-review-matched-as-read')).toBeNull();
  });

  it('says the bound each object is read to, and what lifts it or copies a part that fits', () => {
    // A production source was read 500 records at most, of no particular
    // kind, and nothing before the run said so.
    render(
      <SyncReviewObjects
        entries={ENTRIES}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved={false}
        readCap={1_000}
      />,
    );

    expect(screen.getByTestId('sync-review-read-cap').textContent).toBe(
      'Each object is read from the source up to 1,000 records, as sandforge.sync.maxRecordsPerObject sets it (50,000 at most): one holding more is copied in part, and the run says so. To copy part of a larger org that fits the target, use Forge with Depth ALL and Records per object set to A sample that fits the target.',
    );
  });

  it('warns, object by object, of what a filter reads that its runs do not follow', () => {
    render(
      <SyncReviewObjects
        entries={ENTRIES}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved={false}
        filters={[{ objectApiName: 'Contact', reads: ['Account.Type', 'LAST_N_DAYS:30'] }]}
      />,
    );

    const said = screen.getByTestId('sync-review-filter-Contact').textContent ?? '';
    expect(said).toContain('Account.Type, LAST_N_DAYS:30');
    expect(said).toContain('Run full next time');
    expect(screen.queryByTestId('sync-review-filter-Case')).toBeNull();
  });

  it('says no bound before the extension has said it', () => {
    render(
      <SyncReviewObjects
        entries={ENTRIES}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved={false}
      />,
    );

    expect(screen.queryByTestId('sync-review-read-cap')).toBeNull();
  });

  it('lists the objects in the order the run writes them, with why one moved', () => {
    render(
      <SyncReviewObjects
        entries={ENTRIES}
        order={{
          objects: ['Account', 'Contact', 'Case'],
          moved: [{ objectApiName: 'Case', after: 'Contact', field: 'ContactId' }],
          cycles: [],
        }}
        orderLoading={false}
        orderUnread={false}
        saved={false}
      />,
    );

    const items = within(screen.getByTestId('sync-review-objects')).getAllByRole('listitem');
    expect(items.map((li) => li.getAttribute('data-testid'))).toEqual([
      'sync-review-object-Account',
      'sync-review-object-Contact',
      'sync-review-object-Case',
    ]);
    expect(items[0].textContent).toBe(
      'Account — Upsert on Ext_Id__c: a record found by it is updated, any other is created.',
    );
    expect(items[2].textContent).toBe(
      'Case — Insert: each record read is created in the target.Written after Contact, which its ContactId names.',
    );
  });

  it('warns, object by object, of the encrypted fields the source user reads masked, which the run leaves out', () => {
    // Review said nothing of them, and the run copied the masks.
    const { rerender } = render(
      <SyncReviewObjects
        entries={ENTRIES}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved={false}
        encrypted={[{ objectApiName: 'Contact', fields: ['Tax_Id__c', 'Passport__c'] }]}
      />,
    );

    expect(screen.getByTestId('sync-review-encrypted-Contact').textContent).toBe(
      'Contact: Tax_Id__c, Passport__c, encrypted, are masked for the user SandForge reads the ' +
        'source org as, who lacks View Encrypted Data. The run leaves them out of every record ' +
        'rather than copy the masks; grant that permission to copy their values.',
    );

    rerender(
      <SyncReviewObjects
        entries={ENTRIES}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved={false}
        encrypted={[
          { objectApiName: 'Contact', fields: ['Tax_Id__c'], encryptedUnread: 'ECONNRESET' },
        ]}
      />,
    );
    expect(screen.getByTestId('sync-review-encrypted-Contact').textContent).toBe(
      'Contact: Tax_Id__c are encrypted, and whether the user SandForge reads the source org as ' +
        'has View Encrypted Data could not be read (ECONNRESET). The run leaves them out of ' +
        'every record, as they may be masks; open Review again once the org answers.',
    );

    rerender(
      <SyncReviewObjects
        entries={ENTRIES}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved={false}
      />,
    );
    expect(screen.queryByTestId('sync-review-encrypted-Contact')).toBeNull();
  });

  it('says what an update and a delete do to the records that hold the source ids', () => {
    render(
      <SyncReviewObjects
        entries={[entry('Account', 'update'), entry('Lead', 'delete')]}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved={false}
      />,
    );

    expect(screen.getByTestId('sync-review-object-Account').textContent).toContain(
      "Update by Id: the target record holding the source record's Id is overwritten.",
    );
    expect(screen.getByTestId('sync-review-object-Lead').textContent).toContain(
      "Delete by Id: the target record holding the source record's Id is deleted.",
    );
    // What the update overwrites is kept first, and a removal of the run puts it back.
    expect(screen.getByTestId('sync-review-overwrites').textContent).toBe(
      'What an update or an upsert writes over is read from the target org first and kept on ' +
        'this machine: removing the run puts back the values the records held.',
    );
  });

  it('says nothing of what is written over for a run that only inserts', () => {
    render(
      <SyncReviewObjects
        entries={[entry('Case', 'insert')]}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved={false}
      />,
    );

    expect(screen.queryByTestId('sync-review-overwrites')).toBeNull();
  });

  it('says that an unsaved configuration inserts every record again on each run, and a saved one does not', () => {
    const { rerender } = render(
      <SyncReviewObjects
        entries={ENTRIES}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved={false}
      />,
    );
    expect(screen.getByTestId('sync-review-inserts').textContent).toBe(
      'Not saved: each run inserts every record it reads again. Save the configuration, and its runs leave what an earlier run copied as it is.',
    );

    rerender(
      <SyncReviewObjects
        entries={ENTRIES}
        order={null}
        orderLoading={false}
        orderUnread={false}
        saved
      />,
    );
    expect(screen.getByTestId('sync-review-inserts').textContent).toBe(
      'Saved: each run of this configuration leaves as they are the records an earlier run copied, and inserts the others.',
    );
  });

  it('names the objects whose lookups name each other, and says when the order is being read or could not be', () => {
    const { rerender } = render(
      <SyncReviewObjects
        entries={ENTRIES}
        order={{
          objects: ['Contact', 'Account', 'Case'],
          moved: [],
          cycles: [['Contact', 'Account']],
        }}
        orderLoading={false}
        orderUnread={false}
        saved
      />,
    );
    expect(screen.getByTestId('sync-review-cycle').textContent).toBe(
      'Contact and Account name each other: they are written in this order, first without the ' +
        'lookups at the one written later, which are set once it is written.',
    );

    rerender(
      <SyncReviewObjects entries={ENTRIES} order={null} orderLoading orderUnread={false} saved />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      'Reading the lookups of each object in the target org…',
    );

    rerender(
      <SyncReviewObjects entries={ENTRIES} order={null} orderLoading={false} orderUnread saved />,
    );
    expect(screen.getByTestId('sync-review-order-unread')).toBeDefined();
  });
});
