import { describe, it, expect, vi } from 'vitest';
import { DATA_STORAGE_NOT_TOLD, type ForgeTargetAutomation } from '@sandforge/shared';
import type { WriteConfirmation } from '../../core/precheck/ProductionGuard.js';
import { API_BUDGET_EXCEEDED, readApiBudget, readDataStorage } from '../forge/ForgeRunGate.js';
import { AUTOMATION_READ_MOST } from '../forge/TargetAutomationReader.js';
import { lateTieRequests } from '../forge/emailTasksAtTheGate.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryPermissionOrg } from '../../test/memoryPermissionOrg.js';
import { MemoryEmptyOrg } from '../../test/memoryEmptyOrg.js';
import { readAsOnce } from '../../core/metadata/readAs.js';
import {
  MuteRefusedError,
  muteForRun,
  muteOrgOf,
  type RunMute,
} from '../forge/AutomationMuteLease.js';
import {
  gateSyncWrite,
  measureSyncWrite,
  mutingSyncWriteGate,
  simulatedMute,
  syncGateStops,
  syncRequestsEstimate,
  syncRequestsPastTheGate,
  syncRunWrites,
  syncWriteGate,
  syncWritePlan,
  syncWritesOf,
  type SyncCountedWrite,
  type SyncWriteMeasures,
} from './SyncRunGate.js';
import { CURRENCY_REQUESTS_MOST } from '../../core/common/recordCurrencies.js';
import { columnGroups } from '../../core/common/wideRead.js';
import { ID_KEY_CHARACTERS, overwriteReadsOf, textKeyCharacters } from './syncOverwrites.js';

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
      duplicateRules: [],
    },
  ],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 4,
};

const QUIET: ForgeTargetAutomation = { ...WELCOME_FLOW, objects: [] };

/**
 * What a run reads of the target from its gate on, beside its writes, in its
 * own part: who it writes as (1), the limits (3), and the read of its
 * automation, which says it sent 4.
 */
const GATE_READS = 1 + 3 + QUIET.requests;

/**
 * The rows the target refuses of an object the run inserts, updates or
 * upserts, sent again, as the gate counts them: a call a pass, two passes
 * (`DataSync.retryRefused`), each call of an update or an upsert read first.
 */
const SENT_AGAIN = 2;

/** What a gate says of the emails of an org that withholds them: read, and no accord needed. */
const WITHHELD = { accepted: false, deliverability: 'withheld' } as const;

/** What the gate reads of a target with room, a quiet automation and a Developer Edition's emails. */
function measures(overrides: Partial<SyncWriteMeasures> = {}): SyncWriteMeasures {
  return {
    readStorage: async () => ({ maxMB: 5, remainingMB: 3 }),
    readApiBudget: async () => ({ max: 15_000, remaining: 14_000 }),
    readAutomation: async () => QUIET,
    readLimits: async () => ({
      SingleEmail: { max: 15, remaining: 12 },
      DailyWorkflowEmails: { max: 8_040, remaining: 8_040 },
    }),
    // An org that delivers none of the emails of its automation: no question.
    readDeliverability: async () => ({ reading: { level: 'withheld' }, requests: 2 }),
    emails: { target: 'TRAP', accepted: false },
    confirmAboveRecords: 2_000,
    ...overrides,
  };
}

/** A run that writes these objects, counted. */
function counted(objects: SyncCountedWrite['objects'], alreadyCopied = 0): SyncCountedWrite {
  return { objects, alreadyCopied };
}

describe('syncWritePlan', () => {
  it('measures the records the run creates, a person account at 4 KB, and no update or delete', () => {
    const plan = syncWritePlan(
      counted([
        { objectApiName: 'Account', operation: 'insert', rows: 20, personAccounts: 10 },
        { objectApiName: 'Contact', operation: 'upsert', rows: 30, personAccounts: 10 },
        { objectApiName: 'Case', operation: 'update', rows: 500 },
        { objectApiName: 'Lead', operation: 'delete', rows: 70 },
      ]),
    );

    expect(plan.objects.map((o) => [o.objectApiName, o.rows, o.storageBytes])).toEqual([
      ['Contact', 30, 20 * 2048],
      ['Account', 20, 10 * 2048 + 10 * 4096],
    ]);
    expect(plan.totalRows).toBe(50);
  });
});

describe('measureSyncWrite', () => {
  it('prices what copying the files of its records sends the target', async () => {
    const accounts = counted([{ objectApiName: 'Account', operation: 'insert', rows: 20 }]);
    const without = await measureSyncWrite(accounts, measures());
    const withFiles = await measureSyncWrite({ ...accounts, fileRequests: 60 }, measures());

    expect(withFiles.check.apiRequests!.estimate).toBe(without.check.apiRequests!.estimate + 60);
  });

  it('asks the target nothing for a run that writes nothing', async () => {
    const readStorage = vi.fn();
    const readApiBudget = vi.fn();
    const readAutomation = vi.fn();

    const { check } = await measureSyncWrite(
      counted([{ objectApiName: 'Account', operation: 'insert', rows: 0 }], 40),
      measures({ readStorage, readApiBudget, readAutomation }),
    );

    expect(check).toMatchObject({ total: 0, alreadyCopied: 40, verdict: 'writes', emails: [] });
    expect(check).not.toHaveProperty('alreadyLinked');
    const linked = await measureSyncWrite(
      {
        ...counted([{ objectApiName: 'Account', operation: 'insert', rows: 0 }], 40),
        alreadyLinked: 2,
      },
      measures({ readStorage, readApiBudget, readAutomation }),
    );
    expect(linked.check).toMatchObject({ alreadyCopied: 40, alreadyLinked: 2 });
    // The contact roles the run links to the platform's, told apart from what it writes.
    const roles = await measureSyncWrite(
      {
        ...counted([{ objectApiName: 'OpportunityContactRole', operation: 'insert', rows: 0 }]),
        rolesLinked: 1,
      },
      measures({ readStorage, readApiBudget, readAutomation }),
    );
    expect(roles.check).toMatchObject({ total: 0, rolesLinked: 1 });
    expect(roles.check).not.toHaveProperty('rolesByThePlatform');
    expect(roles.check).not.toHaveProperty('owedLookups');
    expect(roles.check).not.toHaveProperty('relationsLinked');
    // And the relations it makes with the contacts, told apart or at most.
    const relations = await measureSyncWrite(
      {
        ...counted([{ objectApiName: 'AccountContactRelation', operation: 'insert', rows: 0 }]),
        relationsLinked: 4,
        relationsByThePlatform: 2,
      },
      measures({ readStorage, readApiBudget, readAutomation }),
    );
    expect(relations.check).toMatchObject({ relationsLinked: 4, relationsByThePlatform: 2 });
    expect(relations.check).not.toHaveProperty('pricesLinked');
    // And the prices it links to the target's own.
    const prices = await measureSyncWrite(
      {
        ...counted([{ objectApiName: 'PricebookEntry', operation: 'insert', rows: 0 }]),
        pricesLinked: 3,
      },
      measures({ readStorage, readApiBudget, readAutomation }),
    );
    expect(prices.check).toMatchObject({ total: 0, pricesLinked: 3 });
    // And the contacts it writes with person accounts, none of them sent.
    const persons = await measureSyncWrite(
      {
        ...counted([{ objectApiName: 'Contact', operation: 'insert', rows: 0 }]),
        personContactsLinked: 70,
      },
      measures({ readStorage, readApiBudget, readAutomation }),
    );
    expect(persons.check).toMatchObject({ total: 0, objects: [], personContactsLinked: 70 });
    expect(persons.check).not.toHaveProperty('personAccountsUpdated');
    expect(readStorage).not.toHaveBeenCalled();
    expect(readApiBudget).not.toHaveBeenCalled();
    expect(readAutomation).not.toHaveBeenCalled();
  });

  it("reads the API requests on their own when a Standard User's limits leave out the storage", async () => {
    // A Standard User's `/limits` list DailyApiRequests and SingleEmail, and
    // no DataStorageMB: the run lost the budget with the storage, and said a
    // JSON dump of the schema's issues as the reason for both.
    const limits = vi.fn(async () => ({
      DailyApiRequests: { Max: 5_000_000, Remaining: 4_998_432 },
      SingleEmail: { Max: 5_000, Remaining: 5_000 },
    }));
    const transport = { request: limits };

    const { check } = await measureSyncWrite(
      counted([{ objectApiName: 'Account', operation: 'insert', rows: 21 }]),
      measures({
        readStorage: () => readDataStorage(transport),
        readApiBudget: () => readApiBudget(transport),
      }),
    );

    expect(check.storage).toEqual({
      verdict: 'unread',
      estimateMB: expect.any(Number) as unknown,
      unread: DATA_STORAGE_NOT_TOLD,
    });
    expect(check.apiRequests).toEqual({
      verdict: 'fits',
      estimate: 1 + SENT_AGAIN + GATE_READS,
      remaining: 4_998_432,
      max: 5_000_000,
    });
    // The storage it does not tell is asked about, as before.
    expect(check.verdict).toBe('asks');
  });

  it('reads the API requests with the storage when the storage was read, in one request', async () => {
    const readApiBudget = vi.fn();

    const { check } = await measureSyncWrite(
      counted([{ objectApiName: 'Account', operation: 'insert', rows: 21 }]),
      measures({
        readStorage: async () => ({
          maxMB: 5,
          remainingMB: 3,
          dailyApiRequests: { max: 15_000, remaining: 9_000 },
        }),
        readApiBudget,
      }),
    );

    expect(check.apiRequests).toMatchObject({ verdict: 'fits', remaining: 9_000 });
    expect(readApiBudget).not.toHaveBeenCalled();
  });

  it('writes without asking what fits, under the setting', async () => {
    const { check } = await measureSyncWrite(
      counted([{ objectApiName: 'Account', operation: 'insert', rows: 100 }]),
      measures(),
    );

    expect(check).toMatchObject({
      objects: [{ objectApiName: 'Account', rows: 100 }],
      total: 100,
      storage: { verdict: 'fits', maxMB: 5, remainingMB: 3 },
      verdict: 'writes',
    });
    expect(check.aboveRecords).toBeUndefined();
  });

  it('says beside what it counted that the source is read as a user without View All Data, and writes all the same', async () => {
    const source = new MemoryEmptyOrg([], { viewAllData: false });
    const gate = syncWriteGate(measures({ readAs: readAsOnce(source) }), {
      policy: 'refuse',
      org: 'TRAP',
      orgTier: 'development',
    });
    const write = counted([{ objectApiName: 'Account', operation: 'insert', rows: 100 }]);

    const check = await gate.measure(write);
    const held = await gate.hold(write);

    expect(check).toMatchObject({ readAs: { viewAllData: false }, verdict: 'writes' });
    expect(held.check.readAs).toEqual({ viewAllData: false });
    expect(held.answer.go).toBe(true);
    // Read once for the gate, whatever measured the run.
    expect(source.requestsSent()).toBe(1);
  });

  it('says how the source is read of a run that writes nothing too: what the user cannot see is not counted', async () => {
    const { check } = await measureSyncWrite(
      counted([{ objectApiName: 'Account', operation: 'insert', rows: 0 }]),
      measures({ readAs: readAsOnce(new MemoryEmptyOrg([], { viewAllData: false })) }),
    );

    expect(check).toMatchObject({ total: 0, readAs: { viewAllData: false }, verdict: 'writes' });
  });

  it('says the permissions were not read when the read fails, and goes on as it would have', async () => {
    const { check } = await measureSyncWrite(
      counted([{ objectApiName: 'Account', operation: 'insert', rows: 100 }]),
      measures({
        readAs: async () => {
          throw new Error('socket hang up');
        },
      }),
    );

    expect(check).toMatchObject({ readAs: { unread: 'socket hang up' }, verdict: 'writes' });
  });

  it('says nothing of how the source is read where nothing read it', async () => {
    const { check } = await measureSyncWrite(
      counted([{ objectApiName: 'Account', operation: 'insert', rows: 100 }]),
      measures(),
    );

    expect(check).not.toHaveProperty('readAs');
  });

  it('counts what an update or an upsert may write over with the rest against the setting, and says it apart', async () => {
    const confirm = vi.fn(async (_question: WriteConfirmation) => 'confirmed' as const);
    const measured = await measureSyncWrite(
      counted([
        { objectApiName: 'Account', operation: 'upsert', rows: 1_500 },
        { objectApiName: 'Case', operation: 'update', rows: 600 },
        { objectApiName: 'Lead', operation: 'insert', rows: 10 },
      ]),
      measures({ readStorage: async () => ({ maxMB: 500, remainingMB: 400 }) }),
    );

    expect(measured.check).toMatchObject({
      total: 2_110,
      overwrites: 2_100,
      aboveRecords: 2_000,
      verdict: 'asks',
    });
    await gateSyncWrite(measured, {
      policy: 'ask',
      org: 'TRAP',
      orgTier: 'development',
      confirm,
    });
    expect(confirm.mock.calls[0][0]).toMatchObject({ total: 2_110, overwrites: 2_100 });

    const inserts = await measureSyncWrite(
      counted([{ objectApiName: 'Lead', operation: 'insert', rows: 10 }]),
      measures(),
    );
    expect(inserts.check.overwrites).toBeUndefined();
  });

  it('is refused past the storage the target has left', async () => {
    // A Quick Sync of 3 000 contacts into a Developer Edition of 5 MB.
    const { check } = await measureSyncWrite(
      counted([{ objectApiName: 'Contact', operation: 'insert', rows: 3_000 }]),
      measures({ readStorage: async () => ({ maxMB: 5, remainingMB: 4 }) }),
    );

    expect(check.storage).toMatchObject({ verdict: 'exceeds', remainingMB: 4 });
    expect(check.verdict).toBe('refused');
  });

  it('asks past the setting, near the storage, or when the storage could not be read', async () => {
    const above = await measureSyncWrite(
      counted([{ objectApiName: 'Case', operation: 'update', rows: 2_500 }]),
      measures(),
    );
    const near = await measureSyncWrite(
      // 2.34 MB: past 80 % of the 3 MB said, the half MB of its rounding set aside.
      counted([{ objectApiName: 'Account', operation: 'insert', rows: 1_200 }]),
      measures(),
    );
    const unread = await measureSyncWrite(
      counted([{ objectApiName: 'Account', operation: 'insert', rows: 10 }]),
      measures({
        readStorage: async () => {
          throw new Error('INSUFFICIENT_ACCESS');
        },
      }),
    );

    expect(above.check).toMatchObject({ aboveRecords: 2_000, verdict: 'asks' });
    expect(near.check).toMatchObject({ storage: { verdict: 'near' }, verdict: 'asks' });
    expect(unread.check).toMatchObject({
      storage: { verdict: 'unread', unread: 'INSUFFICIENT_ACCESS' },
      verdict: 'asks',
    });
  });

  it("counts the emails the target's flows send as the records go in, against what is left today", async () => {
    const { check } = await measureSyncWrite(
      counted([
        { objectApiName: 'Account', operation: 'insert', rows: 5 },
        { objectApiName: 'Contact', operation: 'insert', rows: 20 },
      ]),
      measures({ readAutomation: async () => WELCOME_FLOW }),
    );

    // A Developer Edition counts a flow's single emails against its workflow
    // emails too, as the trap took them.
    expect(check.emails).toEqual([
      {
        limit: 'SingleEmail',
        emails: 40,
        verdict: 'exceeds',
        remaining: 12,
        max: 15,
        objects: [{ objectApiName: 'Contact', perRecord: 2 }],
      },
      {
        limit: 'DailyWorkflowEmails',
        emails: 40,
        verdict: 'fits',
        remaining: 8_040,
        max: 8_040,
        objects: [{ objectApiName: 'Contact', perRecord: 2 }],
      },
    ]);
    expect(check.verdict).toBe('asks');
  });

  it('carries the integrations of a sandbox that still name production, which what runs may call, and asks nothing more', async () => {
    const endpoints = {
      productionHosts: ['acme.my.salesforce.com', 'login.salesforce.com'],
      found: [
        {
          source: 'namedCredential' as const,
          name: 'Prod_Org',
          url: 'https://acme.my.salesforce.com/services',
          host: 'acme.my.salesforce.com',
          why: 'myDomain' as const,
        },
      ],
    };
    const written = counted([{ objectApiName: 'Contact', operation: 'insert', rows: 20 }]);
    const { check } = await measureSyncWrite(
      written,
      measures({ readAutomation: async () => ({ ...WELCOME_FLOW, endpoints }) }),
    );
    const { check: without } = await measureSyncWrite(
      written,
      measures({ readAutomation: async () => WELCOME_FLOW }),
    );

    expect(check.endpoints).toBe(endpoints);
    expect(check.verdict).toBe(without.verdict);
    expect(without.endpoints).toBeUndefined();
  });

  it("says the target's automation could not be read rather than counting no email", async () => {
    const { check } = await measureSyncWrite(
      counted([{ objectApiName: 'Contact', operation: 'insert', rows: 20 }]),
      measures({
        readAutomation: async () => {
          throw new Error('timed out');
        },
      }),
    );

    expect(check.emails).toEqual([]);
    expect(check.emailsUnread).toBe("the target's automation: timed out");
    expect(check.verdict).toBe('asks');
  });

  it("asks, saying why, when the target's flows could not be read: their emails were not counted", async () => {
    // The rest of the automation read, the flows refused: the count left
    // their emails out with no word, and a run past the target's fifteen
    // emails a day went on without a question.
    const { check } = await measureSyncWrite(
      counted([{ objectApiName: 'Contact', operation: 'insert', rows: 20 }]),
      measures({
        readAutomation: async () => ({
          ...QUIET,
          unread: [{ part: 'flows', reason: 'INVALID_TYPE: sObject type FlowDefinitionView' }],
        }),
      }),
    );

    expect(check.emails).toEqual([]);
    expect(check.emailsUnread).toBe(
      "the target's flows: INVALID_TYPE: sObject type FlowDefinitionView",
    );
    expect(check.verdict).toBe('asks');
  });

  it('asks, naming it, when a flow that fires on the inserts had its definition left unread: its emails were not counted', async () => {
    // Past the read's bound, or refused, a flow's start condition and actions
    // are not read: it was counted as sending nothing, and a run of contacts
    // went on without a question whatever it sent.
    const notRead: ForgeTargetAutomation = {
      ...WELCOME_FLOW,
      objects: [
        {
          objectApiName: 'Contact',
          flows: [
            {
              ...WELCOME_FLOW.objects[0].flows[0],
              apiName: 'Contact_Nurture',
              label: 'Contact nurture',
              condition: 'notRead',
              messages: [],
            },
          ],
          triggers: [],
        },
      ],
      conditionsNotRead: 1,
    };

    const { check } = await measureSyncWrite(
      counted([{ objectApiName: 'Contact', operation: 'insert', rows: 3 }]),
      measures({ readAutomation: async () => notRead }),
    );

    expect(check.emails).toEqual([]);
    expect(check.emailsUnread).toBe('the definition of Contact nurture on Contact');
    expect(check.verdict).toBe('asks');
  });

  it('asks when the target would not say what it has left of a daily email limit its flows send against', async () => {
    const { check } = await measureSyncWrite(
      counted([{ objectApiName: 'Contact', operation: 'insert', rows: 2 }]),
      measures({
        readAutomation: async () => WELCOME_FLOW,
        readLimits: async () => {
          throw new Error('INSUFFICIENT_ACCESS');
        },
      }),
    );

    expect(check.emails).toEqual([
      {
        limit: 'SingleEmail',
        emails: 4,
        verdict: 'unread',
        objects: [{ objectApiName: 'Contact', perRecord: 2 }],
        unread: 'INSUFFICIENT_ACCESS',
      },
    ]);
    expect(check.verdict).toBe('asks');
  });
});

describe('the API requests of a run, priced as its writer sends them', () => {
  /** What the target runs, a standard duplicate rule watching each of `ruled`. */
  const ruledBy = (...ruled: string[]): ForgeTargetAutomation => ({
    ...QUIET,
    objectsRead: ['Account', 'Contact', 'Lead'],
    objects: ruled.map((objectApiName) => ({
      objectApiName,
      flows: [],
      triggers: [],
      duplicateRules: [{ name: 'Standard rule', developerName: 'Standard_Rule' }],
    })),
  });
  const estimateOf = async (
    objects: SyncCountedWrite['objects'],
    overrides: Partial<SyncWriteMeasures> = {},
  ): Promise<number> => {
    // The run's own part, its writes alone: an automation that could not be
    // read has its deliverability read besides, and a command line that has
    // sent the target nothing before its gate prices no read beside them.
    const { api } = await measureSyncWrite(
      counted(objects),
      measures({ sentBefore: () => 0, ...overrides }),
    );
    return api.parts?.run ?? api.estimate;
  };

  it('prices an object past the Bulk API threshold as the job its writer opens, and what a duplicate rule refused in it again by REST', async () => {
    // 201 contacts went as one job of thirteen calls, and what the
    // standard rule refused in it went again in two REST calls: counted
    // two, a REST call per 200 rows.
    // Beside them, the rows the target refused sent again, a call a pass.
    const contacts = [{ objectApiName: 'Contact', operation: 'insert' as const, rows: 201 }];
    expect(await estimateOf(contacts, { readAutomation: async () => ruledBy('Contact') })).toBe(
      13 + 2 + SENT_AGAIN,
    );
    // No rule watches them: the job alone.
    expect(await estimateOf(contacts)).toBe(13 + SENT_AGAIN);
    // The rules not read: every row may go again.
    expect(
      await estimateOf(contacts, {
        readAutomation: async () => Promise.reject(new Error('INSUFFICIENT_ACCESS')),
      }),
    ).toBe(13 + 2 + SENT_AGAIN);
  });

  it('sends nothing of a delete again, and prices each object by its own batch size under the threshold', async () => {
    expect(
      await estimateOf([{ objectApiName: 'Contact', operation: 'delete', rows: 600 }], {
        readAutomation: async () => ruledBy('Contact'),
      }),
    ).toBe(14);
    // Four calls of fifty accounts, one of 150 contacts: what is read before
    // each is priced past the gate (`syncRequestsPastTheGate`).
    expect(
      syncRequestsEstimate(
        [
          { objectApiName: 'Account', operation: 'upsert', rows: 200, batchSize: 50 },
          { objectApiName: 'Contact', operation: 'update', rows: 150 },
        ],
        {},
      ),
    ).toBe(4 + 1);
  });

  it('prices what finds the tasks the platform writes for the emails, and gives them their fields', async () => {
    const emails = { objectApiName: 'EmailMessage', operation: 'insert' as const, rows: 150 };
    const relations = {
      objectApiName: 'EmailMessageRelation',
      operation: 'insert' as const,
      rows: 200,
    };
    const tasks = { objectApiName: 'Task', operation: 'insert' as const, rows: 180 };
    const apart = await Promise.all(
      [[emails, relations], [tasks]].map(async (objects) => estimateOf(objects)),
    );
    // The call of the tasks that go before the emails naming them; which task
    // each email names, those tasks; of the people, the emails tied to them,
    // the task each of these names, their tasks, and which email names those;
    // one update, what is read before it, and the describe of the tasks for
    // that read; what someone typed in them since, and the target's clock.
    expect(await estimateOf([emails, relations, tasks])).toBe(
      apart[0] +
        apart[1] +
        1 +
        2 +
        4 +
        1 +
        overwriteReadsOf([180], { characters: ID_KEY_CHARACTERS, wide: true }) +
        1 +
        (1 + 1),
    );

    const { check } = await measureSyncWrite(
      { ...counted([emails, relations, tasks]), tasksByThePlatform: 180 },
      measures(),
    );
    expect(check).toMatchObject({ total: 530, tasksByThePlatform: 180 });
  });

  it('counts what the tasks of the emails an earlier run copied, tied by this one, ask for', async () => {
    const relations = {
      objectApiName: 'EmailMessageRelation',
      operation: 'insert' as const,
      rows: 250,
    };
    const { check, api } = await measureSyncWrite(
      { ...counted([relations]), emailsTiedLate: 120 },
      measures(),
    );

    const none = await measureSyncWrite(counted([relations]), measures());

    expect(check).toMatchObject({ total: 250, emailsTiedLate: 120 });
    expect(none.check).not.toHaveProperty('emailsTiedLate');
    expect(api.estimate - none.api.estimate).toBe(lateTieRequests(120, 250));
  });

  it("prices by the threshold the run's writer is given: set to 500, 300 records go by REST", async () => {
    const accounts = [{ objectApiName: 'Account', operation: 'insert' as const, rows: 300 }];
    expect(await estimateOf(accounts, { bulkThreshold: 500 })).toBe(2 + SENT_AGAIN);
    expect(await estimateOf(accounts)).toBe(3 + 7 + 3 + SENT_AGAIN);
  });

  it('counts apart the records it inserts that a duplicate rule may refuse, each sent again on its own, 200 an object at most', async () => {
    const written: SyncCountedWrite['objects'] = [
      { objectApiName: 'Account', operation: 'insert', rows: 30 },
      { objectApiName: 'Contact', operation: 'insert', rows: 1000 },
      { objectApiName: 'Lead', operation: 'upsert', rows: 40 },
    ];
    const priced = async (
      readAutomation: SyncWriteMeasures['readAutomation'],
      objects = written,
    ): Promise<Awaited<ReturnType<typeof measureSyncWrite>>> =>
      measureSyncWrite(counted(objects), measures({ readAutomation }));

    // An upsert is not sent so, whatever watches its object.
    const { api, check } = await priced(async () => ruledBy('Contact', 'Lead'));
    expect(api.parts?.duplicates).toBe(200);
    expect(check.apiRequests?.parts).toMatchObject({ duplicates: 200 });
    expect(api.estimate).toBe((api.parts?.run ?? 0) + 200);
    // Rules that could not be read may refuse any of them.
    const unread = await priced(async () => Promise.reject(new Error('INSUFFICIENT_ACCESS')));
    expect(unread.api.parts?.duplicates).toBe(30 + 200);
    // No rule watches them.
    expect((await priced(async () => ruledBy())).api.parts).toBeUndefined();
    const lead = await priced(async () => ruledBy('Lead'), [written[2]]);
    expect(lead.api.parts).toBeUndefined();
  });

  it('never refuses a run for the records a duplicate rule may refuse: past what is left, it is judged without them', async () => {
    const contacts = [{ objectApiName: 'Contact', operation: 'insert' as const, rows: 150 }];
    const left = (remaining: number): Partial<SyncWriteMeasures> => ({
      readAutomation: async () => ruledBy('Contact'),
      readStorage: async () => Promise.reject(new Error('INSUFFICIENT_ACCESS')),
      readApiBudget: async () => ({ max: 15_000, remaining }),
    });
    const { check } = await measureSyncWrite(counted(contacts), measures(left(100)));

    expect(check.verdict).not.toBe('refused');
    expect(check.apiRequests?.estimate).toBeLessThan(100);
    expect(check.apiRequests?.parts?.duplicates ?? 0).toBe(0);
  });
});

describe("the command line's read after a Sync run, priced at its gate", () => {
  const accounts = counted([{ objectApiName: 'Account', operation: 'insert', rows: 20 }]);

  it('prices the read as its observe part, which the panel does not have', async () => {
    const { api, check } = await measureSyncWrite(accounts, measures({ observe: 30 }));
    const panel = await measureSyncWrite(accounts, measures());

    expect(api.parts?.observe).toBe(30);
    expect(check.apiRequests?.estimate).toBe((panel.check.apiRequests?.estimate ?? 0) + 30);
    expect(panel.api.parts?.observe).toBeUndefined();
    expect(check.apiRequests).not.toHaveProperty('observeSkipped');
  });

  it('lets the run through without the read when only the read takes it past what is left', async () => {
    const panel = await measureSyncWrite(accounts, measures());
    const own = panel.check.apiRequests?.estimate ?? 0;
    const tight = { readApiBudget: async () => ({ max: 15_000, remaining: own + 10 }) };
    const stored = { readStorage: async () => Promise.reject(new Error('INSUFFICIENT_ACCESS')) };

    const { check } = await measureSyncWrite(
      accounts,
      measures({ observe: 30, ...tight, ...stored }),
    );

    expect(check.verdict).not.toBe('refused');
    expect(check.apiRequests).toMatchObject({ estimate: own, observeSkipped: true });
  });
});

describe('what a run sends its target from its gate on, beside its writes', () => {
  const ID = { characters: 20, wide: false };

  it('prices the clock of the target, asked once a run, where it holds an update to what it read of its records', () => {
    const accounts = { objectApiName: 'Account', operation: 'update' as const, overwriteKey: ID };
    const compared = { objectApiName: 'Account', rows: 10, key: ID, fields: ['Name'] };
    const objects = [{ ...accounts, rows: 10 }];
    const owed = [10, 20].map((rows) => ({ objectApiName: 'Contact', rows, batchSize: 200 }));
    const pricedOf = (
      counted: Parameters<typeof syncRequestsPastTheGate>[0],
      compares: Array<typeof compared> = [],
    ): number => syncRequestsPastTheGate(counted, { compares });

    // The read of the target's accounts, and the clock.
    expect(pricedOf({ objects }, [compared]) - pricedOf({ objects })).toBe(1 + 1);
    // Of each object owed a lookup, a read, the update, what is read before
    // it and that again without its dates; the clock once for the two, and
    // what tells whether the run's user reads encrypted fields.
    expect(pricedOf({ objects: [], owedLookups: owed })).toBe(2 * (1 + 1 + 2) + 1 + 1);
  });

  it('prices the reads of the key of an object matched on fields, a statement for 200 rows', () => {
    const keyed = (rows: number) => [
      {
        objectApiName: 'Product2',
        operation: 'upsert' as const,
        rows,
        overwriteKey: ID,
        matchKeyed: true as const,
      },
    ];
    const unkeyed = (rows: number) => [{ ...keyed(rows)[0], matchKeyed: undefined }];

    expect(
      syncRequestsPastTheGate({ objects: keyed(201) }, {}) -
        syncRequestsPastTheGate({ objects: unkeyed(201) }, {}),
    ).toBe(2);
    expect(
      syncRequestsPastTheGate({ objects: keyed(200) }, {}) -
        syncRequestsPastTheGate({ objects: unkeyed(200) }, {}),
    ).toBe(1);
  });

  it('prices what an upsert asks of the parents its key names', () => {
    const contacts = {
      objectApiName: 'Contact',
      operation: 'upsert' as const,
      rows: 201,
      overwriteKey: ID,
      matchKeyed: true as const,
    };
    expect(
      syncRequestsPastTheGate({ objects: [{ ...contacts, keyParentReads: 2 }] }, {}) -
        syncRequestsPastTheGate({ objects: [contacts] }, {}),
    ).toBe(2);
  });

  it('prices what it asks of the lookups of an object: a statement for 200 rows, one an object of each lookup at the least', () => {
    const added = (objectApiName: string, rows: number, lookupsAsked: number[]): number => {
      const object = { objectApiName, operation: 'insert' as const, rows };
      return (
        syncRequestsPastTheGate({ objects: [{ ...object, lookupsAsked }] }, {}) -
        syncRequestsPastTheGate({ objects: [object] }, {})
      );
    };

    expect(added('Case', 622, [1])).toBe(4);
    expect(added('Case', 3, [1, 1, 2])).toBe(4);
    // Those the target takes whatever they name, each asked of every record.
    expect(added('EmailMessage', 622, [1, 1, 2])).toBe(13);
  });

  it('prices once the list of the objects of the target, which tells its custom ones apart', () => {
    const added = (operation: 'insert' | 'delete', rows: number): number => {
      const priced = (listed: { keyPrefixesAsked?: true }): number =>
        syncRequestsPastTheGate(
          {
            objects: ['Task', 'Event'].map((objectApiName) => ({
              objectApiName,
              operation,
              rows,
              lookupsAsked: [2],
              ...listed,
            })),
          },
          {},
        );
      return priced({ keyPrefixesAsked: true }) - priced({});
    };

    expect(added('insert', 3)).toBe(1);
    expect(added('insert', 0)).toBe(0);
    // A delete carries no lookup.
    expect(added('delete', 3)).toBe(0);
  });

  it('prices the read of what the records it updates keep of the fields set only at creation', () => {
    const lots = { objectApiName: 'Lot__c', operation: 'update' as const, rows: 949 };
    const added = (createOnlyRead: 'each' | 'refused'): number =>
      syncRequestsPastTheGate({ objects: [{ ...lots, createOnlyRead }] }, {}) -
      syncRequestsPastTheGate({ objects: [lots] }, {});

    expect(added('each')).toBe(5);
    // Of those an upsert is refused for one, at its floor: more exceed it.
    expect(added('refused')).toBe(1);
  });

  it('prices, before each call that writes over records, the reads of what it writes over, by its key', () => {
    // 600 accounts updated by id: one Bulk API job, read in four statements
    // of 181 before it; the rows a duplicate rule may have refused in it sent
    // again in three calls of 200, each read in two; the rows the target
    // refused sent again, a call a pass, each read first; once more without
    // the stamps; and whether the run's user reads encrypted fields.
    const updated = [
      { objectApiName: 'Account', operation: 'update' as const, rows: 600, overwriteKey: ID },
    ];
    expect(syncRequestsPastTheGate({ objects: updated }, {})).toBe(
      4 + 3 * 2 + SENT_AGAIN * 2 + 1 + 1,
    );
    // No rule watches them: the job's reads alone, and what is sent again.
    expect(
      syncRequestsPastTheGate(
        { objects: updated },
        { duplicateRules: new Map([['Account', false]]) },
      ),
    ).toBe(4 + SENT_AGAIN * 2 + 1 + 1);
    // An upsert by an external id of 80 characters: 47 a statement.
    expect(
      syncRequestsPastTheGate(
        {
          objects: [
            {
              objectApiName: 'Account',
              operation: 'upsert',
              rows: 100,
              overwriteKey: { characters: 82, wide: false },
            },
          ],
        },
        {},
      ),
    ).toBe(3 + SENT_AGAIN * 2 + 1 + 1);
    // An insert and a delete write over nothing; the insert sends again
    // what the target refused, the delete nothing.
    expect(
      syncRequestsPastTheGate(
        {
          objects: [
            { objectApiName: 'Account', operation: 'insert', rows: 600 },
            { objectApiName: 'Contact', operation: 'delete', rows: 600 },
          ],
        },
        {},
      ),
    ).toBe(SENT_AGAIN);
  });

  it('measures the lookups earlier runs left owed with what the run writes, as updates that fire', async () => {
    const readAutomation = vi.fn(async () => QUIET);
    const owing: SyncCountedWrite = {
      ...counted([
        { objectApiName: 'Account', operation: 'insert', rows: 0, batchSize: 200 },
        { objectApiName: 'Contact', operation: 'insert', rows: 2 },
      ]),
      owedLookups: [{ objectApiName: 'Account', rows: 250, batchSize: 200 }],
    };

    const { check } = await measureSyncWrite(owing, measures({ readAutomation }));

    expect(check).toMatchObject({
      objects: [
        { objectApiName: 'Account', rows: 250 },
        { objectApiName: 'Contact', rows: 2 },
      ],
      total: 252,
      overwrites: 250,
      owedLookups: 250,
    });
    expect(readAutomation.mock.calls[0]).toEqual([expect.arrayContaining(['Account', 'Contact'])]);
    expect(syncWritesOf(owing)('Account', 'update')).toBe(true);
    // Two calls of two hundred at most, each read first by the run; the
    // keeper's reads of what they write over, 181 ids a statement, once more
    // without the stamps; whether its user reads encrypted fields; and the
    // target's clock, for the updates held to what they read.
    const { owedLookups, ...without } = owing;
    expect(owedLookups).toHaveLength(1);
    expect(syncRequestsPastTheGate(owing, {}) - syncRequestsPastTheGate(without, {})).toBe(
      2 * 2 + (2 + 1 + 1) + 1 + 1,
    );
  });

  it('prices the roles the platform wrote with the opportunities created with a contact: read, then given the rows’ fields', () => {
    const objects = [
      { objectApiName: 'Opportunity', operation: 'insert' as const, rows: 300 },
      {
        objectApiName: 'OpportunityContactRole',
        operation: 'insert' as const,
        rows: 250,
        overwriteKey: ID,
      },
    ];
    // 300 roles at most, 50 the gate linked already: read 200 opportunities
    // a statement, updated in two calls of 200 and 100, each read first as
    // any update — two statements, then one —, once more without the stamps,
    // and whether encrypted fields read in clear; what someone gave them
    // since, read before each call, with the target's clock; and of the
    // opportunities and the roles inserted, what the target refused sent again.
    expect(syncRequestsPastTheGate({ objects, rolesLinked: 50 }, {})).toBe(
      2 + 2 + (2 + 1 + 1) + 1 + (2 + 1) + 2 * SENT_AGAIN,
    );
  });

  it('prices the relations the platform made with the contacts: read, then given the rows’ fields', () => {
    const objects = [
      {
        objectApiName: 'AccountContactRelation',
        operation: 'insert' as const,
        rows: 250,
        overwriteKey: ID,
      },
    ];
    // 300 relations, 50 the gate told linked: any of their contacts may be
    // one the target holds. Read 200 contacts a statement, updated in two
    // calls, each read first as any update, once more without the stamps,
    // whether encrypted fields read in clear, and the target's clock.
    expect(syncRequestsPastTheGate({ objects, relationsLinked: 50 }, {})).toBe(
      2 + 2 + (2 + 1 + 1) + 1 + 1 + SENT_AGAIN,
    );
    // 250 prices the target holds: two calls refused, two reads of them.
    expect(syncRequestsPastTheGate({ objects: [], pricesLinked: 250 }, {})).toBe(2 + 2);
  });

  it('counts the person accounts a run of contacts updates as an update of Account, their emails, requests and values kept with it', async () => {
    // An upsert of contacts alone, every one of a person account: none of
    // them is sent, and their accounts are written. Counted nowhere, the run
    // asked nothing about 300 accounts it wrote over.
    const read: string[][] = [];
    const { check, plan } = await measureSyncWrite(
      {
        ...counted([{ objectApiName: 'Contact', operation: 'upsert', rows: 0 }]),
        personContactsLinked: 300,
        personAccountsUpdated: { rows: 300, batchSize: 100 },
      },
      measures({
        readAutomation: async (objects) => {
          read.push([...objects]);
          return QUIET;
        },
      }),
    );

    expect(check).toMatchObject({
      objects: [{ objectApiName: 'Account', rows: 300 }],
      total: 300,
      overwrites: 300,
      personContactsLinked: 300,
      personAccountsUpdated: 300,
    });
    expect(plan.totalRows).toBe(0);
    expect(read[0]).toEqual(['Account']);
  });

  it('prices the reads that say which contact the target holds with each person account', () => {
    const objects = [{ objectApiName: 'Contact', operation: 'insert' as const, rows: 1 }];
    // And the target's clock, for the update that gives their accounts what they lack.
    expect(syncRequestsPastTheGate({ objects, personContactsLinked: 201 }, {})).toBe(
      2 + 1 + SENT_AGAIN,
    );
    // And of the contacts its records name that it does not read.
    expect(syncRequestsPastTheGate({ objects, personContactsNamed: 401 }, {})).toBe(3 + SENT_AGAIN);
  });

  it('prices the reads of whom the relations of emails name, and of those the target holds', () => {
    const relations = {
      objectApiName: 'EmailMessageRelation',
      operation: 'insert' as const,
      rows: 250,
    };
    // Two statements of 200 ids for whom they name, one more for each other
    // object of the three, two for the relations of their emails, and two for
    // the addresses of those emails.
    expect(syncRequestsPastTheGate({ objects: [relations] }, {})).toBe(
      SENT_AGAIN + (2 + 2) + 2 + 2,
    );
    // Their address left out of the run, that of whom they name is read too.
    expect(syncRequestsPastTheGate({ objects: [{ ...relations, addressLeftOut: true }] }, {})).toBe(
      SENT_AGAIN + (2 + 2) + 2 + 2 + (2 + 2),
    );
    // An update creates no relation: nothing is looked up.
    const updated = { ...relations, operation: 'update' as const, overwriteKey: ID };
    const others = { ...updated, objectApiName: 'Case' };
    expect(syncRequestsPastTheGate({ objects: [updated] }, {})).toBe(
      syncRequestsPastTheGate({ objects: [others] }, {}),
    );
  });

  it('prices the updates that set the lookups a write left out once its rows are in, each call read first', () => {
    // 150 accounts inserted 50 a call. Each naming its parent among them, an
    // update of them sets it once they are in, in calls of 50, each read
    // first in a statement, once more without the stamps, and whether the
    // run's user reads encrypted fields; then, once for the two hundred, which
    // lookups are still empty, and the target's clock.
    const inserted = {
      objectApiName: 'Account',
      operation: 'insert' as const,
      rows: 150,
      batchSize: 50,
    };
    expect(syncRequestsPastTheGate({ objects: [inserted] }, {})).toBe(SENT_AGAIN);
    expect(
      syncRequestsPastTheGate({ objects: [{ ...inserted, lookupPasses: { within: 150 } }] }, {}),
    ).toBe(SENT_AGAIN + 3 + (3 + 1) + 1 + (1 + 1));
    // Each naming a contact written after them, in a cycle: set once the
    // contacts are in, those at a contact the run has no copy of in a send
    // of their own, a call at the least.
    expect(
      syncRequestsPastTheGate({ objects: [{ ...inserted, lookupPasses: { cycle: 150 } }] }, {}),
    ).toBe(SENT_AGAIN + 4 + (4 + 1) + 1 + (2 + 1));
    // Both: two passes, each read first.
    expect(
      syncRequestsPastTheGate(
        { objects: [{ ...inserted, lookupPasses: { within: 150, cycle: 150 } }] },
        {},
      ),
    ).toBe(SENT_AGAIN + 3 + (3 + 1) + 4 + (4 + 1) + 1 + (1 + 2 + 1));
    // 600, past the Bulk API threshold: by calls all the same, a job taking
    // no date to be held to.
    expect(
      syncRequestsPastTheGate(
        { objects: [{ ...inserted, rows: 600, lookupPasses: { within: 600 } }] },
        {},
      ),
    ).toBe(SENT_AGAIN + 12 + (12 + 1) + 1 + (3 + 1));
    // 3,000 go as one job, each two hundred looked at right before it, and
    // what a duplicate rule may have refused in it is sent again in fifteen
    // calls of 200, each read first.
    expect(
      syncRequestsPastTheGate(
        { objects: [{ ...inserted, rows: 3_000, lookupPasses: { within: 3_000 } }] },
        {},
      ),
    ).toBe(SENT_AGAIN + 16 + (17 + 15 * 2 + 1) + 1 + (15 + 1));
  });

  it('prices what the lookups set later held in the records an upsert or an update writes over, a read a call at most', () => {
    const passes = (operation: 'insert' | 'upsert' | 'update', within: number): number => {
      const written = { objectApiName: 'Account', operation, rows: 150, batchSize: 50 };
      return (
        syncRequestsPastTheGate({ objects: [{ ...written, lookupPasses: { within } }] }, {}) -
        syncRequestsPastTheGate({ objects: [written] }, {})
      );
    };
    // Created, no record held anything before; the update that sets them is
    // read the same, less what an insert alone counts once for the run.
    const once = 1;
    expect(passes('upsert', 150)).toBe(passes('insert', 150) - once + 3);
    expect(passes('update', 150)).toBe(passes('insert', 150) - once + 3);
    // Two rows wait for one, in two calls at most.
    expect(passes('upsert', 2)).toBe(passes('insert', 2) - once + 2);
  });

  it('prices the emails an upsert writes over by calls of two hundred, which those that name their task go by', () => {
    const past = (objectApiName: string) =>
      syncRequestsPastTheGate(
        { objects: [{ objectApiName, operation: 'upsert', rows: 3_000 }] },
        { duplicateRules: new Map([[objectApiName, false]]) },
      );
    expect(past('EmailMessage')).toBeGreaterThanOrEqual(past('Case') + 15);
  });

  it('prices the read of the target’s currencies, with its rates, of a run whose records carry one', () => {
    const { objects } = counted([{ objectApiName: 'Contact', operation: 'insert', rows: 150 }]);

    expect(
      syncRequestsPastTheGate({ objects, currenciesRead: true }, {}) -
        syncRequestsPastTheGate({ objects }, {}),
    ).toBe(CURRENCY_REQUESTS_MOST);
  });

  it('prices a describe of each object whose record types it reads again, once the mute assigns a permission set', async () => {
    const typed = { ...counted([{ objectApiName: 'Contact', operation: 'insert', rows: 150 }]) };
    const again = { ...typed, describedAgain: 2 };
    expect(syncRequestsPastTheGate(again, { leaseAssigns: true })).toBe(2 + SENT_AGAIN);
    expect(syncRequestsPastTheGate(again, { leaseAssigns: false })).toBe(SENT_AGAIN);

    const plan = {
      assign: [{ permissionSet: 'PS_Bypass', label: 'Bypass', permissions: ['Contact_Bypass'] }],
    };
    const leased = await measureSyncWrite(again, measures({ mutePlan: () => plan }));
    const unleased = await measureSyncWrite(again, measures());
    expect(leased.api.parts?.run).toBe(1 + SENT_AGAIN + GATE_READS + 2);
    expect(unleased.api.estimate).toBe(1 + SENT_AGAIN + GATE_READS);
  });
});

describe('of a run both ways, the read of the target’s records it compares with', () => {
  /** What the key of an External ID of `length` characters takes in a statement. */
  const text = (length: number) => ({ characters: textKeyCharacters(length), wide: false });
  /** An update, an upsert, an insert and a delete, one object each. */
  const write = counted([
    {
      objectApiName: 'Account',
      operation: 'update',
      rows: 400,
      overwriteKey: { characters: ID_KEY_CHARACTERS, wide: false },
    },
    { objectApiName: 'Contact', operation: 'upsert', rows: 5, overwriteKey: text(20) },
    { objectApiName: 'Lead', operation: 'insert', rows: 3 },
    { objectApiName: 'Case', operation: 'delete', rows: 2 },
  ]);

  it('prices the read of each object it updates or upserts by the rows whose keys it asks for', async () => {
    const one = await measureSyncWrite(write, measures());
    const both = await measureSyncWrite(write, measures({ comparesTarget: true }));

    // 400 accounts, 181 ids a statement, the contacts' one, and the target's
    // clock, for the updates held to what they read.
    expect(both.api.estimate).toBe(one.api.estimate + 3 + 1 + 1);

    // On the command line, past what it had sent before its gate.
    const oneSent = await measureSyncWrite(write, measures({ sentBefore: () => 20 }));
    const bothSent = await measureSyncWrite(
      write,
      measures({ sentBefore: () => 20, comparesTarget: true }),
    );
    expect(bothSent.api.estimate).toBe(oneSent.api.estimate + 3 + 1 + 1);
  });

  it('says that a read of the target is sent again after a passing failure, its requests on top, where the run reads it so, and counts it nowhere', async () => {
    const accounts = counted([{ objectApiName: 'Account', operation: 'update', rows: 10 }]);
    const budget = {
      readStorage: async () => ({
        maxMB: 5,
        remainingMB: 3,
        dailyApiRequests: { max: 15_000, remaining: 14_000 },
      }),
    };
    const once = await measureSyncWrite(accounts, measures({ ...budget, comparesTarget: true }));
    const again = await measureSyncWrite(
      accounts,
      measures({ ...budget, comparesTarget: true, readRetries: 3 }),
    );
    const oneWay = await measureSyncWrite(accounts, measures({ ...budget, readRetries: 3 }));

    expect(again.check.apiRequests).toMatchObject({ estimate: once.api.estimate, readsAgain: 3 });
    expect(once.check.apiRequests?.readsAgain).toBeUndefined();
    expect(oneWay.check.apiRequests?.readsAgain).toBeUndefined();

    const short = await measureSyncWrite(
      accounts,
      measures({
        comparesTarget: true,
        readRetries: 3,
        readStorage: async () => ({
          maxMB: 5,
          remainingMB: 3,
          dailyApiRequests: { max: 15_000, remaining: 4 },
        }),
      }),
    );
    const [stop] = syncGateStops(short, { policy: 'ask', org: 'TRAP' });
    expect(stop?.message).toContain(
      'which no estimate made before the write can count. A read of the target that fails for ' +
        'a passing reason is sent again whole, up to 3 more times: its requests are not ' +
        'counted either. Nothing was written.',
    );
  });

  /** An account of 600 custom fields: too wide for one statement to name them. */
  const WIDE = [
    'Id',
    'Name',
    ...Array.from({ length: 600 }, (_, n) => `Custom_Field_${String(n).padStart(3, '0')}__c`),
  ];

  it('prices the read of a wide object from the fields the read names, and as one statement where they could not be read', async () => {
    const accounts = counted([{ objectApiName: 'Account', operation: 'update', rows: 400 }]);
    const narrow = await measureSyncWrite(accounts, measures({ comparesTarget: true }));
    const targetFields = vi.fn(async () => WIDE);

    const wide = await measureSyncWrite(accounts, measures({ comparesTarget: true, targetFields }));

    expect(targetFields.mock.calls).toEqual([['Account']]);
    // Each other group of columns, by the ids each statement returns.
    expect(columnGroups(WIDE)).toHaveLength(3);
    expect(wide.api.estimate).toBeGreaterThanOrEqual(narrow.api.estimate + 2 * 3);

    const unread = await measureSyncWrite(
      accounts,
      measures({
        comparesTarget: true,
        targetFields: async () => Promise.reject(new Error('INVALID_TYPE')),
      }),
    );
    expect(unread.api.estimate).toBe(narrow.api.estimate);
  });

  it('prices nothing of a run that writes nothing, and counts the rows it holds back, which it reads all the same', async () => {
    const targetFields = vi.fn(async () => ['Id']);
    await measureSyncWrite(
      counted([{ objectApiName: 'Account', operation: 'update', rows: 0 }]),
      measures({ comparesTarget: true, targetFields }),
    );
    expect(targetFields).not.toHaveBeenCalled();

    const held = {
      ...counted([
        { objectApiName: 'Account', operation: 'insert', rows: 4 },
        { objectApiName: 'Contact', operation: 'update', rows: 0 },
      ]),
      heldBack: [{ objectApiName: 'Contact', rows: 6, parent: 'Account', field: 'AccountId' }],
    } satisfies SyncCountedWrite;
    const one = await measureSyncWrite(held, measures());
    const both = await measureSyncWrite(held, measures({ comparesTarget: true }));
    expect(both.api.estimate).toBe(one.api.estimate + 1);
  });
});

describe('what a run reads of the target, priced beside its writes', () => {
  const contacts = counted([{ objectApiName: 'Contact', operation: 'insert', rows: 150 }]);

  it('prices who the run writes as, the limits from its gate on and the read of its automation, as that read says it sent them', async () => {
    // One REST call of 150 contacts; who the run writes as for the sweep of
    // its removal (the API's root, which the org counts), the gate's read
    // of the limits, its read of the daily requests alone, its read of the
    // day's emails; and the four requests the read of the automation said.
    // Its call alone was priced. Past the gate, what the target refused of
    // them sent again.
    const { api } = await measureSyncWrite(contacts, measures());
    expect(api.estimate).toBe(1 + SENT_AGAIN + 1 + 3 + 4);
    expect(api).not.toHaveProperty('parts');

    // A read that failed whole, which said nothing of what it sent: priced
    // at the most a read sends.
    const failed = await measureSyncWrite(
      contacts,
      measures({ readAutomation: async () => Promise.reject(new Error('timed out')) }),
    );
    expect(failed.api.parts).toMatchObject({
      run: 1 + SENT_AGAIN + 1 + 3 + AUTOMATION_READ_MOST,
    });
  });

  it('prices, on the command line, every request it sent so far in their place, the read of the deliverability apart', async () => {
    // Sent so far: what typed the org, described and counted, the read of
    // the automation, the limits, who it writes as — 31 —, the two of the
    // deliverability among them, which keep their own part.
    const senders = measures({
      readAutomation: async () => WELCOME_FLOW,
      readDeliverability: async () => ({ reading: { level: 'all' }, requests: 2 }),
      emails: { target: 'TRAP', accepted: true },
      sentBefore: () => 31,
    });
    const { api } = await measureSyncWrite(
      counted([{ objectApiName: 'Contact', operation: 'insert', rows: 5 }]),
      senders,
    );
    expect(api.parts).toEqual({ run: 1 + SENT_AGAIN + (31 - 2), deliverability: 2 });
    expect(api.estimate).toBe(1 + SENT_AGAIN + 31);
  });

  it('prices the lease of the mute the run holds in a part of its own: who the run writes as, three reads, each set assigned and taken back', async () => {
    const plan = {
      assign: [{ permissionSet: 'PS_Bypass', label: 'Bypass', permissions: ['Contact_Bypass'] }],
    };
    const { api } = await measureSyncWrite(contacts, measures({ mutePlan: () => plan }));
    expect(api.parts).toEqual({ run: 1 + SENT_AGAIN + 1 + 3 + 4, mute: 1 + 3 + 2 });
    // A mute that assigns nothing asks the org nothing.
    const none = await measureSyncWrite(contacts, measures({ mutePlan: () => ({ assign: [] }) }));
    expect(none.api).not.toHaveProperty('parts');
  });

  it('says that what the run sends to delete what its source deleted is not in the estimate, where it carries deletions, and in its refusal', async () => {
    const upserts = [{ objectApiName: 'Account', operation: 'upsert' as const, rows: 10 }];
    const left = (remaining: number) =>
      measures({
        // As the dates of what other runs wrote are priced: a delete configured, never one carried.
        datesRead: (objects) => objects.filter(({ operation }) => operation === 'delete').length,
        readStorage: async () => ({
          maxMB: 5,
          remainingMB: 3,
          dailyApiRequests: { max: 15_000, remaining },
        }),
      });
    const without = await measureSyncWrite(counted(upserts), left(14_000));
    const carries = await measureSyncWrite(
      { ...counted(upserts), carriesDeletions: true },
      left(14_000),
    );

    expect(carries.check.apiRequests).toEqual({
      ...without.check.apiRequests,
      deletionsNotCounted: true,
    });
    expect(without.check.apiRequests).not.toHaveProperty('deletionsNotCounted');

    const refusal = async (write: SyncCountedWrite) => {
      const [stop] = syncGateStops(await measureSyncWrite(write, left(1)), {
        policy: 'refuse',
        org: 'TRAP',
      });
      return stop?.message;
    };
    const words = 'The requests that delete what was deleted in the source are not counted either.';
    expect(await refusal({ ...counted(upserts), carriesDeletions: true })).toContain(
      `which no estimate made before the write can count. ${words} Nothing was written.`,
    );
    expect(await refusal(counted(upserts))).not.toContain(words);
  });
});

describe('gateSyncWrite', () => {
  const pastEmails = counted([{ objectApiName: 'Contact', operation: 'insert', rows: 20 }], 3);

  it('refuses past the storage, whoever answers for the run, asking nothing', async () => {
    const confirm = vi.fn();
    const measured = await measureSyncWrite(
      counted([{ objectApiName: 'Contact', operation: 'insert', rows: 3_000 }]),
      measures({ readStorage: async () => ({ maxMB: 5, remainingMB: 4 }) }),
    );

    for (const policy of ['ask', 'unattended', 'refuse'] as const) {
      const answer = await gateSyncWrite(measured, {
        policy,
        org: 'TRAP',
        orgTier: 'development',
        confirm,
      });
      expect(answer).toEqual({
        go: false,
        code: 'SYNC_STORAGE_EXCEEDED',
        message:
          'The records to write take about 5.86 MB of data storage, and TRAP has 4 MB left of ' +
          '5 MB: leave objects out, narrow their filters, or free data storage in TRAP. To copy ' +
          'a sample of the source that fits TRAP instead, use Forge with Depth ALL and a sample ' +
          'that fits the target (sandforge clone --depth all --fit share). Nothing was written.',
      });
    }
    expect(confirm).not.toHaveBeenCalled();
  });

  it('asks about records its deletions would lose for good, whatever the run writes, and nobody where no one answers', async () => {
    const deletions = { records: 3, notComingBack: [{ objectApiName: 'Case', rows: 2 }] };
    const few = counted([{ objectApiName: 'Contact', operation: 'update', rows: 5 }]);
    const asked = { org: 'TRAP', orgTier: 'development' as const };
    for (const written of [few, counted([])]) {
      const confirm = vi.fn(async () => 'declined' as const);
      const losing = await measureSyncWrite({ ...written, deletions }, measures());
      expect(await gateSyncWrite(losing, { ...asked, policy: 'ask', confirm })).toMatchObject({
        go: false,
        code: 'SYNC_WRITE_DECLINED',
      });
      expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ deletions }));

      // Every record comes back, or no one answers for the run: nothing is asked.
      const none = vi.fn();
      const kept = await measureSyncWrite(written, measures());
      expect(await gateSyncWrite(kept, { ...asked, policy: 'ask', confirm: none })).toMatchObject({
        go: true,
        asked: false,
      });
      for (const policy of ['unattended', 'refuse'] as const) {
        expect(await gateSyncWrite(losing, { ...asked, policy, confirm: none })).toMatchObject({
          go: true,
          asked: false,
        });
      }
      expect(none).not.toHaveBeenCalled();
    }
  });

  it('tells the run whether someone answers for it', () => {
    const gateOf = (policy: 'ask' | 'unattended' | 'refuse') =>
      syncWriteGate(measures(), { policy, org: 'TRAP', orgTier: 'development' });
    expect(gateOf('ask').asks).toBe(true);
    expect(gateOf('unattended').asks).toBe(false);
    const { gate } = mutingSyncWriteGate(
      () => gateOf('ask'),
      async () => QUIET,
      async () => {
        throw new Error('not planned');
      },
      'run-1',
      { target: 'TRAP' },
    );
    expect(gate.asks).toBe(true);
  });

  it('says the rounding of what the target says when that alone refuses the records', async () => {
    // 2 400 contacts, about 4.69 MB, against 5 MB said, of which up to half a
    // MB may be taken already.
    const measured = await measureSyncWrite(
      counted([{ objectApiName: 'Contact', operation: 'insert', rows: 2_400 }]),
      measures({ readStorage: async () => ({ maxMB: 5, remainingMB: 5 }) }),
    );

    const answer = await gateSyncWrite(measured, {
      policy: 'ask',
      org: 'TRAP',
      orgTier: 'development',
      confirm: vi.fn(),
    });
    expect(answer).toMatchObject({ go: false, code: 'SYNC_STORAGE_EXCEEDED' });
    expect(answer.go ? '' : answer.message).toContain(
      'and TRAP has 5 MB left of 5 MB (up to 0.5 MB of it may be taken already: Salesforce ' +
        'says it to the MB): leave objects out',
    );
  });

  it('lists every reason it stops a run for in the order it meets them, the first the one it stops with', async () => {
    // Past the storage, the requests and the emails left today at once: the
    // command line was refused for the storage alone, and a pipeline that
    // freed it was refused again for the requests.
    const measured = await measureSyncWrite(
      counted([{ objectApiName: 'Contact', operation: 'insert', rows: 3_000 }]),
      measures({
        readStorage: async () => ({
          maxMB: 5,
          remainingMB: 4,
          dailyApiRequests: { max: 15_000, remaining: 3 },
        }),
        readAutomation: async () => WELCOME_FLOW,
      }),
    );

    const stops = syncGateStops(measured, { policy: 'refuse', org: 'TRAP' });

    expect(stops.map(({ code }) => code)).toEqual([
      'SYNC_STORAGE_EXCEEDED',
      API_BUDGET_EXCEEDED,
      'SYNC_EMAILS_EXCEEDED',
    ]);
    const answer = await gateSyncWrite(measured, {
      policy: 'refuse',
      org: 'TRAP',
      orgTier: 'development',
    });
    expect(answer).toEqual({ go: false, ...stops[0] });
    // Asked, the emails are the user's to answer: no stop of them.
    expect(syncGateStops(measured, { policy: 'ask', org: 'TRAP' }).map(({ code }) => code)).toEqual(
      ['SYNC_STORAGE_EXCEEDED', API_BUDGET_EXCEEDED],
    );
  });

  it('asks the user who started the run past a daily email limit, naming the records left as they are', async () => {
    const confirm = vi.fn(
      async (_question: WriteConfirmation): Promise<'confirmed'> => 'confirmed',
    );
    const measured = await measureSyncWrite(
      pastEmails,
      measures({ readAutomation: async () => WELCOME_FLOW }),
    );

    const answer = await gateSyncWrite(measured, {
      policy: 'ask',
      org: 'TRAP',
      orgTier: 'development',
      confirm,
    });

    // The org withholds the emails of its automation: said, never asked about.
    expect(answer).toEqual({ go: true, asked: true, emails: WITHHELD });
    expect(confirm.mock.calls[0][0].deliverability).toBeUndefined();
    expect(confirm.mock.calls[0][0]).toMatchObject({
      stage: 'write',
      module: 'sync',
      org: 'TRAP',
      objects: [{ objectApiName: 'Contact', rows: 20 }],
      total: 20,
      counted: true,
      alreadyCopied: 3,
      emails: [{ limit: 'SingleEmail', emails: 40, remaining: 12, max: 15 }],
    });
    expect(confirm.mock.calls[0][0]).not.toHaveProperty('rolesLinked');

    // The roles the run links to the platform's, said in the question too.
    const withRoles = await measureSyncWrite(
      { ...pastEmails, rolesLinked: 2 },
      measures({ readAutomation: async () => WELCOME_FLOW }),
    );
    await gateSyncWrite(withRoles, { policy: 'ask', org: 'TRAP', orgTier: 'development', confirm });
    expect(confirm.mock.calls[1][0]).toMatchObject({ total: 20, rolesLinked: 2 });
    expect(confirm.mock.calls[1][0]).not.toHaveProperty('relationsLinked');

    // And the relations it links to those the platform makes with the contacts.
    const withRelations = await measureSyncWrite(
      { ...pastEmails, relationsLinked: 4 },
      measures({ readAutomation: async () => WELCOME_FLOW }),
    );
    await gateSyncWrite(withRelations, {
      policy: 'ask',
      org: 'TRAP',
      orgTier: 'development',
      confirm,
    });
    expect(confirm.mock.calls[2][0]).toMatchObject({ total: 20, relationsLinked: 4 });
    expect(confirm.mock.calls[2][0]).not.toHaveProperty('personContactsLinked');
    expect(confirm.mock.calls[2][0]).not.toHaveProperty('pricesLinked');

    // And the contacts it links to those the platform writes with person accounts.
    const withPersons = await measureSyncWrite(
      { ...pastEmails, personContactsLinked: 70, pricesLinked: 3 },
      measures({ readAutomation: async () => WELCOME_FLOW }),
    );
    await gateSyncWrite(withPersons, {
      policy: 'ask',
      org: 'TRAP',
      orgTier: 'development',
      confirm,
    });
    expect(confirm.mock.calls[3][0]).toMatchObject({
      total: 20,
      personContactsLinked: 70,
      pricesLinked: 3,
    });
  });

  it('stops before the first write when the user declines, or when nobody can be asked', async () => {
    const measured = await measureSyncWrite(
      pastEmails,
      measures({ readAutomation: async () => WELCOME_FLOW }),
    );

    const declined = await gateSyncWrite(measured, {
      policy: 'ask',
      org: 'TRAP',
      orgTier: 'development',
      confirm: async () => 'declined',
    });
    const nobody = await gateSyncWrite(measured, {
      policy: 'ask',
      org: 'TRAP',
      orgTier: 'development',
    });

    expect(declined).toMatchObject({ go: false, code: 'SYNC_WRITE_DECLINED' });
    expect(nobody).toMatchObject({ go: false, code: 'SYNC_CONFIRMATION_UNAVAILABLE' });
  });

  it('refuses a run nobody watches, and the command line, past a daily email limit', async () => {
    const measured = await measureSyncWrite(
      pastEmails,
      measures({ readAutomation: async () => WELCOME_FLOW }),
    );

    for (const policy of ['unattended', 'refuse'] as const) {
      const answer = await gateSyncWrite(measured, {
        policy,
        org: 'TRAP',
        orgTier: 'development',
      });
      expect(answer).toMatchObject({
        go: false,
        code: 'SYNC_EMAILS_EXCEEDED',
        message: expect.stringContaining('about 40 single emails, 12 of 15 left today'),
      });
    }
  });

  it('asks the user who started the run about emails it could not count, naming each limit and the unread automation', async () => {
    // The page said "what is left today could not be read" and the run went
    // on, the user who started it asked nothing.
    const confirm = vi.fn(
      async (_question: WriteConfirmation): Promise<'confirmed'> => 'confirmed',
    );
    const unreadLimit = await measureSyncWrite(
      pastEmails,
      measures({
        readAutomation: async () => WELCOME_FLOW,
        readLimits: async () => {
          throw new Error('INSUFFICIENT_ACCESS');
        },
      }),
    );
    const unreadAutomation = await measureSyncWrite(
      pastEmails,
      measures({
        readAutomation: async () => {
          throw new Error('timed out');
        },
      }),
    );

    const first = await gateSyncWrite(unreadLimit, {
      policy: 'ask',
      org: 'TRAP',
      orgTier: 'development',
      confirm,
    });
    const second = await gateSyncWrite(unreadAutomation, {
      policy: 'ask',
      org: 'TRAP',
      orgTier: 'development',
      confirm,
    });

    // What could not be read may send emails: the org's deliverability is
    // read all the same, and withholds them.
    expect([first, second]).toEqual([
      { go: true, asked: true, emails: WITHHELD },
      { go: true, asked: true, emails: WITHHELD },
    ]);
    expect(confirm.mock.calls[0][0].emailsUnread).toEqual([
      { limit: 'SingleEmail', emails: 40, unread: 'INSUFFICIENT_ACCESS' },
    ]);
    expect(confirm.mock.calls[0][0].emails).toBeUndefined();
    expect(confirm.mock.calls[1][0].emailsUncounted).toBe("the target's automation: timed out");
  });

  it('lets a run nobody watches, and the command line, go on when its emails could not be counted, as when the storage could not be read', async () => {
    // Neither puts a question: the command line prints the line and writes,
    // a schedule writes as it was set up; only past a limit are they refused.
    const measured = await measureSyncWrite(
      pastEmails,
      measures({
        readAutomation: async () => WELCOME_FLOW,
        readLimits: async () => {
          throw new Error('INSUFFICIENT_ACCESS');
        },
      }),
    );

    for (const policy of ['unattended', 'refuse'] as const) {
      expect(
        await gateSyncWrite(measured, { policy, org: 'TRAP', orgTier: 'development' }),
      ).toEqual({ go: true, asked: false, emails: WITHHELD });
    }
  });

  /** A run of accounts and cases, whose cases the target user may not create. */
  const casesClosed: SyncCountedWrite = {
    objects: [{ objectApiName: 'Account', operation: 'insert', rows: 40 }],
    alreadyCopied: 0,
    unwritable: [{ objectApiName: 'Case', operation: 'insert', rows: 120, why: 'notCreateable' }],
  };

  it('asks the user who started the run whether to leave out an object the target takes none of, and says it on the page', async () => {
    // A run wrote the accounts, then had each of the 120 cases refused.
    const confirm = vi.fn(
      async (_question: WriteConfirmation): Promise<'confirmed'> => 'confirmed',
    );
    const measured = await measureSyncWrite(casesClosed, measures());

    expect(measured.check).toMatchObject({
      objects: [{ objectApiName: 'Account', rows: 40 }],
      total: 40,
      unwritable: [{ objectApiName: 'Case', rows: 120, why: 'notCreateable' }],
      verdict: 'asks',
    });
    const answer = await gateSyncWrite(measured, {
      policy: 'ask',
      org: 'TRAP',
      orgTier: 'development',
      confirm,
    });

    expect(answer).toEqual({ go: true, asked: true });
    expect(confirm.mock.calls[0][0]).toMatchObject({
      objects: [{ objectApiName: 'Account', rows: 40 }],
      unwritable: [{ objectApiName: 'Case', rows: 120, why: 'notCreateable' }],
    });
  });

  it('refuses a run nobody watches, the command line, and a run with nothing else to write, naming each object the target takes none of', async () => {
    const confirm = vi.fn();
    const measured = await measureSyncWrite(casesClosed, measures());
    const alone = await measureSyncWrite(
      { objects: [], alreadyCopied: 0, unwritable: casesClosed.unwritable },
      measures(),
    );
    expect(alone.check.verdict).toBe('refused');

    for (const [policy, run] of [
      ['unattended', measured],
      ['refuse', measured],
      ['ask', alone],
    ] as const) {
      expect(
        await gateSyncWrite(run, { policy, org: 'TRAP', orgTier: 'development', confirm }),
      ).toEqual({
        go: false,
        code: 'SYNC_TARGET_UNWRITABLE',
        message:
          'TRAP would take no record of one object the sync writes — Case (120 records): the ' +
          'user the run writes as may not create its records in TRAP. Leave it out of the run, ' +
          'or give the user SandForge writes as access to it in TRAP. Nothing was written.',
      });
    }
    expect(confirm).not.toHaveBeenCalled();
  });

  it('counts the contacts an account left out holds back apart, writes none of them, and names them in its refusal', async () => {
    // A run whose account upsert matched on Name said "4 record(s) to write
    // … Contact 4", and its refusal named the account alone: the run would
    // have written none of the contacts, each naming an account left out.
    const confirm = vi.fn();
    const measured = await measureSyncWrite(
      {
        objects: [{ objectApiName: 'Contact', operation: 'insert', rows: 0 }],
        alreadyCopied: 0,
        unwritable: [
          { objectApiName: 'Account', operation: 'upsert', rows: 2, why: 'notAKey', key: 'Name' },
        ],
        heldBack: [{ objectApiName: 'Contact', rows: 4, parent: 'Account', field: 'AccountId' }],
      },
      measures(),
    );

    expect(measured.check).toMatchObject({
      objects: [],
      total: 0,
      heldBack: [{ objectApiName: 'Contact', rows: 4, parent: 'Account', field: 'AccountId' }],
      verdict: 'refused',
    });
    // Nothing else to write: refused whoever answers, nobody asked.
    for (const policy of ['ask', 'unattended', 'refuse'] as const) {
      expect(
        await gateSyncWrite(measured, { policy, org: 'TRAP', orgTier: 'development', confirm }),
      ).toEqual({
        go: false,
        code: 'SYNC_TARGET_UNWRITABLE',
        message:
          'TRAP would take no record of one object the sync writes — Account (2 records): its ' +
          'upsert matches on Name, neither an External ID nor an idLookup field in TRAP. Left ' +
          'out, it holds back 4 Contact records, whose AccountId names an Account record left ' +
          'out. Leave it out of the run, or match on an External ID field of TRAP or, in a run ' +
          'that writes one way only, on other fields. Nothing was written.',
      });
    }
    expect(confirm).not.toHaveBeenCalled();
  });

  it('names in the question that leaves an object out the rows it holds back, which the run writes none of', async () => {
    // Asked with an account left out, the question listed the opportunities
    // alone: the contacts, every one naming an account left out, were
    // neither among the records to write nor said held back, and the result
    // then counted them failed.
    const confirm = vi.fn(
      async (_question: WriteConfirmation): Promise<'confirmed'> => 'confirmed',
    );
    const measured = await measureSyncWrite(
      {
        objects: [
          { objectApiName: 'Contact', operation: 'insert', rows: 0 },
          { objectApiName: 'Opportunity', operation: 'insert', rows: 10 },
        ],
        alreadyCopied: 0,
        unwritable: [
          { objectApiName: 'Account', operation: 'upsert', rows: 2, why: 'notAKey', key: 'Name' },
        ],
        heldBack: [{ objectApiName: 'Contact', rows: 4, parent: 'Account', field: 'AccountId' }],
      },
      measures(),
    );

    const answer = await gateSyncWrite(measured, {
      policy: 'ask',
      org: 'TRAP',
      orgTier: 'development',
      confirm,
    });

    expect(answer).toEqual({ go: true, asked: true });
    expect(confirm.mock.calls[0][0]).toMatchObject({
      objects: [{ objectApiName: 'Opportunity', rows: 10 }],
      total: 10,
      unwritable: [{ objectApiName: 'Account', rows: 2, why: 'notAKey', key: 'Name' }],
      heldBack: [{ objectApiName: 'Contact', rows: 4, parent: 'Account', field: 'AccountId' }],
    });
  });

  it('refuses a run past the API requests the target has left today, whoever answers for it, and says them on the page', async () => {
    const confirm = vi.fn();
    const measured = await measureSyncWrite(
      counted([{ objectApiName: 'Contact', operation: 'update', rows: 1_000 }]),
      measures({
        readStorage: async () => ({
          maxMB: 5,
          remainingMB: 3,
          dailyApiRequests: { max: 15_000, remaining: 4 },
        }),
      }),
    );

    // 1,000 contacts in one Bulk API job of sixteen calls, no rule watching
    // them, and what the target refused of them sent again; before each,
    // what they write over read — before the job in twenty statements of
    // fifty, as a call that may write more than a hundred fields reads it —,
    // one sent again without the stamps, and whether the run's user reads
    // encrypted fields; and the run's reads of the target.
    expect(measured.check).toMatchObject({
      apiRequests: {
        verdict: 'exceeds',
        estimate: 16 + SENT_AGAIN + (20 + SENT_AGAIN + 1 + 1) + GATE_READS,
        remaining: 4,
        max: 15_000,
      },
      verdict: 'refused',
    });
    for (const policy of ['ask', 'unattended', 'refuse'] as const) {
      expect(
        await gateSyncWrite(measured, { policy, org: 'TRAP', orgTier: 'development', confirm }),
      ).toMatchObject({ go: false, code: 'API_BUDGET_EXCEEDED' });
    }
    expect(confirm).not.toHaveBeenCalled();
    // The rows the target refuses for a lock go again, which no count made
    // before the write knows of: said, with their bound, before what to do.
    const [stop] = syncGateStops(measured, { policy: 'ask', org: 'TRAP' });
    expect(stop?.message).toContain(
      'or write fewer records. Rows the target refuses for a record lock go again on their ' +
        'own, up to 3 times each: up to 3 more requests for every 200 of them, which no ' +
        'estimate made before the write can count. Nothing was written.',
    );
  });

  it('says in the question it asks anyway that the run would leave the target short of API requests', async () => {
    const confirm = vi.fn(
      async (_question: WriteConfirmation): Promise<'confirmed'> => 'confirmed',
    );
    const measured = await measureSyncWrite(
      counted([{ objectApiName: 'Contact', operation: 'insert', rows: 3_000 }]),
      measures({
        readStorage: async () => ({
          maxMB: 500,
          remainingMB: 400,
          dailyApiRequests: { max: 15_000, remaining: 1_000 },
        }),
      }),
    );

    await gateSyncWrite(measured, { policy: 'ask', org: 'TRAP', orgTier: 'development', confirm });

    // 3,000 contacts in one job of twenty-two calls, what the target refused
    // of them sent again, and the run's reads.
    expect(confirm.mock.calls[0][0]).toMatchObject({
      apiRequests: { estimate: 22 + SENT_AGAIN + GATE_READS, remaining: 1_000, max: 15_000 },
    });
  });

  it('lets a run nobody watches through past the setting, as it was set up', async () => {
    const measured = await measureSyncWrite(
      counted([{ objectApiName: 'Case', operation: 'update', rows: 9_000 }]),
      measures(),
    );

    expect(
      await gateSyncWrite(measured, { policy: 'unattended', org: 'TRAP', orgTier: 'development' }),
    ).toEqual({ go: true, asked: false });
  });
});

describe('syncWriteGate', () => {
  it('measures a simulation without asking, and holds a run to its policy', async () => {
    const confirm = vi.fn(async () => 'declined' as const);
    const gate = syncWriteGate(measures({ readAutomation: async () => WELCOME_FLOW }), {
      policy: 'ask',
      org: 'TRAP',
      orgTier: 'development',
      confirm,
    });
    const write = counted([{ objectApiName: 'Contact', operation: 'insert', rows: 20 }]);

    const check = await gate.measure(write);
    expect(check.verdict).toBe('asks');
    expect(confirm).not.toHaveBeenCalled();

    const held = await gate.hold(write);
    expect(held.answer).toMatchObject({ go: false, code: 'SYNC_WRITE_DECLINED' });
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe('simulatedMute', () => {
  const quiet: ForgeTargetAutomation = {
    ...WELCOME_FLOW,
    objects: WELCOME_FLOW.objects.map((object) => ({ ...object, flows: [] })),
  };
  const planOf = (automation: ForgeTargetAutomation): RunMute => ({
    automation,
    muted: {
      state: 'planned',
      assigned: ['PS_Bypass'],
      held: [],
      permissions: ['Contact_Bypass'],
      silenced: [],
      stillRan: [],
    },
    plan: { assign: [], silenced: [], stillRuns: [] },
  });

  it('plans the mute once, and reads the target with what it keeps quiet held quiet', async () => {
    const readAutomation = vi.fn(async () => WELCOME_FLOW);
    const plan = vi.fn(async () => planOf(quiet));
    const mute = simulatedMute(readAutomation, ['Account', 'Contact'], plan);
    expect(mute.mutePlan()).toBeUndefined();

    expect(await mute.readAutomation(['Account', 'Contact'])).toEqual(quiet);
    expect((await mute.readAutomation(['Contact'])).objectsRead).toEqual(['Contact']);

    expect((await mute.planned()).mute?.muted.assigned).toEqual(['PS_Bypass']);
    expect(mute.mutePlan()).toEqual({ assign: [], silenced: [], stillRuns: [] });
    expect(plan).toHaveBeenCalledTimes(1);
    expect(plan).toHaveBeenCalledWith(WELCOME_FLOW);
    expect(readAutomation).toHaveBeenCalledTimes(1);

    // An object the mute was not planned for is read as it is.
    await mute.readAutomation(['Case']);
    expect(readAutomation).toHaveBeenLastCalledWith(['Case']);
  });

  it('reads the target as it is, and says why, when a run would be refused for its mute', async () => {
    const mute = simulatedMute(
      async () => WELCOME_FLOW,
      ['Account', 'Contact'],
      async () => {
        throw new MuteRefusedError({ code: 'MUTE_NO_RIGHT', message: 'The user cannot assign.' });
      },
    );

    expect(await mute.readAutomation(['Account', 'Contact'])).toEqual(WELCOME_FLOW);
    expect(await mute.planned()).toEqual({ refused: 'The user cannot assign.' });
    expect(mute.mutePlan()).toBeUndefined();
  });
});

describe('mutingSyncWriteGate', () => {
  /** The welcome flow, kept quiet for a holder of `Contact_Bypass`, which `PS_Bypass` holds. */
  const BYPASSED: ForgeTargetAutomation = {
    ...WELCOME_FLOW,
    objects: WELCOME_FLOW.objects.map((object) => ({
      ...object,
      flows: object.flows.map((flow) => ({
        ...flow,
        permissions: [{ name: 'Contact_Bypass', bypass: true, held: false }],
      })),
    })),
    bypassGrants: [
      {
        permission: 'Contact_Bypass',
        permissionSets: [{ name: 'PS_Bypass', label: 'Bypass', grants: 1 }],
      },
    ],
  };
  const SET = '0PSxx0000000001AAA';
  // Twenty contacts, two emails each, twelve left today: refused unless muted.
  const write = counted([{ objectApiName: 'Contact', operation: 'insert', rows: 20 }]);

  function gateOf(setup: Parameters<typeof memoryPermissionOrg>[0] = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'sync-mute-'));
    const org = memoryPermissionOrg({ sets: [{ id: SET, name: 'PS_Bypass' }], ...setup });
    const readAutomation = vi.fn(async () => BYPASSED);
    const muting = mutingSyncWriteGate(
      (read) =>
        syncWriteGate(measures({ readAutomation: read }), {
          policy: 'refuse',
          org: 'TRAP',
          orgTier: 'development',
        }),
      readAutomation,
      (read) =>
        muteForRun(async () => muteOrgOf(org.connection), read, {
          dir,
          renewEveryMs: 0,
          writes: syncRunWrites,
        }),
      'run-1',
      { target: 'TRAP' },
    );
    return { muting, org, done: () => rmSync(dir, { recursive: true, force: true }) };
  }

  it('measures what still runs once the mute is planned, and takes the lease as the gate lets the run write', async () => {
    // Unmuted, the emails refuse the run.
    const plain = syncWriteGate(measures({ readAutomation: async () => BYPASSED }), {
      policy: 'refuse',
      org: 'TRAP',
      orgTier: 'development',
    });
    expect((await plain.hold(write)).answer).toMatchObject({
      go: false,
      code: 'SYNC_EMAILS_EXCEEDED',
    });

    const { muting, org, done } = gateOf();
    const held = await muting.gate.hold(write);
    expect(held.answer).toEqual({ go: true, asked: false });
    expect(org.assignments().map((a) => a.permissionSetId)).toEqual([SET]);

    const muted = await muting.release();
    expect(muted).toMatchObject({ state: 'muted', assigned: ['PS_Bypass'], released: true });
    expect(org.assignments()).toEqual([]);
    done();
  });

  it('hands its gate the mute it planned, whose lease the run’s requests count', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sync-mute-'));
    const org = memoryPermissionOrg({ sets: [{ id: SET, name: 'PS_Bypass' }] });
    const planned: Array<SyncWriteMeasures['mutePlan']> = [];
    const muting = mutingSyncWriteGate(
      (read, mutePlan) => {
        planned.push(mutePlan);
        return syncWriteGate(measures({ readAutomation: read, mutePlan }), {
          policy: 'refuse',
          org: 'TRAP',
          orgTier: 'development',
        });
      },
      async () => BYPASSED,
      (read) =>
        muteForRun(async () => muteOrgOf(org.connection), read, {
          dir,
          renewEveryMs: 0,
          writes: syncRunWrites,
        }),
      'run-1',
      { target: 'TRAP' },
    );
    // Not planned yet: no lease to price.
    expect(planned[0]?.()).toBeUndefined();

    expect((await muting.gate.hold(write)).answer).toMatchObject({ go: true });
    expect(planned[0]?.()?.assign.map((a) => a.permissionSet)).toEqual(['PS_Bypass']);
    await muting.release();
    rmSync(dir, { recursive: true, force: true });
  });

  it('stops the run at its gate when the mute is refused, nothing assigned', async () => {
    const { muting, org, done } = gateOf({ canAssign: false });
    const held = await muting.gate.hold(write);
    expect(held.answer).toMatchObject({ go: false, code: 'MUTE_NO_RIGHT' });
    expect(org.writes).toEqual([]);
    expect(await muting.release()).toBeUndefined();
    done();
  });
});
