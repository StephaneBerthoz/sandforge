import { describe, expect, it, vi } from 'vitest';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import type { SoqlQuery } from './platformRecords.js';
import {
  PostsRead,
  readsUnder,
  tiedPosts,
  whatPostsTellOf,
  type MayBeToldOf,
  type PostMade,
} from './whatPostsTellOf.js';

const CASE = '500TGT000000001AAA';
const OTHER = '500TGT000000002AAA';

/** An id of an object by its prefix, the later the higher. */
const idOf = (prefix: string, n: number): string => `${prefix}TGT${String(n).padStart(9, '0')}AAA`;
/** So many seconds into a morning. */
const at = (seconds: number): string =>
  new Date(Date.UTC(2026, 4, 4, 8, 0, seconds)).toISOString().replace('Z', '+0000');
const post = (n: number, seconds?: number, related?: string): PostMade => ({
  id: idOf('0D5', n),
  ...(seconds === undefined ? {} : { at: at(seconds) }),
  ...(related === undefined ? {} : { related }),
});
const email = (n: number, seconds?: number): MayBeToldOf => ({
  objectApiName: 'EmailMessage',
  id: idOf('02s', n),
  ...(seconds === undefined ? {} : { at: at(seconds) }),
});
/** Which email each post was tied to, by their numbers: `2>1` for the second post, of the first email. */
const said = (posts: readonly PostMade[], records: readonly MayBeToldOf[]): string[] =>
  [...tiedPosts(posts, records)]
    .map(([of, to]) => `${Number(of.slice(6, 15))}>${Number(to.slice(6, 15))}`)
    .sort();

describe('tiedPosts', () => {
  it('ties each post to the email made in its second or the next, in whatever order they are read', () => {
    expect(
      said([post(3, 301), post(1, 0), post(2, 101)], [email(2, 100), email(3, 300), email(1, 0)]),
    ).toEqual(['1>1', '2>2', '3>3']);
  });

  it('leaves out the email whose post is missing, and ties those of the others', () => {
    expect(said([post(2, 101), post(3, 300)], [email(1, 0), email(2, 100), email(3, 300)])).toEqual(
      ['2>2', '3>3'],
    );
  });

  it('leaves out a post whose email is gone, and ties the others', () => {
    expect(said([post(1, 0), post(2, 100), post(3, 300)], [email(1, 0), email(3, 300)])).toEqual([
      '1>1',
      '3>3',
    ]);
  });

  it('ties in the order they were made those of one second, their posts a second later', () => {
    expect(
      said([post(12, 1), post(11, 1), post(13, 1)], [email(23, 0), email(21, 0), email(22, 0)]),
    ).toEqual(['11>21', '12>22', '13>23']);
  });

  it('ties none of those made together when one of them is missing: nothing says which', () => {
    expect(said([post(2, 1), post(3, 2)], [email(1, 0), email(2, 1), email(3, 2)])).toEqual([]);
    // Another, hours apart, is told all the same.
    expect(
      said(
        [post(2, 1), post(3, 2), post(4, 9000)],
        [email(1, 0), email(2, 1), email(3, 2), email(4, 9000)],
      ),
    ).toEqual(['4>4']);
  });

  it('takes the ids alone where no date brings a post near an email: those keep the dates of the source', () => {
    // Sent in another order than the source dates them.
    expect(said([post(1, 90000), post(2, 90000)], [email(1, 500), email(2, 0)])).toEqual([
      '1>1',
      '2>2',
    ]);
    expect(said([post(1), post(2)], [email(2), email(1)])).toEqual(['1>1', '2>2']);
  });

  it('takes no id for an order that the dates of the posts go against', () => {
    expect(said([post(1, 90060), post(2, 90000)], [email(1, 500), email(2, 0)])).toEqual([]);
  });

  it('ties none of them so when they are not as many, nor a post dated before its email', () => {
    expect(said([post(1, 90000)], [email(1, 500), email(2, 0)])).toEqual([]);
    expect(said([post(1)], [email(1), email(2)])).toEqual([]);
    expect(said([post(1, 0)], [email(1, 90000)])).toEqual([]);
  });

  it('ties a task and an event by their dates, and none of one second: their ids are of two sequences', () => {
    const task = (n: number, seconds: number): MayBeToldOf => ({
      objectApiName: 'Task',
      id: idOf('00T', n),
      at: at(seconds),
    });
    const event = (n: number, seconds: number): MayBeToldOf => ({
      objectApiName: 'Event',
      id: idOf('00U', n),
      at: at(seconds),
    });
    expect(said([post(1, 0), post(2, 3)], [event(1, 0), task(2, 2)])).toEqual(['1>1', '2>2']);
    expect(said([post(1, 0), post(2, 0)], [event(1, 0), task(2, 0)])).toEqual([]);
    expect(said([post(1, 90000), post(2, 90000)], [event(1, 0), task(2, 50)])).toEqual([]);
  });

  it('takes a post for that of the record it names, whatever the dates and the numbers say', () => {
    expect(
      said(
        [post(1, 0, idOf('02s', 2)), post(2, 0, '068TGT000000001AAA'), post(3, 0)],
        [email(1, 0), email(2, 0), email(3, 0)],
      ),
    ).toEqual(['1>2', '2>1', '3>3']);
  });
});

describe('whatPostsTellOf', () => {
  const FeedItem: FakeRow[] = [
    { Id: idOf('0D5', 1), Type: 'EmailMessageEvent', ParentId: CASE, CreatedDate: at(0) },
    { Id: idOf('0D5', 2), Type: 'EmailMessageEvent', ParentId: OTHER, CreatedDate: at(0) },
    { Id: idOf('0D5', 3), Type: 'TextPost', ParentId: CASE, CreatedDate: at(0) },
  ];
  const EmailMessage: FakeRow[] = [
    { Id: idOf('02s', 1), ParentId: OTHER, CreatedDate: at(0) },
    { Id: idOf('02s', 2), ParentId: CASE, CreatedDate: at(0) },
  ];

  it('asks an org for the posts of a type under some records and for what they tell of, one record at a time', async () => {
    const query = vi.fn<SoqlQuery>(async (soql) => selectRows({ FeedItem, EmailMessage }, soql));

    const told = await whatPostsTellOf(query, 'EmailMessageEvent', [CASE, OTHER]);

    expect([...told]).toEqual([
      [idOf('0D5', 1), idOf('02s', 2)],
      [idOf('0D5', 2), idOf('02s', 1)],
    ]);
    expect(query).toHaveBeenCalledTimes(readsUnder('EmailMessageEvent', 2));
  });

  it('asks nothing more of a feed with no such post', async () => {
    const query = vi.fn<SoqlQuery>(async () => []);
    expect((await whatPostsTellOf(query, 'ActivityEvent', [CASE])).size).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
    expect(readsUnder('ActivityEvent', 201)).toBe(6);
    expect(readsUnder('CreateRecordEvent', 1)).toBe(1);
  });
});

describe('PostsRead', () => {
  it('ties by its references alone the only email under a record with one post, and no other', () => {
    const read = new PostsRead();
    for (const [parent, mails] of [
      [CASE, 1],
      [OTHER, 2],
    ] as const) {
      for (let n = 1; n <= mails; n++) {
        read.read('EmailMessage', `EmailMessage-${parent}-${n}`, { ParentId: parent });
        const row = { Type: 'EmailMessageEvent', ParentId: parent };
        read.read('FeedItem', `FeedItem-${parent}-${n}`, row);
      }
    }

    expect([...read.tied()]).toEqual([[`FeedItem-${CASE}-1`, `EmailMessage-${CASE}-1`]]);
  });

  it('says the same of rows in hand, by the ids their export has', () => {
    const read = new PostsRead();
    read.read('EmailMessage', 'EmailMessage-000002', { ParentId: CASE, CreatedDate: at(0) });
    read.read('EmailMessage', 'EmailMessage-000001', { ParentId: CASE, CreatedDate: at(100) });
    read.read('EmailMessage', 'EmailMessage-000003', { ParentId: null, CreatedDate: at(100) });
    read.read('CaseComment', 'CaseComment-000001', { ParentId: CASE, CreatedDate: at(0) });
    const feed = (id: string, Type: string, more: FakeRow = {}): void =>
      read.read('FeedItem', id, { Type, ParentId: CASE, ...more });
    feed('FeedItem-000001', 'EmailMessageEvent', { CreatedDate: at(0) });
    feed('FeedItem-000002', 'EmailMessageEvent', { CreatedDate: at(101) });
    feed('FeedItem-000003', 'CaseCommentPost', { CreatedDate: at(0) });
    feed('FeedItem-000004', 'TextPost');
    feed('FeedItem-000005', 'CreateRecordEvent');

    expect([...read.tied()]).toEqual([
      ['FeedItem-000001', 'EmailMessage-000002'],
      ['FeedItem-000002', 'EmailMessage-000001'],
      ['FeedItem-000003', 'CaseComment-000001'],
    ]);
  });
});
