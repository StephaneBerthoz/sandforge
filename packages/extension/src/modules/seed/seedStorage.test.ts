import { describe, it, expect, vi } from 'vitest';
import { CRM_STARTER, DATA_STORAGE_NOT_TOLD, SALES_CLOUD_STARTER } from '@sandforge/shared';
import type { ForgeTargetAutomation, SeedTemplate } from '@sandforge/shared';
import {
  cloneRequestsEstimate,
  cloneRuledRequests,
  importRequestsEstimate,
  importRunReads,
  seedFitBudgetOf,
  seedPartitionOf,
  seedRequestsEstimate,
  seedRowBytes,
  seedRunReads,
  seedWritesEstimate,
  seedStorageBytes,
  seedStorageGate,
  seedStorageWords,
} from './seedStorage';
import { seedLeavesEmptyOf, seedRoomOf, seedWritesOf } from './seedFit.js';
import { seedInsert, type SeedInsertConnection } from './seedInsert';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { RetryableOperation } from '../../core/engine/RetryableOperation.js';
import { CURRENCY_REQUESTS_MOST } from '../../core/common/recordCurrencies.js';
import { LOCK_RESENDS_NOT_COUNTED } from '../../core/engine/lockedRows.js';
import { noteStorageWritten } from '../forge/storageWritten.js';
import type { BulkJobHandle } from '../../core/engine/BulkApiExecutor.js';

const KB = 1024;

/**
 * An org that takes every record a seed's insert sends it, through REST or
 * as a Bulk API job done at once, and will not say its duplicate rules — a
 * user without View Setup and Configuration, a call that failed —, counting
 * each call it is sent: the query of the rules, each REST call, and each call
 * of a job, its results read three ways.
 */
function orgWhoseRulesAreUnread() {
  let sent = 0;
  let made = 0;
  const id = (): string => `a00000000000${String(100000 + made++).slice(-6)}`;
  const conn: SeedInsertConnection = {
    sobject: () => ({
      create: async (records) => {
        sent++;
        return records.map(() => ({ success: true, id: id() }));
      },
    }),
    query: async () => {
      sent++;
      throw new Error('INSUFFICIENT_ACCESS: DuplicateRule');
    },
    bulk2: {
      createJob: () => {
        let rows = 0;
        const job: BulkJobHandle = {
          id: '750000000000001AAA',
          open: async () => {
            sent++;
          },
          uploadData: async (csv: string) => {
            sent++;
            rows = csv.trim().split('\n').length - 1;
          },
          close: async () => {
            sent++;
          },
          abort: async () => {
            sent++;
          },
          check: async () => {
            sent++;
            return { state: 'JobComplete', numberRecordsProcessed: rows };
          },
          getAllResults: async () => {
            sent += 3;
            return Array.from({ length: rows }, () => ({ success: true, id: id() }));
          },
        };
        return job;
      },
    },
  };
  return { conn, sent: () => sent };
}
const MB = 1024 * KB;

/** An org that says it has `remaining` of `max` MB of data storage left, and its API requests. */
function limits(max: number, remaining: number, api = { Max: 15_000, Remaining: 15_000 }) {
  return {
    request: vi.fn(async () => ({
      DataStorageMB: { Max: max, Remaining: remaining },
      DailyApiRequests: api,
    })),
  };
}

/** What a read of the target said of its duplicate rules, by object. */
function rules(watched: Record<string, boolean>) {
  return { duplicateRules: new Map(Object.entries(watched)) };
}

function objects(...counts: Array<[string, number]>) {
  return {
    objects: counts.map(([objectApiName, recordCount], insertOrder) => ({
      objectApiName,
      recordCount,
      fieldRules: [],
      excludedFields: [],
      insertOrder,
      batchSize: 200,
    })),
  };
}

describe('seedStorageBytes', () => {
  it('counts the records by the sizes Salesforce documents', () => {
    expect(seedStorageBytes(objects(['Account', 10], ['Contact', 5]), [])).toBe(15 * 2 * KB);
    expect(seedStorageBytes(objects(['Campaign', 2], ['CampaignMember', 3]), [])).toBe(
      2 * 8 * KB + 3 * KB,
    );
    // A person account is an account and a contact.
    expect(seedStorageBytes(objects(['Account', 10]), ['Account'])).toBe(10 * 4 * KB);
  });

  it('puts the first built-in template within a Developer Edition, and Sales Cloud Starter past it', () => {
    expect(seedStorageBytes(CRM_STARTER, [])).toBeLessThan(1 * MB);
    expect(seedStorageBytes(SALES_CLOUD_STARTER, [])).toBeGreaterThan(14 * MB);
  });
});

describe('seedStorageGate', () => {
  it('counts what the read of the target’s deliverability sent with the seed’s requests, a part of its own', async () => {
    const gate = await seedStorageGate(limits(5, 5), CRM_STARTER, [], 'my-dev-org', undefined, {
      deliverability: 2,
    });

    expect(gate.api).toMatchObject({ parts: { deliverability: 2 } });
  });

  it('refuses a seed past the storage the org has left, naming both, before anything is written', async () => {
    // The gallery's first template took about 15 MB of a Developer Edition's 5.
    const gate = await seedStorageGate(limits(5, 5), SALES_CLOUD_STARTER, [], 'my-dev-org');
    expect(gate.check.verdict).toBe('exceeds');
    expect(gate.refusal).toBe(
      'The records to write take about 14.9 MB of data storage, and my-dev-org has 5 MB left ' +
        'of 5 MB: leave objects out, lower the records per object, or free data storage in ' +
        'my-dev-org. Nothing was written.',
    );
  });

  it('weighs a seed minutes after a run into the same org against what that run took, and fits it to what is left', async () => {
    // Its gate read 5 left; it wrote 2 MB; the org still says 5.
    const org = '00D000000000005AAA';
    const transport = { ...limits(5, 5), writtenTo: org };
    await seedStorageGate(transport, objects(['Account', 1]), [], 'my-dev-org');
    noteStorageWritten(org, { Contact: 1_024 });

    // 1 600 accounts, about 3.13 MB: within the 5 said, past what is left.
    const gate = await seedStorageGate(transport, objects(['Account', 1_600]), [], 'my-dev-org');

    expect(gate.check).toMatchObject({
      verdict: 'exceeds',
      remainingMB: 5,
      uncountedWrites: { mb: 2, runs: 1 },
    });
    expect(gate.refusal).toBe(
      'The records to write take about 3.13 MB of data storage, and my-dev-org has 5 MB left ' +
        'of 5 MB (about 2 MB of it taken by what a run from this machine wrote to my-dev-org in ' +
        'the last 1 minute(s), which Salesforce has not counted yet): leave objects out, lower ' +
        'the records per object, or free data storage in my-dev-org. Nothing was written.',
    );
    expect(seedStorageWords(gate.check, 'my-dev-org')).toContain(
      'my-dev-org has 5 MB left of 5 MB (about 2 MB of it taken by what a run from this ' +
        'machine wrote to my-dev-org in the last 1 minute(s), which Salesforce has not counted yet)',
    );
    // The counts it proposes meet the gate again: 0.8 × (5 − 0.5 − 2) MB.
    expect(seedFitBudgetOf(gate)).toMatchObject({
      bytes: Math.floor(0.8 * 2.5 * MB),
      terms: { remainingMB: 5, uncountedMB: 2 },
    });
  });

  it('lets through a seed the org has room for', async () => {
    const gate = await seedStorageGate(limits(5, 5), CRM_STARTER, [], 'my-dev-org');
    expect(gate).toEqual({
      check: { verdict: 'fits', estimateMB: expect.any(Number), maxMB: 5, remainingMB: 5 },
      api: {
        verdict: 'fits',
        estimate: seedRequestsEstimate(CRM_STARTER),
        max: 15_000,
        remaining: 15_000,
      },
      rowBytes: seedRowBytes(CRM_STARTER, []),
    });
  });

  it('says what it weighs a record of each object at, a person account at 4 KB, for the end of the seed to be weighed by', async () => {
    const gate = await seedStorageGate(limits(5, 5), CRM_STARTER, ['Account'], 'my-dev-org');

    expect(gate.rowBytes).toMatchObject({ Account: 4096, Contact: 2048 });
  });

  it('refuses a seed past the API requests the org has left today, read from the same limits', async () => {
    // Only Forge's Review compared them: a seed into an org whose
    // integrations had used the day's requests stopped part way through.
    const transport = limits(5, 5, { Max: 15_000, Remaining: 3 });
    const gate = await seedStorageGate(transport, CRM_STARTER, [], 'my-dev-org');

    expect(transport.request).toHaveBeenCalledTimes(1);
    expect(gate.refusedFor).toBe('apiRequests');
    expect(gate.refusal).toBe(
      `The run takes about ${seedRequestsEstimate(CRM_STARTER)} API requests, and my-dev-org has ` +
        '3 of its 15000 daily requests left: it would stop part way through, its records ' +
        'refused with REQUEST_LIMIT_EXCEEDED. Run it once the org has requests to spare — the ' +
        `limit is counted over the last 24 hours — or write fewer records. ${LOCK_RESENDS_NOT_COUNTED} ` +
        'Nothing was written.',
    );
  });

  it("refuses a seed past the API requests a Standard User's limits tell, though they leave out the storage", async () => {
    // A Standard User's `/limits` list DailyApiRequests and SingleEmail, and
    // no DataStorageMB: the seed took the requests for unread with the
    // storage, and went on into an org with three requests left.
    const transport = {
      request: vi.fn(async () => ({
        DailyApiRequests: { Max: 15_000, Remaining: 3 },
        SingleEmail: { Max: 15, Remaining: 15 },
      })),
    };

    const gate = await seedStorageGate(transport, CRM_STARTER, [], 'my-dev-org');

    expect(gate.check).toMatchObject({ verdict: 'unread', unread: DATA_STORAGE_NOT_TOLD });
    expect(gate.api).toEqual({
      verdict: 'exceeds',
      estimate: seedRequestsEstimate(CRM_STARTER),
      max: 15_000,
      remaining: 3,
    });
    expect(gate.refusedFor).toBe('apiRequests');
    expect(gate.refusal).toContain('my-dev-org has 3 of its 15000 daily requests left');
  });

  it("asks nothing more of a Standard User's org whose requests fit, and says the storage it does not tell", async () => {
    const transport = {
      request: vi.fn(async () => ({ DailyApiRequests: { Max: 15_000, Remaining: 14_000 } })),
    };

    const gate = await seedStorageGate(transport, CRM_STARTER, [], 'my-dev-org');

    expect(gate.refusal).toBeUndefined();
    expect(gate.check).toMatchObject({ verdict: 'unread', unread: DATA_STORAGE_NOT_TOLD });
    expect(gate.api).toMatchObject({ verdict: 'fits', remaining: 14_000, max: 15_000 });
  });

  it('counts a REST call per 200 records, and past them the dearer of the REST calls and the Bulk API job when the duplicate rules were not read', () => {
    // 600 contacts: a job of fourteen calls, or three REST calls should a
    // duplicate rule watch them; the query of the rules besides. Counted 1 + 5.
    expect(seedWritesEstimate(objects(['Account', 150], ['Contact', 600]))).toBe(
      1 + (3 + 8 + 3) + 1,
    );
    // 25,000 contacts: slices of 10,000, 10,000 and 5,000, each the dearer
    // of its REST calls and its job — 50 or 46, 50 or 46, 25 or 29. Counted 15.
    expect(seedWritesEstimate(objects(['Contact', 25_000]))).toBe(50 + 50 + 29 + 1);
  });

  it('lets a seed through, saying so, when the org will not say what it has left', async () => {
    const transport = { request: vi.fn(async () => Promise.reject(new Error('API_DISABLED'))) };
    const gate = await seedStorageGate(transport, SALES_CLOUD_STARTER, [], 'my-dev-org');
    expect(gate.refusal).toBeUndefined();
    expect(gate.check).toMatchObject({ verdict: 'unread', unread: 'API_DISABLED' });
    expect(gate.api).toMatchObject({ verdict: 'unread', unread: 'API_DISABLED' });
  });

  it("counts with the records what the target's automation that still runs creates under them, and refuses past what is left", async () => {
    // 1,500 accounts take about 2.93 MB of a Developer Edition's 5; a flow
    // no mute reaches opens a task under each, 2.93 MB more. Counted alone,
    // the records went through, as a clone from records did until its gate
    // counted the same.
    const seed = objects(['Account', 1_500]);
    const room = {
      perRecord: [
        {
          objectApiName: 'Account',
          act: 'insert' as const,
          bytes: 2 * KB,
          creates: [{ objectApiName: 'Task', by: 'Account_Follow_Up' }],
        },
      ],
    };

    const alone = await seedStorageGate(limits(5, 5), seed, [], 'my-dev-org');
    const counted = await seedStorageGate(
      limits(5, 5),
      seed,
      [],
      'my-dev-org',
      undefined,
      {},
      {},
      room,
    );

    expect(alone.check.verdict).toBe('fits');
    expect(counted.check).toMatchObject({
      verdict: 'exceeds',
      estimateMB: (6_000 * KB) / MB,
      automationMB: (3_000 * KB) / MB,
    });
    expect(counted.refusedFor).toBe('storage');
    expect(counted.refusal).toBe(
      'The records to write take about 5.86 MB of data storage, about 2.93 MB of it for what ' +
        "the target's automation creates under them, and my-dev-org has 5 MB left of 5 MB: " +
        'leave objects out, lower the records per object, or free data storage in my-dev-org. ' +
        'Nothing was written.',
    );
  });
});

describe("seedStorageGate, a flow whose start condition the seed's records do not meet", () => {
  /**
   * The trap org's contacts: a flow after the save, no bypass, that opens a
   * task under each contact created under an account, beside what else the
   * test says runs there.
   */
  function contactFlow(
    others: Partial<ForgeTargetAutomation['objects'][number]> = {},
  ): ForgeTargetAutomation {
    return {
      objectsRead: ['Contact'],
      objects: [
        {
          objectApiName: 'Contact',
          flows: [
            {
              apiName: 'Trap_Contact_Follow_Up_Task',
              label: 'Trap Contact Follow Up Task',
              timing: 'afterSave',
              startsOn: 'create',
              condition: 'read',
              requiresFilled: ['AccountId'],
              permissions: [],
              creates: ['Task'],
            },
          ],
          triggers: [],
          ...others,
        },
      ],
      unread: [],
    } as unknown as ForgeTargetAutomation;
  }
  /** What a record created without a value of a field holds there: AccountId empty, LastName filled. */
  const unset = async () => ({
    empty: new Set(['AccountId', 'ReportsToId']),
    filled: new Set(['LastName', 'OwnerId']),
  });

  async function gateOf(
    read: ForgeTargetAutomation,
    seed: Pick<SeedTemplate, 'objects' | 'relations'>,
  ) {
    const writes = seedWritesOf(seed);
    const { room } = seedRoomOf(
      read,
      undefined,
      writes,
      await seedLeavesEmptyOf(seed, read, unset),
    );
    return seedStorageGate(limits(5, 5), seed, [], 'TRAP', undefined, {}, {}, room);
  }

  it('counts nothing a flow would create under contacts seeded with no account, and lets through a seed that fits', async () => {
    // Run for real: 1,400 contacts alone, refused at 5.47 MB "about 2.74 MB
    // of it for what the target's automation creates under them". Three of
    // them seeded made no task: the flow starts on a contact under an account.
    const seed = objects(['Contact', 1_400]);

    const gate = await gateOf(contactFlow(), seed);

    expect(gate.refusal).toBeUndefined();
    expect(gate.check).toMatchObject({ verdict: 'fits', estimateMB: (2_800 * KB) / MB });
    expect(gate.check).not.toHaveProperty('automationMB');
    expect(seedStorageWords(gate.check, 'TRAP')).toBe(
      'data storage: about 2.74 MB to write, TRAP has 5 MB left of 5 MB; nothing counted for ' +
        'Trap Contact Follow Up Task on Contact: it starts only on a record whose AccountId is ' +
        'filled, which the seed leaves empty',
    );
  });

  it('counts it, and refuses past what is left, when the seed gives the contacts an account', async () => {
    const seed: Pick<SeedTemplate, 'objects' | 'relations'> = {
      ...objects(['Account', 100], ['Contact', 1_400]),
      relations: [
        {
          childObject: 'Contact',
          lookupField: 'AccountId',
          parentObject: 'Account',
          parents: { kind: 'generated' },
          distribution: { mode: 'perParent', count: 14 },
        },
      ],
    };

    const gate = await gateOf(contactFlow(), seed);

    expect(gate.refusedFor).toBe('storage');
    expect(gate.check).toMatchObject({ verdict: 'exceeds', automationMB: (2_800 * KB) / MB });
  });

  it('counts it at most, and refuses nothing for it, when a trigger on the contacts may fill the account first', async () => {
    const seed = objects(['Contact', 1_400]);

    const gate = await gateOf(
      contactFlow({ triggers: [{ name: 'ContactTrigger', events: ['beforeInsert'] }] }),
      seed,
    );

    expect(gate.refusal).toBeUndefined();
    expect(gate.check).toMatchObject({
      verdict: 'near',
      estimateMB: (5_600 * KB) / MB,
      automationMB: (2_800 * KB) / MB,
      automationAtMostMB: (2_800 * KB) / MB,
    });
    expect(seedStorageWords(gate.check, 'TRAP')).toBe(
      "data storage: about 5.47 MB to write, about 2.74 MB of it for what the target's " +
        'automation creates under them (2.74 MB of it at most: Trap Contact Follow Up Task on ' +
        'Contact starts only on a record whose AccountId is filled, which the seed leaves empty ' +
        "and the target's automation may fill first), TRAP has 5 MB left of 5 MB: close to what " +
        'it has left',
    );
  });
});

describe('seedFitBudgetOf', () => {
  it('fits to what the gate read of the target, with no read more, its own requests leaving a tenth of the day', async () => {
    const transport = limits(5, 5, { Max: 15_000, Remaining: 2_000 });
    const gate = await seedStorageGate(transport, SALES_CLOUD_STARTER, [], 'my-dev-org');

    const budget = seedFitBudgetOf(gate);
    expect(transport.request).toHaveBeenCalledTimes(1);
    expect(budget).toEqual({
      bytes: Math.floor(0.8 * (5 - 0.5) * MB),
      terms: { remainingMB: 5, maxMB: 5, share: 0.8, roundingMB: 0.5, limitedBy: 'storage' },
      runRequests: 2_000 - 1_500,
    });
    expect(seedFitBudgetOf(gate, 1)).toMatchObject({
      bytes: 1 * MB,
      terms: { withinMB: 1, limitedBy: 'within' },
    });
  });

  it('leaves room in the requests for the checkpoint taken first, which a fit does not scale', async () => {
    const gate = await seedStorageGate(
      limits(5, 5, { Max: 15_000, Remaining: 2_000 }),
      SALES_CLOUD_STARTER,
      [],
      'my-dev-org',
      {
        state: 'planned',
        estimate: { records: 38, apiRequests: 68, apiRequestsLeft: 1_932, seconds: 44, bytes: 2e6 },
        objects: ['Account'],
        added: [],
        notHeld: [],
        keepDays: 7,
      },
    );
    expect(seedFitBudgetOf(gate)).toMatchObject({ runRequests: 2_000 - 1_500 - 68 });
  });

  it('has nothing to fit to when the org will not say its storage, and no bound on requests it will not say', async () => {
    const unread = await seedStorageGate(
      { request: vi.fn(async () => Promise.reject(new Error('API_DISABLED'))) },
      SALES_CLOUD_STARTER,
      [],
      'my-dev-org',
    );
    expect(seedFitBudgetOf(unread)).toEqual({ unread: 'API_DISABLED' });

    const noRequests = await seedStorageGate(
      { request: vi.fn(async () => ({ DataStorageMB: { Max: 5, Remaining: 5 } })) },
      SALES_CLOUD_STARTER,
      [],
      'my-dev-org',
    );
    expect(seedFitBudgetOf(noRequests)).toMatchObject({
      bytes: Math.floor(3.6 * MB),
      requestsUnread: expect.any(String),
    });
    expect(seedFitBudgetOf(noRequests)).not.toHaveProperty('runRequests');
  });
});

describe('seedWritesEstimate', () => {
  const objects = (counts: Record<string, number>) => ({
    objects: Object.entries(counts).map(([objectApiName, recordCount], insertOrder) => ({
      objectApiName,
      recordCount,
      fieldRules: [],
      excludedFields: [],
      insertOrder,
      batchSize: 200,
    })),
  });

  it('counts the reads and the updates of the roles the platform writes with the opportunities, beside their insert', () => {
    // A seed of 300 contacts, 300 opportunities and 300 roles of their
    // contact may link every role to the platform's: two reads of two
    // hundred opportunities' roles, then two updates, each after a read of
    // what its roles hold by then, and the target's clock they are held to,
    // besides the three Bulk API jobs of thirteen calls each, and the query
    // of the rules, it counts.
    const none = rules({ Contact: false, Opportunity: false, OpportunityContactRole: false });
    const job = 3 + 7 + 3;
    expect(seedWritesEstimate(objects({ Contact: 300, Opportunity: 300 }), none)).toBe(
      job + job + 1,
    );
    expect(
      seedWritesEstimate(
        objects({ Contact: 300, Opportunity: 300, OpportunityContactRole: 300 }),
        none,
      ),
    ).toBe(job + job + job + 1 + 2 + (2 + 2) + 1);
  });

  it('counts as many for its relations of contacts with accounts, linked where the org holds them', () => {
    const none = rules({ Contact: false, AccountContactRelation: false });
    const job = 3 + 7 + 3;
    expect(seedWritesEstimate(objects({ Contact: 300, AccountContactRelation: 300 }), none)).toBe(
      job + job + 1 + 2 + 2 + 1,
    );
  });

  it('counts no such call for roles of opportunities the seed does not write', () => {
    expect(seedWritesEstimate(objects({ Contact: 10, OpportunityContactRole: 10 }))).toBe(1 + 1);
  });

  it('prices an object a duplicate rule watches by the REST calls the insert sends it in: 600 contacts in 3, 25,000 in 125', () => {
    // The insert sends such an object 200 records a call, however many,
    // after one query of the org's rules. 25,000 were counted 15 requests.
    const watched = rules({ Contact: true });
    expect(seedWritesEstimate(objects({ Contact: 600 }), watched)).toBe(3 + 1);
    expect(seedWritesEstimate(objects({ Contact: 25_000 }), watched)).toBe(125 + 1);
  });

  it('prices each slice of an object no rule watches as one Bulk API job over its whole time: 12,000 in jobs of 10,000 and 2,000', () => {
    // A seed writes an object 10,000 records at a time, each slice one job:
    // opened, sent, closed, its state read once closed and every five
    // seconds of its time (about 191 and 57 seconds), its results read three
    // ways. Counted five a job: ten.
    expect(
      seedWritesEstimate(objects({ Opportunity: 12_000 }), rules({ Opportunity: false })),
    ).toBe(3 + 40 + 3 + (3 + 13 + 3) + 1);
    // 600 in one job of fourteen calls, counted five.
    expect(seedWritesEstimate(objects({ Opportunity: 600 }), rules({ Opportunity: false }))).toBe(
      3 + 8 + 3 + 1,
    );
  });

  it('takes an object the read of the rules did not name for one a rule may watch', () => {
    const named = rules({ Account: false });
    // Each slice the dearer of its REST calls and its job.
    expect(seedWritesEstimate(objects({ Contact: 25_000 }), named)).toBe(50 + 50 + 29 + 1);
    expect(seedWritesEstimate(objects({ Contact: 600 }), named)).toBe(3 + 8 + 3 + 1);
  });

  it('matches the objects the rules were read for whatever their case', () => {
    expect(seedWritesEstimate(objects({ Contact: 600 }), rules({ contact: true }))).toBe(3 + 1);
  });

  it('counts the REST calls of the batch size an object is given, fewer than 200 a call', () => {
    const small = {
      objects: objects({ Contact: 600, Account: 150 }).objects.map((o) => ({
        ...o,
        batchSize: 50,
      })),
    };
    expect(seedWritesEstimate(small, rules({ Contact: true, Account: true }))).toBe(12 + 3 + 1);
  });

  it('counts each partition of a seed the setting partitions as its own insert', () => {
    // Partitions of 5,000: five jobs of about 107 seconds, twenty-nine calls
    // each, where slices of 10,000 make three jobs.
    const partitioned = { duplicateRules: new Map([['Opportunity', false]]), partition: 5_000 };
    expect(seedWritesEstimate(objects({ Opportunity: 25_000 }), partitioned)).toBe(
      5 * (3 + 23 + 3) + 1,
    );
  });

  it('prices each object in the slices its run cuts it in, as the gate read them, and the rest by their rules', () => {
    // The org requires fields of Opportunity the template names no rule
    // for: its run cuts 9,615 records a slice, two jobs where one was priced.
    const path = {
      ...rules({ Opportunity: false, Asset: false }),
      slices: new Map([['Opportunity', 9_615]]),
    };
    expect(seedWritesEstimate(objects({ Opportunity: 10_000 }), path)).toBe(44 + 14 + 1);
    expect(seedWritesEstimate(objects({ Asset: 10_000 }), path)).toBe(46 + 1);
    // A partition is the run's insert whatever the slices.
    expect(
      seedWritesEstimate(objects({ Opportunity: 10_000 }), { ...path, partition: 5_000 }),
    ).toBe(29 + 29 + 1);
  });

  it('prices Account, Contact and Lead past the threshold at the dearer of their jobs and their REST calls, though the read of the automation found no rule watching them', () => {
    // The insert reads the rules again for itself, and sends these three
    // through REST when that read fails: priced as jobs alone, 25,000
    // contacts were counted 122 where they took 126.
    const none = rules({ Account: false, Contact: false, Lead: false, Opportunity: false });
    expect(seedWritesEstimate(objects({ Contact: 25_000 }), none)).toBe(50 + 50 + 29 + 1);
    expect(seedWritesEstimate(objects({ Account: 10_000 }), none)).toBe(50 + 1);
    expect(seedWritesEstimate(objects({ Lead: 600 }), none)).toBe(3 + 8 + 3 + 1);
    // Any other object goes as the read found it, its own read failing or not.
    expect(seedWritesEstimate(objects({ Opportunity: 25_000 }), none)).toBe(46 + 46 + 29 + 1);
  });

  it.each(['Account', 'Contact', 'Lead', 'Opportunity'])(
    'prices %s no less than the insert sends it when its own read of the duplicate rules fails',
    async (objectApiName) => {
      const org = orgWhoseRulesAreUnread();
      const insert = seedInsert({
        conn: org.conn,
        bulkThreshold: 200,
        bulkManager: new BulkApiManager(5),
        retry: new RetryableOperation({ retryConfig: { maxRetries: 0 } }),
        signal: new AbortController().signal,
        label: 'seed:execute op-1',
        log: () => {},
        onProgress: () => {},
      });
      const records = Array.from({ length: 10_000 }, (_, i) => ({ Name: `Row ${i}` }));

      await insert('org', objectApiName, records, 200);

      // The read of the automation, before the gate, found no rule on it.
      const price = seedWritesEstimate(
        objects({ [objectApiName]: 10_000 }),
        rules({ [objectApiName]: false }),
      );
      expect(org.sent()).toBeGreaterThan(0);
      expect(price).toBeGreaterThanOrEqual(org.sent());
    },
  );

  it('cuts a wide object into smaller slices, each its own job', () => {
    // 100 rules: 5,000 records a slice, as the run generates them.
    const wide = {
      objects: objects({ Opportunity: 10_000 }).objects.map((o) => ({
        ...o,
        fieldRules: Array.from({ length: 100 }, (_, i) => ({
          fieldApiName: `F${i}__c`,
          fieldType: 'string',
          ruleType: 'static' as const,
          config: { staticValue: 'x' },
        })),
      })),
    };
    expect(seedWritesEstimate(wide, rules({ Opportunity: false }))).toBe(2 * (3 + 23 + 3) + 1);
  });
});

describe('seedPartitionOf', () => {
  const grappe = { enabled: true, autoActivateThreshold: 10_000, grappeSize: 5_000 };

  it('partitions a seed as the run does: when the setting is on and the seed reaches its threshold', () => {
    expect(seedPartitionOf(grappe, objects(['Contact', 6_000], ['Account', 4_000]))).toBe(5_000);
    expect(seedPartitionOf(grappe, objects(['Contact', 9_999]))).toBeUndefined();
    expect(seedPartitionOf({ ...grappe, enabled: false }, objects(['Contact', 20_000]))).toBe(
      undefined,
    );
    expect(seedPartitionOf(undefined, objects(['Contact', 20_000]))).toBeUndefined();
  });
});

describe('importRequestsEstimate', () => {
  it('prices an import past the threshold as one Bulk API job over its whole time, however many its rows', () => {
    // 25,000 rows in one job of about 441 seconds: ninety-six calls. Counted 15.
    expect(
      importRequestsEstimate([{ objectApiName: 'Account', rows: 25_000 }], {
        threshold: 200,
        ...rules({ Account: false }),
      }),
    ).toBe(3 + 90 + 3);
  });

  it('counts again by REST every row of an object a duplicate rule watches, which the job may refuse', () => {
    // The writer sends what a rule refused in the job again, 200 a call.
    expect(
      importRequestsEstimate([{ objectApiName: 'Account', rows: 25_000 }], {
        threshold: 200,
        ...rules({ Account: true }),
      }),
    ).toBe(3 + 90 + 3 + 125);
    // Not read, the same.
    expect(
      importRequestsEstimate([{ objectApiName: 'Account', rows: 25_000 }], { threshold: 200 }),
    ).toBe(3 + 90 + 3 + 125);
  });

  it('counts an import of no more than the threshold by REST, the batch size a call', () => {
    expect(
      importRequestsEstimate([{ objectApiName: 'Account', rows: 2 }], { threshold: 200 }),
    ).toBe(1);
    expect(
      importRequestsEstimate([{ objectApiName: 'Account', rows: 200 }], {
        threshold: 200,
        perCall: 50,
      }),
    ).toBe(4);
  });

  it('counts emails by the dearer of a job and of REST, which those that name their task go by', () => {
    const emails = (rows: number, deletes?: true) =>
      importRequestsEstimate(
        [{ objectApiName: 'EmailMessage', rows, ...(deletes && { deletes }) }],
        {
          threshold: 200,
          ...rules({ EmailMessage: false }),
        },
      );
    const others = (rows: number) =>
      importRequestsEstimate([{ objectApiName: 'Case', rows }], {
        threshold: 200,
        ...rules({ Case: false }),
      });
    // Three calls of 200 cost less than the job, a hundred more.
    expect(emails(600)).toBe(others(600));
    expect(emails(20_000)).toBe(100);
    expect(others(20_000)).toBeLessThan(100);
    expect(emails(20_000, true)).toBe(others(20_000));
  });

  it("takes an object's own batch size over the import's, and sends nothing of a delete again", () => {
    expect(
      importRequestsEstimate(
        [
          { objectApiName: 'Account', rows: 200, perCall: 25 },
          { objectApiName: 'Contact', rows: 200 },
        ],
        { threshold: 200, perCall: 100 },
      ),
    ).toBe(8 + 2);
    // A delete a duplicate rule may watch: one job, nothing again.
    expect(
      importRequestsEstimate([{ objectApiName: 'Contact', rows: 600, deletes: true }], {
        threshold: 200,
        ...rules({ Contact: true }),
      }),
    ).toBe(3 + 8 + 3);
  });
});

describe('importRunReads', () => {
  it('counts what the CSV import and the clone read of the target from their gate on: its limits, who the run writes as, a describe an object', () => {
    // The gate's read of the limits, again for the requests alone, once for
    // the emails; the API's root, the identity URL on the login host not counted.
    expect(importRunReads()).toBe(3 + 1);
    expect(importRunReads(4)).toBe(3 + 1 + 4);
    expect(importRunReads(-1)).toBe(3 + 1);
  });

  it('counts the read of the target’s automation each sends just before its gate, as that read says it sent it', () => {
    // A CSV import's read of the five lists its object's automation is in.
    expect(importRunReads(0, 5)).toBe(3 + 1 + 5);
    expect(importRunReads(2, 5)).toBe(3 + 1 + 2 + 5);
    expect(importRunReads(0, -1)).toBe(3 + 1);
  });
});

describe('cloneRuledRequests', () => {
  const objects = [
    { objectApiName: 'Account', rows: 350 },
    { objectApiName: 'Contact', rows: 20 },
    { objectApiName: 'Order', rows: 90 },
  ];

  it('counts each record a duplicate rule may refuse once more, two hundred of an object at most', () => {
    const rules = new Map([
      ['Account', true],
      ['Contact', true],
      ['Order', false],
    ]);
    expect(cloneRuledRequests(objects, rules)).toBe(200 + 20);
  });

  it('counts the objects whose rules could not be read, and none where no rule watches', () => {
    expect(cloneRuledRequests(objects, undefined)).toBe(200 + 20 + 90);
    expect(
      cloneRuledRequests(objects, new Map(objects.map((object) => [object.objectApiName, false]))),
    ).toBe(0);
  });
});

describe('cloneRequestsEstimate', () => {
  const path = { threshold: 200, ...rules({ Account: false, Opportunity: false }) };

  it('counts the second pass: an update of each record of an object written without a lookup, 200 a call', () => {
    const accounts = [{ objectApiName: 'Account', rows: 600 }];
    // One job of fourteen calls, and what the run reads of the target as it
    // writes: its limits, who it writes as, the account's describe.
    expect(cloneRequestsEstimate(accounts, path)).toBe(14 + importRunReads(1));
    // Their parent account filled once they are all in: each update after a
    // read of what its accounts hold by then, and the target's clock once.
    expect(cloneRequestsEstimate(accounts, { ...path, secondPass: new Set(['Account']) })).toBe(
      14 + (3 + 3) + 1 + importRunReads(1),
    );
  });

  it('counts the reads of the roles the platform wrote with the opportunities, and their updates', () => {
    // 150 opportunities with their roles: one read of their roles, then one
    // REST call to give them the source's fields, after a read of what they
    // hold by then and one of the target's clock, besides the two inserts.
    expect(
      cloneRequestsEstimate(
        [
          { objectApiName: 'Opportunity', rows: 150 },
          { objectApiName: 'OpportunityContactRole', rows: 300 },
        ],
        { ...path, ...rules({ Opportunity: false, OpportunityContactRole: false }) },
      ),
    ).toBe(1 + 13 + (1 + 1 + 1) + 1 + importRunReads(2));
    // No roles to link without opportunities.
    expect(
      cloneRequestsEstimate([{ objectApiName: 'OpportunityContactRole', rows: 300 }], path),
    ).toBe(13 + 2 + importRunReads(1));
  });

  it('counts the reads of the tasks the target writes of emails, and their updates', () => {
    const rowsOf = (...names: string[]) =>
      names.map((objectApiName) => ({ objectApiName, rows: 150 }));
    const none = { ...path, ...rules({ EmailMessage: false, Task: false, Lead: false }) };
    const inserted = cloneRequestsEstimate(rowsOf('Lead', 'Task'), none);

    // Two reads that find them; then what they hold by then, their update, and the target's clock.
    expect(cloneRequestsEstimate(rowsOf('EmailMessage', 'Task'), none)).toBe(inserted + 2 + 3);
  });

  it('counts the reads of the relations the target makes with their contacts, and their updates', () => {
    const known = { ...path, ...rules({ AccountContactRelation: false, Account: false }) };
    const inserted = cloneRequestsEstimate([{ objectApiName: 'Account', rows: 150 }], known);
    // One read of those the target holds, one call of updates, and the clock they are held to.
    expect(
      cloneRequestsEstimate([{ objectApiName: 'AccountContactRelation', rows: 150 }], known),
    ).toBe(inserted + 1 + 1 + 1);
  });

  it('counts the reads of the contacts the platform writes with person accounts', () => {
    const contacts = [{ objectApiName: 'Contact', rows: 150 }];
    const inserted = cloneRequestsEstimate(contacts, path);
    expect(cloneRequestsEstimate(contacts, { ...path, personAccounts: true })).toBe(inserted + 1);
  });

  it('counts the reads of the currencies and of the standard price book, and the standard prices sent apart', () => {
    const accounts = [{ objectApiName: 'Account', rows: 150 }];
    const inserted = cloneRequestsEstimate(accounts, path);
    expect(cloneRequestsEstimate(accounts, { ...path, currencies: true })).toBe(
      inserted + CURRENCY_REQUESTS_MOST,
    );
    expect(cloneRequestsEstimate(accounts, { ...path, pricebooks: true })).toBe(inserted + 1);

    const known = { ...path, ...rules({ PricebookEntry: false, Account: false }) };
    const prices = (rows: number) => [{ objectApiName: 'PricebookEntry', rows }];
    // Fifty standard prices and a hundred others: two calls, where the
    // accounts take one.
    expect(cloneRequestsEstimate(prices(150), known)).toBe(
      cloneRequestsEstimate(accounts, known) + 1,
    );
    // Past the threshold, two jobs.
    expect(cloneRequestsEstimate(prices(600), known)).toBe(
      2 * importRequestsEstimate(prices(600), known) + importRunReads(1),
    );
  });

  it('counts the reads of the records outside the clone its own name', () => {
    const contacts = [
      { objectApiName: 'Contact', rows: 450 },
      { objectApiName: 'Account', rows: 450 },
    ];
    const inserted = cloneRequestsEstimate(contacts, path);
    expect(cloneRequestsEstimate(contacts, { ...path, namesOthers: new Set(['Contact']) })).toBe(
      inserted + 3,
    );
  });

  it('counts the status given back to the orders and contracts written as drafts', () => {
    const known = { ...path, ...rules({ Order: false, Account: false }) };
    const inserted = cloneRequestsEstimate([{ objectApiName: 'Account', rows: 150 }], known);
    // The read of the target's statuses, then one call of updates, after a read
    // of whether its orders are drafts still and one of the target's clock.
    expect(cloneRequestsEstimate([{ objectApiName: 'Order', rows: 150 }], known)).toBe(
      inserted + 1 + 2 + 1,
    );
  });

  it('counts what it reads of the target as it writes, which its records alone left out', () => {
    // The gate's reads of the limits, who the run writes as — the API's
    // root alone, as the org counts it —, the target's describe of each object,
    // read again as the run writes.
    const two = [
      { objectApiName: 'Account', rows: 2 },
      { objectApiName: 'Contact', rows: 2 },
    ];
    expect(cloneRequestsEstimate(two, path)).toBe(1 + 1 + (3 + 1 + 2));
    // And the read of the target's automation just before its gate.
    expect(cloneRequestsEstimate(two, { ...path, automationRead: 6 })).toBe(
      1 + 1 + (3 + 1 + 2) + 6,
    );
  });
});

describe('seedRunReads', () => {
  const object = (
    objectApiName: string,
    fieldRules: SeedTemplate['objects'][number]['fieldRules'] = [],
  ) => ({
    objectApiName,
    recordCount: 10,
    fieldRules,
    excludedFields: [],
    insertOrder: 0,
    batchSize: 200,
  });

  /** The target's limits as the run reads them from its gate on, at most. */
  const LIMITS = 3;

  it("counts the reads each run sends as it writes: the org's object list, a describe an object, who it writes as", () => {
    // The object list once, a describe of each, then jsforce's identity:
    // the API's root, the identity URL on the login host not counted.
    expect(seedRunReads({ objects: [object('Contact')] })).toBe(1 + 1 + 1 + LIMITS);
    expect(seedRunReads({ objects: [object('Account'), object('Contact')] })).toBe(
      1 + 2 + 1 + LIMITS,
    );
  });

  it('counts the two reads that type the org when the run reads them before it writes, as the command line does', () => {
    expect(seedRunReads({ objects: [object('Contact')] }, { typedFirst: true })).toBe(
      3 + LIMITS + 2,
    );
  });

  it('counts what the command line sent before its gate as it sent it, and the limits the gate reads', () => {
    // Counted live: what the org is, the contact's describe for its fields,
    // five reads of the target's automation; then the gate's read of the
    // limits. A run that typed the org has its reads among those it sent.
    expect(seedRunReads({ objects: [object('Contact')] }, { sentBefore: 7 })).toBe(3 + LIMITS + 7);
    expect(seedRunReads({ objects: [object('Contact')] }, { sentBefore: -3 })).toBe(3 + LIMITS);
  });

  it("counts the panel's read of the target's automation just before its gate, as the read says it sent it", () => {
    // The five queries the command line counted for the same seed, which
    // the panel, where nothing counts what a run sends, priced nowhere.
    expect(seedRunReads({ objects: [object('Contact')] }, { automationRead: 5 })).toBe(
      3 + LIMITS + 5,
    );
  });

  it("counts the describes the panel's gate read to cut the slices, beside the one the run reads again as it writes", () => {
    expect(seedRunReads({ objects: [object('Contact')] }, { slicesRead: 1 })).toBe(3 + LIMITS + 1);
  });

  it("counts the user's Marketing User box for a campaign, the parents a relation reads, and the standard price book", () => {
    expect(seedRunReads({ objects: [object('Campaign')] })).toBe(3 + 1 + 1 + LIMITS);
    const ids = Array.from({ length: 450 }, (_, i) => `parent-${i}`);
    const related = {
      objects: [object('Contact'), object('Case')],
      relations: [
        {
          childObject: 'Contact',
          lookupField: 'AccountId',
          parentObject: 'Account',
          parents: { kind: 'existing' as const, limit: 5_000 },
          distribution: { mode: 'perParent' as const, count: 1 },
        },
        {
          childObject: 'Case',
          lookupField: 'AccountId',
          parentObject: 'Account',
          parents: { kind: 'records' as const, ids },
          distribution: { mode: 'perParent' as const, count: 1 },
        },
      ],
    } as Pick<SeedTemplate, 'objects' | 'relations'>;
    // Three pages of 2,000 for 5,000 records the org holds, three queries
    // of 200 ids for 450.
    expect(seedRunReads(related)).toBe(1 + 2 + 1 + 3 + 3 + LIMITS);
    const priced = [
      object('PricebookEntry', [
        {
          fieldApiName: 'Pricebook2Id',
          fieldType: 'reference',
          ruleType: 'reference',
          config: { referenceObject: 'Pricebook2' },
        },
      ]),
    ];
    expect(seedRunReads({ objects: priced })).toBe(3 + 1 + LIMITS);
    // A seed that writes its own price book matches nothing.
    expect(seedRunReads({ objects: [object('Pricebook2'), ...priced] })).toBe(1 + 2 + 1 + LIMITS);
  });
});

describe('seedRequestsEstimate', () => {
  const contacts = (recordCount: number) => ({
    objects: [
      {
        objectApiName: 'Contact',
        recordCount,
        fieldRules: [],
        excludedFields: [],
        insertOrder: 0,
        batchSize: 200,
      },
    ],
  });

  it('prices no less than a seed of 600 contacts under the standard duplicate rule took live, six requests more than its dry run', () => {
    // On a scratch org: three REST calls, the query of the rules, and the
    // two reads that typed the org; counted four. The command line's price,
    // the org typed first, beside the reads both runs send as they write.
    const path = { ...rules({ Contact: true }), typedFirst: true };
    expect(seedWritesEstimate(contacts(600), path)).toBe(3 + 1);
    expect(seedRequestsEstimate(contacts(600), path)).toBe(3 + 1 + (1 + 1 + 1 + 2 + 3));
    expect(seedRequestsEstimate(contacts(600), path)).toBeGreaterThanOrEqual(6);
  });

  it('prices no less than a seed of 12,000 cases no rule watches took live, 42 requests more than its dry run', () => {
    // Two jobs, of 10,000 and 2,000; counted 29, at the cadence of deletes.
    const cases = {
      objects: contacts(12_000).objects.map((o) => ({ ...o, objectApiName: 'Case' })),
    };
    const path = { ...rules({ Case: false }), typedFirst: true };
    expect(seedWritesEstimate(cases, path)).toBe(46 + 19 + 1);
    expect(seedRequestsEstimate(cases, path)).toBeGreaterThanOrEqual(42);
  });

  describe('against every request a seed sent its target, counted call by call on a scratch org', () => {
    /**
     * Each seed as the command line ran it, its `--json` saying what it sent:
     * before its gate — what the org is (a run's alone), the object's
     * describe for its fields, the reads of the target's automation —, then
     * from the gate on — its read of the limits, who it writes as (the API's
     * root: the identity URL on the login host, which it counted then too,
     * the org does not), the object list, the describe again, the query of
     * the duplicate rules, and its writes.
     */
    const counted = [
      {
        name: '600 contacts a duplicate rule watches, sent in three REST calls',
        object: 'Contact',
        records: 600,
        watched: true,
        before: { run: 1 + 1 + 5, dryRun: 1 + 5 },
        fromGate: 1 + 1 + 1 + 1 + 1 + 3,
        // Priced ten, where it sent fifteen.
        sent: { run: 15, dryRun: 9 },
        price: { run: 17, dryRun: 18 },
      },
      {
        name: '12,000 cases no rule watches, sent as jobs of 10,000 and 2,000',
        object: 'Case',
        records: 12_000,
        watched: false,
        // Six reads of the automation: a case has assignment rules too.
        before: { run: 1 + 1 + 6, dryRun: 1 + 6 },
        // The job of 10,000 read its state 27 times, the job of 2,000 seven.
        fromGate: 1 + 1 + 1 + 1 + 1 + (3 + 27 + 3) + (3 + 7 + 3),
        // Priced 55, where it sent 59.
        sent: { run: 59, dryRun: 10 },
        price: { run: 80, dryRun: 81 },
      },
      {
        name: '600 cases no rule watches, sent as one job',
        object: 'Case',
        records: 600,
        watched: false,
        before: { run: 1 + 1 + 6, dryRun: 1 + 6 },
        fromGate: 1 + 1 + 1 + 1 + 1 + (3 + 4 + 3),
        // Priced 20, where it sent 23.
        sent: { run: 23, dryRun: 10 },
        price: { run: 29, dryRun: 30 },
      },
    ];

    it.each(counted)('prices $name at no less than it sent', (seed) => {
      const template = {
        objects: contacts(seed.records).objects.map((o) => ({ ...o, objectApiName: seed.object })),
      };
      const ruled = rules({ [seed.object]: seed.watched });
      expect(seed.before.run + seed.fromGate).toBe(seed.sent.run);
      // A run typed the org before its gate, among what it sent.
      const run = seedRequestsEstimate(template, { ...ruled, sentBefore: seed.before.run });
      expect(run).toBe(seed.price.run);
      expect(run).toBeGreaterThanOrEqual(seed.sent.run);
      // A dry run says what a run would send: the reads that type the org
      // beside what it sent itself.
      const dryRun = seedRequestsEstimate(template, {
        ...ruled,
        typedFirst: true,
        sentBefore: seed.before.dryRun,
      });
      expect(dryRun).toBe(seed.price.dryRun);
      expect(dryRun).toBeGreaterThanOrEqual(seed.sent.run);
      expect(dryRun).toBeGreaterThanOrEqual(seed.sent.dryRun);
    });
  });

  it('prices an insert past the threshold the run is given, not past 200 whatever it is', () => {
    const path = rules({ Contact: false });
    // Set to 500, 300 records go by REST; set to 100, 150 go as a job.
    expect(seedWritesEstimate(contacts(300), { ...path, bulkThreshold: 500 })).toBe(2);
    expect(seedWritesEstimate(contacts(150), { ...path, bulkThreshold: 100 })).toBe(3 + 7 + 3 + 1);
    expect(seedWritesEstimate(contacts(150), path)).toBe(1);
  });
});
