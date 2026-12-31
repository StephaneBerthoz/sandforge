import { describe, expect, it } from 'vitest';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { linkFeedPostsOfTheLoad } from './loadFeedPosts.js';

const CASE = '500TGT000000001AAA';
const EMAIL = '02sTGT000000001AAA';
const POST = '0D5TGT000000001AAA';

const post = (n: number, type: string, more: Record<string, unknown> = {}) => ({
  referenceId: `FeedItem-${n}`,
  fields: { Type: type, ParentId: 'Case-1', ...more },
});

/** A load that wrote a case and its email, over a target that holds `FeedItem`. */
function load(
  posts: ReturnType<typeof post>[],
  FeedItem: FakeRow[],
  reused = new Set<string>(),
  emails = ['EmailMessage-1'],
) {
  const mapping = new Map([
    ['Case-1', CASE],
    ['EmailMessage-1', EMAIL],
  ]);
  const withTheirRecord = new Map<string, string>();
  const said = linkFeedPostsOfTheLoad({
    dataset: {
      objects: [
        { objectApiName: 'FeedItem', records: posts },
        {
          objectApiName: 'EmailMessage',
          records: emails.map((referenceId) => ({ referenceId, fields: { ParentId: 'Case-1' } })),
        },
      ],
    },
    posts,
    mapping,
    reused,
    withTheirRecord,
    query: async (soql) =>
      selectRows({ FeedItem, EmailMessage: [{ Id: EMAIL, ParentId: CASE }] }, soql),
  });
  return { said, mapping, reused, withTheirRecord };
}
const there: FakeRow = {
  Id: POST,
  Type: 'EmailMessageEvent',
  ParentId: CASE,
  CreatedDate: '2026-05-04T08:09:01.000+0000',
};

describe('linkFeedPostsOfTheLoad', () => {
  it('links a post to the one the platform wrote, which goes with its case', async () => {
    const { said, mapping, reused, withTheirRecord } = load(
      [post(1, 'EmailMessageEvent'), post(2, 'TextPost', { Body: 'Hello' })],
      [there],
    );

    expect(await said).toBe('1 written by the platform with the record or the email they tell of');
    expect(mapping.get('FeedItem-1')).toBe(POST);
    expect([...reused]).toEqual(['FeedItem-1']);
    expect([...withTheirRecord]).toEqual([['FeedItem-1', 'Case-1']]);
    expect(mapping.has('FeedItem-2')).toBe(false);
  });

  it('sends a post of a dataset that does not say which of two emails it tells of, and says so', async () => {
    const two = ['EmailMessage-1', 'EmailMessage-2'];
    const { said, reused } = load([post(1, 'EmailMessageEvent')], [there], new Set(), two);

    expect(await said).toBe(
      '1 went as read, with the comments left on them, and may stand beside the posts ' +
        'Salesforce wrote: which email, comment, activity or article each tells of could not be told',
    );
    expect(reused.size).toBe(0);
  });

  it('says nothing where the platform wrote none, or where an earlier load has the post', async () => {
    expect(await load([post(1, 'CreateRecordEvent')], []).said).toBeUndefined();
    const again = load([post(1, 'EmailMessageEvent')], [there], new Set(['FeedItem-1']));
    expect(await again.said).toBeUndefined();
    expect(again.mapping.has('FeedItem-1')).toBe(false);
  });
});
