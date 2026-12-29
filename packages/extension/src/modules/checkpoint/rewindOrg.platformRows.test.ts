import { afterEach, describe, expect, it, vi } from 'vitest';

import { previewCheckpoint } from './previewCheckpoint.js';
import {
  account,
  AUTOMATED_PROCESS,
  baseRecords,
  CHILDREN,
  clock,
  COLLEAGUE,
  contact,
  FIELDS,
  id,
  liveIds,
  PICKED,
  PREVIEWED,
  previewed,
  removeTaken,
  request,
  resultOf,
  rewound,
  RewindTestOrg,
  SINCE,
  STAMP_FIELDS,
  taken,
  undone,
  writable,
  type Taken,
} from '../../test/rewindTestOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * What Salesforce writes of its own about a record made after a checkpoint:
 * the post of its creation, of a change to a field its feed follows, and the
 * item in which a duplicate rule reports it. Run for real, the rewind line a
 * run of 4,218 records printed kept 627 cases for the 627 posts of their
 * creation, the accounts they name with them, and said of 2,971 contacts of
 * those accounts that they still differed, without a reason.
 */

const caseId = (n: number): string => id('500', n);
const post = (n: number): string => id('0D5', n);
const comment = (n: number): string => id('0D7', n);
const survey = (n: number): string => id('a00', n);
const ITEM = 'DuplicateRecordItem';
const SET = 'DuplicateRecordSet';
const HELD = [...PICKED, 'Case'];

const feedOf = (field = 'ParentId') => [
  { childSObject: 'FeedItem', field, cascadeDelete: true },
  { childSObject: 'FeedComment', field, cascadeDelete: true },
];

/** An org whose feeds follow accounts, contacts and cases; a case keeps its account and its contact. */
function feedOrg(): RewindTestOrg {
  return new RewindTestOrg({
    fields: {
      ...FIELDS,
      Case: [
        ...STAMP_FIELDS,
        writable('Subject'),
        writable('AccountId', 'reference', { referenceTo: ['Account'] }),
        writable('ContactId', 'reference', { referenceTo: ['Contact'] }),
      ],
      FeedItem: [
        ...STAMP_FIELDS.filter(({ name }) => name !== 'LastModifiedById'),
        writable('Type', 'picklist'),
        writable('CommentCount', 'int'),
        writable('LikeCount', 'int'),
        writable('ParentId', 'reference', { referenceTo: ['Account', 'Contact', 'Case'] }),
      ],
      FeedComment: [
        ...STAMP_FIELDS.filter(({ name }) => !/^LastModified/.test(name)),
        writable('FeedItemId', 'reference', { referenceTo: ['FeedItem'] }),
        writable('ParentId', 'reference', { referenceTo: ['Account', 'Contact', 'Case'] }),
      ],
      [SET]: [...STAMP_FIELDS, writable('RecordCount', 'int')],
      [ITEM]: [
        ...STAMP_FIELDS,
        writable('RecordId', 'reference', { referenceTo: ['Contact'] }),
        writable('DuplicateRecordSetId', 'reference', { referenceTo: [SET] }),
      ],
      Survey__c: [
        ...STAMP_FIELDS,
        writable('Account__c', 'reference', { referenceTo: ['Account'] }),
      ],
    },
    children: {
      ...CHILDREN,
      Account: [
        ...CHILDREN.Account,
        { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
        { childSObject: 'Survey__c', field: 'Account__c', cascadeDelete: true },
        ...feedOf(),
      ],
      Contact: [
        { childSObject: 'Case', field: 'ContactId', restrictedDelete: true },
        { childSObject: ITEM, field: 'RecordId', cascadeDelete: true },
        ...feedOf(),
      ],
      Case: feedOf(),
      FeedItem: [{ childSObject: 'FeedComment', field: 'FeedItemId', cascadeDelete: true }],
      [SET]: [{ childSObject: ITEM, field: 'DuplicateRecordSetId', cascadeDelete: true }],
    },
  });
}

/** A post of the feed of `parent`: of its creation unless told. */
function posted(
  org: RewindTestOrg,
  n: number,
  parent: string,
  values: Record<string, unknown> = {},
): void {
  org.add('FeedItem', {
    Id: post(n),
    ParentId: parent,
    Type: 'CreateRecordEvent',
    CommentCount: 0,
    LikeCount: 0,
    ...values,
  });
}

/**
 * What a run made since the checkpoint: two accounts, three contacts under
 * the first and one under the second, and two cases that name the first
 * account, one of them its first contact, each posted as it was created.
 */
function runSince(org: RewindTestOrg): void {
  clock.now = SINCE;
  org.add('Account', { Id: account(8), Name: 'Made one' });
  org.add('Account', { Id: account(9), Name: 'Made two' });
  for (const n of [5, 6, 7]) {
    org.add('Contact', { Id: contact(n), LastName: `Made ${n}`, AccountId: account(8) });
  }
  org.add('Contact', { Id: contact(8), LastName: 'Made 8', AccountId: account(9) });
  org.add('Case', {
    Id: caseId(1),
    Subject: 'One',
    AccountId: account(8),
    ContactId: contact(5),
  });
  org.add('Case', { Id: caseId(2), Subject: 'Two', AccountId: account(8), ContactId: null });
  clock.now = SINCE + 1_000;
  posted(org, 1, caseId(1));
  posted(org, 2, caseId(2));
}

/** A checkpoint of an org whose feeds follow its records, and what a run did since. */
async function afterTheRun(more: (org: RewindTestOrg) => void = () => undefined): Promise<Taken> {
  const t = await taken(baseRecords, feedOrg(), HELD);
  runSince(t.org);
  more(t.org);
  return t;
}

const NONE_LEFT = { Account: [account(1), account(2), account(3)], Case: [] };

const outsideOf = (diff: Awaited<ReturnType<typeof previewed>>, name: string) =>
  diff.objects.find(({ objectApiName }) => objectApiName === name)?.outside;
const platformRowsOf = (diff: Awaited<ReturnType<typeof previewed>>, name: string) =>
  diff.objects.find(({ objectApiName }) => objectApiName === name)?.platformRows;

afterEach(() => {
  removeTaken();
});

describe('a rewind and the posts Salesforce writes about the records a run made', () => {
  it('takes the whole run back, its cases with the posts of their creation, asked for nothing more', async () => {
    const t = await afterTheRun();

    const diff = await previewed(t);
    expect(outsideOf(diff, 'Case')).toEqual([]);
    expect(platformRowsOf(diff, 'Case')).toEqual([
      { objectApiName: 'FeedItem', count: 2, parents: 2 },
    ]);

    const result = resultOf(await rewound(t, diff.previewId, { request: { acceptNoUndo: true } }));

    expect(result.residual).toEqual([]);
    expect(result.status).toBe('success');
    expect(liveIds(t.org, 'Case')).toEqual(NONE_LEFT.Case);
    expect(liveIds(t.org, 'Account')).toEqual(NONE_LEFT.Account);
    expect(liveIds(t.org, 'Contact')).toEqual([contact(1), contact(2), contact(3)]);
    expect(liveIds(t.org, 'FeedItem')).toEqual([]);
  });

  it('counts for nothing the post of a change to a field the feed follows', async () => {
    const t = await afterTheRun((org) => {
      posted(org, 3, account(8), { Type: 'TrackedChange' });
      posted(org, 4, caseId(1), { Type: 'TrackedChange' });
    });

    const diff = await previewed(t);

    expect(diff.objects.flatMap(({ outside }) => outside)).toEqual([]);
    expect(platformRowsOf(diff, 'Case')).toEqual([
      { objectApiName: 'FeedItem', count: 3, parents: 2 },
    ]);
    expect(platformRowsOf(diff, 'Account')).toEqual([
      { objectApiName: 'FeedItem', count: 1, parents: 1 },
    ]);
  });

  it.each<[string, Record<string, unknown>, ((org: RewindTestOrg) => void)?]>([
    ['a post a person wrote', { Type: 'TextPost' }],
    ['a change of its status, which may hold words', { Type: 'ChangeStatusPost' }],
    [
      'the post of its creation, once commented',
      { CommentCount: 1 },
      (org) =>
        org.add('FeedComment', {
          Id: comment(1),
          FeedItemId: post(3),
          ParentId: caseId(2),
          CreatedById: COLLEAGUE,
        }),
    ],
    ['the post of its creation, once liked', { LikeCount: 1 }],
  ])('still counts %s, and keeps the case with it', async (_what, values, also) => {
    const t = await afterTheRun((org) => {
      org.trash('FeedItem', post(2));
      posted(org, 3, caseId(2), values);
      also?.(org);
    });

    const diff = await previewed(t);
    expect(outsideOf(diff, 'Case')).toContainEqual({
      objectApiName: 'FeedItem',
      count: 1,
      parents: 1,
    });

    resultOf(await rewound(t, diff.previewId, { request: { acceptNoUndo: true } }));
    expect(liveIds(t.org, 'Case')).toEqual([caseId(2)]);
    expect(liveIds(t.org, 'FeedItem')).toContain(post(3));
  });

  it('counts every post where the org will not say what was commented or liked', async () => {
    const t = await afterTheRun();
    t.org.missingFields.set('FeedItem', new Set(['LikeCount']));

    const diff = await previewed(t);

    expect(outsideOf(diff, 'Case')).toEqual([{ objectApiName: 'FeedItem', count: 2, parents: 2 }]);
    expect(platformRowsOf(diff, 'Case')).toBeUndefined();
  });
});

describe('a rewind that keeps a case for what a person wrote under it', () => {
  it('keeps the account and the contact the case names, each with why, and deletes the other contacts of the account', async () => {
    const t = await afterTheRun((org) => {
      posted(org, 3, caseId(1), { Type: 'TextPost' });
    });
    const diff = await previewed(t);

    const result = resultOf(await rewound(t, diff.previewId, { request: { acceptNoUndo: true } }));

    expect(liveIds(t.org, 'Case')).toEqual([caseId(1)]);
    expect(liveIds(t.org, 'Account')).toEqual([...NONE_LEFT.Account, account(8)]);
    expect(liveIds(t.org, 'Contact')).toEqual([contact(1), contact(2), contact(3), contact(5)]);
    expect(
      result.residual.map(({ objectApiName, reason, count }) => [objectApiName, reason, count]),
    ).toEqual([
      ['Case', 'kept', 1],
      ['Contact', 'kept', 1],
      ['Account', 'kept', 1],
    ]);
    expect(JSON.stringify(result.residual)).not.toContain('It still differs');
    expect(result.deleted.find(({ objectApiName }) => objectApiName === 'Account')).toMatchObject({
      planned: 1,
      deleted: 1,
    });
  });

  it('brings back, undone, what it deleted under the account it kept', async () => {
    const t = await afterTheRun((org) => {
      posted(org, 3, caseId(1), { Type: 'TextPost' });
      org.trash('Case', caseId(2));
    });
    const diff = await previewed(t);
    const result = resultOf(await rewound(t, diff.previewId));
    expect(liveIds(t.org, 'Contact')).not.toContain(contact(6));

    await undone(t, result.rewindId);

    expect(liveIds(t.org, 'Contact')).toEqual([1, 2, 3, 5, 6, 7, 8].map(contact));
  });
});

/** Two contacts of the run a duplicate rule found alike, reported in a set of the org's own making. */
function twinsReported(org: RewindTestOrg, alsoNamed: readonly string[] = []): void {
  org.add(SET, {
    Id: id('0GK', 1),
    RecordCount: 2 + alsoNamed.length,
    CreatedById: AUTOMATED_PROCESS,
    LastModifiedById: AUTOMATED_PROCESS,
  });
  [contact(6), contact(7), ...alsoNamed].forEach((named, at) => {
    org.add(ITEM, {
      Id: id('0GL', at + 1),
      RecordId: named,
      DuplicateRecordSetId: id('0GK', 1),
      CreatedById: AUTOMATED_PROCESS,
      LastModifiedById: AUTOMATED_PROCESS,
    });
  });
}

describe('a rewind and the reports of the duplicate rules on the records a run made', () => {
  it('takes the run back with the set and its items, asked for nothing more, and its preview counts them', async () => {
    const t = await afterTheRun((org) => twinsReported(org));

    const diff = await previewed(t);
    expect(outsideOf(diff, 'Contact')).toEqual([]);
    expect(platformRowsOf(diff, 'Contact')).toEqual([
      { objectApiName: ITEM, count: 2, parents: 2 },
      { objectApiName: SET, count: 1, parents: 2 },
    ]);

    const result = resultOf(await rewound(t, diff.previewId, { request: { acceptNoUndo: true } }));

    expect(result.status).toBe('success');
    expect(liveIds(t.org, SET)).toEqual([]);
    expect(liveIds(t.org, ITEM)).toEqual([]);
    expect(liveIds(t.org, 'Contact')).toEqual([contact(1), contact(2), contact(3)]);
    expect(result.deleted.find(({ objectApiName }) => objectApiName === SET)).toMatchObject({
      planned: 1,
      deleted: 1,
    });
  });

  it('names no set among what it set out to delete when it keeps the records it reports', async () => {
    const t = await afterTheRun((org) => {
      twinsReported(org);
      for (const n of [6, 7]) {
        posted(org, n, contact(n), { Type: 'TextPost' });
      }
    });
    const diff = await previewed(t);

    const result = resultOf(await rewound(t, diff.previewId, { request: { acceptNoUndo: true } }));

    expect(liveIds(t.org, 'Contact')).toEqual(expect.arrayContaining([contact(6), contact(7)]));
    expect(liveIds(t.org, SET)).toEqual([id('0GK', 1)]);
    expect(liveIds(t.org, ITEM)).toHaveLength(2);
    expect(result.deleted.find(({ objectApiName }) => objectApiName === SET)).toBeUndefined();
  });

  it('sends no more than its preview estimated', async () => {
    const t = await afterTheRun((org) => twinsReported(org));
    clock.now = PREVIEWED;
    const asked = { acceptOutside: false };
    const preview = await previewCheckpoint(
      { org: t.org, store: t.store },
      { ...request(t), ...asked },
    );
    if (!preview.previewed) throw new Error(preview.refusal.message);

    const result = resultOf(
      await rewound(t, preview.diff.previewId, { request: { ...asked, acceptNoUndo: true } }),
    );

    expect(result.status).toBe('success');
    expect(result.apiRequests.used).toBeLessThanOrEqual(preview.estimate.apiRequests);
  });
});

describe('a rewind whose deletion of an account is held as it goes', () => {
  /** A survey the org held at the checkpoint, moved since under an account a run made. */
  async function heldByAnOldSurvey(alone = false): Promise<Taken> {
    const t = await taken(
      (org) => {
        baseRecords(org);
        org.add('Survey__c', { Id: survey(1), Account__c: account(1) });
      },
      feedOrg(),
      HELD,
    );
    clock.now = SINCE;
    t.org.add('Account', { Id: account(8), Name: 'Made one' });
    if (!alone) t.org.add('Account', { Id: account(9), Name: 'Made two' });
    for (const n of [5, 6]) {
      t.org.add('Contact', { Id: contact(n), LastName: `Made ${n}`, AccountId: account(8) });
    }
    t.org.edit('Survey__c', survey(1), { Account__c: account(8) });
    return t;
  }

  it.each([
    ['beside another it deletes', false],
    ['the only one it sets out to delete', true],
  ])(
    'deletes the contacts of an account it had to keep, %s, and says why the account stays',
    async (_which, alone) => {
      const t = await heldByAnOldSurvey(alone);
      const diff = await previewed(t);

      const result = resultOf(await rewound(t, diff.previewId));

      expect(liveIds(t.org, 'Account')).toEqual([...NONE_LEFT.Account, account(8)]);
      expect(liveIds(t.org, 'Contact')).toEqual([contact(1), contact(2), contact(3)]);
      expect(result.residual).toEqual([
        expect.objectContaining({
          objectApiName: 'Account',
          reason: 'kept',
          count: 1,
          message: expect.stringContaining('Survey__c'),
        }),
      ]);
      expect(result.status).toBe('partial');
    },
  );
});
