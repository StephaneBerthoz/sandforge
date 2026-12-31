import { runNotRead } from '../../modules/forge/runsNotRead.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AuditAction, AuditOutcome, ForgeSweepResult } from '@sandforge/shared';

import { removalOrg } from '../../modules/forge/ForgeRunRemoval.js';
import {
  noteRunsAs,
  noteStorageBegun,
  noteStorageSaid,
  noteStorageWritten,
} from '../../modules/forge/storageWritten.js';
import { OTHER_RUN_LEEWAY_MS } from '../../modules/forge/runsBesideCalls.js';
import { LATE_WITHIN_MS } from '../../modules/forge/sweepTies.js';
import type { SweepInput } from '../../modules/forge/ForgeRunSweep.js';
import type { SyncRunKept } from '../../modules/sync/SyncRunCreations.js';
import { LOADS_OF_A_SAS } from '../../modules/frozendataset/otherSasLoads.js';
import { tiedTargetOrg, type TiedRow } from '../../test/tiedTargetOrg.js';
import {
  auditedRunsOf,
  inSweepWindow,
  keptRunOf,
  keptRunsOn,
  keptRunTies,
  notedRunsOn,
  otherRunsInSweep,
  removalBeganOf,
  removalSweepOf,
  sweepOrgOf,
  sweepRefusalCode,
  withoutPlatformCopies,
  withSweepFinds,
  writtenWithCalls,
  type RemovalSweepRequest,
} from './removalSweep.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const USER = id('005', 1);
const CONTACT = id('003', 1);
const TASK = id('00T', 1);
const FIRST_WRITE = '2026-10-15T09:00:00.000Z';
const LAST_WRITE = '2026-10-15T09:05:00.000Z';
const DURING = '2026-10-15T09:04:58.000+0000';

const rec = (recordId: string, by: string, created: string, lookups = {}): TiedRow => ({
  Id: recordId,
  Name: recordId,
  CreatedById: by,
  CreatedDate: created,
  LastModifiedDate: created,
  LastModifiedById: by,
  SystemModstamp: created,
  ...lookups,
});

/** The target after a run that created a contact, and the task its flow opened on it. */
function orgAfterRun() {
  const org = tiedTargetOrg(USER);
  org.shape('Contact', { children: [{ childSObject: 'Task', field: 'WhoId' }] });
  org.shape('Task', { references: { WhoId: ['Contact'] } });
  org.add('Contact', rec(CONTACT, USER, DURING));
  org.add('Task', rec(TASK, USER, DURING, { WhoId: CONTACT }));
  return org;
}

const INPUT: SweepInput = {
  writtenBetween: { first: FIRST_WRITE, last: LAST_WRITE },
  created: [{ objectApiName: 'Contact', ids: [CONTACT] }],
  remap: new Set([CONTACT.slice(0, 15)]),
  automation: { creates: [] },
  runUserId: USER,
  ties: {},
};

function requestOf(
  org: ReturnType<typeof orgAfterRun>,
  overrides: Partial<RemovalSweepRequest> = {},
): RemovalSweepRequest & {
  recorded: Array<[ForgeSweepResult, string | undefined]>;
  kept: Array<ReadonlySet<string>>;
  saidGone: Array<ReadonlySet<string>>;
} {
  const recorded: Array<[ForgeSweepResult, string | undefined]> = [];
  const kept: Array<ReadonlySet<string>> = [];
  const saidGone: Array<ReadonlySet<string>> = [];
  return {
    input: async () => INPUT,
    org: sweepOrgOf(org.conn as never, 'test'),
    options: { includeChanged: false, removalSpans: [] },
    guard: {
      check: () => ({
        allowed: true,
        requiresConfirmation: false,
        warnings: [],
        impactSummary: '',
      }),
      confirmIfNeeded: async () => true,
    } as never,
    guardOf: { orgId: 'org-1', orgTier: 'development', operation: 'delete', module: 'forge' },
    onGuardDecision: (result, guard) => {
      recorded.push([result, guard]);
    },
    keepMade: async (made, _late, gone) => {
      kept.push(made);
      saidGone.push(gone);
    },
    ...overrides,
    recorded,
    kept,
    saidGone,
  };
}

describe('removalSweepOf', () => {
  it('deletes through its parts, then records once what it did and keeps what it found made', async () => {
    const org = orgAfterRun();
    const request = requestOf(org);
    const sweep = await removalSweepOf(request);

    expect(await sweep.first()).toBe(true);
    expect(org.ids('Task')).toEqual([]);
    expect([...sweep.automationMade]).toEqual([TASK]);
    await sweep.afterRemoval();

    const result = await sweep.settle();
    await sweep.settle();

    expect(result.status).toBe('success');
    expect(request.recorded).toHaveLength(1);
    expect(request.recorded[0][1]).toBe('allowed');
    expect(request.kept).toHaveLength(1);
    expect([...request.kept[0]]).toEqual([TASK]);
    // Deleted, said gone: what keeps it for the next sweep is told to drop it.
    expect([...request.saidGone[0]]).toEqual([TASK]);
  });

  it('takes a task its automation opened that the org archived since', async () => {
    const org = orgAfterRun();
    const [task] = org.rows.get('Task') ?? [];
    task.IsArchived = true;
    const sweep = await removalSweepOf(requestOf(org));

    expect(await sweep.first()).toBe(true);

    expect(org.ids('Task')).toEqual([]);
    expect([...sweep.automationMade]).toEqual([TASK]);
  });

  it('says what it did so far without recording it, and keeps what it found made though Production Guard refused it', async () => {
    const org = orgAfterRun();
    const request = requestOf(org, {
      guard: {
        check: () => ({
          allowed: false,
          requiresConfirmation: false,
          warnings: [],
          impactSummary: '',
          blockedReason: 'no deletes here',
        }),
        confirmIfNeeded: async () => false,
      } as never,
    });
    const sweep = await removalSweepOf(request);

    await sweep.ask();
    expect(sweep.result()).toMatchObject({ status: 'refused' });
    expect(request.recorded).toEqual([]);

    await sweep.settle();
    expect(org.ids('Task')).toEqual([TASK]);
    expect(request.recorded).toHaveLength(1);
    expect([...request.kept[0]]).toEqual([TASK]);
  });

  it('says the objects it deletes records of once it has read, and none of a sweep refused', async () => {
    const org = orgAfterRun();
    const sweep = await removalSweepOf(requestOf(org));

    expect(sweep.takes).toEqual([]);
    await sweep.ask();
    expect(sweep.takes).toEqual(['Task']);

    const declined = await removalSweepOf(
      requestOf(orgAfterRun(), {
        guard: {
          check: () => ({
            allowed: true,
            requiresConfirmation: true,
            warnings: [],
            impactSummary: '',
          }),
          confirmIfNeeded: async () => false,
        } as never,
      }),
    );
    await declined.ask();
    expect(declined.takes).toEqual([]);

    const unread = await removalSweepOf(
      requestOf(orgAfterRun(), { input: async () => ({ refused: 'The journal is gone.' }) }),
    );
    await unread.ask();
    expect(unread.takes).toEqual([]);
  });

  it('reads and asks at `ask`, deleting nothing, and its first part deletes without asking again', async () => {
    const org = orgAfterRun();
    const confirmIfNeeded = vi.fn(async () => true);
    const request = requestOf(org, {
      guard: {
        check: () => ({
          allowed: true,
          requiresConfirmation: true,
          warnings: [],
          impactSummary: '',
        }),
        confirmIfNeeded,
      } as never,
    });
    const sweep = await removalSweepOf(request);

    await sweep.ask();

    expect(confirmIfNeeded).toHaveBeenCalledTimes(1);
    expect(org.ids('Task')).toEqual([TASK]);

    expect(await sweep.first()).toBe(true);
    expect(confirmIfNeeded).toHaveBeenCalledTimes(1);
    expect(org.ids('Task')).toEqual([]);
  });

  it('records a sweep that threw at `ask` as failed, and deletes nothing after', async () => {
    const org = orgAfterRun();
    const sweep = await removalSweepOf(
      requestOf(org, {
        guard: {
          check: () => ({
            allowed: true,
            requiresConfirmation: true,
            warnings: [],
            impactSummary: '',
          }),
          confirmIfNeeded: () => Promise.reject(new Error('the window went away')),
        } as never,
      }),
    );

    await sweep.ask();

    expect(await sweep.first()).toBe(false);
    expect(org.ids('Task')).toEqual([TASK]);
    expect(await sweep.settle()).toMatchObject({
      status: 'failure',
      refusal: 'the window went away',
    });
  });

  it('deletes nothing, and says why, for a run whose input was refused', async () => {
    const org = orgAfterRun();
    const request = requestOf(org, {
      input: async () => ({ refused: 'The journal is gone.', reason: { code: 'idsGone' } }),
    });
    const sweep = await removalSweepOf(request);

    expect(await sweep.first()).toBe(false);
    expect(await sweep.afterRemoval()).toBe(false);

    expect(await sweep.settle()).toMatchObject({
      status: 'refused',
      refusal: 'The journal is gone.',
      refusalReasons: [{ code: 'idsGone' }],
    });
    expect(org.deletes).toEqual([]);
    expect(request.kept).toEqual([]);
  });

  it('ends in failure, and the removal goes on, when reading what it is told throws', async () => {
    const org = orgAfterRun();
    const sweep = await removalSweepOf(
      requestOf(org, {
        input: async () => {
          throw new Error('the org did not answer');
        },
      }),
    );

    expect(await sweep.first()).toBe(false);
    expect(await sweep.settle()).toMatchObject({
      status: 'failure',
      refusal: 'the org did not answer',
    });
  });

  it('ends in failure, and the removal goes on, when one of its parts throws', async () => {
    const org = orgAfterRun();
    const request = requestOf(org, {
      guard: {
        check: () => {
          throw new Error('the guard broke');
        },
        confirmIfNeeded: async () => true,
      } as never,
    });
    const sweep = await removalSweepOf(request);

    expect(await sweep.first()).toBe(false);
    expect(await sweep.afterRemoval()).toBe(false);

    expect(await sweep.settle()).toMatchObject({ status: 'failure', refusal: 'the guard broke' });
    expect(org.deletes).toEqual([]);
    expect(request.recorded).toHaveLength(1);
  });

  it('stops at Production Guard’s refusal, deleting nothing, and records the decision', async () => {
    const org = orgAfterRun();
    const request = requestOf(org, {
      guard: {
        check: () => ({
          allowed: false,
          requiresConfirmation: false,
          blockedReason: 'a production org',
          warnings: [],
          impactSummary: '',
        }),
        confirmIfNeeded: async () => false,
      } as never,
    });
    const sweep = await removalSweepOf(request);

    await sweep.first();
    const result = await sweep.settle();

    expect(result).toMatchObject({
      status: 'refused',
      refusal: 'Operation blocked by Production Guard: a production org',
      refusalReasons: [{ code: 'guardBlocked', said: 'a production org' }],
    });
    expect(org.deletes).toEqual([]);
    expect(request.recorded[0][1]).toBe('refused');
    expect(sweepRefusalCode(request.recorded[0][1] as never)).toBe('GUARD_BLOCKED');
    expect(sweepRefusalCode(undefined)).toBe('SWEEP_REFUSED');
  });
});

describe('sweepOrgOf', () => {
  it('sends the counts of a sweep to a composite, and the rest of its calls as a removal does', async () => {
    const org = orgAfterRun();
    const swept = sweepOrgOf(org.conn as never, 'test');

    await expect(
      swept.counts?.(["SELECT COUNT() FROM Task WHERE WhoId IN ('" + CONTACT + "')"]),
    ).resolves.toEqual([1]);
    expect(org.composites).toEqual([1]);
    expect(Object.keys(swept)).toEqual(
      expect.arrayContaining(Object.keys(removalOrg(org.conn as never, 'test'))),
    );
  });
});

describe('withoutPlatformCopies', () => {
  const OPPORTUNITY = id('006', 1);
  const QUOTE = id('0Q0', 1);
  const LINE_ITEM = id('00k', 1);
  const RUN_LINE = id('0QL', 1);
  const COPY = id('0QL', 2);
  const COLLEAGUES_LINE = id('0QL', 3);

  /** The target after a run that synced its quote: the platform copied its line item onto it. */
  function syncedOrg() {
    const org = tiedTargetOrg(USER);
    org.shape('Opportunity', { references: { SyncedQuoteId: ['Quote'] } });
    org.shape('Quote', { references: { OpportunityId: ['Opportunity'] } });
    org.shape('OpportunityLineItem', { references: { OpportunityId: ['Opportunity'] } });
    org.shape('QuoteLineItem', {
      references: { QuoteId: ['Quote'], OpportunityLineItemId: ['OpportunityLineItem'] },
    });
    org.add('Opportunity', rec(OPPORTUNITY, USER, DURING, { SyncedQuoteId: QUOTE }));
    org.add('Quote', rec(QUOTE, USER, DURING, { OpportunityId: OPPORTUNITY }));
    org.add('OpportunityLineItem', rec(LINE_ITEM, USER, DURING, { OpportunityId: OPPORTUNITY }));
    const line = { QuoteId: QUOTE, OpportunityLineItemId: LINE_ITEM };
    org.add(
      'QuoteLineItem',
      rec(RUN_LINE, USER, DURING, line),
      rec(COPY, USER, DURING, line),
      rec(COLLEAGUES_LINE, id('005', 2), DURING, line),
    );
    return org;
  }

  const synced: SweepInput = {
    ...INPUT,
    created: [
      { objectApiName: 'Opportunity', ids: [OPPORTUNITY] },
      { objectApiName: 'Quote', ids: [QUOTE] },
      { objectApiName: 'OpportunityLineItem', ids: [LINE_ITEM] },
      { objectApiName: 'QuoteLineItem', ids: [RUN_LINE] },
    ],
    remap: new Set([OPPORTUNITY, QUOTE, LINE_ITEM, RUN_LINE].map((key) => key.slice(0, 15))),
  };

  it('leaves the platform’s copies to the removal, and a colleague’s line to the sweep’s rules', async () => {
    const org = syncedOrg();

    const told = await withoutPlatformCopies(synced, removalOrg(org.conn as never, 'test'));

    expect(told.remap.has(COPY.slice(0, 15))).toBe(true);
    expect(told.remap.has(RUN_LINE.slice(0, 15))).toBe(true);
    expect(told.remap.has(COLLEAGUES_LINE.slice(0, 15))).toBe(false);
  });

  it('reads nothing for a run that synced no quote of its own, or the target did not date', async () => {
    const org = syncedOrg();

    expect(await withoutPlatformCopies(INPUT, removalOrg(org.conn as never, 'test'))).toBe(INPUT);
    const undated = { ...synced, writtenBetween: undefined };
    expect(await withoutPlatformCopies(undated, removalOrg(org.conn as never, 'test'))).toBe(
      undated,
    );
    expect(org.queries).toEqual([]);
  });
});

describe('otherRunsInSweep', () => {
  const written = { first: FIRST_WRITE, last: LAST_WRITE };
  const first = Date.parse(FIRST_WRITE);
  const last = Date.parse(LAST_WRITE);

  it('names the runs that wrote while the run did, or in the span after it read for what came late', () => {
    const during = { ids: ['a'], from: first + 1_000, to: first + 2_000 };
    const late = { ids: ['b'], from: last + LATE_WITHIN_MS - 1_000, to: last + LATE_WITHIN_MS };

    expect(otherRunsInSweep(written, [during, late])).toEqual([{ ids: ['a'] }, { ids: ['b'] }]);
  });

  it('leaves out the runs that wrote well before or after, and leaves room for this machine’s clock', () => {
    const before = { ids: ['a'], from: first - 3_600_000, to: first - 3_500_000 };
    const after = {
      ids: ['b'],
      from: last + LATE_WITHIN_MS + OTHER_RUN_LEEWAY_MS + 1_000,
      to: last + LATE_WITHIN_MS + OTHER_RUN_LEEWAY_MS + 2_000,
    };
    const close = { ids: ['c'], from: first - 30_000, to: first - 20_000 };

    expect(otherRunsInSweep(written, [before, after, close])).toEqual([{ ids: ['c'] }]);
  });

  it('counts no run with no record or no date, and none of a run the target did not date', () => {
    const empty = { ids: [], from: first, to: last };
    const undated = { ids: ['a'], from: Number.NaN, to: Number.NaN };

    expect(otherRunsInSweep(written, [empty, undated])).toEqual([]);
    expect(otherRunsInSweep(undefined, [{ ids: ['a'], from: first, to: last }])).toEqual([]);
  });

  it('counts a run that cannot be read beside a call no answer came for alone, as one outside the window', () => {
    const unread = { ...runNotRead(), notRead: '/runs/unread.ndjson' };

    expect(otherRunsInSweep(written, [unread])).toEqual([]);
    expect(otherRunsInSweep(written, [unread], [{ from: last, to: last + 600_000 }])).toEqual([
      expect.objectContaining({
        ids: [],
        idsUntold: true,
        outsideWindow: true,
        notRead: '/runs/unread.ndjson',
      }),
    ]);
  });
});

describe('removalBeganOf', () => {
  it('gives the earliest removal that wrote, past a date that does not read', () => {
    expect(
      removalBeganOf([
        { first: '2026-10-16T10:00:00.000Z' },
        { first: 'not a date' },
        { first: '2026-10-15T10:00:00.000Z' },
      ]),
    ).toBe('2026-10-15T10:00:00.000Z');
    expect(removalBeganOf([])).toBeUndefined();
    expect(removalBeganOf(undefined)).toBeUndefined();
  });
});

describe('keptRunOf', () => {
  const kept = (over: Partial<SyncRunKept>): SyncRunKept =>
    ({ runId: 'r', startedAt: FIRST_WRITE, created: [], ...over }) as SyncRunKept;

  it('names what a run created and wrote over, from its first write to its last', () => {
    expect(
      keptRunOf(
        kept({
          firstWrittenAt: FIRST_WRITE,
          lastWriteAt: LAST_WRITE,
          created: [{ objectApiName: 'Contact', ids: ['a'] }],
          overwritten: [{ objectApiName: 'Account', ids: ['b'] }] as SyncRunKept['overwritten'],
        }),
      ),
    ).toEqual({
      ids: ['a', 'b'],
      wroteOver: ['b'],
      from: Date.parse(FIRST_WRITE),
      to: Date.parse(LAST_WRITE),
    });
  });

  it('names not all of what a run wrote whose file holds a line that does not read', () => {
    expect(
      keptRunOf(kept({ created: [{ objectApiName: 'Contact', ids: ['a'] }], linesUnread: true })),
    ).toMatchObject({ ids: ['a'], idsUntold: true, action: 'sync_execute' });
  });

  it('falls back on when the run began and ended, and on its start for a run that never ended', () => {
    expect(keptRunOf(kept({ end: { at: LAST_WRITE, status: 'success' } }))).toMatchObject({
      from: Date.parse(FIRST_WRITE),
      to: Date.parse(LAST_WRITE),
    });
    expect(keptRunOf(kept({}))).toMatchObject({
      from: Date.parse(FIRST_WRITE),
      to: Date.parse(FIRST_WRITE),
    });
  });
});

describe('the runs of this machine on an org', () => {
  /** Who had last modified what a sweep found, as it counted it. */
  const COUNTED = [
    { objectApiName: 'Task', records: 5, by: [{ userId: id('005', 9), records: 5, soon: 5 }] },
  ];
  const WRITTEN = { first: FIRST_WRITE, last: LAST_WRITE };
  const during = Date.parse(FIRST_WRITE) + 60_000;
  const kept = (runId: string, overrides: Partial<SyncRunKept> = {}): SyncRunKept => ({
    runId,
    configId: 'c',
    configName: 'c',
    sourceOrgId: 'source',
    targetOrgId: 'org-1',
    startedAt: FIRST_WRITE,
    created: [{ objectApiName: 'Contact', ids: [CONTACT] }],
    ...overrides,
  });

  it('counts a run with no record named when it says none could be, by when it wrote', () => {
    const unnamed = { ids: [], idsUntold: true as const, from: during, to: during };

    expect(otherRunsInSweep(WRITTEN, [unnamed])).toEqual([unnamed]);
    expect(otherRunsInSweep(WRITTEN, [{ ids: [], from: during, to: during }])).toEqual([]);
    const later = Date.parse(LAST_WRITE) + LATE_WITHIN_MS + OTHER_RUN_LEEWAY_MS + 1;
    expect(otherRunsInSweep(WRITTEN, [{ ...unnamed, from: later, to: later }])).toEqual([]);
  });

  it('counts a run killed in its first call, which names no record, with when the org may have run it', () => {
    const at = new Date(during).toISOString();
    const call = { objectApiName: 'Contact', rows: 30, at };
    const killed = kept('run-2', {
      created: [],
      firstWrittenAt: at,
      lastWriteAt: at,
      inFlight: call,
    });
    const unanswered = [{ objectApiName: 'Contact', from: during, to: during + 10 * 60_000 }];

    expect(otherRunsInSweep(WRITTEN, [keptRunOf(killed)])).toEqual([
      { ids: [], action: 'sync_execute', from: during, to: during, unanswered },
    ]);
    // One that names its records beside such a call says both.
    const partly = keptRunOf({ ...killed, created: [{ objectApiName: 'Task', ids: [TASK] }] });
    expect(otherRunsInSweep(WRITTEN, [partly])[0]).toMatchObject({ ids: [TASK], unanswered });
  });

  it('counts one that wrote in the time of a call of the run alone, as one outside its window', () => {
    const later = Date.parse(LAST_WRITE) + LATE_WITHIN_MS + 5 * 60_000;
    const run = { ids: [], idsUntold: true as const, from: later, to: later + 1_000 };
    const call = { from: later - 60_000, to: later + 9 * 60_000 };

    expect(otherRunsInSweep(WRITTEN, [run])).toEqual([]);
    expect(otherRunsInSweep(WRITTEN, [run], [call])).toEqual([{ ...run, outsideWindow: true }]);
    expect(writtenWithCalls(WRITTEN, [call])).toEqual({
      first: FIRST_WRITE,
      last: new Date(call.to).toISOString(),
    });
    expect(writtenWithCalls(WRITTEN, [])).toEqual({
      first: FIRST_WRITE,
      last: new Date(LAST_WRITE).toISOString(),
    });
    expect(writtenWithCalls(undefined, [call])).toBeUndefined();
  });

  it('tells nothing of a window that was not dated', () => {
    expect(inSweepWindow(undefined, { from: during, to: during })).toBe(false);
    expect(inSweepWindow(WRITTEN, { from: Number.NaN, to: during })).toBe(false);
    expect(inSweepWindow(WRITTEN, { from: during, to: during })).toBe(true);
  });

  it('reads from the audit trail the runs no file names, dated by their end, none stopped before it wrote', () => {
    const entry = (action: AuditAction, outcome: AuditOutcome = 'success') => ({
      action,
      outcome,
      timestamp: new Date(during).toISOString(),
      details: {},
    });

    const runs = auditedRunsOf([
      entry('autopilot_execute'),
      entry('frozen_load', 'partial'),
      entry('checkpoint_replay'),
      entry('checkpoint_rewind', 'stopped'),
      // Kept in their own files, or reading nothing.
      entry('sync_execute'),
      entry('seed_execute'),
      entry('forge_execute'),
      entry('compare_execute'),
    ]);

    const untold = { ids: [], idsUntold: true, from: during, to: during };
    expect(runs).toEqual([
      { ...untold, action: 'autopilot_execute' },
      // Its last call may have been out as it ended: the org goes on with it.
      { ...untold, action: 'frozen_load', lastCallUntold: true },
      { ...untold, action: 'checkpoint_replay' },
    ]);
    // The loads of a sas, a replay's among them, are told by the sas they wrote to.
    const loads = [entry('frozen_load'), entry('checkpoint_replay')];
    expect(auditedRunsOf(loads, LOADS_OF_A_SAS)).toEqual([]);
  });

  it('names what a run that ended well says it wrote to, and nothing of one that did not, or that names none', () => {
    const entry = (outcome: AuditOutcome, ...names: string[]) => ({
      action: 'checkpoint_rewind' as const,
      outcome,
      timestamp: new Date(during).toISOString(),
      details: {},
      objects: names.map((objectApiName) => ({
        objectApiName,
        created: 1,
        updated: 0,
        deleted: 0,
        failed: 0,
      })),
    });

    const runs = auditedRunsOf([
      entry('success', 'EmailMessage', 'Task'),
      entry('partial', 'Case'),
      entry('success'),
    ]);

    expect(runs.map((run) => run.objects)).toEqual([
      ['EmailMessage', 'Task'],
      undefined,
      undefined,
    ]);
    expect(otherRunsInSweep(WRITTEN, runs)[0]).toMatchObject({ objects: ['EmailMessage', 'Task'] });
  });

  it('counts a Frozen load that began in reach of the sweep, however long after it ended', () => {
    const ended = Date.parse(LAST_WRITE) + 40 * 60_000;
    const load = (began: number) =>
      auditedRunsOf([
        {
          action: 'frozen_load',
          outcome: 'success',
          timestamp: new Date(ended).toISOString(),
          details: { startedAt: new Date(began).toISOString() },
        },
      ]);

    expect(load(Date.parse(LAST_WRITE) + 5 * 60_000)).toEqual([
      {
        ids: [],
        idsUntold: true,
        action: 'frozen_load',
        from: Date.parse(LAST_WRITE) + 5 * 60_000,
        to: ended,
      },
    ]);
    expect(otherRunsInSweep(WRITTEN, load(Date.parse(LAST_WRITE) + 5 * 60_000))).toHaveLength(1);
    expect(otherRunsInSweep(WRITTEN, load(Date.parse(LAST_WRITE) + 20 * 60_000))).toEqual([]);
    // A start the clock was set back past, or none, leaves the end.
    expect(load(ended + 60_000)[0]?.from).toBe(ended);
  });

  it('says of a masking, and of the erasure of a person, that it created nothing', () => {
    const entry = (action: AuditAction) => ({
      action,
      outcome: 'success' as const,
      timestamp: new Date(during).toISOString(),
      details: {},
    });
    const runs = auditedRunsOf([entry('anonymize_execute'), entry('subject_erase')]);

    expect(runs.map((run) => run.createsNone)).toEqual([true, true]);
    expect(otherRunsInSweep(WRITTEN, runs)).toMatchObject([
      { ids: [], idsUntold: true, createsNone: true, action: 'anonymize_execute' },
      { ids: [], idsUntold: true, createsNone: true, action: 'subject_erase' },
    ]);
    // One that puts records back creates some.
    expect(auditedRunsOf([entry('checkpoint_rewind')])[0]?.createsNone).toBeUndefined();
  });

  it('names what a run of the other side noted as it ended well, whose last call was answered', () => {
    const org = '00D000000000003AAA';
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-noted-well-'));
    const at = (minutes: number) => ({ dir, now: new Date(during + minutes * 60_000) });
    noteRunsAs('extension');
    try {
      for (const run of ['well', 'untold']) {
        noteStorageBegun(org, run, 0, { ...at(0), action: 'checkpoint_rewind' });
        const whole = run === 'well';
        noteStorageWritten(org, { Task: 1 }, { ...at(1), run, over: ['Case'], whole });
      }
      noteRunsAs('terminal');

      expect(notedRunsOn(org, {}, { ...at(2), alive: () => false })).toMatchObject([
        { ids: [], idsUntold: true, objects: ['Task', 'Case'] },
        { ids: [], idsUntold: true, lastCallUntold: true },
      ]);
      const [well, untold] = notedRunsOn(org, {}, { ...at(2), alive: () => false });
      expect(well).not.toHaveProperty('lastCallUntold');
      expect(untold).not.toHaveProperty('objects');
    } finally {
      noteRunsAs('terminal');
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('one killed on this machine', () => {
    const ORG = '00D000000000001AAA';
    /** A restore killed as it wrote, at 13:21, then a load of nine seconds alone in the org. */
    const LOADED = { first: '2026-12-29T13:55:57.000Z', last: '2026-12-29T13:56:06.000Z' };
    const day = (time: string): Date => new Date(`2026-12-29T${time}.000Z`);
    /** What the sweep of the load's removal is told of, `looked` noting what a run does before it writes. */
    const beside = (looked: (options: { dir: string; alive: () => boolean }) => void) => {
      const dir = mkdtempSync(join(tmpdir(), 'sandforge-killed-beside-'));
      const options = { dir, alive: () => false };
      try {
        const restore = { action: 'backup_restore', now: day('13:21:04') };
        noteStorageBegun(ORG, 'run-r', 0, { ...options, ...restore });
        looked(options);
        const noted = notedRunsOn(ORG, { itself: 'run-l' }, { ...options, now: day('13:58:03') });
        return otherRunsInSweep(LOADED, noted);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it('is no run of the window of one that began once it was gone', () => {
      expect(
        beside((options) => {
          const load = { action: 'frozen_load', now: day('13:55:55') };
          noteStorageBegun(ORG, 'run-l', 0, { ...options, ...load });
          noteStorageWritten(ORG, {}, { ...options, now: day('13:56:07'), run: 'run-l' });
        }),
      ).toEqual([]);
    });

    it('is one of a window it may have written in, named with up to when it counts', () => {
      const unended = {
        action: 'backup_restore',
        begunAt: day('13:21:04').toISOString(),
        stopped: true,
      };
      // First seen gone as the removal looks.
      const untold = { ids: [], idsUntold: true, action: 'backup_restore' };
      const from = day('13:21:04').getTime();
      expect(beside(() => undefined)).toEqual([
        {
          ...untold,
          from,
          to: day('13:56:03').getTime(),
          unended: { ...unended, countedTo: day('13:56:03').toISOString() },
        },
      ]);
      // Still there as the load began, and gone since.
      expect(
        beside(({ dir }) => {
          noteStorageSaid(ORG, 100, { dir, now: day('13:55:50'), alive: () => true });
        }),
      ).toEqual([
        {
          ...untold,
          from,
          // What it had written up to as the removal looked.
          to: day('13:58:03').getTime(),
          unended: { ...unended, countedTo: day('14:05:50').toISOString() },
        },
      ]);
    });
  });

  it('names the kept runs of the org alone, the run swept after left out', () => {
    const runs = [kept('run-1'), kept('run-2'), kept('run-3', { targetOrgId: 'org-2' })];

    expect(keptRunsOn(runs, 'org-1', 'run-1')).toHaveLength(1);
    expect(keptRunsOn(runs, 'org-1')).toHaveLength(2);
  });

  it('ties a kept run to the runs of its module and of the others, and to what its sweeps found made', async () => {
    const asked: Array<[string, unknown]> = [];
    const made = id('02i', 1);
    const ties = await keptRunTies(
      kept('run-1', {
        removal: {
          madeEarlier: [made],
          countedEarlier: COUNTED,
          removalSpans: [{ first: LAST_WRITE, last: LAST_WRITE, userId: USER }],
        },
      }),
      WRITTEN,
      [kept('run-1'), kept('run-2', { created: [{ objectApiName: 'Task', ids: [TASK] }] })],
      async (orgId, written) => {
        asked.push([orgId, written]);
        return [{ ids: [], idsUntold: true, from: during, to: during }];
      },
    );

    expect(asked).toEqual([['org-1', WRITTEN]]);
    expect(ties).toEqual({
      otherRuns: [{ ids: [TASK] }, { ids: [], idsUntold: true, from: during, to: during }],
      removalBegan: LAST_WRITE,
      madeEarlier: [made],
      countedEarlier: COUNTED,
    });
  });

  it('keeps who had last modified what the first sweep found, whatever the next one counts', () => {
    const first = withSweepFinds({}, [TASK], [], [], COUNTED);
    expect(first).toEqual({ madeEarlier: [TASK], countedEarlier: COUNTED });

    const [{ objectApiName, by }] = COUNTED;
    expect(withSweepFinds(first, [TASK], [], [], [{ objectApiName, records: 1, by }])).toEqual(
      first,
    );
    expect(withSweepFinds({}, [TASK], [])).not.toHaveProperty('countedEarlier');
  });

  it('goes on with its own module’s runs when the others could not be read, and names no find of none', async () => {
    const ties = await keptRunTies(kept('run-1'), WRITTEN, [kept('run-1')], async () => {
      throw new Error('unread');
    });

    expect(ties).toEqual({ otherRuns: [] });
  });
});
