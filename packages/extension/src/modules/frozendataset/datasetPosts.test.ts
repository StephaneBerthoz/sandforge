import { describe, expect, it } from 'vitest';
import { PostsOfTheDataset, postsToldIn } from './datasetPosts.js';
import type { FrozenDataset } from './types.js';

const CASE = '500SRC000000001AAA';
const EMAILS = ['02sSRC000000001AAA', '02sSRC000000002AAA'];
const POSTS = ['0D5SRC000000001AAA', '0D5SRC000000002AAA'];
const at = (hour: number): string => `2026-05-04T0${hour}:00:00.000+0000`;

/** The rows of a case with two emails, their references given in another order than they came in. */
function dataset(emails = EMAILS): PostsOfTheDataset {
  const posts = new PostsOfTheDataset();
  POSTS.forEach((id, n) =>
    posts.add('FeedItem', id, `FeedItem-00000${n + 1}`, {
      Type: 'EmailMessageEvent',
      ParentId: CASE,
      CreatedDate: at(n),
    }),
  );
  posts.add('FeedItem', '0D5SRC000000003AAA', 'FeedItem-000003', {
    Type: 'TextPost',
    ParentId: CASE,
    CreatedDate: at(0),
  });
  emails.forEach((id, n) =>
    posts.add('EmailMessage', id, `EmailMessage-00000${2 - n}`, {
      ParentId: CASE,
      CreatedDate: at(n),
    }),
  );
  return posts;
}

describe('PostsOfTheDataset', () => {
  it('says which email of the dataset each post tells of, by its reference', () => {
    const posts = dataset();

    expect(posts.of(POSTS[0])).toEqual({ tellsOf: 'EmailMessage-000002' });
    expect(posts.of(POSTS[1].slice(0, 15))).toEqual({ tellsOf: 'EmailMessage-000001' });
  });

  it('says that it cannot, and nothing of a record that is no such post', () => {
    expect(dataset(EMAILS.slice(0, 1)).of(POSTS[1])).toEqual({ tellsOf: null });
    expect(dataset().of('0D5SRC000000003AAA')).toEqual({});
    expect(dataset().of(EMAILS[0])).toEqual({});
  });
});

describe('postsToldIn', () => {
  const post = (n: number, parent: string, tellsOf?: string | null) => ({
    referenceId: `FeedItem-${n}`,
    fields: { Type: 'EmailMessageEvent', ParentId: parent, CreatedDate: '' },
    ...(tellsOf === undefined ? {} : { tellsOf }),
  });
  const email = (n: number, parent: string) => ({
    referenceId: `EmailMessage-${n}`,
    fields: { ParentId: parent, CreatedDate: at(n) },
  });
  const objects = (
    posts: ReturnType<typeof post>[],
    emails: ReturnType<typeof email>[],
  ): Pick<FrozenDataset, 'objects'> => ({
    objects: [
      { objectApiName: 'FeedItem', records: posts },
      { objectApiName: 'EmailMessage', records: emails },
    ],
  });

  it('goes by what the dataset kept of each', () => {
    const told = postsToldIn(
      objects(
        [post(1, 'Case-1', 'EmailMessage-2'), post(2, 'Case-1', 'EmailMessage-1')],
        [email(1, 'Case-1'), email(2, 'Case-1')],
      ),
    );

    expect([...told]).toEqual([
      ['FeedItem-1', 'EmailMessage-2'],
      ['FeedItem-2', 'EmailMessage-1'],
    ]);
  });

  it('takes the only email under a case with one post, unless the dataset says it cannot be told', () => {
    const only = [email(1, 'Case-1')];

    expect([...postsToldIn(objects([post(1, 'Case-1')], only))]).toEqual([
      ['FeedItem-1', 'EmailMessage-1'],
    ]);
    expect(postsToldIn(objects([post(1, 'Case-1', null)], only)).size).toBe(0);
  });

  it('says nothing of two emails under one case, in a dataset that did not keep it', () => {
    const told = postsToldIn(
      objects([post(1, 'Case-1'), post(2, 'Case-1')], [email(1, 'Case-1'), email(2, 'Case-1')]),
    );

    expect(told.size).toBe(0);
  });
});
