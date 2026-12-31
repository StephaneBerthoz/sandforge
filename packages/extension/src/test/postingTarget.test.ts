import { describe, expect, it } from 'vitest';

import { PostingTarget } from './postingTarget.js';

describe('PostingTarget', () => {
  it('posts a case and each of its emails to its feed, and nothing of an account', () => {
    const target = new PostingTarget();

    target.insert('Account', [{ Name: 'Acme' }]);
    const [broken] = target.insert('Case', [{ Subject: 'Broken' }]);
    target.insert('EmailMessage', [
      { Subject: 'Re: broken', ParentId: broken.id },
      { Subject: 'On no case' },
    ]);

    expect(target.feed()).toEqual(['CreateRecordEvent', 'EmailMessageEvent']);
    expect(
      target
        .query(`SELECT Id FROM FeedItem WHERE ParentId IN ('${broken.id}')`)
        .every(({ Id: id }) => target.isItsOwn(id)),
    ).toBe(true);
  });

  it('says which email a post of its own tells of, and of none it was sent', () => {
    const target = new PostingTarget();
    const [broken] = target.insert('Case', [{ Subject: 'Broken' }]);
    const mail = (subject: string) => ({ Subject: subject, ParentId: broken.id });
    target.insert('EmailMessage', [mail('Mail 2'), mail('Mail 1')]);
    target.insert('FeedItem', [{ Type: 'EmailMessageEvent', ParentId: broken.id }]);

    expect(target.tables['FeedItem'].map(({ Id: id }) => target.tellsOf(id))).toEqual([
      'Broken',
      'Mail 2',
      'Mail 1',
      undefined,
    ]);
  });

  it('keeps a post it is sent beside its own, and posts nothing of what it does not follow', () => {
    const target = new PostingTarget();
    target.follows = false;
    const [broken] = target.insert('Case', [{ Subject: 'Broken' }]);

    target.insert('FeedItem', [{ Type: 'CreateRecordEvent', ParentId: broken.id }]);

    expect(target.feed()).toEqual(['CreateRecordEvent sent']);
  });

  it('answers no read of its feed when it is told so', () => {
    const target = new PostingTarget();
    target.feedRefusedWith = 'FeedItem requires a filter by Id';

    expect(() => target.query("SELECT Id FROM FeedItem WHERE Type = 'TextPost'")).toThrow(
      'FeedItem requires a filter by Id',
    );
  });
});
