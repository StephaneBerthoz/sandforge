import { describe, expect, it, vi } from 'vitest';

import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { FeedPostsOfTheRun, feedPostReads } from './feedPostsOfTheRun.js';
import type { SoqlQuery } from './platformRecords.js';
import { ReadCutShortError } from './soqlQueryHelper.js';

const CASE = '500TGT000000001AAA';
const OTHER = '500TGT000000002AAA';
const ACCOUNT = '001TGT000000001AAA';

let made = 0;
/** A post of the target, each a second after the one before. */
const post = (type: string, parent: string, more: FakeRow = {}): FakeRow => {
  made++;
  return {
    Id: `0D5TGT${String(made).padStart(9, '0')}AAA`,
    Type: type,
    ParentId: parent,
    CreatedDate: `2026-05-04T08:09:${String(made % 60).padStart(2, '0')}.000+0000`,
    ...more,
  };
};
const email = (n: number, parent = CASE): FakeRow => ({
  Id: `02sTGT${String(n).padStart(9, '0')}AAA`,
  ParentId: parent,
});
const over = (tables: Record<string, FakeRow[]>) =>
  vi.fn<SoqlQuery>(async (soql) => selectRows({ FeedItem: [], EmailMessage: [], ...tables }, soql));
/** A row of the source's feed, its parent already the target's. */
const row = (type: string, parent = CASE, more: Record<string, unknown> = {}) => ({
  Type: type,
  ParentId: parent,
  ...more,
});
/** A run that wrote these emails. */
const runOf = (...emails: FakeRow[]): FeedPostsOfTheRun => {
  const posts = new FeedPostsOfTheRun();
  for (const { Id: id } of emails) posts.wrote('EmailMessage', String(id));
  return posts;
};

describe('FeedPostsOfTheRun', () => {
  it('links the creation of a record and each of its emails to the posts the target holds, in their order', async () => {
    made = 0;
    const emails = [email(1), email(2), email(3)];
    const FeedItem = [
      post('CreateRecordEvent', CASE),
      ...emails.map(() => post('EmailMessageEvent', CASE)),
    ];
    const query = over({ FeedItem: [...FeedItem].reverse(), EmailMessage: emails });

    const held = await runOf(...emails).held(query, 'FeedItem', [
      row('EmailMessageEvent', CASE, { Body: 'The words of the email' }),
      row('TextPost'),
      row('CreateRecordEvent'),
      row('EmailMessageEvent'),
      row('EmailMessageEvent'),
    ]);

    expect([...held]).toEqual([
      [0, FeedItem[1].Id],
      [3, FeedItem[2].Id],
      [4, FeedItem[3].Id],
      [2, FeedItem[0].Id],
    ]);
  });

  it('leaves out what the target posted nothing for, and what it was not asked', async () => {
    const query = over({});
    const posts = runOf();

    expect((await posts.held(query, 'FeedItem', [row('CreateRecordEvent', ACCOUNT)])).size).toBe(0);
    expect((await posts.held(query, 'FeedComment', [row('CreateRecordEvent')])).size).toBe(0);
    expect(posts.unread('FeedItem')).toBeUndefined();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('sends a creation someone wrote words in', async () => {
    const query = over({ FeedItem: [post('CreateRecordEvent', CASE)] });

    const held = await runOf().held(query, 'FeedItem', [
      row('CreateRecordEvent', CASE, { Body: 'Opened after the call' }),
    ]);

    expect(held.size).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  it('links no more posts of emails under a case than the run wrote there, the last ones', async () => {
    made = 0;
    const [before, own] = [post('EmailMessageEvent', CASE), post('EmailMessageEvent', CASE)];
    const query = over({
      FeedItem: [before, own, post('EmailMessageEvent', OTHER)],
      EmailMessage: [email(1), email(2), email(3, OTHER)],
    });

    const held = await runOf(email(2)).held(query, 'FeedItem', [
      row('EmailMessageEvent'),
      row('EmailMessageEvent'),
      row('EmailMessageEvent', OTHER),
    ]);

    expect([...held]).toEqual([[0, own.Id]]);
  });

  it('takes a row for the post of its own id, where the target is a sandbox of the source', async () => {
    made = 0;
    const [before, mine, added] = [1, 2, 3].map(() => post('EmailMessageEvent', CASE));
    const query = over({ FeedItem: [before, mine, added], EmailMessage: [email(1), email(2)] });

    // The first email was there and is written over, the second one is new.
    const held = await runOf(email(1), email(2)).held(query, 'FeedItem', [
      row('EmailMessageEvent', CASE, { Id: '0D5SRC000000009AAA' }),
      row('EmailMessageEvent', CASE, { Id: String(mine.Id).slice(0, 15) }),
    ]);

    expect([...held]).toEqual([
      [0, added.Id],
      [1, mine.Id],
    ]);
  });

  it('takes a post once, over the pages of a feed, and none the run sent', async () => {
    made = 0;
    const FeedItem = [1, 2, 3].map(() => post('EmailMessageEvent', CASE));
    const posts = runOf(email(1), email(2));
    posts.wrote('FeedItem', String(FeedItem[2].Id));
    const query = over({ FeedItem, EmailMessage: [email(1), email(2)] });
    const page = [row('EmailMessageEvent')];

    const first = await posts.held(query, 'FeedItem', page);
    const second = await posts.held(query, 'FeedItem', page);
    const third = await posts.held(query, 'FeedItem', page);

    expect([first, second, third].map((held) => held.get(0))).toEqual([
      FeedItem[0].Id,
      FeedItem[1].Id,
      undefined,
    ]);
  });

  it('knows the records of a run by what that run says of an id', async () => {
    const own = post('EmailMessageEvent', CASE);
    const posts = new FeedPostsOfTheRun((id) => id === email(1).Id);

    const held = await posts.held(over({ FeedItem: [own], EmailMessage: [email(1)] }), 'FeedItem', [
      row('EmailMessageEvent'),
    ]);

    expect(held.get(0)).toBe(own.Id);
  });

  it('links the posts of the comments, the activities and the articles of the run', async () => {
    const FeedItem = [
      post('CaseCommentPost', CASE),
      post('ActivityEvent', CASE),
      post('ActivityEvent', CASE),
      post('AttachArticleEvent', CASE),
    ];
    const written: Record<string, FakeRow[]> = {
      CaseComment: [{ Id: '00aTGT000000001AAA', ParentId: CASE }],
      Task: [{ Id: '00TTGT000000001AAA', WhatId: CASE }],
      Event: [{ Id: '00UTGT000000001AAA', WhatId: CASE }],
      CaseArticle: [{ Id: 'ka0TGT000000001AAA', CaseId: CASE }],
    };
    const posts = new FeedPostsOfTheRun();
    for (const [object, [{ Id: id }]] of Object.entries(written)) posts.wrote(object, String(id));

    const held = await posts.held(
      over({ FeedItem, ...written }),
      'FeedItem',
      FeedItem.map(({ Type: type }) => row(String(type))),
    );

    expect([...held.values()].sort()).toEqual(FeedItem.map(({ Id: id }) => id).sort());
  });

  it('sends the rows as read, and says so, when the target will not say what it posted', async () => {
    const posts = runOf(email(1));
    const query = vi.fn<SoqlQuery>(async () => {
      throw new Error('FeedItem requires a filter by Id');
    });

    const held = await posts.held(query, 'FeedItem', [
      row('EmailMessageEvent'),
      row('CreateRecordEvent'),
      row('TextPost'),
    ]);

    expect(held.size).toBe(0);
    expect(posts.unread('FeedItem')).toBe(
      'the posts Salesforce wrote in the target for the records created and the emails were not ' +
        'looked up, so 2 went as read and may stand beside them: FeedItem requires a filter by Id',
    );
    expect(posts.unread('Task')).toBeUndefined();
  });

  it('says of a simulation how many rows Salesforce may write itself', () => {
    const posts = new FeedPostsOfTheRun();
    const page = [row('EmailMessageEvent'), row('CreateRecordEvent'), row('TextPost')];

    posts.simulated('FeedItem', page);
    posts.simulated('FeedItem', page);
    posts.simulated('Task', page);

    expect(posts.note('Task')).toBe('');
    expect(posts.note('FeedItem')).toBe(
      ', up to 4 of them written by the platform with the record or the email they tell of, ' +
        'where the target follows it: a run links each to the one it finds there and does not send it',
    );
  });

  it('stops where the read was cut short', async () => {
    const query = vi.fn<SoqlQuery>(async () => {
      throw new ReadCutShortError('FeedItem', 10);
    });

    await expect(
      runOf().held(query, 'FeedItem', [row('CreateRecordEvent')]),
    ).rejects.toBeInstanceOf(ReadCutShortError);
  });

  it('asks about 200 records at a time, and says beforehand how often', async () => {
    const cases = Array.from({ length: 201 }, (_, n) => `500TGT${String(n).padStart(9, '0')}AAA`);
    const emails = cases.map((parent, n) => email(n, parent));
    const rows = cases.map((parent) => row('EmailMessageEvent', parent));
    const query = over({
      FeedItem: cases.map((parent) => post('EmailMessageEvent', parent)),
      EmailMessage: emails,
    });

    const held = await runOf(...emails).held(query, 'FeedItem', rows);

    expect(held.size).toBe(201);
    expect(query).toHaveBeenCalledTimes(4);
    expect(feedPostReads(rows)).toBe(4);
    expect(
      feedPostReads([row('CreateRecordEvent'), row('CreateRecordEvent'), row('TextPost')]),
    ).toBe(1);
  });
});
