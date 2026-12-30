import { describe, expect, it } from 'vitest';
import { readBackOrg } from '../../test/readBackOrg.js';
import type { SoqlRow } from '../../test/memorySoql.js';
import { isExcludedFromCopy, isNeverCopiedWhenPicked } from './excludedObjects.js';
import { companionsAmong, createdInTheWindow, type CompanionsAsked } from './platformCompanions.js';

const USER = '005000000000001AAA';
const OTHER = '005000000000002AAA';
const AT = '2026-10-01T09:55:00.000+0000';
const LATER = '2026-10-01T09:56:30.000+0000';
const WINDOW = {
  from: Date.parse('2026-10-01T09:50:00Z'),
  to: Date.parse('2026-10-01T10:00:00Z'),
};
/** A record id of the fake target: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const [EMAIL, OTHER_EMAIL] = [id('02s', 1), id('02s', 2)];
const [KIM, LEE, MAX] = [id('003', 1), id('003', 2), id('003', 3)];
const CASE = id('500', 1);
const OF_KIM = id('00T', 1);

const made = (by = USER, at = AT) => ({ CreatedById: by, CreatedDate: at });
const task = (n: number, who: string | null, more: SoqlRow = {}): SoqlRow => ({
  Id: id('00T', n),
  WhoId: who,
  WhatId: CASE,
  Subject: 'Email: Re: broken',
  TaskSubtype: 'Email',
  ...made(),
  ...more,
});
const tie = (n: number, email: string, who: string | null, at = AT): SoqlRow => ({
  Id: id('0CZ', n),
  EmailMessageId: email,
  RelationId: who,
  SystemModstamp: at,
  ...made(USER, at),
});

describe('companionsAmong', () => {
  const asked = (
    objectApiName: string,
    more: number,
    records: Record<string, string[]>,
    known: string[] = records[objectApiName] ?? [],
    ownPosts?: Record<string, number>,
  ): CompanionsAsked => ({
    objectApiName,
    more,
    user: USER,
    window: WINDOW,
    ofTheRun: (object) => records[object] ?? [],
    everyRecord: () => Object.values(records).flat(),
    known: new Set(known.map((one) => one.slice(0, 15))),
    ...(ownPosts ? { ownPosts: new Map(Object.entries(ownPosts)) } : {}),
  });
  const post = (n: number, type: string, parent = CASE, by = made()): SoqlRow => ({
    Id: id('0D5', n),
    ParentId: parent,
    Type: type,
    ...by,
  });
  const EMAILS = [EMAIL, OTHER_EMAIL];
  const emails = [
    { Id: EMAIL, ParentId: CASE, ActivityId: null },
    { Id: OTHER_EMAIL, ParentId: CASE, ActivityId: null },
  ];

  it('asks nothing of a run whose counts agree', async () => {
    const org = readBackOrg({ tables: {} });

    expect(await companionsAmong(org, asked('FeedItem', 0, {}))).toEqual({ records: 0 });
    expect(org.asked).toEqual([]);
  });

  it('counts one post an email of a case, and leaves one more than its emails', async () => {
    const org = readBackOrg({
      tables: {
        EmailMessage: emails,
        FeedItem: [1, 2, 3].map((n) => post(n, 'EmailMessageEvent')),
      },
    });

    expect(await companionsAmong(org, asked('FeedItem', 3, { EmailMessage: EMAILS }))).toEqual({
      records: 2,
      moreByType: { EmailMessageEvent: 1 },
    });
  });

  it('expects no post of an email on no case', async () => {
    const org = readBackOrg({
      tables: {
        EmailMessage: [{ ...emails[0], ParentId: null }],
        FeedItem: [post(1, 'EmailMessageEvent')],
      },
    });

    expect(await companionsAmong(org, asked('FeedItem', 1, { EmailMessage: [EMAIL] }))).toEqual({
      records: 0,
      moreByType: { EmailMessageEvent: 1 },
    });
  });

  it('counts the run’s own posts of a type apart from those the platform added', async () => {
    // The run copied a post of the source dated in its window, of the same type.
    const org = readBackOrg({
      tables: {
        EmailMessage: emails,
        FeedItem: [1, 2, 3].map((n) => post(n, 'EmailMessageEvent')),
      },
    });

    expect(
      await companionsAmong(
        org,
        asked('FeedItem', 2, { EmailMessage: EMAILS, FeedItem: [id('0D5', 1)] }, undefined, {
          EmailMessageEvent: 1,
        }),
      ),
    ).toEqual({ records: 2 });
  });

  it.each([
    ['CaseCommentPost', { CaseComment: [id('00a', 1)] }],
    ['AttachArticleEvent', { CaseArticle: [id('0gC', 1)] }],
    ['ActivityEvent', { Task: [OF_KIM] }],
    ['ActivityEvent', { Event: [id('00U', 1)] }],
    ['ContentPost', { ContentDocument: [id('069', 1)] }],
  ])('counts one %s for the record it is posted for, %o', async (type, records) => {
    const org = readBackOrg({ tables: { FeedItem: [post(1, type), post(2, type)] } });

    expect(await companionsAmong(org, asked('FeedItem', 2, records))).toEqual({
      records: 1,
      moreByType: { [type]: 1 },
    });
    expect(await companionsAmong(org, asked('FeedItem', 2, { Case: [CASE] }))).toEqual({
      records: 0,
      moreByType: { [type]: 2 },
    });
  });

  it('counts the posts of a change of the run’s records, and of no other', async () => {
    const org = readBackOrg({
      tables: {
        FeedItem: [
          post(1, 'TrackedChange'),
          post(2, 'ChangeStatusPost'),
          post(3, 'TrackedChange', id('500', 9)),
        ],
      },
    });

    expect(await companionsAmong(org, asked('FeedItem', 3, { Case: [CASE] }))).toEqual({
      records: 2,
      moreByType: { TrackedChange: 1 },
    });
  });

  it('names what somebody posted by its type', async () => {
    const org = readBackOrg({
      tables: {
        FeedItem: [post(1, 'CallLogPost'), post(2, 'TextPost'), post(3, 'CreateRecordEvent')],
      },
    });

    expect(await companionsAmong(org, asked('FeedItem', 2, { Case: [CASE] }))).toEqual({
      records: 0,
      moreByType: { CallLogPost: 1, TextPost: 1 },
    });
  });

  it('explains nothing the target will not count, and names nothing it will not group', async () => {
    const holds = {
      EmailMessage: emails,
      FeedItem: [1, 2, 3].map((n) => post(n, 'EmailMessageEvent')),
    };
    const refusing = (words: string) =>
      readBackOrg({
        tables: holds,
        refuses: (soql) => (soql.includes(words) ? 'MALFORMED_QUERY' : undefined),
      });
    const sought = asked('FeedItem', 3, { EmailMessage: EMAILS });

    expect(await companionsAmong(refusing('GROUP BY'), sought)).toEqual({ records: 2 });
    expect(await companionsAmong(refusing('FROM FeedItem'), sought)).toEqual({ records: 0 });
  });

  it('says why what is left is not known where the target does not answer', async () => {
    const cut = (words: string) =>
      readBackOrg({
        tables: {
          EmailMessage: emails,
          FeedItem: [1, 2].map((n) => post(n, 'EmailMessageEvent')),
          Contact: [],
        },
        refuses: (soql) => (soql.includes(words) ? 'socket hang up' : undefined),
      });
    const posts = asked('FeedItem', 2, { EmailMessage: EMAILS });

    expect(await companionsAmong(cut('FROM EmailMessage'), posts)).toEqual({
      records: 0,
      unread: 'socket hang up',
    });
    expect(
      await companionsAmong(
        cut('FROM AccountContactRelation'),
        asked('AccountContactRelation', 1, { Contact: [KIM] }),
      ),
    ).toEqual({ records: 0, unread: 'socket hang up' });
  });

  it('counts a contact’s direct relation to its account, once', async () => {
    const relation = (n: number, contact: string, direct: boolean, by = made()): SoqlRow => ({
      Id: id('07k', n),
      AccountId: id('001', 1),
      ContactId: contact,
      IsDirect: direct,
      ...by,
    });
    const org = readBackOrg({
      tables: {
        AccountContactRelation: [
          relation(1, KIM, true),
          relation(2, LEE, true),
          // Written by the run, by another user, of a contact not the run's.
          relation(3, KIM, false),
          relation(4, LEE, true, made(OTHER)),
          relation(5, MAX, true),
        ],
      },
    });
    const sought = asked('AccountContactRelation', 4, { Contact: [KIM, LEE] }, [id('07k', 2)]);

    expect(await companionsAmong(org, sought)).toEqual({ records: 1 });
  });

  const OPPORTUNITY = id('006', 1);
  /** The opportunity a row is under, as a statement reads it through its lookup. */
  const its = { Opportunity: { ...made(), OwnerId: USER }, OpportunityId: OPPORTUNITY };

  it('counts the contact role made with its opportunity, and one alone', async () => {
    const role = (n: number, by = made()): SoqlRow => ({
      Id: id('00K', n),
      ContactId: KIM,
      ...its,
      ...by,
    });
    const org = readBackOrg({
      tables: { OpportunityContactRole: [role(1), role(2), role(3, made(USER, LATER))] },
    });

    expect(
      await companionsAmong(
        org,
        asked('OpportunityContactRole', 3, { Opportunity: [OPPORTUNITY] }),
      ),
    ).toEqual({ records: 1 });
  });

  it.each([
    ['OpportunityTeamMember', 'UserId'],
    ['OpportunitySplit', 'SplitOwnerId'],
  ])('counts the %s of an opportunity’s owner made with it', async (object, user) => {
    const row = (n: number, of: string, by = made()): SoqlRow => ({
      Id: id('00q', n),
      [user]: of,
      ...its,
      ...by,
    });
    const org = readBackOrg({
      tables: { [object]: [row(1, USER), row(2, OTHER), row(3, USER, made(USER, LATER))] },
    });

    expect(await companionsAmong(org, asked(object, 3, { Opportunity: [OPPORTUNITY] }))).toEqual({
      records: 1,
    });
  });

  it('counts the contact of a person account of the run', async () => {
    const ACCOUNT = id('001', 1);
    const org = readBackOrg({
      tables: {
        Account: [
          { Id: ACCOUNT, IsPersonAccount: true, PersonContactId: KIM },
          { Id: id('001', 2), IsPersonAccount: true, PersonContactId: LEE },
        ],
        Contact: [KIM, LEE].map((contact) => ({ Id: contact, ...made() })),
      },
    });

    expect(await companionsAmong(org, asked('Contact', 2, { Account: [ACCOUNT] }))).toEqual({
      records: 1,
    });
  });

  it.each([
    ['TaskRelation', 'TaskId', 'Task', '00T'],
    ['EventRelation', 'EventId', 'Event', '00U'],
  ])('counts the %s to the who of an activity of the run', async (object, activity, of, prefix) => {
    const [ONE, NONE] = [id(prefix, 1), id(prefix, 2)];
    const relation = (n: number, to: string, on = ONE): SoqlRow => ({
      Id: id('0RT', n),
      [activity]: on,
      RelationId: to,
      ...made(),
    });
    const org = readBackOrg({
      tables: {
        [of]: [
          { Id: ONE, WhoId: KIM },
          { Id: NONE, WhoId: null },
        ],
        // Another person's is one the run writes, or somebody does.
        [object]: [relation(1, KIM), relation(2, LEE), relation(3, LEE, NONE)],
      },
    });

    expect(await companionsAmong(org, asked(object, 3, { [of]: [ONE, NONE] }))).toEqual({
      records: 1,
    });
  });

  it('counts the tasks Salesforce made for an email the source holds none of, one a person', async () => {
    const org = readBackOrg({
      tables: {
        EmailMessage: [{ Id: EMAIL, ActivityId: OF_KIM, ParentId: CASE }],
        EmailMessageRelation: [tie(1, EMAIL, KIM), tie(2, EMAIL, LEE)],
        Task: [
          task(1, KIM),
          task(2, LEE),
          // Twice for the same person; typed by hand later; of nobody the email is tied to.
          task(3, LEE),
          task(4, LEE, made(USER, LATER)),
          task(5, MAX),
        ],
      },
    });

    // The run took the first for its source's: the second alone is left.
    expect(
      await companionsAmong(org, asked('Task', 4, { EmailMessage: [EMAIL], Task: [OF_KIM] })),
    ).toEqual({ records: 1 });
    // It took none: the two are.
    expect(await companionsAmong(org, asked('Task', 5, { EmailMessage: [EMAIL] }))).toEqual({
      records: 2,
    });
  });

  it('explains nothing of an object the platform writes with no other, nor what the target refuses', async () => {
    const org = readBackOrg({ tables: { Lead: [{ Id: id('00Q', 1), ...made() }] } });

    expect(await companionsAmong(org, asked('Lead', 1, {}))).toEqual({ records: 0 });
    expect(org.asked).toEqual([]);
    expect(await companionsAmong(org, asked('Contact', 1, { Account: [id('001', 1)] }))).toEqual({
      records: 0,
    });
  });
});

describe('createdInTheWindow', () => {
  it('compares to the second, and says nothing of a row without its creator or its date', () => {
    const to = Date.parse('2026-10-01T10:00:00.100Z');
    const row = (at: string) => made(USER, at);

    expect(createdInTheWindow(row('2026-10-01T10:00:00.900+0000'), USER, { ...WINDOW, to })).toBe(
      true,
    );
    expect(createdInTheWindow(row('2026-10-01T10:00:01.000+0000'), USER, { ...WINDOW, to })).toBe(
      false,
    );
    expect(createdInTheWindow({ CreatedById: USER }, USER, WINDOW)).toBeUndefined();
  });
});

/**
 * What the platform writes with a record of an object no copy writes is never
 * counted against a run: a verification counts the objects of its records.
 */
describe('what no copy writes', () => {
  it.each([
    'EntitySubscription',
    'CaseHistory',
    'CaseHistory2',
    'OpportunityHistory',
    'OpportunityFieldHistory',
    'AccountFeed',
  ])('%s is in no run', (object) => {
    expect(isExcludedFromCopy(object)).toBe(true);
    expect(isNeverCopiedWhenPicked(object)).toBe(true);
  });
});
