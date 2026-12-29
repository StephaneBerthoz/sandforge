import { describe, expect, it } from 'vitest';
import { POST_COLUMNS, POST_OBJECT, unansweredPlatformPost } from './platformPosts.js';
import { realDescribe } from '../../test/realDescribes.js';

const post = (values: Record<string, unknown>): Record<string, unknown> => ({
  Id: '0D5000000000001AAA',
  Type: 'CreateRecordEvent',
  CommentCount: 0,
  LikeCount: 0,
  ...values,
});

describe('the posts Salesforce writes about a record', () => {
  it.each(['CreateRecordEvent', 'TrackedChange'])('tells a %s nobody answered', (Type) => {
    expect(unansweredPlatformPost(post({ Type }))).toBe(true);
  });

  it.each<[string, Record<string, unknown>]>([
    ['one commented', { CommentCount: 1 }],
    ['one liked', { LikeCount: 2 }],
    ['one read without its comments', { CommentCount: undefined }],
    ['one read without its likes', { LikeCount: null }],
    ['a change of status, which may hold words', { Type: 'ChangeStatusPost' }],
    ['a post a person wrote', { Type: 'TextPost' }],
    ['a file a person posted', { Type: 'ContentPost' }],
    ['a post of no type', { Type: null }],
  ])('leaves %s to whoever wrote it', (_what, values) => {
    expect(unansweredPlatformPost(post(values))).toBe(false);
  });

  it('reads columns a feed item holds in a real org', () => {
    const fields = realDescribe(POST_OBJECT)?.fields ?? {};
    for (const column of POST_COLUMNS) expect(Object.keys(fields)).toContain(column);
  });
});
