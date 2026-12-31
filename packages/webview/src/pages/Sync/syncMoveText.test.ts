import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { moveText } from './syncMoveText';

describe('moveText', () => {
  it('names the lookup an object waits for', () => {
    expect(
      moveText(i18n.t, { objectApiName: 'Contact', after: 'Account', field: 'AccountId' }),
    ).toBe('Written after Account, which its AccountId names.');
  });

  it('says that a task waits for the ones the platform writes for its email', () => {
    const text = moveText(i18n.t, {
      objectApiName: 'Task',
      after: 'EmailMessageRelation',
      field: 'ActivityId',
      why: 'emailTasks',
    });
    expect(text).toContain('the platform writes the tasks of an email itself');
    expect(text).not.toContain('ActivityId');
  });

  it('says that a feed waits for what the platform posts to it', () => {
    const text = moveText(i18n.t, {
      objectApiName: 'FeedItem',
      after: 'EmailMessage',
      field: 'ParentId',
      why: 'feedPosts',
    });
    expect(text).toMatch(/^Written after EmailMessage/);
    expect(text).toContain('the platform posts');
    expect(text).not.toContain('ParentId');
  });
});
