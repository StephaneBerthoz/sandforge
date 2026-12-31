import { describe, it, expect, vi } from 'vitest';
import { DATA_STORAGE_NOT_TOLD, type ApiName, type ForgeTargetAutomation } from '@sandforge/shared';
import type { WriteConfirmation } from '../../core/precheck/ProductionGuard';
import { readApiBudget, readDataStorage } from '../forge/ForgeRunGate';
import { LOCK_RESENDS_NOT_COUNTED } from '../../core/engine/lockedRows';
import {
  autopilotEmails,
  autopilotSourceApiCheck,
  autopilotSourceReads,
  autopilotWritePlan,
  gateAutopilotWrite,
  objectsThePlanWrites,
  sourceReadBeforeOf,
} from './AutopilotRunGate';

/** A plan of the given objects, one wave each. */
function planOf(...objects: string[]) {
  return {
    waves: objects.map((name, order) => ({ order, objects: [name as ApiName], dependsOn: [] })),
  };
}

describe('autopilotSourceReads', () => {
  it('counts a read of the source for every 200 records of each object the plan writes', () => {
    // A `FIELDS(ALL)` page holds 200 rows at most, and a parent read by id
    // asks for as many a call: 1 000 leads in 5 reads, 201 contacts in 2.
    const plan = autopilotWritePlan(
      planOf('Lead', 'Contact', 'Empty__c'),
      new Map([
        ['Lead', 1_000],
        ['Contact', 201],
        ['Empty__c', 0],
      ]),
    );

    expect(autopilotSourceReads(plan)).toBe(7);
  });

  it('counts whom the emails are tied to, of a plan that copies their relations and tasks', () => {
    const reads = (...objects: string[]) =>
      autopilotSourceReads(
        autopilotWritePlan(planOf(...objects), new Map(objects.map((name) => [name, 450]))),
      );

    expect(reads('EmailMessage', 'EmailMessageRelation')).toBe(6);
    expect(reads('EmailMessage', 'EmailMessageRelation', 'Task')).toBe(9 + 3);
  });

  it('counts the rows read and not written, which the plan does not count among its records', () => {
    const counts = new Map([
      ['EmailMessage', 450],
      ['EmailMessageRelation', 450],
      ['Task', 450],
    ]);
    const plan = planOf(...counts.keys());
    const whole = autopilotWritePlan(plan, counts);
    const some = autopilotWritePlan(
      plan,
      counts,
      new Map(),
      new Map([['EmailMessageRelation', 300]]),
    );
    const none = autopilotWritePlan(
      plan,
      counts,
      new Map(),
      new Map([['EmailMessageRelation', 450]]),
    );

    expect(some.objects.map(({ objectApiName, rows }) => [objectApiName, rows])).toEqual([
      ['EmailMessage', 450],
      ['Task', 450],
      ['EmailMessageRelation', 150],
    ]);
    expect([whole.totalRows, some.totalRows, none.totalRows]).toEqual([1_350, 1_050, 900]);
    expect(some.storageBytes).toBeLessThan(whole.storageBytes);
    // The run reads every one of them all the same, and asks whom the emails are tied to.
    expect([whole, some, none].map((of) => autopilotSourceReads(of))).toEqual([12, 12, 12]);
  });

  it('counts besides them the reads of the names, of a plan that reads its texts for them', async () => {
    const plan = autopilotWritePlan(planOf('Lead'), new Map([['Lead', 1_000]]));
    const left = async () => ({ remaining: 5, max: 15_000 });

    expect(autopilotSourceReads(plan, 1)).toBe(6);
    // Five reads fit in what the source has left today, and a sixth does not.
    expect(await autopilotSourceApiCheck(plan, left)).toMatchObject({ estimate: 5 });
    expect(await autopilotSourceApiCheck(plan, left, 1)).toMatchObject({
      estimate: 6,
      verdict: 'exceeds',
    });
  });

  it('refuses a run whose reads fit in what its source has left until those of the names are added', async () => {
    const gate = (namesAhead?: number) =>
      gateAutopilotWrite({
        plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 1_000]])),
        storage: { maxMB: 200, remainingMB: 150 },
        readApiBudget: async () => ({ remaining: 14_000, max: 15_000 }),
        source: {
          org: 'SOURCE',
          readApiBudget: async () => ({ remaining: 5, max: 15_000 }),
          ...(namesAhead !== undefined ? { namesAhead } : {}),
        },
        confirmAboveRecords: 2_000,
        org: 'TARGET',
        orgTier: 'development',
        confirm: async () => 'confirmed' as const,
      });

    expect(await gate()).toMatchObject({ go: true });
    expect(await gate(1)).toMatchObject({ go: false, code: 'API_BUDGET_EXCEEDED' });
  });
});

describe('autopilotWritePlan', () => {
  it("counts the plan's records per object, the most first, and the storage they take", () => {
    const plan = autopilotWritePlan(
      planOf('Account', 'Contact', 'Empty__c'),
      new Map([
        ['Account', 10],
        ['Contact', 40],
        ['Empty__c', 0],
      ]),
    );

    expect(plan.objects.map((o) => [o.objectApiName, o.rows])).toEqual([
      ['Contact', 40],
      ['Account', 10],
    ]);
    expect(plan.totalRows).toBe(50);
    expect(plan.storageBytes).toBe(50 * 2048);
  });

  it('sizes a person account at 4 KB and its contact at nothing of its own, as Forge sizes them', () => {
    // Salesforce counts a person account at 4 KB, being an account and a
    // contact; every record went at 2 KB, and a plan of person accounts said
    // half the storage it takes.
    const plan = autopilotWritePlan(
      planOf('Account', 'Contact', 'Opportunity'),
      new Map([
        ['Account', 20],
        ['Contact', 30],
        ['Opportunity', 20],
      ]),
      new Map([
        ['Account', 10],
        ['Contact', 10],
      ]),
    );

    const bytesOf = (name: string): number | undefined =>
      plan.objects.find((o) => o.objectApiName === name)?.storageBytes;
    expect(bytesOf('Account')).toBe(10 * 2048 + 10 * 4096);
    expect(bytesOf('Contact')).toBe(20 * 2048);
    expect(bytesOf('Opportunity')).toBe(20 * 2048);
    // Every record is still counted among those written.
    expect(plan.totalRows).toBe(70);
  });
});

/**
 * The daily API requests read on their own, as the gate reads them when the
 * storage could not be: here the org refuses them too.
 */
async function requestsReadApart(): Promise<never> {
  throw new Error('INSUFFICIENT_ACCESS');
}

describe('gateAutopilotWrite', () => {
  const roomy = { maxMB: 200, remainingMB: 150 };

  it('refuses a plan past the storage the target has left, before asking anything', async () => {
    // Run for real with plan only, 2.6 million records were planned for a
    // target with 22 MB left, and the run would have gone straight to write.
    const confirm = vi.fn();
    const outcome = await gateAutopilotWrite({
      plan: autopilotWritePlan(planOf('Account'), new Map([['Account', 20_000]])),
      storage: { maxMB: 200, remainingMB: 22 },
      readApiBudget: requestsReadApart,
      confirmAboveRecords: 2_000,
      org: 'TARGET',
      orgTier: 'development',
      confirm,
    });

    expect(outcome).toMatchObject({ go: false, code: 'STORAGE_EXCEEDED' });
    expect(outcome.go === false && outcome.message).toContain('Nothing was written.');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('asks past the setting, with the counted records per object, and goes on when confirmed', async () => {
    const confirm = vi.fn(async (_question: WriteConfirmation) => 'confirmed' as const);
    const outcome = await gateAutopilotWrite({
      plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 2_500]])),
      storage: roomy,
      readApiBudget: requestsReadApart,
      confirmAboveRecords: 2_000,
      org: 'TARGET',
      orgTier: 'development',
      confirm,
    });

    expect(outcome).toMatchObject({ go: true, asked: true });
    expect(confirm.mock.calls[0][0]).toMatchObject({
      stage: 'write',
      module: 'autopilot',
      objects: [{ objectApiName: 'Lead', rows: 2_500 }],
      total: 2_500,
      aboveRecords: 2_000,
      counted: true,
    });
  });

  it('stops when the question is declined, or when nobody can be asked', async () => {
    const run = (answer: 'declined' | 'unavailable') =>
      gateAutopilotWrite({
        plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 2_500]])),
        storage: roomy,
        readApiBudget: requestsReadApart,
        confirmAboveRecords: 2_000,
        org: 'TARGET',
        orgTier: 'development',
        confirm: async () => answer,
      });

    expect(await run('declined')).toMatchObject({ go: false, code: 'WRITE_DECLINED' });
    expect(await run('unavailable')).toMatchObject({
      go: false,
      code: 'CONFIRMATION_UNAVAILABLE',
      // Stopped with no word of how to go on: the page asks the question.
      message: expect.stringMatching(
        /Nothing was written: run it again from the Autopilot page, where the question is asked\.$/,
      ),
    });
  });

  it('asks about the objects whose classification the source did not give, by name, and stops when declined', async () => {
    const unread = [{ objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' }];
    const gate = async (
      answer: 'confirmed' | 'declined',
      classificationNotRead: WriteConfirmation['classificationNotRead'],
    ) => {
      const confirm = vi.fn(async (_question: WriteConfirmation) => answer);
      const outcome = await gateAutopilotWrite({
        plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 3]])),
        storage: roomy,
        readApiBudget: requestsReadApart,
        confirmAboveRecords: 2_000,
        org: 'TARGET',
        orgTier: 'development',
        classificationNotRead,
        confirm,
      });
      return { go: outcome.go, asked: confirm.mock.calls.map(([question]) => question) };
    };

    const declined = await gate('declined', unread);
    expect(declined.go).toBe(false);
    expect(declined.asked).toEqual([expect.objectContaining({ classificationNotRead: unread })]);
    expect((await gate('confirmed', unread)).go).toBe(true);
    // Every classification read: a plan this small asks nothing.
    expect(await gate('declined', [])).toEqual({ go: true, asked: [] });
  });

  it('asks when the target would not say what storage it has left', async () => {
    const confirm = vi.fn(async () => 'confirmed' as const);
    await gateAutopilotWrite({
      plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 3]])),
      storage: { unread: 'INSUFFICIENT_ACCESS' },
      readApiBudget: requestsReadApart,
      confirmAboveRecords: 2_000,
      org: 'TARGET',
      orgTier: 'development',
      confirm,
    });

    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('lets a run send its calls again smaller out of half of what the day leaves past it, 2,000 at most', async () => {
    const allowed = async (dailyApiRequests?: { max: number; remaining: number }) => {
      const outcome = await gateAutopilotWrite({
        plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 1_000]])),
        storage: { ...roomy, ...(dailyApiRequests ? { dailyApiRequests } : {}) },
        readApiBudget: requestsReadApart,
        confirmAboveRecords: 2_000,
        org: 'TARGET',
        orgTier: 'development',
        confirm: async () => 'confirmed',
      });
      return outcome.go ? outcome.splitAllowance : 'stopped';
    };

    expect(await allowed({ max: 15_000, remaining: 14_000 })).toBe(2_000);
    // Five calls of 200 and who the run writes as, half of the 100 the target
    // has left past them.
    expect(await allowed({ max: 200, remaining: 106 })).toBe(50);
    // The target did not say: the run keeps its own bound.
    expect(await allowed()).toBeUndefined();
  });

  it('refuses a plan past the API requests the target has left today, asking nothing', async () => {
    // Only Forge's Review compared them: a run into an org whose
    // integrations had used the day's requests stopped part way through.
    const confirm = vi.fn();
    const outcome = await gateAutopilotWrite({
      plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 1_000]])),
      storage: { ...roomy, dailyApiRequests: { max: 15_000, remaining: 5 } },
      readApiBudget: requestsReadApart,
      confirmAboveRecords: 2_000,
      org: 'TARGET',
      orgTier: 'development',
      confirm,
    });

    expect(outcome).toMatchObject({ go: false, code: 'API_BUDGET_EXCEEDED' });
    // Five calls, and who the run writes as.
    expect(outcome.go === false && outcome.message).toContain(
      'The run takes about 6 API requests, and TARGET has 5 of its 15000 daily requests left',
    );
    expect(confirm).not.toHaveBeenCalled();
  });

  it('says, when it refuses a plan past the API requests, that the records sent again for a lock are not counted', async () => {
    // An Autopilot run sends again the records the target refuses for a
    // record lock, its inserts and its updates: requests the estimate cannot
    // count, which Sync's refusal said and Autopilot's kept quiet.
    const outcome = await gateAutopilotWrite({
      plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 1_000]])),
      storage: { ...roomy, dailyApiRequests: { max: 15_000, remaining: 4 } },
      readApiBudget: requestsReadApart,
      confirmAboveRecords: 2_000,
      org: 'TARGET',
      orgTier: 'development',
      confirm: vi.fn(),
    });

    expect(outcome.go === false && outcome.message).toContain(
      `${LOCK_RESENDS_NOT_COUNTED} Nothing was written.`,
    );
  });

  it('refuses a plan whose reads take more of the source’s API requests than it has left, asking nothing', async () => {
    // Autopilot reads every record it writes from the source, a page of 200
    // at a time, and only the target's requests were judged: a source whose
    // integrations had used the day's requests would have stopped part way.
    const confirm = vi.fn();
    const readSource = vi.fn(async () => ({ max: 15_000, remaining: 5 }));
    const outcome = await gateAutopilotWrite({
      plan: autopilotWritePlan(
        planOf('Lead', 'Contact'),
        new Map([
          ['Lead', 1_000],
          ['Contact', 201],
        ]),
      ),
      storage: roomy,
      readApiBudget: async () => ({ max: 15_000, remaining: 14_000 }),
      confirmAboveRecords: 2_000,
      org: 'TARGET',
      orgTier: 'development',
      confirm,
      source: { org: 'SOURCE', readApiBudget: readSource },
    });

    expect(outcome).toMatchObject({
      go: false,
      code: 'API_BUDGET_EXCEEDED',
      source: { estimate: 7, remaining: 5, max: 15_000 },
    });
    expect(outcome.go === false && outcome.message).toBe(
      'The run reads the source records in about 7 API requests, and SOURCE has 5 of its 15000 ' +
        "daily requests left: the reads would stop part way through, and the org's own " +
        'integrations with them. Run it once the org has requests to spare — the limit is ' +
        'counted over the last 24 hours — or leave objects out. Nothing was written.',
    );
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('asks about a plan whose reads would leave the source short of a tenth of its daily requests, in its figures', async () => {
    // Only a source past what it has left refused; one its reads would leave
    // with seven requests went on without a word.
    const confirm = vi.fn(async (_question: WriteConfirmation) => 'confirmed' as const);
    const outcome = await gateAutopilotWrite({
      plan: autopilotWritePlan(
        planOf('Lead', 'Contact'),
        new Map([
          ['Lead', 1_000],
          ['Contact', 201],
        ]),
      ),
      storage: roomy,
      readApiBudget: async () => ({ max: 15_000, remaining: 14_000 }),
      confirmAboveRecords: 2_000,
      org: 'TARGET',
      orgTier: 'development',
      confirm,
      source: { org: 'SOURCE', readApiBudget: async () => ({ max: 15_000, remaining: 1_000 }) },
    });

    expect(outcome).toMatchObject({ go: true, asked: true });
    expect(confirm.mock.calls[0]?.[0].sourceApiRequests).toEqual({
      org: 'SOURCE',
      estimate: 7,
      remaining: 1_000,
      max: 15_000,
    });

    confirm.mockResolvedValueOnce('declined' as never);
    const declined = await gateAutopilotWrite({
      plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 10]])),
      storage: roomy,
      readApiBudget: async () => ({ max: 15_000, remaining: 14_000 }),
      confirmAboveRecords: 2_000,
      org: 'TARGET',
      orgTier: 'development',
      confirm,
      source: { org: 'SOURCE', readApiBudget: async () => ({ max: 15_000, remaining: 7 }) },
    });
    expect(declined).toMatchObject({ go: false, code: 'WRITE_DECLINED' });
  });

  it('asks about a plan whose writes would leave the target short of a tenth of its daily requests, as a seed is asked', async () => {
    // Only a target past what it had left refused; one the plan's writes
    // would leave with 1 398 of its 15 000 requests went on without a word,
    // where a seed of the same records was asked.
    const confirm = vi.fn(async (_question: WriteConfirmation) => 'confirmed' as const);
    const near = {
      plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 3]])),
      storage: { ...roomy, dailyApiRequests: { max: 15_000, remaining: 1_400 } },
      readApiBudget: requestsReadApart,
      confirmAboveRecords: 2_000,
      org: 'TARGET',
      orgTier: 'development' as const,
      confirm,
    };

    expect(await gateAutopilotWrite(near)).toMatchObject({ go: true, asked: true });
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({
      stage: 'write',
      module: 'autopilot',
      apiRequests: { estimate: 2, remaining: 1_400, max: 15_000 },
    });

    // A question, not a refusal: declined, nothing is written.
    confirm.mockResolvedValueOnce('declined' as never);
    expect(await gateAutopilotWrite(near)).toMatchObject({ go: false, code: 'WRITE_DECLINED' });

    // With requests to spare, or a target whose limits list none, nothing is asked.
    for (const storage of [
      { ...roomy, dailyApiRequests: { max: 15_000, remaining: 1_502 } },
      roomy,
    ]) {
      const unasked = vi.fn();
      const outcome = await gateAutopilotWrite({ ...near, storage, confirm: unasked });
      expect(outcome).toMatchObject({ go: true, asked: false });
      expect(unasked).not.toHaveBeenCalled();
    }
  });

  it('counts among the requests of the target those its record types are asked for their picklists', async () => {
    const outcome = async (picklistReads: number) =>
      gateAutopilotWrite({
        plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 3]])),
        storage: { ...roomy, dailyApiRequests: { max: 15_000, remaining: 6 } },
        readApiBudget: requestsReadApart,
        confirmAboveRecords: 2_000,
        org: 'TARGET',
        orgTier: 'development' as const,
        confirm: async () => 'confirmed' as const,
        picklistReads,
      });

    expect(await outcome(4)).toMatchObject({ go: true });
    // One write, who the run writes as and five reads, for the six requests the day has left.
    expect(await outcome(5)).toMatchObject({ go: false, code: 'API_BUDGET_EXCEEDED' });
  });

  it('says in its question about the source what the scan and the fit read of it to make the plan', async () => {
    // The question said the run's reads alone, where the command line said
    // what the scan had spent of the same day before any gate.
    const confirm = vi.fn(async (_question: WriteConfirmation) => 'confirmed' as const);
    const ask = (readBefore?: { scan?: number; fit?: number }) =>
      gateAutopilotWrite({
        plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 1_000]])),
        storage: roomy,
        readApiBudget: async () => ({ max: 15_000, remaining: 14_000 }),
        confirmAboveRecords: 2_000,
        org: 'TARGET',
        orgTier: 'development',
        confirm,
        source: {
          org: 'SOURCE',
          readApiBudget: async () => ({ max: 15_000, remaining: 1_000 }),
          ...(readBefore ? { readBefore } : {}),
        },
      });

    await ask({ scan: 13, fit: 19 });
    expect(confirm.mock.calls[0]?.[0].sourceApiRequests).toEqual({
      org: 'SOURCE',
      estimate: 5,
      remaining: 1_000,
      max: 15_000,
      readBefore: { scan: 13, fit: 19 },
    });
    await ask();
    expect(confirm.mock.calls[1]?.[0].sourceApiRequests).not.toHaveProperty('readBefore');
  });

  it('counts what the scan and the fit of the plan under review read of the source, none when none was counted', () => {
    expect(sourceReadBeforeOf(13, { requestsRead: 19 })).toEqual({ scan: 13, fit: 19 });
    expect(sourceReadBeforeOf(13, undefined)).toEqual({ scan: 13 });
    expect(sourceReadBeforeOf(undefined, { requestsRead: 19 })).toEqual({ fit: 19 });
    expect(sourceReadBeforeOf(0, { requestsRead: 0 })).toBeUndefined();
    expect(sourceReadBeforeOf(undefined, undefined)).toBeUndefined();
    // And what a dry run of the command reads beside them.
    expect(sourceReadBeforeOf(9, undefined, { recordTypes: 2, lookups: undefined })).toEqual({
      scan: 9,
      recordTypes: 2,
    });
    expect(sourceReadBeforeOf(undefined, undefined, { recordTypes: 0, lookups: 4 })).toEqual({
      lookups: 4,
    });
  });

  it('lets through, unasked, a plan whose reads the source has the requests for, or would not say it has', async () => {
    for (const readSource of [
      async () => ({ max: 15_000, remaining: 14_000 }),
      async (): Promise<never> => {
        throw new Error('INSUFFICIENT_ACCESS');
      },
    ]) {
      const confirm = vi.fn();
      const outcome = await gateAutopilotWrite({
        plan: autopilotWritePlan(
          planOf('Lead', 'Contact'),
          new Map([
            ['Lead', 1_000],
            ['Contact', 201],
          ]),
        ),
        storage: roomy,
        readApiBudget: async () => ({ max: 15_000, remaining: 14_000 }),
        confirmAboveRecords: 2_000,
        org: 'TARGET',
        orgTier: 'development',
        confirm,
        source: { org: 'SOURCE', readApiBudget: readSource },
      });

      expect(outcome).toMatchObject({ go: true, asked: false });
      expect(confirm).not.toHaveBeenCalled();
    }
  });

  it("refuses a plan past the API requests a Standard User's limits tell, though they leave out the storage", async () => {
    // A Standard User's `/limits` list DailyApiRequests and SingleEmail, and
    // no DataStorageMB: the run took the requests for unread with the
    // storage, asked about the storage alone, and wrote into an org with four
    // requests left.
    const transport = {
      request: vi.fn(async () => ({
        DailyApiRequests: { Max: 15_000, Remaining: 4 },
        SingleEmail: { Max: 5_000, Remaining: 5_000 },
      })),
    };
    const storage = await readDataStorage(transport).catch((err: unknown) => ({
      unread: err instanceof Error ? err.message : String(err),
    }));
    const confirm = vi.fn(async () => 'confirmed' as const);

    const outcome = await gateAutopilotWrite({
      plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 1_000]])),
      storage,
      readApiBudget: () => readApiBudget(transport),
      confirmAboveRecords: 2_000,
      org: 'TARGET',
      orgTier: 'development',
      confirm,
    });

    expect(storage).toEqual({ unread: DATA_STORAGE_NOT_TOLD });
    expect(outcome).toMatchObject({ go: false, code: 'API_BUDGET_EXCEEDED' });
    expect(outcome.go === false && outcome.message).toContain(
      'TARGET has 4 of its 15000 daily requests left',
    );
    expect(confirm).not.toHaveBeenCalled();
  });

  it('reads the API requests with the storage when the storage was read, in one request', async () => {
    const readBudget = vi.fn(requestsReadApart);

    await gateAutopilotWrite({
      plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 3]])),
      storage: { ...roomy, dailyApiRequests: { max: 15_000, remaining: 14_000 } },
      readApiBudget: readBudget,
      confirmAboveRecords: 2_000,
      org: 'TARGET',
      orgTier: 'development',
      confirm: vi.fn(),
    });

    expect(readBudget).not.toHaveBeenCalled();
  });

  it('asks when the target would not say what it has left of a daily email limit, saying so', async () => {
    // Said only in the log: the run went ahead without a question.
    const confirm = vi.fn(async (_question: WriteConfirmation) => 'confirmed' as const);
    const outcome = await gateAutopilotWrite({
      plan: autopilotWritePlan(planOf('Contact'), new Map([['Contact', 20]])),
      storage: { ...roomy, dailyApiRequests: { max: 15_000, remaining: 1_400 } },
      readApiBudget: requestsReadApart,
      confirmAboveRecords: 2_000,
      emails: [
        {
          limit: 'SingleEmail',
          emails: 40,
          verdict: 'unread',
          unread: 'INSUFFICIENT_ACCESS',
          objects: [],
        } as never,
      ],
      org: 'TARGET',
      orgTier: 'development',
      confirm,
    });

    expect(outcome).toMatchObject({ go: true, asked: true });
    expect(confirm.mock.calls[0][0]).toMatchObject({
      emailsUnread: [{ limit: 'SingleEmail', emails: 40, unread: 'INSUFFICIENT_ACCESS' }],
      apiRequests: { estimate: 2, remaining: 1_400, max: 15_000 },
    });
  });

  it('lets a small plan that fits through without a question', async () => {
    const confirm = vi.fn();
    const outcome = await gateAutopilotWrite({
      plan: autopilotWritePlan(planOf('Lead'), new Map([['Lead', 3]])),
      storage: roomy,
      readApiBudget: requestsReadApart,
      confirmAboveRecords: 2_000,
      org: 'TARGET',
      orgTier: 'development',
      confirm,
    });

    expect(outcome).toMatchObject({ go: true, asked: false });
    expect(confirm).not.toHaveBeenCalled();
  });
});

/** A Developer Edition's contact flow, which sends two emails for each contact created. */
const WELCOME_FLOW: ForgeTargetAutomation = {
  objectsRead: ['Account', 'Contact'],
  objects: [
    {
      objectApiName: 'Contact',
      flows: [
        {
          apiName: 'Contact_Welcome',
          label: 'Contact welcome',
          timing: 'afterSave',
          startsOn: 'create',
          condition: 'read',
          permissions: [],
          messages: [
            { kind: 'email', name: 'Send welcome', limit: 'SingleEmail' },
            { kind: 'email', name: 'Send follow up', limit: 'SingleEmail' },
          ],
        },
      ],
      triggers: [],
    },
  ],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 4,
};

describe('objectsThePlanWrites', () => {
  it('names each object of the waves once, in their order', () => {
    expect(
      objectsThePlanWrites({
        waves: [
          { order: 0, objects: ['Account' as ApiName], dependsOn: [] },
          { order: 1, objects: ['Contact' as ApiName, 'Account' as ApiName], dependsOn: [] },
        ],
      }),
    ).toEqual(['Account', 'Contact']);
  });
});

describe('autopilotEmails', () => {
  const plan = autopilotWritePlan(
    planOf('Account', 'Contact'),
    new Map([
      ['Account', 4],
      ['Contact', 30],
    ]),
  );

  it("reads what the target runs on the plan's objects, and counts its emails against what it has left today", async () => {
    const readAutomation = vi.fn(async (_objects: readonly string[]) => WELCOME_FLOW);
    // A Developer Edition's /limits, which list both.
    const readLimits = vi.fn(async () => ({
      SingleEmail: { max: 15, remaining: 15 },
      DailyWorkflowEmails: { max: 8_040, remaining: 8_040 },
    }));

    const emails = await autopilotEmails({
      plan,
      objects: ['Account', 'Contact'],
      readAutomation,
      readLimits,
    });

    expect(readAutomation).toHaveBeenCalledWith(['Account', 'Contact']);
    expect(emails.checks).toEqual([
      expect.objectContaining({
        limit: 'SingleEmail',
        emails: 60,
        verdict: 'exceeds',
        remaining: 15,
        max: 15,
        objects: [
          { objectApiName: 'Contact', rows: 30, perRecord: 2, sentBy: ['Contact welcome'] },
        ],
      }),
      // Its single emails count against its workflow emails too, as the trap took them.
      expect.objectContaining({ limit: 'DailyWorkflowEmails', emails: 60, verdict: 'fits' }),
    ]);
  });

  it("counts a Developer Edition's email alerts against its single emails, as Seed counts them", async () => {
    // Counted against the workflow emails alone, 8,040 a day, the alert of a
    // contact rule fitted; the Developer Edition counts it against its fifteen
    // single emails, and a run of 30 contacts takes it past them.
    const alerting: ForgeTargetAutomation = {
      ...WELCOME_FLOW,
      objects: [
        {
          objectApiName: 'Contact',
          flows: [],
          triggers: [],
          workflowRules: [
            {
              apiName: 'Contact_Rule',
              label: 'Contact rule',
              timing: 'afterSave',
              startsOn: 'create',
              condition: 'read',
              permissions: [],
              messages: [{ kind: 'email', name: 'Contact alert', limit: 'DailyWorkflowEmails' }],
            },
          ],
        },
      ],
    };

    const emails = await autopilotEmails({
      plan,
      objects: ['Account', 'Contact'],
      readAutomation: async () => alerting,
      readLimits: async () => ({
        SingleEmail: { max: 15, remaining: 15 },
        DailyWorkflowEmails: { max: 8_040, remaining: 8_040 },
      }),
    });

    expect(emails.checks).toEqual([
      expect.objectContaining({ limit: 'DailyWorkflowEmails', emails: 30, verdict: 'fits' }),
      expect.objectContaining({
        limit: 'SingleEmail',
        emails: 30,
        verdict: 'exceeds',
        alertsCounted: true,
      }),
    ]);
  });

  it('reads no limit when nothing the target runs sends an email', async () => {
    const readLimits = vi.fn(async () => ({}));
    const emails = await autopilotEmails({
      plan,
      objects: ['Account', 'Contact'],
      readAutomation: async () => ({ ...WELCOME_FLOW, objects: [] }),
      readLimits,
    });

    expect(emails).toEqual({ checks: [] });
    expect(readLimits).not.toHaveBeenCalled();
  });

  it("says the emails of the target's flows were not counted when its flows could not be read, beside those of its rules", async () => {
    const ruleAlerts: ForgeTargetAutomation = {
      ...WELCOME_FLOW,
      objects: [
        {
          objectApiName: 'Contact',
          flows: [],
          triggers: [],
          workflowRules: [
            {
              apiName: 'Contact_Rule',
              label: 'Contact rule',
              timing: 'afterSave',
              startsOn: 'create',
              condition: 'read',
              permissions: [],
              messages: [{ kind: 'email', name: 'Contact alert', limit: 'DailyWorkflowEmails' }],
            },
          ],
        },
      ],
      unread: [
        { part: 'flows', reason: 'INSUFFICIENT_ACCESS' },
        { part: 'duplicateRules', reason: 'INVALID_TYPE' },
      ],
    };

    const emails = await autopilotEmails({
      plan,
      objects: ['Account', 'Contact'],
      readAutomation: async () => ruleAlerts,
      readLimits: async () => ({ DailyWorkflowEmails: { max: 8_040, remaining: 8_040 } }),
    });

    expect(emails.checks).toEqual([
      expect.objectContaining({ limit: 'DailyWorkflowEmails', emails: 30, verdict: 'fits' }),
    ]);
    expect(emails.unread).toBe("the target's flows: INSUFFICIENT_ACCESS");
  });

  it('says the emails of a workflow rule whose definition the target refused were not counted, naming it', async () => {
    // A rule left unread has no actions read: it was counted as sending
    // nothing, and a plan of contacts went on without a question.
    const refusedRule: ForgeTargetAutomation = {
      ...WELCOME_FLOW,
      objects: [
        {
          objectApiName: 'Contact',
          flows: [],
          triggers: [],
          workflowRules: [
            {
              apiName: 'Contact_Rule',
              label: 'Contact rule',
              timing: 'afterSave',
              startsOn: 'createAndUpdate',
              condition: 'unreadable',
              permissions: [],
              messages: [],
            },
          ],
        },
      ],
      unread: [{ part: 'definitions', reason: 'INSUFFICIENT_ACCESS' }],
    };
    const readLimits = vi.fn(async () => ({}));

    const emails = await autopilotEmails({
      plan,
      objects: ['Account', 'Contact'],
      readAutomation: async () => refusedRule,
      readLimits,
    });

    expect(emails).toEqual({ checks: [], unread: 'the definition of Contact rule on Contact' });
    expect(readLimits).not.toHaveBeenCalled();
  });

  it('says no email went uncounted when only what sends none could not be read', async () => {
    const emails = await autopilotEmails({
      plan,
      objects: ['Account', 'Contact'],
      readAutomation: async () => ({
        ...WELCOME_FLOW,
        objects: [],
        unread: [{ part: 'duplicateRules', reason: 'INVALID_TYPE' }],
      }),
      readLimits: async () => ({}),
    });

    expect(emails).toEqual({ checks: [] });
  });

  it("says the target's automation could not be read rather than counting no email", async () => {
    const emails = await autopilotEmails({
      plan,
      objects: ['Account', 'Contact'],
      readAutomation: async () => {
        throw new Error('INSUFFICIENT_ACCESS: no access to the Tooling API');
      },
      readLimits: async () => ({}),
    });

    expect(emails.checks).toEqual([]);
    expect(emails.unread).toContain('INSUFFICIENT_ACCESS');
  });
});

describe('gateAutopilotWrite — the emails of a plan', () => {
  const roomy = { maxMB: 200, remainingMB: 150 };
  const contacts = autopilotWritePlan(planOf('Contact'), new Map([['Contact', 30]]));
  const sixty = {
    limit: 'SingleEmail' as const,
    objects: [{ objectApiName: 'Contact', rows: 30, perRecord: 2, sentBy: ['Contact welcome'] }],
    emails: 60,
  };

  it('asks before a small plan whose flows take the target past a daily email limit, naming it', async () => {
    const confirm = vi.fn(async (_question: WriteConfirmation) => 'declined' as const);
    const outcome = await gateAutopilotWrite({
      plan: contacts,
      storage: roomy,
      readApiBudget: requestsReadApart,
      confirmAboveRecords: 2_000,
      emails: [{ ...sixty, verdict: 'exceeds', remaining: 15, max: 15 }],
      org: 'TARGET',
      orgTier: 'development',
      confirm,
    });

    expect(confirm.mock.calls[0][0].emails).toEqual([
      {
        limit: 'SingleEmail',
        emails: 60,
        remaining: 15,
        max: 15,
        objects: [{ objectApiName: 'Contact', perRecord: 2 }],
      },
    ]);
    expect(outcome).toMatchObject({ go: false, code: 'WRITE_DECLINED' });
  });

  it('says in its question that the email alerts are among the single emails it counts', async () => {
    const confirm = vi.fn(async (_question: WriteConfirmation) => 'declined' as const);
    await gateAutopilotWrite({
      plan: contacts,
      storage: roomy,
      readApiBudget: requestsReadApart,
      confirmAboveRecords: 2_000,
      emails: [{ ...sixty, verdict: 'exceeds', remaining: 15, max: 15, alertsCounted: true }],
      org: 'TARGET',
      orgTier: 'development',
      confirm,
    });

    expect(confirm.mock.calls[0][0].emails).toEqual([
      expect.objectContaining({ limit: 'SingleEmail', emails: 60, alertsCounted: true }),
    ]);
  });

  it("asks before a plan whose target's automation could not be read, saying its emails were not counted", async () => {
    const confirm = vi.fn(async (_question: WriteConfirmation) => 'confirmed' as const);
    const outcome = await gateAutopilotWrite({
      plan: contacts,
      storage: roomy,
      readApiBudget: requestsReadApart,
      confirmAboveRecords: 2_000,
      emails: [],
      emailsUncounted: "the target's flows: INSUFFICIENT_ACCESS",
      org: 'TARGET',
      orgTier: 'development',
      confirm,
    });

    expect(outcome).toMatchObject({ go: true, asked: true });
    expect(confirm.mock.calls[0][0]).toMatchObject({
      module: 'autopilot',
      emailsUncounted: "the target's flows: INSUFFICIENT_ACCESS",
    });
  });

  it('asks nothing when the emails fit in what the target has left', async () => {
    const confirm = vi.fn();
    const outcome = await gateAutopilotWrite({
      plan: contacts,
      storage: roomy,
      readApiBudget: requestsReadApart,
      confirmAboveRecords: 2_000,
      emails: [{ ...sixty, verdict: 'fits', remaining: 900, max: 1_000 }],
      org: 'TARGET',
      orgTier: 'development',
      confirm,
    });

    expect(outcome).toMatchObject({ go: true, asked: false });
    expect(confirm).not.toHaveBeenCalled();
  });
});
