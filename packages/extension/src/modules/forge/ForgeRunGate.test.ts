import * as fc from 'fast-check';
import { describe, it, expect, expectTypeOf, vi } from 'vitest';
import {
  DATA_STORAGE_NOT_TOLD,
  type ForgeAutomationWrite,
  type ForgeGraphEdge,
  type ForgeGraphNode,
  type ForgeTargetAutomation,
  type ForgeTargetFlow,
  type UncountedWrites,
} from '@sandforge/shared';
import {
  API_REQUESTS_NOT_TOLD,
  apiBudgetCheckOf,
  apiBudgetRefusal,
  confirmationApiOf,
  forgeRequestPartsOf,
  runRequestsEstimate,
  runRequestsTotal,
  sendersOfNothingWritten,
  sendersOfNothingWrittenLine,
  type RunRequestParts,
  DEFAULT_CONFIRM_ABOVE_RECORDS,
  DEFAULT_MAX_TOTAL,
  ForgeRunGateError,
  READ_CEILING_PER_OBJECT,
  alertsCountAsSingle,
  automationRefusal,
  automationUnreadOf,
  bypassesToAssign,
  LastSimulations,
  confirmationSimulatedOf,
  confirmationStorageOf,
  countedEmailChecksOf,
  countedStorageBytes,
  countedTargetEmails,
  emailCheckLines,
  emailChecksOf,
  emailRefusal,
  emailsCountedPerRecord,
  emailsOfLimit,
  singleCountAsWorkflow,
  emailsUncountedOf,
  farPastTheSimulation,
  firedOnInsertOf,
  firedOnUpdateOf,
  formatMB,
  formatMBPast,
  forgeVolumeCaseKey,
  insertsOf,
  isForgeRunGateError,
  objectsAboveReadCeiling,
  objectsUpdatedAfterInsert,
  WHOLE_ORG_TARGET_READS_PER_OBJECT,
  missingParentsOf,
  objectsWrittenOf,
  pricesForLinesOf,
  relationsMayBeOf,
  rolesMayBeOf,
  readApiBudget,
  readDataStorage,
  readEmailLimits,
  removalAutomationLines,
  removalAutomationRefusal,
  removalRiskLines,
  removalStepsAutomationLines,
  removalStepsAutomationRefusal,
  rowBytesOf,
  rowStorageBytes,
  runBypassesOf,
  storageCheckOf,
  storageRefusal,
  unreadEmailOf,
  updateStepsOf,
  leftOutLines,
  writePlanLines,
  writePlanOf,
} from './ForgeRunGate.js';
import { CURRENCY_REQUESTS_MOST } from '../../core/common/recordCurrencies.js';
import { noteStorageWritten } from './storageWritten.js';
import { ROWS_SENT_ALONE } from '../../core/common/rowsSentAlone.js';
import type { WriteConfirmation } from '../../core/precheck/ProductionGuard.js';

const KB = 1024;
const MB = 1024 * KB;

/** `n` rows of an object, as the run holds them. */
const rows = (n: number, row: Record<string, unknown> = {}): Record<string, unknown>[] =>
  Array.from({ length: n }, (_, i) => ({ Id: `row-${i}`, ...row }));

describe('the data storage a row takes, by the sizes Salesforce documents', () => {
  it('counts most records at 2 KB whatever their fields hold', () => {
    expect(rowStorageBytes('Opportunity', { Name: 'x'.repeat(5_000) })).toBe(2 * KB);
    expect(rowStorageBytes('Custom__c', {})).toBe(2 * KB);
    expect(rowStorageBytes('Account', { Name: 'Acme' })).toBe(2 * KB);
  });

  it('counts a person account at 4 KB, and its contact at nothing more', () => {
    expect(rowStorageBytes('Account', { IsPersonAccount: true })).toBe(4 * KB);
    expect(rowStorageBytes('Contact', { IsPersonAccount: true })).toBe(0);
    expect(rowStorageBytes('Contact', { IsPersonAccount: false })).toBe(2 * KB);
  });

  it('sizes the person accounts a count says of an object named in any case', () => {
    expect(countedStorageBytes('Account', { rows: 10, personAccounts: 4 })).toBe(28 * KB);
    expect(countedStorageBytes('account', { rows: 10, personAccounts: 4 })).toBe(28 * KB);
    expect(countedStorageBytes('CONTACT', { rows: 10, personAccounts: 4 })).toBe(12 * KB);
  });

  it('counts a campaign at 8 KB and a campaign member at 1 KB', () => {
    expect(rowStorageBytes('Campaign', {})).toBe(8 * KB);
    expect(rowStorageBytes('CampaignMember', {})).toBe(1 * KB);
  });

  it('counts an article at 4 KB and the long text it holds besides', () => {
    expect(rowStorageBytes('Knowledge__kav', { Title: 'Reset a password' })).toBe(4 * KB);
    // A configuration may name an object in any case, and the org reads it the same.
    expect(rowStorageBytes('account', { IsPersonAccount: true })).toBe(4 * KB);
    expect(rowStorageBytes('contact', { IsPersonAccount: true })).toBe(0);
    expect(rowStorageBytes('campaign', {})).toBe(8 * KB);
    expect(rowStorageBytes('CAMPAIGNMEMBER', {})).toBe(1 * KB);
    expect(rowStorageBytes('Knowledge__kav', { Title: 'T', Body__c: 'é'.repeat(1_000) })).toBe(
      4 * KB + 2_000,
    );
  });

  it('counts an email message at its actual size', () => {
    expect(
      rowStorageBytes('EmailMessage', { Subject: 'Hello', TextBody: 'é'.repeat(10), Id: 'x' }),
    ).toBe(5 + 20 + 1);
  });
});

describe('rowBytesOf', () => {
  it('says what the plan weighs a record of each object at, person accounts and their contacts as the plan weighs them', () => {
    const plan = writePlanOf([
      { objectApiName: 'Account', rows: [], counted: { rows: 10, personAccounts: 4 } },
      { objectApiName: 'Contact', rows: [], counted: { rows: 10, personAccounts: 4 } },
      { objectApiName: 'EmailMessage', rows: [{ Subject: 'é'.repeat(50) }] },
      { objectApiName: 'Case', rows: [] },
    ]);

    expect(rowBytesOf(plan)).toEqual({
      Account: (28 * KB) / 10,
      Contact: (12 * KB) / 10,
      EmailMessage: 100,
    });
  });
});

describe('writePlanOf', () => {
  it('counts the rows to write per object, the most first, and in all', () => {
    const plan = writePlanOf([
      { objectApiName: 'Account', rows: rows(2) },
      { objectApiName: 'Contact', rows: rows(5) },
      { objectApiName: 'Case', rows: [] },
      { objectApiName: 'Campaign', rows: rows(2) },
    ]);

    expect(plan.objects.map(({ objectApiName, rows: n }) => [objectApiName, n])).toEqual([
      ['Contact', 5],
      ['Account', 2],
      ['Campaign', 2],
    ]);
    expect(plan.totalRows).toBe(9);
    expect(plan.storageBytes).toBe(7 * 2 * KB + 2 * 8 * KB);
  });

  it('says it is what the run it takes up left, of an object counted from where that run stopped, none of it left too', () => {
    const read = { objectApiName: 'Contact', rows: [], counted: { rows: 4 } };
    const done = {
      objectApiName: 'Account',
      rows: [],
      counted: { rows: 0, takenUp: true as const },
    };

    expect(writePlanOf([read])).not.toHaveProperty('takenUp');
    expect(writePlanOf([done, read])).toMatchObject({ totalRows: 4, takenUp: true });
  });

  it('measures an object a run read page by page by its count, person accounts apart', () => {
    const plan = writePlanOf([
      { objectApiName: 'Account', rows: [], counted: { rows: 10, personAccounts: 4 } },
      { objectApiName: 'Contact', rows: [], counted: { rows: 12, personAccounts: 4 } },
      { objectApiName: 'Campaign', rows: [], counted: { rows: 1 } },
      { objectApiName: 'Case', rows: [], counted: { rows: 0 } },
    ]);

    expect(plan.objects.map(({ objectApiName, rows: n }) => [objectApiName, n])).toEqual([
      ['Contact', 12],
      ['Account', 10],
      ['Campaign', 1],
    ]);
    expect(plan.totalRows).toBe(23);
    // Six business accounts, four person accounts at 4 KB, eight contacts of
    // their own and none for the person accounts', one campaign.
    expect(plan.storageBytes).toBe(6 * 2 * KB + 4 * 4 * KB + 8 * 2 * KB + 8 * KB);
    expect(plan.leftOut).toBeUndefined();
  });

  it('adds up what the run will not write: what the run it retries wrote, and the objects held back', () => {
    const plan = writePlanOf([
      { objectApiName: 'Account', rows: [], counted: { rows: 0 }, leftOut: { heldBack: 40 } },
      { objectApiName: 'Contact', rows: [], counted: { rows: 12 }, leftOut: { writtenBefore: 8 } },
      { objectApiName: 'Case', rows: rows(3), leftOut: { writtenBefore: 2 } },
    ]);
    expect(plan.totalRows).toBe(15);
    expect(plan.leftOut).toEqual({
      writtenBefore: 10,
      heldBack: [{ objectApiName: 'Account', rows: 40 }],
    });
  });

  it('counts in the prices the write may read besides those in hand, at the size of a price', () => {
    // Read as the prices were written, a price wanted in two currencies wrote
    // 17 records where the gate had counted 13.
    const plan = writePlanOf([
      { objectApiName: 'PricebookEntry', rows: rows(4), mayAdd: 3 },
      { objectApiName: 'Opportunity', rows: rows(1) },
    ]);

    expect(plan.objects).toEqual([
      { objectApiName: 'PricebookEntry', rows: 7, storageBytes: 7 * 2 * KB, mayAdd: 3 },
      { objectApiName: 'Opportunity', rows: 1, storageBytes: 2 * KB },
    ]);
    expect(plan.totalRows).toBe(8);
    expect(pricesForLinesOf(plan)).toEqual({ pricesForLines: 3 });
    expect(pricesForLinesOf(writePlanOf([{ objectApiName: 'Account', rows: rows(1) }]))).toEqual(
      {},
    );
  });

  describe('the parents from outside the run it brings along', () => {
    const relations = {
      objectApiName: 'AccountContactRelation',
      rows: rows(1),
      parents: 1,
      mayFetch: ['Contact'],
      missingParents: [{ objectApiName: 'Contact', rows: 1 }],
    };

    it('are counted in, with the rows of their object or on their own, and said', () => {
      // Run for real, a dry run said two records and the run wrote three: the
      // third a contact, a person's name and email in it.
      const plan = writePlanOf([{ objectApiName: 'Account', rows: rows(1) }, relations]);

      expect(plan.objects).toEqual([
        { objectApiName: 'Account', rows: 1, storageBytes: 2 * KB },
        { objectApiName: 'AccountContactRelation', rows: 1, storageBytes: 2 * KB },
        { objectApiName: 'Contact', rows: 1, storageBytes: 2 * KB, missingParents: 1 },
      ]);
      expect(plan.totalRows).toBe(3);
      expect(plan.storageBytes).toBe(6 * KB);
      expect(missingParentsOf(plan)).toEqual({
        missingParents: [{ objectApiName: 'Contact', rows: 1 }],
      });
      expect(missingParentsOf(writePlanOf([{ objectApiName: 'Account', rows: rows(1) }]))).toEqual(
        {},
      );
      const with3 = writePlanOf([{ objectApiName: 'Contact', rows: rows(3) }, relations]);
      expect(with3.objects[0]).toEqual({
        objectApiName: 'Contact',
        rows: 4,
        storageBytes: 8 * KB,
        missingParents: 1,
      });
      expect(
        writePlanLines(plan, storageCheckOf(plan, { maxMB: 5, remainingMB: 5 }), 'TGT'),
      ).toContain(
        '  counted in: up to 1 Contact record(s) from outside the run, each brought along for a ' +
          'record that cannot be written without it',
      );
    });

    it('are of the objects the run writes, after those it holds: its checkpoint first covers them', () => {
      const held = [{ objectApiName: 'Case', rows: [] }, relations];
      expect(objectsWrittenOf(held, writePlanOf(held))).toEqual([
        'AccountContactRelation',
        'Contact',
      ]);
      const contact = { objectApiName: 'Contact', rows: [] };
      expect(objectsWrittenOf([contact, relations], writePlanOf([contact, relations]))).toEqual([
        'Contact',
        'AccountContactRelation',
      ]);
    });

    it('take no request of a list: each goes in a call of its own, which the reads beside the rows count', () => {
      const run = (objects: Parameters<typeof writePlanOf>[0]): number =>
        forgeRequestPartsOf({ plan: writePlanOf(objects) }).run;

      expect(run([relations])).toBe(
        run([{ objectApiName: relations.objectApiName, rows: rows(1) }]),
      );
    });
  });
});

describe('the last simulation of a case', () => {
  const config = {
    sourceOrgId: 'src',
    targetOrgId: 'tgt',
    inputMode: 'record' as const,
    recordId: '001000000000123',
  };

  it('tells a case by its orgs and its input, whatever the depth, the caps or the objects found', () => {
    // A clone whose dry run said 37 records wrote 34 216: a parent added to
    // its graph had widened what was read. Its graph was not the one simulated.
    const key = forgeVolumeCaseKey(config);
    expect(
      forgeVolumeCaseKey({ ...config, depth: 'full', maxRecordsPerObject: 9 } as typeof config),
    ).toBe(key);
    expect(forgeVolumeCaseKey({ ...config, recordId: '001000000000456' })).not.toBe(key);
    expect(forgeVolumeCaseKey({ ...config, targetOrgId: 'other' })).not.toBe(key);
    expect(
      forgeVolumeCaseKey({ ...config, inputMode: 'soql', soqlQuery: 'SELECT Id FROM Account' }),
    ).not.toBe(key);
  });

  it('tells a query read as records from the same query read as tables, which keeps its key', () => {
    const tables = { ...config, inputMode: 'soql' as const, soqlQuery: 'SELECT Id FROM Account' };
    const key = forgeVolumeCaseKey(tables);
    expect(forgeVolumeCaseKey({ ...tables, queryScope: 'tables' })).toBe(key);
    expect(forgeVolumeCaseKey({ ...tables, queryScope: 'records' })).not.toBe(key);
    expect(key).toBe(
      JSON.stringify([
        'src',
        'tgt',
        'soql',
        '001000000000123',
        'SELECT Id FROM Account',
        null,
        null,
      ]),
    );
  });

  it('keeps the last simulation of each case, and drops the oldest past sixteen', () => {
    const kept = new LastSimulations();
    const plan = (n: number) => writePlanOf([{ objectApiName: 'Contact', rows: rows(n) }]);
    kept.note('a', plan(3), 1_000);
    kept.note('a', plan(5), 2_000);
    expect(kept.of('a')).toEqual({
      at: 2_000,
      total: 5,
      objects: [{ objectApiName: 'Contact', rows: 5 }],
    });
    for (let i = 0; i < 16; i++) kept.note(`case-${i}`, plan(1));
    expect(kept.of('a')).toBeUndefined();
    expect(kept.of('case-0')).toBeDefined();
    expect(kept.of('never')).toBeUndefined();
  });

  it('is far past a simulation beyond twice its total or 500 records more, never below it', () => {
    expect(farPastTheSimulation(34_216, 37)).toBe(true);
    expect(farPastTheSimulation(11, 5)).toBe(true);
    expect(farPastTheSimulation(10, 5)).toBe(false);
    expect(farPastTheSimulation(2_600, 2_000)).toBe(true);
    expect(farPastTheSimulation(2_500, 2_000)).toBe(false);
    expect(farPastTheSimulation(3, 0)).toBe(true);
    expect(farPastTheSimulation(4, 40)).toBe(false);
  });

  it('says how long before the simulation ended, rounded up, and whether the run is far past it', () => {
    const simulated = { at: 0, total: 37, objects: [{ objectApiName: 'Contact', rows: 37 }] };
    expect(confirmationSimulatedOf(simulated, 34_216, 90_000)).toEqual({
      minutesBefore: 2,
      total: 37,
      objects: [{ objectApiName: 'Contact', rows: 37 }],
      farAbove: true,
    });
    expect(confirmationSimulatedOf(simulated, 40, 5_000)).toEqual({
      minutesBefore: 1,
      total: 37,
      objects: [{ objectApiName: 'Contact', rows: 37 }],
    });
  });
});

describe('unreadEmailOf', () => {
  it('names the limit, the emails counted against it, and why it was not read', () => {
    expect(
      unreadEmailOf({
        limit: 'SingleEmail',
        objects: [],
        emails: 4,
        verdict: 'unread',
        unread: 'INSUFFICIENT_ACCESS',
      }),
    ).toEqual({ limit: 'SingleEmail', emails: 4, unread: 'INSUFFICIENT_ACCESS' });
  });
});

describe('readDataStorage', () => {
  it('reads the data storage the org says it has, from its limits', async () => {
    const request = vi.fn().mockResolvedValue({
      DataStorageMB: { Max: 200, Remaining: 37 },
      FileStorageMB: { Max: 1_000, Remaining: 900 },
    });

    // The file storage of the same answer, which a clone of the whole org weighs its files against.
    await expect(readDataStorage({ request })).resolves.toEqual({
      maxMB: 200,
      remainingMB: 37,
      fileStorage: { maxMB: 1_000, remainingMB: 900 },
    });
    expect(request).toHaveBeenCalledWith({ method: 'GET', url: '/limits' });
  });

  it('takes off what runs from this machine wrote to the org that its limits have not counted yet', async () => {
    const org = '00D000000000001AAA';
    const request = vi.fn().mockResolvedValue({ DataStorageMB: { Max: 5, Remaining: 5 } });
    // The run's gate read 5 left; it wrote 1.95 MB; the next gate still reads 5.
    await expect(readDataStorage({ request, writtenTo: org })).resolves.toEqual({
      maxMB: 5,
      remainingMB: 5,
    });
    noteStorageWritten(org, { Contact: 998 });

    const next = await readDataStorage({ request, writtenTo: org });
    expect(next).toMatchObject({
      maxMB: 5,
      remainingMB: 5,
      uncountedWrites: { runs: 1, minutes: 1 },
    });
    expect(next.uncountedWrites?.mb).toBeCloseTo(1.95, 2);
    // Once the org counts it, nothing is taken off.
    request.mockResolvedValue({ DataStorageMB: { Max: 5, Remaining: 3 } });
    await expect(readDataStorage({ request, writtenTo: org })).resolves.toEqual({
      maxMB: 5,
      remainingMB: 3,
    });
    // Read for no org, nothing is taken off.
    request.mockResolvedValue({ DataStorageMB: { Max: 5, Remaining: 5 } });
    await expect(readDataStorage({ request })).resolves.toEqual({ maxMB: 5, remainingMB: 5 });
  });

  it('refuses an answer that does not say it, rather than taking it for enough', async () => {
    await expect(readDataStorage({ request: vi.fn().mockResolvedValue({}) })).rejects.toThrow();
    await expect(
      readDataStorage({ request: vi.fn().mockResolvedValue({ DataStorageMB: { Max: 200 } }) }),
    ).rejects.toThrow();
  });

  it("says in plain words that the org does not tell the user its storage, when a Standard User's limits leave it out", async () => {
    // Read as a Standard User, `/limits` list the daily requests and emails
    // and no DataStorageMB: the reason printed was the schema's issues, a
    // JSON dump, on the command lines and on Sync's page.
    const standardUser = vi.fn().mockResolvedValue({
      DailyApiRequests: { Max: 5_000_000, Remaining: 4_998_432 },
      SingleEmail: { Max: 5_000, Remaining: 5_000 },
    });

    await expect(readDataStorage({ request: standardUser })).rejects.toThrow(
      new Error(DATA_STORAGE_NOT_TOLD),
    );
    await expect(readApiBudget({ request: standardUser })).resolves.toEqual({
      max: 5_000_000,
      remaining: 4_998_432,
    });
    await expect(readApiBudget({ request: vi.fn().mockResolvedValue({}) })).rejects.toThrow(
      new Error(API_REQUESTS_NOT_TOLD),
    );
  });
});

describe('readEmailLimits', () => {
  it('reads the daily single and workflow emails the org has left, leaving out one it does not list', async () => {
    const request = vi.fn().mockResolvedValue({
      SingleEmail: { Max: 15, Remaining: 3 },
      DataStorageMB: { Max: 5, Remaining: 5 },
    });

    await expect(readEmailLimits({ request })).resolves.toEqual({
      SingleEmail: { max: 15, remaining: 3 },
    });
    expect(request).toHaveBeenCalledWith({ method: 'GET', url: '/limits' });
  });
});

describe('emailChecksOf', () => {
  const plan = {
    objects: [
      { objectApiName: 'Contact', rows: 36, storageBytes: 0 },
      { objectApiName: 'Account', rows: 1, storageBytes: 0 },
    ],
  };
  const sending = [
    {
      objectApiName: 'Contact',
      limit: 'SingleEmail' as const,
      perRecord: 2,
      sentBy: ['Contact welcome'],
    },
    {
      objectApiName: 'Contact',
      limit: 'DailyWorkflowEmails' as const,
      perRecord: 1,
      sentBy: ['Welcome rule'],
    },
    // Nothing of it is written: it sends nothing.
    { objectApiName: 'Lead', limit: 'SingleEmail' as const, perRecord: 1, sentBy: ['Lead hello'] },
  ];

  it('says a limit the inserts go past, and one they fit in', () => {
    // Live, into a Developer Edition: 72 single emails against 15 a day, and
    // thirty contacts refused, CANNOT_EXECUTE_FLOW_TRIGGER.
    const checks = emailChecksOf(plan, sending, {
      SingleEmail: { max: 15, remaining: 15 },
      DailyWorkflowEmails: { max: 8_040, remaining: 8_040 },
    });

    expect(checks.map(({ limit, emails, verdict }) => ({ limit, emails, verdict }))).toEqual([
      { limit: 'SingleEmail', emails: 72, verdict: 'exceeds' },
      { limit: 'DailyWorkflowEmails', emails: 36, verdict: 'fits' },
    ]);
    expect(emailCheckLines(checks, 'TRAP')[0]).toContain(
      'about 72 single emails (2 per Contact, by Contact welcome), more than the 15 of 15',
    );
  });

  it('never takes limits the org would not say for enough', () => {
    expect(emailChecksOf(plan, sending, { unread: 'INSUFFICIENT_ACCESS' })).toEqual([
      expect.objectContaining({
        limit: 'SingleEmail',
        verdict: 'unread',
        unread: 'INSUFFICIENT_ACCESS',
      }),
      expect.objectContaining({ limit: 'DailyWorkflowEmails', verdict: 'unread' }),
    ]);
    expect(emailChecksOf(plan, sending, {})[0]).toMatchObject({ verdict: 'unread' });
  });

  it('checks nothing when the inserts send no email', () => {
    expect(emailChecksOf(plan, [], { SingleEmail: { max: 15, remaining: 0 } })).toEqual([]);
  });
});

describe('alertsCountAsSingle', () => {
  it('counts email alerts against the single emails of an org held to fifteen a day, not of one with more', () => {
    expect(
      alertsCountAsSingle({
        SingleEmail: { max: 15, remaining: 15 },
        DailyWorkflowEmails: { max: 8040, remaining: 8040 },
      }),
    ).toBe(true);
    expect(alertsCountAsSingle({ SingleEmail: { max: 5000, remaining: 4990 } })).toBe(false);
    expect(alertsCountAsSingle({ DailyWorkflowEmails: { max: 15, remaining: 15 } })).toBe(false);
  });
});

describe('emailsCountedPerRecord', () => {
  const perInsert = [
    { objectApiName: 'Contact', limit: 'SingleEmail' as const, perRecord: 2, sentBy: ['A'] },
    {
      objectApiName: 'Contact',
      limit: 'DailyWorkflowEmails' as const,
      perRecord: 1,
      sentBy: ['B'],
    },
    { objectApiName: 'Case', limit: 'DailyWorkflowEmails' as const, perRecord: 1, sentBy: ['C'] },
  ];

  it('adds the alerts of each object to its single emails where the org counts them there', () => {
    expect(emailsCountedPerRecord(perInsert, true)).toEqual([
      {
        objectApiName: 'Contact',
        limit: 'SingleEmail',
        perRecord: 3,
        sentBy: ['A', 'B'],
        alertsAmong: true,
      },
      { objectApiName: 'Contact', limit: 'DailyWorkflowEmails', perRecord: 1, sentBy: ['B'] },
      { objectApiName: 'Case', limit: 'DailyWorkflowEmails', perRecord: 1, sentBy: ['C'] },
      {
        objectApiName: 'Case',
        limit: 'SingleEmail',
        perRecord: 1,
        sentBy: ['C'],
        alertsAmong: true,
      },
    ]);
    // What it was given is left as it was.
    expect(perInsert[0]).toEqual({
      objectApiName: 'Contact',
      limit: 'SingleEmail',
      perRecord: 2,
      sentBy: ['A'],
    });
  });

  it('adds the single emails of each object to its workflow emails where the org counts them there', () => {
    expect(emailsCountedPerRecord(perInsert, true, true)).toEqual([
      {
        objectApiName: 'Contact',
        limit: 'SingleEmail',
        perRecord: 3,
        sentBy: ['A', 'B'],
        alertsAmong: true,
      },
      { objectApiName: 'Contact', limit: 'DailyWorkflowEmails', perRecord: 3, sentBy: ['B', 'A'] },
      { objectApiName: 'Case', limit: 'DailyWorkflowEmails', perRecord: 1, sentBy: ['C'] },
      {
        objectApiName: 'Case',
        limit: 'SingleEmail',
        perRecord: 1,
        sentBy: ['C'],
        alertsAmong: true,
      },
    ]);
    expect(
      emailsCountedPerRecord(
        [{ objectApiName: 'Lead', limit: 'SingleEmail', perRecord: 1, sentBy: ['Lead flow'] }],
        true,
        true,
      ),
    ).toEqual([
      { objectApiName: 'Lead', limit: 'SingleEmail', perRecord: 1, sentBy: ['Lead flow'] },
      { objectApiName: 'Lead', limit: 'DailyWorkflowEmails', perRecord: 1, sentBy: ['Lead flow'] },
    ]);
  });

  it('leaves them to the workflow emails elsewhere, and the single emails to the single emails', () => {
    expect(emailsCountedPerRecord(perInsert, false)).toEqual(perInsert);
  });
});

describe('singleCountAsWorkflow', () => {
  it('holds for a Developer Edition whose limits list its workflow emails, and nowhere else', () => {
    expect(
      singleCountAsWorkflow({
        SingleEmail: { max: 15, remaining: 15 },
        DailyWorkflowEmails: { max: 8_040, remaining: 8_035 },
      }),
    ).toBe(true);
    // Its fifteen single emails run out first: it is not asked about the others.
    expect(singleCountAsWorkflow({ SingleEmail: { max: 15, remaining: 15 } })).toBe(false);
    expect(
      singleCountAsWorkflow({
        SingleEmail: { max: 5_000, remaining: 5_000 },
        DailyWorkflowEmails: { max: 1_000_000, remaining: 999_000 },
      }),
    ).toBe(false);
  });
});

describe('countedEmailChecksOf', () => {
  // The trap Developer Edition on 2026-10-14: a workflow rule emails each
  // contact created, and the single emails already stood at −75.
  const plan = { objects: [{ objectApiName: 'Contact', rows: 36, storageBytes: 0 }] };
  const alert = [
    {
      objectApiName: 'Contact',
      limit: 'DailyWorkflowEmails' as const,
      perRecord: 1,
      sentBy: ['Contact welcome rule'],
    },
  ];
  const developerEdition = {
    SingleEmail: { max: 15, remaining: -75 },
    DailyWorkflowEmails: { max: 8_040, remaining: 8_019 },
  };

  it("counts a Developer Edition's email alerts against its single emails, and says so", () => {
    // Counted against the workflow emails alone, the clone said "36 workflow
    // emails; 8019 of 8040 left", and took the single emails to −117.
    const checks = countedEmailChecksOf(plan, alert, developerEdition);

    expect(
      checks.map(({ limit, emails, verdict, alertsCounted }) => ({
        limit,
        emails,
        verdict,
        alertsCounted,
      })),
    ).toEqual([
      { limit: 'DailyWorkflowEmails', emails: 36, verdict: 'fits', alertsCounted: undefined },
      { limit: 'SingleEmail', emails: 36, verdict: 'exceeds', alertsCounted: true },
    ]);
    expect(emailCheckLines(checks, 'TRAP')[1]).toBe(
      '  emails: these records make TRAP send about 36 single emails (1 per Contact, by Contact ' +
        'welcome rule), its email alerts among them: TRAP counts them against its single ' +
        'emails, as a Developer Edition does, more than the -75 of 15 it has left today: past ' +
        'them the action fails, and a record whose flow fails in the save is refused ' +
        '(CANNOT_EXECUTE_FLOW_TRIGGER). A bypass that keeps the flow quiet, or a smaller run, ' +
        'avoids it',
    );
    expect(emailRefusal(checks, 'TRAP')).toBe(
      "The target's automation would make TRAP send about 36 single emails (its email alerts " +
        'among them, as a Developer Edition counts them), -75 of 15 left today: past them, ' +
        'each record whose flow fails in the save is refused (CANNOT_EXECUTE_FLOW_TRIGGER), ' +
        "and the org's own emails stop for the rest of the day. Assign the user a bypass that " +
        "keeps what sends quiet — muting the target's automation for the run (--mute-automation " +
        "on the command line, the Mute box on a page) assigns, for the run alone, those the target's " +
        'flows test — or write fewer records.',
    );
  });

  it('leaves the alerts to the workflow emails of an org with more single emails, or whose limits were not read', () => {
    expect(
      countedEmailChecksOf(plan, alert, {
        SingleEmail: { max: 5_000, remaining: 4_990 },
        DailyWorkflowEmails: { max: 1_000_000, remaining: 999_000 },
      }).map((check) => check.limit),
    ).toEqual(['DailyWorkflowEmails']);
    expect(
      countedEmailChecksOf(plan, alert, { unread: 'INSUFFICIENT_ACCESS' }).map((c) => c.limit),
    ).toEqual(['DailyWorkflowEmails']);
  });

  it('counts the single emails a flow sends against the workflow emails too, as a Developer Edition took them', () => {
    // Measured on the trap Developer Edition, a contact at a time, its quotas
    // read from /limits: the workflow rule's alert alone took one single and
    // one workflow email, the flow's two Send Email actions alone two of
    // each. Counted as before, a contact was said to take one workflow email,
    // and took three.
    const contact = { objects: [{ objectApiName: 'Contact', rows: 1, storageBytes: 0 }] };
    const sending = [
      {
        objectApiName: 'Contact',
        limit: 'SingleEmail' as const,
        perRecord: 2,
        sentBy: ['Contact welcome email'],
      },
      {
        objectApiName: 'Contact',
        limit: 'DailyWorkflowEmails' as const,
        perRecord: 1,
        sentBy: ['Contact welcome rule'],
      },
    ];

    const checks = countedEmailChecksOf(contact, sending, {
      SingleEmail: { max: 15, remaining: 15 },
      DailyWorkflowEmails: { max: 8_040, remaining: 8_035 },
    });

    expect(checks.map(({ limit, emails }) => ({ limit, emails }))).toEqual([
      { limit: 'SingleEmail', emails: 3 },
      { limit: 'DailyWorkflowEmails', emails: 3 },
    ]);
    expect(checks.find((check) => check.limit === 'DailyWorkflowEmails')?.objects).toEqual([
      {
        objectApiName: 'Contact',
        rows: 1,
        perRecord: 3,
        sentBy: ['Contact welcome rule', 'Contact welcome email'],
      },
    ]);
  });

  it('says no alert among the single emails when the records written fire none', () => {
    const flowOnly = [
      { objectApiName: 'Contact', limit: 'SingleEmail' as const, perRecord: 1, sentBy: ['Flow'] },
      { objectApiName: 'Case', limit: 'DailyWorkflowEmails' as const, perRecord: 1, sentBy: ['R'] },
    ];

    const checks = countedEmailChecksOf(plan, flowOnly, developerEdition);
    expect(checks.map((check) => check.limit)).toEqual(['SingleEmail', 'DailyWorkflowEmails']);
    for (const check of checks) expect(check).not.toHaveProperty('alertsCounted');
  });
});

describe('countedTargetEmails', () => {
  const flow = (over: Partial<ForgeTargetFlow>): ForgeTargetFlow => ({
    apiName: 'F',
    label: 'F',
    timing: 'afterSave',
    startsOn: 'create',
    condition: 'read',
    permissions: [],
    messages: [],
    ...over,
  });
  /** A Developer Edition's contact flow, read: two single emails a contact created. */
  const welcome = flow({
    label: 'Contact welcome',
    messages: [
      { kind: 'email', name: 'Send welcome', limit: 'SingleEmail' },
      { kind: 'email', name: 'Send follow up', limit: 'SingleEmail' },
    ],
  });
  const targetOf = (
    objects: ForgeTargetAutomation['objects'],
    unread: ForgeTargetAutomation['unread'] = [],
  ): ForgeTargetAutomation => ({
    objectsRead: objects.map((object) => object.objectApiName),
    objects,
    unread,
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 4,
  });
  const planOf = (...objects: Array<[string, number]>) =>
    writePlanOf(
      objects.map(([objectApiName, counted]) => ({
        objectApiName,
        rows: [],
        counted: { rows: counted },
      })),
    );
  const count = (plan: ReturnType<typeof planOf>, automation: ForgeTargetAutomation) =>
    countedTargetEmails({
      plan,
      objects: plan.objects.map((object) => object.objectApiName),
      readAutomation: async () => automation,
      readLimits: async () => ({
        SingleEmail: { max: 15, remaining: 15 },
        DailyWorkflowEmails: { max: 8_040, remaining: 8_040 },
      }),
    });

  it('says the emails of a flow whose definition was not read were not counted, naming it, beside those it counted', async () => {
    // Past the read's bound, a flow's start condition and actions are not
    // read: it was counted as sending nothing, and nothing asked.
    const emails = await count(
      planOf(['Contact', 5]),
      targetOf([
        {
          objectApiName: 'Contact',
          flows: [welcome, flow({ label: 'Contact nurture', condition: 'notRead' })],
          triggers: [],
        },
      ]),
    );

    expect(emails.checks).toEqual([
      expect.objectContaining({ limit: 'SingleEmail', emails: 10, verdict: 'fits' }),
      expect.objectContaining({ limit: 'DailyWorkflowEmails', emails: 10, verdict: 'fits' }),
    ]);
    expect(emails.unread).toBe('the definition of Contact nurture on Contact');
  });

  it("names, per object, a process and a workflow rule whose definition the target refused, after the flows' refusal", async () => {
    const emails = await count(
      planOf(['Contact', 5], ['Lead', 3]),
      targetOf(
        [
          {
            objectApiName: 'Lead',
            flows: [],
            triggers: [],
            processes: [flow({ label: 'Lead routing', condition: 'unreadable' })],
            workflowRules: [flow({ label: 'Lead alert', condition: 'unreadable' })],
          },
        ],
        [
          { part: 'flows', reason: 'INSUFFICIENT_ACCESS' },
          { part: 'definitions', reason: 'INSUFFICIENT_ACCESS' },
        ],
      ),
    );

    expect(emails.checks).toEqual([]);
    expect(emails.unread).toBe(
      "the target's flows: INSUFFICIENT_ACCESS; the definitions of Lead alert, Lead routing on Lead",
    );
  });

  it('names no flow that runs before the save, that a bypass keeps quiet, that starts on an update alone, or of an object the run inserts none of', async () => {
    const emails = await count(
      planOf(['Contact', 5], ['Account', 0]),
      targetOf([
        {
          objectApiName: 'Contact',
          flows: [
            welcome,
            flow({ label: 'Contact defaults', timing: 'beforeSave', condition: 'notRead' }),
            flow({ label: 'Contact edited', startsOn: 'update', condition: 'notRead' }),
            flow({
              label: 'Contact quiet',
              condition: 'unreadable',
              permissions: [{ name: 'Load_Data', bypass: true, held: true }],
            }),
          ],
          triggers: [],
        },
        {
          objectApiName: 'Account',
          flows: [flow({ label: 'Account welcome', condition: 'notRead' })],
          triggers: [],
        },
      ]),
    );

    expect(emails.unread).toBeUndefined();
    expect(emails.checks).toEqual([
      expect.objectContaining({ limit: 'SingleEmail', emails: 10 }),
      expect.objectContaining({ limit: 'DailyWorkflowEmails', emails: 10 }),
    ]);
  });

  it('names ten of the flows of an object, and how many more', async () => {
    const flows = Array.from({ length: 12 }, (_, i) =>
      flow({ label: `Flow ${String(i + 1).padStart(2, '0')}`, condition: 'notRead' }),
    );

    const emails = await count(
      planOf(['Contact', 5]),
      targetOf([{ objectApiName: 'Contact', flows, triggers: [] }]),
    );

    expect(emails.unread).toBe(
      'the definitions of Flow 01, Flow 02, Flow 03, Flow 04, Flow 05, Flow 06, Flow 07, ' +
        'Flow 08, Flow 09, Flow 10 and 2 more on Contact',
    );
  });

  it('says why the emails of a flow a package installed were not counted, naming the package', async () => {
    // Probed on a Developer Edition: a package's flow after the save, its
    // active version named `<its name>-1`, is never read, whoever reads it.
    const emails = await count(
      planOf(['Contact', 5]),
      targetOf([
        {
          objectApiName: 'Contact',
          flows: [
            flow({
              apiName: 'survey_kit__Contact_Feedback',
              label: 'Contact feedback',
              condition: 'unreadable',
            }),
          ],
          triggers: [],
        },
      ]),
    );

    expect(emails.unread).toBe(
      'the definition of Contact feedback (hidden by the package survey_kit) on Contact',
    );
  });

  it('names the package that hides a flow whose API name holds no namespace', async () => {
    const emails = await count(
      planOf(['Contact', 5]),
      targetOf([
        {
          objectApiName: 'Contact',
          flows: [
            flow({
              apiName: 'Send_the_reminder',
              label: 'Send the reminder',
              condition: 'unreadable',
              hiddenByPackage: 'shelter_kit',
            }),
          ],
          triggers: [],
        },
      ]),
    );

    expect(emails.unread).toBe(
      'the definition of Send the reminder (hidden by the package shelter_kit) on Contact',
    );
  });
});

describe('emailsUncountedOf', () => {
  const flow = (over: Partial<ForgeTargetFlow>): ForgeTargetFlow => ({
    apiName: 'F',
    label: 'F',
    timing: 'afterSave',
    startsOn: 'create',
    condition: 'read',
    permissions: [],
    messages: [],
    ...over,
  });
  const automationOf = (
    objects: ForgeTargetAutomation['objects'],
    unread: ForgeTargetAutomation['unread'] = [],
  ): Pick<ForgeTargetAutomation, 'objects' | 'unread'> => ({ objects, unread });
  /** The writes a rewind of contacts' updates and cases' deletes makes. */
  const rewound = (objectApiName: string, write: ForgeAutomationWrite): boolean =>
    (objectApiName === 'Contact' && write === 'update') ||
    (objectApiName === 'Case' && write === 'delete');

  it('names a flow on an update and one before a delete whose definitions were not read, when those writes are made', () => {
    const uncounted = emailsUncountedOf(
      automationOf([
        {
          objectApiName: 'Contact',
          flows: [flow({ label: 'Contact edited', startsOn: 'update', condition: 'notRead' })],
          triggers: [],
        },
        {
          objectApiName: 'Case',
          flows: [
            flow({
              label: 'Case closing',
              timing: 'beforeDelete',
              startsOn: 'delete',
              condition: 'unreadable',
            }),
          ],
          triggers: [],
        },
      ]),
      rewound,
    );

    expect(uncounted).toBe('the definitions of Contact edited on Contact; Case closing on Case');
  });

  it('names nothing of a flow read, one before the save, one a held bypass keeps quiet, or one of an object not written', () => {
    const uncounted = emailsUncountedOf(
      automationOf([
        {
          objectApiName: 'Contact',
          flows: [
            flow({ label: 'Contact read', startsOn: 'update' }),
            flow({
              label: 'Contact defaults',
              timing: 'beforeSave',
              startsOn: 'update',
              condition: 'notRead',
            }),
            flow({
              label: 'Contact quiet',
              startsOn: 'update',
              condition: 'unreadable',
              permissions: [{ name: 'Load_Data', bypass: true, held: true }],
            }),
            flow({ label: 'Contact created', startsOn: 'create', condition: 'notRead' }),
          ],
          triggers: [],
        },
        {
          objectApiName: 'Lead',
          flows: [flow({ label: 'Lead edited', startsOn: 'update', condition: 'notRead' })],
          triggers: [],
        },
      ]),
      rewound,
    );

    expect(uncounted).toBeUndefined();
  });

  it('names once a flow that starts on both writes it fires on', () => {
    const uncounted = emailsUncountedOf(
      automationOf([
        {
          objectApiName: 'Contact',
          flows: [
            flow({ label: 'Contact saved', startsOn: 'createAndUpdate', condition: 'notRead' }),
          ],
          triggers: [],
        },
      ]),
      (objectApiName) => objectApiName === 'Contact',
    );

    expect(uncounted).toBe('the definition of Contact saved on Contact');
  });

  it('names the parts of the automation that send emails the read could not take, after whose they are', () => {
    const automation = automationOf(
      [],
      [
        { part: 'flows', reason: 'INSUFFICIENT_ACCESS' },
        { part: 'triggers', reason: 'INSUFFICIENT_ACCESS' },
        { part: 'workflowRules', reason: 'INVALID_TYPE' },
      ],
    );

    expect(emailsUncountedOf(automation, rewound, "the org's")).toBe(
      "the org's flows: INSUFFICIENT_ACCESS; the org's workflow rules: INVALID_TYPE",
    );
    expect(emailsUncountedOf(automation, rewound)).toBe(
      "the target's flows: INSUFFICIENT_ACCESS; the target's workflow rules: INVALID_TYPE",
    );
  });

  it('counts as written by a run the inserts of the objects its plan holds records of, and nothing else', () => {
    const plan = writePlanOf([
      { objectApiName: 'Contact', rows: [], counted: { rows: 3 } },
      { objectApiName: 'Account', rows: [], counted: { rows: 0 } },
    ]);
    const inserts = insertsOf(plan);

    expect(inserts('Contact', 'insert')).toBe(true);
    expect(inserts('Contact', 'update')).toBe(false);
    expect(inserts('Account', 'insert')).toBe(false);
    expect(inserts('Case', 'insert')).toBe(false);
  });

  describe('for any automation', () => {
    const OBJECTS = ['Account', 'Contact', 'Case'] as const;
    const WRITES: readonly ForgeAutomationWrite[] = ['insert', 'update', 'delete', 'undelete'];
    /** The writes that start a flow, a process or a rule, by what it starts on. */
    const STARTS: Record<ForgeTargetFlow['startsOn'], readonly ForgeAutomationWrite[]> = {
      create: ['insert'],
      update: ['update'],
      createAndUpdate: ['insert', 'update'],
      delete: ['delete'],
    };
    const entryArb = fc.record({
      timing: fc.constantFrom<ForgeTargetFlow['timing']>('beforeSave', 'afterSave', 'beforeDelete'),
      startsOn: fc.constantFrom<ForgeTargetFlow['startsOn']>(
        'create',
        'update',
        'createAndUpdate',
        'delete',
      ),
      condition: fc.constantFrom<ForgeTargetFlow['condition']>('read', 'notRead', 'unreadable'),
      quiet: fc.boolean(),
    });
    const objectArb = fc.record({
      flows: fc.array(entryArb, { maxLength: 3 }),
      processes: fc.array(entryArb, { maxLength: 3 }),
      workflowRules: fc.array(entryArb, { maxLength: 3 }),
    });
    const caseArb = fc.record({
      objects: fc.tuple(objectArb, objectArb, objectArb),
      written: fc.subarray(
        OBJECTS.flatMap((object) => WRITES.map((write) => `${object}:${write}`)),
      ),
      unread: fc.subarray([
        'flows',
        'processes',
        'workflowRules',
        'triggers',
        'conditions',
      ] as const),
    });

    it('says nothing exactly when every flow, process and rule that may send on a write made was read, and names only those that were not', async () => {
      await fc.assert(
        fc.property(caseArb, (drawn) => {
          let n = 0;
          // Labels of one width, none inside another.
          const labelled = (entries: (typeof drawn.objects)[number]['flows']) =>
            entries.map(({ quiet, ...entry }) =>
              flow({
                ...entry,
                label: `F${String(n++).padStart(2, '0')}`,
                permissions: quiet ? [{ name: 'Load_Data', bypass: true, held: true }] : [],
              }),
            );
          const objects = OBJECTS.map((objectApiName, i) => ({
            objectApiName,
            flows: labelled(drawn.objects[i].flows),
            triggers: [],
            processes: labelled(drawn.objects[i].processes),
            workflowRules: labelled(drawn.objects[i].workflowRules),
          }));
          const written = new Set(drawn.written);
          const writes = (objectApiName: string, write: ForgeAutomationWrite) =>
            written.has(`${objectApiName}:${write}`);
          const automation = automationOf(
            objects,
            drawn.unread.map((part) => ({ part, reason: 'REFUSED' })),
          );

          const uncounted = emailsUncountedOf(automation, writes);

          const unreadSenders = objects.flatMap((object) =>
            [...object.flows, ...object.processes, ...object.workflowRules].filter(
              (entry) =>
                STARTS[entry.startsOn].some((write) => writes(object.objectApiName, write)) &&
                entry.timing !== 'beforeSave' &&
                !entry.permissions.some((p) => p.bypass && p.held === true) &&
                entry.condition !== 'read',
            ),
          );
          const partsUnread = drawn.unread.some((part) =>
            ['flows', 'processes', 'workflowRules'].includes(part),
          );
          expect(uncounted === undefined).toBe(unreadSenders.length === 0 && !partsUnread);
          const named = new Set(unreadSenders.map((entry) => entry.label));
          for (const entry of objects.flatMap((o) => [
            ...o.flows,
            ...o.processes,
            ...o.workflowRules,
          ])) {
            expect(uncounted?.includes(entry.label) ?? false).toBe(named.has(entry.label));
          }
        }),
        { numRuns: 300 },
      );
    });
  });
});

describe('emailRefusal', () => {
  const check = {
    limit: 'SingleEmail' as const,
    objects: [{ objectApiName: 'Contact', rows: 30, perRecord: 2, sentBy: ['Contact welcome'] }],
    emails: 60,
  };

  it('refuses a command-line run past what the target has left of a daily limit', () => {
    expect(emailRefusal([{ ...check, verdict: 'exceeds', remaining: 15, max: 15 }], 'TARGET')).toBe(
      "The target's automation would make TARGET send about 60 single emails, 15 of 15 left " +
        'today: past them, each record whose flow fails in the save is refused ' +
        "(CANNOT_EXECUTE_FLOW_TRIGGER), and the org's own emails stop for the rest of the day. " +
        "Assign the user a bypass that keeps what sends quiet — muting the target's automation " +
        'for the run (--mute-automation on the command line, the Mute box on a page) assigns, ' +
        "for the run alone, those the target's flows test — or write fewer records.",
    );
  });

  it('says one email of a limit in the singular, in the refusal and in the gate’s line', () => {
    // A clone of one contact into a Developer Edition said "about 1 single
    // emails", live.
    const one = {
      limit: 'SingleEmail' as const,
      objects: [{ objectApiName: 'Contact', rows: 1, perRecord: 1, sentBy: ['Contact welcome'] }],
      emails: 1,
      verdict: 'exceeds' as const,
      remaining: 0,
      max: 15,
    };

    expect(emailRefusal([one], 'TARGET')).toContain(
      'would make TARGET send about 1 single email, 0 of 15 left today',
    );
    expect(emailCheckLines([one], 'TARGET')[0]).toContain(
      'these records make TARGET send about 1 single email (1 per Contact',
    );
    expect(
      emailCheckLines(
        [{ ...one, limit: 'DailyWorkflowEmails', emails: 2, verdict: 'fits', remaining: 9 }],
        'TARGET',
      )[0],
    ).toContain('send about 2 workflow emails (');
    expect(emailsOfLimit(1, 'DailyWorkflowEmails')).toBe('1 workflow email');
    expect(emailsOfLimit(0, 'SingleEmail')).toBe('0 single emails');
  });

  it('refuses nothing that fits, or that no limit could be read for', () => {
    expect(
      emailRefusal([{ ...check, verdict: 'fits', remaining: 90, max: 100 }], 'T'),
    ).toBeUndefined();
    expect(
      emailRefusal([{ ...check, verdict: 'unread', unread: 'no access' }], 'T'),
    ).toBeUndefined();
  });
});

describe('storageCheckOf', () => {
  const plan = (megabytes: number) => ({ storageBytes: megabytes * MB });

  it('fits under 80 % of what the target has left past the rounding of what it says', () => {
    expect(storageCheckOf(plan(7.6), { maxMB: 200, remainingMB: 10 }).verdict).toBe('fits');
    expect(storageCheckOf(plan(7.7), { maxMB: 200, remainingMB: 10 }).verdict).toBe('near');
  });

  it('comes near past 80 % of it, which a load leaves less of than the org says', () => {
    expect(storageCheckOf(plan(8.5), { maxMB: 200, remainingMB: 10 }).verdict).toBe('near');
  });

  it('exceeds past what is left, and on an org already over its allocation', () => {
    expect(storageCheckOf(plan(10.5), { maxMB: 200, remainingMB: 10 }).verdict).toBe('exceeds');
    expect(storageCheckOf(plan(0.01), { maxMB: 200, remainingMB: -4 }).verdict).toBe('exceeds');
  });

  it('counts what is left past the half MB the rounding of /limits may hide, and says it when it decides', () => {
    // A trap org of 5 MB holding about 0.4 MB said 5 left: a plan of 4.8 MB
    // went through a gate that read the 5 as room, and the org refused the
    // last records it wrote.
    const check = storageCheckOf(plan(4.8), { maxMB: 5, remainingMB: 5 });

    expect(check).toMatchObject({ verdict: 'exceeds', remainingMB: 5, maxMB: 5 });
    expect(storageRefusal(check, 'TGT')).toBe(
      'The records to write take about 4.8 MB of data storage, and TGT has 5 MB left of 5 MB ' +
        '(up to 0.5 MB of it may be taken already: Salesforce says it to the MB): leave objects ' +
        'out, lower the records per object, or free data storage in TGT.',
    );
    expect(storageCheckOf(plan(3.6), { maxMB: 5, remainingMB: 5 }).verdict).toBe('fits');
    expect(storageCheckOf(plan(3.7), { maxMB: 5, remainingMB: 5 }).verdict).toBe('near');
  });

  it('takes off what runs from this machine wrote that /limits has not counted yet, and says so', () => {
    const uncountedWrites = { mb: 2.1, runs: 1, minutes: 2 };
    const check = storageCheckOf(plan(3), { maxMB: 5, remainingMB: 5, uncountedWrites });

    expect(check).toMatchObject({ verdict: 'exceeds', remainingMB: 5, uncountedWrites });
    expect(storageRefusal(check, 'TGT')).toBe(
      'The records to write take about 3 MB of data storage, and TGT has 5 MB left of 5 MB ' +
        '(about 2.1 MB of it taken by what a run from this machine wrote to TGT in the last 2 ' +
        'minute(s), which Salesforce has not counted yet): leave objects out, lower the records ' +
        'per object, or free data storage in TGT.',
    );
    expect(
      writePlanLines(
        writePlanOf([{ objectApiName: 'Contact', rows: rows(30) }]),
        storageCheckOf(plan(0.06), { maxMB: 5, remainingMB: 5, uncountedWrites }),
        'TGT',
      ),
    ).toContain(
      '  data storage of TGT: 5 MB left of 5 MB (about 2.1 MB of it taken by what a run from this ' +
        'machine wrote to TGT in the last 2 minute(s), which Salesforce has not counted yet)',
    );
  });

  it('says why it could not tell, and keeps the estimate', () => {
    expect(storageCheckOf(plan(2), { unread: 'INSUFFICIENT_ACCESS' })).toEqual({
      verdict: 'unread',
      estimateMB: 2,
      unread: 'INSUFFICIENT_ACCESS',
    });
  });

  it('gives the confirmation what it says of each', () => {
    expect(confirmationStorageOf(storageCheckOf(plan(9), { maxMB: 200, remainingMB: 10 }))).toEqual(
      { estimateMB: 9, maxMB: 200, remainingMB: 10, near: true },
    );
    expect(confirmationStorageOf(storageCheckOf(plan(1), { unread: 'refused' }))).toEqual({
      estimateMB: 1,
      unread: 'refused',
    });
  });

  it('gives the question near what is left what runs from this machine wrote that the org has not counted yet', () => {
    // 3 MB against 5 MB said left is near only once the 1.2 MB a run just
    // wrote is taken off: the question said 5 MB left, and nothing of it.
    // Against the 3.8 MB that leaves, 3 MB is near only once the half MB of
    // the rounding is off too, which the question then says.
    const uncountedWrites = { mb: 1.2, runs: 1, minutes: 1 };
    expect(
      confirmationStorageOf(storageCheckOf(plan(3), { maxMB: 5, remainingMB: 5, uncountedWrites })),
    ).toEqual({
      estimateMB: 3,
      maxMB: 5,
      remainingMB: 5,
      near: true,
      uncountedWrites,
      roundingMB: 0.5,
    });
    expect(
      confirmationStorageOf(
        storageCheckOf(plan(3), {
          maxMB: 5,
          remainingMB: 5,
          uncountedWrites: { ...uncountedWrites, mb: 1.5 },
        }),
      ),
    ).not.toHaveProperty('roundingMB');
  });

  it('gives the question the half MB of the rounding when it alone makes the rows near what is left', () => {
    // 3.7 MB against 5 MB said left is 74 %: the question asked it as more
    // than 80 % of what is left, saying 5 MB left and nothing of the 4.5 MB
    // the gate judged it against.
    expect(confirmationStorageOf(storageCheckOf(plan(3.7), { maxMB: 5, remainingMB: 5 }))).toEqual({
      estimateMB: 3.7,
      maxMB: 5,
      remainingMB: 5,
      near: true,
      roundingMB: 0.5,
    });
    // Past 80 % of what the org says, the rounding decides nothing: unsaid.
    expect(
      confirmationStorageOf(storageCheckOf(plan(4.1), { maxMB: 5, remainingMB: 5 })),
    ).not.toHaveProperty('roundingMB');
    // And the command line's line says it where it says what is left.
    expect(
      writePlanLines(
        writePlanOf([{ objectApiName: 'Contact', rows: rows(30) }]),
        storageCheckOf(plan(3.7), { maxMB: 5, remainingMB: 5 }),
        'TGT',
      ),
    ).toContain(
      '  data storage of TGT: 5 MB left of 5 MB (up to 0.5 MB of it may be taken already: ' +
        'Salesforce says it to the MB)',
    );
    expect(
      writePlanLines(
        writePlanOf([{ objectApiName: 'Contact', rows: rows(30) }]),
        storageCheckOf(plan(4.1), { maxMB: 5, remainingMB: 5 }),
        'TGT',
      ),
    ).toContain('  data storage of TGT: 5 MB left of 5 MB');
  });

  it('names a run still writing apart from those that ended', () => {
    const words = (uncountedWrites: UncountedWrites): string =>
      storageRefusal(
        storageCheckOf(plan(4), { maxMB: 5, remainingMB: 5, uncountedWrites }),
        'TGT',
      ) ?? '';

    expect(words({ mb: 2, runs: 1, minutes: 3, writing: 1 })).toContain(
      '(about 2 MB of it taken by what a run from this machine is still writing to TGT, begun 3 ' +
        'minute(s) ago, which Salesforce has not counted yet)',
    );
    expect(words({ mb: 2, runs: 3, minutes: 4, writing: 1 })).toContain(
      '(about 2 MB of it taken by what 3 runs from this machine wrote to TGT in the last 4 ' +
        'minute(s), 1 of them still writing, which Salesforce has not counted yet)',
    );
  });
});

describe('formatMB', () => {
  it('rounds an estimate up, to two decimals under 10 MB', () => {
    expect(formatMB(0)).toBe('0');
    expect(formatMB(74 / 1024)).toBe('0.08');
    expect(formatMB(0.0001)).toBe('0.01');
    expect(formatMB(66.81)).toBe('66.9');
  });

  it('says an amount and the bound it is past with the decimals that tell them apart', () => {
    // Both rounded up to two decimals, a fit took "0.01 MB, past the 0.01 MB
    // that fit" for 0.0039 MB against 0.001 MB.
    expect(formatMBPast(0.00390625, 0.001)).toEqual({ over: '0.004', bound: '0.001' });
    // As formatMB says each where it already tells them apart.
    expect(formatMBPast(0.09, 0.04)).toEqual({ over: '0.09', bound: '0.04' });
    expect(formatMBPast(66.81, 4.69)).toEqual({ over: '66.9', bound: '4.69' });
    expect(formatMBPast(4.6951, 4.691)).toEqual({ over: '4.696', bound: '4.691' });
    expect(formatMBPast(0.0001, 0)).toEqual({ over: '0.01', bound: '0' });
  });

  it('keeps a value the float holds a hair above its decimal at that decimal', () => {
    // 4.69 × 100 is 469.00000000000006 in floating point.
    expect(formatMB(4.69)).toBe('4.69');
    expect(formatMB(12.3)).toBe('12.3');
  });
});

describe('what fires as a run inserts', () => {
  const flow = (over: Partial<ForgeTargetFlow>): ForgeTargetFlow => ({
    apiName: 'F',
    label: 'F',
    timing: 'afterSave',
    startsOn: 'create',
    condition: 'read',
    permissions: [],
    ...over,
  });
  const automation: ForgeTargetAutomation = {
    objectsRead: ['Contact', 'Case', 'Account'],
    objects: [
      {
        objectApiName: 'Contact',
        flows: [
          flow({
            label: 'Contact welcome',
            permissions: [{ name: 'Load_Data', bypass: true }],
          }),
          flow({ label: 'Contact updated', startsOn: 'update', permissions: [] }),
          flow({
            label: 'Contact audit',
            startsOn: 'update',
            permissions: [{ name: 'Skip_Audit', bypass: true }],
          }),
        ],
        triggers: [],
      },
      {
        objectApiName: 'Case',
        flows: [],
        triggers: [{ name: 'CaseTrigger', events: ['beforeInsert', 'afterUpdate'] }],
      },
      {
        objectApiName: 'Account',
        flows: [],
        triggers: [{ name: 'AccountCleanup', events: ['afterDelete'] }],
      },
    ],
    unread: [
      { part: 'conditions', reason: 'MALFORMED_QUERY' },
      { part: 'triggers', reason: 'INSUFFICIENT_ACCESS: the Tooling API is off' },
    ],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 4,
  };

  it('names each flow and trigger that fires on insert, with its object and kind', () => {
    expect(firedOnInsertOf(automation)).toEqual([
      { objectApiName: 'Contact', kind: 'flow', name: 'Contact welcome' },
      { objectApiName: 'Case', kind: 'trigger', name: 'CaseTrigger' },
    ]);
  });

  it('names the permissions that keep a flow firing on insert quiet, and no other', () => {
    expect(runBypassesOf(automation)).toEqual(['Load_Data']);
  });

  it('says what could not be read of what fires, a start condition aside', () => {
    expect(automationUnreadOf(automation)).toEqual([
      { part: 'triggers', reason: 'INSUFFICIENT_ACCESS: the Tooling API is off' },
    ]);
  });

  it('gives the command line the reason it refuses to write, naming the automation', () => {
    expect(automationRefusal(automation, 'TGT')).toBe(
      'TGT runs automation on the records this clone inserts: Contact: flow "Contact welcome"; ' +
        'Case: Apex trigger CaseTrigger. The Apex triggers of TGT could not be read ' +
        '(INSUFFICIENT_ACCESS: the Tooling API is off), so what fires as the clone inserts is ' +
        'not known. Nothing was written. Add --accept-automation to clone all the same, or turn ' +
        'that automation off in TGT first.',
    );
  });

  it('leaves out a flow a bypass the run writes as holds keeps quiet, as the Automation tab does', () => {
    const held: ForgeTargetAutomation = {
      ...automation,
      objects: [
        {
          objectApiName: 'Contact',
          flows: [
            flow({
              label: 'Contact welcome',
              permissions: [{ name: 'Load_Data', bypass: true, held: true }],
            }),
          ],
          triggers: [],
        },
      ],
      unread: [],
    };

    expect(firedOnInsertOf(held)).toEqual([]);
    expect(automationRefusal(held, 'TGT')).toBeUndefined();
  });

  it('names a process and a workflow rule that fire on insert for what they are, not as triggers', () => {
    const older: ForgeTargetAutomation = {
      ...automation,
      objects: [
        {
          objectApiName: 'Lead',
          flows: [],
          triggers: [],
          processes: [flow({ label: 'Lead routing' })],
          workflowRules: [flow({ label: 'Lead alert' })],
        },
      ],
      unread: [],
    };

    // In the order the platform runs them: workflow rules, then processes.
    expect(firedOnInsertOf(older).map(({ kind }) => kind)).toEqual(['workflowRule', 'process']);
    expect(automationRefusal(older, 'TGT')).toContain(
      'Lead: workflow rule "Lead alert"; Lead: process "Lead routing".',
    );
  });

  it('counts as unknown what the processes and workflow rules not read hide, and not the rules that decide nothing', () => {
    const blind: ForgeTargetAutomation = {
      ...automation,
      objects: [],
      unread: [
        { part: 'processes', reason: 'P' },
        { part: 'workflowRules', reason: 'W' },
        { part: 'definitions', reason: 'D' },
        { part: 'assignmentRules', reason: 'A' },
        { part: 'duplicateRules', reason: 'R' },
        { part: 'userPermissions', reason: 'U' },
      ],
    };

    expect(automationUnreadOf(blind)).toEqual([
      { part: 'processes', reason: 'P' },
      { part: 'workflowRules', reason: 'W' },
    ]);
    expect(automationRefusal(blind, 'TGT')).toContain(
      'The Process Builder processes of TGT could not be read (P)',
    );
  });

  it('gives it none when nothing fires on insert and everything was read', () => {
    expect(
      automationRefusal(
        { objects: [automation.objects[2]], unread: [{ part: 'conditions', reason: 'x' }] },
        'TGT',
      ),
    ).toBeUndefined();
  });
});

/** A node of a discovered graph, included unless told. */
function graphNode(objectApiName: string, overrides: Partial<ForgeGraphNode> = {}): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: 5,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 5,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
    ...overrides,
  };
}

/** A lookup of `child` at `parent`, one the child may be written without unless told. */
function lookup(
  parent: string,
  child: string,
  overrides: Partial<ForgeGraphEdge> = {},
): ForgeGraphEdge {
  return {
    sourceObject: parent,
    targetObject: child,
    relationshipName: `${parent}To${child}`,
    type: 'lookup',
    ...overrides,
  };
}

describe('the tables a run reads past the ceiling', () => {
  const graph = {
    nodes: [
      graphNode('Account', { recordCount: 12_000 }),
      graphNode('Task', { recordCount: 2_400_000 }),
      graphNode('EmailMessage', { recordCount: 80_000 }),
      graphNode('Event', { recordCount: 900_000, included: false }),
      graphNode('Custom__c', { recordCount: 0, recordCountUnknown: true }),
    ],
  };

  it('names, the most first, the tables written past 50 000 rows when nothing caps the read', () => {
    expect(READ_CEILING_PER_OBJECT).toBe(50_000);
    expect(objectsAboveReadCeiling(graph, undefined)).toEqual([
      { objectApiName: 'Task', rows: 2_400_000 },
      { objectApiName: 'EmailMessage', rows: 80_000 },
    ]);
  });

  it('names none under a cap per object at or below the ceiling', () => {
    expect(objectsAboveReadCeiling(graph, 1_000)).toEqual([]);
    expect(objectsAboveReadCeiling(graph, 50_000)).toEqual([]);
  });

  it('counts a table under a cap above the ceiling for no more than the cap', () => {
    expect(objectsAboveReadCeiling(graph, 60_000)).toEqual([
      { objectApiName: 'Task', rows: 60_000 },
      { objectApiName: 'EmailMessage', rows: 60_000 },
    ]);
  });

  it('takes a cap of zero or less for none, as the read does', () => {
    expect(objectsAboveReadCeiling(graph, 0)).toEqual(objectsAboveReadCeiling(graph, undefined));
  });
});

describe('the objects a run updates after inserting them', () => {
  it('counts an object holding a lookup at itself: the second pass fills it in', () => {
    expect(
      objectsUpdatedAfterInsert({
        nodes: [graphNode('Account')],
        edges: [lookup('Account', 'Account')],
      }),
    ).toEqual([{ objectApiName: 'Account', steps: ['lookups'] }]);
  });

  it('counts every member of a cycle holding a lookup at another, whichever the write order puts first', () => {
    // Contact.AccountId and Account.Primary_Contact__c: one of the two is left
    // empty at insert, and which is the write order's.
    expect(
      objectsUpdatedAfterInsert({
        nodes: [graphNode('Account'), graphNode('Contact')],
        edges: [lookup('Account', 'Contact'), lookup('Contact', 'Account')],
      }),
    ).toEqual([
      { objectApiName: 'Account', steps: ['lookups'] },
      { objectApiName: 'Contact', steps: ['lookups'] },
    ]);
  });

  it('counts no update for a lookup at a parent written before its child', () => {
    expect(
      objectsUpdatedAfterInsert({
        nodes: [graphNode('Account'), graphNode('Contact'), graphNode('Case')],
        edges: [lookup('Account', 'Contact'), lookup('Contact', 'Case'), lookup('Account', 'Case')],
      }),
    ).toEqual([]);
  });

  it('counts no update for a lookup never left for the second pass: required, insert-only, or set by no write', () => {
    const nodes = [graphNode('Account'), graphNode('Contact')];
    expect(
      objectsUpdatedAfterInsert({
        nodes,
        edges: [lookup('Account', 'Contact', { required: true }), lookup('Contact', 'Account')],
      }),
    ).toEqual([{ objectApiName: 'Account', steps: ['lookups'] }]);
    expect(
      objectsUpdatedAfterInsert({
        nodes,
        edges: [lookup('Account', 'Contact', { insertOnly: true }), lookup('Contact', 'Account')],
      }),
    ).toEqual([{ objectApiName: 'Account', steps: ['lookups'] }]);
    expect(
      objectsUpdatedAfterInsert({
        nodes,
        edges: [lookup('Contact', 'Account', { settable: false }), lookup('Account', 'Contact')],
      }),
    ).toEqual([]);
  });

  it('counts no update on an object the run does not write', () => {
    expect(
      objectsUpdatedAfterInsert({
        nodes: [
          graphNode('Account'),
          graphNode('Contact', { included: false, leftOutByUser: true }),
        ],
        edges: [
          lookup('Account', 'Contact'),
          lookup('Contact', 'Account'),
          lookup('Contact', 'Contact'),
        ],
      }),
    ).toEqual([]);
  });

  it('counts the orders and contracts the run writes: those past Draft get their status back', () => {
    expect(
      objectsUpdatedAfterInsert({ nodes: [graphNode('Order'), graphNode('Contract')], edges: [] }),
    ).toEqual([
      { objectApiName: 'Order', steps: ['statuses'] },
      { objectApiName: 'Contract', steps: ['statuses'] },
    ]);
    expect(
      objectsUpdatedAfterInsert(
        { nodes: [graphNode('Order'), graphNode('Contract')], edges: [] },
        { leftOut: new Set(['Order']) },
      ),
    ).toEqual([{ objectApiName: 'Contract', steps: ['statuses'] }]);
  });

  it("counts an event's invitees, given back their answer", () => {
    expect(
      objectsUpdatedAfterInsert({
        nodes: [graphNode('Event'), graphNode('EventRelation')],
        edges: [lookup('Event', 'EventRelation', { required: true })],
      }),
    ).toEqual([{ objectApiName: 'EventRelation', steps: ['invitees'] }]);
  });

  it("counts the relations of contacts with accounts, that with its own account given the source's fields", () => {
    expect(
      objectsUpdatedAfterInsert({
        nodes: [graphNode('Account'), graphNode('Contact'), graphNode('AccountContactRelation')],
        edges: [lookup('Account', 'Contact')],
      }),
    ).toEqual([{ objectApiName: 'AccountContactRelation', steps: ['relations'] }]);
  });

  it('counts the Knowledge articles, published once they went in as drafts', () => {
    expect(
      objectsUpdatedAfterInsert({
        nodes: [graphNode('Case'), graphNode('Knowledge__kav')],
        edges: [],
      }),
    ).toEqual([{ objectApiName: 'Knowledge__kav', steps: ['publications'] }]);
  });

  it('counts, on a retry, every object holding a lookup at another the run writes', () => {
    expect(
      objectsUpdatedAfterInsert(
        {
          nodes: [graphNode('Account'), graphNode('Contact')],
          edges: [lookup('Account', 'Contact')],
        },
        { retry: true },
      ),
    ).toEqual([{ objectApiName: 'Contact', steps: ['retry'] }]);
  });

  it('counts, with an upsert, every object the run writes', () => {
    expect(
      objectsUpdatedAfterInsert(
        {
          nodes: [graphNode('Account'), graphNode('Contract')],
          edges: [lookup('Account', 'Contract', { required: true })],
        },
        { upsert: true },
      ),
    ).toEqual([
      { objectApiName: 'Account', steps: ['upsert'] },
      { objectApiName: 'Contract', steps: ['statuses', 'upsert'] },
    ]);
  });

  it('says each step once, in its order', () => {
    expect(
      updateStepsOf([
        { objectApiName: 'Order', steps: ['statuses', 'upsert'] },
        { objectApiName: 'Account', steps: ['lookups', 'upsert'] },
      ]),
    ).toEqual(['lookups', 'statuses', 'upsert']);
  });
});

describe('what fires as a run updates the records it inserted', () => {
  const flow = (over: Partial<ForgeTargetFlow>): ForgeTargetFlow => ({
    apiName: 'F',
    label: 'F',
    timing: 'afterSave',
    startsOn: 'update',
    condition: 'read',
    permissions: [],
    ...over,
  });
  const automation: ForgeTargetAutomation = {
    objectsRead: ['Order', 'Account'],
    objects: [
      {
        objectApiName: 'Order',
        flows: [
          flow({ label: 'Order sync', permissions: [{ name: 'Skip_Sync', bypass: true }] }),
          flow({ label: 'Order created', startsOn: 'create' }),
        ],
        triggers: [],
      },
      {
        objectApiName: 'Account',
        flows: [flow({ label: 'Account rollup' })],
        triggers: [{ name: 'AccountTrigger', events: ['afterUpdate'] }],
      },
    ],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 5,
  };

  it('names what fires on update on the objects the run updates, and on no other', () => {
    expect(firedOnUpdateOf(automation, ['Order'])).toEqual([
      { objectApiName: 'Order', kind: 'flow', name: 'Order sync' },
    ]);
    expect(firedOnUpdateOf(automation, [])).toEqual([]);
  });

  it('names the bypasses of what fires on insert, and on update of the objects updated', () => {
    expect(runBypassesOf(automation, [])).toEqual([]);
    expect(runBypassesOf(automation, ['Order'])).toEqual(['Skip_Sync']);
  });

  it('refuses the command line a clone whose updates fire automation, naming it and why', () => {
    const refusal = automationRefusal(automation, 'TGT', {
      updated: [{ objectApiName: 'Order', steps: ['statuses'] }],
    });
    expect(refusal).toBe(
      'TGT runs automation on the records this clone inserts: Order: flow "Order created". ' +
        'TGT runs automation as this clone updates records it inserted (an order or a contract ' +
        'given back its status after it went in as a draft): Order: flow "Order sync". ' +
        'Nothing was written. Add --accept-automation to clone all the same, or turn that ' +
        'automation off in TGT first.',
    );
  });

  it('refuses a clone where only an update fires automation', () => {
    const onlyUpdates: ForgeTargetAutomation = { ...automation, objects: [automation.objects[1]] };
    expect(automationRefusal(onlyUpdates, 'TGT')).toBeUndefined();
    expect(
      automationRefusal(onlyUpdates, 'TGT', {
        updated: [{ objectApiName: 'Account', steps: ['lookups'] }],
      }),
    ).toContain(
      'TGT runs automation as this clone updates records it inserted (a lookup filled in once ' +
        'its record exists): Account: Apex trigger AccountTrigger; Account: flow "Account rollup".',
    );
  });

  it('gives the command that assigns the smallest permission set holding a bypass, or says none holds it', () => {
    expect(
      automationRefusal(automation, 'TGT', {
        updated: [{ objectApiName: 'Order', steps: ['statuses'] }],
        assign: [
          {
            permission: 'Skip_Sync',
            permissionSet: 'Sync_Off',
            others: ['Integration'],
            command:
              'sf org assign permset --name Sync_Off --target-org TGT --on-behalf-of u@x.test',
          },
          { permission: 'Skip_Rules', others: [], noneHolds: true },
        ],
      }),
    ).toContain(
      'Sync_Off is the smallest permission set of TGT that holds Skip_Sync; Integration holds it ' +
        'too. Assigned to the user the clone writes as, it keeps quiet what Skip_Sync excludes: ' +
        'sf org assign permset --name Sync_Off --target-org TGT --on-behalf-of u@x.test ' +
        'No permission set of TGT holds Skip_Rules: an admin creates one that includes it, and ' +
        'assigns it to the user the clone writes as. Nothing was written.',
    );
  });
});

describe('the bypasses to assign', () => {
  const flow: ForgeTargetFlow = {
    apiName: 'F',
    label: 'F',
    timing: 'afterSave',
    startsOn: 'create',
    condition: 'read',
    permissions: [
      { name: 'Held_One', bypass: true, held: true },
      { name: 'Load_Data', bypass: true, held: false },
      { name: 'Skip_Rules', bypass: true, held: false },
      { name: 'Never_Read', bypass: true },
    ],
  };
  const automation: Pick<ForgeTargetAutomation, 'objects' | 'bypassGrants'> = {
    objects: [{ objectApiName: 'Contact', flows: [flow], triggers: [] }],
    bypassGrants: [
      {
        permission: 'Load_Data',
        permissionSets: [
          { name: 'Data_Load', label: 'Data load', grants: 1 },
          { name: 'Integration', label: 'Integration', grants: 90 },
        ],
      },
      { permission: 'Skip_Rules', permissionSets: [] },
    ],
  };
  const bypasses = ['Held_One', 'Load_Data', 'Never_Read', 'Skip_Rules'];

  it('leaves out what the user holds, gives the smallest permission set and its command, and says when none holds it', () => {
    expect(
      bypassesToAssign(automation, bypasses, { alias: 'TGT', username: 'u@example.com' }),
    ).toEqual([
      {
        permission: 'Load_Data',
        permissionSet: 'Data_Load',
        others: ['Integration'],
        command:
          'sf org assign permset --name Data_Load --target-org TGT --on-behalf-of u@example.com',
      },
      { permission: 'Never_Read', others: [] },
      { permission: 'Skip_Rules', others: [], noneHolds: true },
    ]);
  });

  it('writes no command without the user the run writes as', () => {
    expect(bypassesToAssign(automation, ['Load_Data'])).toEqual([
      { permission: 'Load_Data', permissionSet: 'Data_Load', others: ['Integration'] },
    ]);
  });
});

describe('what fires as a removal takes the run back', () => {
  const automation: ForgeTargetAutomation = {
    objectsRead: ['Order', 'Account'],
    objects: [
      {
        objectApiName: 'Order',
        flows: [
          {
            apiName: 'Order_Sync',
            label: 'Order sync',
            timing: 'afterSave',
            startsOn: 'update',
            condition: 'read',
            permissions: [],
          },
        ],
        triggers: [{ name: 'OrderTrigger', events: ['beforeDelete'] }],
      },
      {
        objectApiName: 'Account',
        flows: [],
        triggers: [{ name: 'AccountCleanup', events: ['beforeDelete', 'afterDelete'] }],
      },
    ],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 5,
  };

  it('names what fires on delete, with when, and on update of what it sets back to Draft', () => {
    expect(removalAutomationRefusal(automation, 'TGT', { drafted: ['Order'] })).toBe(
      'TGT runs automation on the records this removal deletes: Order: Apex trigger OrderTrigger ' +
        '(before delete); Account: Apex trigger AccountCleanup (before and after delete). TGT ' +
        'runs automation as this removal sets activated records back to Draft, the only way the ' +
        'platform deletes them: Order: flow "Order sync". Nothing was deleted. Add ' +
        '--accept-automation to delete all the same, or turn that automation off in TGT first.',
    );
  });

  it('says, before a removal deletes, per object what fires and when, and that nothing does when nothing does', () => {
    expect(removalAutomationLines(automation, 'TGT', ['Order', 'Account'], ['Order'])).toEqual([
      'removal automation: what TGT runs as the removal deletes the records',
      '  Order: set back to Draft before its delete: flow "Order sync"',
      '  Order: before delete: Apex trigger OrderTrigger',
      '  Account: before and after delete: Apex trigger AccountCleanup',
    ]);
    // The sets the target's duplicate rules made of the records are read with
    // them: counted, they made two leads "the 2 object(s)" of one object.
    expect(
      removalAutomationLines(
        { ...automation, objects: [] },
        'TGT',
        ['Order', 'Lead', 'DuplicateRecordSet'],
        ['Order'],
      ),
    ).toEqual([
      'removal automation: what TGT runs as the removal deletes the records',
      '  nothing fires on Order and Lead, the objects it deletes records of, nor on ' +
        'DuplicateRecordSet, which it reads for sets of those records to delete; nor on Order, ' +
        'set back to Draft before its delete',
    ]);
    expect(
      removalAutomationLines(
        { objects: [], unread: [{ part: 'triggers', reason: 'NO_ACCESS' }] },
        'TGT',
        ['Order', 'Account'],
        [],
      ),
    ).toEqual([
      'removal automation: what TGT runs as the removal deletes the records',
      '  the Apex triggers could not be read: NO_ACCESS',
    ]);
  });

  it('says what Change Data Capture publishes as the removal deletes, and what subscribes to it, as the clone says it, refusing nothing for it', () => {
    // `sandforge clone --remove` of two leads said that nothing fires, and no
    // word of the trigger their change events ran.
    const publishing = {
      ...automation,
      objects: [],
      changeEvents: {
        published: ['Lead'],
        subscribers: [
          {
            objectApiName: 'Lead',
            kind: 'trigger' as const,
            name: 'LeadCdc',
            event: 'LeadChangeEvent',
          },
        ],
      },
    };
    expect(removalAutomationLines(publishing, 'TGT', ['Lead'], [])).toEqual([
      'removal automation: what TGT runs as the removal deletes the records',
      '  nothing fires on Lead, the object it deletes records of, but their change events start ' +
        'what is named below',
      '  change data capture: TGT publishes a change event as a record of Lead is created, ' +
        'updated, deleted or undeleted, whoever writes it: what subscribes to them outside TGT ' +
        'may receive this run’s, and no permission set keeps them in',
      '  change data capture: what subscribes to them in TGT: Apex trigger LeadCdc on ' +
        'LeadChangeEvent; each may run once the write is committed, as the Automated Process ' +
        'user, which the mute does not reach',
    ]);
    expect(removalAutomationRefusal(publishing, 'TGT')).toBeUndefined();
  });

  it('says nothing of an update when nothing is set back to Draft', () => {
    expect(removalAutomationRefusal(automation, 'TGT')).not.toContain('Draft');
  });

  it('gives none when nothing fires on delete and everything was read', () => {
    expect(
      removalAutomationRefusal({ ...automation, objects: [] }, 'TGT', { drafted: ['Order'] }),
    ).toBeUndefined();
    expect(
      removalAutomationRefusal(
        { ...automation, objects: [], unread: [{ part: 'flows', reason: 'NO_ACCESS' }] },
        'TGT',
      ),
    ).toContain(
      'The flows of TGT could not be read (NO_ACCESS), so what fires as the removal deletes is not known.',
    );
  });
});

describe('what fires as a removal takes a whole run back, step by step', () => {
  const automation: ForgeTargetAutomation = {
    objectsRead: ['Contact', 'Account', 'Order'],
    objects: [
      {
        objectApiName: 'Contact',
        flows: [],
        triggers: [{ name: 'ContactBack', events: ['afterUndelete'] }],
      },
      {
        objectApiName: 'Account',
        flows: [
          {
            apiName: 'Account_Touch',
            label: 'Account touch',
            timing: 'afterSave',
            startsOn: 'update',
            condition: 'read',
            permissions: [],
          },
        ],
        triggers: [{ name: 'AccountCleanup', events: ['beforeDelete', 'afterDelete'] }],
      },
      {
        objectApiName: 'Order',
        flows: [
          {
            apiName: 'Order_Sync',
            label: 'Order sync',
            timing: 'afterSave',
            startsOn: 'update',
            condition: 'read',
            permissions: [],
          },
        ],
        triggers: [],
      },
    ],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 5,
  };
  /** A Sync run's removal: what the run deleted, wrote over and created. */
  const steps = {
    bringBack: ['Contact'],
    giveBack: ['Account'],
    setToDraft: ['Order'],
    delete: ['Order', 'Account'],
  };

  const HEADING =
    'removal automation: what TGT runs as the removal brings back records the run deleted, gives ' +
    'back the values from before the run and deletes records';

  it('says per object what each step fires, in the order the removal writes, and that nothing does when nothing does', () => {
    // A Sync run's removal brought records back and gave values back, and
    // the command line said nothing of what those writes fire.
    expect(removalStepsAutomationLines(automation, 'TGT', steps)).toEqual([
      HEADING,
      '  Contact: brought back from the recycle bin: Apex trigger ContactBack',
      '  Account: given back its values from before the run: flow "Account touch"',
      '  Order: set back to Draft before its delete: flow "Order sync"',
      '  Account: before and after delete: Apex trigger AccountCleanup',
    ]);
    expect(removalStepsAutomationLines({ ...automation, objects: [] }, 'TGT', steps)).toEqual([
      HEADING,
      '  nothing fires on Order and Account, the objects it deletes records of; nor on Contact, ' +
        'brought back from the recycle bin; nor on Account, given back its values from before ' +
        'the run; nor on Order, set back to Draft before its delete',
    ]);
    expect(
      removalStepsAutomationLines(
        { objects: [], unread: [{ part: 'triggers', reason: 'NO_ACCESS' }] },
        'TGT',
        steps,
      ),
    ).toEqual([HEADING, '  the Apex triggers could not be read: NO_ACCESS']);
  });

  it('says what Change Data Capture publishes as each step writes, after what fires, refusing nothing for it', () => {
    const publishing = {
      ...automation,
      objects: [],
      changeEvents: {
        published: ['Contact'],
        subscribers: [
          {
            objectApiName: 'Contact',
            kind: 'flow' as const,
            name: 'Contact sync',
            event: 'ContactChangeEvent',
          },
        ],
      },
    };
    expect(removalStepsAutomationLines(publishing, 'TGT', steps)).toEqual([
      HEADING,
      '  nothing fires on Order and Account, the objects it deletes records of; nor on Contact, ' +
        'brought back from the recycle bin; nor on Account, given back its values from before ' +
        'the run; nor on Order, set back to Draft before its delete, but their change events ' +
        'start what is named below',
      '  change data capture: TGT publishes a change event as a record of Contact is created, ' +
        'updated, deleted or undeleted, whoever writes it: what subscribes to them outside TGT ' +
        'may receive this run’s, and no permission set keeps them in',
      '  change data capture: what subscribes to them in TGT: flow "Contact sync" on ' +
        'ContactChangeEvent; each may run once the write is committed, as the Automated Process ' +
        'user, which the mute does not reach',
    ]);
    expect(removalStepsAutomationRefusal(publishing, 'TGT', { steps })).toBeUndefined();
  });

  it('names the objects nothing fires on, each step apart, where it counted every object of every step', () => {
    // Run for real, the removal of a seed of tasks said "nothing fires on
    // the 2 object(s) it writes records of" and named one object to remove:
    // the duplicate record sets of a run that kept its user are among its
    // deletes, and were read with the tasks.
    const quiet = { objects: [], unread: [] };
    expect(
      removalStepsAutomationLines(quiet, 'TGT', {
        setToDraft: [],
        delete: ['Task', 'DuplicateRecordSet'],
      }),
    ).toEqual([
      'removal automation: what TGT runs as the removal deletes the records',
      '  nothing fires on Task, the object it deletes records of, nor on DuplicateRecordSet, ' +
        'which it reads for sets of those records to delete',
    ]);
    expect(removalStepsAutomationLines(quiet, 'TGT', { setToDraft: [], delete: ['Task'] })).toEqual(
      [
        'removal automation: what TGT runs as the removal deletes the records',
        '  nothing fires on Task, the object it deletes records of',
      ],
    );
    // Contact and Account, their sets, and the cases a sweep takes beside them.
    expect(
      removalStepsAutomationLines(quiet, 'TGT', {
        delete: ['Contact', 'Account', 'DuplicateRecordSet', 'Case'],
      }),
    ).toEqual([
      'removal automation: what TGT runs as the removal deletes the records',
      '  nothing fires on Contact, Account and Case, the objects it deletes records of, nor on ' +
        'DuplicateRecordSet, which it reads for sets of those records to delete',
    ]);
    // A Sync run that only wrote over records: no delete, its one step named.
    expect(removalStepsAutomationLines(quiet, 'TGT', { giveBack: ['Account', 'Account'] })).toEqual(
      [
        'removal automation: what TGT runs as the removal gives back the values from before the run',
        '  nothing fires on Account, given back its values from before the run',
      ],
    );
    expect(removalStepsAutomationLines(quiet, 'TGT', { setToDraft: [], delete: [] })).toEqual([
      'removal automation: what TGT runs as the removal writes',
      '  nothing fires: it writes no record',
    ]);
  });

  it('names what each step fires, and asks for --accept-automation', () => {
    expect(removalStepsAutomationRefusal(automation, 'TGT', { steps })).toBe(
      'TGT runs automation as this removal brings back from the recycle bin what the run ' +
        'deleted: Contact: Apex trigger ContactBack. TGT runs automation as this removal gives ' +
        'the records the run wrote over their values from before it: Account: flow "Account ' +
        'touch". TGT runs automation as this removal sets activated records back to Draft, the ' +
        'only way the platform deletes them: Order: flow "Order sync". TGT runs automation on ' +
        'the records this removal deletes: Account: Apex trigger AccountCleanup (before and ' +
        'after delete). Nothing was written or deleted. Add --accept-automation to delete all ' +
        'the same, or turn that automation off in TGT first.',
    );
  });

  it('reads only what the steps write: an undelete trigger fires on what comes back alone', () => {
    expect(
      removalStepsAutomationRefusal(automation, 'TGT', { steps: { delete: ['Contact'] } }),
    ).toBeUndefined();
    expect(
      removalStepsAutomationRefusal(automation, 'TGT', { steps: { bringBack: ['Contact'] } }),
    ).toContain('brings back from the recycle bin what the run deleted: Contact');
  });

  it('gives none when nothing fires and everything was read, and refuses what could not be read', () => {
    expect(
      removalStepsAutomationRefusal({ ...automation, objects: [] }, 'TGT', { steps }),
    ).toBeUndefined();
    expect(
      removalStepsAutomationRefusal(
        { ...automation, objects: [], unread: [{ part: 'flows', reason: 'NO_ACCESS' }] },
        'TGT',
        { steps },
      ),
    ).toContain(
      'The flows of TGT could not be read (NO_ACCESS), so what fires as the removal writes is not known.',
    );
  });
});

describe('ForgeRunGateError', () => {
  it('tells the page why the run stopped, and the storage of a refusal for storage', () => {
    expect(new ForgeRunGateError('WRITE_DECLINED', 'cancelled').stop).toEqual({
      code: 'WRITE_DECLINED',
    });
    expect(
      new ForgeRunGateError('STORAGE_EXCEEDED', 'full', { estimateMB: 70, remainingMB: 12 }).stop,
    ).toEqual({ code: 'STORAGE_EXCEEDED', storage: { estimateMB: 70, remainingMB: 12 } });
    // The command line's own refusals never reach the page.
    expect(new ForgeRunGateError('MAX_TOTAL_EXCEEDED', 'too many').stop).toBeUndefined();
  });

  it('is told by its name as well as its class', () => {
    const lookalike = Object.assign(new Error('cancelled'), {
      name: 'ForgeRunGateError',
      code: 'WRITE_DECLINED',
    });
    expect(isForgeRunGateError(new ForgeRunGateError('WRITE_DECLINED', 'cancelled'))).toBe(true);
    expect(isForgeRunGateError(lookalike)).toBe(true);
    expect(isForgeRunGateError(new Error('cancelled'))).toBe(false);
  });
});

describe('what the gate says', () => {
  const plan = writePlanOf([
    { objectApiName: 'Contact', rows: rows(30) },
    { objectApiName: 'Account', rows: rows(4) },
  ]);

  it('refuses rows that take more storage than the target has left, saying both', () => {
    const check = storageCheckOf({ storageBytes: 70 * MB }, { maxMB: 200, remainingMB: 12 });
    expect(storageRefusal(check, 'TGT')).toBe(
      'The records to write take about 70 MB of data storage, and TGT has 12 MB left of 200 MB: ' +
        'leave objects out, lower the records per object, or free data storage in TGT.',
    );
    expect(storageRefusal(storageCheckOf(plan, { maxMB: 200, remainingMB: 12 }), 'TGT')).toBe(
      undefined,
    );
  });

  it('lists the records per object and the storage on the command line', () => {
    expect(
      writePlanLines(plan, storageCheckOf(plan, { maxMB: 200, remainingMB: 12 }), 'TGT'),
    ).toEqual([
      'write gate: 34 record(s) to write to TGT, about 0.07 MB of data storage',
      `  ${'Contact'.padEnd(42)}${'30'.padStart(8)}`,
      `  ${'Account'.padEnd(42)}${'4'.padStart(8)}`,
      '  data storage of TGT: 12 MB left of 200 MB',
    ]);
  });

  it('says on the command line the prices it counts in that the write may read', () => {
    const priced = writePlanOf([{ objectApiName: 'PricebookEntry', rows: rows(13), mayAdd: 4 }]);

    expect(
      writePlanLines(priced, storageCheckOf(priced, { maxMB: 200, remainingMB: 12 }), 'TGT'),
    ).toEqual([
      'write gate: 17 record(s) to write to TGT, about 0.04 MB of data storage',
      `  ${'PricebookEntry'.padEnd(42)}${'17'.padStart(8)}`,
      '  counted in: up to 4 PricebookEntry record(s) the run may read as it writes them, a ' +
        "price in the currency of the record its lines belong to, the source's own beside the " +
        'one read',
      '  data storage of TGT: 12 MB left of 200 MB',
    ]);
  });

  it('says on the command line what it does not count: what the run retried wrote, and the objects held back', () => {
    const leftOut = writePlanOf([
      { objectApiName: 'Contact', rows: rows(30), leftOut: { writtenBefore: 6 } },
      { objectApiName: 'Account', rows: [], leftOut: { heldBack: 4 } },
    ]);
    expect(
      writePlanLines(leftOut, storageCheckOf(leftOut, { maxMB: 200, remainingMB: 12 }), 'TGT'),
    ).toEqual([
      'write gate: 30 record(s) to write to TGT, about 0.06 MB of data storage',
      `  ${'Contact'.padEnd(42)}${'30'.padStart(8)}`,
      '  not counted: 6 record(s) the run it retries or resumes wrote, which it links to and ' +
        'does not write again',
      '  not counted: Account, 4 record(s), held back for a record type closed to the ' +
        'user the run writes as',
      '  data storage of TGT: 12 MB left of 200 MB',
    ]);
  });

  it('says on the command line the rows a clone of the whole org holds back with their parent, and those it leaves aside', () => {
    const plan = writePlanOf([
      { objectApiName: 'Opportunity', rows: [], counted: { rows: 25 }, leftOut: { heldBack: 1 } },
      {
        objectApiName: 'OpportunityLineItem',
        rows: [],
        counted: { rows: 0 },
        leftOut: { withoutParent: 4 },
      },
      {
        objectApiName: 'PricebookEntry',
        rows: [],
        counted: { rows: 13 },
        leftOut: { noParentInSource: 34 },
      },
    ]);

    expect(plan.totalRows).toBe(38);
    expect(leftOutLines(plan.leftOut)).toEqual([
      '  not counted: Opportunity, 1 record(s), held back for a record type closed to the user ' +
        'the run writes as',
      '  not counted: OpportunityLineItem, 4 record(s) held back with a record they cannot be ' +
        'written without, held back itself',
      '  not counted: PricebookEntry, 34 record(s) left aside: a lookup they may not leave ' +
        'empty names a record the source does not hold, which no copy can write',
    ]);
  });

  it('says on the command line the rows held back for a record type the target has none of, apart from those closed to its user', () => {
    // Live, an opportunity of a record type only the source had was counted
    // to write, sent with the source's id and refused.
    const plan = writePlanOf([
      {
        objectApiName: 'Opportunity',
        rows: [],
        counted: { rows: 24 },
        leftOut: { heldBack: 1, recordTypeNotInTarget: 1 },
      },
    ]);

    expect(plan.totalRows).toBe(24);
    expect(plan.leftOut?.recordTypeNotInTarget).toEqual([
      { objectApiName: 'Opportunity', rows: 1 },
    ]);
    expect(leftOutLines(plan.leftOut)).toEqual([
      '  not counted: Opportunity, 1 record(s), held back for a record type closed to the user ' +
        'the run writes as',
      '  not counted: Opportunity, 1 record(s), held back for a record type the target has ' +
        'none of, which it would refuse',
    ]);
  });

  it('counts out the rows a run leaves to the platform, and says on the command line why each', () => {
    // Live, a clone told to leave out EmailMessage.ToAddress said 17 records
    // to write, at its gate and in its last words, and wrote 15.
    const plan = writePlanOf([
      { objectApiName: 'Case', rows: rows(1) },
      { objectApiName: 'FeedItem', rows: rows(2), leftOut: { leftToThePlatform: [{ rows: 7 }] } },
      {
        objectApiName: 'EmailMessageRelation',
        rows: rows(4),
        leftOut: {
          leftToThePlatform: [
            { rows: 2, untied: 'address', read: rows(2) },
            { rows: 1, untied: 'target', read: rows(1) },
          ],
        },
      },
    ]);

    expect(plan.totalRows).toBe(7);
    // The rows themselves, which the gate prices, stay out of the plan.
    expect(plan.leftOut?.leftToThePlatform).toEqual([
      { objectApiName: 'FeedItem', rows: 7 },
      { objectApiName: 'EmailMessageRelation', rows: 2, untied: 'address' },
      { objectApiName: 'EmailMessageRelation', rows: 1, untied: 'target' },
    ]);
    expect(leftOutLines(plan.leftOut)).toEqual([
      '  not counted: FeedItem, 7 tracked changes left out: the platform writes them itself',
      expect.stringMatching(
        /^ {2}not counted: EmailMessageRelation, 2 email relations not written: .+ does not hold their address/,
      ),
      '  not counted: EmailMessageRelation, 1 email relation tied to nobody: no match was found ' +
        "in the target for the contact, lead or user named, and the platform writes it, from the email's addresses",
    ]);
  });

  it('says the relations of emails it counts in that the run may send none of, apart from the contact roles', () => {
    const plan = writePlanOf([
      {
        objectApiName: 'EmailMessageRelation',
        rows: [],
        counted: { rows: 7 },
        mayBeByThePlatform: { rows: 2 },
      },
    ]);

    expect(relationsMayBeOf(plan)).toEqual({ relationsMayBeUntied: 2 });
    expect(rolesMayBeOf(plan)).toEqual({});
    expect(
      writePlanLines(plan, storageCheckOf(plan, { maxMB: 5, remainingMB: 5 }), 'TGT'),
    ).toContain(
      '  counted in: up to 2 EmailMessageRelation record(s) tied to a contact, a lead or a user ' +
        'the run does not copy, of which one with no match in the target is not sent',
    );

    const roles = writePlanOf([
      {
        objectApiName: 'OpportunityContactRole',
        rows: [],
        counted: { rows: 7 },
        mayBeByThePlatform: { rows: 2, before: true },
      },
    ]);
    expect(relationsMayBeOf(roles)).toEqual({});
    expect(rolesMayBeOf(roles)).toEqual({ rolesMayBeByThePlatform: { rows: 2, before: true } });
  });

  it('says on the command line the rows it does not count for a unique value the target holds, which the run links to', () => {
    const linked = writePlanOf([
      { objectApiName: 'Contact', rows: rows(1) },
      {
        objectApiName: 'Account',
        rows: rows(1),
        leftOut: { linkedByValue: { rows: 1, fields: ['Ext_Id__c'] } },
      },
    ]);

    expect(linked.totalRows).toBe(2);
    expect(linked.leftOut?.linkedByValue).toEqual([
      { objectApiName: 'Account', rows: 1, fields: ['Ext_Id__c'] },
    ]);
    expect(
      writePlanLines(linked, storageCheckOf(linked, { maxMB: 5, remainingMB: 5 }), 'TGT'),
    ).toContain(
      '  not counted: Account, 1 record(s) the target holds under the same Ext_Id__c, which ' +
        'the run links to and does not create',
    );
  });

  it('says when the storage comes near what is left, or could not be read', () => {
    const near = writePlanLines(plan, storageCheckOf(plan, { maxMB: 1, remainingMB: 0.58 }), 'T');
    expect(near.at(-1)).toBe(
      '  that is more than 80 % of what T has left: Salesforce counts storage a while after a ' +
        'load, so less may be left than it says',
    );
    const unread = writePlanLines(plan, storageCheckOf(plan, { unread: 'refused' }), 'T');
    expect(unread.at(-1)).toBe(
      '  the data storage T has left could not be read (refused): whether the records fit is not known',
    );
  });

  it('asks above 2 000 records in the extension, and refuses above 10 000 on the command line', () => {
    expect(DEFAULT_CONFIRM_ABOVE_RECORDS).toBe(2_000);
    expect(DEFAULT_MAX_TOTAL).toBe(10_000);
  });
});

describe('what the command line says of the reversibility of a run', () => {
  it('names, per object, what may refuse a removal of the run', () => {
    expect(
      removalRiskLines(
        [
          { objectApiName: 'Case', kind: 'flow', name: 'Case guard' },
          { objectApiName: 'Case', kind: 'trigger', name: 'CaseDelete' },
          { objectApiName: 'Case', kind: 'packageTrigger', name: 'pkg.CaseAudit' },
          { objectApiName: 'Order', kind: 'lock' },
        ],
        'TARGET',
      ),
    ).toEqual([
      "reversibility: a removal of this run's records (--remove) may be refused in TARGET:",
      '  Case: flow "Case guard" runs before a record is deleted, and can refuse the delete',
      '  Case: Apex trigger CaseDelete runs on a delete, and can refuse it',
      '  Case: Apex trigger pkg.CaseAudit, installed by a managed package, runs on a delete and ' +
        'can refuse it; no one in the org can change it',
      '  Order: once activated, a record locks the records under it, which a removal then ' +
        'deletes only with it, or once it is back in Draft',
    ]);
  });

  it('says when nothing was found that refuses one', () => {
    expect(removalRiskLines([], 'TARGET')).toEqual([
      "reversibility: nothing found in TARGET that refuses a removal of this run's records " +
        '(no flow before a delete, no Apex trigger on one, no record that locks past Draft)',
    ]);
    // A part of the read that tells nothing of a delete changes nothing.
    expect(removalRiskLines([], 'TARGET', [{ part: 'duplicateRules' }])).toEqual(
      removalRiskLines([], 'TARGET'),
    );
  });

  it('claims no Apex trigger on a delete only when the triggers could be read', () => {
    // Run as a Standard User, who may not read ApexTrigger, the line said "no
    // Apex trigger on one" under the line saying they could not be read.
    expect(
      removalRiskLines([], 'TARGET', [{ part: 'triggers' }, { part: 'duplicateRules' }]),
    ).toEqual([
      "reversibility: nothing found in TARGET that refuses a removal of this run's records in " +
        'what could be read (no flow before a delete, no record that locks past Draft)',
      '  the Apex triggers could not be read: whether one refuses the removal is not known',
    ]);
    expect(removalRiskLines([], 'TARGET', [{ part: 'flows' }, { part: 'triggers' }])).toEqual([
      "reversibility: nothing found in TARGET that refuses a removal of this run's records in " +
        'what could be read (no record that locks past Draft)',
      '  the flows and the Apex triggers could not be read: whether one refuses the removal is ' +
        'not known',
    ]);
  });

  it('says beside what was found what could not be read', () => {
    expect(
      removalRiskLines([{ objectApiName: 'Order', kind: 'lock' }], 'TARGET', [{ part: 'flows' }]),
    ).toEqual([
      "reversibility: a removal of this run's records (--remove) may be refused in TARGET:",
      '  Order: once activated, a record locks the records under it, which a removal then ' +
        'deletes only with it, or once it is back in Draft',
      '  the flows could not be read: whether one refuses the removal is not known',
    ]);
  });
});

describe('the daily API requests', () => {
  it('reads them from the same /limits as the storage, in one request', async () => {
    const request = vi.fn(async () => ({
      DataStorageMB: { Max: 5, Remaining: 4 },
      DailyApiRequests: { Max: 15_000, Remaining: 900 },
    }));

    expect(await readDataStorage({ request })).toEqual({
      maxMB: 5,
      remainingMB: 4,
      dailyApiRequests: { max: 15_000, remaining: 900 },
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('estimates a run: a REST call per 200 rows, a Bulk API job by every call it sends over its time, a read per 2 000', () => {
    expect(
      runRequestsEstimate([
        { rows: 401 },
        { rows: 12_000, bulk: true },
        { rows: 0, readRows: 4_001 },
      ]),
    ).toBe(
      // 12,000 rows in one job: opened, sent, closed, its state read once
      // closed and after each five seconds of its 224, a job saving 60
      // records a second, its results read three ways. Counted five per
      // 10,000, two jobs' worth: ten.
      3 + (3 + 46 + 3) + 3,
    );
  });

  it('counts a REST call per the records its writer sends a call, when it sends fewer than 200', () => {
    // A seed run with --batch-size 50 sends 401 records in nine calls.
    expect(runRequestsEstimate([{ rows: 401, perCall: 50 }])).toBe(9);
    // No more than 200 a call, whatever it is told: the org takes no more.
    expect(runRequestsEstimate([{ rows: 401, perCall: 500 }])).toBe(3);
  });

  it('says a run exceeds what is left, comes near a tenth of the day, fits, or could not be read', () => {
    expect(apiBudgetCheckOf(100, { max: 15_000, remaining: 99 }).verdict).toBe('exceeds');
    expect(apiBudgetCheckOf(100, { max: 15_000, remaining: 1_500 }).verdict).toBe('near');
    expect(apiBudgetCheckOf(100, { max: 15_000, remaining: 1_600 }).verdict).toBe('fits');
    expect(apiBudgetCheckOf(100, undefined)).toMatchObject({ verdict: 'unread' });
    expect(apiBudgetCheckOf(100, { unread: 'INSUFFICIENT_ACCESS' })).toMatchObject({
      verdict: 'unread',
      unread: 'INSUFFICIENT_ACCESS',
    });
  });
});

describe('the named parts of a run’s API requests', () => {
  const budgets = [
    { max: 15_000, remaining: 99 },
    { max: 15_000, remaining: 1_500 },
    { max: 15_000, remaining: 1_600 },
    { unread: 'INSUFFICIENT_ACCESS' },
    undefined,
  ];

  it('keeps every caller’s numbers and words when the run’s own requests are all there is', () => {
    for (const budget of budgets) {
      const asNumber = apiBudgetCheckOf(100, budget);
      for (const parts of [
        { run: 100 },
        { run: 100, checkpoint: 0, readBack: 0, deliverability: 0, fit: 0 },
      ]) {
        const asParts = apiBudgetCheckOf(parts, budget);
        expect(asParts, JSON.stringify(budget)).toEqual(asNumber);
        expect(apiBudgetRefusal(asParts, 'SANDBOX')).toBe(apiBudgetRefusal(asNumber, 'SANDBOX'));
        expect(confirmationApiOf(asParts)).toEqual(confirmationApiOf(asNumber));
      }
    }
    expect(apiBudgetRefusal(apiBudgetCheckOf(100, budgets[0]), 'SANDBOX')).toBe(
      'The run takes about 100 API requests, and SANDBOX has 99 of its 15000 daily requests ' +
        'left: it would stop part way through, its records refused with REQUEST_LIMIT_EXCEEDED. ' +
        'Run it once the org has requests to spare — the limit is counted over the last 24 ' +
        'hours — or write fewer records. Nothing was written.',
    );
  });

  it('judges the refusal on the sum of the parts, and names those beside the run’s own', () => {
    // The run alone fits; the checkpoint taken first and the read-backs take it past.
    const parts = { run: 354, checkpoint: 58, readBack: 3 };
    const check = apiBudgetCheckOf(parts, { max: 15_000, remaining: 400 });

    expect(apiBudgetCheckOf(354, { max: 15_000, remaining: 400 }).verdict).toBe('near');
    expect(check).toMatchObject({ verdict: 'exceeds', estimate: 415, parts });
    expect(runRequestsTotal({ ...parts, deliverability: 2, fit: 19 })).toBe(436);
    expect(apiBudgetRefusal(check, 'SANDBOX')).toMatch(
      /^The run takes about 415 API requests \(58 of them for the checkpoint taken first, 3 to read back the record types the target gave\), and SANDBOX has 400 of its 15000 daily requests left/,
    );
    expect(
      apiBudgetRefusal(
        apiBudgetCheckOf({ run: 10, deliverability: 2, fit: 19 }, { max: 100, remaining: 5 }),
        'SANDBOX',
      ),
    ).toContain(
      '31 API requests (2 of them to read whether the target delivers its emails, 19 to fit the run to the storage)',
    );
  });

  it('names the read after the run among the parts, and never refuses a run for it alone', () => {
    // With the checkpoint, the run is past what is left whatever it reads after.
    const refused = apiBudgetCheckOf(
      { run: 100, checkpoint: 20, observe: 30 },
      { max: 15_000, remaining: 110 },
    );
    expect(refused).toMatchObject({ verdict: 'exceeds', estimate: 150 });
    expect(apiBudgetRefusal(refused, 'SANDBOX')).toContain(
      "150 API requests (20 of them for the checkpoint taken first, 30 to read what the target's " +
        'automation did after the run)',
    );
    // Past what is left with the read, within it without: the run goes, the read skipped.
    const skipped = apiBudgetCheckOf({ run: 100, observe: 30 }, { max: 15_000, remaining: 120 });
    expect(skipped).toMatchObject({
      verdict: 'near',
      estimate: 100,
      remaining: 120,
      observeSkipped: true,
    });
    expect(apiBudgetRefusal(skipped, 'SANDBOX')).toBeUndefined();
    // Within what is left with it, the read is priced and kept.
    const kept = apiBudgetCheckOf({ run: 100, observe: 30 }, { max: 15_000, remaining: 9_000 });
    expect(kept).toMatchObject({ verdict: 'fits', estimate: 130, parts: { observe: 30 } });
    expect(kept).not.toHaveProperty('observeSkipped');
  });

  it('counts the rows a duplicate rule of the target may refuse, each sent again on its own, bounded an object', () => {
    const plan = writePlanOf([
      { objectApiName: 'Account', rows: rows(60) },
      { objectApiName: 'Contact', rows: rows(400) },
    ]);

    const without = forgeRequestPartsOf({ plan });
    expect(without).not.toHaveProperty('duplicates');
    // Lead is not of the run: nothing is counted for it.
    expect(forgeRequestPartsOf({ plan, mayBlock: new Set(['Lead']) })).toEqual(without);
    expect(
      forgeRequestPartsOf({ plan, mayBlock: new Set(['Account', 'Contact', 'Lead']) }),
    ).toEqual({ ...without, duplicates: 60 + ROWS_SENT_ALONE });
  });

  it('counts among the run’s own requests the one read of the target’s currencies its rows make it send, whatever their number', () => {
    const of = (accounts: { currencies?: true }) =>
      forgeRequestPartsOf({
        plan: writePlanOf([
          { objectApiName: 'Account', rows: rows(60), ...accounts },
          { objectApiName: 'Contact', rows: rows(400) },
        ]),
      });

    expect(of({ currencies: true })).toEqual({ run: of({}).run + CURRENCY_REQUESTS_MOST });
  });

  it('counts among the run’s own requests the reads an upsert makes of the rows the target holds', () => {
    const plan = writePlanOf([
      { objectApiName: 'Account', rows: rows(60) },
      { objectApiName: 'Contact', rows: rows(400) },
    ]);
    const { run } = forgeRequestPartsOf({ plan });

    // A statement asks for 180 keys: three of the contacts, none of the
    // accounts, whose every field an update sets.
    expect(forgeRequestPartsOf({ plan, readFirst: new Set(['Contact']) })).toEqual({
      run: run + 3,
    });
  });

  it('counts among the run’s own requests what the lookups set after the write held in the rows an upsert may match', () => {
    const plan = writePlanOf([
      { objectApiName: 'Account', rows: rows(60) },
      { objectApiName: 'Contact', rows: rows(401) },
    ]);
    const updatedAfterInsert = ['Contact'];
    const { run } = forgeRequestPartsOf({ plan, updatedAfterInsert });

    // Read two hundred records a statement: none of the accounts, no lookup of
    // which waits for a second pass.
    const writesOver = new Set(['Account', 'Contact']);
    expect(forgeRequestPartsOf({ plan, updatedAfterInsert, writesOver })).toEqual({ run: run + 3 });
    expect(forgeRequestPartsOf({ plan, writesOver })).toEqual(forgeRequestPartsOf({ plan }));
  });

  it('counts among the run’s own requests what else its write reads of the target, which a clone of the whole org counts per object', () => {
    const plan = writePlanOf([{ objectApiName: 'Account', rows: rows(60) }]);
    const { run } = forgeRequestPartsOf({ plan });
    expect(forgeRequestPartsOf({ plan, writeReads: 9 })).toEqual({ run: run + 9 });
    const bulk = {};
    expect(forgeRequestPartsOf({ plan, writeReads: 9, bulk })).toEqual(
      forgeRequestPartsOf({ plan, bulk }),
    );
  });

  it('counts the reads of how the target dates the records of other runs, those of a clone of the whole org too, which counts them for no object', () => {
    const plan = writePlanOf([{ objectApiName: 'Account', rows: rows(60) }]);
    for (const bulk of [undefined, {}]) {
      const { run } = forgeRequestPartsOf({ plan, bulk });
      expect(forgeRequestPartsOf({ plan, bulk, othersDatesRead: 9 })).toEqual({ run: run + 9 });
    }
  });

  it('counts a request per Knowledge article, and the read of which are still drafts', () => {
    const plan = writePlanOf([
      { objectApiName: 'Case', rows: rows(400) },
      { objectApiName: 'Knowledge__kav', rows: rows(250) },
    ]);

    // Two calls of cases and two of articles, two reads, and 250 publications.
    expect(forgeRequestPartsOf({ plan, updatedAfterInsert: ['Knowledge__kav'] })).toEqual({
      run: 2 + 2 + 2 + 250,
    });
  });

  it('counts, of the relations of contacts with accounts, the updates that give those the platform made their fields, and of a whole org the reads that find them', () => {
    const of = (
      relations: Parameters<typeof writePlanOf>[0][number],
      input: Partial<Parameters<typeof forgeRequestPartsOf>[0]> = {},
    ): number =>
      forgeRequestPartsOf({
        plan: writePlanOf([relations]),
        updatedAfterInsert: ['AccountContactRelation'],
        ...input,
      }).run;

    // Two calls of relations; any of them may be a direct one: two updates,
    // and the clock of the target they are dated by.
    // The two reads that find them are among those of the write (`writeReads`).
    expect(of({ objectApiName: 'AccountContactRelation', rows: rows(400) })).toBe(2 + 2 + 1);
    // The direct ones counted apart, they alone are updated.
    const apart = {
      objectApiName: 'AccountContactRelation',
      rows: rows(400),
      leftOut: { byThePlatform: 200 },
    };
    expect(of(apart)).toBe(2 + 1 + 1);
    // A clone of the whole org counts its reads by the object, and those besides.
    expect(of(apart, { bulk: {} })).toBe(2 + 1 + 1 + WHOLE_ORG_TARGET_READS_PER_OBJECT + 3);
  });

  it('names the rows sent again on their own among the parts, and never refuses a run for them alone', () => {
    const kept = apiBudgetCheckOf({ run: 100, duplicates: 30 }, { max: 15_000, remaining: 9_000 });
    expect(kept).toMatchObject({ verdict: 'fits', estimate: 130, parts: { duplicates: 30 } });
    // Past what is left with them, within it without: the run goes, and sends what its allowance pays for.
    const within = apiBudgetCheckOf({ run: 100, duplicates: 30 }, { max: 15_000, remaining: 120 });
    expect(within).toMatchObject({ verdict: 'near', estimate: 100 });
    expect(apiBudgetRefusal(within, 'SANDBOX')).toBeUndefined();
    // Past it whatever they take: refused for the rest, which alone is counted.
    const refused = apiBudgetCheckOf(
      { run: 100, checkpoint: 20, duplicates: 30 },
      { max: 15_000, remaining: 110 },
    );
    expect(refused).toMatchObject({ verdict: 'exceeds', estimate: 120 });
    expect(apiBudgetRefusal(refused, 'SANDBOX')).toContain(
      '120 API requests (20 of them for the checkpoint taken first)',
    );
  });

  it('asks "near" on the sum, and the question says the parts', () => {
    // 1 550 left of 15 000: the run's 10 leave 1 540, its 100 with the checkpoint
    // 1 450, under a tenth of the day.
    expect(apiBudgetCheckOf({ run: 10 }, { max: 15_000, remaining: 1_550 }).verdict).toBe('fits');
    const check = apiBudgetCheckOf({ run: 10, checkpoint: 90 }, { max: 15_000, remaining: 1_550 });
    expect(check.verdict).toBe('near');
    expect(confirmationApiOf(check)).toEqual({
      apiRequests: {
        estimate: 100,
        remaining: 1_550,
        max: 15_000,
        parts: { run: 10, checkpoint: 90 },
      },
    });
    expectTypeOf<NonNullable<WriteConfirmation['apiRequests']>['parts']>().toEqualTypeOf<
      RunRequestParts | undefined
    >();
  });

  it('keeps the parts of a check the target would not say its requests of', () => {
    expect(apiBudgetCheckOf({ run: 1, checkpoint: 68 }, { unread: 'refused' })).toEqual({
      verdict: 'unread',
      estimate: 69,
      unread: 'refused',
      parts: { run: 1, checkpoint: 68 },
    });
  });
});

describe('the senders of an object a dry run writes nothing of', () => {
  // A lead's clone into a Developer Edition: its dry run, refused for the
  // emails before a row was read, named the senders of the contacts too, a
  // node of the graph the run wrote no record of, while its gate counted one
  // email per lead.
  const senders = [
    { objectApiName: 'Lead', kind: 'flow', name: 'Lead Create Email', why: 'email' },
    { objectApiName: 'Contact', kind: 'workflowRule', name: 'Contact_Welcome', why: 'email' },
    { objectApiName: 'Contact', kind: 'flow', name: 'Contact Welcome Email', why: 'email' },
  ] as const;

  it('names those of an object the gate writes no record of, nor the platform with one', () => {
    const plan = writePlanOf([
      { objectApiName: 'Lead', rows: rows(1) },
      { objectApiName: 'Contact', rows: [] },
    ]);

    expect(sendersOfNothingWritten(senders, plan)).toEqual([senders[1], senders[2]]);
    expect(sendersOfNothingWrittenLine(sendersOfNothingWritten(senders, plan))).toBe(
      '  emails: workflow rule "Contact_Welcome" and flow "Contact Welcome Email" on Contact ' +
        'send nothing: the run writes no Contact record. A real run is refused all the same, ' +
        'and names them: it asks before it reads which records it writes',
    );
    // Written by the platform with a record the run creates, a contact's
    // insert fires its automation as the run's would.
    const withTheirAccount = writePlanOf([
      { objectApiName: 'Lead', rows: rows(1) },
      { objectApiName: 'Contact', rows: [], leftOut: { byThePlatform: 1 } },
    ]);
    expect(sendersOfNothingWritten(senders, withTheirAccount)).toEqual([]);
    expect(sendersOfNothingWrittenLine([])).toBeUndefined();
  });
});
