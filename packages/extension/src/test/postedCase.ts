/**
 * The source of a case whose feed holds what Salesforce posted by itself, its
 * creation and one post for each of its three emails, beside a post a person
 * wrote, with what people answered on one of each.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import type { FakeRow } from './fakeSoql.js';
import type { PostingTarget } from './postingTarget.js';

export const CASE = '500SRC000000001AAA';
const TASK_OF_AN_EMAIL = '00TSRC000000001AAA';
export const POST_OF_THE_CASE = '0D5SRC000000001AAA';
export const POSTS_OF_THE_EMAILS = [2, 3, 4].map((n) => `0D5SRC00000000${n}AAA`);
export const POST_OF_A_PERSON = '0D5SRC000000005AAA';

/** The rows of the source, by object; each call gives its own. */
export const postedCase = (): Record<string, FakeRow[]> => ({
  Case: [{ Id: CASE, Subject: 'Broken' }],
  Task: [
    {
      Id: TASK_OF_AN_EMAIL,
      TaskSubtype: 'Email',
      Subject: 'Email: Mail 1',
      Status: 'Completed',
      WhatId: CASE,
    },
  ],
  // The first names its task, and so goes in once that one has.
  EmailMessage: [1, 2, 3].map((n) => ({
    Id: `02sSRC00000000${n}AAA`,
    Subject: `Mail ${n}`,
    FromAddress: 'help@example.com',
    ParentId: CASE,
    ActivityId: n === 1 ? TASK_OF_AN_EMAIL : null,
  })),
  FeedItem: [
    { Id: POST_OF_THE_CASE, Type: 'CreateRecordEvent', Body: null, ParentId: CASE },
    ...POSTS_OF_THE_EMAILS.map((id): FakeRow => ({
      Id: id,
      Type: 'EmailMessageEvent',
      Body: null,
      ParentId: CASE,
    })),
    { Id: POST_OF_A_PERSON, Type: 'TextPost', Body: 'Called her back', ParentId: CASE },
  ],
  FeedComment: [
    {
      Id: '0D7SRC000000001AAA',
      CommentBody: 'Answered',
      FeedItemId: POSTS_OF_THE_EMAILS[1],
    },
    { Id: '0D7SRC000000002AAA', CommentBody: 'Thanks', FeedItemId: POST_OF_A_PERSON },
  ],
});

/** The feed of the copy when each entry stands there once, as `PostingTarget.feed` says it. */
export const EACH_ONCE = [
  'CreateRecordEvent',
  'EmailMessageEvent',
  'EmailMessageEvent',
  'EmailMessageEvent',
  'TextPost sent',
];

/** What the comments of the target hang from: a post it made itself, or one the run sent. */
export const answered = (target: PostingTarget): string[] =>
  target.tables['FeedComment']
    .map(
      ({ CommentBody: words, FeedItemId: post }) =>
        `${words} on ${target.isItsOwn(post) ? "the platform's" : "the run's"}`,
    )
    .sort();

/** {@link answered}, when each hangs from the post it hangs from in the source. */
export const ANSWERED_AS_READ = ["Answered on the platform's", "Thanks on the run's"];
