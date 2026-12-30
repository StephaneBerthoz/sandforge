import { describe, expect, it } from 'vitest';

import {
  countTrackedPosts,
  deleteTrackedPosts,
  FEED_COUNT_POSTS,
  feedFieldNames,
  feedNotFollowed,
  feedOf,
} from './maskingFeed.js';
import { C1, C2, fakeOrg, idOf, POSTS, type Post } from './maskingHistory.fixtures.js';

const NAME = { historyObject: 'ContactFeed', names: ['FirstName', 'Name', 'LastName'] };

/** `count` tracked posts of a first name, one a contact, and the contacts. */
function manyPosts(count: number): { posts: Post[]; parents: string[] } {
  const parents = Array.from({ length: count }, (_, i) => idOf('003', i + 1));
  return {
    parents,
    posts: parents.map((parent, i) => ({
      ...{ Id: idOf('0D5', i + 1), parent },
      changes: [['Contact.FirstName', 'Ada', 'Lee']],
    })),
  };
}

describe('feedNotFollowed', () => {
  it('is of an object the org says it does not follow, and never one it did not say', () => {
    expect(feedNotFollowed({ feedEnabled: false })).toBe(true);
    expect(feedNotFollowed({ feedEnabled: true })).toBe(false);
    expect(feedNotFollowed({ name: 'Contact' })).toBe(false);
    expect(feedNotFollowed(undefined)).toBe(false);
  });
});

describe('feedOf', () => {
  const feeds = [{ childSObject: 'ContactFeed', field: 'ParentId', relationshipName: 'Feeds' }];

  it('names the feed of an object the org follows', () => {
    expect(feedOf({ feedEnabled: true, childRelationships: feeds })).toBe('ContactFeed');
  });

  it('names none of an object it does not, nor of a describe that says nothing of it', () => {
    expect(feedOf({ feedEnabled: false, childRelationships: feeds })).toBeUndefined();
    expect(feedOf({ childRelationships: feeds })).toBeUndefined();
    expect(feedOf({ feedEnabled: true, childRelationships: [] })).toBeUndefined();
    expect(feedOf(undefined)).toBeUndefined();
  });
});

describe('feedFieldNames', () => {
  it('names the fields of a person account as the posts say them, as the contact’s', () => {
    expect(
      feedFieldNames('Account', ['PersonEmail', 'Score__pc'], ['PersonEmail', 'Phone']),
    ).toEqual(['PersonEmail', 'Score__pc', 'Phone', 'Contact.Email', 'Contact.Score__c']);
  });

  it('adds nothing on another object, and leaves out a name a statement could not carry', () => {
    expect(feedFieldNames('Contact', ['Name'], ['PersonEmail', "a' OR"])).toEqual([
      'Name',
      'PersonEmail',
    ]);
  });
});

describe('countTrackedPosts', () => {
  it('counts the posts that hold a value of the fields, those commented on and those of another field too', async () => {
    const org = fakeOrg({ followed: true, posts: POSTS });
    expect(await countTrackedPosts(org, NAME, [C1, C2])).toEqual({
      rows: 3,
      commented: 1,
      withOtherFields: 1,
      fields: ['FirstName', 'LastName'],
    });
    // What a person wrote is not even read.
    expect(org.statements.every((s) => s.includes("Type = 'TrackedChange'"))).toBe(true);
  });

  it('reads the feed of the object for every record, a thousand posts at a time, and says at least past its bound', async () => {
    const { posts } = manyPosts(FEED_COUNT_POSTS + 500);
    const org = fakeOrg({ followed: true, posts });
    expect(await countTrackedPosts(org, NAME)).toMatchObject({
      rows: FEED_COUNT_POSTS,
      atLeast: true,
    });
    expect(org.statements).toHaveLength(2);
    expect(org.statements[0]).toContain("FROM ContactFeed WHERE Type = 'TrackedChange'");
    expect(org.statements.every((s) => s.endsWith('ORDER BY Id LIMIT 1000'))).toBe(true);
  });

  it('counts none for a change said without its values, as a long text is', async () => {
    const org = fakeOrg({
      followed: true,
      posts: [{ Id: idOf('0D5', 1), parent: C1, changes: [['Contact.FirstName', null, null]] }],
    });
    expect((await countTrackedPosts(org, NAME, [C1])).rows).toBe(0);
  });

  it('takes a field of a person account under the name of the contact’s, not one of the same name on the account', async () => {
    const names = feedFieldNames('Account', ['Score__pc'], ['Score__pc']);
    const org = fakeOrg({
      followed: true,
      posts: [
        { Id: idOf('0D5', 1), parent: C1, changes: [['Contact.Score__c', '1', '2']] },
        { Id: idOf('0D5', 2), parent: C1, changes: [['Account.Score__c', '1', '2']] },
      ],
    });
    expect((await countTrackedPosts(org, { historyObject: 'AccountFeed', names }, [C1])).rows).toBe(
      1,
    );
  });
});

describe('deleteTrackedPosts', () => {
  it('deletes the posts of the masked fields of the masked records, and keeps those people wrote or commented on', async () => {
    const org = fakeOrg({ followed: true, posts: POSTS });
    const purged = await deleteTrackedPosts(org, NAME, [C1, C2]);
    expect(purged).toMatchObject({
      ...{ deleted: 2, refused: 0, left: 1, commented: 1, commentsDeleted: 0 },
      ...{ notReached: [], fields: ['FirstName', 'LastName'] },
    });
    // The phone's own post, the one commented on, the person's, and the contact not masked.
    expect(org.posts.map((post) => post.Id)).toEqual([3, 4, 5, 6].map((n) => idOf('0D5', n)));
    expect(org.deletes.every(([object]) => object === 'FeedItem')).toBe(true);
  });

  it('deletes those commented on too when asked, and counts the comments that go with them', async () => {
    const org = fakeOrg({ followed: true, posts: POSTS });
    const purged = await deleteTrackedPosts(org, NAME, [C1, C2], { commented: true });
    expect(purged).toMatchObject({ deleted: 3, left: 0, commented: 0, commentsDeleted: 2 });
    expect(org.posts.map((post) => post.Id)).toEqual([3, 5, 6].map((n) => idOf('0D5', n)));
  });

  it('counts what the org refuses, with its words, and what is left', async () => {
    const org = fakeOrg({ followed: true, posts: POSTS, undeletable: [idOf('0D5', 1)] });
    expect(await deleteTrackedPosts(org, NAME, [C1])).toMatchObject({
      ...{ deleted: 0, refused: 1, left: 1, errors: ['insufficient access rights'] },
    });
  });

  it('says kept for its comments no post it was asked to delete and the org refused, whose reason is that refusal', async () => {
    const refused = {
      followed: true,
      posts: POSTS,
      undeletable: [4, 1].map((n) => idOf('0D5', n)),
    };
    expect(
      await deleteTrackedPosts(fakeOrg(refused), NAME, [C1, C2], { commented: true }),
    ).toMatchObject({
      ...{ deleted: 1, refused: 2, left: 2, commented: 0, errors: ['insufficient access rights'] },
    });
    // Not asked for, the one commented on is kept for its comments, and the other for the refusal.
    expect(await deleteTrackedPosts(fakeOrg(refused), NAME, [C1, C2])).toMatchObject({
      ...{ deleted: 1, refused: 1, left: 2, commented: 1 },
    });
  });

  it('deletes two hundred posts a call, and gives back the records a stop came before', async () => {
    const { posts, parents } = manyPosts(450);
    const org = fakeOrg({ followed: true, posts });
    const purged = await deleteTrackedPosts(org, NAME, parents, {
      stop: () => org.deletes.length >= 2,
    });
    expect(purged).toMatchObject({ deleted: 400, notReached: parents.slice(400) });
    expect(org.deletes.map((call) => call.length - 1)).toEqual([200, 200]);
  });

  it('gives back the records whose posts it could not read, with why, deletes none, and goes on', async () => {
    const { posts, parents } = manyPosts(450);
    const org = fakeOrg({
      ...{ followed: true, posts },
      feedRefused: (read) => (read === 1 ? 'QUERY_TIMEOUT' : undefined),
    });
    expect(await deleteTrackedPosts(org, NAME, parents)).toMatchObject({
      ...{ deleted: 250, refused: 0, left: 0, errors: [] },
      unread: { ids: parents.slice(0, 200), why: ['QUERY_TIMEOUT'] },
    });
  });

  it('knows what is left from the answers of its deletes when the count after them fails, and not without one', async () => {
    const countFails = {
      ...{ followed: true, posts: POSTS },
      feedRefused: (read: number) => (read > 1 ? 'QUERY_TIMEOUT' : undefined),
    };
    // One deleted, one kept for its comments: each answered, nothing is unknown.
    expect(await deleteTrackedPosts(fakeOrg(countFails), NAME, [C1, C2])).toMatchObject({
      ...{ deleted: 2, left: 1, commented: 1, errors: [], unread: { ids: [], why: [] } },
    });
    const org = fakeOrg({ ...countFails, deletesUnanswered: true });
    expect(await deleteTrackedPosts(org, NAME, [C1, C2])).toMatchObject({
      ...{ deleted: 0, refused: 0, left: 0, errors: [] },
      unread: { ids: [C1, C2], why: ['QUERY_TIMEOUT'] },
    });
  });

  it('counts again what a call that gave no answer may have deleted', async () => {
    const org = fakeOrg({ followed: true, posts: POSTS });
    const { destroy } = org;
    org.destroy = async (object, ids) => {
      await destroy(object, ids);
      throw new Error('socket hang up');
    };
    expect(await deleteTrackedPosts(org, NAME, [C1])).toMatchObject({ refused: 1, left: 0 });
  });
});
