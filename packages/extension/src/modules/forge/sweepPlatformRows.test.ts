import { describe, expect, it } from 'vitest';

import {
  CHANGE_POSTS,
  platformLinksReached,
  platformPostAmong,
  platformPostsIn,
  platformWritten,
  postedWithRunsWrite,
  postsReadAsPlatforms,
  runsChangeOf,
  type PlatformRow,
} from './sweepPlatformRows.js';
import type { SweepAnchor } from './sweepTies.js';

const USER = '005000000000001';
const COLLEAGUE = '005000000000002';
const CASE = '500000000000001';
const CREATED_CASE = '500000000000002';
const DATED_CASE = '500000000000003';
const FIRST = Date.parse('2026-12-13T11:21:30.000Z');
const LAST = Date.parse('2026-12-13T11:21:38.000Z');

/** A row read, its lookups by key. */
const row = (
  id: string,
  references: Array<[string, string]> = [],
  flags: Partial<PlatformRow> = {},
): PlatformRow => ({
  id,
  references: references.map(([field, key]) => ({ field, key })),
  ...flags,
});

describe('platformWritten', () => {
  it('tells a person account’s contact, the post of a creation and the post of the run’s change from the rest', () => {
    expect(platformWritten({ personContact: true })).toBe(true);
    expect(platformWritten({ recordCreatedPost: true })).toBe(true);
    expect(platformWritten({ runChangePost: true })).toBe(true);
    expect(platformWritten({})).toBe(false);
  });

  it('names the two posts the platform writes as an update goes in', () => {
    expect([...CHANGE_POSTS].sort()).toEqual(['ChangeStatusPost', 'TrackedChange']);
  });
});

describe('postsReadAsPlatforms', () => {
  it('reads as the platform’s, on the object of a call the run stopped during, the tracked change alone, which no call inserts', () => {
    const every = ['ChangeStatusPost', 'CreateRecordEvent', 'TrackedChange'];
    expect([...postsReadAsPlatforms('FeedItem')].sort()).toEqual(every);
    expect([...postsReadAsPlatforms('FeedItem', ['Contact'])].sort()).toEqual(every);
    expect([...postsReadAsPlatforms('FeedItem', ['Contact', 'feeditem'])]).toEqual([
      'TrackedChange',
    ]);
  });
});

describe('platformPostsIn and platformPostAmong', () => {
  it('say of a call of feed items which posts the platform writes too it sent, and of a post read whether it is the platform’s', () => {
    expect(platformPostsIn('Task', [{ Type: 'CreateRecordEvent' }])).toBeUndefined();
    expect(platformPostsIn('FeedItem', [{ Type: 'TextPost' }, {}])).toEqual([]);
    expect(
      platformPostsIn('FeedItem', [{ Type: 'ChangeStatusPost' }, { Type: 'TrackedChange' }]),
    ).toEqual(['ChangeStatusPost']);

    const sent = new Set(['ChangeStatusPost']);
    const platforms = (type?: string) => platformPostAmong({ Type: type }, sent);
    expect(platforms('CreateRecordEvent')).toBe(true);
    expect(platforms('TrackedChange')).toBe(true);
    expect(platforms('ChangeStatusPost')).toBe(false);
    expect(platforms('TextPost')).toBe(false);
    expect(platforms()).toBe(false);
  });
});

describe('platformLinksReached', () => {
  it('names the platform’s rows a row it may take reaches through them alone, and none of the others', () => {
    const contact = row('003000000000001AAA', [['AccountId', '001000000000001']], {
      personContact: true,
    });
    const post = row('0D5000000000001AAA', [['ParentId', '003000000000001']], {
      recordCreatedPost: true,
    });
    const alone = row('003000000000002AAA', [['AccountId', '001000000000002']], {
      personContact: true,
    });
    // A flow's comment on the post of the contact's creation: two links down.
    const comment = row('0D7000000000001AAA', [['FeedItemId', '0D5000000000001']]);

    const reached = platformLinksReached(
      new Map([
        ['Contact', [contact, alone]],
        ['FeedItem', [post]],
        ['FeedComment', [comment]],
      ]),
    );

    expect([...reached].sort()).toEqual(['003000000000001', '0D5000000000001']);
  });

  it('reaches nothing when nothing of the platform’s was found, and ends on a cycle', () => {
    expect(platformLinksReached(new Map([['Task', [row('00T000000000001AAA')]]])).size).toBe(0);
    const a = row('0D5000000000001AAA', [['ParentId', '0D5000000000002']], { runChangePost: true });
    const b = row('0D5000000000002AAA', [['ParentId', '0D5000000000001']], { runChangePost: true });
    const task = row('00T000000000001AAA', [['WhatId', '0D5000000000001']]);

    expect(platformLinksReached(new Map([['X', [a, b, task]]])).size).toBe(2);
  });
});

describe('runsChangeOf', () => {
  const anchors = new Map<string, SweepAnchor>([
    // Written over by a Sync run, whose writes are dated by the run's span.
    [CASE, { kind: 'overwritten', from: Number.NaN, to: Number.NaN }],
    [CREATED_CASE, { kind: 'created', from: FIRST + 1_000, to: FIRST + 1_000 }],
    // Written over in the run's first two seconds, as its file dated them.
    [DATED_CASE, { kind: 'overwritten', from: FIRST, to: FIRST + 2_000 }],
  ]);
  const runsChange = runsChangeOf(anchors, { from: FIRST, to: LAST }, USER);
  const post = (parent: string, at: number, creator = USER) => ({
    ...row('0D5000000000001AAA', [['ParentId', parent]]),
    creator,
    created: at,
  });

  it('takes for the run’s a change posted on a record it wrote over, by its user, from two seconds before its span to two after', () => {
    expect(runsChange(post(CASE, FIRST - 2_000))).toBe(true);
    expect(runsChange(post(CASE, LAST))).toBe(true);
    expect(runsChange(post(CASE, LAST + 2_000))).toBe(true);
    expect(runsChange(post(CASE, LAST + 2_001))).toBe(false);
    expect(runsChange(post(CASE, FIRST - 2_001))).toBe(false);
  });

  it('reads the span of the record’s object where the run dated it', () => {
    expect(runsChange(post(DATED_CASE, FIRST + 4_000))).toBe(true);
    expect(runsChange(post(DATED_CASE, FIRST + 4_001))).toBe(false);
  });

  it('reads a minute past the last write of a record a call cut short was writing, and no more', () => {
    const cut = runsChangeOf(
      new Map<string, SweepAnchor>([
        [CASE, { kind: 'overwritten', from: Number.NaN, to: Number.NaN, cut: true }],
      ]),
      { from: FIRST, to: LAST },
      USER,
    );
    expect(cut(post(CASE, LAST + 60_000))).toBe(true);
    expect(cut(post(CASE, LAST + 60_001))).toBe(false);
    expect(cut(post(CASE, LAST + 30_000, COLLEAGUE))).toBe(false);
  });

  it('takes for the run’s a change posted on a record it created too, in the span of the run', () => {
    // The case is created, then written again: the lookup held back until its
    // record was there, the status given back once the rest was in.
    expect(runsChange(post(CREATED_CASE, FIRST - 2_000))).toBe(true);
    expect(runsChange(post(CREATED_CASE, LAST))).toBe(true);
    expect(runsChange(post(CREATED_CASE, LAST + 2_000))).toBe(true);
    expect(runsChange(post(CREATED_CASE, LAST + 2_001))).toBe(false);
    expect(runsChange(post(CREATED_CASE, FIRST - 2_001))).toBe(false);
    expect(runsChange(post(CREATED_CASE, LAST, COLLEAGUE))).toBe(false);
  });

  it('never takes a change of another user, or of a record the run never wrote', () => {
    expect(runsChange(post(CASE, LAST, COLLEAGUE))).toBe(false);
    expect(runsChange(post('500000000000009', LAST))).toBe(false);
    expect(runsChange({ ...row('0D5000000000001AAA'), creator: USER, created: LAST })).toBe(false);
  });
});

describe('postedWithRunsWrite', () => {
  const spans = [
    { start: FIRST, end: LAST },
    { start: LAST + 60_000, end: LAST + 70_000 },
  ];
  const posted = (at: number, fields: Record<string, unknown> = {}) => ({
    Type: 'TrackedChange',
    CreatedById: `${USER}AAA`,
    CreatedDate: new Date(at).toISOString(),
    ...fields,
  });

  it('takes a change the run’s user posted while a part of the run wrote, from two seconds before to two after', () => {
    const wrote = { user: USER, spans };

    expect(postedWithRunsWrite(posted(LAST + 2_000), wrote)).toBe(true);
    expect(postedWithRunsWrite(posted(FIRST - 2_000), wrote)).toBe(true);
    expect(postedWithRunsWrite(posted(LAST + 72_000), wrote)).toBe(true);
    expect(postedWithRunsWrite(posted(LAST, { Type: 'ChangeStatusPost' }), wrote)).toBe(true);

    expect(postedWithRunsWrite(posted(LAST + 2_001), wrote)).toBe(false);
    expect(postedWithRunsWrite(posted(FIRST - 2_001), wrote)).toBe(false);
    // Between the two parts: a change someone made.
    expect(postedWithRunsWrite(posted(LAST + 30_000), wrote)).toBe(false);
  });

  it('takes neither a post of another kind, nor another user’s, nor one whose date or user cannot be read', () => {
    const wrote = { user: USER, spans };

    expect(postedWithRunsWrite(posted(LAST, { Type: 'TextPost' }), wrote)).toBe(false);
    expect(postedWithRunsWrite(posted(LAST, { CreatedById: COLLEAGUE }), wrote)).toBe(false);
    expect(postedWithRunsWrite(posted(LAST, { CreatedDate: undefined }), wrote)).toBe(false);
    expect(postedWithRunsWrite(posted(LAST), { user: undefined, spans })).toBe(false);
    expect(
      postedWithRunsWrite(posted(LAST, { CreatedById: undefined }), { user: undefined, spans }),
    ).toBe(false);
  });
});
