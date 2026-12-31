import { describe, expect, it, vi } from 'vitest';

import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { FeedPostsOfTheRun, feedPostReads, tellOfIn, type FeedRead } from './feedPostsOfTheRun.js';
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
/** The rows of a source whose posts tell of these records, by row, each copied as the record of the target beside it. */
const readOf = (
  ...told: Array<readonly [source: string, target?: unknown] | undefined>
): FeedRead => {
  const tellOf = new Map<string, string>();
  const copies = new Map<string, string>();
  const rows = told.map((pair, at) => {
    const id = `0D5SRC${String(at + 1).padStart(9, '0')}AAA`;
    if (pair) {
      tellOf.set(id, pair[0]);
      if (pair[1] !== undefined) copies.set(pair[0], String(pair[1]));
    }
    return { Id: id, ParentId: '500SRC000000001AAA' };
  });
  return { rows, tellOf: async () => tellOf, copyOf: (id) => copies.get(id) };
};
/** The rows of a source that says of no post what it tells of. */
const NOTHING_TOLD: FeedRead = { rows: [], copyOf: () => undefined };
const UNTIED =
  ' went as read, with the comments left on them, and may stand beside the posts Salesforce ' +
  'wrote: which email, comment, activity or article each tells of could not be told';

/** A run that wrote these emails. */
const runOf = (...emails: FakeRow[]): FeedPostsOfTheRun => {
  const posts = new FeedPostsOfTheRun();
  for (const { Id: id } of emails) posts.wrote('EmailMessage', String(id));
  return posts;
};

describe('FeedPostsOfTheRun', () => {
  it('links the creation of a record, and each post of an email to that of the copy of the email', async () => {
    made = 0;
    const emails = [email(1), email(2), email(3)];
    const FeedItem = [
      post('CreateRecordEvent', CASE),
      ...emails.map(() => post('EmailMessageEvent', CASE)),
    ];
    const query = over({ FeedItem: [...FeedItem].reverse(), EmailMessage: emails });

    // Written in another order than the source's: its first email went last.
    const held = await runOf(...emails).held(
      query,
      'FeedItem',
      [
        row('EmailMessageEvent', CASE, { Body: 'The words of the email' }),
        row('TextPost'),
        row('CreateRecordEvent'),
        row('EmailMessageEvent'),
        row('EmailMessageEvent'),
      ],
      readOf(
        ['mail-1', emails[2].Id],
        undefined,
        undefined,
        ['mail-2', emails[0].Id],
        ['mail-3', emails[1].Id],
      ),
    );

    expect([...held]).toEqual([
      [0, FeedItem[3].Id],
      [3, FeedItem[1].Id],
      [4, FeedItem[2].Id],
      [2, FeedItem[0].Id],
    ]);
  });

  it('leaves out what the target posted nothing for, and what it was not asked', async () => {
    const query = over({});
    const posts = runOf();

    const rows = [row('CreateRecordEvent', ACCOUNT), row('EmailMessageEvent')];
    expect((await posts.held(query, 'FeedItem', rows, NOTHING_TOLD)).size).toBe(0);
    expect((await posts.held(query, 'FeedComment', rows, NOTHING_TOLD)).size).toBe(0);
    expect(posts.said()).toEqual([]);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('sends a creation someone wrote words in', async () => {
    const query = over({ FeedItem: [post('CreateRecordEvent', CASE)] });

    const held = await runOf().held(
      query,
      'FeedItem',
      [row('CreateRecordEvent', CASE, { Body: 'Opened after the call' })],
      NOTHING_TOLD,
    );

    expect(held.size).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  it('links the post of an email of the run alone, and sends that of one it did not copy', async () => {
    made = 0;
    const [before, own] = [post('EmailMessageEvent', CASE), post('EmailMessageEvent', CASE)];
    const query = over({
      FeedItem: [before, own, post('EmailMessageEvent', OTHER)],
      EmailMessage: [email(1), email(2), email(3, OTHER)],
    });
    const posts = runOf(email(2));

    const held = await posts.held(
      query,
      'FeedItem',
      [row('EmailMessageEvent'), row('EmailMessageEvent'), row('EmailMessageEvent', OTHER)],
      readOf(['refused'], ['copied', email(2).Id], ['of-another-case']),
    );

    // Salesforce wrote nothing for an email that never went in: nothing to say.
    expect([...held]).toEqual([[1, own.Id]]);
    expect(posts.said()).toEqual([]);
  });

  it('sends the posts it cannot tell the email of, and says how many may stand beside one', async () => {
    made = 0;
    const emails = [email(1), email(2)];
    const query = over({
      FeedItem: emails.map(() => post('EmailMessageEvent', CASE)),
      EmailMessage: emails,
    });
    const posts = runOf(...emails);
    const rows = [row('EmailMessageEvent'), row('EmailMessageEvent')];

    expect((await posts.held(query, 'FeedItem', rows, readOf(undefined, undefined))).size).toBe(0);

    expect(posts.notTied).toBe(2);
    expect(posts.notLookedUp).toBeUndefined();
    expect(posts.said()).toEqual([`2${UNTIED}`]);
    expect(posts.note('FeedItem')).toBe(`, 2${UNTIED}`);
    expect(posts.note('Task')).toBe('');
  });

  it('counts no post beside those of emails the run did not write, or that another row stands for', async () => {
    made = 0;
    const [theirs, own] = [post('EmailMessageEvent', CASE), post('EmailMessageEvent', CASE)];
    const query = over({ FeedItem: [theirs, own], EmailMessage: [email(1), email(2)] });
    const posts = runOf(email(2));

    const held = await posts.held(
      query,
      'FeedItem',
      [row('EmailMessageEvent'), row('EmailMessageEvent')],
      readOf(['copied', email(2).Id], undefined),
    );

    expect([...held]).toEqual([[0, own.Id]]);
    expect(posts.notTied).toBe(0);
  });

  it('ties nothing where the target holds a post more, or less, than emails of one time', async () => {
    made = 0;
    const emails = [email(1), email(2)];
    const query = over({ FeedItem: [post('EmailMessageEvent', CASE)], EmailMessage: emails });
    const posts = runOf(...emails);

    const held = await posts.held(
      query,
      'FeedItem',
      [row('EmailMessageEvent')],
      readOf(['mail-1', emails[0].Id]),
    );

    expect(held.size).toBe(0);
    expect(posts.notTied).toBe(1);
  });

  it('sends the posts as read when the source will not say what they tell of', async () => {
    made = 0;
    const query = over({
      FeedItem: [post('EmailMessageEvent', CASE)],
      EmailMessage: [email(1)],
    });
    const posts = runOf(email(1));
    const refuse = (error: Error): FeedRead => ({
      ...readOf(['mail-1', email(1).Id]),
      tellOf: async () => {
        throw error;
      },
    });
    const rows = [row('EmailMessageEvent')];

    expect((await posts.held(query, 'FeedItem', rows, refuse(new Error('no')))).size).toBe(0);
    expect(posts.said()).toEqual([`1${UNTIED}`]);
    await expect(
      posts.held(query, 'FeedItem', rows, refuse(new ReadCutShortError('FeedItem', 10))),
    ).rejects.toBeInstanceOf(ReadCutShortError);
  });

  it('asks the source, by the records its posts are under there', async () => {
    const source = over({
      FeedItem: [post('EmailMessageEvent', OTHER)],
      EmailMessage: [email(8, OTHER)],
    });
    const { tellOf } = tellOfIn(source);

    expect(await tellOf?.('EmailMessageEvent', [OTHER])).toEqual(
      new Map([[expect.stringMatching(/^0D5TGT\d{9}AAA$/), email(8).Id]]),
    );
    expect(tellOfIn(undefined)).toEqual({});
  });

  it('takes a row for the post of its own id, where the target is a sandbox of the source', async () => {
    made = 0;
    const [before, mine, added] = [1, 2, 3].map(() => post('EmailMessageEvent', CASE));
    const query = over({
      FeedItem: [before, mine, added],
      EmailMessage: [email(1), email(2), email(3)],
    });

    const held = await runOf(email(1), email(2), email(3)).held(
      query,
      'FeedItem',
      [
        row('EmailMessageEvent', CASE, { Id: '0D5SRC000000009AAA' }),
        row('EmailMessageEvent', CASE, { Id: String(mine.Id).slice(0, 15) }),
      ],
      readOf(['mail-3', email(3).Id], ['mail-2', email(2).Id]),
    );

    expect([...held]).toEqual([
      [1, mine.Id],
      [0, added.Id],
    ]);
  });

  it('takes a post once, over the pages of a feed, and none the run sent', async () => {
    made = 0;
    const FeedItem = [1, 2, 3].map(() => post('EmailMessageEvent', CASE));
    const posts = runOf(email(1), email(2));
    posts.wrote('FeedItem', String(FeedItem[2].Id));
    const query = over({ FeedItem, EmailMessage: [email(1), email(2)] });
    const page = async (told: readonly [string, unknown]) =>
      (await posts.held(query, 'FeedItem', [row('EmailMessageEvent')], readOf(told))).get(0);

    expect(await page(['mail-1', email(1).Id])).toBe(FeedItem[0].Id);
    expect(await page(['mail-2', email(2).Id])).toBe(FeedItem[1].Id);
    expect(await page(['mail-1', email(1).Id])).toBeUndefined();
    expect(posts.notTied).toBe(0);
  });

  it('tells the posts left by those the run it goes on from linked', async () => {
    made = 0;
    const FeedItem = [1, 2].map(() => post('EmailMessageEvent', CASE));
    const before = new Set([email(1).Id, email(2).Id, FeedItem[0].Id]);
    const posts = new FeedPostsOfTheRun((id) => before.has(id));
    const { tellOf, copyOf } = readOf(['mail-1', email(1).Id], ['mail-2', email(2).Id]);
    const [linked, left] = ['0D5SRC000000001AAA', '0D5SRC000000002AAA'];

    const held = await posts.held(
      over({ FeedItem, EmailMessage: [email(1), email(2)] }),
      'FeedItem',
      [row('EmailMessageEvent')],
      {
        rows: [{ Id: left, ParentId: '500SRC000000001AAA' }],
        tellOf,
        copyOf: (id) => (id === linked ? String(FeedItem[0].Id) : copyOf(id)),
      },
    );

    expect([...held]).toEqual([[0, FeedItem[1].Id]]);
  });

  it('knows the records of a run by what that run says of an id', async () => {
    const own = post('EmailMessageEvent', CASE);
    const posts = new FeedPostsOfTheRun((id) => id === email(1).Id);

    const held = await posts.held(
      over({ FeedItem: [own], EmailMessage: [email(1)] }),
      'FeedItem',
      [row('EmailMessageEvent')],
      readOf(undefined),
    );

    expect(held.size).toBe(0);
    expect(posts.notTied).toBe(1);
  });

  it('links the posts of the comments, the activities and the articles of the run', async () => {
    const FeedItem = [
      post('CaseCommentPost', CASE),
      post('ActivityEvent', CASE),
      post('ActivityEvent', CASE),
      post('AttachArticleEvent', CASE),
    ];
    // As its post, to the second: nothing else tells a task's from an event's.
    const at = (nth: number) => ({ CreatedDate: FeedItem[nth].CreatedDate });
    const written: Record<string, FakeRow[]> = {
      CaseComment: [{ Id: '00aTGT000000001AAA', ParentId: CASE, ...at(0) }],
      Task: [{ Id: '00TTGT000000001AAA', WhatId: CASE, ...at(2) }],
      Event: [{ Id: '00UTGT000000001AAA', WhatId: CASE, ...at(1) }],
      CaseArticle: [{ Id: 'ka0TGT000000001AAA', CaseId: CASE, ...at(3) }],
    };
    const posts = new FeedPostsOfTheRun();
    for (const [object, [{ Id: id }]] of Object.entries(written)) posts.wrote(object, String(id));

    const held = await posts.held(
      over({ FeedItem, ...written }),
      'FeedItem',
      FeedItem.map(({ Type: type }) => row(String(type))),
      readOf(
        ['comment', written['CaseComment'][0].Id],
        ['task', written['Task'][0].Id],
        ['event', written['Event'][0].Id],
        ['article', written['CaseArticle'][0].Id],
      ),
    );

    expect([...held].sort(([a], [b]) => a - b)).toEqual([
      [0, FeedItem[0].Id],
      [1, FeedItem[2].Id],
      [2, FeedItem[1].Id],
      [3, FeedItem[3].Id],
    ]);
  });

  it('sends the rows as read, and says so, when the target will not say what it posted', async () => {
    const posts = runOf(email(1));
    const query = vi.fn<SoqlQuery>(async () => {
      throw new Error('FeedItem requires a filter by Id');
    });

    const held = await posts.held(
      query,
      'FeedItem',
      [row('EmailMessageEvent'), row('CreateRecordEvent'), row('TextPost')],
      readOf(['mail-1', email(1).Id], undefined, undefined),
    );

    expect(held.size).toBe(0);
    expect(posts.said()).toEqual([
      'the posts Salesforce wrote in the target for the records created and the emails were not ' +
        'looked up, so 2 went as read and may stand beside them: FeedItem requires a filter by Id',
    ]);
    expect(posts.notTied).toBe(0);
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
      runOf().held(query, 'FeedItem', [row('CreateRecordEvent')], NOTHING_TOLD),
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

    const held = await runOf(...emails).held(
      query,
      'FeedItem',
      rows,
      readOf(...emails.map(({ Id: id }, n) => [`mail-${n}`, id] as const)),
    );

    expect(held.size).toBe(201);
    expect(query).toHaveBeenCalledTimes(4);
    expect(feedPostReads(rows)).toBe(4);
    expect(
      feedPostReads([row('CreateRecordEvent'), row('CreateRecordEvent'), row('TextPost')]),
    ).toBe(1);
  });
});
