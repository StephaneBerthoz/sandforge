import { describe, expect, it, vi } from 'vitest';
import { HAND_WORK_OBJECTS, sweepTakenObjects } from '@sandforge/shared';
import type {
  ForgeLastModified,
  ForgeSweepListing,
  ForgeSweepRefusedRecords,
  ForgeTargetAutomation,
  ForgeTargetFlow,
  ForgeWrittenBetween,
  ForgeSweepResult,
} from '@sandforge/shared';

import { takesChanged } from '../../core/engine/sameSentTwice.js';
import { cpuTimer } from '../../test/cpuTime.js';
import { sweepOrgOf } from '../../bridge/handlers/removalSweep.js';
import { observeOrgReaction, orgReactionLines } from '../audit/orgReaction.js';
import { TIED_DEFAULT_FIELDS, tiedTargetOrg } from '../../test/tiedTargetOrg.js';
import { compositeReader, type CompositeQueryConnection } from '../checkpoint/compositeQueries.js';
import { writePathOrderDefects, type WritePathStep } from '../checkpoint/beforeRunCheckpoint.js';
import { dependentsUnreadWords } from './everyDependent.js';
import { removeRunRecords } from './ForgeRunRemoval.js';
import {
  NEVER_SWEPT,
  SWEEP_LOOK_BOUND,
  SWEEP_OBJECT_BOUND,
  SWEEP_SIDE_OBJECTS,
  listSweep,
  listedAsAsked,
  sweepAuditDetails,
  sweepAuditObjects,
  sweepAutomationOf,
  sweepCountsOf,
  sweepEndWith,
  sweepFoundCount,
  sweepFoundObjects,
  sweepMarkOf,
  sweepParts,
  sweepRunRecords,
  sweepWindowOf,
  type SweepInput,
  type SweepOptions,
  type SweepOrg as CountingOrg,
  type SweepTies,
} from './ForgeRunSweep.js';
import { takenByRemoval } from './previewedRemoval.js';

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** The user the run wrote as. */
const RUN_USER = id('005', 1);
/** Someone else working in the org. */
const COLLEAGUE = id('005', 2);

const FIRST_WRITE = '2026-10-15T09:00:00.000Z';
const LAST_WRITE = '2026-10-15T09:02:00.000Z';
const DURING = '2026-10-15T09:01:00.000+0000';
/** Half a minute after the run's records: within a minute of them, still made for the run. */
const SOON_AFTER = '2026-10-15T09:01:30.000+0000';
/** Half a minute after the last write: an asynchronous path's record, inside the window. */
const JUST_AFTER = '2026-10-15T09:02:30.000+0000';
const BEFORE = '2026-10-15T08:00:00.000+0000';
const LONG_AFTER = '2026-10-15T11:00:00.000+0000';
/** When a sweep of the run ended. */
const SWEPT_AT = '2026-10-15T12:00:00.000Z';

type Row = Record<string, unknown> & { Id: string };

/** The fields a describe lists unless a test says otherwise. */
const DEFAULT_FIELDS = [
  'Id',
  'Name',
  'CreatedById',
  'CreatedDate',
  'LastModifiedDate',
  'LastModifiedById',
];

/** A record created by `by` at `created`, last modified then unless told. */
function rec(
  recordId: string,
  name: string,
  by: string,
  created: string,
  modified: { at?: string; by?: string } = {},
): Row {
  return {
    Id: recordId,
    Name: name,
    CreatedById: by,
    CreatedDate: created,
    LastModifiedDate: modified.at ?? created,
    LastModifiedById: modified.by ?? by,
  };
}

/**
 * The org after a clone of one case and its contact into it, the run's own
 * records still there (or in the recycle bin once removed): every other
 * object the tests read starts empty. What hangs from them goes by its own
 * delete: nothing cascades.
 */
function orgAfterRun(): TiedOrg {
  const org = new TiedOrg();
  org.shape('Case', {
    children: [
      { childSObject: 'Task', field: 'WhatId' },
      { childSObject: 'FeedItem', field: 'ParentId' },
    ],
  });
  org.shape('Contact', {
    references: { Source_Case__c: ['Case'] },
    children: [
      { childSObject: 'Task', field: 'WhoId' },
      { childSObject: 'Asset', field: 'ContactId' },
    ],
  });
  org.shape('Task', { references: { WhatId: ['Case'], WhoId: ['Contact'] } });
  org.shape('FeedItem', { references: { ParentId: ['Case'] } });
  org.shape('Asset', { references: { ContactId: ['Contact'] } });
  org.add('Case', rec(id('500', 1), 'Cloned case', RUN_USER, DURING));
  org.add('Contact', rec(id('003', 1), 'Cloned contact', RUN_USER, DURING));
  for (const object of ['Opportunity', 'Account']) org.add(object);
  return org;
}

/** A task on the run's case, by the run's user unless told, as the case's flow opens one. */
function onCase(
  n: number,
  name: string,
  by = RUN_USER,
  created = DURING,
  modified: { at?: string; by?: string } = {},
): Row {
  return { ...rec(id('00T', n), name, by, created, modified), WhatId: id('500', 1) };
}

/** What a sweep is told of that run: its window, its records, its remap. */
function input(overrides: Partial<SweepInput> = {}): SweepInput {
  const created = [
    { objectApiName: 'Case', ids: [id('500', 1)] },
    { objectApiName: 'Contact', ids: [id('003', 1)] },
  ];
  const remap = new Set(created.flatMap((object) => object.ids.map((x) => x.slice(0, 15))));
  return {
    writtenBetween: { first: FIRST_WRITE, last: LAST_WRITE },
    created,
    remap,
    automation: { creates: ['Asset'] },
    ties: {},
    ...overrides,
  };
}

const NO_SPANS = { includeChanged: false, removalSpans: [] };

describe('how a sweep says it would end, before it deletes anything', () => {
  /** What the list of a sweep asked so says, and what that sweep then does. */
  async function listedThenSwept(
    org: TiedOrg,
    take: Partial<Pick<SweepOptions, 'includeChanged' | 'sweepLate' | 'sweepUntied'>> = {},
    asked: SweepInput = input(),
  ) {
    const listing = await listSweep(org, asked, [], take);
    const swept = await sweepRunRecords(org, asked, { ...NO_SPANS, ...take });
    return { wouldEnd: listing.wouldEnd, swept };
  }

  it('is a success when it would take all it is asked to, as the sweep then ends', async () => {
    const org = orgAfterRun();
    org.add('Task', onCase(1, 'Welcome call'));

    const { wouldEnd, swept } = await listedThenSwept(org);

    expect(wouldEnd).toEqual({ status: 'success' });
    expect(swept.status).toBe('success');
  });

  it('is partial for a record someone changed since, which it keeps, and a success once it is included', async () => {
    const org = orgAfterRun();
    org.add('Task', onCase(1, 'Welcome call'));
    org.add('Task', onCase(2, 'Call back', RUN_USER, DURING, { at: LONG_AFTER, by: COLLEAGUE }));

    expect((await listSweep(org, input(), [], { includeChanged: true })).wouldEnd).toEqual({
      status: 'success',
    });
    const { wouldEnd, swept } = await listedThenSwept(org);

    expect(wouldEnd).toEqual({
      status: 'partial',
      kept: [{ objectApiName: 'Task', keptChanged: 1 }],
    });
    expect(swept).toMatchObject({ status: wouldEnd?.status, objects: [{ keptChanged: 1 }] });
  });

  it('says it would be refused, when the run was not dated', async () => {
    const org = orgAfterRun();
    const undated = input({ writtenBetween: undefined });

    const { wouldEnd, swept } = await listedThenSwept(org, {}, undated);

    expect(wouldEnd).toEqual({ status: 'refused' });
    expect(swept.status).toBe('refused');
  });

  it('says nothing of it in a list nobody asked it of, which reads no more than it did', async () => {
    const org = orgAfterRun();
    org.add('Task', onCase(1, 'Welcome call'));

    expect(await listSweep(org, input())).not.toHaveProperty('wouldEnd');
  });
});

describe('sweepWindowOf', () => {
  it('runs from a second before the first write to a minute after the last, to the second', () => {
    expect(
      sweepWindowOf({ first: '2026-10-15T09:00:00.400Z', last: '2026-10-15T09:02:00.200Z' }),
    ).toEqual({ from: '2026-10-15T08:59:59Z', to: '2026-10-15T09:03:01Z' });
  });

  it('is none for a run whose writes were not dated', () => {
    expect(sweepWindowOf(undefined)).toBeUndefined();
    expect(sweepWindowOf({ first: 'not a date', last: LAST_WRITE })).toBeUndefined();
  });
});

describe('sweepAutomationOf', () => {
  const flow = (overrides: Partial<ForgeTargetFlow>): ForgeTargetFlow => ({
    apiName: 'F',
    label: 'F',
    timing: 'afterSave',
    startsOn: 'create',
    condition: 'read',
    permissions: [],
    ...overrides,
  });
  const automation = (
    objects: ForgeTargetAutomation['objects'],
    unread: ForgeTargetAutomation['unread'] = [],
  ): ForgeTargetAutomation =>
    ({ objectsRead: ['Case'], objects, unread }) as unknown as ForgeTargetAutomation;

  it('names the objects the flows and processes of the run’s objects create, each once', () => {
    const read = sweepAutomationOf(
      automation([
        {
          objectApiName: 'Case',
          flows: [flow({ creates: ['Asset', 'Task'] })],
          triggers: [],
          processes: [flow({ creates: ['task', 'Insured_Risk__c'] })],
        },
      ]),
    );
    expect(read).toEqual({ creates: ['Asset', 'Task', 'Insured_Risk__c'] });
  });

  it('counts among those not read a flow that calls one whose definition was not, which may create more', () => {
    const read = sweepAutomationOf(
      automation([
        {
          objectApiName: 'Case',
          flows: [flow({ creates: ['Task'], callsUnread: [{ name: 'Remind' }] })],
          triggers: [],
        },
      ]),
    );
    expect(read).toEqual({ creates: ['Task'], gaps: { flowsNotRead: 1, triggers: 0 } });
  });

  it('leaves out a flow that starts on a delete, which fires on the removal and not on the run', () => {
    const read = sweepAutomationOf(
      automation([
        {
          objectApiName: 'Case',
          flows: [flow({ startsOn: 'delete', timing: 'beforeDelete', creates: ['Task'] })],
          triggers: [],
        },
      ]),
    );
    expect(read).toEqual({ creates: [] });
  });

  it('says the flows whose metadata was not read, the triggers that write, and the parts refused', () => {
    const read = sweepAutomationOf(
      automation(
        [
          {
            objectApiName: 'Case',
            flows: [flow({ condition: 'notRead' }), flow({ condition: 'unreadable' })],
            triggers: [
              { name: 'CaseTrigger', events: ['afterInsert'] },
              { name: 'CaseDeleteLog', events: ['afterDelete'] },
            ],
          },
        ],
        [{ part: 'processes', reason: 'INSUFFICIENT_ACCESS' }],
      ),
    );
    expect(read.gaps).toEqual({ flowsNotRead: 2, triggers: 1, error: 'INSUFFICIENT_ACCESS' });
  });

  it('says why when the automation could not be read at all', () => {
    expect(sweepAutomationOf({ error: 'REQUEST_LIMIT_EXCEEDED' })).toEqual({
      creates: [],
      gaps: { flowsNotRead: 0, triggers: 0, error: 'REQUEST_LIMIT_EXCEEDED', mayPass: true },
    });
    expect(sweepAutomationOf({ error: 'INSUFFICIENT_ACCESS' }).gaps).not.toHaveProperty('mayPass');
  });
});

describe('sweepParts, what it takes and what it leaves', () => {
  const USER_ID = '005000000000001AAA';
  const CONTACT = '003000000000001AAA';
  const FIRST = '2026-09-20T10:00:00.000Z';
  const LAST = '2026-09-20T10:05:00.000Z';
  const made = (recordId: string, created: string, lookups: Record<string, string> = {}) => ({
    Id: recordId,
    Name: recordId,
    CreatedById: USER_ID,
    CreatedDate: created,
    LastModifiedDate: created,
    LastModifiedById: USER_ID,
    SystemModstamp: created,
    ...lookups,
  });
  const IN_THE_RUN = '2026-09-20T10:04:59.000+0000';
  const JUST_AFTER = '2026-09-20T10:05:00.000+0000';
  const LATER = '2026-09-20T10:10:00.000+0000';

  /** A contact of the run, and around it a task made for it, an event made late, a task tied to nothing. */
  function orgOfTheRun() {
    const org = tiedTargetOrg(USER_ID);
    org.shape('Contact', {
      children: [
        { childSObject: 'Task', field: 'WhoId' },
        { childSObject: 'Event', field: 'WhoId' },
      ],
    });
    org.shape('Task', { references: { WhoId: ['Contact'] } });
    org.shape('Event', { references: { WhoId: ['Contact'] } });
    org.add('Contact', made(CONTACT, IN_THE_RUN));
    org.add('Task', made('00T000000000001AAA', JUST_AFTER, { WhoId: CONTACT }));
    org.add('Event', made('00U000000000001AAA', LATER, { WhoId: CONTACT }));
    org.add('Task', made('00T000000000002AAA', JUST_AFTER));
    return org;
  }
  const run = (): SweepInput => ({
    writtenBetween: { first: FIRST, last: LAST },
    created: [{ objectApiName: 'Contact', ids: [CONTACT] }],
    remap: new Set([CONTACT.slice(0, 15)]),
    automation: { creates: [] },
    runUserId: USER_ID,
    ties: {},
  });
  const partsOf = (org: ReturnType<typeof orgOfTheRun>, options: Partial<SweepOptions> = {}) =>
    sweepParts(sweepOrgOf(org.conn as never, 'test'), run(), {
      includeChanged: false,
      removalSpans: [],
      ...options,
    });

  it('says the objects it deletes records of once it has read, what the listing’s classes say', async () => {
    const plain = partsOf(orgOfTheRun());
    expect(plain.takes).toEqual([]);
    await plain.ask();
    expect(plain.takes).toEqual(['Task']);
    expect(plain.takes).toEqual(sweepTakenObjects(plain.listing!, {}));

    const late = partsOf(orgOfTheRun(), { sweepLate: true });
    await late.ask();
    expect([...late.takes].sort()).toEqual(['Event', 'Task']);
    expect([...late.takes].sort()).toEqual(
      [...sweepTakenObjects(late.listing!, { sweepLate: true })].sort(),
    );
  });

  it('takes nothing of what a refused question would have taken', async () => {
    const parts = partsOf(orgOfTheRun(), { approve: async () => 'Declined.' });
    await parts.ask();

    expect(parts.takes).toEqual([]);
    expect(parts.result().left).toBeUndefined();
  });

  it('says with its result what it left, by class, its status unchanged', async () => {
    const org = orgOfTheRun();
    const parts = partsOf(org);
    await parts.first();
    await parts.afterRemoval();

    const result = parts.result();
    expect(result.status).toBe('success');
    expect(result.left).toEqual([
      { class: 'late', objects: [{ objectApiName: 'Event', count: 1 }], option: '--sweep-late' },
      {
        class: 'untied',
        objects: [{ objectApiName: 'Task', count: 1 }],
        option: '--sweep-untied',
      },
    ]);
  });

  it('leaves out of what it left the class it was asked to take', async () => {
    const parts = partsOf(orgOfTheRun(), { sweepLate: true, sweepUntied: true });
    await parts.first();
    await parts.afterRemoval();

    expect(parts.result().left).toBeUndefined();
  });

  it('says what is tied to nothing left, and why, when taking it is refused', async () => {
    const org = orgOfTheRun();
    const input = { ...run(), ties: { otherRuns: [{ ids: ['001000000000009AAA'] }] } };
    const parts = sweepParts(sweepOrgOf(org.conn as never, 'test'), input, {
      includeChanged: false,
      removalSpans: [],
      sweepUntied: true,
    });
    await parts.first();
    await parts.afterRemoval();

    expect(parts.result().left).toEqual([
      expect.objectContaining({ class: 'late' }),
      expect.objectContaining({
        class: 'untied',
        option: '--sweep-untied',
        refusal: expect.stringContaining('Another run of this machine'),
      }),
    ]);
  });

  it('ends partial, never a success, when it was asked to take what is tied to nothing and that was refused', async () => {
    // Run for real, a refused --sweep-untied ended "sweep: SUCCESS", exit 0,
    // above the thirty tasks it left.
    const others = { otherRuns: [{ ids: ['001000000000009AAA'] }] };
    const asked = sweepParts(
      sweepOrgOf(orgOfTheRun().conn as never, 'test'),
      { ...run(), ties: others },
      { includeChanged: false, removalSpans: [], sweepUntied: true },
    );
    await asked.first();
    await asked.afterRemoval();
    expect(asked.result()).toMatchObject({
      status: 'partial',
      objects: [expect.objectContaining({ objectApiName: 'Task', deleted: 1 })],
    });

    // Nothing else to take: it deleted nothing, and says so.
    const untiedOnly = orgOfTheRun();
    untiedOnly.rows.set(
      'Task',
      (untiedOnly.rows.get('Task') ?? []).filter((task) => task.Id === '00T000000000002AAA'),
    );
    untiedOnly.rows.set('Event', []);
    const none = sweepParts(
      sweepOrgOf(untiedOnly.conn as never, 'test'),
      { ...run(), ties: others },
      { includeChanged: false, removalSpans: [], sweepUntied: true },
    );
    await none.first();
    await none.afterRemoval();
    expect(none.result().status).toBe('failure');

    // Not asked, what it kept was no part of what it had to do.
    const unasked = sweepParts(
      sweepOrgOf(orgOfTheRun().conn as never, 'test'),
      { ...run(), ties: others },
      { includeChanged: false, removalSpans: [] },
    );
    await unasked.first();
    await unasked.afterRemoval();
    expect(unasked.result().status).toBe('success');
  });
});

describe('listSweep: the direct relation of a contact', () => {
  const USER_ID = '005000000000001AAA';
  const ACCOUNT_HELD = '001000000000001AAA';
  const ACCOUNT_OTHER = '001000000000002AAA';
  const CONTACT = '003000000000001AAA';
  const FIRST = '2026-09-20T10:00:00.000Z';
  const LAST = '2026-09-20T10:05:00.000Z';
  const IN_THE_RUN = '2026-09-20T10:04:59.000+0000';
  const made = (recordId: string, more: Record<string, unknown> = {}) => ({
    Id: recordId,
    CreatedById: USER_ID,
    CreatedDate: IN_THE_RUN,
    LastModifiedDate: IN_THE_RUN,
    LastModifiedById: USER_ID,
    SystemModstamp: IN_THE_RUN,
    ...more,
  });

  /** The org after a run that created a contact, whose relations the platform and a flow wrote. */
  const withRelations = (): ReturnType<typeof tiedTargetOrg> => {
    const org = tiedTargetOrg(USER_ID);
    org.shape('Contact', {
      references: { AccountId: ['Account'] },
      children: [
        { childSObject: 'AccountContactRelation', field: 'ContactId', cascadeDelete: true },
      ],
    });
    org.shape('AccountContactRelation', {
      fields: [
        'Id',
        'IsDirect',
        'CreatedById',
        'CreatedDate',
        'LastModifiedDate',
        'LastModifiedById',
      ],
      references: { AccountId: ['Account'], ContactId: ['Contact'] },
    });
    org.shape('Account', {});
    org.add('Contact', made(CONTACT, { AccountId: ACCOUNT_HELD }));
    org.add(
      'AccountContactRelation',
      // The platform's, written with the contact and its account.
      made('07k000000000001AAA', { IsDirect: true, AccountId: ACCOUNT_HELD, ContactId: CONTACT }),
      // A flow's, joining the contact to another account.
      made('07k000000000002AAA', { IsDirect: false, AccountId: ACCOUNT_OTHER, ContactId: CONTACT }),
    );
    return org;
  };
  const input: SweepInput = {
    writtenBetween: { first: FIRST, last: LAST },
    created: [{ objectApiName: 'Contact', ids: [CONTACT] }],
    remap: new Set([CONTACT.slice(0, 15)]),
    automation: { creates: [] },
    runUserId: USER_ID,
    ties: {},
  };

  it('counts no direct account-contact relation, which the platform writes with its contact, as made for the run', async () => {
    // Live, the read after a seed of contacts under accounts said
    // "AccountContactRelation: 3" made by the target's automation, where the
    // clone of the same says them written by the platform with their contact.
    const listing = await listSweep(sweepOrgOf(withRelations().conn as never, 'test'), input);

    expect(listing.found).toMatchObject([{ objectApiName: 'AccountContactRelation', count: 1 }]);
    expect(listing.unread).toEqual([]);
  });

  it('counts none of them toward the most records of one object a sweep takes', async () => {
    const org = withRelations();
    org.add(
      'AccountContactRelation',
      ...Array.from({ length: SWEEP_OBJECT_BOUND }, (_, n) =>
        made(`07k${String(n + 10).padStart(12, '0')}AAA`, {
          IsDirect: true,
          AccountId: ACCOUNT_HELD,
          ContactId: `003${String(n + 10).padStart(12, '0')}AAA`,
        }),
      ),
    );

    const listing = await listSweep(sweepOrgOf(org.conn as never, 'test'), input);

    expect(listing.found).toMatchObject([{ objectApiName: 'AccountContactRelation', count: 1 }]);
    expect(listing.found[0]?.overBound).toBeUndefined();
  });

  it('takes none for the automation’s, and says why, when the user may not read which are direct', async () => {
    const org = withRelations();
    org.shape('AccountContactRelation', {
      fields: ['Id', 'CreatedById', 'CreatedDate', 'LastModifiedDate', 'LastModifiedById'],
    });

    const listing = await listSweep(sweepOrgOf(org.conn as never, 'test'), input);

    expect(listing.found).toEqual([]);
    expect(listing.unread).toEqual([
      {
        objectApiName: 'AccountContactRelation',
        reason: expect.stringContaining('IsDirect'),
        code: 'flagUnread',
        field: 'IsDirect',
      },
    ]);
  });
});

describe('listSweep: the copies of an event in the calendars of its invitees', () => {
  const USER_ID = '005000000000001AAA';
  const EVENT_ID = '00U000000000001AAA';
  const FIRST = '2026-12-02T10:00:00.000Z';
  const LAST = '2026-12-02T10:05:00.000Z';
  const IN_WINDOW = '2026-12-02T10:01:00.000Z';

  it('counts none, which the platform makes with the event, as made for the run', async () => {
    const org = tiedTargetOrg(USER_ID);
    org.shape('Event', {
      fields: [
        'Id',
        'IsChild',
        'CreatedById',
        'CreatedDate',
        'LastModifiedDate',
        'LastModifiedById',
      ],
      references: { WhatId: ['Account'] },
    });
    org.shape('Account', {
      children: [{ childSObject: 'Event', field: 'WhatId', cascadeDelete: true }],
    });
    const event = (Id: string, more: Record<string, unknown>) => ({
      Id,
      WhatId: '001000000000001AAA',
      CreatedById: USER_ID,
      CreatedDate: IN_WINDOW,
      LastModifiedDate: IN_WINDOW,
      LastModifiedById: USER_ID,
      ...more,
    });
    org.add(
      'Event',
      event(EVENT_ID, { IsChild: false }),
      event('00U000000000002AAA', { IsChild: true }),
      event('00U000000000003AAA', { IsChild: true }),
      // A flow's own event on the account the run made.
      event('00U000000000004AAA', { IsChild: false }),
    );

    const listing = await listSweep(sweepOrgOf(org.conn as never, 'test'), {
      writtenBetween: { first: FIRST, last: LAST },
      created: [
        { objectApiName: 'Account', ids: ['001000000000001AAA'] },
        { objectApiName: 'Event', ids: [EVENT_ID] },
      ],
      remap: new Set([EVENT_ID.slice(0, 15), '001000000000001']),
      automation: { creates: [] },
      runUserId: USER_ID,
      ties: {},
    });

    expect(listing.found).toMatchObject([{ objectApiName: 'Event', count: 1 }]);
  });
});

describe('listSweep: the contact of a person account', () => {
  const USER_ID = '005000000000001AAA';
  const PERSON = '001000000000001AAA';
  const BUSINESS = '001000000000002AAA';
  const PERSON_CONTACT = '003000000000001AAA';
  const FLOW_CONTACT = '003000000000002AAA';
  const FLOW_TASK = '00T000000000001AAA';
  const FIRST = '2026-12-06T19:33:41.000Z';
  const LAST = '2026-12-06T19:33:48.000Z';
  const IN_THE_SAVE = '2026-12-06T19:33:46.000+0000';
  const made = (recordId: string, more: Record<string, unknown> = {}) => ({
    Id: recordId,
    CreatedById: USER_ID,
    CreatedDate: IN_THE_SAVE,
    LastModifiedDate: IN_THE_SAVE,
    LastModifiedById: USER_ID,
    SystemModstamp: IN_THE_SAVE,
    ...more,
  });
  const run = {
    writtenBetween: { first: FIRST, last: LAST },
    created: [{ objectApiName: 'Account', ids: [PERSON, BUSINESS] }],
    remap: new Set([PERSON.slice(0, 15), BUSINESS.slice(0, 15)]),
    automation: { creates: [] },
    runUserId: USER_ID,
    ties: {},
  };
  const personOrg = () => {
    const org = tiedTargetOrg(USER_ID);
    org.shape('Account', {
      fields: [...TIED_DEFAULT_FIELDS, 'IsPersonAccount'],
      children: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
    org.shape('Contact', {
      // The contact's describe lists the flag only in an org with person accounts.
      fields: [...TIED_DEFAULT_FIELDS, 'IsPersonAccount'],
      references: { AccountId: ['Account'] },
    });
    org.shape('Task', { references: { WhoId: ['Contact', 'Lead'] } });
    org.add(
      'Account',
      made(PERSON, { IsPersonAccount: true }),
      made(BUSINESS, { IsPersonAccount: false }),
    );
    org.add(
      'Contact',
      // The platform's, made in the person account's save.
      made(PERSON_CONTACT, { IsPersonAccount: true, AccountId: PERSON }),
      // A flow's, under the business account.
      made(FLOW_CONTACT, { IsPersonAccount: false, AccountId: BUSINESS }),
    );
    // A flow's, under the person account's contact only.
    org.add('Task', made(FLOW_TASK, { WhoId: PERSON_CONTACT }));
    return org;
  };

  it('counts no person account’s own contact as made for the run, and still ties what hangs under it', async () => {
    // Live, the read after a sync of 117 accounts, 70 of them person
    // accounts, said "Contact: 70" made by the target's automation, which
    // made none, and --sweep-list that it would delete the 70.
    const org = personOrg();

    const listing = await listSweep(sweepOrgOf(org.conn as never, 'test'), run);

    const found = listing.found.map((f) => [f.objectApiName, f.count, f.classes?.made]);
    expect(found.sort()).toEqual([
      ['Contact', 1, 1],
      ['Task', 1, 1],
    ]);
    expect(listing.unread).toEqual([]);
  });

  /** A case of the run, and the person account the automation made 5 s after its last write. */
  const latePersonOrg = (contactModified?: string) => {
    const CASE = '500000000000001AAA';
    const LATER = '2026-12-06T19:33:53.000+0000';
    const org = tiedTargetOrg(USER_ID);
    org.shape('Case', {});
    org.shape('Account', {
      fields: [...TIED_DEFAULT_FIELDS, 'IsPersonAccount'],
      // A custom lookup, as a flow that makes the account from the case sets:
      // the real account has no lookup to a case of its own.
      references: { Source_Case__c: ['Case'] },
      children: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
    org.shape('Contact', {
      fields: [...TIED_DEFAULT_FIELDS, 'IsPersonAccount'],
      references: { AccountId: ['Account'] },
    });
    org.add('Case', made(CASE));
    const late = { CreatedDate: LATER, LastModifiedDate: LATER, SystemModstamp: LATER };
    org.add('Account', made(LATE_PERSON, { ...late, IsPersonAccount: true, Source_Case__c: CASE }));
    org.add(
      'Contact',
      made(LATE_CONTACT, {
        ...late,
        ...(contactModified
          ? { LastModifiedDate: contactModified, SystemModstamp: contactModified }
          : {}),
        IsPersonAccount: true,
        AccountId: LATE_PERSON,
      }),
    );
    const caseRun = {
      ...run,
      created: [{ objectApiName: 'Case', ids: [CASE] }],
      remap: new Set([CASE.slice(0, 15)]),
    };
    return { org, caseRun };
  };
  const LATE_PERSON = '001000000000009AAA';
  const LATE_CONTACT = '003000000000009AAA';

  it('takes a person account the automation made after the run’s last write with its own contact', async () => {
    // Left out of every class, the contact was judged by its own dates, after
    // the run's end, and kept the very account the sweep took: "1 kept for
    // records that stay (Contact)".
    const { org, caseRun } = latePersonOrg();

    const result = await sweepRunRecords(sweepOrgOf(org.conn as never, 'test'), caseRun, NO_SPANS);

    expect(result.status).toBe('success');
    expect(result.objects).toMatchObject([{ objectApiName: 'Account', found: 1, deleted: 1 }]);
    expect(org.ids('Account')).toEqual([]);
    expect(org.ids('Contact')).toEqual([]);
    // The contact goes with its account, never on its own.
    expect(org.deletes.map((call) => call.object)).toEqual(['Account']);
  });

  it('keeps that person account when someone changed its contact since, as it keeps any contact’s', async () => {
    // Changed 16 minutes after the account was made, by a colleague: the sweep
    // reads the contact as it reads the account, and leaves both.
    const { org, caseRun } = latePersonOrg('2026-12-06T19:50:00.000+0000');

    const result = await sweepRunRecords(sweepOrgOf(org.conn as never, 'test'), caseRun, NO_SPANS);

    expect(result.status).not.toBe('success');
    expect(result.objects).toMatchObject([
      { objectApiName: 'Account', found: 1, deleted: 0, keptDependents: 1, heldBy: ['Contact'] },
    ]);
    expect(org.ids('Account')).toEqual([LATE_PERSON]);
    expect(org.ids('Contact')).toEqual([LATE_CONTACT]);
    expect(org.deletes).toEqual([]);
  });

  it('asks no person flag of a contact in an org without person accounts', async () => {
    const org = tiedTargetOrg(USER_ID);
    org.shape('Account', {
      children: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
    // No IsPersonAccount: the fake refuses the column, as the org does.
    org.shape('Contact', { references: { AccountId: ['Account'] } });
    org.add('Account', made(BUSINESS));
    org.add('Contact', made(FLOW_CONTACT, { AccountId: BUSINESS }));

    const listing = await listSweep(sweepOrgOf(org.conn as never, 'test'), {
      ...run,
      created: [{ objectApiName: 'Account', ids: [BUSINESS] }],
      remap: new Set([BUSINESS.slice(0, 15)]),
    });

    expect(listing.found).toMatchObject([{ objectApiName: 'Contact', count: 1 }]);
    expect(listing.unread).toEqual([]);
    expect(org.queries.some((q) => q.includes('IsPersonAccount'))).toBe(false);
  });
});

describe('listSweep: the feed post of a record’s creation', () => {
  const USER_ID = '005000000000001AAA';
  const CASE = '500000000000001AAA';
  const LATE_CASE = '500000000000009AAA';
  const ACCOUNT = '001000000000001AAA';
  const POST = '0D5000000000001AAA';
  const LATE_POST = '0D5000000000009AAA';
  const FLOW_POST = '0D5000000000002AAA';
  const COMMENT = '0D7000000000001AAA';
  const FIRST = '2026-12-07T08:48:30.000Z';
  const LAST = '2026-12-07T08:48:38.000Z';
  const IN_THE_SAVE = '2026-12-07T08:48:38.000+0000';
  const LATER = '2026-12-07T08:48:43.000+0000';
  const made = (recordId: string, more: Record<string, unknown> = {}) => ({
    Id: recordId,
    CreatedById: USER_ID,
    CreatedDate: IN_THE_SAVE,
    LastModifiedDate: IN_THE_SAVE,
    LastModifiedById: USER_ID,
    SystemModstamp: IN_THE_SAVE,
    ...more,
  });
  const later = { CreatedDate: LATER, LastModifiedDate: LATER, SystemModstamp: LATER };
  // The columns the real objects keep (`src/test/describes`): a case, a feed
  // item and a feed comment have no Name, and neither feed object says who
  // last modified it.
  const unnamed = TIED_DEFAULT_FIELDS.filter((field) => field !== 'Name');
  const feedOrg = () => {
    const org = tiedTargetOrg(USER_ID);
    org.shape('Account', {
      children: [{ childSObject: 'Case', field: 'AccountId', cascadeDelete: false }],
    });
    org.shape('Case', {
      fields: unnamed,
      references: { AccountId: ['Account'] },
      children: [{ childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true }],
    });
    org.shape('FeedItem', {
      fields: [...unnamed.filter((field) => field !== 'LastModifiedById'), 'Type'],
      references: { ParentId: ['Case'] },
      children: [{ childSObject: 'FeedComment', field: 'FeedItemId', cascadeDelete: true }],
    });
    org.shape('FeedComment', {
      fields: ['Id', 'CreatedById', 'CreatedDate', 'SystemModstamp'],
      references: { FeedItemId: ['FeedItem'] },
    });
    return org;
  };
  const caseRun = {
    writtenBetween: { first: FIRST, last: LAST },
    created: [{ objectApiName: 'Case', ids: [CASE] }],
    remap: new Set([CASE.slice(0, 15)]),
    automation: { creates: [] },
    runUserId: USER_ID,
    ties: {},
  };

  it('counts no post of a record’s creation as made for the run, and still ties what hangs under it', async () => {
    // Live, the read after a sync of 622 cases into an org whose feed tracks
    // cases said "FeedItem: 622" made by the target's automation, which made
    // none, and --sweep-list that it would delete the 622.
    const org = feedOrg();
    org.add('Case', made(CASE));
    org.add(
      'FeedItem',
      // The platform's, written in the case's save.
      made(POST, { Type: 'CreateRecordEvent', ParentId: CASE }),
      // A flow's post on the case.
      made(FLOW_POST, { Type: 'TextPost', ParentId: CASE }),
    );
    // A flow's comment under the platform's post only.
    org.add('FeedComment', made(COMMENT, { FeedItemId: POST }));

    const listing = await listSweep(sweepOrgOf(org.conn as never, 'test'), caseRun);

    const found = listing.found.map((f) => [f.objectApiName, f.count, f.classes?.made]);
    expect(found.sort()).toEqual([
      ['FeedComment', 1, 1],
      ['FeedItem', 1, 1],
    ]);
    expect(listing.unread).toEqual([]);
  });

  it('takes a case the automation made after the run’s last write with the post of its creation', async () => {
    // Left out of every class, the post was judged by its own date, after the
    // run's end, and kept the very case the sweep took.
    const org = feedOrg();
    org.add('Account', made(ACCOUNT));
    org.add('Case', made(LATE_CASE, { ...later, AccountId: ACCOUNT }));
    org.add(
      'FeedItem',
      made(LATE_POST, { ...later, Type: 'CreateRecordEvent', ParentId: LATE_CASE }),
    );
    const accountRun = {
      ...caseRun,
      created: [{ objectApiName: 'Account', ids: [ACCOUNT] }],
      remap: new Set([ACCOUNT.slice(0, 15)]),
    };

    const result = await sweepRunRecords(
      sweepOrgOf(org.conn as never, 'test'),
      accountRun,
      NO_SPANS,
    );

    expect(result.status).toBe('success');
    expect(result.objects).toMatchObject([{ objectApiName: 'Case', found: 1, deleted: 1 }]);
    expect(org.ids('Case')).toEqual([]);
    expect(org.ids('FeedItem')).toEqual([]);
    // The post goes with its case, never on its own.
    expect(org.deletes.map((call) => call.object)).toEqual(['Case']);
  });

  it('takes a contact the automation made after the run’s last write with the direct relation the platform wrote with it', async () => {
    // What the platform adds to a record goes with any record a sweep takes,
    // not only with the run's: read against the run's records alone, the
    // direct relation of a contact a flow made 5 s after the run, dated with
    // it, kept the very contact the sweep took.
    const CONTACT = '003000000000009AAA';
    const RELATION = '07k000000000009AAA';
    const org = tiedTargetOrg(USER_ID);
    org.shape('Account', {
      children: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: false }],
    });
    org.shape('Contact', {
      references: { AccountId: ['Account'] },
      children: [
        { childSObject: 'AccountContactRelation', field: 'ContactId', cascadeDelete: true },
      ],
    });
    org.shape('AccountContactRelation', {
      fields: [...unnamed, 'IsDirect'],
      references: { AccountId: ['Account'], ContactId: ['Contact'] },
    });
    org.add('Account', made(ACCOUNT));
    org.add('Contact', made(CONTACT, { ...later, AccountId: ACCOUNT }));
    org.add(
      'AccountContactRelation',
      made(RELATION, { ...later, IsDirect: true, AccountId: ACCOUNT, ContactId: CONTACT }),
    );
    const accountRun = {
      ...caseRun,
      created: [{ objectApiName: 'Account', ids: [ACCOUNT] }],
      remap: new Set([ACCOUNT.slice(0, 15)]),
    };

    const result = await sweepRunRecords(
      sweepOrgOf(org.conn as never, 'test'),
      accountRun,
      NO_SPANS,
    );

    expect(result.status).toBe('success');
    expect(result.objects).toMatchObject([{ objectApiName: 'Contact', found: 1, deleted: 1 }]);
    expect(org.ids('Contact')).toEqual([]);
    expect(org.ids('AccountContactRelation')).toEqual([]);
    expect(org.deletes.map((call) => call.object)).toEqual(['Contact']);
  });
});

describe('listSweep: the posts the platform writes for a change the run made', () => {
  const USER_ID = '005000000000001AAA';
  const COLLEAGUE_ID = '005000000000002AAA';
  const AUTOMATED_ID = '005000000000009AAA';
  const CASE = '500000000000001AAA';
  const OTHER_CASE = '500000000000002AAA';
  const TRACKED = '0D5000000000001AAA';
  const STATUS = '0D5000000000002AAA';
  const FLOW_POST = '0D5000000000003AAA';
  const LONG_BEFORE = '2026-12-01T10:00:00.000+0000';
  const FIRST = '2026-12-13T11:21:30.000Z';
  const LAST = '2026-12-13T11:21:38.000Z';
  /** The second of a write of the run's, inside its span. */
  const IN_THE_SAVE = '2026-12-13T11:21:34.000+0000';
  /** Half a minute after the run's last write: an asynchronous path's change. */
  const AFTER = '2026-12-13T11:22:08.000+0000';
  const at = (when: string) => ({
    CreatedDate: when,
    LastModifiedDate: when,
    SystemModstamp: when,
  });
  const post = (
    recordId: string,
    type: string,
    parent: string,
    when = IN_THE_SAVE,
    by = USER_ID,
  ) => ({
    Id: recordId,
    CreatedById: by,
    ...at(when),
    Type: type,
    ParentId: parent,
  });
  // The columns the real objects keep (`src/test/describes`): a case and a
  // feed item have no Name, and a feed item says not who last modified it.
  const unnamed = TIED_DEFAULT_FIELDS.filter((field) => field !== 'Name');
  /** An org whose feed tracks cases, two cases in it, made before the run. */
  const trackedOrg = () => {
    const org = tiedTargetOrg(USER_ID);
    org.shape('Case', {
      fields: unnamed,
      children: [{ childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true }],
    });
    org.shape('FeedItem', {
      fields: [...unnamed.filter((field) => field !== 'LastModifiedById'), 'Type'],
      references: { ParentId: ['Case'] },
    });
    org.shape('User', { fields: ['Id', 'Name', 'UserType'] });
    org.add('User', { Id: AUTOMATED_ID, Name: 'Automated Process', UserType: 'AutomatedProcess' });
    for (const one of [CASE, OTHER_CASE]) {
      org.add('Case', {
        Id: one,
        CreatedById: COLLEAGUE_ID,
        ...at(LONG_BEFORE),
        LastModifiedById: USER_ID,
        LastModifiedDate: IN_THE_SAVE,
      });
    }
    return org;
  };
  /** A Sync run that only wrote over the first case, its writes dated by the run's span. */
  const overRun = (between?: ForgeWrittenBetween): SweepInput => ({
    writtenBetween: { first: FIRST, last: LAST },
    created: [],
    remap: new Set([CASE.slice(0, 15)]),
    automation: { creates: [] },
    runUserId: USER_ID,
    ties: {
      writtenOver: [{ objectApiName: 'Case', ids: [CASE], ...(between ? { between } : {}) }],
    },
  });
  const feedOf = (listing: { found: Array<{ objectApiName: string }> }) =>
    listing.found.find((found) => found.objectApiName === 'FeedItem');

  it('says neither the tracked change nor the status post of a case the run wrote over made by the automation, and --sweep deletes neither', async () => {
    // Live, an update of a case under the run's user wrote, within the second
    // of the write and as that user, a TrackedChange and a ChangeStatusPost on
    // the case: both were listed as made by the target's automation, and a
    // sweep would have deleted the case's history of the run's own change.
    const org = trackedOrg();
    org.add(
      'FeedItem',
      post(TRACKED, 'TrackedChange', CASE),
      post(STATUS, 'ChangeStatusPost', CASE),
      // A flow's post on the case, in the same save: the automation's.
      post(FLOW_POST, 'TextPost', CASE),
    );

    const listing = await listSweep(sweepOrgOf(org.conn as never, 'test'), overRun());

    expect(feedOf(listing)).toMatchObject({
      count: 1,
      classes: { made: 0, madeOver: 1, late: 0, untied: 0 },
    });
    expect(listing.unread).toEqual([]);

    const result = await sweepRunRecords(
      sweepOrgOf(org.conn as never, 'test'),
      overRun(),
      NO_SPANS,
    );

    expect(result.status).toBe('success');
    expect(org.deletes).toEqual([{ object: 'FeedItem', ids: [FLOW_POST] }]);
    expect(org.ids('FeedItem')).toEqual([TRACKED, STATUS]);
  });

  it('still lists a change posted after the run’s writes, by its Automated Process user, or on a record the run did not write', async () => {
    const org = trackedOrg();
    org.add(
      'FeedItem',
      // An asynchronous path's change, half a minute after the run's last write.
      post('0D5000000000004AAA', 'TrackedChange', CASE, AFTER),
      // A scheduled path's, as the Automated Process user, in the save.
      post('0D5000000000005AAA', 'TrackedChange', CASE, IN_THE_SAVE, AUTOMATED_ID),
      // A change of a case the run never wrote.
      post('0D5000000000006AAA', 'ChangeStatusPost', OTHER_CASE),
      // A colleague's: never read.
      post('0D5000000000007AAA', 'TrackedChange', CASE, IN_THE_SAVE, COLLEAGUE_ID),
    );

    const listing = await listSweep(sweepOrgOf(org.conn as never, 'test'), overRun());

    expect(feedOf(listing)).toMatchObject({
      count: 3,
      classes: { made: 0, madeOver: 1, late: 1, untied: 1 },
    });
  });

  it('reads a change posted while the run wrote other objects as no write of the case, when the run dated those of the case', async () => {
    const org = trackedOrg();
    org.add('FeedItem', post(TRACKED, 'TrackedChange', CASE, '2026-12-13T11:21:37.000+0000'));

    const listing = await listSweep(
      sweepOrgOf(org.conn as never, 'test'),
      overRun({ first: FIRST, last: '2026-12-13T11:21:31.000Z' }),
    );

    expect(feedOf(listing)).toMatchObject({ count: 1, classes: { madeOver: 1 } });
  });

  it.each([
    ['within its span', IN_THE_SAVE],
    ['the second after its last write', '2026-12-13T11:21:39.000+0000'],
  ])(
    'lists none of the posts of a change to a case the run created, %s, which go with the case its removal takes',
    async (_, changed) => {
      // The run creates the case, then writes a lookup it held back onto it, or
      // gives it its status back: the platform posts that change on the case, as
      // the run's user. Those posts were said made by the target's automation.
      const CREATED = '500000000000009AAA';
      const MADE = '2026-12-13T11:21:31.000+0000';
      const org = trackedOrg();
      org.add('Case', {
        Id: CREATED,
        CreatedById: USER_ID,
        ...at(MADE),
        LastModifiedById: USER_ID,
      });
      org.add(
        'FeedItem',
        post('0D5000000000008AAA', 'CreateRecordEvent', CREATED, MADE),
        post(TRACKED, 'TrackedChange', CREATED, changed),
        post(STATUS, 'ChangeStatusPost', CREATED, changed),
      );
      const run: SweepInput = {
        writtenBetween: { first: FIRST, last: LAST },
        created: [{ objectApiName: 'Case', ids: [CREATED] }],
        remap: new Set([CREATED.slice(0, 15)]),
        automation: { creates: [] },
        runUserId: USER_ID,
        ties: {},
      };

      expect((await listSweep(sweepOrgOf(org.conn as never, 'test'), run)).found).toEqual([]);

      const sweepOrg = sweepOrgOf(org.conn as never, 'test');
      const parts = sweepParts(sweepOrg, run, NO_SPANS);
      const outcome = await removeRunRecords(
        sweepOrg,
        [{ objectApiName: 'Case', ids: [CREATED] }],
        {
          runStartedAt: new Date(FIRST),
          runEndedAt: new Date(LAST),
          runUserId: USER_ID,
          includeChanged: false,
          sweep: (splitting) => parts.first(splitting),
          automationMade: parts.automationMade,
          afterRemoval: (splitting) => parts.afterRemoval(splitting),
        },
      );

      expect(outcome.objects).toMatchObject([
        { objectApiName: 'Case', deleted: 1, keptDependents: 0 },
      ]);
      expect(org.ids('Case')).toEqual([CASE, OTHER_CASE]);
      expect(org.ids('FeedItem')).toEqual([]);
      expect(parts.result().status).toBe('success');
    },
  );

  it('still lists, on a case the run created, a change posted five seconds after its last write or as the Automated Process user', async () => {
    const CREATED = '500000000000009AAA';
    const org = trackedOrg();
    org.add('Case', {
      Id: CREATED,
      CreatedById: USER_ID,
      ...at('2026-12-13T11:21:31.000+0000'),
      LastModifiedById: USER_ID,
    });
    org.add(
      'FeedItem',
      post(TRACKED, 'TrackedChange', CREATED, '2026-12-13T11:21:43.000+0000'),
      post(STATUS, 'ChangeStatusPost', CREATED, IN_THE_SAVE, AUTOMATED_ID),
    );

    const listing = await listSweep(sweepOrgOf(org.conn as never, 'test'), {
      writtenBetween: { first: FIRST, last: LAST },
      created: [{ objectApiName: 'Case', ids: [CREATED] }],
      remap: new Set([CREATED.slice(0, 15)]),
      automation: { creates: [] },
      runUserId: USER_ID,
      ties: {},
    });

    expect(feedOf(listing)).toMatchObject({ count: 2 });
  });
});

/**
 * `sweep`, its pages after the first served from the records of `org` in the
 * order of their ids, as the org serves them: the first page of each read
 * goes through the fake org and its refusals, and a later page of the same
 * read only picks the next records. A fake that filters and sorts every
 * record for each page takes minutes over a hundred thousand of them.
 */
function pagedFast(
  sweep: CountingOrg,
  org: ReturnType<typeof tiedTargetOrg>,
): CountingOrg & { statements: string[] } {
  const statements: string[] = [];
  const asked = new Set<string>();
  const sorted = new Map<string, Array<Record<string, unknown> & { Id: string }>>();
  const PAGED =
    /^(SELECT (.+) FROM (\w+) WHERE CreatedById = '(\w+)' AND CreatedDate >= (\S+) AND CreatedDate <= (\S+))( AND Id > '(\w+)')? ORDER BY Id LIMIT (\d+)$/;
  return {
    ...sweep,
    statements,
    async queryDeleted(soql: string) {
      statements.push(soql);
      return sweep.queryDeleted(soql);
    },
    async query(soql: string) {
      statements.push(soql);
      const paged = PAGED.exec(soql);
      if (!paged || paged[7] === undefined || !asked.has(paged[1])) {
        if (paged) asked.add(paged[1]);
        return sweep.query(soql);
      }
      const [, , columns, object, user, from, to, , after, limit] = paged;
      let rows = sorted.get(object);
      if (!rows) {
        rows = [...(org.rows.get(object) ?? [])].sort((a, b) => (a.Id < b.Id ? -1 : 1));
        sorted.set(object, rows);
      }
      let low = 0;
      let high = rows.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (rows[middle].Id <= after) low = middle + 1;
        else high = middle;
      }
      const page: Array<Record<string, unknown>> = [];
      for (let at = low; at < rows.length && page.length < Number(limit); at++) {
        const row = rows[at];
        const created = Date.parse(String(row.CreatedDate));
        if (row.CreatedById !== user || created < Date.parse(from) || created > Date.parse(to)) {
          continue;
        }
        page.push(Object.fromEntries(columns.split(', ').map((name) => [name, row[name] ?? null])));
      }
      return { totalSize: page.length, records: page };
    },
  };
}

describe('listSweep: what the platform writes with a record counts against no bound, and in no other part', () => {
  const USER_ID = '005000000000001AAA';
  const FIRST = '2026-12-06T19:33:41.000Z';
  const LAST = '2026-12-06T19:33:48.000Z';
  const IN_THE_SAVE = '2026-12-06T19:33:46.000+0000';
  const BUSINESS = '001000000000001AAA';
  /** The `n`-th record of an object, by its key prefix. */
  const nth = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
  const made = (recordId: string, more: Record<string, unknown> = {}) => ({
    Id: recordId,
    CreatedById: USER_ID,
    CreatedDate: IN_THE_SAVE,
    LastModifiedDate: IN_THE_SAVE,
    LastModifiedById: USER_ID,
    SystemModstamp: IN_THE_SAVE,
    ...more,
  });
  // The columns the real objects keep (`src/test/describes`): a case and a
  // feed item have no Name, and a feed item says not who last modified it.
  const unnamed = TIED_DEFAULT_FIELDS.filter((field) => field !== 'Name');
  const runOf = (created: SweepInput['created'], more: Partial<SweepInput> = {}): SweepInput => ({
    writtenBetween: { first: FIRST, last: LAST },
    created,
    remap: new Set(created.flatMap(({ ids }) => ids.map((x) => x.slice(0, 15)))),
    automation: { creates: [] },
    runUserId: USER_ID,
    ties: {},
    ...more,
  });
  /** An org with person accounts, whose feed tracks cases. */
  const platformOrg = () => {
    const org = tiedTargetOrg(USER_ID);
    org.shape('Account', {
      fields: [...TIED_DEFAULT_FIELDS, 'IsPersonAccount'],
      children: [
        { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
        { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
      ],
    });
    org.shape('Contact', {
      fields: [...TIED_DEFAULT_FIELDS, 'IsPersonAccount'],
      references: { AccountId: ['Account'] },
    });
    org.shape('Case', {
      fields: unnamed,
      children: [
        { childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true },
        { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
      ],
    });
    org.shape('FeedItem', {
      fields: [...unnamed.filter((field) => field !== 'LastModifiedById'), 'Type'],
      references: { ParentId: ['Case'] },
    });
    org.shape('Task', { references: { WhatId: ['Account', 'Case'] } });
    return org;
  };
  /** The lines the read after the run prints of `org`. */
  const linesAfterRun = async (org: ReturnType<typeof platformOrg>, run: SweepInput) =>
    orgReactionLines(
      await observeOrgReaction(sweepOrgOf(org.conn as never, 'test'), async () => run, {
        runUserId: USER_ID,
        most: 1_000,
      }),
    ).join('\n');

  it('counts no person account’s own contact against the bound: what a flow made beside them is listed, not said past it', async () => {
    // Pushed with its flag, then counted against the bound, a person account's
    // contact made an object of 9 999 contacts a flow made one past it: the
    // read after the run said "could not look at 1 object(s): Contact", and
    // --sweep-list that it would delete none of them.
    const PERSONS = [nth('001', 2), nth('001', 3)];
    const org = platformOrg();
    org.add(
      'Account',
      made(BUSINESS, { IsPersonAccount: false }),
      ...PERSONS.map((person) => made(person, { IsPersonAccount: true })),
    );
    org.add(
      'Contact',
      ...PERSONS.map((person, at) =>
        made(nth('003', at + 1), { IsPersonAccount: true, AccountId: person }),
      ),
      ...Array.from({ length: SWEEP_OBJECT_BOUND - 1 }, (_, n) =>
        made(nth('003', n + 100), { IsPersonAccount: false, AccountId: BUSINESS }),
      ),
    );
    const run = runOf([{ objectApiName: 'Account', ids: [BUSINESS, ...PERSONS] }]);

    const listing = await listSweep(sweepOrgOf(org.conn as never, 'test'), run);

    expect(listing.found).toEqual([
      expect.objectContaining({
        objectApiName: 'Contact',
        count: SWEEP_OBJECT_BOUND - 1,
        classes: expect.objectContaining({ made: SWEEP_OBJECT_BOUND - 1 }),
      }),
    ]);
    expect(listing.found[0].overBound).toBeUndefined();
    const lines = await linesAfterRun(org, run);
    expect(lines).toContain(`Contact: ${SWEEP_OBJECT_BOUND - 1}`);
    expect(lines).not.toContain('could not look at');
  });

  it('counts no post of a record’s creation against the bound: the posts a flow wrote beside them are listed, not said past it', async () => {
    const CASES = [nth('500', 1), nth('500', 2)];
    const org = platformOrg();
    org.add('Case', ...CASES.map((one) => made(one)));
    org.add(
      'FeedItem',
      ...CASES.map((one, at) =>
        made(nth('0D5', at + 1), { Type: 'CreateRecordEvent', ParentId: one }),
      ),
      ...Array.from({ length: SWEEP_OBJECT_BOUND - 1 }, (_, n) =>
        made(nth('0D5', n + 100), { Type: 'TextPost', ParentId: CASES[0] }),
      ),
    );
    const run = runOf([{ objectApiName: 'Case', ids: CASES }]);

    const listing = await listSweep(sweepOrgOf(org.conn as never, 'test'), run);

    expect(listing.found).toEqual([
      expect.objectContaining({
        objectApiName: 'FeedItem',
        count: SWEEP_OBJECT_BOUND - 1,
        classes: expect.objectContaining({ made: SWEEP_OBJECT_BOUND - 1 }),
      }),
    ]);
    expect(listing.found[0].overBound).toBeUndefined();
    expect(await linesAfterRun(org, run)).not.toContain('could not look at');
  });

  it('still says past the bound an object whose records it would take outnumber it, the platform’s left out of the count', async () => {
    const org = platformOrg();
    org.add('Account', made(BUSINESS, { IsPersonAccount: false }));
    org.add('Account', made(nth('001', 2), { IsPersonAccount: true }));
    org.add(
      'Contact',
      made(nth('003', 1), { IsPersonAccount: true, AccountId: nth('001', 2) }),
      ...Array.from({ length: SWEEP_OBJECT_BOUND + 1 }, (_, n) =>
        made(nth('003', n + 100), { IsPersonAccount: false, AccountId: BUSINESS }),
      ),
    );

    const listing = await listSweep(
      sweepOrgOf(org.conn as never, 'test'),
      runOf([{ objectApiName: 'Account', ids: [BUSINESS, nth('001', 2)] }]),
    );

    expect(listing.found).toEqual([
      { objectApiName: 'Contact', count: SWEEP_OBJECT_BOUND, names: [], overBound: true },
    ]);
  });

  it('reads when the run’s records were made, and what points at the platform’s rows, only for those a record it may take hangs from', async () => {
    // A flow's task under the contact of the first person account, 63 s after
    // the account was made: late, by the account's own date, as ever. Nothing
    // hangs under the second one's contact: neither its account's date nor
    // what points at its contact is read.
    const [FIRST_PERSON, SECOND_PERSON] = [nth('001', 2), nth('001', 3)];
    const [FIRST_CONTACT, SECOND_CONTACT] = [nth('003', 2), nth('003', 3)];
    const MADE = '2026-12-06T19:33:42.000+0000';
    const TASK_AT = '2026-12-06T19:34:45.000+0000';
    const org = platformOrg();
    org.shape('Account', { references: { PersonContactId: ['Contact'] } });
    org.shape('Contact', {
      children: [{ childSObject: 'Task', field: 'WhoId', cascadeDelete: true }],
    });
    org.shape('Task', { references: { WhatId: ['Account', 'Case'], WhoId: ['Contact'] } });
    const when = (at: string) => ({ CreatedDate: at, LastModifiedDate: at, SystemModstamp: at });
    org.add(
      'Account',
      ...[FIRST_PERSON, SECOND_PERSON].map((person, at) =>
        made(person, {
          ...when(MADE),
          IsPersonAccount: true,
          PersonContactId: [FIRST_CONTACT, SECOND_CONTACT][at],
        }),
      ),
    );
    org.add(
      'Contact',
      made(FIRST_CONTACT, { ...when(MADE), IsPersonAccount: true, AccountId: FIRST_PERSON }),
      made(SECOND_CONTACT, { ...when(MADE), IsPersonAccount: true, AccountId: SECOND_PERSON }),
    );
    org.add('Task', made(nth('00T', 1), { ...when(TASK_AT), WhoId: FIRST_CONTACT }));

    const listing = await listSweep(
      sweepOrgOf(org.conn as never, 'test'),
      runOf([{ objectApiName: 'Account', ids: [FIRST_PERSON, SECOND_PERSON] }]),
    );

    expect(listing.found).toEqual([
      expect.objectContaining({
        objectApiName: 'Task',
        count: 1,
        classes: expect.objectContaining({ made: 0, late: 1 }),
      }),
    ]);
    const read = (start: string) => org.queries.filter((soql) => soql.startsWith(start));
    expect(read('SELECT Id, CreatedDate FROM Account WHERE')).toEqual([
      `SELECT Id, CreatedDate FROM Account WHERE Id IN ('${FIRST_PERSON}')`,
    ]);
    expect(read('SELECT Id, PersonContactId FROM Account WHERE')).toEqual([
      `SELECT Id, PersonContactId FROM Account WHERE PersonContactId IN ('${FIRST_CONTACT}')`,
    ]);
  });

  it('reads the contacts of a hundred thousand person accounts in linear time, and sends no query per contact', async () => {
    // Read on past the bound as the links they are, the contacts of a run of
    // person accounts are what the sweep reads them for, and no more: a
    // query of the accounts pointing at them and one of when the accounts
    // were made, per 200 contacts, came to 1 000 queries for none it could take.
    const SIZE = 100_000;
    const org = platformOrg();
    // The real account names its own contact.
    org.shape('Account', { references: { PersonContactId: ['Contact'] } });
    const persons = Array.from({ length: SIZE }, (_, n) => nth('001', n + 10));
    org.add(
      'Account',
      made(BUSINESS, { IsPersonAccount: false }),
      ...persons.map((person, n) =>
        made(person, { IsPersonAccount: true, PersonContactId: nth('003', n + 10) }),
      ),
    );
    org.add(
      'Contact',
      ...persons.map((person, n) =>
        made(nth('003', n + 10), { IsPersonAccount: true, AccountId: person }),
      ),
      // A flow's, under the business account.
      made(nth('003', 1), { IsPersonAccount: false, AccountId: BUSINESS }),
    );
    const sweepOrg = pagedFast(sweepOrgOf(org.conn as never, 'test'), org);

    const worked = cpuTimer();
    const listing = await listSweep(
      sweepOrg,
      runOf([{ objectApiName: 'Account', ids: [BUSINESS, ...persons] }]),
    );
    const took = worked();

    expect(listing.found).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', count: 1, classes: expect.anything() }),
    ]);
    expect(listing.found[0].classes?.made).toBe(1);
    // One of each, for the contact the flow made.
    expect(sweepOrg.statements.filter((soql) => soql.includes('PersonContactId IN'))).toHaveLength(
      1,
    );
    expect(
      sweepOrg.statements.filter((soql) => soql.startsWith('SELECT Id, CreatedDate FROM Account')),
    ).toHaveLength(1);
    // A page of 2 000 of each object the run's user created in its window,
    // the run's own accounts among them, and a few more.
    expect(sweepOrg.statements.length).toBeLessThan(2 * (SIZE / 2_000 + 1) + 20);
    // Nothing per record but the reading: a slow runner has ample room.
    expect(took).toBeLessThan(20_000);
  });

  it('counts for another part of the run neither the contact of its person account nor the post of its case’s creation, and still what a flow hung under them', async () => {
    // The loop that counts another part's records read neither flag: the
    // removal of the part's summary was said to leave those records of that
    // part, which its own sweep never counts, the platform deleting them with
    // their account and their case.
    const PERSON = nth('001', 2);
    const CASE = nth('500', 1);
    const org = platformOrg();
    org.add(
      'Account',
      made(BUSINESS, { IsPersonAccount: false }),
      made(PERSON, { IsPersonAccount: true }),
    );
    org.add('Contact', made(nth('003', 1), { IsPersonAccount: true, AccountId: PERSON }));
    org.add('Case', made(CASE));
    org.add('FeedItem', made(nth('0D5', 1), { Type: 'CreateRecordEvent', ParentId: CASE }));
    // A flow's task under the other part's case: that part's.
    org.add('Task', made(nth('00T', 1), { WhatId: CASE }));

    const listing = await listSweep(
      sweepOrgOf(org.conn as never, 'test'),
      runOf([{ objectApiName: 'Account', ids: [BUSINESS] }], {
        otherParts: [
          {
            part: 1,
            created: [
              { objectApiName: 'Account', ids: [PERSON] },
              { objectApiName: 'Case', ids: [CASE] },
            ],
          },
        ],
        remap: new Set([BUSINESS, PERSON, CASE].map((x) => x.slice(0, 15))),
      }),
    );

    expect(listing.otherParts).toEqual([
      { part: 1, objects: [{ objectApiName: 'Task', count: 1 }] },
    ]);
    expect(listing.found).toEqual([]);
    expect(listing.unread).toEqual([]);
  });
});

describe('listSweep', () => {
  it('lists, per object, what the run’s user created in the window that the run’s remap does not hold', async () => {
    const org = orgAfterRun();
    org.add('Task', onCase(1, 'Welcome call'), onCase(2, 'Follow up', RUN_USER, JUST_AFTER));
    org.add('Asset', {
      ...rec(id('02i', 1), 'Insured risk', RUN_USER, DURING),
      ContactId: id('003', 1),
    });

    const listing = await listSweep(org, input());

    expect(listing.refusal).toBeUndefined();
    expect(listing.window).toEqual({ from: '2026-10-15T08:59:59Z', to: '2026-10-15T09:03:00Z' });
    expect(listing.found).toMatchObject([
      { objectApiName: 'Task', count: 2, names: ['Welcome call', 'Follow up'] },
      { objectApiName: 'Asset', count: 1, names: ['Insured risk'] },
    ]);
    // The run's own case and contact are in its remap: never listed.
    expect(listing.found.map((found) => found.objectApiName)).not.toContain('Case');
    expect(listing.handWork).toEqual([]);
    expect(org.deletes).toEqual([]);
  });

  it('looks at the objects the run wrote, the side objects the org has, what the automation creates and the hand-work objects', async () => {
    const org = orgAfterRun();
    const listing = await listSweep(org, input());
    expect(listing.looked).toEqual([
      'Case',
      'Contact',
      'Task',
      'FeedItem',
      'Asset',
      'Account',
      'Opportunity',
    ]);
    // Side objects the org does not have are no object to sweep, and not said.
    expect(listing.unread).toEqual([]);
    expect(SWEEP_SIDE_OBJECTS).toEqual(
      expect.arrayContaining(['Task', 'Event', 'FeedItem', 'EmailMessage', 'CaseComment']),
    );
    expect(HAND_WORK_OBJECTS).toContain('Opportunity');
  });

  it('looks at the object of the call a run stopped during, which it created none of, and finds what that call left', async () => {
    // A seed cut during its first call of a custom object: none of its
    // records was named, the object was neither the run's nor a side or hand
    // work object, and the listing the removal pointed to never looked at it.
    const org = orgAfterRun();
    org.shape('Widget__c', {});
    org.add('Widget__c', rec(id('a00', 1), 'Widget 1', RUN_USER, SOON_AFTER));

    const listing = await listSweep(org, input({ calledObjects: ['Widget__c'] }));

    expect(listing.looked.slice(0, 3)).toEqual(['Case', 'Contact', 'Widget__c']);
    expect(listing.found).toEqual(
      expect.arrayContaining([expect.objectContaining({ objectApiName: 'Widget__c', count: 1 })]),
    );
    // Without it, the object is not looked at.
    expect((await listSweep(org, input())).looked).not.toContain('Widget__c');
  });

  describe('of a run that stopped during a call the org may run for ten minutes', () => {
    /** The run stopped half a minute after its last write, during a call of widgets. */
    const CALLED = [{ objectApiName: 'Widget__c', at: '2026-10-15T09:02:30.000Z', ahead: 0 }];
    /** Seven minutes after that call went: long past the window of the run's own writes. */
    const LANDED = '2026-10-15T09:09:30.000+0000';
    const asked = (overrides: Partial<SweepInput> = {}): SweepInput =>
      input({ calledObjects: ['Widget__c'], calls: CALLED, ...overrides });
    const orgOfWidgets = (created: string): TiedOrg => {
      const org = orgAfterRun();
      org.shape('Widget__c', {});
      org.add('Widget__c', rec(id('a00', 1), 'Widget 1', RUN_USER, created));
      return org;
    };
    const widgetsOf = (listing: ForgeSweepListing): number =>
      [...listing.found, ...listing.handWork]
        .filter(({ objectApiName }) => objectApiName === 'Widget__c')
        .reduce((sum, { count }) => sum + count, 0);

    it('lists what the call wrote after the run’s window, and says when it was read, by the org’s clock', async () => {
      // The call held on a lock wrote its widget minutes after the run was
      // killed: no list named it, and the listing that found nothing settled it.
      const org = orgOfWidgets(LANDED);
      org.serverTime = async () => '2026-10-15T09:20:00.000Z';

      const listing = await listSweep(org, asked());

      expect(widgetsOf(listing)).toBe(1);
      expect(listing.readAt).toBe('2026-10-15T09:20:00.000Z');
      // The window said is the run's own: the others are looked at no further.
      expect(listing.window?.to).toBe('2026-10-15T09:03:00Z');
      expect(widgetsOf(await listSweep(org, asked({ calls: [] })))).toBe(0);
    });

    it('lists it past an earlier removal of the run, whose own doing ends every other list', async () => {
      const org = orgOfWidgets(LANDED);
      const listing = await listSweep(
        org,
        asked({ ties: { removalBegan: '2026-10-15T09:05:00.000Z' } }),
      );
      expect(widgetsOf(listing)).toBe(1);
    });

    it('lists nothing created once the ten minutes are over, nor what someone else created', async () => {
      expect(widgetsOf(await listSweep(orgOfWidgets(at(12 * 60)), asked()))).toBe(0);
      const org = orgAfterRun();
      org.shape('Widget__c', {});
      org.add('Widget__c', rec(id('a00', 2), 'Theirs', COLLEAGUE, LANDED));
      expect(widgetsOf(await listSweep(org, asked()))).toBe(0);
    });

    it('sweeps what landed after the window as tied to nothing: only when asked for that too', async () => {
      const org = orgOfWidgets(LANDED);
      await sweepRunRecords(org, asked(), NO_SPANS);
      expect(org.ids('Widget__c')).toHaveLength(1);
    });

    it('says no date it was read at when the org did not say its time', async () => {
      const org = orgOfWidgets(SOON_AFTER);
      org.serverTime = async () => {
        throw new Error('timed out');
      };
      const listing = await listSweep(org, asked());
      expect(listing.readAt).toBeUndefined();
      expect(widgetsOf(listing)).toBe(1);
    });

    it('asks the org its time for no run without such a call', async () => {
      const org = orgAfterRun();
      const serverTime = vi.spyOn(org, 'serverTime');
      expect((await listSweep(org, input())).readAt).toBeUndefined();
      expect(serverTime).not.toHaveBeenCalled();
    });
  });

  it('says an object it cannot tell creators by, and one the automation creates that the org lacks', async () => {
    const org = orgAfterRun();
    org.shape('ContentDocumentLink', { fields: ['Id', 'LinkedEntityId', 'SystemModstamp'] });
    const listing = await listSweep(org, input({ automation: { creates: ['Insured_Risk__c'] } }));
    expect(listing.unread).toEqual([
      {
        objectApiName: 'Insured_Risk__c',
        reason: 'The org has no such object.',
        code: 'noSuchObject',
      },
      {
        objectApiName: 'ContentDocumentLink',
        reason: expect.stringContaining('keeps no creator or creation date'),
        code: 'undated',
        undated: true,
      },
    ]);
    // Said not looked at, it is not also named among the objects looked at:
    // no read by creator and date ever covers it.
    expect(listing.looked).not.toContain('ContentDocumentLink');
  });

  it('gives each reason of its own a code a page words in its language, and none to what the org answers', async () => {
    const org = orgAfterRun();
    const describe = org.describe.bind(org);
    for (const [object, prefix] of [
      ['Task', '00T'],
      ['FeedItem', '0D5'],
      ['Asset', '02i'],
    ]) {
      org.add(object, rec(id(prefix, 1), object, RUN_USER, DURING));
    }
    org.describe = async (name) => {
      if (name === 'Asset') throw new Error('INSUFFICIENT_ACCESS: Asset');
      const described = (await describe(name)) as Record<string, unknown>;
      if (name === 'Task') return { ...described, queryable: false };
      return name === 'FeedItem' ? { ...described, deletable: false } : described;
    };
    // A case of the run's user the run did not write, and the one lookup of
    // the run's contact that would tie it.
    org.add('Case', rec(id('500', 9), 'Other case', RUN_USER, DURING));
    const query = org.query.bind(org);
    org.query = async (soql) => {
      if (soql.includes('Source_Case__c IN')) throw new Error('INVALID_FIELD: Source_Case__c');
      return query(soql);
    };

    const { unread } = await listSweep(org, input());

    const of = (name: string) => unread.find((one) => one.objectApiName === name);
    expect(of('Task')?.code).toBe('notQueryable');
    expect(of('FeedItem')?.code).toBe('notDeletable');
    expect(of('Contact')).toEqual({
      objectApiName: 'Contact',
      reason: expect.stringContaining('What its Source_Case__c points at'),
      code: 'tieUnread',
      field: 'Source_Case__c',
      said: 'INVALID_FIELD: Source_Case__c',
      mayTie: ['Case'],
    });
    expect(of('Asset')).toEqual({
      objectApiName: 'Asset',
      reason: 'INSUFFICIENT_ACCESS: Asset',
    });
  });

  it('says the lookups of a run’s object it could not describe, and that they may name any record found', async () => {
    const org = orgAfterRun();
    org.add('Lead', rec(id('00Q', 9), 'Typed by hand', RUN_USER, DURING));
    const describe = org.describe.bind(org);
    org.describe = async (name) => {
      if (name === 'Contact') throw new Error('UNKNOWN_EXCEPTION: Contact');
      return describe(name);
    };

    const { unread } = await listSweep(org, input());

    expect(unread).toContainEqual({
      objectApiName: 'Contact',
      reason:
        'What its lookups point at among the records found could not be read ' +
        '(UNKNOWN_EXCEPTION: Contact): what only they tie is left as tied to nothing.',
      code: 'tieUnread',
      said: 'UNKNOWN_EXCEPTION: Contact',
      mayPass: true,
      mayTie: expect.arrayContaining(['Lead']),
    });
  });

  it('refuses a run whose writes the target did not date, and reads nothing more', async () => {
    const org = orgAfterRun();
    const listing = await listSweep(org, input({ writtenBetween: undefined }));
    expect(listing.refusal).toMatch(/did not date this run’s writes/);
    expect(listing.refusalReasons).toEqual([{ code: 'undatedRun' }]);
    expect(org.queries).toEqual([]);
  });

  it('reads the run’s user from its records in the recycle bin once a removal took them', async () => {
    const org = orgAfterRun();
    await org.destroy('Case', [id('500', 1)]);
    await org.destroy('Contact', [id('003', 1)]);
    org.add('Task', onCase(1, 'Welcome call'));
    org.deletes.length = 0;

    const listing = await listSweep(org, input());

    expect(listing.refusal).toBeUndefined();
    expect(listing.found).toMatchObject([
      { objectApiName: 'Task', count: 1, names: ['Welcome call'] },
    ]);
  });

  it('takes the user it is told for a run that created nothing: a Sync run that only wrote over records', async () => {
    const org = orgAfterRun();
    // It created no case and no contact.
    org.rows.set('Case', []);
    org.rows.set('Contact', []);
    org.add('Task', rec(id('00T', 1), 'Account updated', RUN_USER, DURING));
    org.add('Task', rec(id('00T', 2), 'A colleague’s', COLLEAGUE, DURING));

    const listing = await listSweep(org, input({ created: [], user: RUN_USER }));

    expect(listing.refusal).toBeUndefined();
    expect(listing.found).toMatchObject([
      { objectApiName: 'Task', count: 1, names: ['Account updated'] },
    ]);
  });

  it('refuses a run that created nothing when no user is told, and lists nothing', async () => {
    const org = orgAfterRun();
    org.add('Task', rec(id('00T', 1), 'Account updated', RUN_USER, DURING));

    const listing = await listSweep(org, input({ created: [] }));

    expect(listing.refusal).toMatch(/^The run created nothing, and none of the records it wrote/);
    expect(listing.refusalReasons).toEqual([{ code: 'userUntold' }]);
    expect(listing.found).toEqual([]);
  });

  it('reads the user from the records the run created, whatever it is told', async () => {
    const org = orgAfterRun();
    org.add('Task', onCase(1, 'Welcome call'));

    const listing = await listSweep(org, input({ user: COLLEAGUE }));

    expect(listing.found).toMatchObject([
      { objectApiName: 'Task', count: 1, names: ['Welcome call'] },
    ]);
  });

  it('refuses when the run’s records name more than one creator', async () => {
    const org = orgAfterRun();
    org.rows.set('Contact', [rec(id('003', 1), 'Cloned contact', COLLEAGUE, DURING)]);
    const listing = await listSweep(org, input());
    expect(listing.refusal).toMatch(/created by 2 different users/);
    expect(listing.refusalReasons).toEqual([{ code: 'severalUsers', users: 2 }]);
  });

  it('counts an object past the bound as over it, and stops reading it there', async () => {
    const org = orgAfterRun();
    org.add(
      'FeedItem',
      ...Array.from({ length: SWEEP_OBJECT_BOUND + 1 }, (_, n) =>
        rec(id('0D5', n + 1), `Post ${n}`, RUN_USER, DURING),
      ),
    );
    const listing = await listSweep(org, input());
    expect(listing.found).toEqual([
      {
        objectApiName: 'FeedItem',
        count: SWEEP_OBJECT_BOUND,
        names: ['Post 0', 'Post 1', 'Post 2'],
        overBound: true,
      },
    ]);
  });
});

describe('sweepRunRecords', () => {
  it('deletes what is tied to the run, and nothing created outside its window or by anyone else', async () => {
    const org = orgAfterRun();
    const swept = [onCase(1, 'Welcome call'), onCase(2, 'Follow up', RUN_USER, SOON_AFTER)];
    const kept = [
      onCase(3, 'Before the run', RUN_USER, BEFORE),
      onCase(4, 'Long after the run', RUN_USER, LONG_AFTER),
      onCase(5, 'A colleague’s task', COLLEAGUE, DURING),
    ];
    org.add('Task', ...swept, ...kept);
    // An org that answers every row whatever the query asks: each row is
    // checked again before its delete is sent.
    org.answersEverything = true;

    const result = await sweepRunRecords(org, input(), NO_SPANS);

    const deleted = org.deletes.flatMap((call) => call.ids);
    expect(deleted.sort()).toEqual([id('00T', 1), id('00T', 2)]);
    expect(org.ids('Task').sort()).toEqual(kept.map((row) => row.Id).sort());
    // The run's own records, still there, are in its remap: never deleted.
    expect(org.ids('Case')).toEqual([id('500', 1)]);
    expect(result.status).toBe('success');
    expect(result.objects).toEqual([
      {
        objectApiName: 'Task',
        found: 2,
        deleted: 2,
        alreadyGone: 0,
        keptChanged: 0,
        refused: 0,
        reasons: [],
      },
    ]);
  });

  it('deletes nothing when the sweep is refused', async () => {
    const org = orgAfterRun();
    org.add('Task', onCase(1, 'Welcome call'));

    const result = await sweepRunRecords(org, input({ writtenBetween: undefined }), NO_SPANS);

    expect(result.status).toBe('refused');
    expect(result.refusal).toMatch(/did not date this run’s writes/);
    expect(result.refusalReasons).toEqual([{ code: 'undatedRun' }]);
    expect(org.deletes).toEqual([]);
  });

  it('keeps what someone changed since the run, unless the request includes it', async () => {
    const changedByColleague = onCase(1, 'Edited task', RUN_USER, DURING, {
      at: LONG_AFTER,
      by: COLLEAGUE,
    });
    const org = orgAfterRun();
    org.add('Task', changedByColleague, onCase(2, 'Untouched'));

    const result = await sweepRunRecords(org, input(), NO_SPANS);
    expect(result.objects[0]).toMatchObject({ found: 2, deleted: 1, keptChanged: 1 });
    expect(result.status).toBe('partial');
    expect(org.ids('Task')).toEqual([id('00T', 1)]);

    const again = await sweepRunRecords(org, input(), { ...NO_SPANS, includeChanged: true });
    expect(again.objects[0]).toMatchObject({ found: 1, deleted: 1, keptChanged: 0 });
    expect(org.ids('Task')).toEqual([]);
  });

  it.each([
    ['a removal of the run', 'told'],
    ['a rewind that gave records of the run back', 'org'],
  ])('takes what %s changed while it ran for no change since', async (_, saidBy) => {
    const org = orgAfterRun();
    org.add(
      'Task',
      onCase(1, 'Restamped by the removal', RUN_USER, DURING, {
        at: '2026-10-15T10:00:05.000+0000',
        by: RUN_USER,
      }),
    );
    const removalSpans = [
      { first: '2026-10-15T10:00:00.000Z', last: '2026-10-15T10:00:30.000Z', userId: RUN_USER },
    ];
    const asked =
      saidBy === 'org' ? Object.assign(org, { givenBackSpans: async () => removalSpans }) : org;
    const told = saidBy === 'told' ? removalSpans : [];
    const { found } = await listSweep(asked, input(), told);
    expect(found).toMatchObject([{ objectApiName: 'Task', count: 1 }]);
    expect(found[0]?.classes?.changed ?? 0).toBe(0);
    const result = await sweepRunRecords(asked, input(), {
      includeChanged: false,
      removalSpans: told,
    });
    expect(result.objects[0]).toMatchObject({ deleted: 1, keptChanged: 0 });
  });

  it('keeps what the removal’s own user changed as a call of an earlier removal waited for the connection to come back', async () => {
    const org = orgAfterRun();
    const during = { at: '2026-10-15T10:00:05.000+0000', by: RUN_USER };
    org.add(
      'Task',
      onCase(1, 'Theirs', RUN_USER, DURING, during),
      onCase(2, 'Restamped by the removal', RUN_USER, DURING, during),
    );
    const removalSpans = [
      {
        first: '2026-10-15T10:00:00.000Z',
        last: '2026-10-15T10:00:30.000Z',
        userId: RUN_USER,
        changedAsItWrote: [id('00T', 1)],
      },
    ];

    const { found } = await listSweep(org, input(), removalSpans);
    expect(found).toMatchObject([{ objectApiName: 'Task', count: 2, classes: { changed: 1 } }]);

    const result = await sweepRunRecords(org, input(), { includeChanged: false, removalSpans });
    expect(result.objects[0]).toMatchObject({ found: 2, deleted: 1, keptChanged: 1 });
    expect(org.ids('Task')).toEqual([id('00T', 1)]);
  });

  it('ties a record to one of the run’s past the first page of those that point at it', async () => {
    // 2,000 contacts someone else had linked to the case come first; read by
    // them alone, the case the target made for the run's contact was left as
    // tied to nothing.
    const org = orgAfterRun();
    const made = id('500', 9);
    org.add('Case', rec(made, 'Made for the contact', RUN_USER, DURING));
    const [contact] = org.rows.get('Contact') ?? [];
    contact.Source_Case__c = made;
    const query = org.query.bind(org);
    org.query = async (soql) => {
      if (!soql.includes('Source_Case__c IN')) return query(soql);
      const { records } = await query(soql.replace(/ ORDER BY .*$/, ''));
      return soql.includes('ORDER BY')
        ? { totalSize: records.length, records }
        : { totalSize: 2_000 + records.length, records: [] };
    };

    const result = await sweepRunRecords(org, input(), NO_SPANS);

    expect(result.objects).toMatchObject([{ objectApiName: 'Case', deleted: 1 }]);
  });

  it('deletes children before their parents', async () => {
    const org = orgAfterRun();
    // A contact the target's automation created under the run's case, and a
    // task on it: the contacts are looked at first, as an object the run wrote.
    org.add('Contact', {
      ...rec(id('003', 2), 'Created by a flow', RUN_USER, DURING),
      Source_Case__c: id('500', 1),
    });
    org.add('Task', {
      ...rec(id('00T', 1), 'On that contact', RUN_USER, DURING),
      WhoId: id('003', 2),
    });

    await sweepRunRecords(org, input(), NO_SPANS);

    expect(org.deletes.map((call) => call.object)).toEqual(['Task', 'Contact']);
    expect(org.ids('Contact')).toEqual([id('003', 1)]);
  });

  it('stops between two calls when asked, and says it was cancelled', async () => {
    const org = orgAfterRun();
    org.add('Task', ...Array.from({ length: 250 }, (_, n) => onCase(n + 1, `Task ${n}`)));
    const stop = new AbortController();
    org.onDelete = () => stop.abort();

    const result = await sweepRunRecords(org, input({ signal: stop.signal }), NO_SPANS);

    expect(result.status).toBe('cancelled');
    expect(org.deletes).toHaveLength(1);
    expect(org.ids('Task')).toHaveLength(50);
    // The run keeps that it did not look everywhere; one that reached its end says nothing of it.
    expect(sweepMarkOf(result, SWEPT_AT)).toMatchObject({ deleted: 200, stopped: true });
    const again = await sweepRunRecords(org, input(), NO_SPANS);
    expect(sweepMarkOf(again, SWEPT_AT, sweepMarkOf(result, SWEPT_AT))).not.toHaveProperty(
      'stopped',
    );
  });

  it('counts what the org refuses with its reason, and sends it once more once the rest has gone', async () => {
    const org = orgAfterRun();
    org.add('Task', onCase(1, 'Held a moment'), onCase(2, 'Refused for good'), onCase(3, 'Free'));
    org.refusals.set(id('00T', 1), 'records still hang from it');
    org.freedOnRetry.add(id('00T', 1));
    org.refusals.set(id('00T', 2), 'a flow refuses the delete');

    const result = await sweepRunRecords(org, input(), NO_SPANS);

    expect(result.objects[0]).toMatchObject({
      found: 3,
      deleted: 2,
      refused: 1,
      reasons: ['DELETE_FAILED: a flow refuses the delete'],
    });
    expect(result.status).toBe('partial');
  });

  it('sends again on its own, after a wait, what the org could not lock, and says so as a removal does', async () => {
    const org = orgAfterRun();
    org.add('Task', onCase(1, 'Locked a moment'), onCase(2, 'Free'));
    let locked = 1;
    const destroy = org.destroy.bind(org);
    org.destroy = async (objectApiName: string, ids: string[]): Promise<unknown> => {
      const held = objectApiName === 'Task' && locked > 0 && ids.includes(id('00T', 1));
      if (!held) return destroy(objectApiName, ids);
      locked--;
      const rest = ids.filter((recordId) => recordId !== id('00T', 1));
      const answers = rest.length > 0 ? ((await destroy(objectApiName, rest)) as unknown[]) : [];
      return ids.map((recordId) =>
        recordId === id('00T', 1)
          ? {
              id: recordId,
              success: false,
              errors: [
                {
                  statusCode: 'UNABLE_TO_LOCK_ROW',
                  message: 'unable to obtain exclusive access to this record',
                },
              ],
            }
          : answers[rest.indexOf(recordId)],
      );
    };

    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const swept = sweepRunRecords(org, input(), NO_SPANS);
      let done = false;
      void swept.finally(() => {
        done = true;
      });
      while (!done) {
        await vi.advanceTimersByTimeAsync(1_000);
        await new Promise((resolve) => setImmediate(resolve));
      }
      const result = await swept;

      // Sent again, the record went: the sweep's result said nothing of it.
      expect(org.ids('Task')).toEqual([]);
      expect(result.objects[0]).toMatchObject({
        found: 2,
        deleted: 2,
        refused: 0,
        reasons: [
          'The org could not lock 1 record(s) (UNABLE_TO_LOCK_ROW), each sent again up to 3 ' +
            'times, a wait before each: 1 deleted.',
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  /** What a trap org answered every record of a delete its trigger, querying per record, refused. */
  const LIMIT = {
    statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
    message: 'Task_Trigger: System.LimitException: Too many SOQL queries: 101',
  };

  /** The org, its trigger on Task refusing whole a call of more than `most`, or one holding `heavy`. */
  function limitedOnTasks(
    org: ReturnType<typeof orgAfterRun>,
    most: number,
    heavy = new Set<string>(),
  ) {
    const destroy = org.destroy.bind(org);
    org.destroy = async (objectApiName: string, ids: string[]): Promise<unknown> => {
      if (
        objectApiName === 'Task' &&
        (ids.length > most || ids.some((recordId) => heavy.has(recordId)))
      ) {
        org.deletes.push({ object: objectApiName, ids: [...ids] });
        return ids.map((recordId) => ({ id: recordId, success: false, errors: [LIMIT] }));
      }
      return destroy(objectApiName, ids);
    };
  }

  it('sends again smaller what the target’s automation refused for a limit, and says so', async () => {
    const org = orgAfterRun();
    org.add('Task', onCase(1, 'One'), onCase(2, 'Two'), onCase(3, 'Three'));
    limitedOnTasks(org, 1);

    const result = await sweepRunRecords(org, input(), NO_SPANS);

    expect(
      org.deletes.filter((call) => call.object === 'Task').map((call) => call.ids.length),
    ).toEqual([3, 1, 2, 1, 1]);
    expect(org.ids('Task')).toEqual([]);
    expect(result.objects[0]).toMatchObject({
      found: 3,
      deleted: 3,
      refused: 0,
      reasons: [
        'Task_Trigger hit Too many SOQL queries on a call of 3: sent 1 at a time, 4 calls more.',
      ],
    });
  });

  it('sends no second time a record refused for a limit sent on its own', async () => {
    const org = orgAfterRun();
    org.add('Task', onCase(1, 'Heavy'), onCase(2, 'Two'), onCase(3, 'Three'), onCase(4, 'Four'));
    limitedOnTasks(org, 200, new Set([id('00T', 1)]));

    const result = await sweepRunRecords(org, input(), NO_SPANS);

    // The call of 4; the heavy one on its own, then another; the two left.
    expect(
      org.deletes.filter((call) => call.object === 'Task').map((call) => call.ids.length),
    ).toEqual([4, 1, 1, 2]);
    expect(org.ids('Task')).toEqual([id('00T', 1)]);
    expect(result.objects[0]).toMatchObject({ deleted: 3, refused: 1 });
    expect(result.objects[0].reasons).toContain(`${LIMIT.statusCode}: ${LIMIT.message}`);
  });

  it('sends no second time a record someone changed while its delete waited to go again', async () => {
    const org = orgAfterRun();
    org.add('Task', onCase(1, 'By hand'), onCase(2, 'Two'));
    const changed = {
      statusCode: 'CHANGED_SINCE_SENT',
      message: 'This record was changed in the org before its call could go again',
    };
    const destroy = org.destroy.bind(org);
    org.destroy = async (objectApiName: string, ids: string[]): Promise<unknown> => {
      const left = ids.filter((recordId) => recordId !== id('00T', 1));
      const answers = (await destroy(objectApiName, left)) as unknown[];
      return ids.map((recordId) =>
        recordId === id('00T', 1)
          ? { id: recordId, success: false, errors: [changed] }
          : answers[left.indexOf(recordId)],
      );
    };

    const result = await sweepRunRecords(org, input(), NO_SPANS);

    expect(org.deletes.filter((call) => call.object === 'Task')).toHaveLength(1);
    expect(org.ids('Task')).toEqual([id('00T', 1)]);
    expect(result.objects[0]).toMatchObject({
      deleted: 1,
      keptChanged: 1,
      refused: 0,
      reasons: [],
    });
  });

  it('leaves an object past the bound unswept, and says so', async () => {
    const org = orgAfterRun();
    org.add(
      'FeedItem',
      ...Array.from({ length: SWEEP_OBJECT_BOUND + 1 }, (_, n) =>
        rec(id('0D5', n + 1), `Post ${n}`, RUN_USER, DURING),
      ),
    );
    const result = await sweepRunRecords(org, input(), NO_SPANS);
    expect(org.deletes).toEqual([]);
    expect(result.unread).toEqual([
      {
        objectApiName: 'FeedItem',
        reason: expect.stringContaining(`More than ${SWEEP_OBJECT_BOUND}`),
        code: 'overBound',
        bound: SWEEP_OBJECT_BOUND,
      },
    ]);
  });
});

describe('a sweep whose reads the network cuts', () => {
  /** What node-fetch throws of a connection closed before its answer. */
  const hangUp = () =>
    Object.assign(new Error('request to https://org.invalid/ failed, reason: socket hang up'), {
      code: 'ECONNRESET',
    });

  /** The org after a run, with an email and a note its automation made on the run's case. */
  function withEmailAndNote(): TiedOrg {
    const org = orgAfterRun();
    org.shape('EmailMessage', { references: { ParentId: ['Case'] } });
    org.shape('Note', { references: { ParentId: ['Case'] } });
    org.add('EmailMessage', {
      ...rec(id('02s', 1), 'Case received', RUN_USER, DURING),
      ParentId: id('500', 1),
    });
    org.add('Note', {
      ...rec(id('002', 1), 'Follow up', RUN_USER, DURING),
      ParentId: id('500', 1),
    });
    return org;
  }

  it('reads the objects whose count was lost with the call it went in, and takes what they hold', async () => {
    const org = withEmailAndNote();
    org.counts = async (statements) =>
      statements.map((soql) =>
        /FROM (EmailMessage|Note) /.test(soql)
          ? { reason: 'socket hang up', mayPass: true }
          : org.answer(soql).totalSize,
      );

    const result = await sweepRunRecords(org, input(), NO_SPANS);

    expect(org.ids('EmailMessage')).toEqual([]);
    expect(org.ids('Note')).toEqual([]);
    expect(result).toMatchObject({ status: 'success', unread: [] });
  });

  it('reads once more, after the others, an object whose read was cut, and takes what it holds', async () => {
    const org = withEmailAndNote();
    const query = org.query.bind(org);
    let cuts = 1;
    org.query = async (soql) => {
      if (/^SELECT Id,.* FROM EmailMessage /.test(soql) && cuts-- > 0) throw hangUp();
      return query(soql);
    };

    const result = await sweepRunRecords(org, input(), NO_SPANS);

    expect(org.ids('EmailMessage')).toEqual([]);
    expect(result).toMatchObject({ status: 'success', unread: [] });
  });

  it('ends partial, never a success, while an object it could not read may hold records of the run', async () => {
    const org = withEmailAndNote();
    const query = org.query.bind(org);
    const asked: string[] = [];
    org.query = async (soql) => {
      const cut = /^SELECT Id,.* FROM (EmailMessage|Note) /.exec(soql);
      if (cut) {
        asked.push(cut[1]);
        throw hangUp();
      }
      return query(soql);
    };

    const listing = await listSweep(org, input(), [], {});
    const seen = asked.splice(0);
    const result = await sweepRunRecords(org, input(), NO_SPANS);

    const notAnswered = {
      reason: expect.stringContaining('socket hang up'),
      code: 'notAnswered',
      said: 'socket hang up',
      mayPass: true,
    };
    const unread = [
      { objectApiName: 'EmailMessage', ...notAnswered },
      { objectApiName: 'Note', ...notAnswered },
    ];
    expect(listing.unread).toEqual(unread);
    expect(listing.wouldEnd).toEqual({ status: 'partial', notRead: ['EmailMessage', 'Note'] });
    expect(result).toMatchObject({ status: 'partial', unread });
    // Once the network did not answer the first of them again, the other is not asked.
    expect(seen).toEqual(['EmailMessage', 'Note', 'EmailMessage']);
    expect(sweepMarkOf(result, '2026-07-20T10:00:00.000Z')).toMatchObject({ notRead: 2 });
  });

  it('ends a success with an object the org refuses to read, which no other sweep would', async () => {
    const org = withEmailAndNote();
    const describe = org.describe.bind(org);
    org.describe = async (name) => {
      if (name === 'EmailMessage') throw new Error('INSUFFICIENT_ACCESS: EmailMessage');
      return describe(name);
    };

    const result = await sweepRunRecords(org, input(), NO_SPANS);

    expect(result).toMatchObject({
      status: 'success',
      unread: [{ objectApiName: 'EmailMessage', reason: 'INSUFFICIENT_ACCESS: EmailMessage' }],
    });
    expect(sweepMarkOf(result, '2026-07-20T10:00:00.000Z')).not.toHaveProperty('notRead');
  });

  it('says the objects under a record of the run it could not list, and ends partial', async () => {
    const org = orgAfterRun();
    const describe = org.describe.bind(org);
    let cuts = 1;
    org.describe = async (name) => {
      if (name === 'Contact' && cuts-- > 0) throw hangUp();
      return describe(name);
    };

    const result = await sweepRunRecords(org, input(), NO_SPANS);

    expect(result).toMatchObject({
      status: 'partial',
      unread: [{ objectApiName: 'Contact', code: 'childrenUnread', mayPass: true }],
    });
  });

  it('says it when it could not read which user the automation runs as, and ends partial', async () => {
    const org = orgAfterRun();
    const query = org.query.bind(org);
    org.query = async (soql) => {
      if (soql.includes("UserType = 'AutomatedProcess'")) throw hangUp();
      return query(soql);
    };

    expect(await sweepRunRecords(org, input(), NO_SPANS)).toMatchObject({
      status: 'partial',
      unread: [{ objectApiName: 'User', code: 'automatedUserUnread', mayPass: true }],
    });
  });

  it('says the duplicate record sets of what it took when their read was cut, and ends partial', async () => {
    const org = orgAfterRun();
    org.add('Task', onCase(1, 'Welcome call'));
    const query = org.query.bind(org);
    org.query = async (soql) => {
      if (soql.includes('FROM DuplicateRecordSet')) throw hangUp();
      return query(soql);
    };

    expect(await sweepRunRecords(org, input(), NO_SPANS)).toMatchObject({
      status: 'partial',
      objects: [{ objectApiName: 'Task', deleted: 1 }],
      unread: [{ objectApiName: 'DuplicateRecordSet', code: 'notAnswered', mayPass: true }],
    });
  });

  it('ends partial when what the target runs could not be read for the network', async () => {
    const { creates, gaps } = sweepAutomationOf({ error: 'socket hang up' });
    expect(gaps).toMatchObject({ error: 'socket hang up', mayPass: true });

    const result = await sweepRunRecords(
      orgAfterRun(),
      input({ automation: { creates, ...(gaps ? { gaps } : {}) } }),
      NO_SPANS,
    );

    expect(result.status).toBe('partial');
  });
});

describe('the sweep asked before its first delete', () => {
  it('stops before any delete when the approval refuses, and says why', async () => {
    const org = orgAfterRun();
    org.add('Task', onCase(1, 'Welcome call'));
    const asked: number[] = [];

    const result = await sweepRunRecords(org, input(), {
      ...NO_SPANS,
      approve: async (listing) => {
        asked.push(sweepFoundCount(listing));
        return 'Operation blocked by Production Guard: production org';
      },
    });

    expect(asked).toEqual([1]);
    expect(result).toMatchObject({
      status: 'refused',
      refusal: 'Operation blocked by Production Guard: production org',
      objects: [],
    });
    expect(org.deletes).toEqual([]);
  });

  it('asks nothing when nothing was found', async () => {
    const org = orgAfterRun();
    let asked = false;
    const result = await sweepRunRecords(org, input(), {
      ...NO_SPANS,
      approve: async () => {
        asked = true;
        return 'refused';
      },
    });
    expect(asked).toBe(false);
    expect(result.status).toBe('success');
  });
});

describe('what a sweep leaves on the run and in the audit trail', () => {
  const result = {
    status: 'partial' as const,
    objects: [
      {
        objectApiName: 'Task',
        found: 3,
        deleted: 2,
        alreadyGone: 0,
        keptChanged: 1,
        refused: 0,
        reasons: [],
      },
      {
        objectApiName: 'Asset',
        found: 2,
        deleted: 1,
        alreadyGone: 0,
        keptChanged: 0,
        refused: 1,
        reasons: ['DELETE_FAILED: held'],
      },
      {
        objectApiName: 'FeedItem',
        found: 1,
        deleted: 0,
        alreadyGone: 1,
        keptChanged: 0,
        refused: 0,
        reasons: [],
      },
    ],
    unread: [],
    handWork: [],
  };

  it('adds what it deleted to the earlier sweeps, and says what the last one kept and had refused', () => {
    expect(
      sweepMarkOf(result, '2026-10-15T10:00:00.000Z', {
        sweptAt: '2026-10-15T09:30:00.000Z',
        deleted: 4,
        keptChanged: 2,
        refused: 0,
      }),
    ).toEqual({ sweptAt: '2026-10-15T10:00:00.000Z', deleted: 7, keptChanged: 1, refused: 1 });
  });

  it('keeps what the first sweep counted of what it found, whatever one after it counts', () => {
    const counted = (records: number): ForgeLastModified[] => [
      { objectApiName: 'Task', records, by: [] },
    ];

    const first = sweepMarkOf(result, '2026-10-15T09:30:00.000Z', undefined, counted(5));
    expect(first?.lastModified).toEqual(counted(5));
    expect(
      sweepMarkOf(result, '2026-10-15T10:00:00.000Z', first, counted(1))?.lastModified,
    ).toEqual(counted(5));
  });

  it('marks nothing for a sweep that would not run', () => {
    expect(
      sweepMarkOf({ ...result, status: 'refused', objects: [] }, '2026-10-15T10:00:00.000Z'),
    ).toBeUndefined();
  });

  it('counts what it deleted and what the org refused per object, and its totals beside a sweep detail', () => {
    expect(sweepAuditObjects(result)).toEqual([
      { objectApiName: 'Task', created: 0, updated: 0, deleted: 2, failed: 0 },
      { objectApiName: 'Asset', created: 0, updated: 0, deleted: 1, failed: 1 },
    ]);
    expect(sweepAuditDetails(result, 'forge-1')).toEqual({
      sweep: true,
      forgeId: 'forge-1',
      found: 6,
      deleted: 3,
      keptChanged: 1,
      refused: 1,
      handWork: 0,
    });
  });

  it('counts and names what a listing found', () => {
    const found = [
      { objectApiName: 'Task', count: 3, names: [] },
      { objectApiName: 'Asset', count: 2, names: [] },
    ];
    expect(sweepFoundCount({ found })).toBe(5);
    expect(sweepFoundObjects({ found })).toEqual(['Task', 'Asset']);
  });
});

// ─── What ties a record to the run ───────────────────────────────────────────

/** What the org says of an object beyond its records: its lookups, its children, its flags. */
interface ObjectShape {
  /** Its columns in place of the usual ones: a read of any other is refused, as the org refuses it. */
  fields?: string[];
  /** Its lookups, by field, to the objects they may point at. */
  references?: Record<string, string[]>;
  children?: Array<{
    childSObject: string;
    field: string;
    cascadeDelete?: boolean;
    restrictedDelete?: boolean;
  }>;
  listed?: { queryable?: boolean; deletable?: boolean; createable?: boolean; layoutable?: boolean };
}

/** A 15- or 18-character id, as the org compares two: by its first fifteen characters. */
const ID_LIKE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
const sameValue = (held: unknown, asked: string): boolean =>
  typeof held === 'string' && ID_LIKE.test(held) && ID_LIKE.test(asked)
    ? held.slice(0, 15) === asked.slice(0, 15)
    : held === asked;

/**
 * Answer `soql` from `rows` as the org does, for the statements a sweep
 * sends: `SELECT <fields> | COUNT() FROM <object>`, a WHERE of `=`,
 * `IN (…)`, `>=`, `<=` and `>` terms under AND, `ORDER BY Id`, `LIMIT`. An
 * id compares by its first fifteen characters, a polymorphic lookup's too.
 */
function answerSoql(soql: string, rows: Row[]): { totalSize: number; records: unknown[] } {
  const parts = /^SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?( ORDER BY Id)?(?: LIMIT (\d+))?$/.exec(
    soql,
  );
  if (!parts) throw new Error(`MALFORMED_QUERY: ${soql}`);
  const [, columns, , where, ordered, limit] = parts;
  let kept = [...rows];
  for (const term of where ? where.split(' AND ') : []) {
    const inList = /^(\w+) IN \((.*)\)$/.exec(term);
    if (inList) {
      const values = inList[2].split(', ').map((quoted) => quoted.slice(1, -1));
      kept = kept.filter((row) => values.some((value) => sameValue(row[inList[1]], value)));
      continue;
    }
    const compared = /^(\w+) (=|>=|<=|>) (.+)$/.exec(term);
    if (!compared) throw new Error(`MALFORMED_QUERY: ${term}`);
    const [, field, op, raw] = compared;
    const quoted = raw.startsWith("'") ? raw.slice(1, -1) : undefined;
    kept = kept.filter((row) => {
      const held = row[field];
      if (op === '=') return sameValue(held, quoted ?? raw);
      if (op === '>') return String(held) > (quoted ?? raw);
      const time = Date.parse(String(held));
      return op === '>=' ? time >= Date.parse(raw) : time <= Date.parse(raw);
    });
  }
  if (ordered) kept.sort((a, b) => a.Id.localeCompare(b.Id));
  if (limit) kept = kept.slice(0, Number(limit));
  if (columns === 'COUNT()') return { totalSize: kept.length, records: [] };
  const names = columns.split(', ');
  return {
    totalSize: kept.length,
    records: kept.map((row) => Object.fromEntries(names.map((name) => [name, row[name] ?? null]))),
  };
}

/**
 * An org in memory a sweep works on: lookups and child relationships by
 * describe, a delete the org refuses while a restricting
 * lookup names the record (`Case.AssetId`, DELETE_FAILED), cascades, and a
 * lookup the org clears as the record it names goes (`Task.AccountId`).
 * Each call is counted where a run's write path is: a read, or a write.
 */
class TiedOrg implements CountingOrg {
  readonly rows = new Map<string, Row[]>();
  readonly bin = new Map<string, Row[]>();
  readonly shapes = new Map<string, ObjectShape>();
  readonly deletes: Array<{ object: string; ids: string[] }> = [];
  readonly queries: string[] = [];
  readonly events: WritePathStep[] = [];
  /** Ids the org refuses to delete, with its reason, until `freedOnRetry` lets them go. */
  readonly refusals = new Map<string, string>();
  /** Ids a refusal holds only on the first try. */
  readonly freedOnRetry = new Set<string>();
  /** An org that answers every row of an object, whatever the query asks: what the sweep checks again. */
  answersEverything = false;
  /** Told after each delete. */
  onDelete?: () => void;
  counts?: CountingOrg['counts'];

  add(object: string, ...rows: Row[]): void {
    this.rows.set(object, [...(this.rows.get(object) ?? []), ...rows]);
  }

  shape(object: string, shape: ObjectShape): void {
    this.shapes.set(object, { ...this.shapes.get(object), ...shape });
    if (!this.rows.has(object)) this.rows.set(object, []);
  }

  ids(object: string): string[] {
    return (this.rows.get(object) ?? []).map((row) => row.Id);
  }

  row(object: string, recordId: string): Row | undefined {
    return (this.rows.get(object) ?? []).find((row) => row.Id === recordId);
  }

  async describeGlobal(): Promise<unknown> {
    this.events.push('reads');
    return {
      sobjects: [...this.rows].map(([name, [row]]) => ({
        name,
        // Every object a real org lists is labelled.
        label: name,
        keyPrefix: row?.Id.slice(0, 3) ?? null,
        queryable: true,
        deletable: true,
        createable: true,
        layoutable: true,
        ...this.shapes.get(name)?.listed,
      })),
    };
  }

  async describe(objectApiName: string): Promise<unknown> {
    this.events.push('reads');
    if (!this.rows.has(objectApiName)) {
      throw new Error(`INVALID_TYPE: sObject type '${objectApiName}' is not supported.`);
    }
    const shape = this.shapes.get(objectApiName) ?? {};
    return {
      name: objectApiName,
      label: objectApiName,
      queryable: true,
      deletable: true,
      fields: [
        ...(shape.fields ?? DEFAULT_FIELDS).map((name) => ({
          name,
          label: name,
          type: name.endsWith('ById') ? 'reference' : 'string',
          ...(name.endsWith('ById') ? { referenceTo: ['User'] } : {}),
          ...(name === 'Name' ? { nameField: true } : {}),
        })),
        ...Object.entries(shape.references ?? {}).map(([name, referenceTo]) => ({
          name,
          label: name,
          type: 'reference',
          referenceTo,
        })),
      ],
      childRelationships: shape.children ?? [],
    };
  }

  /** What the org answers, without counting the call: a composite's subrequest. */
  answer(soql: string): { totalSize: number; records: unknown[] } {
    const object = /FROM (\w+)/.exec(soql)?.[1] ?? '';
    const columns = this.shapes.get(object)?.fields;
    const unknown = /(\w+) (?:=|>=|<=|>|IN) /
      .exec(soql.slice(soql.indexOf(' WHERE ')))
      ?.slice(1)
      .find((column) => columns && !columns.includes(column));
    if (unknown) throw new Error(`INVALID_FIELD: No such column '${unknown}' on ${object}`);
    return answerSoql(
      this.answersEverything
        ? soql.replace(/ WHERE CreatedById .*? AND CreatedDate <= \S+( AND )?/, (_, and) =>
            and ? ' WHERE ' : '',
          )
        : soql,
      this.rows.get(object) ?? [],
    );
  }

  async query(soql: string): Promise<{ totalSize: number; records: unknown[] }> {
    this.events.push('reads');
    this.queries.push(soql);
    return this.answer(soql);
  }

  async queryDeleted(soql: string): Promise<{ records: unknown[] }> {
    this.events.push('reads');
    this.queries.push(soql);
    const object = /FROM (\w+)/.exec(soql)?.[1] ?? '';
    return answerSoql(soql, [...(this.rows.get(object) ?? []), ...(this.bin.get(object) ?? [])]);
  }

  /** The live records whose `field` of `child` names `recordId`. */
  private naming(child: string, field: string, recordId: string): Row[] {
    return (this.rows.get(child) ?? []).filter((row) => sameValue(row[field], recordId));
  }

  /** Take a record out, what cascades from it along, and clear what only names it. */
  private remove(object: string, row: Row): void {
    this.rows.set(
      object,
      (this.rows.get(object) ?? []).filter((r) => r.Id !== row.Id),
    );
    this.bin.set(object, [...(this.bin.get(object) ?? []), row]);
    for (const relation of this.shapes.get(object)?.children ?? []) {
      for (const child of this.naming(relation.childSObject, relation.field, row.Id)) {
        if (relation.cascadeDelete) this.remove(relation.childSObject, child);
        else if (!relation.restrictedDelete) child[relation.field] = null;
      }
    }
  }

  async destroy(objectApiName: string, ids: string[]): Promise<unknown> {
    this.events.push('write');
    this.deletes.push({ object: objectApiName, ids: [...ids] });
    const answer = ids.map((recordId) => {
      const refusal = this.refusals.get(recordId);
      if (refusal) {
        if (this.freedOnRetry.has(recordId)) this.refusals.delete(recordId);
        return {
          id: recordId,
          success: false,
          errors: [{ statusCode: 'DELETE_FAILED', message: refusal }],
        };
      }
      const row = this.row(objectApiName, recordId);
      if (!row) {
        return {
          id: recordId,
          success: false,
          errors: [{ statusCode: 'ENTITY_IS_DELETED', message: 'entity is deleted' }],
        };
      }
      const holders = (this.shapes.get(objectApiName)?.children ?? [])
        .filter((relation) => relation.restrictedDelete)
        .flatMap((relation) => this.naming(relation.childSObject, relation.field, recordId));
      if (holders.length > 0) {
        return {
          id: recordId,
          success: false,
          errors: [
            {
              statusCode: 'DELETE_FAILED',
              message: `Your attempt to delete ${String(row.Name)} could not be completed because it is associated with the following cases.: ${holders.length}`,
            },
          ],
        };
      }
      this.remove(objectApiName, row);
      return { id: recordId, success: true, errors: [] };
    });
    this.onDelete?.();
    return answer;
  }

  async update(): Promise<unknown> {
    throw new Error('a sweep updates nothing');
  }

  async serverTime(): Promise<string> {
    return new Date().toISOString();
  }

  async userId(): Promise<string> {
    return RUN_USER;
  }
}

/** When the run created its case: a minute into its writes. */
const AT_CASE = '2026-10-15T09:01:00.000+0000';
/** `seconds` after the run created its case, as the org writes a date. */
const at = (seconds: number): string =>
  new Date(Date.parse('2026-10-15T09:01:00.000Z') + seconds * 1000)
    .toISOString()
    .replace('Z', '+0000');

/** The org's Automated Process user. */
const AUTOMATED_PROCESS = id('005', 9);

const ACCOUNT = id('001', 1);
const CONTACT = id('003', 1);
const CASE = id('500', 1);
/** The account the run linked a record to, in its id map: never one of its records. */
const LINKED_ACCOUNT = id('001', 9);

/** A record with its lookups. */
const recWith = (
  recordId: string,
  name: string,
  by: string,
  created: string,
  lookups: Record<string, string | null>,
): Row => ({ ...rec(recordId, name, by, created), ...lookups });

/**
 * The org after a clone of an account, its contact and a case into it, and
 * what came of it: the case's flow cloned the insured risk into an asset and
 * named it on the case (`Case.AssetId`, a lookup the org restricts the
 * asset's delete by), opened a task on the case and posted on its feed, a
 * comment followed; the account's flow opened a task naming the account
 * alone (`Task.AccountId`, cleared as the account goes). Then what is not the
 * run's to take unasked: a task tied to nothing, one on an account the run
 * only matched — tied to nothing of the run either —, a task on the contact
 * five minutes later, one the Automated Process user opened on the case, a
 * colleague's; and the mute's permission set assignment.
 */
function tiedOrg(): TiedOrg {
  const org = new TiedOrg();
  org.shape('Account', {
    children: [
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Case', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
      { childSObject: 'Task', field: 'AccountId' },
      { childSObject: 'Asset', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'AccountHistory', field: 'AccountId', cascadeDelete: true },
    ],
  });
  org.shape('Contact', {
    references: { AccountId: ['Account'] },
    children: [
      { childSObject: 'Task', field: 'WhoId', cascadeDelete: true },
      { childSObject: 'Case', field: 'ContactId' },
    ],
  });
  org.shape('Case', {
    references: { AccountId: ['Account'], ContactId: ['Contact'], AssetId: ['Asset'] },
    children: [
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
      { childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true },
    ],
  });
  org.shape('Asset', {
    references: { AccountId: ['Account'] },
    children: [{ childSObject: 'Case', field: 'AssetId', restrictedDelete: true }],
  });
  org.shape('Task', {
    references: {
      WhatId: ['Account', 'Case', 'Opportunity', 'Asset'],
      WhoId: ['Contact'],
      AccountId: ['Account'],
    },
  });
  org.shape('FeedItem', {
    references: { ParentId: ['Account', 'Case', 'Asset'] },
    children: [{ childSObject: 'FeedComment', field: 'FeedItemId', cascadeDelete: true }],
  });
  org.shape('FeedComment', { references: { FeedItemId: ['FeedItem'] } });
  org.shape('Opportunity', { references: { AccountId: ['Account'] } });
  // What the org keeps for itself behind an account: never looked at.
  org.shape('AccountHistory', { listed: { createable: false, layoutable: false } });
  org.shape('PermissionSetAssignment', { references: { PermissionSetId: ['PermissionSet'] } });
  org.add('User', {
    ...rec(AUTOMATED_PROCESS, 'Automated Process', COLLEAGUE, BEFORE),
    UserType: 'AutomatedProcess',
  });

  org.add('Account', recWith(ACCOUNT, 'Cloned account', RUN_USER, AT_CASE, {}));
  // A colleague's, made half a minute before: the run matched it, and a task
  // under it is no more the run's for coming soon after.
  org.add('Account', recWith(LINKED_ACCOUNT, 'Matched account', COLLEAGUE, at(-30), {}));
  org.add('Contact', recWith(CONTACT, 'Cloned contact', RUN_USER, AT_CASE, { AccountId: ACCOUNT }));
  org.add(
    'Case',
    recWith(CASE, 'Cloned case', RUN_USER, AT_CASE, {
      AccountId: ACCOUNT,
      ContactId: CONTACT,
      AssetId: id('02i', 1),
    }),
  );
  // Hung from nothing but the case that names it, as the client's assets were.
  org.add('Asset', recWith(id('02i', 1), 'Insured risk', RUN_USER, at(1), {}));
  org.add(
    'Task',
    recWith(id('00T', 1), 'Case follow-up', RUN_USER, at(1), { WhatId: CASE }),
    recWith(id('00T', 2), 'Account review', RUN_USER, at(20), { AccountId: ACCOUNT }),
    recWith(id('00T', 3), 'Loose task', RUN_USER, at(30), {}),
    recWith(id('00T', 4), 'Contact call', RUN_USER, at(5 * 60), { WhoId: CONTACT }),
    recWith(id('00T', 5), 'Queued check', AUTOMATED_PROCESS, at(10), { WhatId: CASE }),
    recWith(id('00T', 6), 'A colleague’s', COLLEAGUE, at(5), { WhatId: CASE }),
    recWith(id('00T', 7), 'On the matched account', RUN_USER, at(5), { WhatId: LINKED_ACCOUNT }),
  );
  org.add('FeedItem', recWith(id('0D5', 1), 'Case posted', RUN_USER, at(1), { ParentId: CASE }));
  org.add(
    'FeedComment',
    recWith(id('0D7', 1), 'Comment', RUN_USER, at(8), { FeedItemId: id('0D5', 1) }),
  );
  org.add(
    'PermissionSetAssignment',
    recWith(id('0Pa', 1), 'Bypass', RUN_USER, at(-50), { PermissionSetId: id('0PS', 1) }),
  );
  return org;
}

/** What a sweep is told of that run. */
function tiedInput(ties: SweepTies = {}, overrides: Partial<SweepInput> = {}): SweepInput {
  const created = [
    { objectApiName: 'Account', ids: [ACCOUNT] },
    { objectApiName: 'Contact', ids: [CONTACT] },
    { objectApiName: 'Case', ids: [CASE] },
  ];
  return {
    writtenBetween: { first: FIRST_WRITE, last: LAST_WRITE },
    created,
    remap: new Set([ACCOUNT, CONTACT, CASE, LINKED_ACCOUNT].map((x) => x.slice(0, 15))),
    automation: { creates: ['Asset', 'PermissionSetAssignment'] },
    runUserId: RUN_USER,
    ties,
    ...overrides,
  };
}

/** The ids deleted, over every call. */
const deletedIds = (org: TiedOrg): string[] => org.deletes.flatMap((call) => call.ids);

describe('what a sweep lists', () => {
  it('lists each record in its class, hand work apart, and refuses only what is tied to nothing', async () => {
    const org = tiedOrg();
    org.add('Opportunity', rec(id('006', 1), 'Typed by hand', RUN_USER, at(40)));

    const listing = await listSweep(org, tiedInput());

    expect(listing.refusal).toBeUndefined();
    expect(listing.found).toEqual([
      {
        objectApiName: 'Task',
        count: 6,
        // The tasks it takes first.
        names: ['Case follow-up', 'Account review', 'Contact call'],
        classes: { made: 2, sameSave: 1, madeOver: 0, late: 2, untied: 2 },
      },
      {
        objectApiName: 'FeedItem',
        count: 1,
        names: ['Case posted'],
        classes: { made: 1, sameSave: 1, madeOver: 0, late: 0, untied: 0 },
      },
      {
        objectApiName: 'FeedComment',
        count: 1,
        names: ['Comment'],
        classes: { made: 1, madeOver: 0, late: 0, untied: 0 },
      },
      {
        objectApiName: 'Asset',
        count: 1,
        names: ['Insured risk'],
        classes: { made: 1, sameSave: 1, madeOver: 0, late: 0, untied: 0 },
      },
    ]);
    expect(listing.handWork).toEqual([
      {
        objectApiName: 'Opportunity',
        count: 1,
        records: [{ id: id('006', 1), name: 'Typed by hand' }],
      },
    ]);
    expect(listing.untied).toEqual({
      objects: [{ objectApiName: 'Task', count: 2 }],
      refusal: expect.stringMatching(/Opportunity: 1\): hand work, likely/),
      refusalReasons: [
        { code: 'handWork', objects: [{ objectApiName: 'Opportunity', count: 1 }] },
        { code: 'otherMachines' },
      ],
    });
    expect(listing.untied?.refusal).toMatch(/runs of another machine, or of a CI/);
    expect(listing.late).toEqual([{ objectApiName: 'Task', count: 2 }]);
    expect(org.deletes).toEqual([]);

    // Of a run cut during a call of three opportunities, the one found may be
    // its own: said to be made by hand, it was left in the org as someone's.
    const cut = await listSweep(org, {
      ...tiedInput(),
      unansweredRows: [{ objectApiName: 'Opportunity', rows: 3 }],
    });
    expect(cut.handWork).toEqual([
      {
        objectApiName: 'Opportunity',
        count: 1,
        records: [{ id: id('006', 1), name: 'Typed by hand' }],
        ofCalls: 1,
      },
    ]);
    expect(cut.untied?.refusal).not.toContain('hand work, likely');
    expect(cut.untied?.refusalReasons?.[0]).toEqual({
      code: 'handWork',
      objects: [{ objectApiName: 'Opportunity', count: 1, ofCalls: 1 }],
    });
    expect(cut.found.some((found) => 'ofCalls' in found)).toBe(false);

    // Tied to the run as the automation's are, those of a call of four tasks too.
    const tasks = await listSweep(org, {
      ...tiedInput(),
      unansweredRows: [{ objectApiName: 'task', rows: 4 }],
    });
    expect(tasks.found.map(({ objectApiName, ofCalls }) => [objectApiName, ofCalls])).toEqual([
      ['Task', 4],
      ['FeedItem', undefined],
      ['FeedComment', undefined],
      ['Asset', undefined],
    ]);
  });

  it('looks at the children of the run’s objects people work with, and at none of what the org keeps for itself', async () => {
    const org = tiedOrg();
    const listing = await listSweep(org, tiedInput());
    expect(listing.looked).toEqual(
      expect.arrayContaining(['Account', 'Contact', 'Case', 'Task', 'Asset', 'Opportunity']),
    );
    expect(listing.looked).not.toContain('AccountHistory');
    expect(listing.notLooked).toBeUndefined();
  });

  it('never lists the assignments a run’s mute made, even where the automation is said to create them', async () => {
    const org = tiedOrg();
    const listing = await listSweep(org, tiedInput({ leased: [id('0Pa', 1)] }));
    expect(NEVER_SWEPT).toContain('PermissionSetAssignment');
    expect(listing.looked).not.toContain('PermissionSetAssignment');
    expect(listing.found.map((found) => found.objectApiName)).not.toContain(
      'PermissionSetAssignment',
    );
    expect(org.queries.some((soql) => soql.includes('FROM PermissionSetAssignment'))).toBe(false);
  });

  it('ties a polymorphic lookup by the record’s first fifteen characters, whichever length the run kept', async () => {
    const org = tiedOrg();
    const fifteen = tiedInput(
      {},
      {
        created: [
          { objectApiName: 'Account', ids: [ACCOUNT.slice(0, 15)] },
          { objectApiName: 'Contact', ids: [CONTACT.slice(0, 15)] },
          { objectApiName: 'Case', ids: [CASE.slice(0, 15)] },
        ],
      },
    );
    const listing = await listSweep(org, fifteen);
    expect(listing.found.find((found) => found.objectApiName === 'Task')?.classes).toMatchObject({
      made: 2,
    });
  });

  it('names the objects past the bound it did not look at, and counts five a composite', async () => {
    const org = tiedOrg();
    const children = Array.from({ length: 320 }, (_, n) => `Child${n}__c`);
    for (const child of children) org.shape(child, {});
    org.shape('Account', {
      children: [
        ...(org.shapes.get('Account')?.children ?? []),
        ...children.map((childSObject) => ({ childSObject, field: 'Account__c' })),
      ],
    });
    const calls: number[] = [];
    const conn: CompositeQueryConnection = {
      version: '66.0',
      request: async (request) => {
        const body = JSON.parse(request.body ?? '{}') as {
          compositeRequest: Array<{ url: string; referenceId: string }>;
        };
        calls.push(body.compositeRequest.length);
        return {
          compositeResponse: body.compositeRequest.map((sub) => ({
            referenceId: sub.referenceId,
            httpStatusCode: 200,
            body: {
              totalSize: org.answer(decodeURIComponent(sub.url.replace(/^.*\?q=/, ''))).totalSize,
              done: true,
              records: [],
            },
          })),
        };
      },
      query: async () => {
        throw new Error('each count goes in a composite');
      },
      queryMore: async () => {
        throw new Error('a count has one page');
      },
    };
    org.counts = sweepCountsOf(compositeReader(conn));

    const listing = await listSweep(org, tiedInput());

    expect(SWEEP_LOOK_BOUND).toBe(300);
    expect(listing.looked).toHaveLength(SWEEP_LOOK_BOUND);
    const all = new Set([...listing.looked, ...(listing.notLooked ?? [])]);
    expect(listing.notLooked).toHaveLength(all.size - SWEEP_LOOK_BOUND);
    expect(listing.notLooked?.at(-1)).toBe('Child319__c');
    // Three hundred counts in sixty composites of five, none of them alone.
    expect(calls).toHaveLength(SWEEP_LOOK_BOUND / 5);
    expect(calls.every((subrequests) => subrequests === 5)).toBe(true);
    expect(org.queries.filter((soql) => soql.startsWith('SELECT COUNT()'))).toEqual([]);
    // What was found is listed all the same.
    expect(listing.found.map((found) => found.objectApiName)).toContain('Asset');
  });

  it('looks at no more objects than its input bounds it to, and counts the rest as not looked at', async () => {
    const org = tiedOrg();
    const children = Array.from({ length: 80 }, (_, n) => `Child${n}__c`);
    for (const child of children) org.shape(child, {});
    org.shape('Account', {
      children: [
        ...(org.shapes.get('Account')?.children ?? []),
        ...children.map((childSObject) => ({ childSObject, field: 'Account__c' })),
      ],
    });

    const bounded = await listSweep(org, { ...tiedInput(), lookBound: 50 });
    const counted = (): string[] => org.queries.filter((soql) => soql.startsWith('SELECT COUNT()'));

    expect(bounded.looked).toHaveLength(50);
    const all = new Set([...bounded.looked, ...(bounded.notLooked ?? [])]);
    expect(bounded.notLooked).toHaveLength(all.size - 50);
    expect(counted()).toHaveLength(50);
    // Unbounded by its input, the sweep looks at them all, under its own bound.
    org.queries.length = 0;
    const whole = await listSweep(org, tiedInput());
    expect(whole.looked).toHaveLength(all.size);
    expect(whole.notLooked).toBeUndefined();
    expect(counted()).toHaveLength(all.size);
  });
});

describe('what a sweep takes', () => {
  it('keeps what is tied to nothing unasked, takes it when asked, and not while another run of this machine wrote in the window', async () => {
    const loose = id('00T', 3);
    let org = tiedOrg();
    const plain = await sweepRunRecords(org, tiedInput(), NO_SPANS);
    expect(plain.objects.find((o) => o.objectApiName === 'Task')).toMatchObject({ found: 2 });
    expect(deletedIds(org)).not.toContain(loose);
    expect(org.ids('Task')).toContain(loose);

    org = tiedOrg();
    await sweepRunRecords(org, tiedInput(), { ...NO_SPANS, sweepUntied: true });
    expect(deletedIds(org)).toContain(loose);

    // Another run of this machine, whose own task is never listed.
    org = tiedOrg();
    org.add('Task', rec(id('00T', 8), 'The other run’s', RUN_USER, at(35)));
    const others = { otherRuns: [{ ids: [id('00T', 8)] }] };
    const listing = await listSweep(org, tiedInput(others));
    expect(listing.untied?.refusal).toMatch(/^Another run of this machine wrote to the target/);
    expect(listing.untied?.refusalReasons).toEqual([
      { code: 'otherRuns', runs: 1 },
      { code: 'otherMachines' },
    ]);
    expect(listing.untied?.objects).toEqual([{ objectApiName: 'Task', count: 2 }]);
    await sweepRunRecords(org, tiedInput(others), { ...NO_SPANS, sweepUntied: true });
    expect(deletedIds(org)).not.toContain(loose);
    expect(deletedIds(org)).not.toContain(id('00T', 8));
  });

  it('takes an asset the case’s flow linked though assets are hand work, and refuses only what is tied to nothing for one it did not', async () => {
    const org = tiedOrg();
    const listing = await listSweep(org, tiedInput());
    expect(listing.handWork).toEqual([]);
    expect(listing.untied?.refusal).toBeUndefined();
    expect(HAND_WORK_OBJECTS).toContain('Asset');

    // An asset hanging from nothing of the run, made in the run's window.
    org.add('Asset', rec(id('02i', 2), 'Typed by hand', RUN_USER, at(45)));
    const unlinked = await listSweep(org, tiedInput());
    expect(unlinked.handWork).toEqual([
      { objectApiName: 'Asset', count: 1, records: [{ id: id('02i', 2), name: 'Typed by hand' }] },
    ]);
    expect(unlinked.untied?.refusal).toMatch(/hand work/);
    expect(unlinked.refusal).toBeUndefined();
    expect(unlinked.found.find((found) => found.objectApiName === 'Asset')).toMatchObject({
      count: 1,
      classes: { made: 1 },
    });
    await sweepRunRecords(org, tiedInput(), { ...NO_SPANS, sweepUntied: true });
    expect(org.ids('Asset')).toContain(id('02i', 2));
    expect(org.ids('Task')).toContain(id('00T', 3));
  });

  it('takes what the Automated Process user made only when what came late is asked for', async () => {
    let org = tiedOrg();
    await sweepRunRecords(org, tiedInput(), NO_SPANS);
    expect(org.ids('Task')).toEqual(expect.arrayContaining([id('00T', 4), id('00T', 5)]));

    org = tiedOrg();
    await sweepRunRecords(org, tiedInput(), { ...NO_SPANS, sweepLate: true });
    expect(deletedIds(org)).toEqual(expect.arrayContaining([id('00T', 4), id('00T', 5)]));
    // A colleague's task on the run's case, and one on an account the run
    // only linked to, are never taken.
    expect(org.ids('Task')).toEqual(expect.arrayContaining([id('00T', 6), id('00T', 7)]));
  });

  it('deletes an asset a case of the run names only once the case is gone, never before', async () => {
    const org = tiedOrg();
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    expect(await parts.first()).toBe(true);
    // Before the run's records: only what neither goes with them nor waits.
    expect(deletedIds(org)).toEqual([id('00T', 2)]);
    expect([...parts.automationMade].sort()).toEqual(
      [id('00T', 1), id('00T', 2), id('0D5', 1), id('0D7', 1), id('02i', 1)].sort(),
    );
    expect([...parts.made].sort()).toEqual([...parts.automationMade].sort());

    // The removal deletes the run's records: the case takes its task, its
    // feed item and the comment on it along.
    await org.destroy('Case', [CASE]);
    await org.destroy('Contact', [CONTACT]);
    await org.destroy('Account', [ACCOUNT]);

    expect(await parts.afterRemoval()).toBe(true);
    const caseDeleted = org.deletes.findIndex((call) => call.object === 'Case');
    const assetDeleted = org.deletes.findIndex((call) => call.object === 'Asset');
    expect(assetDeleted).toBeGreaterThan(caseDeleted);
    expect(org.ids('Asset')).toEqual([]);
    const result = parts.result();
    expect(result.status).toBe('success');
    expect(result.objects.find((o) => o.objectApiName === 'Asset')).toMatchObject({
      found: 1,
      deleted: 1,
      afterRemoval: 1,
    });
    expect(result.objects.find((o) => o.objectApiName === 'FeedComment')).toMatchObject({
      deleted: 0,
      alreadyGone: 1,
    });
    // What is not the run's to take unasked stays, or went with the run's
    // records, never by the sweep's hand.
    expect(org.ids('Task')).toEqual([id('00T', 3), id('00T', 7)]);
    const swept = org.deletes.filter(
      (call) => !['Case', 'Contact', 'Account'].includes(call.object),
    );
    for (const kept of [3, 4, 5, 6, 7]) {
      expect(swept.flatMap((call) => call.ids)).not.toContain(id('00T', kept));
    }
  });

  it('counts gone, not refused, what the org refused that went with a record of the run, and ends a success', async () => {
    // Team Selling on, the org adds an opportunity's owner to its team as the
    // opportunity goes in, and its describe calls the lookup no cascade. Run
    // for real, the sweep's delete of that member, before the opportunity,
    // was refused; the opportunity then took it along, nothing was left, and
    // the sweep still said it refused one: the removal ended partial, exit 3.
    const org = tiedOrg();
    const opportunity = id('006', 1);
    const member = id('00q', 1);
    org.shape('Opportunity', {
      children: [{ childSObject: 'OpportunityTeamMember', field: 'OpportunityId' }],
    });
    org.shape('OpportunityTeamMember', { references: { OpportunityId: ['Opportunity'] } });
    org.add('Opportunity', recWith(opportunity, 'Cloned deal', RUN_USER, AT_CASE, {}));
    org.add(
      'OpportunityTeamMember',
      recWith(member, 'User User', RUN_USER, AT_CASE, { OpportunityId: opportunity }),
    );
    const destroy = org.destroy.bind(org);
    org.destroy = async (objectApiName: string, ids: string[]): Promise<unknown> => {
      if (objectApiName === 'OpportunityTeamMember') {
        org.deletes.push({ object: objectApiName, ids: [...ids] });
        return ids.map((recordId) => ({
          id: recordId,
          success: false,
          errors: [
            { statusCode: 'INVALID_CROSS_REFERENCE_KEY', message: 'invalid cross reference id' },
          ],
        }));
      }
      // The org takes the member along with its opportunity, whatever its
      // describe says of the lookup.
      const along = (org.rows.get('OpportunityTeamMember') ?? []).filter(
        (row) => objectApiName === 'Opportunity' && ids.includes(String(row.OpportunityId)),
      );
      const answer = await destroy(objectApiName, ids);
      org.rows.set(
        'OpportunityTeamMember',
        (org.rows.get('OpportunityTeamMember') ?? []).filter((row) => !along.includes(row)),
      );
      return answer;
    };
    const runInput = tiedInput(
      {},
      { created: [...tiedInput().created, { objectApiName: 'Opportunity', ids: [opportunity] }] },
    );
    const parts = sweepParts(org, runInput, NO_SPANS);

    await parts.first();
    expect(org.deletes.some((call) => call.object === 'OpportunityTeamMember')).toBe(true);
    await org.destroy('Opportunity', [opportunity]);
    await org.destroy('Case', [CASE]);
    await org.destroy('Contact', [CONTACT]);
    await org.destroy('Account', [ACCOUNT]);
    await parts.afterRemoval();

    expect(org.ids('OpportunityTeamMember')).toEqual([]);
    const result = parts.result();
    expect(result.objects.find((o) => o.objectApiName === 'OpportunityTeamMember')).toMatchObject({
      found: 1,
      deleted: 0,
      alreadyGone: 1,
      refused: 0,
      reasons: [],
    });
    expect(result.status).toBe('success');
  });

  it('keeps refused, in the org’s words, what it refused that is still there once the removal ended', async () => {
    const org = tiedOrg();
    org.refusals.set(id('00T', 2), 'W47 gate: this task cannot be deleted.');
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    await parts.first();
    await org.destroy('Case', [CASE]);
    await org.destroy('Contact', [CONTACT]);
    await org.destroy('Account', [ACCOUNT]);
    await parts.afterRemoval();

    expect(org.ids('Task')).toContain(id('00T', 2));
    expect(parts.result().objects.find((o) => o.objectApiName === 'Task')).toMatchObject({
      refused: 1,
      reasons: ['DELETE_FAILED: W47 gate: this task cannot be deleted.'],
    });
  });

  it('says the asset the org refused while the case that names it stays, in the org’s words', async () => {
    const org = tiedOrg();
    const result = await sweepRunRecords(org, tiedInput(), NO_SPANS);
    expect(org.ids('Asset')).toEqual([id('02i', 1)]);
    expect(result.status).toBe('partial');
    expect(result.objects.find((o) => o.objectApiName === 'Asset')).toMatchObject({
      deleted: 0,
      refused: 1,
      reasons: [expect.stringMatching(/^DELETE_FAILED: .*associated with the following cases/)],
    });
  });

  it('keeps what someone changed since, out of what the removal is told goes along', async () => {
    const org = tiedOrg();
    const task = org.row('Task', id('00T', 1));
    if (task) Object.assign(task, { LastModifiedDate: LONG_AFTER, LastModifiedById: COLLEAGUE });

    const listing = await listSweep(org, tiedInput());
    expect(listing.found[0]?.classes).toMatchObject({
      made: 2,
      changed: 1,
      changedIn: { made: 1 },
    });

    const parts = sweepParts(org, tiedInput(), NO_SPANS);
    await parts.first();
    expect(parts.automationMade.has(id('00T', 1))).toBe(false);
    expect(parts.result().objects.find((o) => o.objectApiName === 'Task')).toMatchObject({
      keptChanged: 1,
    });
  });

  describe('what someone else changed while the run was still writing', () => {
    const INTEGRATION = id('005', 3);
    const FOLLOW_UP = id('00T', 1);
    const asked: Partial<SweepInput> = { readWhoChanged: true };
    /** The org of a run the task of whose case, opened by its flow, `by` changed `seconds` after. */
    function changedBy(by: string, seconds: number): TiedOrg {
      const org = tiedOrg();
      for (const user of [COLLEAGUE, INTEGRATION]) {
        org.add('User', { ...rec(user, 'Someone', COLLEAGUE, BEFORE), UserType: 'Standard' });
      }
      Object.assign(org.row('Task', FOLLOW_UP) ?? {}, {
        LastModifiedById: by,
        LastModifiedDate: at(seconds),
      });
      return org;
    }
    /** What a sweep of it did, and what its list said of the tasks before. */
    async function swept(org: TiedOrg, overrides: Partial<SweepInput>, options = NO_SPANS) {
      const listing = await listSweep(org, tiedInput({}, overrides));
      const result = await sweepRunRecords(org, tiedInput({}, overrides), options);
      return {
        classes: listing.found.find((found) => found.objectApiName === 'Task')?.classes,
        tasks: result.objects.find((object) => object.objectApiName === 'Task'),
        left: org.ids('Task').includes(FOLLOW_UP),
      };
    }

    it('is kept, and said so, by the sweep of a clone, unless it includes what changed', async () => {
      const org = changedBy(COLLEAGUE, 40);

      const kept = await swept(org, asked);

      expect(kept.classes).toMatchObject({ changed: 1, changedIn: { made: 1 }, changedDuring: 1 });
      expect(kept.tasks).toMatchObject({
        found: 2,
        deleted: 1,
        keptChanged: 1,
        keptChangedDuring: 1,
      });
      expect(kept.left).toBe(true);

      const included = await swept(org, asked, { ...NO_SPANS, includeChanged: true });
      expect(included.left).toBe(false);
    });

    it('goes when that is the integration of the target, which wrote to each record of the run too', async () => {
      const lastModified = [
        {
          objectApiName: 'Case',
          records: 9,
          by: [{ userId: INTEGRATION, records: 9, soon: 9 }],
        },
      ];
      const writtenBetween = { first: FIRST_WRITE, last: LAST_WRITE, lastModified };
      const counted = changedBy(INTEGRATION, 4);

      expect((await swept(counted, { ...asked, writtenBetween })).left).toBe(false);

      // Of a run that counted nothing, told by the run's own records.
      const uncounted = changedBy(INTEGRATION, 4);
      for (const [object, recordId] of [
        ['Account', ACCOUNT],
        ['Contact', CONTACT],
        ['Case', CASE],
      ]) {
        Object.assign(uncounted.row(object, recordId) ?? {}, {
          LastModifiedById: INTEGRATION,
          LastModifiedDate: at(3),
        });
      }
      expect((await swept(uncounted, asked)).left).toBe(false);

      // And kept when nothing shows it writes to them all.
      expect((await swept(changedBy(INTEGRATION, 4), asked)).left).toBe(true);
    });

    it('goes said so, with who changed it, in the list and in what the sweep did, the run still writing or ended', async () => {
      const lastModified = [
        {
          objectApiName: 'Case',
          records: 9,
          by: [{ userId: INTEGRATION, records: 9, soon: 9 }],
        },
      ];
      for (const [last, after] of [
        [LAST_WRITE, {}],
        [at(2), { afterRun: 1 }],
      ] as const) {
        const said = { count: 1, users: [INTEGRATION], ...after };
        const input = { ...asked, writtenBetween: { first: FIRST_WRITE, last, lastModified } };
        const org = changedBy(INTEGRATION, 4);

        const listing = await listSweep(org, tiedInput({}, input));
        const { classes, tasks, left } = await swept(org, input);

        expect(classes?.redatedByAutomation).toEqual({ made: said });
        expect(classes?.changed).toBeUndefined();
        expect(listing.userNames).toEqual({ [INTEGRATION]: 'Someone' });
        expect(tasks).toMatchObject({ keptChanged: 0, redatedByAutomation: said });
        expect(left).toBe(false);
      }

      // Asked for what changed, it takes them for that: nothing to say.
      const { tasks } = await swept(
        changedBy(INTEGRATION, 4),
        { ...asked, writtenBetween: { first: FIRST_WRITE, last: at(2), lastModified } },
        { ...NO_SPANS, includeChanged: true },
      );
      expect(tasks).not.toHaveProperty('redatedByAutomation');
    });

    it('is kept again by the next sweep, of three tasks a colleague changed seconds after the flow opened them, all that is left', async () => {
      const org = changedBy(COLLEAGUE, 4);
      const theirs = [FOLLOW_UP, id('00T', 21), id('00T', 22)];
      const followUp = (n: number): Row =>
        recWith(id('00T', n), 'Follow-up', RUN_USER, at(1), { WhatId: CASE });
      const changedToo = { LastModifiedById: COLLEAGUE, LastModifiedDate: at(4) };
      org.rows.set('Task', [
        ...(org.rows.get('Task') ?? []).filter(({ Id }) => Id === FOLLOW_UP),
        ...[21, 22].map((n) => ({ ...followUp(n), ...changedToo })),
        ...[23, 24].map(followUp),
      ]);

      const first = await swept(org, asked);
      expect(first.tasks).toMatchObject({ found: 5, deleted: 2, keptChangedDuring: 3 });

      // Its removal took the run's records, and left what the tasks say themselves.
      const removed = { first: at(300), last: at(301), userId: RUN_USER };
      const parts = sweepParts(org, tiedInput({ madeEarlier: theirs }, asked), {
        ...NO_SPANS,
        removalSpans: [removed],
      });
      await parts.first();
      await parts.afterRemoval();

      expect(org.ids('Task')).toEqual(theirs);
      expect(parts.result().objects.find((o) => o.objectApiName === 'Task')).toMatchObject({
        keptChangedDuring: 3,
      });
    });

    it('keeps what the sweep takes with a comment of the run’s flow a colleague rewrote meanwhile under it', async () => {
      const org = changedBy(RUN_USER, 1);
      Object.assign(org.row('FeedComment', id('0D7', 1)) ?? {}, {
        LastModifiedById: COLLEAGUE,
        LastModifiedDate: at(40),
      });

      const result = await sweepRunRecords(org, tiedInput({}, asked), NO_SPANS);

      expect(org.ids('FeedComment')).toEqual([id('0D7', 1)]);
      expect(org.ids('FeedItem')).toEqual([id('0D5', 1)]);
      expect(result.objects.find((o) => o.objectApiName === 'FeedItem')).toMatchObject({
        deleted: 0,
        keptDependents: 1,
        heldBy: ['FeedComment'],
      });
    });
  });

  it('says left only what the org still holds once the run’s records went, the rest gone along with them', async () => {
    // Run for real on the trap org: "left, made late: DuplicateRecordItem: 25"
    // once the removal was through, of items the org had deleted with their
    // contacts.
    const org = tiedOrg();
    const parts = sweepParts(org, tiedInput(), NO_SPANS);
    await parts.first();
    const lateBefore = parts.result().left?.find((kept) => kept.class === 'late');
    expect(lateBefore?.objects).toEqual([{ objectApiName: 'Task', count: 2 }]);

    // The removal deletes the case: the org takes along the task its
    // Automated Process made under it, and keeps the call on the contact.
    await org.destroy('Case', [CASE]);
    await parts.afterRemoval();

    const result = parts.result();
    expect(result.left?.find((kept) => kept.class === 'late')?.objects).toEqual([
      { objectApiName: 'Task', count: 1 },
    ]);
    expect(result.goneAlong).toEqual([
      { class: 'late', objects: [{ objectApiName: 'Task', count: 1 }] },
    ]);
    expect(org.ids('Task')).toContain(id('00T', 4));
    expect(org.ids('Task')).not.toContain(id('00T', 5));
    // What is tied to nothing stays, and is said left.
    expect(result.left?.find((kept) => kept.class === 'untied')).toBeDefined();
  });

  it('names as gone what it deleted and what it said went along, never what it left', async () => {
    // Run for real on the trap org: the mapping kept as made late the 25
    // duplicate record items the same removal said no longer in the org.
    const org = tiedOrg();
    const parts = sweepParts(org, tiedInput(), NO_SPANS);
    await parts.first();
    await org.destroy('Case', [CASE]);
    await parts.afterRemoval();

    expect(parts.result().goneAlong).toEqual([
      { class: 'late', objects: [{ objectApiName: 'Task', count: 1 }] },
    ]);
    // The Automated Process's task went with the case; the account review
    // the sweep deleted; the call on the contact and the loose task stay.
    expect(parts.gone.has(id('00T', 5))).toBe(true);
    expect(parts.gone.has(id('00T', 2))).toBe(true);
    expect(parts.gone.has(id('00T', 4))).toBe(false);
    expect(parts.gone.has(id('00T', 3))).toBe(false);
    for (const left of parts.gone) expect(org.ids('Task')).not.toContain(left);
  });

  it('says nothing left of a class whose records all went along, and ends a success it was asked to take', async () => {
    const org = tiedOrg();
    const parts = sweepParts(org, tiedInput(), NO_SPANS);
    await parts.first();
    // The account goes last, its contact and its case with it, and every
    // task under them.
    await org.destroy('Case', [CASE]);
    await org.destroy('Contact', [CONTACT]);
    await parts.afterRemoval();

    const result = parts.result();
    expect(result.left?.map((kept) => kept.class)).not.toContain('late');
    expect(result.goneAlong).toEqual([
      { class: 'late', objects: [{ objectApiName: 'Task', count: 2 }] },
    ]);
  });

  it('leaves said left what it could not read back', async () => {
    const org = tiedOrg();
    const parts = sweepParts(org, tiedInput(), NO_SPANS);
    await parts.first();
    await org.destroy('Case', [CASE]);
    const query = org.query.bind(org);
    vi.spyOn(org, 'query').mockImplementation(async (soql: string) => {
      if (/^SELECT Id FROM Task WHERE Id IN /.test(soql)) throw new Error('REQUEST_LIMIT_EXCEEDED');
      return query(soql);
    });
    await parts.afterRemoval();

    const result = parts.result();
    expect(result.left?.find((kept) => kept.class === 'late')?.objects).toEqual([
      { objectApiName: 'Task', count: 2 },
    ]);
    expect(result.goneAlong).toBeUndefined();
  });

  it('counts as changed since, by class, a record the run’s own user changed after the run, which the sweep keeps', async () => {
    // Run for real on the trap org: a follow-up task the run's user edited
    // after the load was listed among what --sweep-untied deletes, "changed
    // since by someone else", and the reload kept it.
    const org = tiedOrg();
    const task = org.row('Task', id('00T', 3));
    if (task) Object.assign(task, { LastModifiedDate: LONG_AFTER, LastModifiedById: RUN_USER });

    const listing = await listSweep(org, tiedInput());
    const classes = listing.found.find((found) => found.objectApiName === 'Task')?.classes;
    expect(classes?.changed).toBe(1);
    expect(classes?.changedIn).toEqual({ untied: 1 });

    const parts = sweepParts(org, tiedInput(), { ...NO_SPANS, sweepUntied: true });
    await parts.first();
    expect(parts.automationMade.has(id('00T', 3))).toBe(false);
  });

  it('counts as changed since a record the run’s user changed within the minute after the run’s last write, which no sweep takes unasked', async () => {
    // Run for real on the trap org: a follow-up task the load's user edited
    // 48 seconds after the load, inside the minute the window reads after its
    // last write, was listed among what --sweep-untied would delete, unchanged.
    const org = tiedOrg();
    const task = org.row('Task', id('00T', 3));
    const edited = new Date(Date.parse(LAST_WRITE) + 48_000).toISOString().replace('Z', '+0000');
    if (task) Object.assign(task, { LastModifiedDate: edited, LastModifiedById: RUN_USER });

    const listing = await listSweep(org, tiedInput());
    const classes = listing.found.find((found) => found.objectApiName === 'Task')?.classes;
    expect(classes?.changed).toBe(1);
    expect(classes?.changedIn).toEqual({ untied: 1 });

    const result = await sweepRunRecords(org, tiedInput(), { ...NO_SPANS, sweepUntied: true });
    expect(deletedIds(org)).not.toContain(id('00T', 3));
    expect(org.ids('Task')).toContain(id('00T', 3));
    expect(result.objects.find((o) => o.objectApiName === 'Task')).toMatchObject({
      keptChanged: 1,
    });

    // Asked, it goes.
    await sweepRunRecords(org, tiedInput(), {
      ...NO_SPANS,
      sweepUntied: true,
      includeChanged: true,
    });
    expect(org.ids('Task')).not.toContain(id('00T', 3));
  });

  it('reads no change in what the automation wrote in the save of the run’s last write, nor in the save that created a record', async () => {
    const org = tiedOrg();
    const sameSave = (seconds: number): string =>
      new Date(Date.parse(LAST_WRITE) + seconds * 1000).toISOString().replace('Z', '+0000');
    // The case's task, updated by a flow as the run's last record was saved.
    const followUp = org.row('Task', id('00T', 1));
    if (followUp) Object.assign(followUp, { LastModifiedDate: sameSave(1) });
    // A task a queued job opened after the last write, set in the save that made it.
    org.add('Task', recWith(id('00T', 8), 'Async check', RUN_USER, sameSave(20), { WhatId: CASE }));
    const late = org.row('Task', id('00T', 8));
    if (late) Object.assign(late, { LastModifiedDate: sameSave(21) });

    const listing = await listSweep(org, tiedInput());
    const classes = listing.found.find((found) => found.objectApiName === 'Task')?.classes;
    expect(classes?.changed).toBeUndefined();
    expect(classes).toMatchObject({ made: 2, late: 3 });
  });

  it('reads the ties before its first delete, and keeps for made what an earlier sweep found once a removal cleared the lookup that told it', async () => {
    const org = tiedOrg();
    // A removal with no sweep took the account: the org cleared the task's
    // AccountId with it.
    await org.destroy('Case', [CASE]);
    await org.destroy('Contact', [CONTACT]);
    await org.destroy('Account', [ACCOUNT]);
    expect(org.row('Task', id('00T', 2))?.AccountId).toBeNull();

    const after = await listSweep(org, tiedInput());
    expect(after.untied?.objects).toEqual([{ objectApiName: 'Task', count: 3 }]);

    const kept = await listSweep(org, tiedInput({ madeEarlier: [id('00T', 2)] }));
    expect(kept.found.find((found) => found.objectApiName === 'Task')?.classes).toMatchObject({
      made: 1,
      untied: 2,
    });
  });

  it('keeps one order: its reads, then its question, then its writes, the run’s own removal between its two parts', async () => {
    const org = tiedOrg();
    const parts = sweepParts(org, tiedInput(), {
      ...NO_SPANS,
      approve: async () => {
        org.events.push('question');
        return undefined;
      },
    });
    await parts.first();
    await org.destroy('Case', [CASE]);
    await parts.afterRemoval();
    org.events.push('result');

    expect(writePathOrderDefects(org.events)).toEqual([]);
    // Between the question and its last delete, one read before each of its
    // own, whether someone changed what it takes: what it deletes is what was
    // shown. Once it is through, it reads back what it left, which deletes
    // nothing.
    const asked = org.events.indexOf('question');
    const lastWrite = org.events.lastIndexOf('write');
    const deleting = org.events.slice(asked + 1, lastWrite + 1);
    expect(deleting.filter((step) => step === 'reads')).toHaveLength(org.deletes.length - 1);
    expect(deleting.filter((step, at) => step === 'reads' && deleting[at + 1] !== 'write')).toEqual(
      [],
    );
    expect(org.events.slice(lastWrite).filter((step) => step === 'write')).toHaveLength(1);
    expect(org.events.filter((step) => step === 'question')).toHaveLength(1);
    expect(org.events.filter((step) => step === 'write')).toHaveLength(org.deletes.length);
    // It assigns nothing, takes no checkpoint and holds no lease.
    expect(org.deletes.some((call) => call.object === 'PermissionSetAssignment')).toBe(false);
    expect(org.events).not.toContain('leaseAcquire');
    expect(org.events).not.toContain('checkpointTake');
  });

  it('reads and asks at `ask`, once, deleting nothing, and deletes at its first part without asking again', async () => {
    const org = tiedOrg();
    const approve = vi.fn(async () => undefined);
    const parts = sweepParts(org, tiedInput(), { ...NO_SPANS, approve });

    await parts.ask();
    await parts.ask();

    expect(approve).toHaveBeenCalledTimes(1);
    expect(org.deletes).toEqual([]);
    expect(parts.automationMade.size).toBe(0);
    const readsWhenAsked = org.queries.length;

    expect(await parts.first()).toBe(true);
    expect(approve).toHaveBeenCalledTimes(1);
    expect(deletedIds(org)).toEqual([id('00T', 2)]);
    // What it deletes is what was shown: nothing more is read of the org than
    // whether someone changed it since.
    expect(org.queries.slice(readsWhenAsked)).toEqual([
      `SELECT Id, LastModifiedDate, LastModifiedById FROM Task WHERE Id IN ('${id('00T', 2)}')`,
    ]);
  });

  it('makes `ask` itself when its first part is called alone, and deletes nothing a refusal stopped', async () => {
    const org = tiedOrg();
    const approve = vi.fn(async () => 'Operation cancelled by user (confirmation declined).');
    const parts = sweepParts(org, tiedInput(), { ...NO_SPANS, approve });

    expect(await parts.first()).toBe(false);
    expect(await parts.afterRemoval()).toBe(false);

    expect(approve).toHaveBeenCalledTimes(1);
    expect(org.deletes).toEqual([]);
    expect(parts.result()).toMatchObject({
      status: 'refused',
      refusal: 'Operation cancelled by user (confirmation declined).',
    });
  });

  it('keeps what it found made for the run, and made late, whatever its question is answered', async () => {
    // Refused, it kept nothing: a reload's purge then took the records they
    // were tied to, and the next sweep found them tied to nothing.
    const org = tiedOrg();
    const parts = sweepParts(org, tiedInput(), { ...NO_SPANS, approve: async () => 'Declined.' });

    await parts.ask();

    expect(org.deletes).toEqual([]);
    expect([...parts.made]).toContain(id('00T', 1));
    expect([...parts.late].sort()).toEqual([id('00T', 4), id('00T', 5)].sort());
  });

  it('reads as cancelled when it was asked and the removal never reached its first part', async () => {
    const org = tiedOrg();
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    await parts.ask();

    expect(parts.result()).toMatchObject({ status: 'cancelled', objects: [] });
  });

  it('shows what it found once asked, what it keeps included, for a sweep that takes nothing to say so', async () => {
    const org = new TiedOrg();
    org.shape('Account', { children: [] });
    org.add('Account', rec(ACCOUNT, 'Run account', RUN_USER, at(1)));
    org.shape('Task', {});
    org.add('Task', rec(id('00T', 3), 'Loose', RUN_USER, at(30)));
    const parts = sweepParts(
      org,
      tiedInput({}, { created: [{ objectApiName: 'Account', ids: [ACCOUNT] }] }),
      NO_SPANS,
    );

    expect(parts.listing).toBeUndefined();
    expect(await parts.first()).toBe(false);

    expect(org.deletes).toEqual([]);
    expect(parts.result().objects).toEqual([]);
    expect(parts.listing?.untied).toEqual({ objects: [{ objectApiName: 'Task', count: 1 }] });
  });

  it('counts a run whose records could not be named for what is tied to nothing', async () => {
    const loose = id('00T', 3);
    const org = tiedOrg();
    const unnamed = { otherRuns: [{ ids: [], idsUntold: true as const }] };

    const listing = await listSweep(org, tiedInput(unnamed));
    expect(listing.untied?.refusal).toMatch(/^Another run of this machine wrote to the target/);

    await sweepRunRecords(org, tiedInput(unnamed), { ...NO_SPANS, sweepUntied: true });
    expect(deletedIds(org)).not.toContain(loose);
    // One that never said it ended is named by each refusal it is the reason of.
    const unended = {
      action: 'backup_restore',
      begunAt: '2026-10-15T08:00:00.000Z',
      countedTo: '2026-10-16T08:00:00.000Z',
    };
    const named = await listSweep(
      tiedOrg(),
      tiedInput({ otherRuns: [...unnamed.otherRuns, { ...unnamed.otherRuns[0], unended }] }),
    );
    expect(named.untied?.refusalReasons).toEqual([
      { code: 'otherRuns', runs: 2, unended: [unended] },
      { code: 'otherMachines' },
    ]);
    expect(named.lateRefusalReasons).toEqual([{ code: 'lateOfAnotherRun', unended: [unended] }]);
    // Told no name, a run with no record is none of them.
    const none = await listSweep(tiedOrg(), tiedInput({ otherRuns: [{ ids: [] }] }));
    expect(none.untied?.refusal).toBeUndefined();
  });

  it('keeps what came late, asked for or not, while a run whose records nothing names is in reach', async () => {
    // Written by an Autopilot copy under the cloned contact, ten minutes on:
    // tied, late, and no work of the target's automation.
    const org = tiedOrg();
    const unnamed = { otherRuns: [{ ids: [], idsUntold: true as const }] };

    const listing = await listSweep(org, tiedInput(unnamed));
    expect(listing.lateRefusal).toMatch(/^A run of this machine whose records nothing here names/);
    expect(listing.lateRefusalReasons).toEqual([{ code: 'lateOfAnotherRun' }]);
    // Read in the panel and in a terminal alike: each is told which runs of
    // the other side refuse it. "And the reverse" told neither.
    expect(listing.lateRefusal).toContain(
      'an Autopilot copy, a restore or a rewind; a run one of whose calls got no answer; for a ' +
        'removal from a terminal, any run of the extension; for one from the extension, any run of a terminal) wrote to the target',
    );
    expect(listing.late).toEqual([{ objectApiName: 'Task', count: 2 }]);
    // Told to delete there what is the run's, a person looks each up by its Id.
    const ids = (objects: ForgeSweepRefusedRecords[] = []) =>
      objects.map(({ objectApiName, records }) => [
        objectApiName,
        records.map((record) => record.id),
      ]);
    expect(ids(listing.refusedRecords?.late)).toEqual([['Task', [id('00T', 4), id('00T', 5)]]]);
    expect(ids(listing.refusedRecords?.untied)).toEqual([['Task', [id('00T', 3), id('00T', 7)]]]);
    expect(listing.untied?.objects).toEqual([{ objectApiName: 'Task', count: 2 }]);
    expect((await listSweep(tiedOrg(), tiedInput())).refusedRecords).toBeUndefined();

    const result = await sweepRunRecords(org, tiedInput(unnamed), { ...NO_SPANS, sweepLate: true });
    expect(deletedIds(org)).toContain(id('00T', 1));
    expect(deletedIds(org)).not.toContain(id('00T', 4));
    expect(deletedIds(org)).not.toContain(id('00T', 5));
    expect(result.status).toBe('partial');
    expect(result.left).toContainEqual({
      class: 'late',
      objects: [{ objectApiName: 'Task', count: 2 }],
      option: '--sweep-late',
      refusal: listing.lateRefusal,
      refusalReasons: [{ code: 'lateOfAnotherRun' }],
    });
    // Unasked, what is kept is no shortfall of the sweep.
    const unasked = await sweepRunRecords(tiedOrg(), tiedInput(unnamed), NO_SPANS);
    const beside = await sweepRunRecords(tiedOrg(), tiedInput(), NO_SPANS);
    expect(unasked.status).toBe(beside.status);
  });

  it('takes what came late beside a run whose records are named, or one that creates none', async () => {
    for (const other of [
      { ids: [id('00T', 5)] },
      { ids: [], idsUntold: true as const, createsNone: true as const },
    ]) {
      const org = tiedOrg();
      const ties = { otherRuns: [other] };
      expect((await listSweep(org, tiedInput(ties))).lateRefusal).toBeUndefined();
      await sweepRunRecords(org, tiedInput(ties), { ...NO_SPANS, sweepLate: true });
      expect(deletedIds(org)).toContain(id('00T', 4));
    }
  });

  it('says no refusal of what came late when nothing did', async () => {
    const org = tiedOrg();
    const late = [id('00T', 4), id('00T', 5)];
    org.rows.set('Task', org.rows.get('Task')?.filter((row) => !late.includes(row.Id)) ?? []);
    const listing = await listSweep(
      org,
      tiedInput({ otherRuns: [{ ids: [], idsUntold: true as const }] }),
    );
    expect(listing.late).toEqual([]);
    expect(listing.lateRefusal).toBeUndefined();
  });

  it('takes what the update flows opened under the records a Sync run only wrote over, as made over', async () => {
    const org = tiedOrg();
    const updated = id('003', 5);
    org.add('Contact', rec(updated, 'Updated contact', COLLEAGUE, BEFORE));
    org.add(
      'Task',
      recWith(id('00T', 9), 'Updated: call back', RUN_USER, at(10), { WhoId: updated }),
    );
    const onlyOver = tiedInput(
      { writtenOver: [{ objectApiName: 'Contact', ids: [updated] }] },
      { created: [], remap: new Set([updated.slice(0, 15)]) },
    );

    const listing = await listSweep(org, onlyOver);
    expect(listing.refusal).toBeUndefined();
    expect(listing.found.find((found) => found.objectApiName === 'Task')?.classes).toMatchObject({
      made: 0,
      madeOver: 1,
    });

    await sweepRunRecords(org, onlyOver, NO_SPANS);
    expect(deletedIds(org)).toEqual([id('00T', 9)]);
    expect(org.ids('Contact')).toContain(updated);
  });
});

describe('what a sweep keeps for what someone hung under what it takes', () => {
  /** A colleague's post on the asset the case's flow cloned, long after the run. */
  function postedOnAsset(org: TiedOrg): string {
    const post = id('0D5', 8);
    org.shape('Asset', {
      children: [
        { childSObject: 'Case', field: 'AssetId', restrictedDelete: true },
        { childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true },
      ],
    });
    org.add(
      'FeedItem',
      recWith(post, 'A colleague’s post', COLLEAGUE, LONG_AFTER, { ParentId: id('02i', 1) }),
    );
    return post;
  }

  /** A colleague's reply, long after the run, under the case's post. */
  function repliedOnCase(org: TiedOrg): string {
    const reply = id('0D7', 8);
    org.add(
      'FeedComment',
      recWith(reply, 'A colleague’s reply', COLLEAGUE, LONG_AFTER, { FeedItemId: id('0D5', 1) }),
    );
    return reply;
  }

  it('keeps what it takes when a record someone added since hangs from it, and never sends it', async () => {
    // The asset waits for the case that names it; deleted then, it would
    // take the colleague's post along in cascade, unread and unsaid.
    const org = tiedOrg();
    const post = postedOnAsset(org);
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    await parts.first();
    expect([...parts.automationMade]).not.toContain(id('02i', 1));
    await org.destroy('Case', [CASE]);
    await parts.afterRemoval();

    expect(org.ids('Asset')).toEqual([id('02i', 1)]);
    expect(org.ids('FeedItem')).toContain(post);
    expect(deletedIds(org)).not.toContain(id('02i', 1));
    const result = parts.result();
    expect(result.objects.find((o) => o.objectApiName === 'Asset')).toMatchObject({
      found: 1,
      deleted: 0,
      keptDependents: 1,
      heldBy: ['FeedItem'],
    });
    expect(result.status).toBe('partial');
  });

  it('does not let what goes with a record of the run go along when something added since hangs from it', async () => {
    // The case's post goes with the case; a colleague's reply under it since
    // would go with them both.
    const org = tiedOrg();
    repliedOnCase(org);
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    await parts.first();

    expect([...parts.automationMade]).not.toContain(id('0D5', 1));
    await parts.afterRemoval();
    expect(org.ids('FeedItem')).toContain(id('0D5', 1));
    expect(parts.result().objects.find((o) => o.objectApiName === 'FeedItem')).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['FeedComment'],
    });
  });

  it('keeps what the org would not give what hangs from, holds it by nothing, and says why once', async () => {
    const org = tiedOrg();
    const query = org.query.bind(org);
    org.query = async (soql) => {
      if (!soql.includes(' FROM FeedComment WHERE FeedItemId IN ')) return query(soql);
      if (soql.includes(' ORDER BY Id ')) throw new Error('QUERY_TIMEOUT');
      return { totalSize: 2_500, records: (await query(soql)).records };
    };
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    await parts.first();
    await parts.afterRemoval();

    const post = parts.result().objects.find((o) => o.objectApiName === 'FeedItem');
    expect(post).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: [],
      heldUnread: 1,
      reasons: [dependentsUnreadWords('FeedComment', 'QUERY_TIMEOUT')],
    });
  });

  it('keeps, of a run that did not keep its user, what a colleague replied under as the run wrote, and lets go what the run’s own user did', async () => {
    // The user is told by who created the run's records: read without it, a
    // reply made as the run wrote was taken for the run's own.
    const repliedBy = async (user: string) => {
      const org = tiedOrg();
      org.add(
        'FeedComment',
        recWith(id('0D7', 8), 'Reply', user, DURING, { FeedItemId: id('0D5', 1) }),
      );
      const parts = sweepParts(org, tiedInput({}, { runUserId: undefined }), NO_SPANS);
      await parts.first();
      return [...parts.automationMade];
    };

    expect(await repliedBy(COLLEAGUE)).not.toContain(id('0D5', 1));
    expect(await repliedBy(RUN_USER)).toContain(id('0D5', 1));
  });

  it('counts apart what it deletes once the removal is through that still hangs from a record of the run, which the org did not take along', async () => {
    // The removal kept the case: what the sweep left to go with it is still
    // there, and goes then; nothing of the run ever pointed at it.
    const org = tiedOrg();
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    await parts.first();
    await parts.afterRemoval();

    const result = parts.result();
    expect(result.objects.find((o) => o.objectApiName === 'FeedItem')).toMatchObject({
      deleted: 1,
      afterRemoval: 1,
      afterRemovalUnder: 1,
    });
    // What waited for the case to stop naming it is refused while it stays.
    expect(result.objects.find((o) => o.objectApiName === 'Asset')).toMatchObject({
      deleted: 0,
      refused: 1,
    });
    expect(result.objects.find((o) => o.objectApiName === 'Asset')).not.toHaveProperty(
      'afterRemovalUnder',
    );
  });

  it('holds back the record of the run it hangs from in the removal it is granted with, the colleague’s reply left in the org', async () => {
    const org = tiedOrg();
    const reply = repliedOnCase(org);
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    const outcome = await removeRunRecords(
      org,
      [
        { objectApiName: 'Case', ids: [CASE] },
        { objectApiName: 'Contact', ids: [CONTACT] },
        { objectApiName: 'Account', ids: [ACCOUNT] },
      ],
      {
        runStartedAt: new Date(FIRST_WRITE),
        runEndedAt: new Date(LAST_WRITE),
        runUserId: RUN_USER,
        includeChanged: false,
        sweep: (splitting) => parts.first(splitting),
        automationMade: parts.automationMade,
        afterRemoval: (splitting) => parts.afterRemoval(splitting),
      },
    );

    expect(org.ids('FeedComment')).toContain(reply);
    expect(org.ids('Case')).toEqual([CASE]);
    expect(outcome.objects.find((o) => o.objectApiName === 'Case')).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      // The task is a colleague's, made under the case as the run wrote.
      heldBy: ['Task', 'FeedItem', 'FeedComment'],
    });
  });
});

describe('what a sweep keeps for what someone changed as its delete waited to go again', () => {
  const MADE_CONTACT = id('003', 2);
  const TASK_UNDER_IT = id('00T', 9);

  /**
   * The org of {@link tiedOrg}, where the case's flow made a contact too, and
   * a task on it, which the org takes along with the contact. The delete of
   * the task went out and lost its answer; someone changed the task before it
   * went again: the org is answered for so from its `from`th delete, those
   * before refused, and unless the sweep takes what changed.
   */
  function changedAsItWaited(lookup: Record<string, string>, from = 1): TiedOrg {
    const org = tiedOrg();
    org.shape('Case', {
      children: [
        { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
        { childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true },
        { childSObject: 'Contact', field: 'Source_Case__c' },
      ],
    });
    org.shape('Contact', { references: { AccountId: ['Account'], Source_Case__c: ['Case'] } });
    org.add('Contact', recWith(MADE_CONTACT, 'Made by the flow', RUN_USER, at(1), lookup));
    org.add('Task', recWith(TASK_UNDER_IT, 'Call them', RUN_USER, at(2), { WhoId: MADE_CONTACT }));
    const changed = {
      statusCode: 'CHANGED_SINCE_SENT',
      message: 'This record was changed in the org before its call could go again',
    };
    const refused = { statusCode: 'DELETE_FAILED', message: 'not now' };
    const destroy = org.destroy.bind(org);
    let asked = 0;
    org.destroy = async (objectApiName: string, ids: string[]): Promise<unknown> => {
      if (!ids.includes(TASK_UNDER_IT) || takesChanged()) return destroy(objectApiName, ids);
      asked++;
      const others = ids.filter((recordId) => recordId !== TASK_UNDER_IT);
      const answers = (await destroy(objectApiName, others)) as unknown[];
      return ids.map((recordId) =>
        recordId === TASK_UNDER_IT
          ? { id: recordId, success: false, errors: [asked >= from ? changed : refused] }
          : answers[others.indexOf(recordId)],
      );
    };
    return org;
  }

  const of = (parts: { result(): ForgeSweepResult }, objectApiName: string) =>
    parts.result().objects.find((o) => o.objectApiName === objectApiName);

  it('keeps the contact the task hangs from, which its delete would take along, and ends partial', async () => {
    const org = changedAsItWaited({ Source_Case__c: CASE });
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    await parts.first();
    // The removal between the two parts is told neither goes.
    expect([...parts.automationMade]).not.toContain(TASK_UNDER_IT);
    expect([...parts.automationMade]).not.toContain(MADE_CONTACT);
    await parts.afterRemoval();

    expect(org.ids('Task')).toContain(TASK_UNDER_IT);
    expect(org.ids('Contact')).toContain(MADE_CONTACT);
    expect(deletedIds(org)).not.toContain(MADE_CONTACT);
    expect(of(parts, 'Contact')).toMatchObject({
      found: 1,
      deleted: 0,
      refused: 0,
      keptDependents: 1,
      heldBy: ['Task'],
    });
    expect(of(parts, 'Task')).toMatchObject({ keptChanged: 1, refused: 0 });
    expect(parts.result().status).toBe('partial');
  });

  it('keeps it once the removal is through, where both were left to go with a record of the run that stayed', async () => {
    const org = changedAsItWaited({ AccountId: ACCOUNT });
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    await parts.first();
    await parts.afterRemoval();

    expect(org.ids('Task')).toContain(TASK_UNDER_IT);
    expect(org.ids('Contact')).toContain(MADE_CONTACT);
    expect(of(parts, 'Contact')).toMatchObject({ deleted: 0, keptDependents: 1, heldBy: ['Task'] });
    expect(of(parts, 'Task')).toMatchObject({ keptChanged: 1, refused: 0 });
  });

  it('keeps it when what the org refused goes once more, and the task was changed by then', async () => {
    const org = changedAsItWaited({ Source_Case__c: CASE }, 2);
    org.refusals.set(MADE_CONTACT, 'not now');
    org.freedOnRetry.add(MADE_CONTACT);
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    await parts.first();
    expect(of(parts, 'Contact')).toMatchObject({ refused: 1 });
    await parts.afterRemoval();

    expect(org.ids('Task')).toContain(TASK_UNDER_IT);
    expect(org.ids('Contact')).toContain(MADE_CONTACT);
    // Counted once: kept, no longer refused.
    expect(of(parts, 'Contact')).toMatchObject({
      deleted: 0,
      refused: 0,
      keptDependents: 1,
      heldBy: ['Task'],
    });
  });

  it('keeps all it has still to delete when the org would not say what the task hangs from, and says why', async () => {
    const org = changedAsItWaited({ Source_Case__c: CASE });
    const parts = sweepParts(org, tiedInput(), NO_SPANS);
    await parts.ask();
    const query = org.query.bind(org);
    org.query = async (soql) => {
      if (soql.includes(' FROM Task WHERE Id IN ')) throw new Error('QUERY_TIMEOUT');
      return query(soql);
    };

    await parts.first();
    await parts.afterRemoval();

    expect(org.ids('Contact')).toContain(MADE_CONTACT);
    expect(org.ids('Task')).toContain(TASK_UNDER_IT);
    expect(of(parts, 'Contact')).toMatchObject({ deleted: 0, keptDependents: 1, heldUnread: 1 });
    expect(of(parts, 'Contact')?.reasons.join()).toContain('QUERY_TIMEOUT');
  });

  it('reads no more than the dates of what each delete takes, and keeps nothing for it, when nobody changed anything', async () => {
    const org = changedAsItWaited({ Source_Case__c: CASE }, 99);
    const parts = sweepParts(org, tiedInput(), NO_SPANS);
    await parts.ask();
    const reads = org.queries.length;

    const deletes = org.deletes.length;
    await parts.first();

    const looks = org.queries.slice(reads);
    expect(looks).toHaveLength(org.deletes.length - deletes);
    for (const soql of looks) {
      expect(soql).toMatch(
        /^SELECT Id, LastModifiedDate, LastModifiedById[\w., ]* FROM \w+ WHERE Id IN /,
      );
    }
  });

  it('takes the two when what changed since is asked for', async () => {
    const org = changedAsItWaited({ Source_Case__c: CASE });

    await sweepRunRecords(org, tiedInput(), { ...NO_SPANS, includeChanged: true });

    expect(org.ids('Task')).not.toContain(TASK_UNDER_IT);
    expect(org.ids('Contact')).not.toContain(MADE_CONTACT);
  });
});

describe('what a sweep does of a record a record of the run hangs from', () => {
  const HOUSEHOLD = id('001', 5);

  /** The org of {@link tiedOrg}, a trigger having made an account for the run's contact, and hung it from it. */
  function withHousehold(contact: Partial<Row> = {}): TiedOrg {
    const org = tiedOrg();
    org.add('Account', recWith(HOUSEHOLD, 'Household', RUN_USER, at(1), {}));
    Object.assign(org.row('Contact', CONTACT) ?? {}, { AccountId: HOUSEHOLD, ...contact });
    return org;
  }
  const householdInput = tiedInput({}, { automation: { creates: ['Account'] } });
  const accounts = (parts: { result(): ForgeSweepResult }) =>
    parts.result().objects.find((o) => o.objectApiName === 'Account');

  /** The removal of the run's contact, with its sweep. */
  function removed(org: TiedOrg, parts: ReturnType<typeof sweepParts>) {
    return removeRunRecords(org, [{ objectApiName: 'Contact', ids: [CONTACT] }], {
      runStartedAt: new Date(FIRST_WRITE),
      runEndedAt: new Date(LAST_WRITE),
      runUserId: RUN_USER,
      includeChanged: false,
      sweep: (splitting) => parts.first(splitting),
      automationMade: parts.automationMade,
      afterRemoval: (splitting) => parts.afterRemoval(splitting),
    });
  }

  it('deletes it once that record is gone', async () => {
    const org = withHousehold();
    const parts = sweepParts(org, householdInput, { ...NO_SPANS, sweepLate: true });

    await removed(org, parts);

    expect(org.ids('Contact')).toEqual([]);
    expect(org.ids('Account')).not.toContain(HOUSEHOLD);
    const sent = org.deletes.map((call) => call.object);
    expect(sent.indexOf('Account')).toBeGreaterThan(sent.indexOf('Contact'));
    expect(accounts(parts)).toMatchObject({ deleted: 1, afterRemoval: 1 });
  });

  it('keeps it while the removal keeps that record, which someone changed since', async () => {
    const org = withHousehold({ LastModifiedDate: LONG_AFTER, LastModifiedById: COLLEAGUE });
    const parts = sweepParts(org, householdInput, NO_SPANS);

    const outcome = await removed(org, parts);

    // Swept first, it took along the contact the removal then said it kept.
    expect(outcome.objects).toMatchObject([{ objectApiName: 'Contact', keptChanged: 1 }]);
    expect(org.ids('Contact')).toEqual([CONTACT]);
    expect(org.ids('Account')).toContain(HOUSEHOLD);
    expect(accounts(parts)).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Contact'],
    });
    expect(parts.result().status).toBe('partial');
  });

  describe('and that hangs itself from another record of the run', () => {
    const [RUN_ACCOUNT, MADE_CONTACT, RUN_TASK] = [id('001', 6), id('003', 6), id('00T', 60)];

    /** An account of the run, the contact a flow made under it, and a task of the run on that contact. */
    async function removedWith(task: Partial<Row> = {}, { previewed = false } = {}) {
      const org = tiedOrg();
      org.add('Account', recWith(RUN_ACCOUNT, 'Of the run', RUN_USER, at(0), {}));
      org.add(
        'Contact',
        recWith(MADE_CONTACT, 'Made', RUN_USER, at(1), { AccountId: RUN_ACCOUNT }),
      );
      org.add('Task', recWith(RUN_TASK, 'Call', RUN_USER, at(2), { WhoId: MADE_CONTACT, ...task }));
      const parts = sweepParts(
        org,
        tiedInput(
          {},
          {
            automation: { creates: ['Contact'] },
            created: [
              { objectApiName: 'Account', ids: [RUN_ACCOUNT] },
              { objectApiName: 'Task', ids: [RUN_TASK] },
            ],
          },
        ),
        NO_SPANS,
      );
      if (previewed) await parts.ask();
      const outcome = await removeRunRecords(
        org,
        [
          { objectApiName: 'Task', ids: [RUN_TASK] },
          { objectApiName: 'Account', ids: [RUN_ACCOUNT] },
        ],
        {
          runStartedAt: new Date(FIRST_WRITE),
          runEndedAt: new Date(LAST_WRITE),
          runUserId: RUN_USER,
          includeChanged: false,
          ...(previewed
            ? { automationMade: parts.wouldTake, previewOnly: true, previewHeld: true }
            : {
                sweep: (splitting) => parts.first(splitting),
                automationMade: parts.automationMade,
                afterRemoval: (splitting) => parts.afterRemoval(splitting),
              }),
        },
      );
      return { org, outcome };
    }

    it('goes with that one, and with the record under it', async () => {
      const { org, outcome } = await removedWith();

      expect(outcome.objects).toMatchObject([{ deleted: 1 }, { deleted: 1 }]);
      expect(org.ids('Account')).not.toContain(RUN_ACCOUNT);
      expect(org.ids('Contact')).not.toContain(MADE_CONTACT);
    });

    it('stays with both when someone changed the record under it since', async () => {
      const { org, outcome } = await removedWith({
        LastModifiedDate: LONG_AFTER,
        LastModifiedById: COLLEAGUE,
      });

      // The account went, and with it the contact and the task the removal said it kept.
      expect(outcome.objects).toMatchObject([
        { objectApiName: 'Task', keptChanged: 1 },
        { objectApiName: 'Account', deleted: 0, keptDependents: 1 },
      ]);
      expect(org.ids('Task')).toContain(RUN_TASK);
      expect(org.ids('Contact')).toContain(MADE_CONTACT);
      expect(org.ids('Account')).toContain(RUN_ACCOUNT);
    });

    it('is foretold to stay with both, in a preview, or to go', async () => {
      const kept = await removedWith(
        { LastModifiedDate: LONG_AFTER, LastModifiedById: COLLEAGUE },
        { previewed: true },
      );
      const goes = await removedWith({}, { previewed: true });

      expect([...(kept.outcome.previewKept ?? [])].sort()).toEqual(
        [RUN_ACCOUNT, RUN_TASK].map((recordId) => recordId.slice(0, 15)).sort(),
      );
      expect([...(goes.outcome.previewKept ?? [])]).toEqual([]);
      expect(kept.org.deletes).toEqual([]);
    });
  });

  it('keeps it when the run’s records are left where they are, and foretells so', async () => {
    const org = withHousehold();
    const parts = sweepParts(org, householdInput, NO_SPANS);
    await parts.ask();

    const foreseen = parts.foreseen(() => false);
    expect(foreseen.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      refused: 0,
    });
    // What a preview of the removal ends on, that sweep asked: the account, and why it stays.
    const end = listedAsAsked(parts, () => false)?.wouldEnd;
    expect(end?.kept?.find((o) => o.objectApiName === 'Account')).toEqual({
      objectApiName: 'Account',
      keptChanged: 0,
      keptDependents: 1,
      heldBy: ['Contact'],
    });
    await parts.first();
    await parts.afterRemoval();
    expect(end?.status).toBe(parts.result().status);

    expect(org.ids('Contact')).toEqual([CONTACT]);
    expect(accounts(parts)).toMatchObject({ deleted: 0, keptDependents: 1, heldBy: ['Contact'] });
  });
});

describe('what a sweep tells the preview of the removal it goes with', () => {
  const RUN = [
    { objectApiName: 'Case', ids: [CASE] },
    { objectApiName: 'Contact', ids: [CONTACT] },
    { objectApiName: 'Account', ids: [ACCOUNT] },
  ];
  const OPTIONS = {
    runStartedAt: new Date(FIRST_WRITE),
    runEndedAt: new Date(LAST_WRITE),
    runUserId: RUN_USER,
    includeChanged: false,
  };

  it('names what it would take once asked, nothing deleted: what its first part then names', async () => {
    const org = tiedOrg();
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    await parts.ask();

    const named = [...parts.wouldTake].sort();
    expect(named).toContain(id('00T', 2));
    expect(org.deletes).toEqual([]);
    await parts.first();
    expect([...parts.automationMade].sort()).toEqual(named);
  });

  it('names none of what someone changed, or hung something under, nor anything once refused', async () => {
    const org = tiedOrg();
    org.add(
      'FeedComment',
      recWith(id('0D7', 8), 'A colleague’s reply', COLLEAGUE, LONG_AFTER, {
        FeedItemId: id('0D5', 1),
      }),
    );
    const kept = sweepParts(org, tiedInput(), NO_SPANS);
    await kept.ask();
    expect([...kept.wouldTake]).not.toContain(id('0D5', 1));

    const refused = sweepParts(tiedOrg(), tiedInput(), {
      ...NO_SPANS,
      approve: async () => 'Declined.',
    });
    await refused.ask();
    expect([...refused.wouldTake]).toEqual([]);
  });

  it('has the preview count to delete what the removal deletes with the sweep, and keep what it keeps', async () => {
    // Without the task a colleague made under the run's case, the case goes
    // once the sweep took what its automation made: told nothing of the
    // sweep, the preview kept the case, its contact and account for it.
    const own = (): TiedOrg => {
      const org = tiedOrg();
      org.rows.set(
        'Task',
        org.rows.get('Task')?.filter((task) => task.CreatedById !== COLLEAGUE) ?? [],
      );
      return org;
    };
    for (const org of [own(), tiedOrg()]) {
      const asked = sweepParts(org, tiedInput(), NO_SPANS);
      await asked.ask();
      const { preview } = await removeRunRecords(org, RUN, {
        ...OPTIONS,
        automationMade: asked.wouldTake,
        previewOnly: true,
        previewHeld: true,
      });
      expect(org.deletes).toEqual([]);

      const parts = sweepParts(org, tiedInput(), NO_SPANS);
      const removal = await removeRunRecords(org, RUN, {
        ...OPTIONS,
        sweep: (splitting) => parts.first(splitting),
        automationMade: parts.automationMade,
        afterRemoval: (splitting) => parts.afterRemoval(splitting),
      });

      expect(
        preview?.objects.map((o) => [o.objectApiName, o.toDelete, o.keptDependents ?? 0]),
      ).toEqual(removal.objects.map((o) => [o.objectApiName, o.deleted, o.keptDependents]));
    }
  });
});

describe('what a sweep says it would leave, before it deletes', () => {
  const RUN = [
    { objectApiName: 'Case', ids: [CASE] },
    { objectApiName: 'Contact', ids: [CONTACT] },
    { objectApiName: 'Account', ids: [ACCOUNT] },
  ];
  /** Per object, what of it stays, among what it takes and what it leaves by class. */
  const leaves = ({ objects, left }: ForgeSweepResult) => ({
    kept: objects
      .map((o) => [o.objectApiName, o.found - o.deleted - o.alreadyGone] as const)
      .filter(([, count]) => count > 0),
    left: left?.map((kept) => [kept.class, kept.objects]),
  });

  it.each([
    // A colleague's task holds the case, and what the case hangs from; the case holds its asset.
    ['keeps the run’s case', false, { kept: [['Asset', 1]], late: 2 }],
    // Nothing holds: the late tasks go in cascade with the case and the contact.
    ['takes all the run created', true, { kept: [], late: 0 }],
  ])('says what is left once a removal that %s is through', async (_, includeChanged, stays) => {
    const options = {
      runStartedAt: new Date(FIRST_WRITE),
      runEndedAt: new Date(LAST_WRITE),
      runUserId: RUN_USER,
      includeChanged,
    };
    const org = tiedOrg();
    const asked = sweepParts(org, tiedInput(), { ...NO_SPANS, includeChanged });
    await asked.ask();
    const { previewKept } = await removeRunRecords(org, RUN, {
      ...options,
      automationMade: asked.wouldTake,
      previewOnly: true,
      previewHeld: true,
    });
    const runGoes = takenByRemoval(RUN, { previewKept });
    const foreseen = asked.foreseen(runGoes);
    expect(org.deletes).toEqual([]);
    expect(sweepEndWith(asked, runGoes)).toEqual({
      status: foreseen.status,
      // Refused by the org for the case that points at it, and stays.
      ...(stays.kept.length > 0
        ? { kept: [{ objectApiName: 'Asset', keptChanged: 0, refused: 1 }] }
        : {}),
    });

    const parts = sweepParts(org, tiedInput(), { ...NO_SPANS, includeChanged });
    await removeRunRecords(org, RUN, {
      ...options,
      sweep: (splitting) => parts.first(splitting),
      automationMade: parts.automationMade,
      afterRemoval: (splitting) => parts.afterRemoval(splitting),
    });

    expect(leaves(foreseen)).toEqual(leaves(parts.result()));
    expect(foreseen.status).toBe(parts.result().status);
    expect(leaves(foreseen).kept).toEqual(stays.kept);
    const late = foreseen.left?.find((kept) => kept.class === 'late');
    expect(late?.objects[0]?.count ?? 0).toBe(stays.late);
  });

  it('says it would delete nothing before it was asked, and once refused', async () => {
    const parts = sweepParts(tiedOrg(), tiedInput(), {
      ...NO_SPANS,
      approve: async () => 'Declined.',
    });
    expect(parts.foreseen(() => true)).toMatchObject({ status: 'cancelled', objects: [] });

    await parts.ask();

    expect(parts.foreseen(() => true)).toMatchObject({
      status: 'refused',
      refusal: 'Declined.',
      objects: [],
    });
  });
});

describe('the duplicate record sets the target’s rules made with what a sweep takes', () => {
  const MIXED = id('0GK', 1);
  const RUN_ONLY = id('0GK', 2);

  /**
   * The rules' reports as the run and its automation wrote: a set of the
   * asset the case's flow cloned and the run's contact, which neither the
   * sweep nor the removal named, and a set of the run's own records alone,
   * the removal's to take.
   */
  function withSets(org: TiedOrg): void {
    org.shape('DuplicateRecordSet', {
      children: [
        { childSObject: 'DuplicateRecordItem', field: 'DuplicateRecordSetId', cascadeDelete: true },
      ],
    });
    org.shape('DuplicateRecordItem', {
      references: { DuplicateRecordSetId: ['DuplicateRecordSet'] },
    });
    // Created by the org's Automated Process user within the second of the
    // save, restamped as the run's user as its records went in.
    org.add(
      'DuplicateRecordSet',
      rec(MIXED, 'DRS-000001', AUTOMATED_PROCESS, at(2), { by: RUN_USER }),
      rec(RUN_ONLY, 'DRS-000002', AUTOMATED_PROCESS, at(1), { by: RUN_USER }),
    );
    org.add(
      'DuplicateRecordItem',
      { Id: id('0GL', 1), DuplicateRecordSetId: MIXED, RecordId: id('02i', 1) },
      { Id: id('0GL', 2), DuplicateRecordSetId: MIXED, RecordId: CONTACT },
      { Id: id('0GL', 3), DuplicateRecordSetId: RUN_ONLY, RecordId: CONTACT },
      { Id: id('0GL', 4), DuplicateRecordSetId: RUN_ONLY, RecordId: CASE },
    );
  }

  it('takes a set its records and the run’s alone are reported in, lists it, and names its object for the automation read', async () => {
    const org = tiedOrg();
    withSets(org);
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    await parts.ask();
    expect(parts.listing?.found.find((f) => f.objectApiName === 'DuplicateRecordSet')).toEqual({
      objectApiName: 'DuplicateRecordSet',
      count: 1,
      names: [],
      classes: { made: 1, madeOver: 0, late: 0, untied: 0 },
    });
    // What the removal reads the target's automation on, plans its mute from
    // and asks about, before the first delete.
    expect(parts.takes).toContain('DuplicateRecordSet');

    await parts.first();
    await org.destroy('Case', [CASE]);
    await parts.afterRemoval();

    expect(deletedIds(org)).toContain(MIXED);
    // The run's own set is the removal's: the sweep leaves it.
    expect(deletedIds(org)).not.toContain(RUN_ONLY);
    expect(org.ids('DuplicateRecordSet')).toEqual([RUN_ONLY]);
    expect(
      parts.result().objects.find((o) => o.objectApiName === 'DuplicateRecordSet'),
    ).toMatchObject({ found: 1, deleted: 1 });
  });

  it('keeps a set that reports a record the sweep keeps: deleted, it would take that record’s report along', async () => {
    const org = tiedOrg();
    withSets(org);
    // A colleague edited the asset since the run: the sweep keeps it.
    const asset = org.row('Asset', id('02i', 1))!;
    asset.LastModifiedDate = LONG_AFTER;
    asset.LastModifiedById = COLLEAGUE;
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    await parts.first();
    await parts.afterRemoval();

    expect(deletedIds(org)).not.toContain(MIXED);
    expect(org.ids('DuplicateRecordItem')).toContain(id('0GL', 1));
    expect(
      parts.result().objects.find((o) => o.objectApiName === 'DuplicateRecordSet'),
    ).toMatchObject({ found: 1, deleted: 0, keptDependents: 1, heldBy: ['DuplicateRecordItem'] });
  });

  it('ends well when it kept only a set changed since, nobody’s record, and says it kept it', async () => {
    const org = tiedOrg();
    withSets(org);
    const set = org.row('DuplicateRecordSet', MIXED)!;
    set.LastModifiedDate = LONG_AFTER;
    set.LastModifiedById = COLLEAGUE;
    const parts = sweepParts(org, tiedInput(), NO_SPANS);

    await parts.first();
    await org.destroy('Case', [CASE]);
    await parts.afterRemoval();

    expect(org.ids('DuplicateRecordSet')).toContain(MIXED);
    expect(
      parts.result().objects.find((o) => o.objectApiName === 'DuplicateRecordSet'),
    ).toMatchObject({ found: 1, deleted: 0, keptChanged: 1 });
    expect(parts.result().status).toBe('success');
  });

  it('takes a set that reports one record neither the run’s nor found beside them: once they go, it reports that record alone', async () => {
    const org = tiedOrg();
    withSets(org);
    org.add('DuplicateRecordItem', {
      Id: id('0GL', 5),
      DuplicateRecordSetId: MIXED,
      RecordId: id('00T', 6),
    });

    const listing = await listSweep(org, tiedInput());

    expect(listing.found.find((f) => f.objectApiName === 'DuplicateRecordSet')).toMatchObject({
      count: 1,
    });
  });

  it('takes no set two items of which report records neither the run’s nor found, and reads none for a sweep that found nothing', async () => {
    const org = tiedOrg();
    withSets(org);
    org.add(
      'DuplicateRecordItem',
      { Id: id('0GL', 5), DuplicateRecordSetId: MIXED, RecordId: id('00T', 6) },
      { Id: id('0GL', 6), DuplicateRecordSetId: MIXED, RecordId: id('003', 91) },
    );
    const listing = await listSweep(org, tiedInput());
    expect(listing.found.map((f) => f.objectApiName)).not.toContain('DuplicateRecordSet');

    const empty = new TiedOrg();
    empty.shape('Account', {});
    empty.add('Account', recWith(ACCOUNT, 'Cloned account', RUN_USER, AT_CASE, {}));
    await listSweep(
      empty,
      tiedInput({}, { created: [{ objectApiName: 'Account', ids: [ACCOUNT] }] }),
    );
    expect(empty.queries.filter((q) => q.includes('FROM DuplicateRecordSet'))).toEqual([]);
  });
});
