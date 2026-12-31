/**
 * The source of a case whose feed holds what Salesforce posted by itself, its
 * creation and one post for each of its three emails, beside a post a person
 * wrote, with what people answered on the first and the last of the emails and
 * on that one.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import type { FakeRow } from './fakeSoql.js';
import type { PostingTarget } from './postingTarget.js';

export const CASE = '500SRC000000001AAA';
const TASK_OF_AN_EMAIL = '00TSRC000000001AAA';
const EMAILS = [1, 2, 3].map((n) => `02sSRC00000000${n}AAA`);
export const POST_OF_THE_CASE = '0D5SRC000000001AAA';
export const POSTS_OF_THE_EMAILS = [2, 3, 4].map((n) => `0D5SRC00000000${n}AAA`);
export const POST_OF_A_PERSON = '0D5SRC000000005AAA';

/** The email each post of one tells of. */
export const EMAIL_OF: ReadonlyMap<string, string> = new Map(
  POSTS_OF_THE_EMAILS.map((post, at) => [post, EMAILS[at]]),
);

/** How the case of the source differs from the one described above. */
export interface PostedCaseOver {
  /** The posts its feed has lost, with what was answered on them. */
  readonly without?: readonly string[];
  /** Set when its emails came in one second: an hour apart otherwise. */
  readonly atOnce?: boolean;
  /** Which of its emails, from 1, holds an address the target refuses it for: it goes again without. */
  readonly badAddress?: number;
}

/** One of its emails refused at first, and sent again after the others. */
export const ONE_SENT_AGAIN: PostedCaseOver = { badAddress: 2 };

/** The post of its first email gone, and what was answered on it. */
export const ONE_POST_GONE: PostedCaseOver = { without: [POSTS_OF_THE_EMAILS[0]] };

/** The post of its second email gone, where nothing else tells its emails from one another. */
export const NOT_TOLD: PostedCaseOver = { without: [POSTS_OF_THE_EMAILS[1]], atOnce: true };

/** The rows of the source, by object; each call gives its own. */
export function postedCase(over: PostedCaseOver = {}): Record<string, FakeRow[]> {
  const { without = [], atOnce, badAddress } = over;
  /** When an email came in, and its post, a second after. */
  const cameAt = (email: number, seconds: number): string =>
    `2026-05-04T${String(atOnce ? 8 : 8 + email).padStart(2, '0')}:00:0${seconds}.000+0000`;
  return {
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
    // The first names its task, and so goes in once that one has: after the two others.
    EmailMessage: EMAILS.map((id, at) => ({
      Id: id,
      Subject: `Mail ${at + 1}`,
      FromAddress: 'help@example.com',
      CcAddress: at + 1 === badAddress ? 'someone' : null,
      ParentId: CASE,
      ActivityId: at === 0 ? TASK_OF_AN_EMAIL : null,
      CreatedDate: cameAt(at, 0),
    })),
    FeedItem: [
      { Id: POST_OF_THE_CASE, Type: 'CreateRecordEvent', Body: null, ParentId: CASE },
      ...POSTS_OF_THE_EMAILS.map((id, at): FakeRow => ({
        Id: id,
        Type: 'EmailMessageEvent',
        Body: null,
        ParentId: CASE,
        CreatedDate: cameAt(at, 1),
      })),
      { Id: POST_OF_A_PERSON, Type: 'TextPost', Body: 'Called her back', ParentId: CASE },
    ].filter(({ Id: id }) => !without.includes(String(id))),
    FeedComment: [
      { Id: '0D7SRC000000001AAA', CommentBody: 'Answered', FeedItemId: POSTS_OF_THE_EMAILS[0] },
      { Id: '0D7SRC000000002AAA', CommentBody: 'Closed', FeedItemId: POSTS_OF_THE_EMAILS[2] },
      { Id: '0D7SRC000000003AAA', CommentBody: 'Thanks', FeedItemId: POST_OF_A_PERSON },
    ].filter(({ FeedItemId: post }) => !without.includes(String(post))),
  };
}

/** The feed of the copy when each entry stands there once, as `PostingTarget.feed` says it. */
export const EACH_ONCE = [
  'CreateRecordEvent',
  'EmailMessageEvent',
  'EmailMessageEvent',
  'EmailMessageEvent',
  'TextPost sent',
];

/** The emails of the target, in the order they were written there. */
export const writtenInTurn = (target: PostingTarget): string[] =>
  target.tables['EmailMessage'].map(({ Subject: subject }) => String(subject));

/** What {@link writtenInTurn} says of a writer that keeps the first back until its task is in. */
export const FIRST_ONE_LAST = ['Mail 2', 'Mail 3', 'Mail 1'];

/**
 * What the comments of the target hang from: a post it made itself, by what
 * that one tells of, or one the run sent.
 */
export const answered = (target: PostingTarget): string[] =>
  target.tables['FeedComment']
    .map(
      ({ CommentBody: words, FeedItemId: post }) =>
        `${words} on ${target.tellsOf(post) ?? "one of the run's"}`,
    )
    .sort();

/** {@link answered}, when each hangs from the post it hangs from in the source. */
export const ANSWERED_AS_READ = [
  'Answered on Mail 1',
  'Closed on Mail 3',
  "Thanks on one of the run's",
];

/** The same, of a case of {@link ONE_POST_GONE}. */
export const ANSWERED_WITHOUT_THE_FIRST = ANSWERED_AS_READ.slice(1);

/** The same, of a case of {@link NOT_TOLD}: each comment went with the post read, sent. */
export const ANSWERED_NOT_TOLD = [
  "Answered on one of the run's",
  "Closed on one of the run's",
  "Thanks on one of the run's",
];
