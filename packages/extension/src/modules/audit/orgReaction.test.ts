import { describe, expect, it } from 'vitest';

import { sweepOrgOf } from '../../bridge/handlers/removalSweep.js';
import { newPrintKey, printsOf } from '../../core/common/rowPrints.js';
import { tiedTargetOrg, type TiedRow } from '../../test/tiedTargetOrg.js';
import type { SweepInput, SweepOrg } from '../forge/ForgeRunSweep.js';
import {
  ORG_REACTION_LOOK_BOUND,
  ORG_REACTION_MOST,
  auditOrgReactionOf,
  observeOrgReaction,
  orgReactionAuditWords,
  orgReactionHelp,
  orgReactionLines,
  orgReactionOverBudget,
} from './orgReaction.js';

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const RUN_USER = id('005', 1);
const COLLEAGUE = id('005', 2);
const ACCOUNT = id('001', 1);
const FIRST_WRITE = '2026-10-15T09:00:00.000Z';
const LAST_WRITE = '2026-10-15T09:00:10.000Z';
const DURING = '2026-10-15T09:00:05.000+0000';
/** Four seconds after the run's last write, on this machine's clock. */
const READ_AT = Date.parse('2026-10-15T09:00:14.000Z');
/** A value planted in the org that no output may hold. */
const CANARY = 'W67 leak canary Acme Holdings';

function row(recordId: string, by: string, created: string, more: object = {}): TiedRow {
  return {
    Id: recordId,
    Name: recordId,
    CreatedById: by,
    CreatedDate: created,
    LastModifiedDate: created,
    LastModifiedById: by,
    SystemModstamp: created,
    ...more,
  };
}

/**
 * The target after a seed of one account: the task its flow opened on the
 * account, a task the same user made tied to nothing, a contact made by hand
 * in the same seconds, a colleague's task, and the Apex jobs of that window.
 */
function orgAfterRun(children = 0) {
  const org = tiedTargetOrg(RUN_USER);
  const extra = Array.from({ length: children }, (_, n) => `Child${n}__c`);
  for (const child of extra) org.shape(child, {});
  org.shape('Account', {
    children: [
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
      { childSObject: 'Contact', field: 'AccountId' },
      ...extra.map((childSObject) => ({ childSObject, field: 'Account__c' })),
    ],
  });
  org.shape('Task', {
    fields: [
      'Id',
      'Subject',
      'CreatedById',
      'CreatedDate',
      'LastModifiedDate',
      'LastModifiedById',
      'SystemModstamp',
    ],
    references: { WhatId: ['Account'] },
  });
  org.shape('Contact', { references: { AccountId: ['Account'] } });
  org.shape('AsyncApexJob', {
    fields: [
      'Id',
      'JobType',
      'Status',
      'NumberOfErrors',
      'ExtendedStatus',
      'CreatedById',
      'CreatedDate',
    ],
  });
  org.shape('User', { fields: ['Id', 'UserType', 'CreatedById', 'CreatedDate'] });
  org.add('Account', row(ACCOUNT, RUN_USER, DURING));
  const task = (n: number, by: string, more: object) => ({
    ...row(id('00T', n), by, DURING, more),
    Subject: CANARY,
  });
  org.add(
    'Task',
    task(1, RUN_USER, { WhatId: ACCOUNT }),
    task(2, RUN_USER, {}),
    task(3, COLLEAGUE, { WhatId: ACCOUNT }),
  );
  org.add('Contact', row(id('003', 1), RUN_USER, DURING));
  const job = (n: number, JobType: string, Status: string, NumberOfErrors = 0, by = RUN_USER) => ({
    Id: id('707', n),
    JobType,
    Status,
    NumberOfErrors,
    ExtendedStatus: `First error: ${CANARY}`,
    CreatedById: by,
    CreatedDate: DURING,
  });
  org.add(
    'AsyncApexJob',
    job(1, 'Queueable', 'Failed', 1),
    job(2, 'Queueable', 'Queued'),
    job(3, 'BatchApexWorker', 'Completed'),
    job(4, 'Future', 'Completed', 0, COLLEAGUE),
  );
  return org;
}

/** What a sweep of that seed is told. */
function inputOf(overrides: Partial<SweepInput> = {}) {
  const input: SweepInput = {
    writtenBetween: { first: FIRST_WRITE, last: LAST_WRITE },
    created: [{ objectApiName: 'Account', ids: [ACCOUNT] }],
    remap: new Set([ACCOUNT.slice(0, 15)]),
    automation: { creates: ['Task'] },
    ties: {},
    ...overrides,
  };
  return async () => input;
}

/** The org as the command line hands it: its counts five a composite. */
function sweepOrg(org: ReturnType<typeof tiedTargetOrg>): SweepOrg {
  return sweepOrgOf(org.conn as never, 'orgReaction.test');
}

const options = { runUserId: RUN_USER, now: () => READ_AT };

describe('observeOrgReaction', () => {
  it('counts a task tied to the run as made, one tied to nothing as untied, and a contact made by hand as hand work', async () => {
    const org = orgAfterRun();

    const reaction = await observeOrgReaction(sweepOrg(org), inputOf(), options);

    expect(reaction.notObserved).toBeUndefined();
    expect(reaction.made).toEqual([{ objectApiName: 'Task', count: 1 }]);
    expect(reaction.untied).toEqual([{ objectApiName: 'Task', count: 1 }]);
    expect(reaction.handWork).toEqual([{ objectApiName: 'Contact', count: 1 }]);
    // Hand work is never counted as the run's.
    expect(reaction.made.some((count) => count.objectApiName === 'Contact')).toBe(false);
    expect(reaction.readAfterMs).toBe(4_000);
    // Of a run whose call of contacts broke, it may be the run's own.
    const broken = await observeOrgReaction(
      sweepOrg(org),
      inputOf({ unansweredRows: [{ objectApiName: 'Contact', rows: 3 }] }),
      options,
    );
    expect(broken.handWork).toEqual([{ objectApiName: 'Contact', count: 1, ofCalls: 1 }]);
    expect(orgReactionLines(broken)).toContain(
      '  hand work in the window, or what the run wrote in a call no answer came for, counted ' +
        "apart: Contact: 1 (at most 1 of them the run's own)",
    );
    expect(reaction.window).toEqual({ from: '2026-10-15T08:59:59Z', to: '2026-10-15T09:01:10Z' });
  });

  it('counts apart what the run may have written itself in a call no answer came for, and what is past that call as made', async () => {
    const org = orgAfterRun();
    const more = (n: number, at: string, by = RUN_USER) =>
      org.add('Task', { ...row(id('00T', n), by, at, { WhatId: ACCOUNT }), Subject: CANARY });
    const read = (rows: number, objectApiName = 'Task') =>
      observeOrgReaction(
        sweepOrg(org),
        inputOf({ unansweredRows: [{ objectApiName, rows }] }),
        options,
      );

    // One task hangs from the account, one from nothing: a call of five may
    // have written both. Said to be made by an automation, the events of a
    // lost call were, in an org where nothing fires on an event.
    const all = await read(5);
    expect(all.made).toEqual([]);
    expect(all.untied).toEqual([]);
    expect(all.ofCalls).toEqual([{ objectApiName: 'Task', count: 2 }]);
    const lines = orgReactionLines(all);
    expect(lines).toContain(
      "  nothing else made by the target's automation tied to the run's records",
    );
    expect(lines).toContain(
      '  what the run may have written itself, in a call no answer came for, counted apart: Task: 2',
    );
    expect(lines.join('\n')).not.toContain('tied to nothing of it');

    // Three more the automation made, one of them late: past the rows of the
    // call, what is tied to the run first.
    more(4, DURING);
    more(5, DURING);
    more(6, '2026-10-15T09:05:00.000+0000');
    const some = await read(2);
    expect(some.made).toEqual([{ objectApiName: 'Task', count: 1 }]);
    expect(some.late).toEqual([{ objectApiName: 'Task', count: 1 }]);
    expect(some.untied).toEqual([{ objectApiName: 'Task', count: 1 }]);
    expect(some.ofCalls).toEqual([{ objectApiName: 'Task', count: 2 }]);
    expect(orgReactionLines(some)).toContain(
      "  made by the target's automation, tied to the run's records: Task: 1",
    );
    expect(auditOrgReactionOf(some)).toMatchObject({
      made: [{ objectApiName: 'Task', count: 1 }],
      ofCalls: [{ objectApiName: 'Task', count: 2 }],
    });

    // A call of another object takes nothing off the tasks.
    const other = await read(5, 'Contact');
    expect(other.made).toEqual([{ objectApiName: 'Task', count: 3 }]);
    expect(other).not.toHaveProperty('ofCalls');
    expect(auditOrgReactionOf(other)).not.toHaveProperty('ofCalls');
  });

  it('counts as the run’s, never as made, those of a call known by the values it sent, and as many of the others as it carried more', async () => {
    const org = orgAfterRun();
    const contact = (n: number, Name: string) =>
      row(id('003', n), RUN_USER, DURING, { Name, AccountId: ACCOUNT });
    org.add('Contact', contact(2, 'Sent One'), contact(3, 'By a flow'), contact(4, 'By a flow'));
    const prints = printsOf(newPrintKey(), 'Contact', [{ Name: 'Sent One' }, { Name: 'Sent Two' }]);

    const reaction = await observeOrgReaction(
      sweepOrg(org),
      inputOf({
        calledObjects: ['Contact'],
        unansweredRows: [{ objectApiName: 'Contact', rows: 2 }],
        calls: [{ objectApiName: 'Contact', at: '2026-10-15T09:00:04.000Z', ahead: 0, prints }],
      }),
      options,
    );

    expect(reaction.made).toEqual([
      { objectApiName: 'Contact', count: 1 },
      { objectApiName: 'Task', count: 1 },
    ]);
    expect(reaction.ofCalls).toEqual([{ objectApiName: 'Contact', count: 2 }]);
  });

  it("counts the run user's Apex jobs by type and status, a batch's workers left out", async () => {
    const org = orgAfterRun();

    const reaction = await observeOrgReaction(sweepOrg(org), inputOf(), options);

    expect(reaction.jobs).toEqual([
      { jobType: 'Queueable', status: 'Failed', count: 1, errors: 1 },
      { jobType: 'Queueable', status: 'Queued', count: 1, errors: 0 },
    ]);
    const asked = org.queries.find((soql) => soql.includes('FROM AsyncApexJob')) ?? '';
    expect(asked).toBe(
      `SELECT JobType, Status, NumberOfErrors FROM AsyncApexJob WHERE CreatedById = '${RUN_USER}' ` +
        'AND CreatedDate >= 2026-10-15T08:59:59Z AND CreatedDate <= 2026-10-15T09:01:10Z ' +
        "AND JobType != 'BatchApexWorker' LIMIT 200",
    );
    // Sent first of the reads of the org, once the window is known.
    expect(org.queries[0]).toBe(asked);
  });

  it("never selects a job's status message, its class or a record's name", async () => {
    const org = orgAfterRun();

    await observeOrgReaction(sweepOrg(org), inputOf(), options);

    const jobsRead = org.queries.filter((soql) => soql.includes('AsyncApexJob'));
    expect(jobsRead).toHaveLength(1);
    expect(jobsRead[0]).not.toMatch(/ExtendedStatus|ApexClass|Name/);
  });

  it('lets no value of the org, and no record id, into its lines, its JSON or its audit part', async () => {
    const org = orgAfterRun();

    const reaction = await observeOrgReaction(sweepOrg(org), inputOf(), options);
    const said = [
      ...orgReactionLines(reaction, 'sandforge seed --remove run.json --sweep-list'),
      JSON.stringify(reaction),
      JSON.stringify(auditOrgReactionOf(reaction)),
      orgReactionAuditWords(auditOrgReactionOf(reaction)),
    ].join('\n');

    expect(said).not.toContain('canary');
    expect(said).not.toContain('Acme');
    expect(said).not.toMatch(/\b(?=[A-Za-z0-9]{0,17}\d)[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?\b/);
  });

  it('says what it found, the jobs still running and what counts them later', () => {
    const lines = orgReactionLines(
      {
        readAfterMs: 4_200,
        made: [
          { objectApiName: 'Task', count: 20 },
          { objectApiName: 'FeedItem', count: 3 },
        ],
        late: [],
        untied: [{ objectApiName: 'Task', count: 2 }],
        handWork: [{ objectApiName: 'Contact', count: 1 }],
        jobs: [
          { jobType: 'Queueable', status: 'Failed', count: 1, errors: 1 },
          { jobType: 'Queueable', status: 'Queued', count: 1, errors: 0 },
        ],
        looked: 50,
        notLooked: 112,
        unread: [],
        requests: 21,
      },
      'sandforge seed --remove run.json --target T --sweep-list',
    );

    expect(lines).toEqual([
      'after the run (about 4 s after its last write, as the user it wrote as):',
      "  made by the target's automation, tied to the run's records: Task: 20, FeedItem: 3",
      "  also created by that user in the run's window, tied to nothing of it: Task: 2",
      "  hand work in the window, never counted as the run's: Contact: 1",
      "  Apex jobs queued by that user in the run's window: Queueable: 2 (failed 1, still " +
        'queued or running 1); Setup > Apex Jobs names them',
      '  1 job(s) still queued or running: what it makes is not counted here; sandforge seed ' +
        '--remove run.json --target T --sweep-list counts it later',
      '  looked at 50 objects; 112 child objects not looked at (--sweep-list looks at up to 300)',
    ]);
  });

  it('says in one line that nothing happened when the automation made nothing and no job was queued', async () => {
    const org = tiedTargetOrg(RUN_USER);
    org.shape('Account', {});
    org.shape('AsyncApexJob', {
      fields: ['Id', 'JobType', 'Status', 'NumberOfErrors', 'CreatedById', 'CreatedDate'],
    });
    org.shape('User', { fields: ['Id', 'UserType', 'CreatedById', 'CreatedDate'] });
    org.add('Account', row(ACCOUNT, RUN_USER, DURING));

    const reaction = await observeOrgReaction(
      sweepOrg(org),
      inputOf({ automation: { creates: [] } }),
      options,
    );

    expect(orgReactionLines(reaction)).toEqual([
      "after the run: the target's automation made nothing tied to the run's records, and the " +
        "run's user queued no Apex job in its window (1 object looked at)",
    ]);
  });

  it('still says in one line that nothing happened when an object it looks at keeps no creator or creation date', async () => {
    // Live, with the flow and the trigger off, the read made nothing and no
    // job, and still printed its block: ContentDocumentLink, a side object
    // every sweep looks at, keeps neither, so no dated read ever covers it.
    const org = tiedTargetOrg(RUN_USER);
    org.shape('Account', {});
    org.shape('ContentDocumentLink', {
      fields: ['Id', 'LinkedEntityId', 'ContentDocumentId', 'SystemModstamp'],
    });
    org.shape('AsyncApexJob', {
      fields: ['Id', 'JobType', 'Status', 'NumberOfErrors', 'CreatedById', 'CreatedDate'],
    });
    org.shape('User', { fields: ['Id', 'UserType', 'CreatedById', 'CreatedDate'] });
    org.add('Account', row(ACCOUNT, RUN_USER, DURING));

    const reaction = await observeOrgReaction(
      sweepOrg(org),
      inputOf({ automation: { creates: [] } }),
      options,
    );

    expect(reaction.unread).toEqual([]);
    expect(reaction.undated).toEqual(['ContentDocumentLink']);
    expect(reaction.looked).toBe(1);
    expect(orgReactionLines(reaction)).toEqual([
      "after the run: the target's automation made nothing tied to the run's records, and the " +
        "run's user queued no Apex job in its window (1 object looked at; ContentDocumentLink " +
        'not looked at: it keeps no creator or creation date, and its records follow the ' +
        'records they belong to)',
    ]);
  });

  it('says once, apart from what it could not read, the objects no dated read covers', () => {
    const lines = orgReactionLines({
      readAfterMs: 2_000,
      made: [{ objectApiName: 'Task', count: 3 }],
      late: [],
      untied: [],
      handWork: [],
      jobs: [],
      looked: 62,
      notLooked: 0,
      unread: [{ objectApiName: 'Asset', reason: 'INSUFFICIENT_ACCESS' }],
      undated: ['ContentDocumentLink'],
      requests: 24,
    });

    expect(lines.filter((line) => line.includes('ContentDocumentLink'))).toEqual([
      '  ContentDocumentLink not looked at: it keeps no creator or creation date, and its ' +
        'records follow the records they belong to',
    ]);
    expect(lines).toContain('  could not look at 1 object(s): Asset');
  });

  it('names the child objects it left in its one line, when it left some', () => {
    expect(
      orgReactionLines({
        readAfterMs: 2_000,
        made: [],
        late: [],
        untied: [],
        handWork: [],
        jobs: [],
        looked: 70,
        notLooked: 12,
        unread: [],
        requests: 22,
      }),
    ).toEqual([
      "after the run: the target's automation made nothing tied to the run's records, and the " +
        "run's user queued no Apex job in its window (70 objects looked at; 12 child objects " +
        'not looked at: --sweep-list looks at up to 300)',
    ]);
  });

  it("counts no contact's direct relation, which the platform writes with it, as made by the target's automation", async () => {
    const CONTACT = id('003', 1);
    const org = tiedTargetOrg(RUN_USER);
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
    org.shape('AsyncApexJob', {
      fields: ['Id', 'JobType', 'Status', 'NumberOfErrors', 'CreatedById', 'CreatedDate'],
    });
    org.shape('User', { fields: ['Id', 'UserType', 'CreatedById', 'CreatedDate'] });
    org.add('Contact', row(CONTACT, RUN_USER, DURING, { AccountId: ACCOUNT }));
    org.add(
      'AccountContactRelation',
      row(id('07k', 1), RUN_USER, DURING, {
        IsDirect: true,
        AccountId: ACCOUNT,
        ContactId: CONTACT,
      }),
    );

    const reaction = await observeOrgReaction(
      sweepOrg(org),
      inputOf({
        created: [{ objectApiName: 'Contact', ids: [CONTACT] }],
        remap: new Set([CONTACT.slice(0, 15)]),
        automation: { creates: [] },
      }),
      options,
    );

    expect(reaction.made).toEqual([]);
    expect(reaction.unread).toEqual([]);
    expect(orgReactionLines(reaction)).toHaveLength(1);
  });

  it('keeps the jobs and says it cut when its budget of requests runs out', async () => {
    const org = orgAfterRun();

    const reaction = await observeOrgReaction(sweepOrg(org), inputOf(), { ...options, most: 3 });

    expect(reaction.cutAt).toBe(3);
    expect(reaction.notObserved).toBeUndefined();
    expect(reaction.jobs).toHaveLength(2);
    expect(reaction.requests).toBeLessThanOrEqual(3);
    // Its own refusals are no object it could not read.
    expect(reaction.unread).toEqual([]);
    expect(orgReactionLines(reaction).at(-1)).toBe(
      '  cut at its budget of 3 requests: what it had not read by then is not counted',
    );
    expect(auditOrgReactionOf(reaction).cut).toBe(true);
  });

  it('looks at no more objects than its bound, and counts those it left', async () => {
    const org = orgAfterRun(100);

    const reaction = await observeOrgReaction(sweepOrg(org), inputOf(), {
      ...options,
      most: 1_000,
    });

    // Measured live: a run of accounts reaches 63 objects, which 70 holds whole.
    expect(ORG_REACTION_LOOK_BOUND).toBe(70);
    expect(ORG_REACTION_MOST).toBe(30);
    expect(reaction.looked).toBe(ORG_REACTION_LOOK_BOUND);
    expect(reaction.notLooked).toBeGreaterThan(30);
    expect(org.queries.filter((soql) => soql.startsWith('SELECT COUNT()'))).toHaveLength(
      ORG_REACTION_LOOK_BOUND,
    );
  });

  it('sends nothing without a window or a user, and says why', async () => {
    const org = orgAfterRun();

    const undated = await observeOrgReaction(
      sweepOrg(org),
      inputOf({ writtenBetween: undefined }),
      options,
    );
    const anonymous = await observeOrgReaction(sweepOrg(org), inputOf(), {
      ...options,
      runUserId: undefined,
    });

    expect(undated).toMatchObject({ notObserved: 'noWindow', requests: 0 });
    expect(anonymous).toMatchObject({ notObserved: 'noUser', requests: 0 });
    expect(org.queries).toEqual([]);
    expect(orgReactionLines(undated)).toEqual([
      "after the run: not observed: the target did not date the run's writes",
    ]);
  });

  it('says it failed, and does not throw, when the org throws', async () => {
    const throwing = new Proxy(
      {},
      {
        get: () => () => Promise.reject(new Error(`INVALID_SESSION_ID for ${RUN_USER}`)),
      },
    ) as SweepOrg;

    const reaction = await observeOrgReaction(
      throwing,
      async (org) => {
        await org.queryDeleted('SELECT Id FROM Account');
        throw new Error('unreachable');
      },
      options,
    );

    expect(reaction.notObserved).toBe('failed');
    expect(reaction.reason).toContain('INVALID_SESSION_ID');
    expect(reaction.reason).not.toContain(RUN_USER);
  });

  it('stops before its next call on Ctrl-C, and says it was stopped', async () => {
    const org = orgAfterRun();
    const stop = new AbortController();
    const base = sweepOrg(org);
    const stopping: SweepOrg = Object.assign(Object.create(base) as SweepOrg, {
      query: async (soql: string) => {
        stop.abort();
        return base.query(soql);
      },
    });

    const reaction = await observeOrgReaction(stopping, inputOf(), {
      ...options,
      signal: stop.signal,
    });

    expect(reaction).toMatchObject({ notObserved: 'stopped', made: [], jobs: [] });
    expect(org.queries.filter((soql) => soql.startsWith('SELECT COUNT()'))).toEqual([]);
  });

  it('writes nothing through the org it reads', async () => {
    const org = orgAfterRun();
    let wrote = false;
    const base = sweepOrg(org);
    const watched: SweepOrg = Object.assign(Object.create(base) as SweepOrg, {
      destroy: async () => {
        wrote = true;
        return [];
      },
      update: async () => {
        wrote = true;
        return [];
      },
    });

    await observeOrgReaction(watched, inputOf(), options);

    expect(wrote).toBe(false);
    expect(org.deletes).toEqual([]);
  });
});

describe('orgReactionOverBudget', () => {
  it('says the run went without the read, and what the org has left', () => {
    const skipped = orgReactionOverBudget(12);

    expect(skipped).toMatchObject({ notObserved: 'apiBudget', requests: 0 });
    expect(orgReactionLines(skipped)).toEqual([
      `after the run: not observed: its ${ORG_REACTION_MOST} requests would have taken the run ` +
        'past what the org has left today: the org has 12 requests left today',
    ]);
  });
});

describe('orgReactionAuditWords', () => {
  it('says what the entry keeps of the read, or that it was not observed', () => {
    expect(
      orgReactionAuditWords({
        made: [{ objectApiName: 'Task', count: 20 }],
        late: [],
        untied: [],
        jobs: [{ jobType: 'Queueable', status: 'Failed', count: 1, errors: 1 }],
        looked: 50,
        notLooked: 0,
      }),
    ).toBe(' · after: Task: 20 made by automation, 1 Apex job(s) (1 failed)');
    expect(
      orgReactionAuditWords({
        made: [],
        late: [],
        untied: [],
        ofCalls: [{ objectApiName: 'Event', count: 5 }],
        jobs: [],
        looked: 50,
        notLooked: 0,
      }),
    ).toBe(
      ' · after: nothing made by automation, Event: 5 perhaps written by the run in an ' +
        'unanswered call',
    );
    expect(
      orgReactionAuditWords({
        made: [],
        late: [],
        untied: [],
        jobs: [],
        looked: 0,
        notLooked: 0,
        notObserved: 'apiBudget',
      }),
    ).toBe(' · after: not observed');
    expect(orgReactionAuditWords(undefined)).toBe('');
  });
});

describe('orgReactionHelp', () => {
  it('says the read, its bounds and that it never refuses a run, in lines a terminal holds', () => {
    const help = orgReactionHelp();

    expect(help).toContain(`up to ${ORG_REACTION_LOOK_BOUND} objects and`);
    expect(help).toContain(`${ORG_REACTION_MOST} requests`);
    expect(help).toContain('skipped, never refused');
    expect(help.split('\n').filter((line) => line.length > 80)).toEqual([]);
  });
});
