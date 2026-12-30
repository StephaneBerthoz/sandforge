import { describe, expect, it } from 'vitest';

import { stepPieces, type MaskingHistoryRunObject, type PostMadeFor } from '@sandforge/shared';

import { PostsMade } from '../../core/connection/postsMade.js';
import { HistoryPurge, historyPurgeOf, historyRunSentence } from './historyPurge.js';
import { C1, C2, fakeOrg, idOf, LINES, POSTS } from './maskingHistory.fixtures.js';
import { HISTORY_COUNT_RECORDS, readMaskingHistory } from './maskingHistory.js';
import { MAX_HISTORY_PENDING } from './MaskingCheckpointStore.js';

describe('HistoryPurge', () => {
  it('deletes the lines of the records handed over at each flush, and keeps what a stop left for a resume', async () => {
    const org = fakeOrg({ lines: LINES, deletable: true, tracked: ['Email'] });
    const [contact] = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email', 'Phone'], records: { all: true } }],
      { count: false },
    );
    const purge = new HistoryPurge(org, [contact!]);
    expect(purge.covers('contact')).toBe(true);
    expect(purge.covers('Lead')).toBe(false);
    purge.add('Contact', [C1]);
    purge.add('Lead', [idOf('00Q', 1)]);
    await purge.flush('Contact');
    purge.add('Contact', [C2]);
    await purge.flush('Contact', () => true);
    expect(purge.pending()).toEqual([{ objectApiName: 'Contact', ids: [C2] }]);
    expect(purge.cutShort).toBe(true);
    expect(purge.kept().history).not.toHaveProperty('wentThrough');
    expect(purge.deletedSome).toBe(true);
    expect(purge.result()).toEqual([
      {
        objectApiName: 'Contact',
        historyObject: 'ContactHistory',
        trackedFields: ['Email'],
        deleted: 2,
        refused: 0,
        left: 0,
        notReached: 1,
      },
    ]);
    await purge.flushAll();
    expect(purge.pending()).toEqual([]);
    expect(purge.cutShort).toBe(false);
    expect(purge.kept().history).not.toHaveProperty('wentThrough');
    expect(purge.result()[0]).toMatchObject({ deleted: 3 });
  });

  it('says about what the lines of more records take, as many as the most it saw, and nothing of an object it deletes none of', async () => {
    const parents = Array.from({ length: 200 }, (_, i) => idOf('003', i + 1));
    const lines = Array.from({ length: 450 }, (_, i) => ({
      Id: idOf('017', i + 1),
      parent: parents[i % 200]!,
      Field: 'Email',
    }));
    const org = fakeOrg({ lines, deletable: true, tracked: ['Email'] });
    const [contact] = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email'], records: { all: true } }],
      { count: false },
    );
    const purge = new HistoryPurge(org, [contact!]);

    // Nothing deleted yet: the lines read, a delete, and the count of what is left.
    expect(purge.requestsFor('Contact', 2)).toBe(6);
    purge.add('Contact', parents);
    await purge.flushAll();
    expect(purge.requestsFor('Contact', 2)).toBe(10);
    expect(purge.requestsFor('Lead', 2)).toBe(0);
  });
});

describe('HistoryPurge over a feed', () => {
  const names = { objectApiName: 'Contact', fields: ['FirstName', 'LastName', 'Email'] };
  const target = { ...names, records: { all: true as const } };

  it('deletes the posts beside the lines of the records handed over, by the same call', async () => {
    const org = fakeOrg({ lines: LINES, tracked: ['Email'], followed: true, posts: POSTS });
    const read = await readMaskingHistory(org, [target], { count: false });
    const purge = historyPurgeOf(org, read, { deletes: true })!;
    purge.add('Contact', [C1, C2]);
    expect(purge.kept()).toEqual({
      history: { purge: true, pending: [{ objectApiName: 'Contact', ids: [C1, C2] }] },
    });
    await purge.flush('Contact');
    expect(purge.said()).toEqual({
      history: {
        purge: true,
        objects: [
          expect.objectContaining({ historyObject: 'ContactHistory', deleted: 2, left: 0 }),
          {
            ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true },
            ...{ trackedFields: ['FirstName', 'LastName'], deleted: 2, refused: 0 },
            ...{ left: 1, commented: 1 },
          },
        ],
      },
    });
    expect(purge.counts()).toEqual({
      ...{ historyDeleted: 2, historyRefused: 0, historyLeft: 0 },
      ...{ postsDeleted: 2, postsRefused: 0, postsLeft: 1 },
    });
    expect(purge.pending()).toEqual([]);
  });

  it('takes up what the run it resumes had left, and whether it deletes the posts commented on', async () => {
    const org = fakeOrg({ followed: true, posts: POSTS });
    const read = await readMaskingHistory(org, [target], { count: false });
    const pending = [{ objectApiName: 'Contact', ids: [C2] }];
    const purge = historyPurgeOf(org, read, {
      deletes: true,
      resumed: { purge: true, pending, commentedPosts: true },
    })!;
    expect(purge.kept().history).toEqual({ purge: true, pending, commentedPosts: true });
    expect(purge.run()).toEqual({ purge: true, commentedPosts: true });
    await purge.flushAll();
    expect(purge.result()).toEqual([
      expect.objectContaining({ feed: true, deleted: 2, commentsDeleted: 2, left: 0 }),
    ]);
  });

  it('counts the posts left of what it masked when it is not asked to delete them, and deletes none', async () => {
    const org = fakeOrg({ lines: LINES, tracked: ['Email'], followed: true, posts: POSTS });
    const read = await readMaskingHistory(org, [target], { count: false, feedsOnly: true });
    // The describe the run has read says the feed: nothing is asked of the org.
    expect(org.statements).toEqual([]);
    const purge = historyPurgeOf(org, read, { deletes: false })!;
    expect(purge.deletes).toBe(false);
    purge.add('Contact', [C1, C2]);
    await purge.flush('Contact');
    expect(org.statements).toEqual([]);
    await purge.flushAll();
    expect(purge.said()).toEqual({
      history: {
        purge: false,
        objects: [
          {
            ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true },
            ...{ trackedFields: ['FirstName', 'LastName'], left: 3, commented: 1 },
          },
        ],
      },
    });
    expect(purge.counts()).toEqual({ postsLeft: 3 });
    // It leaves nothing to a resume.
    expect([purge.pending(), purge.kept(), purge.run(), purge.requestsFor('Contact', 3)]).toEqual([
      ...[[], {}, {}, 0],
    ]);
    expect(org.deletes).toEqual([]);
  });

  it('tells the posts the run made from the others: on a record saved with one, of a field it sent, once a save', async () => {
    const change = (parent: string, n: number, field: string) => ({
      ...{ Id: idOf('0D5', n), parent },
      changes: [[`Contact.${field}`, 'Ada', 'Lee'] as [string, string, string]],
    });
    const org = fakeOrg({
      followed: true,
      posts: [
        // Saved once: one of its two posts of a name is the run's; that of its email is not.
        ...[change(C1, 1, 'Name'), change(C1, 2, 'LastName'), change(C1, 3, 'Email')],
        // Saved with no post: what its feed says, the run did not do.
        change(C2, 4, 'LastName'),
      ],
    });
    const read = await readMaskingHistory(org, [target], { count: false, feedsOnly: true });
    const made = new PostsMade();
    made.note('Contact', C1, ['Id', 'FirstName', 'LastName'], 'refused');
    const purge = historyPurgeOf(org, read, { deletes: false, made })!;
    purge.add('Contact', [C1, C2]);
    await purge.flushAll();

    expect(purge.result()[0]).toMatchObject({ left: 4, made: 1, madeBecause: ['refused'] });
    expect(purge.counts()).toEqual({ postsLeft: 4, postsMade: 1 });
  });

  it('counts them for the first records it masked, and says at least past them', async () => {
    const parents = Array.from({ length: HISTORY_COUNT_RECORDS + 10 }, (_, i) =>
      idOf('003', i + 1),
    );
    const org = fakeOrg({ followed: true, posts: POSTS });
    const read = await readMaskingHistory(org, [target], { count: false, feedsOnly: true });
    const purge = historyPurgeOf(org, read, { deletes: false })!;
    purge.add('Contact', parents);
    await purge.flushAll();
    expect(purge.result()[0]).toMatchObject({ left: 4, atLeast: true });
    expect(org.statements).toHaveLength(HISTORY_COUNT_RECORDS / 200);
  });

  it('says nothing where no post holds a value, and why where they could not be counted', async () => {
    const quiet = fakeOrg({ followed: true });
    const read = await readMaskingHistory(quiet, [target], { count: false, feedsOnly: true });
    const none = historyPurgeOf(quiet, read, { deletes: false })!;
    none.add('Contact', [C1]);
    await none.flushAll();
    expect([none.said(), none.sentence()]).toEqual([{}, '']);

    const closed = fakeOrg({ followed: true, feedRefused: 'no access to Chatter' });
    const unread = historyPurgeOf(closed, read, { deletes: false })!;
    unread.add('Contact', [C1]);
    await unread.flushAll();
    expect(unread.sentence()).toContain('is not known. The org said: its posts were not counted');
    expect(unread.result()[0]).toMatchObject({ notRead: 1 });
    expect(unread.result()[0]).not.toHaveProperty('left');
    // It deletes none: a resume has nothing to do for it.
    expect(unread.pending()).toEqual([]);

    const stopped = historyPurgeOf(quiet, read, { deletes: false })!;
    stopped.add('Contact', [C1]);
    await stopped.flushAll(() => true);
    expect(stopped.result()[0]).toMatchObject({ notRead: 1, stopped: true });
    expect(stopped.result()[0]).not.toHaveProperty('left');
    // Nobody asked the org: no word of its is given as why.
    expect(stopped.result()[0]).not.toHaveProperty('unread');
    expect(stopped.sentence()).toBe(
      'Feed: whether a post still holds a value of a masked field is not known. The run stopped ' +
        'before it counted those of 1 masked record(s).',
    );
  });

  it('counts, of a feed whose posts the user may not delete, those left, and keeps none for a resume', async () => {
    const org = fakeOrg({
      ...{ lines: LINES, tracked: ['Email'], deletable: true },
      ...{ followed: true, posts: [POSTS[0]!], postsDeletable: false },
    });
    // The posts are counted before the run writes, though it asks for no count: some would refuse it.
    const of = { ...target, records: { ids: [C2] } };
    const read = await readMaskingHistory(org, [of], { count: false });
    expect(read).toMatchObject([{ deletable: true }, { feed: true, deletable: false, rows: 0 }]);
    expect(read[0]).not.toHaveProperty('rows');
    const purge = historyPurgeOf(org, read, { deletes: true })!;
    purge.add('Contact', [C1]);
    await purge.flush('Contact');
    expect(purge.pending()).toEqual([]);
    await purge.flushAll();
    expect(purge.result()).toMatchObject([
      { deleted: 1, left: 0 },
      { feed: true, left: 1, notDeletable: true },
    ]);
    expect(org.deletes.map(([object]) => object)).toEqual(['ContactHistory']);
    expect(purge.requestsFor('Contact', 1)).toBe(3);
  });

  it('gives the refusal of the org, or the right it takes, as what keeps a post it was asked to delete', async () => {
    const asked = { deletes: true, commentedPosts: true };
    const left = async (options: Parameters<typeof fakeOrg>[0]) => {
      const org = fakeOrg({ noHistory: true, followed: true, posts: POSTS, ...options });
      const read = await readMaskingHistory(org, [target], { count: false });
      const purge = historyPurgeOf(org, read, asked)!;
      purge.add('Contact', [C1, C2]);
      await purge.flushAll();
      return purge;
    };
    const refused = await left({ undeletable: [idOf('0D5', 4)] });
    expect(refused.result()[0]).toMatchObject({ deleted: 2, refused: 1, left: 1 });
    expect(refused.sentence()).toContain(
      '1 refused by the org, 1 left holding a value of a masked field. Deleting a post someone ' +
        'else made takes',
    );
    expect(refused.sentence()).not.toContain('people commented on');
    const [mayNot] = (await left({ postsDeletable: false })).result();
    expect(mayNot).toMatchObject({ left: 3, notDeletable: true });
    expect(mayNot).not.toHaveProperty('commented');
  });

  describe('of records whose posts or lines the org would not read', () => {
    const TIMEOUT = 'QUERY_TIMEOUT';
    const purgeOver = async (refused: Parameters<typeof fakeOrg>[0]) => {
      const org = fakeOrg({
        ...{ lines: LINES, tracked: ['Email'], deletable: true },
        ...{ followed: true, posts: POSTS, ...refused },
      });
      const read = await readMaskingHistory(org, [target], { count: false });
      const purge = historyPurgeOf(org, read, { deletes: true, commentedPosts: true })!;
      purge.add('Contact', [C1, C2]);
      await purge.flush('Contact');
      return { org, purge };
    };

    it('keeps them for a resume, says what they hold is not known, and why, once tried again at the end', async () => {
      const { org, purge } = await purgeOver({ feedRefused: TIMEOUT, linesRefused: () => TIMEOUT });
      expect(purge.pending()).toEqual([{ objectApiName: 'Contact', ids: [C1, C2] }]);
      const before = org.statements.length;
      // Not at each page: a masking of a million records would ask for the first of them each time.
      await purge.flush('Contact');
      expect(org.statements).toHaveLength(before);
      await purge.flushAll();
      expect(org.statements).toHaveLength(before + 2);
      const said = { deleted: 0, refused: 0, notRead: 2, unread: TIMEOUT };
      expect(purge.result()).toEqual([
        {
          ...{ objectApiName: 'Contact', historyObject: 'ContactHistory' },
          ...{ trackedFields: ['Email'], ...said },
        },
        {
          ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true },
          ...{ trackedFields: [], ...said },
        },
      ]);
      expect(purge.counts()).toEqual({
        ...{ historyDeleted: 0, historyRefused: 0, historyNotRead: 2 },
        ...{ postsDeleted: 0, postsRefused: 0, postsNotRead: 2 },
      });
      // Each record was gone through: what is left, the org would not read.
      expect(purge.cutShort).toBe(false);
      expect(purge.kept().history).toEqual({
        ...{ purge: true, commentedPosts: true, wentThrough: true },
        pending: [{ objectApiName: 'Contact', ids: [C1, C2] }],
      });
    });

    it('went through none of those a stop kept from the last try, nor says so before its end', async () => {
      const refused = { feedRefused: TIMEOUT, linesRefused: () => TIMEOUT };
      const { purge } = await purgeOver(refused);
      expect(purge.kept().history).not.toHaveProperty('wentThrough');
      await purge.flushAll(() => true);
      expect(purge.cutShort).toBe(true);
      expect(purge.kept().history?.pending).toHaveLength(1);
      expect(purge.kept().history).not.toHaveProperty('wentThrough');

      // Heard between the two reads of the last try, it is a stop too.
      const again = await purgeOver(refused);
      let asked = 0;
      await again.purge.flushAll(() => ++asked > 1);
      expect(again.purge.cutShort).toBe(true);
    });

    it('says no more of them when the org answered at the end', async () => {
      const once = (read: number) => (read === 1 ? TIMEOUT : undefined);
      const { org, purge } = await purgeOver({ feedRefused: once, linesRefused: once });
      expect(org.deletes).toEqual([]);
      await purge.flushAll();
      expect(purge.result()).toMatchObject([
        { deleted: 2, left: 0 },
        { deleted: 3, left: 0 },
      ]);
      expect(JSON.stringify(purge.result())).not.toMatch(/notRead|unread/);
      expect(purge.pending()).toEqual([]);
    });

    it('keeps for a resume no more of them than a checkpoint holds, a stop coming before the last try', async () => {
      const { purge } = await purgeOver({ feedRefused: TIMEOUT, linesRefused: () => TIMEOUT });
      const many = Array.from({ length: MAX_HISTORY_PENDING }, (_, i) => idOf('003', i + 10));
      purge.add('Contact', many);
      await purge.flush('Contact');
      await purge.flushAll(() => true);
      const [pending] = purge.pending();
      expect(pending!.ids).toHaveLength(MAX_HISTORY_PENDING);
      const [lines] = purge.result();
      expect((lines!.notRead ?? 0) + (lines!.notReached ?? 0)).toBe(MAX_HISTORY_PENDING + 2);
      expect(purge.sentence()).toContain('10000 of them at most');
    });
  });

  it('is nothing for a run that deletes none and writes nothing the org follows', () => {
    expect(historyPurgeOf(fakeOrg(), [], { deletes: false })).toBeUndefined();
    expect(historyPurgeOf(fakeOrg(), [], { deletes: true })?.result()).toEqual([]);
  });
});

describe('historyRunSentence', () => {
  it('says the lines deleted, refused, left and not reached, and nothing when none was asked', () => {
    expect(historyRunSentence([])).toBe('');
    expect(
      historyRunSentence([
        {
          objectApiName: 'Contact',
          historyObject: 'ContactHistory',
          trackedFields: ['Email'],
          deleted: 4,
          refused: 1,
          left: 1,
          notReached: 3,
        },
      ]),
    ).toBe(
      'Field history: 4 line(s) deleted for good (ContactHistory 4), 1 refused by the org, 1 left ' +
        'holding a value of a masked field. The history of 3 masked record(s) was not reached ' +
        'before the run stopped. Field Audit Trail, where the org keeps one, holds its own copy ' +
        'of such lines, which is not read.',
    );
  });

  const feed = { objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true as const };

  it('says the posts deleted, the comments with them, and those kept because people commented on them', () => {
    const purged = { ...feed, trackedFields: [], deleted: 5, refused: 0, left: 2, commented: 2 };
    expect(historyRunSentence([purged])).toBe(
      'Feed: 5 post(s) deleted for good (ContactFeed 5), 0 refused by the org, 2 left holding a ' +
        'value of a masked field, 2 of them because people commented on them.',
    );
    expect(historyRunSentence([{ ...purged, commented: 0, left: 0, commentsDeleted: 3 }])).toBe(
      'Feed: 5 post(s) deleted for good (ContactFeed 5), 3 comment(s) with them, 0 refused by ' +
        'the org, 0 left holding a value of a masked field.',
    );
  });

  it('says not known what the org would not read, never that none is left', () => {
    const none = { ...feed, trackedFields: [], deleted: 0, refused: 0, notRead: 3, unread: 'TIME' };
    expect(historyRunSentence([none])).toBe(
      'Feed: 0 post(s) deleted for good (ContactFeed 0), 0 refused by the org. Whether the feed ' +
        'of 3 masked record(s) still holds a value of a masked field is not known. The org said: ' +
        'TIME',
    );
    const lines = { ...none, feed: undefined, historyObject: 'ContactHistory', left: 1 };
    expect(historyRunSentence([lines])).toContain(
      '1 left holding a value of a masked field. Whether the history of 3 masked record(s)',
    );
  });

  it('names what it takes to delete them when the org refused some', () => {
    const refused = { ...feed, trackedFields: [], deleted: 0, refused: 1, left: 1, unread: 'no' };
    expect(historyRunSentence([refused])).toContain(
      'takes the "Modify All Data" permission, or "Moderate Chatter". The org said: no',
    );
  });

  it('says which posts the run made, and each reason once', () => {
    const left = (made: number, ...madeBecause: PostMadeFor[]) =>
      historyRunSentence([
        { ...feed, trackedFields: ['LastName'], left: 4, made, madeBecause },
        { ...feed, objectApiName: 'Lead', historyObject: 'LeadFeed', trackedFields: [], left: 0 },
      ]);
    expect(left(4, 'duplicate')).toContain(
      '(ContactFeed 4, LeadFeed 0): this run made them, because a duplicate rule refused',
    );
    expect(left(4, 'duplicate')).toMatch(
      / A run asked to delete the field history deletes them\.$/,
    );
    const some = left(3, 'character', 'held');
    expect(some).toContain('this run made 3 of them, because a value it wrote holds a character');
    expect(some).toContain(', and because it redacts a text only where nobody changed');
    expect(some).toMatch(/; the others say changes it did not make\. .* deletes them all\.$/);
  });

  it('says the posts a run left, and what deletes them', () => {
    expect(historyRunSentence([{ ...feed, trackedFields: ['LastName'], left: 4 }])).toBe(
      'Feed: 4 post(s) of the masked records still hold a value of a masked field (ContactFeed ' +
        '4): they say changes this run did not make. A run asked to delete the field ' +
        'history deletes them too.',
    );
  });

  it('says at least the posts counted before a stop, and how many records it did not come to', () => {
    const cut = { ...feed, trackedFields: ['LastName'], left: 4, atLeast: true as const };
    expect(historyRunSentence([{ ...cut, notRead: 200, stopped: true }])).toMatch(
      /^Feed: at least 4 post\(s\).*deletes them too\. The run stopped before it counted those of 200 masked record\(s\)\.$/,
    );
    expect(historyRunSentence([{ ...cut, notRead: 200, unread: 'QUERY_TIMEOUT.' }])).toMatch(
      / The org said: QUERY_TIMEOUT\.$/,
    );
  });

  it('says all of it in words a pipeline reads in the language of its page', () => {
    const kept = { ...feed, trackedFields: ['LastName'], left: 4 };
    const keysOf = (object: MaskingHistoryRunObject): string[] =>
      stepPieces(historyRunSentence([object])).pieces.flatMap(({ said }) =>
        typeof said === 'string'
          ? [`not worded: ${said}`]
          : said.map(({ key }) => key.replace('stepWords.feed.', '')),
      );
    const made = (count: number, why: PostMadeFor) =>
      keysOf({ ...kept, made: count, madeBecause: [why] });

    expect(keysOf(kept)).toEqual(['stillHold', 'madeByOthers', 'purgeTakesThem']);
    for (const why of ['refused', 'character', 'held', 'duplicate'] as const) {
      expect(made(4, why)).toEqual(['stillHold', 'madeByTheRun', 'purgeTakesThem']);
      expect(made(3, why)).toEqual(['stillHold', 'someByTheRun', 'theOthers', 'purgeTakesThem']);
    }
    expect(keysOf({ ...kept, atLeast: true, notRead: 200, stopped: true })).toEqual([
      'stillHoldAtLeast',
      'madeByOthers',
      'purgeTakesThem',
      'notCounted',
    ]);
    expect(keysOf({ ...kept, left: 0, notRead: 200, stopped: true })).toEqual([
      'unknown',
      'notCounted',
    ]);
  });
});
