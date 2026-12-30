import { describe, expect, it } from 'vitest';
import {
  backInDraft,
  backWithParentUnread,
  directRelationsStay,
  draftsUnread,
  everyRecordKept,
  jobsStillRunning,
  journalNotWritten,
  madeSinceUnread,
  notReadAgain,
  nothingLeft,
  passUnread,
  refusedAgain,
  saidOfDrafts,
  statusesGivenBack,
  statusesToGiveBack,
} from './emptyNotices.js';

const ORDER = '801000000000001AAA';
const OTHER = '801000000000002AAA';
const drafted = [
  { objectApiName: 'Order', id: ORDER, status: 'Activated', draft: 'Draft' },
  { objectApiName: 'Order', id: OTHER, status: 'In Review', draft: 'Draft' },
  { objectApiName: 'Contract', id: '800000000000001AAA', status: 'Activated', draft: 'Draft' },
];

describe('what an emptying says beside its counts', () => {
  it('gives each its code, what it holds for the page, and the sentence of the command line', () => {
    expect(
      [
        nothingLeft(),
        everyRecordKept(),
        directRelationsStay(),
        jobsStillRunning(2),
        madeSinceUnread('Case', 'QUERY_TIMEOUT'),
        journalNotWritten('ENOSPC'),
        passUnread('Contact', 'TotalRequests Limit exceeded.'),
        refusedAgain(1200),
        statusesToGiveBack('Order', 1200),
        statusesGivenBack('Order', 1),
        draftsUnread('Order', 'QUERY_TIMEOUT'),
        notReadAgain('Contact', 'notInBin', 20_000),
        backWithParentUnread('Contact', 'notInBin', 'QUERY_TIMEOUT'),
      ].map(({ code, params, message }) => [code, params, message.slice(0, 60)]),
    ).toEqual([
      [
        'EMPTY_NOTHING_LEFT',
        undefined,
        'The org holds nothing the simulation would delete any more: ',
      ],
      ['EMPTY_ALL_KEPT', undefined, 'Nothing was sent: the org would refuse the delete of every r'],
      [
        'EMPTY_DIRECT_RELATIONS_STAY',
        undefined,
        'Nothing was sent: Salesforce deletes a direct relation of a ',
      ],
      [
        'EMPTY_JOBS_RUNNING',
        { count: 2, formatted: 2 },
        '2 Bulk API job(s) the org was still running after ten minute',
      ],
      [
        'EMPTY_SINCE_UNREAD',
        { object: 'Case', reason: 'QUERY_TIMEOUT' },
        'Whether Case records were made after the simulation could no',
      ],
      [
        'EMPTY_JOURNAL_UNWRITTEN',
        { reason: 'ENOSPC' },
        'The journal of this emptying could not be written (ENOSPC): ',
      ],
      [
        'EMPTY_PASS_UNREAD',
        { object: 'Contact', reason: 'TotalRequests Limit exceeded.' },
        'The emptying stopped as it came to Contact, whose records th',
      ],
      [
        'EMPTY_REFUSED_AGAIN',
        { count: 1200, formatted: 1200 },
        'The org refused again the 1,200 record(s) this emptying had ',
      ],
      [
        'UNDO_STATUSES_TO_GIVE_BACK',
        { object: 'Order', count: 1200, formatted: 1200 },
        'Order: 1,200 record(s) set back to Draft for the delete get ',
      ],
      [
        'UNDO_STATUSES_GIVEN_BACK',
        { object: 'Order', count: 1, formatted: 1 },
        'Order: 1 record(s) set back to Draft for the delete have the',
      ],
      [
        'UNDO_DRAFTS_UNREAD',
        { object: 'Order', reason: 'QUERY_TIMEOUT' },
        'Order: whether the records brought back are in Draft could n',
      ],
      [
        'UNDO_NOT_READ_AGAIN',
        { object: 'Contact', max: 20_000 },
        'Contact: past 20,000 records the org answered were not in th',
      ],
      [
        'UNDO_PARENTS_UNREAD',
        { object: 'Contact', reason: 'QUERY_TIMEOUT' },
        'Whether the Contact records the org answered were not in the',
      ],
    ]);
  });

  it('says of records never restored on their own, by codes of their own, that no parent was seen to return them', () => {
    const object = 'AccountContactRelation';
    expect(notReadAgain(object, 'refused', 50_000)).toEqual({
      code: 'UNDO_NEVER_ALONE_NOT_READ_AGAIN',
      params: { object, max: 50_000 },
      message:
        'AccountContactRelation: past 50,000 records the org answered are never restored on ' +
        'their own, whether a parent brought back later returned them was not read: they are ' +
        'counted as not back.',
    });
    expect(backWithParentUnread(object, 'refused', 'QUERY_TIMEOUT')).toEqual({
      code: 'UNDO_NEVER_ALONE_PARENTS_UNREAD',
      params: { object, reason: 'QUERY_TIMEOUT' },
      message:
        'Whether the AccountContactRelation records the org answered are never restored on ' +
        'their own came back with their parent could not be read (QUERY_TIMEOUT): they are ' +
        'counted as not back.',
    });
  });

  it('names the record a status is said of, and each of the object when it is said of all', () => {
    const reason = 'Status set to Draft for the delete, then back to Activated.';
    expect(saidOfDrafts('Order', reason, drafted[0], drafted)).toEqual({
      code: 'EMPTY_RECORD_SAID',
      params: { object: 'Order', record: ORDER, reason },
      message: `Order ${ORDER}: ${reason}`,
    });
    const unread = 'Status set to Draft for the delete, and not read back to be restored: reset';
    const records = `${ORDER} (Activated), ${OTHER} (In Review)`;
    expect(saidOfDrafts('Order', unread, undefined, drafted)).toEqual({
      code: 'EMPTY_DRAFTS_SAID',
      params: { object: 'Order', records, reason: unread },
      message: `Order: ${unread}. Set to Draft, with the status each had: ${records}.`,
    });
    // With none to name, it says no list of them.
    expect(saidOfDrafts('Order', unread, undefined, [])).toEqual({
      code: 'EMPTY_OBJECT_SAID',
      params: { object: 'Order', reason: unread },
      message: `Order: ${unread}`,
    });
  });

  it('says how many more came back in Draft than it names', () => {
    expect(backInDraft('Order', 2, [ORDER, OTHER])).toMatchObject({
      code: 'UNDO_BACK_IN_DRAFT',
      params: { object: 'Order', records: `${ORDER}, ${OTHER}`, count: 2, formatted: 2 },
    });
    const more = backInDraft('Order', 1501, [ORDER]);
    expect(more).toMatchObject({
      code: 'UNDO_BACK_IN_DRAFT_MORE',
      params: { object: 'Order', records: ORDER, count: 1501, formatted: 1501, more: 1500 },
    });
    expect(more.message).toContain(`${ORDER}, and 1,500 more. The emptying was run`);
  });
});
