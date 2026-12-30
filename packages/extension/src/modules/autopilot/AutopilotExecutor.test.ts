import { describe, it, expect, beforeEach, vi } from 'vitest';
import type {
  AutopilotEdge,
  AutopilotAnonymizationRule,
  AutopilotNodeProgressEvent,
  AutopilotNodeCompletedEvent,
  AutopilotNodeFailedEvent,
  ApiName,
  ExecutionPlan,
} from '@sandforge/shared';
import { recordWriteHeaders, STANDARD_PRICEBOOK_SOQL } from '@sandforge/shared';
import {
  AutopilotExecutor,
  pageSoql,
  type AutopilotExecutionFailedEvent,
  type AutopilotExecutorDeps,
  type ExecutionResult,
  type QueryFn,
  type InsertFn,
  type UpdateFn,
} from './AutopilotExecutor.js';
import { toSaveOutcomes, type SaveOutcome } from '../../core/common/existingRecordMatch.js';
import { fillsIn } from '../../core/engine/sameSentTwice.js';
import {
  REFUSALS,
  VALUES_REFUSED_FOR_THEMSELVES,
  answersInTurn,
  ordersOf,
} from '../../test/refusesInTurn.js';
import { lockedParentOrg, type LockedParentOrg } from '../../test/lockedParentOrg.js';
import { ValidationRulesOrg } from '../../test/validationRulesOrg.js';
import { accountsOfPersonContactsSoql, type SoqlQuery } from '../../core/common/platformRecords.js';
import type { DescribedLookup } from '../../core/metadata/describedLookups.js';
import {
  parseRecordTypeCounts,
  type RecordTypeAvailability,
} from '../../core/metadata/recordTypeAvailability.js';
import { RECORD_TYPES_SOQL } from '../sync/RecordTypeMapper.js';
import { targetRefusalMessage } from '../sync/targetWriteFields.js';
import { logger } from '../../logger.js';
import type { SmartAnonymizer } from './SmartAnonymizer.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import { autopilotRunStatus } from './autopilotRunStatus.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import {
  AT_THE_TARGETS,
  FOLLOWED,
  FollowingPricesTarget,
  followingPricesSource,
} from '../../test/followingPrices.js';
import { fictionalNumberNote } from '../forge/fictionalNumberLink.js';
import { notLinkedNote } from '../forge/uniquePersonalFields.js';

/** Local alias matching the autopilot domain name. */
type AnonymizationRule = AutopilotAnonymizationRule;

/** Helper to create an anonymization rule fixture. */
function makeRule(overrides: Partial<AnonymizationRule> = {}): AnonymizationRule {
  return {
    objectApiName: 'Contact' as ApiName,
    fieldApiName: 'Email',
    method: 'fake',
    piiCategory: 'PII',
    aiConfidence: 0.95,
    userOverridden: false,
    ...overrides,
  };
}

/** Helper to create a minimal execution plan. */
function makePlan(
  waves: Array<{ order: number; objects: string[]; dependsOn: number[] }>,
  totalRecords = 0,
): ExecutionPlan {
  return {
    waves: waves.map((w) => ({
      order: w.order,
      objects: w.objects as ApiName[],
      dependsOn: w.dependsOn,
    })),
    totalRecords,
    estimatedDurationSec: 10,
    estimatedApiCalls: 5,
    complianceFramework: 'gdpr',
    anonymizationSummary: {
      totalPiiFields: 0,
      totalFieldsToAnonymize: 0,
      methodBreakdown: {
        fake: 0,
        mask: 0,
        hash: 0,
        nullify: 0,
        redact: 0,
        shuffle: 0,
        truncate: 0,
        preserve_format: 0,
        age_band: 0,
        generalize: 0,
        constant: 0,
      },
      objectsWithPii: [],
    },
    cycleResolutions: [],
  };
}

/** Helper to create an edge fixture. */
function makeEdge(overrides: Partial<AutopilotEdge> = {}): AutopilotEdge {
  return {
    from: 'Account' as ApiName,
    to: 'Contact' as ApiName,
    fieldApiName: 'AccountId',
    relationshipType: 'lookup',
    required: false,
    ...overrides,
  };
}

/** Outcomes of records the target wrote, with the ids it gave them. */
function written(...ids: string[]): SaveOutcome[] {
  return ids.map((id) => ({ id, success: true, errors: [] }));
}

/** The outcome of a record the target refused, as `toSaveOutcome` builds it. */
function refused(statusCode: string, message: string, fields: string[] = []): SaveOutcome {
  return {
    id: '',
    success: false,
    errors: [`${statusCode}: ${message}`],
    errorDetails: [{ statusCode, message, fields }],
  };
}

/** Create mock dependencies. */
function makeDeps(overrides: Partial<AutopilotExecutorDeps> = {}): AutopilotExecutorDeps {
  const queryMock: QueryFn = vi.fn().mockResolvedValue([]);
  const insertMock: InsertFn = vi.fn().mockResolvedValue([]);

  const anonymizerMock = {
    anonymize: vi.fn().mockImplementation((records: Record<string, unknown>[]) => records),
    getPersonaRegistry: vi.fn(),
  } as unknown as SmartAnonymizer;

  const remapperMock = {
    remapRecords: vi.fn().mockReturnValue({ remapped: 0, missing: 0, skipped: 0, unresolved: [] }),
    registerMappings: vi.fn(),
    getTargetId: vi.fn(),
    hasObject: vi.fn(),
    getMappingCount: vi.fn(),
    totalMappings: 0,
    clear: vi.fn(),
  } as unknown as RecordIdRemapper;

  return {
    query: queryMock,
    insert: insertMock,
    anonymizer: anonymizerMock,
    remapper: remapperMock,
    batchSize: 2,
    ...overrides,
  };
}

describe('AutopilotExecutor', () => {
  let executor: AutopilotExecutor;
  let deps: AutopilotExecutorDeps;

  beforeEach(() => {
    deps = makeDeps();
    executor = new AutopilotExecutor(deps);
  });

  // ── Test 1: Single-wave single-object plan ────────────────────────────────

  it('should execute a single-wave single-object plan and emit started, progress, completed', async () => {
    const events: Array<{ type: string }> = [];
    executor.on('execution-started', (e) => events.push(e));
    executor.on('node-progress', (e) => events.push(e));
    executor.on('node-completed', (e) => events.push(e));
    executor.on('wave-completed', (e) => events.push(e));
    executor.on('execution-completed', (e) => events.push(e));

    const plan = makePlan([{ order: 0, objects: ['Account'], dependsOn: [] }], 3);
    const recordCounts = new Map([['Account', 3]]);

    // Return 2 records in first batch, 1 in second
    vi.mocked(deps.query)
      .mockResolvedValueOnce([
        { Id: 'src1', Name: 'A' },
        { Id: 'src2', Name: 'B' },
      ])
      .mockResolvedValueOnce([{ Id: 'src3', Name: 'C' }]);

    vi.mocked(deps.insert)
      .mockResolvedValueOnce(written('tgt1', 'tgt2'))
      .mockResolvedValueOnce(written('tgt3'));

    const result = await executor.execute(plan, [], [], recordCounts);

    expect(result.totalSuccess).toBe(3);
    expect(result.totalFailure).toBe(0);
    expect(result.completedObjects).toEqual(['Account']);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);

    const eventTypes = events.map((e) => e.type);
    expect(eventTypes).toContain('execution-started');
    expect(eventTypes).toContain('node-progress');
    expect(eventTypes).toContain('node-completed');
    expect(eventTypes).toContain('wave-completed');
    expect(eventTypes).toContain('execution-completed');
  });

  // ── Test 2: Multi-wave plan ───────────────────────────────────────────────

  it('should execute multi-wave plan with waves running sequentially', async () => {
    const waveCompletedOrder: number[] = [];
    let waveCount = 0;

    executor.on('wave-completed', () => {
      waveCount++;
      waveCompletedOrder.push(waveCount);
    });

    const plan = makePlan(
      [
        { order: 0, objects: ['Account'], dependsOn: [] },
        { order: 1, objects: ['Contact'], dependsOn: [0] },
      ],
      4,
    );

    const recordCounts = new Map([
      ['Account', 1],
      ['Contact', 1],
    ]);

    vi.mocked(deps.query)
      .mockResolvedValueOnce([{ Id: 'a1', Name: 'Acc' }])
      .mockResolvedValueOnce([{ Id: 'c1', AccountId: 'a1' }]);

    vi.mocked(deps.insert)
      .mockResolvedValueOnce(written('ta1'))
      .mockResolvedValueOnce(written('tc1'));

    const result = await executor.execute(plan, [], [], recordCounts);

    expect(result.totalSuccess).toBe(2);
    expect(result.completedObjects).toEqual(['Account', 'Contact']);
    expect(waveCompletedOrder).toEqual([1, 2]);
  });

  // ── Test 3: Pause/resume ──────────────────────────────────────────────────

  it('should pause and resume execution correctly', async () => {
    const events: string[] = [];
    executor.on('paused', () => events.push('paused'));
    executor.on('resumed', () => events.push('resumed'));
    executor.on('execution-completed', () => events.push('completed'));

    const plan = makePlan(
      [
        { order: 0, objects: ['Account'], dependsOn: [] },
        { order: 1, objects: ['Contact'], dependsOn: [0] },
      ],
      2,
    );
    const recordCounts = new Map([
      ['Account', 1],
      ['Contact', 1],
    ]);

    vi.mocked(deps.query)
      .mockResolvedValueOnce([{ Id: 'a1' }])
      .mockResolvedValueOnce([{ Id: 'c1' }]);

    vi.mocked(deps.insert)
      .mockResolvedValueOnce(written('t1'))
      .mockResolvedValueOnce(written('t2'));

    // Pause after wave 1 completes, before wave 2 starts
    executor.on('wave-completed', () => {
      if (!events.includes('paused')) {
        executor.pause();
        // Resume after a short delay
        setTimeout(() => executor.resume(), 20);
      }
    });

    const result = await executor.execute(plan, [], [], recordCounts);

    expect(result.totalSuccess).toBe(2);
    expect(events).toContain('paused');
    expect(events).toContain('resumed');
    expect(events).toContain('completed');
  });

  // ── Test 4: Skip object ───────────────────────────────────────────────────

  it('should skip an object when skip is called before execution', async () => {
    const plan = makePlan([{ order: 0, objects: ['Account', 'Lead'], dependsOn: [] }], 10);
    const recordCounts = new Map([
      ['Account', 5],
      ['Lead', 5],
    ]);

    executor.skip('Lead');

    vi.mocked(deps.query).mockResolvedValueOnce([{ Id: 'a1' }, { Id: 'a2' }]);

    vi.mocked(deps.insert).mockResolvedValueOnce(written('t1', 't2'));

    const result = await executor.execute(plan, [], [], recordCounts);

    expect(result.skippedObjects).toContain('Lead');
    expect(result.totalSkipped).toBe(5);
    expect(result.completedObjects).toContain('Account');
    // query should only be called for Account
    expect(vi.mocked(deps.query).mock.calls.map(([object]) => object)).not.toContain('Lead');
  });

  // ── Test 5: Insert failure emits node-failed ──────────────────────────────

  it('should emit node-failed when all inserts fail and continue execution', async () => {
    const failedEvents: AutopilotNodeFailedEvent[] = [];
    executor.on('node-failed', (e) => failedEvents.push(e));

    const plan = makePlan(
      [
        { order: 0, objects: ['Account'], dependsOn: [] },
        { order: 1, objects: ['Contact'], dependsOn: [0] },
      ],
      2,
    );
    const recordCounts = new Map([
      ['Account', 1],
      ['Contact', 1],
    ]);

    vi.mocked(deps.query)
      .mockResolvedValueOnce([{ Id: 'a1' }])
      .mockResolvedValueOnce([{ Id: 'c1' }]);

    vi.mocked(deps.insert)
      .mockResolvedValueOnce([refused('FIELD_INTEGRITY_EXCEPTION', 'invalid field')])
      .mockResolvedValueOnce(written('tc1'));

    const result = await executor.execute(plan, [], [], recordCounts);

    expect(result.failedObjects).toContain('Account');
    expect(result.completedObjects).toContain('Contact');
    expect(failedEvents).toHaveLength(1);
    expect(failedEvents[0].objectApiName).toBe('Account');
    expect(failedEvents[0].errors).toContain('FIELD_INTEGRITY_EXCEPTION: invalid field');
    // How many records the target refused, not only why: the audit trail
    // counts a failed node's records from this event.
    expect(failedEvents[0].failureCount).toBe(1);
    // The per-node message rides on the result too: the handler reports node
    // status from the result, not from the events.
    expect(result.nodeErrors?.['Account']).toBe('FIELD_INTEGRITY_EXCEPTION: invalid field');
    expect(result.nodeErrors?.['Contact']).toBeUndefined();
  });

  // ── Test 5b: A throwing object carries its message on the result ───────────

  it('should record the thrown message in nodeErrors when an object crashes', async () => {
    const plan = makePlan([{ order: 0, objects: ['Account'], dependsOn: [] }], 1);
    const recordCounts = new Map([['Account', 1]]);

    vi.mocked(deps.query).mockRejectedValueOnce(new Error('INVALID_SESSION_ID: expired session'));

    const result = await executor.execute(plan, [], [], recordCounts);

    expect(result.failedObjects).toContain('Account');
    expect(result.nodeErrors?.['Account']).toContain('INVALID_SESSION_ID: expired session');
  });

  // ── Test 6: Remap IDs correctly across waves ─────────────────────────────

  it('should remap IDs correctly by calling remapper with edges', async () => {
    const edges: AutopilotEdge[] = [
      makeEdge({ from: 'Account' as ApiName, to: 'Contact' as ApiName, fieldApiName: 'AccountId' }),
    ];

    const plan = makePlan(
      [
        { order: 0, objects: ['Account'], dependsOn: [] },
        { order: 1, objects: ['Contact'], dependsOn: [0] },
      ],
      2,
    );
    const recordCounts = new Map([
      ['Account', 1],
      ['Contact', 1],
    ]);

    vi.mocked(deps.query)
      .mockResolvedValueOnce([{ Id: 'srcAcc1', Name: 'Acme' }])
      .mockResolvedValueOnce([{ Id: 'srcCon1', AccountId: 'srcAcc1' }]);

    vi.mocked(deps.insert)
      .mockResolvedValueOnce(written('tgtAcc1'))
      .mockResolvedValueOnce(written('tgtCon1'));

    await executor.execute(plan, edges, [], recordCounts);

    // registerMappings should be called for Account
    expect(deps.remapper.registerMappings).toHaveBeenCalledWith('Account', [
      ['srcAcc1', 'tgtAcc1'],
    ]);

    // remapRecords should be called for Contact with the edges
    expect(deps.remapper.remapRecords).toHaveBeenCalledWith(expect.any(Array), edges, 'Contact');
  });

  // ── Test 7: Anonymization applied to records ──────────────────────────────

  it('should apply anonymization rules to records before insert', async () => {
    const rules: AnonymizationRule[] = [
      makeRule({ objectApiName: 'Contact' as ApiName, fieldApiName: 'Email', method: 'fake' }),
    ];

    const plan = makePlan([{ order: 0, objects: ['Contact'], dependsOn: [] }], 1);
    const recordCounts = new Map([['Contact', 1]]);

    vi.mocked(deps.query).mockResolvedValueOnce([{ Id: 'c1', Email: 'real@example.com' }]);

    vi.mocked(deps.insert).mockResolvedValueOnce(written('tc1'));

    await executor.execute(plan, [], rules, recordCounts);

    expect(deps.anonymizer.anonymize).toHaveBeenCalledWith(
      [{ Id: 'c1', Email: 'real@example.com' }],
      rules,
      'Contact',
    );

    // Anonymizer should be called before insert
    const anonymizeOrder = vi.mocked(deps.anonymizer.anonymize).mock.invocationCallOrder[0];
    const insertOrder = vi.mocked(deps.insert).mock.invocationCallOrder[0];
    expect(anonymizeOrder).toBeLessThan(insertOrder);
  });

  // ── Test 8: Empty plan ────────────────────────────────────────────────────

  it('should emit execution-completed immediately for empty plan', async () => {
    const events: string[] = [];
    executor.on('execution-started', () => events.push('started'));
    executor.on('execution-completed', () => events.push('completed'));

    const plan = makePlan([], 0);
    const result = await executor.execute(plan, [], [], new Map());

    expect(result.totalSuccess).toBe(0);
    expect(result.totalFailure).toBe(0);
    expect(result.totalSkipped).toBe(0);
    expect(result.completedObjects).toEqual([]);
    expect(events).toEqual(['started', 'completed']);
    expect(deps.query).not.toHaveBeenCalled();
  });

  // ── Test 9: Progress events show correct percentages ──────────────────────

  it('should emit progress events with correct percentages', async () => {
    const progressEvents: AutopilotNodeProgressEvent[] = [];
    executor.on('node-progress', (e) => progressEvents.push(e));

    const plan = makePlan([{ order: 0, objects: ['Account'], dependsOn: [] }], 4);
    const recordCounts = new Map([['Account', 4]]);

    // batchSize is 2, so 2 batches
    vi.mocked(deps.query)
      .mockResolvedValueOnce([{ Id: 'a1' }, { Id: 'a2' }])
      .mockResolvedValueOnce([{ Id: 'a3' }, { Id: 'a4' }]);

    vi.mocked(deps.insert)
      .mockResolvedValueOnce(written('t1', 't2'))
      .mockResolvedValueOnce(written('t3', 't4'));

    await executor.execute(plan, [], [], recordCounts);

    expect(progressEvents).toHaveLength(2);
    expect(progressEvents[0].progress).toBe(50);
    expect(progressEvents[0].recordsProcessed).toBe(2);
    expect(progressEvents[0].recordsTotal).toBe(4);
    expect(progressEvents[1].progress).toBe(100);
    expect(progressEvents[1].recordsProcessed).toBe(4);
    expect(progressEvents[1].recordsTotal).toBe(4);
  });

  // ── Test 10: ExecutionResult has correct counts ───────────────────────────

  it('should return ExecutionResult with correct counts for mixed outcomes', async () => {
    const plan = makePlan(
      [
        { order: 0, objects: ['Account', 'Lead'], dependsOn: [] },
        { order: 1, objects: ['Contact'], dependsOn: [0] },
      ],
      7,
    );
    const recordCounts = new Map([
      ['Account', 2],
      ['Lead', 2],
      ['Contact', 3],
    ]);

    executor.skip('Contact');

    vi.mocked(deps.query)
      .mockResolvedValueOnce([{ Id: 'a1' }, { Id: 'a2' }]) // Account
      .mockResolvedValueOnce([{ Id: 'l1' }, { Id: 'l2' }]); // Lead

    vi.mocked(deps.insert)
      .mockResolvedValueOnce(written('ta1', 'ta2'))
      .mockResolvedValueOnce([...written('tl1'), refused('DUPLICATE_VALUE', 'l2 duplicate')]);

    const result = await executor.execute(plan, [], [], recordCounts);

    expect(result.totalSuccess).toBe(3); // 2 Account + 1 Lead
    expect(result.totalFailure).toBe(1); // 1 Lead failed
    expect(result.totalSkipped).toBe(3); // Contact skipped
    expect(result.completedObjects).toContain('Account');
    expect(result.completedObjects).toContain('Lead');
    expect(result.skippedObjects).toContain('Contact');
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  // ── Test 11: A crashed run rejects instead of returning partial counts ─────

  it('should emit execution-failed with the message and reject when the run crashes', async () => {
    const failedEvents: AutopilotExecutionFailedEvent[] = [];
    const completedEvents: string[] = [];
    executor.on('execution-failed', (e) => failedEvents.push(e));
    executor.on('execution-completed', () => completedEvents.push('completed'));

    const plan = makePlan([{ order: 0, objects: ['Account'], dependsOn: [] }], 1);
    const recordCounts = new Map([['Account', 1]]);
    // Fault injected outside the per-object guard, so the whole run dies
    // rather than a single node — the only path to the top-level catch.
    recordCounts.get = () => {
      throw new Error('record counts unavailable');
    };

    await expect(executor.execute(plan, [], [], recordCounts)).rejects.toThrow(
      'record counts unavailable',
    );

    expect(failedEvents).toHaveLength(1);
    expect(failedEvents[0].error).toContain('record counts unavailable');
    expect(completedEvents).toEqual([]);
  });

  it('says what is in the target, object by object, of a run that dies once it wrote', async () => {
    // The first wave went in, then the run died outside any object's own
    // guard: thrown on, the error took the counts of the first wave with it.
    const deps = makeDeps({
      query: vi.fn<QueryFn>(async () => [{ Id: 'src1', Name: 'Acme' }]),
      insert: vi.fn<InsertFn>(async () => written('tgt1')),
    });
    const dying = new AutopilotExecutor(deps);
    const died: AutopilotExecutionFailedEvent[] = [];
    dying.on('execution-failed', (event) => died.push(event));
    const recordCounts = new Map([
      ['Account', 1],
      ['Contact', 4],
      ['Case', 7],
    ]);
    const counted = recordCounts.get.bind(recordCounts);
    let asked = 0;
    recordCounts.get = (name) => {
      if (name === 'Contact' && ++asked === 1) throw new Error('LIMIT_EXCEEDED: too many requests');
      return counted(name);
    };
    const plan = makePlan([
      { order: 0, objects: ['Account'], dependsOn: [] },
      { order: 1, objects: ['Contact'], dependsOn: [0] },
      { order: 2, objects: ['Case'], dependsOn: [1] },
    ]);

    const result = await dying.execute(plan, [], [], recordCounts);

    expect(result.fatalError).toBe('LIMIT_EXCEEDED: too many requests');
    expect(result.totalSuccess).toBe(1);
    expect(result.objectOutcomes?.['Account']).toMatchObject({ written: 1 });
    expect(result.stoppedObjects).toEqual(['Contact', 'Case']);
    expect(result.objectOutcomes?.['Contact']).toMatchObject({ written: 0, notSent: 4 });
    expect(result.objectOutcomes?.['Case']).toMatchObject({ written: 0, notSent: 7 });
    expect(result.totalNotSent).toBe(11);
    // No one asked it to stop.
    expect(result.stopped).toBeUndefined();
    expect(autopilotRunStatus(result)).toBe('failure');
    expect(died).toHaveLength(1);
  });
});

describe('AutopilotExecutor — what the target will take', () => {
  it('sends only the fields the target accepts', async () => {
    // `SELECT FIELDS(ALL)` returns the audit fields, the compound address
    // fields and every formula an object carries. Sent, Salesforce refuses
    // the whole record — which was all 126 records of a two-object run.
    const deps = makeDeps({
      describeCreateableFields: async () => new Set(['Name']),
    });
    const executor = new AutopilotExecutor(deps);
    vi.mocked(deps.query).mockResolvedValueOnce([
      { Id: 'src1', Name: 'Acme', CreatedDate: '2026-01-01', BillingAddress: { city: 'Lyon' } },
    ]);
    vi.mocked(deps.insert).mockResolvedValue(written('tgt1'));

    await executor.execute(
      makePlan([{ order: 0, objects: ['Account'], dependsOn: [] }], 1),
      [],
      [],
      new Map([['Account', 1]]),
    );

    // `Id` survives the filter: the insert function strips it itself and
    // reads it back for the remapper.
    expect(Object.keys(vi.mocked(deps.insert).mock.calls[0][1][0]).sort()).toEqual(['Id', 'Name']);
  });

  describe('a currency the target does not hold active', () => {
    /** The source: USD corporate, GBP at 0.79. The target: USD corporate, EUR, no GBP. */
    const currencyDeps = (sourceQueries: string[] = []) =>
      makeDeps({
        describeCreateableFields: async () => new Set(['Name', 'CurrencyIsoCode', 'Amount']),
        describeCurrencyFields: async () => new Map([['Amount', 2]]),
        querySource: async (soql) => {
          sourceQueries.push(soql);
          return [
            { IsoCode: 'USD', ConversionRate: 1, IsActive: true, IsCorporate: true },
            { IsoCode: 'GBP', ConversionRate: 0.79, IsActive: true, IsCorporate: false },
          ];
        },
        queryTarget: async (soql) =>
          soql.includes('FROM CurrencyType')
            ? [
                { IsoCode: 'USD', ConversionRate: 1, IsActive: true, IsCorporate: true },
                { IsoCode: 'EUR', ConversionRate: 0.9, IsActive: true, IsCorporate: false },
              ]
            : [],
      });

    it("writes the record in the target's corporate currency, its amounts converted at the source's rates", async () => {
      // Sent as read, the target refused it — "invalid currency code: GBP" —
      // and the record was lost.
      const sourceQueries: string[] = [];
      const deps = currencyDeps(sourceQueries);
      vi.mocked(deps.query).mockResolvedValueOnce([
        { Id: 'src1', Name: 'Deal 05', CurrencyIsoCode: 'GBP', Amount: 5000.55 },
        { Id: 'src2', Name: 'Deal 06', CurrencyIsoCode: 'USD', Amount: 10 },
      ]);
      vi.mocked(deps.insert).mockResolvedValue(written('tgt1', 'tgt2'));

      const result = await new AutopilotExecutor(deps).execute(
        makePlan([{ order: 0, objects: ['Opportunity'], dependsOn: [] }], 2),
        [],
        [],
        new Map([['Opportunity', 2]]),
      );

      expect(vi.mocked(deps.insert).mock.calls[0][1]).toEqual([
        { Id: 'src1', Name: 'Deal 05', CurrencyIsoCode: 'USD', Amount: 6329.81 },
        { Id: 'src2', Name: 'Deal 06', CurrencyIsoCode: 'USD', Amount: 10 },
      ]);
      expect(result.objectOutcomes?.['Opportunity']?.currenciesReplaced).toEqual([
        {
          objectApiName: 'Opportunity',
          from: 'GBP',
          to: 'USD',
          chosenBy: 'corporate',
          rows: 1,
          fields: ['Amount'],
        },
      ]);
      expect(sourceQueries.filter((soql) => soql.includes('FROM CurrencyType'))).toHaveLength(1);
    });

    it('counts in another currency only the records the target took', async () => {
      const deps = currencyDeps();
      vi.mocked(deps.query).mockResolvedValueOnce([
        { Id: 'src1', Name: 'Deal 05', CurrencyIsoCode: 'GBP', Amount: 79 },
        { Id: 'src2', Name: 'Deal 07', CurrencyIsoCode: 'GBP', Amount: 158 },
      ]);
      vi.mocked(deps.insert).mockResolvedValue([
        ...written('tgt1'),
        refused('REQUIRED_FIELD_MISSING', 'Required fields are missing: [StageName]', [
          'StageName',
        ]),
      ]);

      const result = await new AutopilotExecutor(deps).execute(
        makePlan([{ order: 0, objects: ['Opportunity'], dependsOn: [] }], 2),
        [],
        [],
        new Map([['Opportunity', 2]]),
      );

      expect(result.objectOutcomes?.['Opportunity']?.currenciesReplaced).toEqual([
        expect.objectContaining({ from: 'GBP', to: 'USD', rows: 1, fields: ['Amount'] }),
      ]);
    });

    it("converts an opportunity's products as the opportunity was converted, the target taking no currency of theirs", async () => {
      // Sent as read, the products of a GBP opportunity written in USD kept
      // their GBP prices.
      const deps = {
        ...currencyDeps(),
        remapper: new RecordIdRemapper(),
        describeCreateableFields: async (object: string) =>
          object === 'Opportunity'
            ? new Set(['Name', 'CurrencyIsoCode', 'Amount'])
            : new Set(['Name', 'OpportunityId', 'UnitPrice']),
        describeCurrencyFields: async (object: string) =>
          new Map([[object === 'Opportunity' ? 'Amount' : 'UnitPrice', 2]]),
      };
      vi.mocked(deps.query)
        .mockResolvedValueOnce([
          { Id: 'src1', Name: 'Deal 05', CurrencyIsoCode: 'GBP', Amount: 158 },
        ])
        .mockResolvedValueOnce([
          {
            Id: 'srcL1',
            Name: 'Line 05',
            OpportunityId: 'src1',
            CurrencyIsoCode: 'GBP',
            UnitPrice: 79,
          },
        ]);
      vi.mocked(deps.insert)
        .mockResolvedValueOnce(written('tgt1'))
        .mockResolvedValueOnce(written('tgtL1'));

      const result = await new AutopilotExecutor(deps).execute(
        makePlan(
          [
            { order: 0, objects: ['Opportunity'], dependsOn: [] },
            { order: 1, objects: ['OpportunityLineItem'], dependsOn: [0] },
          ],
          2,
        ),
        [
          makeEdge({
            from: 'Opportunity' as ApiName,
            to: 'OpportunityLineItem' as ApiName,
            fieldApiName: 'OpportunityId',
            required: true,
          }),
        ],
        [],
        new Map([
          ['Opportunity', 1],
          ['OpportunityLineItem', 1],
        ]),
      );

      expect(vi.mocked(deps.insert).mock.calls[1][1]).toEqual([
        { Id: 'srcL1', Name: 'Line 05', OpportunityId: 'tgt1', UnitPrice: 100 },
      ]);
      expect(result.objectOutcomes?.['OpportunityLineItem']?.currenciesReplaced).toEqual([
        {
          objectApiName: 'OpportunityLineItem',
          from: 'GBP',
          to: 'USD',
          chosenBy: 'parent',
          rows: 1,
          fields: ['UnitPrice'],
        },
      ]);
    });

    it('sends a line with its unit price alone, converted, the platform taking one of its two prices', async () => {
      // Run between two scratch orgs, both lines of a GBP opportunity were
      // refused: FIELD_INTEGRITY_EXCEPTION, only one of unit price or total
      // price may be specified.
      const deps = {
        ...currencyDeps(),
        remapper: new RecordIdRemapper(),
        describeCreateableFields: async (object: string) =>
          object === 'Opportunity'
            ? new Set(['Name', 'CurrencyIsoCode', 'Amount'])
            : new Set(['OpportunityId', 'Quantity', 'UnitPrice', 'TotalPrice']),
        describeCurrencyFields: async (object: string) =>
          object === 'Opportunity'
            ? new Map([['Amount', 2]])
            : new Map([
                ['UnitPrice', 2],
                ['TotalPrice', 2],
              ]),
      };
      vi.mocked(deps.query)
        .mockResolvedValueOnce([
          { Id: 'src1', Name: 'Deal 05', CurrencyIsoCode: 'GBP', Amount: 158 },
        ])
        .mockResolvedValueOnce([
          {
            Id: 'srcL1',
            OpportunityId: 'src1',
            CurrencyIsoCode: 'GBP',
            Quantity: 2,
            UnitPrice: 79,
            TotalPrice: 158,
          },
        ]);
      vi.mocked(deps.insert)
        .mockResolvedValueOnce(written('tgt1'))
        .mockResolvedValueOnce(written('tgtL1'));

      const result = await new AutopilotExecutor(deps).execute(
        makePlan(
          [
            { order: 0, objects: ['Opportunity'], dependsOn: [] },
            { order: 1, objects: ['OpportunityLineItem'], dependsOn: [0] },
          ],
          2,
        ),
        [
          makeEdge({
            from: 'Opportunity' as ApiName,
            to: 'OpportunityLineItem' as ApiName,
            fieldApiName: 'OpportunityId',
            required: true,
          }),
        ],
        [],
        new Map([
          ['Opportunity', 1],
          ['OpportunityLineItem', 1],
        ]),
      );

      expect(vi.mocked(deps.insert).mock.calls[1][1]).toEqual([
        { Id: 'srcL1', OpportunityId: 'tgt1', Quantity: 2, UnitPrice: 100 },
      ]);
      // The currency line names the fields the write converted and sent: it
      // listed TotalPrice, a field left out of the write.
      expect(
        result.objectOutcomes?.['OpportunityLineItem']?.currenciesReplaced?.map((c) => c.fields),
      ).toEqual([['UnitPrice']]);
    });

    it("converts an opportunity at the dated rates the source's currency settings say are on, though the user may not create one", async () => {
      // Asked only whether the user may create a dated rate, a user the org
      // does not let manage currencies was told no, and the opportunity was
      // converted at the rates of CurrencyType.
      const deps = currencyDeps();
      const answers = deps.querySource;
      const tooling: string[] = [];
      deps.querySource = async (soql) => {
        if (soql.includes('FROM EntityDefinition')) {
          return [{ RunningUserEntityAccess: { IsCreatable: false } }];
        }
        if (soql.includes('FROM DatedConversionRate')) {
          return [
            {
              IsoCode: 'GBP',
              ConversionRate: 0.8,
              StartDate: '2026-01-01',
              NextStartDate: '9999-12-31',
            },
          ];
        }
        return answers!(soql);
      };
      deps.toolingSource = async (soql) => {
        tooling.push(soql);
        return [{ Metadata: { enableCurrencyEffectiveDates: true } }];
      };
      deps.toolingTarget = async () => [{ Metadata: { enableCurrencyEffectiveDates: false } }];
      vi.mocked(deps.query).mockResolvedValueOnce([
        {
          Id: 'src1',
          Name: 'Deal 05',
          CurrencyIsoCode: 'GBP',
          Amount: 80,
          CloseDate: '2026-03-31',
        },
      ]);
      vi.mocked(deps.insert).mockResolvedValue(written('tgt1'));

      const result = await new AutopilotExecutor(deps).execute(
        makePlan([{ order: 0, objects: ['Opportunity'], dependsOn: [] }], 1),
        [],
        [],
        new Map([['Opportunity', 1]]),
      );

      expect(tooling).toEqual(['SELECT Metadata FROM CurrencySettings']);
      expect(vi.mocked(deps.insert).mock.calls[0][1]).toEqual([
        expect.objectContaining({ CurrencyIsoCode: 'USD', Amount: 100 }),
      ]);
      expect(result.objectOutcomes?.['Opportunity']?.currenciesReplaced).toEqual([
        expect.objectContaining({ datedBy: 'CloseDate' }),
      ]);
    });

    it('reads no currency when no record carries one', async () => {
      const sourceQueries: string[] = [];
      const deps = currencyDeps(sourceQueries);
      vi.mocked(deps.query).mockResolvedValueOnce([{ Id: 'src1', Name: 'Acme' }]);
      vi.mocked(deps.insert).mockResolvedValue(written('tgt1'));

      const result = await new AutopilotExecutor(deps).execute(
        makePlan([{ order: 0, objects: ['Account'], dependsOn: [] }], 1),
        [],
        [],
        new Map([['Account', 1]]),
      );

      expect(sourceQueries.filter((soql) => soql.includes('FROM CurrencyType'))).toEqual([]);
      expect(result.objectOutcomes?.['Account']?.currenciesReplaced).toBeUndefined();
    });
  });

  // Sent all the same, every record went as it was read: the emails and the
  // phone numbers a run makes unreachable are found by the target's types.
  it.each([
    [
      'names no field to set',
      async () => new Set<string>(),
      targetRefusalMessage('Contact', 'noFieldToSet'),
    ],
    [
      'fails',
      async () => {
        throw new Error('no describe today');
      },
      targetRefusalMessage('Contact', 'unread', 'no describe today'),
    ],
  ])(
    'refuses an object whose describe of the target %s, and writes the others',
    async (_what, describeContact, reason) => {
      const deps = makeDeps({
        describeCreateableFields: async (object: string) =>
          object === 'Contact' ? describeContact() : new Set(['Name']),
        describeFields: async () => [],
      });
      vi.mocked(deps.query).mockImplementation(async (object, after) =>
        after !== undefined
          ? []
          : object === 'Contact'
            ? [{ Id: 'src1', LastName: 'Quorvath', Email: 'ilse@quorvath.example' }]
            : [{ Id: 'src2', Name: 'Acme' }],
      );
      vi.mocked(deps.insert).mockResolvedValue(written('tgt1'));

      const result = await new AutopilotExecutor(deps).execute(
        makePlan([{ order: 0, objects: ['Contact', 'Account'], dependsOn: [] }], 2),
        [],
        [],
        new Map([
          ['Contact', 1],
          ['Account', 1],
        ]),
      );

      expect(vi.mocked(deps.insert).mock.calls.map(([object]) => object)).toEqual(['Account']);
      expect(vi.mocked(deps.query).mock.calls.map(([object]) => object)).not.toContain('Contact');
      expect(result).toMatchObject({
        failedObjects: ['Contact'],
        completedObjects: ['Account'],
        nodeErrors: { Contact: reason },
      });
      expect(autopilotRunStatus(result)).toBe('partial');
    },
  );

  it('asks the target once more at the turn of an object whose describe failed before', async () => {
    const describe = vi
      .fn<() => Promise<ReadonlySet<string>>>()
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValue(new Set(['Name', 'RecordTypeId']));
    const deps = makeDeps({
      describeCreateableFields: describe,
      describeRecordTypes: async () => [],
    });
    vi.mocked(deps.query).mockResolvedValueOnce([{ Id: 'src1', Name: 'Acme' }]);
    vi.mocked(deps.insert).mockResolvedValue(written('tgt1'));
    const executor = new AutopilotExecutor(deps);
    const plan = makePlan([{ order: 0, objects: ['Account'], dependsOn: [] }], 1);
    const counts = new Map([['Account', 1]]);
    await executor.recordTypesHeldBackOf(plan, counts);

    const result = await executor.execute(plan, [], [], counts);

    expect(result.totalSuccess).toBe(1);
  });
});

describe('AutopilotExecutor — a record type the running user cannot use', () => {
  /** Fake record type ids of the target org. */
  const CUSTOMER = '012Fk00000RtAbCIAV';
  const PARTNER = '012Fk00000RtDeFIAV';

  /** The target's Account types for the running user: Partner is closed to them. */
  const ACCOUNT_TYPES = [
    {
      recordTypeId: CUSTOMER,
      developerName: 'Customer',
      name: 'Customer',
      available: true,
      active: true,
      master: false,
      defaultRecordTypeMapping: true,
    },
    {
      recordTypeId: PARTNER,
      developerName: 'Partner',
      name: 'Partner',
      available: false,
      active: true,
      master: false,
      defaultRecordTypeMapping: false,
    },
  ];

  /** One Account in the plan, 40 records to copy. */
  async function run(deps: AutopilotExecutorDeps) {
    const executor = new AutopilotExecutor(deps);
    const failed: AutopilotNodeFailedEvent[] = [];
    executor.on('node-failed', (e) => failed.push(e));
    const result = await executor.execute(
      makePlan([{ order: 0, objects: ['Account'], dependsOn: [] }], 40),
      [],
      [],
      new Map([['Account', 40]]),
    );
    return { result, failed };
  }

  it('does not count the records when every type in the target is open to the running user', async () => {
    const countRecordTypes = vi.fn(async () => new Map([[CUSTOMER, 40]]));
    const deps = makeDeps({
      describeCreateableFields: async () => new Set(['Name', 'RecordTypeId']),
      describeRecordTypes: async () => ACCOUNT_TYPES.filter((t) => t.available),
      countRecordTypes,
    });

    const { result } = await run(deps);

    expect(countRecordTypes).not.toHaveBeenCalled();
    expect(result.failedObjects).toEqual([]);
  });

  it('writes the object when none of its records uses the closed type', async () => {
    const deps = makeDeps({
      describeCreateableFields: async () => new Set(['Name', 'RecordTypeId']),
      describeRecordTypes: async () => ACCOUNT_TYPES,
      countRecordTypes: async () => new Map([[CUSTOMER, 40]]),
    });

    await run(deps);

    expect(deps.query).toHaveBeenCalled();
  });

  it('leaves record types alone when the target does not let the run send RecordTypeId', async () => {
    const countRecordTypes = vi.fn(async () => new Map([[PARTNER, 40]]));
    const deps = makeDeps({
      describeCreateableFields: async () => new Set(['Name']),
      describeRecordTypes: async () => ACCOUNT_TYPES,
      countRecordTypes,
    });

    const { result } = await run(deps);

    expect(countRecordTypes).not.toHaveBeenCalled();
    expect(result.failedObjects).toEqual([]);
  });
});

/**
 * A source whose objects hold the given rows, listed in the order of their
 * ids, read a page at a time after the last id read.
 */
function sourceOf(rows: Record<string, Record<string, unknown>[]>): QueryFn {
  return vi.fn(async (objectApiName: string, afterId: string | undefined, limit: number) => {
    const list = rows[objectApiName] ?? [];
    const start = afterId === undefined ? 0 : list.findIndex((row) => row['Id'] === afterId) + 1;
    return list.slice(start, start + limit).map((row) => ({ ...row }));
  });
}

/** Record counts for the rows of {@link sourceOf}. */
function countsOf(rows: Record<string, Record<string, unknown>[]>): Map<string, number> {
  return new Map(Object.entries(rows).map(([name, list]) => [name, list.length]));
}

/**
 * The source's count of each object's records per record type, as
 * `recordTypeCountSoql` answers it — a row per `RecordTypeId`, the master's
 * null — and as the run reads that answer.
 */
function recordTypeCountsOf(
  rows: Record<string, Record<string, unknown>[]>,
): (objectApiName: string) => Promise<Map<string, number>> {
  return async (objectApiName) => {
    const counted = new Map<unknown, number>();
    for (const row of rows[objectApiName] ?? []) {
      const type = row['RecordTypeId'] ?? null;
      counted.set(type, (counted.get(type) ?? 0) + 1);
    }
    return parseRecordTypeCounts([...counted].map(([RecordTypeId, n]) => ({ RecordTypeId, n })));
  };
}

/** A plan of one object per wave, in the order given. */
function wavesOf(...objects: string[]): ExecutionPlan {
  return makePlan(objects.map((name, order) => ({ order, objects: [name], dependsOn: [] })));
}

describe('AutopilotExecutor — why a record was refused', () => {
  it('reports each refusal with its code and fields, counted by reason', async () => {
    // A French org answers in French: the code is what says what happened.
    const missing = "Des champs obligatoires n'ont pas été remplis : [Entity__c]";
    const rows = { Quote: [{ Id: 'q1' }, { Id: 'q2' }, { Id: 'q3' }] };
    const deps = makeDeps({ query: sourceOf(rows), batchSize: 200 });
    vi.mocked(deps.insert).mockResolvedValueOnce([
      refused('REQUIRED_FIELD_MISSING', missing, ['Entity__c']),
      refused('INVALID_CROSS_REFERENCE_KEY', 'invalid cross reference id', ['Pricebook2Id']),
      refused('REQUIRED_FIELD_MISSING', missing, ['Entity__c']),
    ]);
    const executor = new AutopilotExecutor(deps);
    const failed: AutopilotNodeFailedEvent[] = [];
    executor.on('node-failed', (e) => failed.push(e));

    const result = await executor.execute(wavesOf('Quote'), [], [], countsOf(rows));

    const refusals = [
      { statusCode: 'REQUIRED_FIELD_MISSING', fields: ['Entity__c'], count: 2, message: missing },
      {
        statusCode: 'INVALID_CROSS_REFERENCE_KEY',
        fields: ['Pricebook2Id'],
        count: 1,
        message: 'invalid cross reference id',
      },
    ];
    expect(failed[0]).toMatchObject({ failureCount: 3, linkedCount: 0, refusals });
    expect(failed[0].errors[0]).toBe(`REQUIRED_FIELD_MISSING: ${missing}`);
    expect(result.objectOutcomes?.['Quote']).toEqual({
      written: 0,
      linked: 0,
      failed: 3,
      refusals,
    });
    expect(result.nodeErrors?.['Quote']).toBe(`REQUIRED_FIELD_MISSING: ${missing}`);
  });

  it('says why the rest were refused on a node that wrote some of its records', async () => {
    const rows = { Lead: [{ Id: 'l1' }, { Id: 'l2' }] };
    const deps = makeDeps({ query: sourceOf(rows), batchSize: 200 });
    vi.mocked(deps.insert).mockResolvedValueOnce([
      ...written('00QT1'),
      refused('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'Le code postal est invalide', ['PostalCode']),
    ]);
    const executor = new AutopilotExecutor(deps);
    const completed: AutopilotNodeCompletedEvent[] = [];
    executor.on('node-completed', (e) => completed.push(e));

    await executor.execute(wavesOf('Lead'), [], [], countsOf(rows));

    expect(completed[0]).toMatchObject({
      successCount: 1,
      failureCount: 1,
      refusals: [
        {
          statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
          fields: ['PostalCode'],
          count: 1,
          message: 'Le code postal est invalide',
        },
      ],
    });
  });

  it('counts a record the platform gave no result for as refused, with no code', async () => {
    const rows = { Account: [{ Id: 'a1' }, { Id: 'a2' }] };
    const deps = makeDeps({ query: sourceOf(rows), batchSize: 200 });
    vi.mocked(deps.insert).mockResolvedValueOnce(written('001T1'));

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [],
      [],
      countsOf(rows),
    );

    expect(result.objectOutcomes?.['Account']).toMatchObject({ written: 1, failed: 1 });
    expect(result.objectOutcomes?.['Account']?.refusals[0].statusCode).toBe('UNKNOWN_ERROR');
  });
});

describe('AutopilotExecutor — a record the target already holds', () => {
  /** A fake Account id, in both forms (the checksum is the real algorithm's). */
  const ACCOUNT_15 = '001Fk00000AbCdE';
  const ACCOUNT_18 = '001Fk00000AbCdEIAV';
  const CONTACT_18 = '003Fk00000MnOpQIAV';

  const accountEdge = makeEdge({ from: 'Account' as ApiName, to: 'Contact' as ApiName });
  const rows = {
    Account: [{ Id: 'accSrc', Name: 'Acme' }],
    Contact: [{ Id: 'conSrc', LastName: 'Doe', AccountId: 'accSrc' }],
  };

  /** Account refused as the target wills, then its contact written, unless held back with it. */
  async function runWith(accountOutcome: SaveOutcome) {
    const deps = makeDeps({
      query: sourceOf(rows),
      remapper: new RecordIdRemapper(),
      describeKeyPrefix: async (name) => (name === 'Account' ? '001' : '003'),
      batchSize: 200,
    });
    vi.mocked(deps.insert)
      .mockResolvedValueOnce([accountOutcome])
      .mockResolvedValueOnce(written('003T1'));
    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account', 'Contact'),
      [accountEdge],
      [],
      countsOf(rows),
    );
    const contactPayload = vi.mocked(deps.insert).mock.calls[1]?.[1][0];
    return { result, contactPayload };
  }

  it('links a record refused as a duplicate to the one the refusal names, and its children to it', async () => {
    const { result, contactPayload } = await runWith(
      refused(
        'DUPLICATE_VALUE',
        `valeur en double trouvée : ExternalKey__c duplique une valeur dans l'enregistrement ID : ${ACCOUNT_15}`,
      ),
    );

    expect(contactPayload['AccountId']).toBe(ACCOUNT_18);
    // Nothing was written and nothing failed: the account is in the target.
    expect(result.objectOutcomes?.['Account']).toEqual({
      written: 0,
      linked: 1,
      failed: 0,
      refusals: [],
    });
    expect(result.completedObjects).toContain('Account');
    expect(result.totalLinked).toBe(1);
  });

  it('links a record a duplicate rule refused to the one record the rule matched', async () => {
    const { contactPayload } = await runWith({
      ...refused('DUPLICATES_DETECTED', 'Utiliser un de ces enregistrements ?'),
      duplicateMatchIds: [ACCOUNT_18],
    });

    expect(contactPayload['AccountId']).toBe(ACCOUNT_18);
  });

  it('keeps a duplicate the target hides behind <unknown> refused, and its children held back with it', async () => {
    const { result, contactPayload } = await runWith(
      refused(
        'DUPLICATE_VALUE',
        "valeur en double trouvée : <unknown> duplique une valeur dans l'enregistrement ID : <unknown>",
      ),
    );

    expect(contactPayload).toBeUndefined();
    expect(result.objectOutcomes?.['Account']).toMatchObject({ linked: 0, failed: 1 });
    expect(result.objectOutcomes?.['Account']?.refusals[0].statusCode).toBe('DUPLICATE_VALUE');
    expect(result.objectOutcomes?.['Contact']?.refusals[0].statusCode).toBe('PARENT_REFUSED');
  });

  it('does not link to a record of another object the refusal names', async () => {
    const { result, contactPayload } = await runWith(
      refused(
        'DUPLICATE_VALUE',
        `duplicate value found: ExternalKey__c duplicates value on record with id: ${CONTACT_18}`,
      ),
    );

    expect(contactPayload).toBeUndefined();
    expect(result.objectOutcomes?.['Account']).toMatchObject({ linked: 0, failed: 1 });
  });

  it('finds a duplicate the target does not name by its natural key', async () => {
    // "A product selling model already exists for this combination" — and
    // the refusal names no record.
    const models = {
      ProductSellingModel: [
        { Id: 'psmSrc', SellingModelType: 'OneTime', PricingTerm: 1, PricingTermUnit: 'Months' },
      ],
      PricebookEntry: [{ Id: 'pbeSrc', ProductSellingModelId: 'psmSrc' }],
    };
    const queryTarget = vi.fn<SoqlQuery>(async () => [{ Id: '0jPEXISTING' }]);
    const deps = makeDeps({
      query: sourceOf(models),
      remapper: new RecordIdRemapper(),
      queryTarget,
      batchSize: 200,
    });
    vi.mocked(deps.insert)
      .mockResolvedValueOnce([
        refused(
          'DUPLICATE_VALUE',
          'Impossible de sauvegarder cet enregistrement : un modèle de vente de produit existe déjà.',
        ),
      ])
      .mockResolvedValueOnce(written('01uT1'));

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('ProductSellingModel', 'PricebookEntry'),
      [
        makeEdge({
          from: 'ProductSellingModel' as ApiName,
          to: 'PricebookEntry' as ApiName,
          fieldApiName: 'ProductSellingModelId',
        }),
      ],
      [],
      countsOf(models),
    );

    expect(queryTarget).toHaveBeenCalledWith(
      "SELECT Id FROM ProductSellingModel WHERE SellingModelType = 'OneTime' AND PricingTerm = 1 AND PricingTermUnit = 'Months' LIMIT 2",
    );
    expect(vi.mocked(deps.insert).mock.calls[1][1][0]['ProductSellingModelId']).toBe('0jPEXISTING');
    expect(result.objectOutcomes?.['ProductSellingModel']).toMatchObject({ linked: 1, failed: 0 });
  });
});

describe('AutopilotExecutor — records the platform owns or makes', () => {
  const SOURCE_STANDARD = '01sSRCSTANDARD0';
  const TARGET_STANDARD = '01sTGTSTANDARD0';

  /** Each org answers the standard price book query with its own book. */
  const books = {
    querySource: vi.fn<SoqlQuery>(async (soql) =>
      soql === STANDARD_PRICEBOOK_SOQL ? [{ Id: SOURCE_STANDARD }] : [],
    ),
    queryTarget: vi.fn<SoqlQuery>(async (soql) =>
      soql === STANDARD_PRICEBOOK_SOQL ? [{ Id: TARGET_STANDARD }] : [],
    ),
  };

  const bookEdge = makeEdge({
    from: 'Pricebook2' as ApiName,
    to: 'PricebookEntry' as ApiName,
    fieldApiName: 'Pricebook2Id',
    required: true,
  });

  it('matches the standard price book instead of inserting it, and prices go in the target one', async () => {
    const rows = {
      Pricebook2: [
        { Id: SOURCE_STANDARD, Name: 'Standard Price Book', IsStandard: true },
        { Id: '01sSRCCUSTOM000', Name: 'Resellers' },
      ],
      PricebookEntry: [{ Id: 'pbeStd', Pricebook2Id: SOURCE_STANDARD, UnitPrice: 10 }],
    };
    const deps = makeDeps({
      query: sourceOf(rows),
      remapper: new RecordIdRemapper(),
      ...books,
      batchSize: 200,
    });
    vi.mocked(deps.insert)
      .mockResolvedValueOnce(written('01sTGTCUSTOM00'))
      .mockResolvedValueOnce(written('01uT1'));

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Pricebook2', 'PricebookEntry'),
      [bookEdge],
      [],
      countsOf(rows),
    );

    const [bookCall, entryCall] = vi.mocked(deps.insert).mock.calls;
    expect(bookCall[1].map((r) => r['Id'])).toEqual(['01sSRCCUSTOM000']);
    expect(entryCall[1][0]['Pricebook2Id']).toBe(TARGET_STANDARD);
    expect(result.objectOutcomes?.['Pricebook2']).toMatchObject({ written: 1, linked: 1 });
  });

  it('links a price the target refuses without naming it, found by its product, price book and currency', async () => {
    // A second run into the org that holds the products links them, and each
    // price is refused as one the price book has, named nowhere.
    const PRICE = '01u000000000001AAA';
    const rows = {
      PricebookEntry: [{ Id: 'pbeStd', Pricebook2Id: SOURCE_STANDARD, Product2Id: 'p1' }],
      OpportunityLineItem: [{ Id: 'line1', PricebookEntryId: 'pbeStd' }],
    };
    const queryTarget = vi.fn<SoqlQuery>(async (soql) =>
      soql.includes('IsStandard')
        ? [{ Id: TARGET_STANDARD }]
        : [{ Id: PRICE, Product2Id: 'p1', ProductSellingModelId: null }],
    );
    const deps = makeDeps({
      query: sourceOf(rows),
      remapper: new RecordIdRemapper(),
      ...books,
      queryTarget,
      describeCreateableFields: vi.fn(
        async () =>
          new Set([
            'Pricebook2Id',
            'Product2Id',
            'ProductSellingModelId',
            'PricebookEntryId',
            'UnitPrice',
          ]),
      ),
      batchSize: 200,
    });
    vi.mocked(deps.insert)
      .mockResolvedValueOnce([
        refused('DUPLICATE_VALUE', 'This price definition already exists in this price book'),
      ])
      .mockResolvedValueOnce(written('00kT1'));

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('PricebookEntry', 'OpportunityLineItem'),
      [
        bookEdge,
        makeEdge({
          from: 'PricebookEntry' as ApiName,
          to: 'OpportunityLineItem' as ApiName,
          fieldApiName: 'PricebookEntryId',
        }),
      ],
      [],
      countsOf(rows),
    );

    expect(queryTarget).toHaveBeenCalledWith(
      'SELECT Id, Product2Id, ProductSellingModelId FROM PricebookEntry ' +
        `WHERE Pricebook2Id = '${TARGET_STANDARD}' AND Product2Id IN ('p1')`,
    );
    expect(result.objectOutcomes?.['PricebookEntry']).toMatchObject({ linked: 1, failed: 0 });
    expect(vi.mocked(deps.insert).mock.calls[1][1][0]['PricebookEntryId']).toBe(PRICE);
  });

  it('sends an order line on a price it linked without the source’s list price, and says so', async () => {
    // The target holds the price at an amount of its own: it refuses the line
    // any list price but that one, which it gives a line sent without it.
    const PRICE = '01u000000000001AAA';
    const rows = {
      PricebookEntry: [
        { Id: 'pbe1', Pricebook2Id: SOURCE_STANDARD, Product2Id: 'p1', UnitPrice: 10 },
        { Id: 'pbe2', Pricebook2Id: SOURCE_STANDARD, Product2Id: 'p2', UnitPrice: 20 },
      ],
      OrderItem: [
        { Id: 'line1', PricebookEntryId: 'pbe1', ListPrice: 10, UnitPrice: 9, Quantity: 2 },
        { Id: 'line2', PricebookEntryId: 'pbe2', ListPrice: 20, UnitPrice: 19, Quantity: 1 },
      ],
    };
    const deps = makeDeps({
      query: sourceOf(rows),
      remapper: new RecordIdRemapper(),
      ...books,
      queryTarget: vi.fn<SoqlQuery>(async (soql) =>
        soql.includes('IsStandard') ? [{ Id: TARGET_STANDARD }] : [{ Id: PRICE, Product2Id: 'p1' }],
      ),
      describeCreateableFields: vi.fn(
        async () =>
          new Set([
            'Pricebook2Id',
            'Product2Id',
            'PricebookEntryId',
            'UnitPrice',
            'ListPrice',
            'Quantity',
          ]),
      ),
      batchSize: 200,
    });
    vi.mocked(deps.insert)
      .mockResolvedValueOnce([
        refused('DUPLICATE_VALUE', 'This price definition already exists in this price book'),
        ...written('01uT2'),
      ])
      .mockResolvedValueOnce(written('802T1', '802T2'));

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('PricebookEntry', 'OrderItem'),
      [
        bookEdge,
        makeEdge({
          from: 'PricebookEntry' as ApiName,
          to: 'OrderItem' as ApiName,
          fieldApiName: 'PricebookEntryId',
        }),
      ],
      [],
      countsOf(rows),
    );

    const [linked, made] = vi.mocked(deps.insert).mock.calls[1][1];
    expect(linked).toMatchObject({ PricebookEntryId: PRICE, UnitPrice: 9, Quantity: 2 });
    expect(linked).not.toHaveProperty('ListPrice');
    expect(made).toMatchObject({ PricebookEntryId: '01uT2', ListPrice: 20, UnitPrice: 19 });
    expect(result.objectOutcomes?.['OrderItem']).toMatchObject({
      written: 2,
      listPricesLeftOut: 1,
    });
    expect(result.objectOutcomes?.['PricebookEntry']).not.toHaveProperty('listPricesLeftOut');
  });

  describe('prices that use the standard price, in an org that has its own', () => {
    const lookups = (from: string, to: string, fieldApiName: string): AutopilotEdge =>
      makeEdge({ from: from as ApiName, to: to as ApiName, fieldApiName });
    const edges = [
      bookEdge,
      lookups('Product2', 'PricebookEntry', 'Product2Id'),
      lookups('Pricebook2', 'Order', 'Pricebook2Id'),
      lookups('Order', 'OrderItem', 'OrderId'),
      lookups('PricebookEntry', 'OrderItem', 'PricebookEntryId'),
    ];
    const run = async (
      target: FollowingPricesTarget,
      queryTarget: SoqlQuery = async (soql) => target.query(soql),
    ): Promise<ExecutionResult> => {
      const rows = followingPricesSource();
      const deps = makeDeps({
        query: sourceOf(rows),
        remapper: new RecordIdRemapper(),
        querySource: async (soql) =>
          soql === STANDARD_PRICEBOOK_SOQL ? [{ Id: rows.Pricebook2[0]['Id'] }] : [],
        queryTarget,
        insert: async (object, records) =>
          records.map(({ Id: _read, ...sent }): SaveOutcome => {
            const answer = target.create(object, sent);
            return 'id' in answer
              ? { id: answer.id, success: true, errors: [] }
              : {
                  id: answer.existingId ?? '',
                  success: false,
                  errors: [answer.refused],
                };
          }),
        batchSize: 200,
      });
      return new AutopilotExecutor(deps).execute(
        wavesOf('Pricebook2', 'Product2', 'PricebookEntry', 'Order', 'OrderItem'),
        edges,
        [],
        countsOf(rows),
      );
    };

    it('sends each at the amount the target holds that price at, says how many, and writes the lines sold at them', async () => {
      const target = new FollowingPricesTarget();

      const { objectOutcomes } = await run(target);

      expect(target.followed()).toEqual(FOLLOWED);
      expect(objectOutcomes?.['PricebookEntry']).toMatchObject({
        failed: 0,
        pricesAtStandard: AT_THE_TARGETS,
      });
      // Each line at the price it was sold at, the list price its price's.
      expect(target.lines()).toEqual([
        [11, 77],
        [21, 20],
        [31, 33],
        [41, 48],
        [51, 50],
      ]);
      expect(objectOutcomes?.['OrderItem']).toMatchObject({ written: 5, failed: 0 });
    });

    it('sends them at the amount read where the target would not say its own, and leaves the refusals said', async () => {
      const target = new FollowingPricesTarget();
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const { objectOutcomes } = await run(target, async (soql) => {
        if (soql.includes('UnitPrice')) throw new Error('INSUFFICIENT_ACCESS');
        return target.query(soql);
      });

      expect(objectOutcomes?.['PricebookEntry']).toMatchObject({ failed: AT_THE_TARGETS });
      expect(objectOutcomes?.['PricebookEntry']).not.toHaveProperty('pricesAtStandard');
      expect(warn.mock.calls.flat().join(' ')).toContain(
        'The standard prices the target holds could not be read',
      );
      warn.mockRestore();
    });
  });

  it('keeps a price refused as held a refusal, and goes on, when the target cannot be asked for it', async () => {
    const rows = {
      PricebookEntry: [{ Id: 'pbeStd', Pricebook2Id: SOURCE_STANDARD, Product2Id: 'p1' }],
    };
    const deps = makeDeps({
      query: sourceOf(rows),
      remapper: new RecordIdRemapper(),
      ...books,
      queryTarget: vi.fn<SoqlQuery>(async (soql) => {
        if (soql.includes('FROM PricebookEntry')) throw new Error('REQUEST_LIMIT_EXCEEDED');
        return soql.includes('IsStandard') ? [{ Id: TARGET_STANDARD }] : [];
      }),
      batchSize: 200,
    });
    vi.mocked(deps.insert).mockResolvedValueOnce([
      refused('DUPLICATE_VALUE', 'This price definition already exists in this price book'),
    ]);

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('PricebookEntry'),
      [bookEdge],
      [],
      countsOf(rows),
    );

    expect(result.objectOutcomes?.['PricebookEntry']).toMatchObject({ linked: 0, failed: 1 });
    expect(result.objectOutcomes?.['PricebookEntry']?.refusals[0].statusCode).toBe(
      'DUPLICATE_VALUE',
    );
  });

  it('writes the standard prices before the custom ones, even read a page later', async () => {
    // A custom price is refused for a product with no standard one.
    const rows = {
      PricebookEntry: [
        { Id: 'pbeCustom1', Pricebook2Id: '01sSRCCUSTOM000', Product2Id: 'p1' },
        { Id: 'pbeCustom2', Pricebook2Id: '01sSRCCUSTOM000', Product2Id: 'p2' },
        { Id: 'pbeStd1', Pricebook2Id: SOURCE_STANDARD, Product2Id: 'p1' },
      ],
    };
    const deps = makeDeps({ query: sourceOf(rows), ...books, batchSize: 2 });
    vi.mocked(deps.insert).mockImplementation(async (_name, records) =>
      written(...records.map((_, i) => `01uT${i}`)),
    );

    await new AutopilotExecutor(deps).execute(wavesOf('PricebookEntry'), [], [], countsOf(rows));

    expect(vi.mocked(deps.insert).mock.calls.map((call) => call[1].map((r) => r['Id']))).toEqual([
      ['pbeStd1'],
      ['pbeCustom1', 'pbeCustom2'],
    ]);
  });

  describe('a product priced in a currency the target lacks and in its corporate one', () => {
    const CUSTOM = '01sSRCCUSTOM000';
    /** The product's standard and custom prices, each in GBP and in USD. */
    const rows = {
      PricebookEntry: [
        {
          Id: 'pbeStdGBP',
          Pricebook2Id: SOURCE_STANDARD,
          Product2Id: 'p1',
          CurrencyIsoCode: 'GBP',
        },
        {
          Id: 'pbeStdUSD',
          Pricebook2Id: SOURCE_STANDARD,
          Product2Id: 'p1',
          CurrencyIsoCode: 'USD',
        },
        { Id: 'pbeCusGBP', Pricebook2Id: CUSTOM, Product2Id: 'p1', CurrencyIsoCode: 'GBP' },
        { Id: 'pbeCusUSD', Pricebook2Id: CUSTOM, Product2Id: 'p1', CurrencyIsoCode: 'USD' },
      ],
    };
    /** The source holds USD, EUR and GBP; the target USD and EUR, no GBP. */
    const orgs = (remapper: RecordIdRemapper) =>
      makeDeps({
        query: sourceOf(rows),
        remapper,
        batchSize: 200,
        querySource: async (soql) =>
          soql === STANDARD_PRICEBOOK_SOQL
            ? [{ Id: SOURCE_STANDARD }]
            : soql.includes('FROM CurrencyType')
              ? [
                  { IsoCode: 'USD', ConversionRate: 1, IsActive: true, IsCorporate: true },
                  { IsoCode: 'EUR', ConversionRate: 0.92, IsActive: true, IsCorporate: false },
                  { IsoCode: 'GBP', ConversionRate: 0.79, IsActive: true, IsCorporate: false },
                ]
              : [],
        queryTarget: async (soql) =>
          soql === STANDARD_PRICEBOOK_SOQL
            ? [{ Id: TARGET_STANDARD }]
            : soql.includes('FROM CurrencyType')
              ? [
                  { IsoCode: 'USD', ConversionRate: 1, IsActive: true, IsCorporate: true },
                  { IsoCode: 'EUR', ConversionRate: 0.9, IsActive: true, IsCorporate: false },
                ]
              : [],
      });

    it("leaves out the price the target would take twice, linked to its own's copy, as Sync does", async () => {
      // Run between two scratch orgs, the GBP price went in USD beside the
      // source's own USD price of the same product and book, and the target
      // refused one of them: DUPLICATE_VALUE.
      const remapper = new RecordIdRemapper();
      const deps = orgs(remapper);
      vi.mocked(deps.insert).mockImplementation(async (_name, records) =>
        written(...records.map((record) => `01uT-${String(record['Id'])}`)),
      );

      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('PricebookEntry'),
        [],
        [],
        countsOf(rows),
      );

      expect(vi.mocked(deps.insert).mock.calls.map((call) => call[1].map((r) => r['Id']))).toEqual([
        ['pbeStdUSD'],
        ['pbeCusUSD'],
      ]);
      // A line that names a GBP price is written on its USD price's copy.
      expect(remapper.getTargetId('PricebookEntry' as ApiName, 'pbeStdGBP')).toBe('01uT-pbeStdUSD');
      expect(remapper.getTargetId('PricebookEntry' as ApiName, 'pbeCusGBP')).toBe('01uT-pbeCusUSD');
      expect(result.objectOutcomes?.['PricebookEntry']).toMatchObject({
        written: 2,
        linked: 2,
        failed: 0,
        pricesSettled: [{ from: 'GBP', to: 'USD', how: 'replaced', forLines: false, prices: 2 }],
      });
    });

    it('writes a price left out after all when the target refused the one it stood for', async () => {
      const remapper = new RecordIdRemapper();
      const deps = orgs(remapper);
      vi.mocked(deps.insert).mockImplementation(async (_name, records) =>
        records.map((record) =>
          record['Id'] === 'pbeStdUSD'
            ? refused('FIELD_INTEGRITY_EXCEPTION', 'the price is refused')
            : written(`01uT-${String(record['Id'])}`)[0],
        ),
      );

      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('PricebookEntry'),
        [],
        [],
        countsOf(rows),
      );

      expect(vi.mocked(deps.insert).mock.calls.map((call) => call[1].map((r) => r['Id']))).toEqual([
        ['pbeStdUSD'],
        ['pbeStdGBP'],
        ['pbeCusUSD'],
      ]);
      expect(remapper.getTargetId('PricebookEntry' as ApiName, 'pbeStdGBP')).toBe('01uT-pbeStdGBP');
      expect(result.objectOutcomes?.['PricebookEntry']).toMatchObject({
        written: 2,
        linked: 1,
        failed: 1,
      });
    });
  });

  it('links the account-contact relation the platform made instead of inserting it', async () => {
    const rows = {
      Account: [{ Id: 'accSrc1' }, { Id: 'accSrc2' }],
      Contact: [{ Id: 'conSrc', AccountId: 'accSrc1' }],
      AccountContactRelation: [
        { Id: 'acrDirect', AccountId: 'accSrc1', ContactId: 'conSrc' },
        { Id: 'acrOther', AccountId: 'accSrc2', ContactId: 'conSrc' },
      ],
    };
    const queryTarget = vi.fn<SoqlQuery>(async () => [
      { Id: '07kDIRECT', AccountId: '001TA', ContactId: '003TC' },
    ]);
    const deps = makeDeps({
      query: sourceOf(rows),
      remapper: new RecordIdRemapper(),
      queryTarget,
      batchSize: 200,
    });
    vi.mocked(deps.insert)
      .mockResolvedValueOnce(written('001TA', '001TB'))
      .mockResolvedValueOnce(written('003TC'))
      .mockResolvedValueOnce(written('07kNEW'));
    const edges = [
      makeEdge({ from: 'Account' as ApiName, to: 'Contact' as ApiName }),
      makeEdge({ from: 'Account' as ApiName, to: 'AccountContactRelation' as ApiName }),
      makeEdge({
        from: 'Contact' as ApiName,
        to: 'AccountContactRelation' as ApiName,
        fieldApiName: 'ContactId',
      }),
    ];

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account', 'Contact', 'AccountContactRelation'),
      edges,
      [],
      countsOf(rows),
    );

    expect(queryTarget).toHaveBeenCalledWith(
      "SELECT Id, AccountId, ContactId FROM AccountContactRelation WHERE IsDirect = true AND ContactId IN ('003TC')",
    );
    // Only the relation to the other account is written.
    const relationCall = vi.mocked(deps.insert).mock.calls[2];
    expect(relationCall[1].map((r) => r['Id'])).toEqual(['acrOther']);
    expect(result.objectOutcomes?.['AccountContactRelation']).toMatchObject({
      written: 1,
      linked: 1,
      failed: 0,
    });
  });

  it.each([
    ['a task', 'Task', 'TaskRelation', 'TaskId', '00T'],
    ['an event', 'Event', 'EventRelation', 'EventId', '00U'],
  ])(
    "links the relation the platform wrote for %s's who instead of inserting it, and inserts one to another contact",
    async (_, activity, relation, activityField, prefix) => {
      // The platform writes an activity's relation to its who as it writes
      // the activity.
      const rows = {
        Contact: [{ Id: 'conWho' }, { Id: 'conOther' }],
        [activity]: [{ Id: 'actSrc', WhoId: 'conWho' }],
        [relation]: [
          { Id: 'relWho', [activityField]: 'actSrc', RelationId: 'conWho', IsWhat: false },
          { Id: 'relOther', [activityField]: 'actSrc', RelationId: 'conOther', IsWhat: false },
        ],
      };
      const queryTarget = vi.fn<SoqlQuery>(async () => [
        { Id: 'relPLATFORM', [activityField]: `${prefix}TA`, RelationId: '003TWHO' },
      ]);
      const deps = makeDeps({
        query: sourceOf(rows),
        remapper: new RecordIdRemapper(),
        queryTarget,
        batchSize: 200,
      });
      vi.mocked(deps.insert)
        .mockResolvedValueOnce(written('003TWHO', '003TOTHER'))
        .mockResolvedValueOnce(written(`${prefix}TA`))
        .mockResolvedValueOnce(written('relNEW'));
      const edges = [
        makeEdge({ from: 'Contact' as ApiName, to: activity as ApiName, fieldApiName: 'WhoId' }),
        makeEdge({
          from: activity as ApiName,
          to: relation as ApiName,
          fieldApiName: activityField,
          required: true,
        }),
        makeEdge({
          from: 'Contact' as ApiName,
          to: relation as ApiName,
          fieldApiName: 'RelationId',
        }),
      ];

      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('Contact', activity, relation),
        edges,
        [],
        countsOf(rows),
      );

      expect(queryTarget).toHaveBeenCalledWith(
        `SELECT Id, ${activityField}, RelationId FROM ${relation} WHERE ${activityField} IN ('${prefix}TA')`,
      );
      const relationCall = vi.mocked(deps.insert).mock.calls[2];
      expect(relationCall[1].map((r) => r['Id'])).toEqual(['relOther']);
      expect(result.objectOutcomes?.[relation]).toMatchObject({ written: 1, linked: 1, failed: 0 });
    },
  );

  describe("an event's who the event also invites", () => {
    /**
     * Copy a contact, an event whose who it is, and the event's one relation
     * to it, a parent and an invitee at once, into a target that holds the
     * relation the platform wrote for the who, not an invitee.
     */
    async function copyTheInvitedWho(deps: Partial<AutopilotExecutorDeps>) {
      const rows = {
        Contact: [{ Id: 'conWho' }],
        Event: [{ Id: 'evtSrc', WhoId: 'conWho' }],
        EventRelation: [
          {
            Id: 'relWho',
            EventId: 'evtSrc',
            RelationId: 'conWho',
            IsParent: true,
            IsInvitee: true,
            IsWhat: false,
          },
        ],
      };
      const executorDeps = makeDeps({
        query: sourceOf(rows),
        remapper: new RecordIdRemapper(),
        queryTarget: vi.fn<SoqlQuery>(async () => [
          { Id: 'relPLATFORM', EventId: '00UTA', RelationId: '003TWHO' },
        ]),
        batchSize: 200,
        ...deps,
      });
      vi.mocked(executorDeps.insert)
        .mockResolvedValueOnce(written('003TWHO'))
        .mockResolvedValueOnce(written('00UTA'));
      const edges = [
        makeEdge({ from: 'Contact' as ApiName, to: 'Event' as ApiName, fieldApiName: 'WhoId' }),
        makeEdge({
          from: 'Event' as ApiName,
          to: 'EventRelation' as ApiName,
          fieldApiName: 'EventId',
          required: true,
        }),
        makeEdge({
          from: 'Contact' as ApiName,
          to: 'EventRelation' as ApiName,
          fieldApiName: 'RelationId',
        }),
      ];
      const result = await new AutopilotExecutor(executorDeps).execute(
        wavesOf('Contact', 'Event', 'EventRelation'),
        edges,
        [],
        countsOf(rows),
      );
      return { executorDeps, result };
    }

    it('gives the relation it links the invitee flag the row carried', async () => {
      // Linked to in place of the row, the who was no longer invited.
      const update = updateAll();

      const { executorDeps, result } = await copyTheInvitedWho({
        update,
        describeFieldsFixedAtInsert: async () => new Set(['IsWhat']),
      });

      expect(vi.mocked(executorDeps.insert).mock.calls.map(([name]) => name)).toEqual([
        'Contact',
        'Event',
      ]);
      expect(update).toHaveBeenCalledWith('EventRelation', [
        { Id: 'relPLATFORM', IsInvitee: true },
      ]);
      expect(result.objectOutcomes?.['EventRelation']).toMatchObject({ linked: 1, failed: 0 });
      expect(result.objectOutcomes?.['EventRelation']).not.toHaveProperty('linkedWithout');
    });

    it('writes nothing to it and says so when the target does not let the flag be updated', async () => {
      const update = updateAll();

      const { result } = await copyTheInvitedWho({
        update,
        describeFieldsFixedAtInsert: async () => new Set(['IsWhat', 'IsInvitee']),
      });

      expect(update).not.toHaveBeenCalledWith('EventRelation', expect.anything());
      // It went to the log alone, and the run read as a success.
      expect(result.objectOutcomes?.['EventRelation']).toMatchObject({
        linked: 1,
        failed: 0,
        linkedWithout: [{ field: 'IsInvitee', records: 1, why: 'fixed' }],
      });
    });
  });

  describe('a record born a draft', () => {
    const orderStatuses = [
      { ApiName: 'ST001', StatusCode: 'Draft' },
      { ApiName: 'ST004', StatusCode: 'Activated' },
    ];
    const rows = {
      Order: [
        { Id: 'ordActive', Status: 'ST004' },
        { Id: 'ordDraft', Status: 'ST001' },
      ],
      OrderItem: [{ Id: 'itemSrc', OrderId: 'ordActive' }],
    };
    const itemEdge = makeEdge({
      from: 'Order' as ApiName,
      to: 'OrderItem' as ApiName,
      fieldApiName: 'OrderId',
      required: true,
    });

    /** An order run whose target answers its statuses and its updates as given. */
    async function orderRun(update?: AutopilotExecutorDeps['update']) {
      const queryTarget = vi.fn<SoqlQuery>(async (soql) =>
        soql === 'SELECT ApiName, StatusCode FROM OrderStatus' ? orderStatuses : [],
      );
      const deps = makeDeps({
        query: sourceOf(rows),
        remapper: new RecordIdRemapper(),
        queryTarget,
        ...(update ? { update } : {}),
        batchSize: 200,
      });
      vi.mocked(deps.insert)
        .mockResolvedValueOnce(written('801A', '801B'))
        .mockResolvedValueOnce(written('802A'));
      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('Order', 'OrderItem'),
        [itemEdge],
        [],
        countsOf(rows),
      );
      return { deps, result };
    }

    it('inserts an activated order as a draft and activates it once its products are in', async () => {
      const update = vi.fn<NonNullable<AutopilotExecutorDeps['update']>>(async (_name, records) =>
        written(...records.map((r) => String(r['Id']))),
      );

      const { deps, result } = await orderRun(update);

      const orderCall = vi.mocked(deps.insert).mock.calls[0];
      expect(orderCall[1].map((r) => r['Status'])).toEqual(['ST001', 'ST001']);
      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith('Order', [{ Id: '801A', Status: 'ST004' }]);
      // After the products: an activated order takes none.
      const itemInsertOrder = vi.mocked(deps.insert).mock.invocationCallOrder[1];
      expect(update.mock.invocationCallOrder[0]).toBeGreaterThan(itemInsertOrder);
      expect(result.statuses).toEqual({ Order: { applied: 1, refusals: [] } });
    });

    it('names an order it activates short of a product the target refused', async () => {
      const update = vi.fn<NonNullable<AutopilotExecutorDeps['update']>>(async (_name, records) =>
        written(...records.map((r) => String(r['Id']))),
      );
      const products = {
        ...rows,
        OrderItem: [
          { Id: 'itemSrc', OrderId: 'ordActive' },
          { Id: 'itemRefused', OrderId: 'ordActive' },
          { Id: 'itemOfDraft', OrderId: 'ordDraft' },
        ],
      };
      const deps = makeDeps({
        query: sourceOf(products),
        remapper: new RecordIdRemapper(),
        queryTarget: async (soql) =>
          soql === 'SELECT ApiName, StatusCode FROM OrderStatus' ? orderStatuses : [],
        update,
        batchSize: 200,
      });
      const no = refused('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'One a line', []);
      vi.mocked(deps.insert)
        .mockResolvedValueOnce(written('801A', '801B'))
        .mockResolvedValueOnce([...written('802A'), no, no]);

      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('Order', 'OrderItem'),
        [itemEdge],
        [],
        countsOf(products),
      );

      // The draft lacks its product too, and was given no status.
      expect(result.statuses).toEqual({
        Order: {
          applied: 1,
          refusals: [],
          givenShort: { lacking: 'OrderItem', records: 1, named: [{ id: '801A', lacks: 1 }] },
        },
      });
    });

    describe('whose products the run read for a part', () => {
      const update = async (_name: string, records: Record<string, unknown>[]) =>
        written(...records.map((r) => String(r['Id'])));
      const products = {
        ...rows,
        OrderItem: [
          { Id: 'item1', OrderId: 'ordActive' },
          { Id: 'item2', OrderId: 'ordActive' },
          { Id: 'item3', OrderId: 'ordDraft' },
        ],
      };

      /** The first product copied of the three the source holds, as the plan said. */
      async function partOf(querySource: SoqlQuery, cut: 'cutShort' | 'byId' | 'whole') {
        const waves = wavesOf('Order', 'OrderItem');
        const plan: ExecutionPlan =
          cut === 'cutShort'
            ? {
                ...waves,
                scope: {
                  maxDepth: 1,
                  maxObjects: 10,
                  selected: ['Order', 'OrderItem'] as ApiName[],
                  parents: [],
                  leftEmpty: [],
                  standardNeeded: [],
                  cutShort: [{ objectApiName: 'OrderItem' as ApiName, copied: 1, total: 3 }],
                },
              }
            : waves;
        const deps = makeDeps({
          query: sourceOf(products),
          queryByIds: async (_name, ids) => products.OrderItem.filter(({ Id }) => ids.includes(Id)),
          remapper: new RecordIdRemapper(),
          querySource,
          queryTarget: async (soql) =>
            soql === 'SELECT ApiName, StatusCode FROM OrderStatus' ? orderStatuses : [],
          update,
          batchSize: 200,
        });
        vi.mocked(deps.insert)
          .mockResolvedValueOnce(written('801A', '801B'))
          .mockResolvedValueOnce(written('802A'));
        return new AutopilotExecutor(deps).execute(
          plan,
          [itemEdge],
          [],
          new Map([
            ['Order', 2],
            ['OrderItem', cut === 'whole' ? 3 : 1],
          ]),
          undefined,
          cut === 'byId' ? new Map([['OrderItem', ['item1']]]) : undefined,
        );
      }
      const held: SoqlQuery = async (soql) =>
        soql.includes('GROUP BY OrderId') ? [{ OrderId: 'ordActive', held: 2 }] : [];

      it.each(['cutShort', 'byId'] as const)(
        'names it short of a product it never read (%s)',
        async (cut) => {
          const result = await partOf(held, cut);

          expect(result.statuses).toEqual({
            Order: {
              applied: 1,
              refusals: [],
              givenShort: { lacking: 'OrderItem', records: 1, named: [{ id: '801A', lacks: 1 }] },
            },
          });
        },
      );

      it('says that the source would not count them, rather than nothing', async () => {
        const result = await partOf(async (soql) => {
          if (soql.includes('GROUP BY OrderId')) throw new Error('QUERY_TIMEOUT');
          return [];
        }, 'cutShort');

        expect(result.statuses?.['Order']?.givenShort).toEqual({
          lacking: 'OrderItem',
          records: 0,
          named: [],
          notCounted: 1,
        });
      });

      it('asks the source nothing more when the run read them all', async () => {
        const querySource = vi.fn(held);

        await partOf(querySource, 'whole');

        expect(querySource).not.toHaveBeenCalledWith(expect.stringContaining('GROUP BY OrderId'));
      });
    });

    it('says why a status was not applied, and leaves the order a draft', async () => {
      const update = vi.fn<NonNullable<AutopilotExecutorDeps['update']>>(async () => [
        refused('FIELD_INTEGRITY_EXCEPTION', 'Commande sans produit', ['Status']),
      ]);

      const { result } = await orderRun(update);

      expect(result.statuses?.['Order']).toEqual({
        applied: 0,
        refusals: [
          {
            statusCode: 'FIELD_INTEGRITY_EXCEPTION',
            fields: ['Status'],
            count: 1,
            message: 'Commande sans produit',
          },
        ],
        leftDraft: 1,
      });
    });

    it('counts once an order whose status the target refused for two reasons', async () => {
      // Each reason counts the record: summed, one order read as two drafts,
      // more than the run wrote of them.
      const update = vi.fn<NonNullable<AutopilotExecutorDeps['update']>>(async () => [
        {
          id: '',
          success: false,
          errors: ['two'],
          errorDetails: [
            {
              statusCode: 'FIELD_INTEGRITY_EXCEPTION',
              message: 'Commande sans produit',
              fields: ['Status'],
            },
            { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Bon requis', fields: [] },
          ],
        },
      ]);

      const { result } = await orderRun(update);

      expect(result.statuses?.['Order']?.refusals).toHaveLength(2);
      expect(result.statuses?.['Order']?.leftDraft).toBe(1);
    });

    it('sends again a status the target refused for a record it could not lock, and gives it back', async () => {
      // Sent once: the order stayed a draft, the lock's hint saying to run
      // again a run that has no removal.
      const queryTarget = vi.fn<SoqlQuery>(async (soql) =>
        soql === 'SELECT ApiName, StatusCode FROM OrderStatus' ? orderStatuses : [],
      );
      const update = vi
        .fn<NonNullable<AutopilotExecutorDeps['update']>>()
        .mockResolvedValueOnce([
          refused('UNABLE_TO_LOCK_ROW', 'unable to obtain exclusive access to this record'),
        ])
        .mockImplementation(async (_name, records) =>
          written(...records.map((r) => String(r['Id']))),
        );
      const deps = makeDeps({
        query: sourceOf(rows),
        insert: insertAs({ Order: '801', OrderItem: '802' }),
        remapper: new RecordIdRemapper(),
        queryTarget,
        update,
        batchSize: 200,
        wait: async () => {},
      });

      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('Order', 'OrderItem'),
        [itemEdge],
        [],
        countsOf(rows),
      );

      expect(update).toHaveBeenCalledTimes(2);
      expect(update.mock.calls[1]).toEqual(['Order', [{ Id: '8010', Status: 'ST004' }]]);
      expect(result.statuses).toEqual({ Order: { applied: 1, refusals: [] } });
    });

    it('gives no status back while the run is paused, and gives it back on resume', async () => {
      // Paused as the last wave went in: the orders were activated all the
      // same, the target's automation on them run, the run listed paused.
      const queryTarget = vi.fn<SoqlQuery>(async (soql) =>
        soql === 'SELECT ApiName, StatusCode FROM OrderStatus' ? orderStatuses : [],
      );
      const update = vi.fn<NonNullable<AutopilotExecutorDeps['update']>>(async (_name, records) =>
        written(...records.map((r) => String(r['Id']))),
      );
      const deps = makeDeps({
        query: sourceOf(rows),
        remapper: new RecordIdRemapper(),
        queryTarget,
        update,
        batchSize: 200,
      });
      const executor = new AutopilotExecutor(deps);
      const insert = insertAs({ Order: '801', OrderItem: '802' });
      deps.insert = vi.fn<InsertFn>(async (objectApiName, records) => {
        if (objectApiName === 'OrderItem') executor.pause();
        return insert(objectApiName, records);
      });

      const run = executor.execute(wavesOf('Order', 'OrderItem'), [itemEdge], [], countsOf(rows));
      await vi.waitFor(() =>
        expect(vi.mocked(deps.insert).mock.calls.map(([name]) => name)).toContain('OrderItem'),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(update).not.toHaveBeenCalled();
      executor.resume();
      const result = await run;
      expect(update).toHaveBeenCalledWith('Order', [{ Id: '8010', Status: 'ST004' }]);
      expect(result.statuses).toEqual({ Order: { applied: 1, refusals: [] } });
    });

    it('sends the status as it is when the run could not write it back afterwards', async () => {
      const { deps, result } = await orderRun(undefined);

      expect(vi.mocked(deps.insert).mock.calls[0][1].map((r) => r['Status'])).toEqual([
        'ST004',
        'ST001',
      ]);
      expect(result.statuses).toBeUndefined();
    });

    it('starts a contract past Draft as a draft too, from the target categories', async () => {
      const queryTarget = vi.fn<SoqlQuery>(async (soql) =>
        soql === 'SELECT ApiName, StatusCode FROM ContractStatus'
          ? [
              { ApiName: 'Draft', StatusCode: 'Draft' },
              { ApiName: 'Activated', StatusCode: 'Activated' },
            ]
          : [],
      );
      const contracts = { Contract: [{ Id: 'ctrSrc', Status: 'Activated' }] };
      const update = vi.fn<NonNullable<AutopilotExecutorDeps['update']>>(async (_name, records) =>
        written(...records.map((r) => String(r['Id']))),
      );
      const deps = makeDeps({ query: sourceOf(contracts), queryTarget, update, batchSize: 200 });
      vi.mocked(deps.insert).mockResolvedValueOnce(written('800A'));

      await new AutopilotExecutor(deps).execute(wavesOf('Contract'), [], [], countsOf(contracts));

      expect(vi.mocked(deps.insert).mock.calls[0][1][0]['Status']).toBe('Draft');
      expect(update).toHaveBeenCalledWith('Contract', [{ Id: '800A', Status: 'Activated' }]);
    });
  });
});

/** An insert that writes every record, under the target id prefix given per object. */
function insertAs(prefixes: Record<string, string>): InsertFn {
  return vi.fn(async (objectApiName: string, records: Record<string, unknown>[]) =>
    written(...records.map((_, i) => `${prefixes[objectApiName] ?? 'X'}${i}`)),
  );
}

/** An update that takes every record. */
function updateAll(): UpdateFn {
  return vi.fn(async (_objectApiName: string, records: Record<string, unknown>[]) =>
    written(...records.map((record) => String(record['Id']))),
  );
}

/** A lookup of the target, settable on create and on update unless told otherwise. */
function lookup(name: string, referenceTo: string[], flags: Partial<DescribedLookup> = {}) {
  return { name, referenceTo, createable: true, updateable: true, ...flags };
}

describe('AutopilotExecutor — an object past the 2 000 rows an OFFSET reaches', () => {
  /** 2 500 contacts, their ids in the order the org sorts them. */
  const table = Array.from({ length: 2_500 }, (_, i) => ({
    Id: `003A${String(i).padStart(11, '0')}`,
    LastName: `Contact ${i}`,
  }));

  /**
   * The org: a page of the table in id order, after the id it is given. Given
   * an offset instead, as the run used to page, it refuses one past 2 000.
   */
  function org(statements: string[]): QueryFn {
    return vi.fn(async (objectApiName: string, after: string | undefined, limit: number) => {
      const offset: unknown = after;
      if (typeof offset === 'number') {
        if (offset > 2_000) {
          throw new Error('NUMBER_OUTSIDE_VALID_RANGE: Maximum SOQL offset allowed is 2000');
        }
        return table.slice(offset, offset + limit).map((row) => ({ ...row }));
      }
      statements.push(pageSoql(objectApiName, after, limit));
      return table
        .filter((row) => after === undefined || row.Id > after)
        .slice(0, limit)
        .map((row) => ({ ...row }));
    });
  }

  it('reads and writes every record, each page after the last id read, never by OFFSET', async () => {
    // Paged by OFFSET, an object of some 2 200 records failed partway.
    const statements: string[] = [];
    let n = 0;
    const insert = vi.fn(async (_object: string, records: Record<string, unknown>[]) =>
      written(...records.map(() => `003T${String(n++).padStart(11, '0')}`)),
    );
    const deps = makeDeps({ query: org(statements), insert, batchSize: 200 });

    const result = await new AutopilotExecutor(deps).execute(
      makePlan([{ order: 0, objects: ['Contact'], dependsOn: [] }], 2_500),
      [],
      [],
      new Map([['Contact', 2_500]]),
    );

    expect(result.failedObjects).toEqual([]);
    expect(result.totalSuccess).toBe(2_500);
    const sent = insert.mock.calls.flatMap(([, records]) => records.map((r) => r['LastName']));
    expect(new Set(sent).size).toBe(2_500);
    expect(statements).toHaveLength(13);
    expect(statements.some((soql) => /OFFSET/i.test(soql))).toBe(false);
    expect(statements[0]).toBe('SELECT FIELDS(ALL) FROM Contact ORDER BY Id LIMIT 200');
    // The last page asks for the 100 left, not a page's worth.
    expect(statements[12]).toBe(
      `SELECT FIELDS(ALL) FROM Contact WHERE Id > '${table[2_399].Id}' ORDER BY Id LIMIT 100`,
    );
  });

  it('writes no row twice when a page ends on a row without an id', async () => {
    const query = vi.fn<QueryFn>().mockResolvedValue([{ LastName: 'No id' }]);
    const insert = vi.fn(async (_object: string, records: Record<string, unknown>[]) =>
      written(...records.map((_, i) => `003T0000000000${i}`)),
    );
    const deps = makeDeps({ query, insert });

    await new AutopilotExecutor(deps).execute(
      makePlan([{ order: 0, objects: ['Contact'], dependsOn: [] }], 5),
      [],
      [],
      new Map([['Contact', 5]]),
    );

    expect(query).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledTimes(1);
  });
});

describe('AutopilotExecutor — the records an object is held to', () => {
  /** 1 000 leads, their ids in the order the org sorts them. */
  const LEADS = Array.from({ length: 1_000 }, (_, i) => ({
    Id: `00QA${String(i).padStart(11, '0')}`,
    LastName: `Lead ${i}`,
  }));

  /** Run a copy of Lead held to `cap` records, as the scan counts a capped object. */
  async function copyHeldTo(cap: number) {
    const object = 'Lead';
    const query = sourceOf({ [object]: LEADS });
    let n = 0;
    const insert = vi.fn(async (_object: string, records: Record<string, unknown>[]) =>
      written(...records.map(() => `00QT${String(n++).padStart(11, '0')}`)),
    );
    const result = await new AutopilotExecutor(makeDeps({ query, insert, batchSize: 200 })).execute(
      makePlan([{ order: 0, objects: [object], dependsOn: [] }], cap),
      [],
      [],
      new Map([[object, cap]]),
    );
    const sent = insert.mock.calls.flatMap(([, records]) => records);
    return { result, sent, query };
  }

  it.each([1, 201, 450])(
    'writes no more than the %i records the gate counted, the first by Id, of 1 000 in the source',
    async (cap) => {
      const { result, sent, query } = await copyHeldTo(cap);

      // A cap that is no multiple of the page wrote the whole last page: 200
      // leads went to the target for a run held to 1.
      expect(sent).toHaveLength(cap);
      expect(result.totalSuccess).toBe(cap);
      expect(result.objectOutcomes?.['Lead']).toMatchObject({ written: cap });
      expect(sent.map((row) => row['LastName'])).toEqual(
        LEADS.slice(0, cap).map((row) => row.LastName),
      );
      // Each page asks for no more than what is left to write.
      const limits = vi.mocked(query).mock.calls.map(([, , limit]) => limit);
      expect(limits.reduce((sum, limit) => sum + limit, 0)).toBe(cap);
    },
  );

  it('reads by id no more parents than the run is held to', async () => {
    const queryByIds = vi.fn(async (_objectApiName: string, ids: readonly string[]) =>
      ids.map((Id) => ({ Id, Name: Id })),
    );
    const insert = vi.fn<InsertFn>(async (_name, records) =>
      written(...records.map((_, i) => `new-${i}`)),
    );
    const ids = Array.from({ length: 10 }, (_, i) => `pc${i}`);
    const result = await new AutopilotExecutor(
      makeDeps({ query: vi.fn<QueryFn>().mockResolvedValue([]), queryByIds, insert, batchSize: 4 }),
    ).execute(
      makePlan([{ order: 0, objects: ['PostalCode__c'], dependsOn: [] }]),
      [],
      [],
      new Map([['PostalCode__c', 3]]),
      undefined,
      new Map([['PostalCode__c', ids]]),
    );

    expect(queryByIds.mock.calls.map(([, asked]) => asked)).toEqual([['pc0', 'pc1', 'pc2']]);
    expect(result.objectOutcomes?.['PostalCode__c']).toMatchObject({ written: 3 });
  });
});

describe('pageSoql', () => {
  it('reads a page of the table in id order, after the id given', () => {
    expect(pageSoql('Contact', undefined, 200)).toBe(
      'SELECT FIELDS(ALL) FROM Contact ORDER BY Id LIMIT 200',
    );
    expect(pageSoql('Trap_Item__c', 'a0B000000000001AAA', 200)).toBe(
      "SELECT FIELDS(ALL) FROM Trap_Item__c WHERE Id > 'a0B000000000001AAA' ORDER BY Id LIMIT 200",
    );
  });

  it('refuses what is no record id, or no object name, before it goes into a query', () => {
    expect(() => pageSoql('Contact', "x' OR Name != '", 200)).toThrow('Not a record id');
    expect(() => pageSoql('Contact; DELETE', undefined, 200)).toThrow();
  });
});

describe('AutopilotExecutor — objects of one wave that point at each other', () => {
  /** A source that answers late for one object, so a racing write would overtake it. */
  function slowFor(slow: string, rows: Record<string, Record<string, unknown>[]>): QueryFn {
    const read = sourceOf(rows);
    return vi.fn(async (objectApiName: string, afterId: string | undefined, limit: number) => {
      if (objectApiName === slow) await new Promise((resolve) => setTimeout(resolve, 5));
      return read(objectApiName, afterId, limit);
    });
  }

  it('writes the parent of a cycle first, so its children keep their link', async () => {
    // An account points at its key contact, the contact at its account: they
    // share a wave. Written all at once, a real run left 18 contacts out of
    // 18 without their account.
    const rows = {
      Account: [{ Id: 'accSrc', Name: 'Acme', KeyContact__c: 'conSrc' }],
      Contact: [{ Id: 'conSrc', LastName: 'Doe', AccountId: 'accSrc' }],
    };
    const insert = insertAs({ Account: '001T', Contact: '003T' });
    const update = updateAll();
    const deps = makeDeps({
      query: slowFor('Account', rows),
      insert,
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      makePlan([{ order: 0, objects: ['Contact', 'Account'], dependsOn: [] }]),
      [
        makeEdge({ from: 'Account' as ApiName, to: 'Contact' as ApiName }),
        makeEdge({
          from: 'Contact' as ApiName,
          to: 'Account' as ApiName,
          fieldApiName: 'KeyContact__c',
        }),
      ],
      [],
      countsOf(rows),
    );

    const calls = vi.mocked(insert).mock.calls;
    expect(calls.map((call) => call[0])).toEqual(['Account', 'Contact']);
    expect(calls[1][1][0]['AccountId']).toBe('001T0');
    // The account went in without the contact written after it, and was given
    // it once both were in.
    expect(calls[0][1][0]['KeyContact__c']).toBeNull();
    expect(update).toHaveBeenCalledWith('Account', [{ Id: '001T0', KeyContact__c: '003T0' }]);
    expect(result.lookups).toEqual({ Account: { filled: 1, refusals: [] } });
  });

  it('writes first what a required lookup points at, whatever the names', async () => {
    const rows = {
      Alpha__c: [{ Id: 'alphaSrc', Zulu__c: 'zuluSrc' }],
      Zulu__c: [{ Id: 'zuluSrc', Alpha__c: 'alphaSrc' }],
    };
    const insert = insertAs({ Alpha__c: 'a0AT', Zulu__c: 'a0ZT' });
    const deps = makeDeps({
      query: sourceOf(rows),
      insert,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    await new AutopilotExecutor(deps).execute(
      makePlan([{ order: 0, objects: ['Alpha__c', 'Zulu__c'], dependsOn: [] }]),
      [
        makeEdge({
          from: 'Zulu__c' as ApiName,
          to: 'Alpha__c' as ApiName,
          fieldApiName: 'Zulu__c',
          required: true,
        }),
        makeEdge({
          from: 'Alpha__c' as ApiName,
          to: 'Zulu__c' as ApiName,
          fieldApiName: 'Alpha__c',
        }),
      ],
      [],
      countsOf(rows),
    );

    const calls = vi.mocked(insert).mock.calls;
    expect(calls.map((call) => call[0])).toEqual(['Zulu__c', 'Alpha__c']);
    expect(calls[1][1][0]['Zulu__c']).toBe('a0ZT0');
  });

  it('writes first what a lookup an update cannot set points at', async () => {
    // A quote takes its opportunity on create and never on update: written
    // before its opportunity, it would have kept none.
    const rows = {
      Agreement__c: [{ Id: 'agrSrc', Opportunity__c: 'oppSrc' }],
      Opportunity: [{ Id: 'oppSrc', Agreement__c: 'agrSrc' }],
    };
    const insert = insertAs({ Agreement__c: 'a0GT', Opportunity: '006T' });
    const deps = makeDeps({
      query: sourceOf(rows),
      insert,
      remapper: new RecordIdRemapper(),
      describeLookups: async (name) =>
        name === 'Agreement__c'
          ? [lookup('Opportunity__c', ['Opportunity'], { updateable: false })]
          : [lookup('Agreement__c', ['Agreement__c'])],
      batchSize: 200,
    });

    await new AutopilotExecutor(deps).execute(
      makePlan([{ order: 0, objects: ['Agreement__c', 'Opportunity'], dependsOn: [] }]),
      [
        makeEdge({
          from: 'Opportunity' as ApiName,
          to: 'Agreement__c' as ApiName,
          fieldApiName: 'Opportunity__c',
        }),
        makeEdge({
          from: 'Agreement__c' as ApiName,
          to: 'Opportunity' as ApiName,
          fieldApiName: 'Agreement__c',
        }),
      ],
      [],
      countsOf(rows),
    );

    const calls = vi.mocked(insert).mock.calls;
    expect(calls.map((call) => call[0])).toEqual(['Opportunity', 'Agreement__c']);
    expect(calls[1][1][0]['Opportunity__c']).toBe('006T0');
  });

  it('still writes side by side the objects of a wave that do not point at each other', async () => {
    const rows = { Account: [{ Id: 'a1' }], Lead: [{ Id: 'l1' }] };
    const read = sourceOf(rows);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const query = vi.fn(
      async (objectApiName: string, afterId: string | undefined, limit: number) => {
        if (objectApiName === 'Account') await held;
        return read(objectApiName, afterId, limit);
      },
    );
    const deps = makeDeps({ query, insert: insertAs({ Account: '001T', Lead: '00QT' }) });

    const run = new AutopilotExecutor(deps).execute(
      makePlan([{ order: 0, objects: ['Account', 'Lead'], dependsOn: [] }]),
      [],
      [],
      countsOf(rows),
    );

    // One lead to copy: one asked for.
    await vi.waitFor(() => expect(query).toHaveBeenCalledWith('Lead', undefined, 1));
    release();
    expect((await run).completedObjects.sort()).toEqual(['Account', 'Lead']);
  });
});

describe('AutopilotExecutor — the second pass', () => {
  const parentEdge = makeEdge({
    from: 'Account' as ApiName,
    to: 'Account' as ApiName,
    fieldApiName: 'ParentId',
    relationshipType: 'hierarchical',
  });
  /** A child account read before its parent. */
  const rows = {
    Account: [
      { Id: 'child', Name: 'Child', ParentId: 'parent' },
      { Id: 'parent', Name: 'Parent', ParentId: null },
    ],
  };

  it('fills a lookup at a record written after it, at the end of its wave', async () => {
    const insert = vi.fn<InsertFn>(async (_name, records) =>
      written(...records.map((record) => `001T_${String(record['Id'])}`)),
    );
    const updateEvery = updateAll();
    // Read by the connection when the network breaks the call: `fillingIn`.
    const filledIn: boolean[] = [];
    const update = vi.fn<UpdateFn>((name, records) => {
      filledIn.push(...records.map((record) => fillsIn(String(record['Id']))));
      return updateEvery(name, records);
    });
    const deps = makeDeps({
      query: sourceOf(rows),
      insert,
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    await new AutopilotExecutor(deps).execute(wavesOf('Account'), [parentEdge], [], countsOf(rows));

    expect(vi.mocked(insert).mock.calls[0][1][0]['ParentId']).toBeNull();
    expect(filledIn).toEqual([true]);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('Account', [{ Id: '001T_child', ParentId: '001T_parent' }]);
  });

  it('says why a lookup could not be filled', async () => {
    const update = vi.fn<UpdateFn>(async () => [
      refused('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'Le parent doit être actif', ['ParentId']),
    ]);
    const deps = makeDeps({
      query: sourceOf(rows),
      insert: insertAs({ Account: '001T' }),
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [parentEdge],
      [],
      countsOf(rows),
    );

    expect(result.lookups).toEqual({
      Account: {
        filled: 0,
        refusals: [
          {
            statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            fields: ['ParentId'],
            count: 1,
            message: 'Le parent doit être actif',
          },
        ],
        leftEmpty: 1,
      },
    });
  });

  it('names the lookup a refused update left, when the target names no field', async () => {
    // What an org answers an update of a lookup at a record the running user
    // may not see: a code and no field. The line said why, and not what.
    const update = vi.fn<UpdateFn>(async () => [
      refused(
        'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY',
        'insufficient access rights on cross-reference id',
      ),
    ]);
    const deps = makeDeps({
      query: sourceOf(rows),
      insert: insertAs({ Account: '001T' }),
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [parentEdge],
      [],
      countsOf(rows),
    );

    expect(result.lookups?.['Account']).toEqual({
      filled: 0,
      refusals: [
        {
          statusCode: 'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY',
          fields: ['ParentId'],
          count: 1,
          message: 'insufficient access rights on cross-reference id',
        },
      ],
      leftEmpty: 1,
    });
    expect(result.totalSuccess).toBe(2);
    expect(result.totalFailure).toBe(0);
  });

  it('names every lookup a refused update left, whichever field the target named', async () => {
    // One update per record: refused on one field, it fills neither.
    const two = {
      Account: [
        { Id: 'child', Name: 'Child', ParentId: 'parent', Partner__c: 'parent' },
        { Id: 'parent', Name: 'Parent', ParentId: null, Partner__c: null },
      ],
    };
    const update = vi.fn<UpdateFn>(async () => [
      refused('FIELD_INTEGRITY_EXCEPTION', 'Parent Account: id value of incorrect type', [
        'ParentId',
      ]),
    ]);
    const deps = makeDeps({
      query: sourceOf(two),
      insert: insertAs({ Account: '001T' }),
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [
        parentEdge,
        makeEdge({
          from: 'Account' as ApiName,
          to: 'Account' as ApiName,
          fieldApiName: 'Partner__c',
          relationshipType: 'hierarchical',
        }),
      ],
      [],
      countsOf(two),
    );

    expect(update).toHaveBeenCalledTimes(1);
    expect(result.lookups?.['Account']?.refusals).toEqual([
      expect.objectContaining({ fields: ['ParentId', 'Partner__c'], count: 1 }),
    ]);
    expect(result.lookups?.['Account']?.leftEmpty).toBe(1);
  });

  it('counts once a record the target refused for two reasons', async () => {
    const twoReasons: SaveOutcome = {
      id: '',
      success: false,
      errors: ['two'],
      errorDetails: [
        { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Parent inactif', fields: [] },
        {
          statusCode: 'INVALID_CROSS_REFERENCE_KEY',
          message: 'invalid cross reference',
          fields: [],
        },
      ],
    };
    const deps = makeDeps({
      query: sourceOf(rows),
      insert: insertAs({ Account: '001T' }),
      update: vi.fn<UpdateFn>(async () => [twoReasons]),
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [parentEdge],
      [],
      countsOf(rows),
    );

    expect(result.lookups?.['Account']?.refusals).toHaveLength(2);
    expect(result.lookups?.['Account']?.leftEmpty).toBe(1);
  });

  it('names the lookups of a batch whose update threw, every record of it refused', async () => {
    const update = vi.fn<UpdateFn>(async () => {
      throw new Error('UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record');
    });
    const deps = makeDeps({
      query: sourceOf(rows),
      insert: insertAs({ Account: '001T' }),
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [parentEdge],
      [],
      countsOf(rows),
    );

    expect(result.lookups?.['Account']).toMatchObject({
      filled: 0,
      refusals: [expect.objectContaining({ fields: ['ParentId'], count: 1 })],
      leftEmpty: 1,
    });
    // A call that threw is not a record's refusal, whatever it said: sent
    // again, it could write a second time what the first call wrote.
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('sends again a lookup update the target refused for a record it could not lock, and fills it', async () => {
    // Sent once: the child stood without its parent, said "left empty",
    // where the insert of the same record would have gone again.
    const update = vi
      .fn<UpdateFn>()
      .mockResolvedValueOnce([
        refused('UNABLE_TO_LOCK_ROW', 'unable to obtain exclusive access to this record'),
      ])
      .mockImplementation(async (_name, records) =>
        written(...records.map((record) => String(record['Id']))),
      );
    const waits: number[] = [];
    const deps = makeDeps({
      query: sourceOf(rows),
      insert: insertAs({ Account: '001T' }),
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
      wait: async (ms) => {
        waits.push(ms);
      },
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [parentEdge],
      [],
      countsOf(rows),
    );

    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1]).toEqual(['Account', [{ Id: '001T0', ParentId: '001T1' }]]);
    expect(waits).toHaveLength(1);
    expect(result.lookups).toEqual({ Account: { filled: 1, refusals: [] } });
  });

  it('says how many times it went a lookup update the lock still held after its third send', async () => {
    const update = vi.fn<UpdateFn>(async () => [
      refused('UNABLE_TO_LOCK_ROW', 'unable to obtain exclusive access to this record'),
    ]);
    const deps = makeDeps({
      query: sourceOf(rows),
      insert: insertAs({ Account: '001T' }),
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
      wait: async () => {},
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [parentEdge],
      [],
      countsOf(rows),
    );

    expect(update).toHaveBeenCalledTimes(4);
    expect(result.lookups?.['Account']).toMatchObject({
      filled: 0,
      refusals: [
        expect.objectContaining({
          statusCode: 'UNABLE_TO_LOCK_ROW',
          fields: ['ParentId'],
          count: 1,
        }),
      ],
      leftEmpty: 1,
    });
    expect(result.lookups?.['Account']?.refusals[0].message).toContain(
      'sent again 3 times, waiting longer each time: the target still could not lock a record ' +
        'the write needed',
    );
  });

  it('keeps what a wave’s second pass refused when a stop comes before the next wave', async () => {
    // The run returned from the stop without them: the refusal was said
    // nowhere, on a run that had met the target's answer.
    const controller = new AbortController();
    const update = vi.fn<UpdateFn>(async () => {
      controller.abort();
      return [refused('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'Le parent doit être actif')];
    });
    const later = { ...rows, Contact: [{ Id: 'con', LastName: 'Doe' }] };
    const deps = makeDeps({
      query: sourceOf(later),
      insert: insertAs({ Account: '001T', Contact: '003T' }),
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account', 'Contact'),
      [parentEdge],
      [],
      countsOf(later),
      controller.signal,
    );

    expect(result.stopped).toBe(true);
    expect(result.lookups?.['Account']).toMatchObject({
      filled: 0,
      refusals: [expect.objectContaining({ fields: ['ParentId'], count: 1 })],
      leftEmpty: 1,
    });
  });

  it('sends no update of the second pass while the run is paused, and sends it on resume', async () => {
    // Paused as the wave's last batch went in: the pass sent every update
    // all the same, the run listed paused the while.
    const update = updateAll();
    const deps = makeDeps({
      query: sourceOf(rows),
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });
    const executor = new AutopilotExecutor(deps);
    const insert = insertAs({ Account: '001T' });
    deps.insert = vi.fn<InsertFn>(async (objectApiName, records) => {
      executor.pause();
      return insert(objectApiName, records);
    });

    const run = executor.execute(wavesOf('Account'), [parentEdge], [], countsOf(rows));
    await vi.waitFor(() => expect(deps.insert).toHaveBeenCalled());
    // Whatever the run does next without waiting is done by the next tick.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(update).not.toHaveBeenCalled();
    executor.resume();
    const result = await run;
    expect(update).toHaveBeenCalledWith('Account', [{ Id: '001T0', ParentId: '001T1' }]);
    expect(result.lookups?.['Account']).toMatchObject({ filled: 1, refusals: [] });
  });

  it('sends none of the second pass when stopped while paused before it, and says what it left', async () => {
    const controller = new AbortController();
    const update = updateAll();
    const deps = makeDeps({
      query: sourceOf(rows),
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });
    const executor = new AutopilotExecutor(deps);
    const insert = insertAs({ Account: '001T' });
    deps.insert = vi.fn<InsertFn>(async (objectApiName, records) => {
      executor.pause();
      return insert(objectApiName, records);
    });

    const run = executor.execute(
      wavesOf('Account'),
      [parentEdge],
      [],
      countsOf(rows),
      controller.signal,
    );
    await vi.waitFor(() => expect(deps.insert).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    const result = await run;

    expect(update).not.toHaveBeenCalled();
    expect(result.stopped).toBe(true);
    expect(result.objectOutcomes?.['Account']).toMatchObject({ written: 2, lookupsLeftEmpty: 1 });
  });

  it('says a lookup left empty at a record the target refused when a stop comes in a later wave', async () => {
    // The stop's count kept only the lookups it had left empty: this one,
    // whose record the target had refused a wave before, went nowhere — not
    // in the lookups, not in what the stop left — while the same run without
    // the stop said it under PARENT_REFUSED.
    const controller = new AbortController();
    const later = { ...rows, Contact: [{ Id: 'con', LastName: 'Doe' }] };
    const update = updateAll();
    const deps = makeDeps({
      query: sourceOf(later),
      insert: vi.fn<InsertFn>(async (objectApiName) => {
        if (objectApiName === 'Contact') {
          controller.abort();
          return written('003T_con');
        }
        return [
          ...written('001T_child'),
          refused('REQUIRED_FIELD_MISSING', 'Champ obligatoire manquant', ['Industry']),
        ];
      }),
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account', 'Contact'),
      [parentEdge],
      [],
      countsOf(later),
      controller.signal,
    );

    expect(result.stopped).toBe(true);
    expect(update).not.toHaveBeenCalled();
    expect(result.lookups?.['Account']).toEqual({
      filled: 0,
      refusals: [
        {
          statusCode: 'PARENT_REFUSED',
          fields: ['ParentId'],
          count: 1,
          message:
            'the Account record its ParentId names was refused in this run, and this ' +
            'record, written before it, keeps its ParentId empty.',
        },
      ],
      leftEmpty: 1,
    });
    expect(result.objectOutcomes?.['Account']).not.toHaveProperty('lookupsLeftEmpty');
  });

  it('never writes to a record the target already held', async () => {
    const ACCOUNT_15 = '001Fk00000AbCdE';
    const update = updateAll();
    const deps = makeDeps({
      query: sourceOf(rows),
      insert: vi.fn<InsertFn>(async () => [
        refused(
          'DUPLICATE_VALUE',
          `duplicate value found: ExternalKey__c duplicates value on record with id: ${ACCOUNT_15}`,
        ),
        ...written('001T_parent'),
      ]),
      update,
      remapper: new RecordIdRemapper(),
      describeKeyPrefix: async () => '001',
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [parentEdge],
      [],
      countsOf(rows),
    );

    expect(result.objectOutcomes?.['Account']).toMatchObject({ written: 1, linked: 1 });
    expect(update).not.toHaveBeenCalled();
  });

  it('fills only what an update can set', async () => {
    const update = updateAll();
    const deps = makeDeps({
      query: sourceOf(rows),
      insert: insertAs({ Account: '001T' }),
      update,
      remapper: new RecordIdRemapper(),
      describeLookups: async () => [lookup('ParentId', ['Account'], { updateable: false })],
      batchSize: 200,
    });

    await new AutopilotExecutor(deps).execute(wavesOf('Account'), [parentEdge], [], countsOf(rows));

    expect(update).not.toHaveBeenCalled();
  });

  it('says a lookup left empty when the record it points at was refused after it went in', async () => {
    // Dropped unsaid: the child stood without its parent, counted written.
    const update = updateAll();
    const deps = makeDeps({
      query: sourceOf(rows),
      insert: vi.fn<InsertFn>(async () => [
        ...written('001T_child'),
        refused('REQUIRED_FIELD_MISSING', 'Champ obligatoire manquant', ['Industry']),
      ]),
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [parentEdge],
      [],
      countsOf(rows),
    );

    expect(update).not.toHaveBeenCalled();
    expect(result.lookups).toEqual({
      Account: {
        filled: 0,
        refusals: [
          {
            statusCode: 'PARENT_REFUSED',
            fields: ['ParentId'],
            count: 1,
            message:
              'the Account record its ParentId names was refused in this run, and this ' +
              'record, written before it, keeps its ParentId empty.',
          },
        ],
        leftEmpty: 1,
      },
    });
  });

  it('says a lookup left empty when the write of its object threw after the record went in', async () => {
    const insert = vi
      .fn<InsertFn>()
      .mockResolvedValueOnce(written('001T_child'))
      .mockRejectedValueOnce(new Error('UNABLE_TO_LOCK_ROW'));
    const deps = makeDeps({
      query: sourceOf(rows),
      insert,
      update: updateAll(),
      remapper: new RecordIdRemapper(),
      batchSize: 1,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [parentEdge],
      [],
      countsOf(rows),
    );

    expect(result.lookups?.['Account']?.refusals).toEqual([
      {
        statusCode: 'PARENT_NOT_WRITTEN',
        fields: ['ParentId'],
        count: 1,
        message:
          "the Account record its ParentId names was not written: the run's write of " +
          'Account failed, and this record, written before it, keeps its ParentId empty.',
      },
    ]);
  });

  it('says a lookup at a record the run never read, which its whole table did not hold', async () => {
    const outside = {
      Account: [
        { Id: 'child', Name: 'Child', ParentId: 'elsewhere' },
        { Id: 'parent', Name: 'Parent', ParentId: null },
      ],
    };
    const update = updateAll();
    const deps = makeDeps({
      query: sourceOf(outside),
      insert: insertAs({ Account: '001T' }),
      update,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [parentEdge],
      [],
      countsOf(outside),
    );

    // Nothing to fill it with: no update, and said once the waves are written.
    expect(update).not.toHaveBeenCalled();
    expect(result.lookups).toEqual({
      Account: {
        filled: 0,
        refusals: [
          {
            statusCode: 'PARENT_OUTSIDE_RUN',
            fields: ['ParentId'],
            count: 1,
            message:
              'the Account record its ParentId names is not among the Account records this run ' +
              'read, and this record keeps its ParentId empty.',
          },
        ],
        leftEmpty: 1,
      },
    });
  });
});

describe('AutopilotExecutor — record types matched by name', () => {
  /** The same record type, as each org names it. */
  const SOURCE_SALES = '012SRC00000SaLeSAAA';
  const TARGET_SALES = '012TGT00000SaLeSAAA';
  const rows = { Product2: [{ Id: 'p1', Name: 'Widget', RecordTypeId: SOURCE_SALES }] };

  /** An org whose record type query answers the one type, under its own id. */
  function org(id: string) {
    return vi.fn<SoqlQuery>(async (soql) =>
      soql.startsWith(RECORD_TYPES_SOQL)
        ? [{ Id: id, Name: 'Sales', DeveloperName: 'SalesProduct', SobjectType: 'Product2' }]
        : [],
    );
  }

  it("sends the target's id for the record type of the same object and name", async () => {
    const querySource = org(SOURCE_SALES);
    const deps = makeDeps({
      query: sourceOf(rows),
      querySource,
      queryTarget: org(TARGET_SALES),
      insert: insertAs({ Product2: '01tT' }),
      batchSize: 200,
    });

    await new AutopilotExecutor(deps).execute(wavesOf('Product2'), [], [], countsOf(rows));

    expect(querySource).toHaveBeenCalledWith(
      `${RECORD_TYPES_SOQL} AND SobjectType IN ('Product2')`,
    );
    expect(vi.mocked(deps.insert).mock.calls[0][1][0]['RecordTypeId']).toBe(TARGET_SALES);
  });

  it('holds the object back when the type of that name is closed to the running user', async () => {
    const deps = makeDeps({
      query: sourceOf(rows),
      querySource: org(SOURCE_SALES),
      queryTarget: org(TARGET_SALES),
      describeCreateableFields: async () => new Set(['Name', 'RecordTypeId']),
      describeRecordTypes: async () => [
        {
          recordTypeId: TARGET_SALES,
          developerName: 'SalesProduct',
          name: 'Sales',
          available: false,
          active: true,
          master: false,
          defaultRecordTypeMapping: false,
        },
      ],
      // Counted in the source, so by the source's id.
      countRecordTypes: async () => new Map([[SOURCE_SALES, 1]]),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Product2'),
      [],
      [],
      countsOf(rows),
    );

    expect(deps.insert).not.toHaveBeenCalled();
    expect(result.failedObjects).toEqual(['Product2']);
    expect(result.nodeErrors?.['Product2']).toContain('record type SalesProduct (Sales)');
  });

  it('sends a record on the master record type without RecordTypeId, the types matched or not', async () => {
    // Sent `RecordTypeId: null`, as the org reads a record on the master
    // record type, or the master's id, a target whose user had a record type
    // of the object refused it: "Record Type ID: this ID value isn't valid
    // for the user". Without the field, it took it.
    const onMaster = {
      Product2: [
        { Id: 'p1', Name: 'Widget', RecordTypeId: null },
        { Id: 'p2', Name: 'Gadget', RecordTypeId: '012000000000000AAA' },
        { Id: 'p3', Name: 'Sales', RecordTypeId: SOURCE_SALES },
      ],
    };
    const matched = makeDeps({
      query: sourceOf(onMaster),
      querySource: org(SOURCE_SALES),
      queryTarget: org(TARGET_SALES),
      insert: insertAs({ Product2: '01tT' }),
      batchSize: 200,
    });
    // No way to read either org's record types: nothing is matched.
    const unmatched = makeDeps({
      query: sourceOf({ Product2: onMaster.Product2.slice(0, 2) }),
      insert: insertAs({ Product2: '01tT' }),
      batchSize: 200,
    });

    await new AutopilotExecutor(matched).execute(wavesOf('Product2'), [], [], countsOf(onMaster));
    await new AutopilotExecutor(unmatched).execute(
      wavesOf('Product2'),
      [],
      [],
      countsOf({ Product2: onMaster.Product2.slice(0, 2) }),
    );

    const sentMatched = vi.mocked(matched.insert).mock.calls[0][1];
    expect(sentMatched.map((record) => 'RecordTypeId' in record)).toEqual([false, false, true]);
    expect(sentMatched[2]['RecordTypeId']).toBe(TARGET_SALES);
    const sentUnmatched = vi.mocked(unmatched.insert).mock.calls[0][1];
    expect(sentUnmatched.map((record) => 'RecordTypeId' in record)).toEqual([false, false]);
  });

  it('keeps the id of a type the target does not have, and says so once', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const twice = { Product2: [...rows.Product2, { ...rows.Product2[0], Id: 'p2' }] };
    const deps = makeDeps({
      query: sourceOf(twice),
      querySource: org(SOURCE_SALES),
      queryTarget: vi.fn<SoqlQuery>(async () => []),
      insert: insertAs({ Product2: '01tT' }),
      batchSize: 1,
    });

    await new AutopilotExecutor(deps).execute(wavesOf('Product2'), [], [], countsOf(twice));

    expect(vi.mocked(deps.insert).mock.calls[0][1][0]['RecordTypeId']).toBe(SOURCE_SALES);
    const unmapped = warn.mock.calls.filter(([line]) => line.includes(SOURCE_SALES));
    expect(unmapped).toHaveLength(1);
    expect(unmapped[0][0]).toMatch(/^\[autopilot\] Product2:/);
    warn.mockRestore();
  });

  describe('a package’s record type of the DeveloperName of the org’s own', () => {
    /** An org whose record type query answers the type under that namespace, or as the org's own. */
    function namespaced(id: string, NamespacePrefix: string | null) {
      return vi.fn<SoqlQuery>(async (soql) =>
        soql.startsWith(RECORD_TYPES_SOQL)
          ? [
              {
                Id: id,
                Name: 'Sales',
                DeveloperName: 'SalesProduct',
                NamespacePrefix,
                SobjectType: 'Product2',
              },
            ]
          : [],
      );
    }

    it('keeps it from the org’s own in the target, and says why', async () => {
      const warn = vi.spyOn(logger, 'warn');
      const deps = makeDeps({
        query: sourceOf(rows),
        querySource: namespaced(SOURCE_SALES, 'ns'),
        queryTarget: namespaced(TARGET_SALES, null),
        insert: insertAs({ Product2: '01tT' }),
        batchSize: 200,
      });

      await new AutopilotExecutor(deps).execute(wavesOf('Product2'), [], [], countsOf(rows));

      expect(vi.mocked(deps.insert).mock.calls[0][1][0]['RecordTypeId']).toBe(SOURCE_SALES);
      expect(warn.mock.calls.map(([line]) => line)).toContain(
        '[autopilot] Product2: record type ns__SalesProduct, of package ns, is not mapped to ' +
          'SalesProduct in the target org: a record type is matched to one of the same ' +
          'namespace only. Its records keep the source Id unless the target gets ' +
          'ns__SalesProduct, or a decision maps it.',
      );
      warn.mockRestore();
    });

    it('names it with its namespace when it is closed to the running user', async () => {
      const deps = makeDeps({
        query: sourceOf(rows),
        querySource: namespaced(SOURCE_SALES, 'ns'),
        queryTarget: namespaced(TARGET_SALES, 'ns'),
        describeCreateableFields: async () => new Set(['Name', 'RecordTypeId']),
        // The describe names it by its DeveloperName alone.
        describeRecordTypes: async () => [
          {
            recordTypeId: TARGET_SALES,
            developerName: 'SalesProduct',
            name: 'Sales',
            available: false,
            active: true,
            master: false,
            defaultRecordTypeMapping: false,
          },
        ],
        countRecordTypes: async () => new Map([[SOURCE_SALES, 1]]),
        batchSize: 200,
      });

      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('Product2'),
        [],
        [],
        countsOf(rows),
      );

      expect(deps.insert).not.toHaveBeenCalled();
      expect(result.nodeErrors?.['Product2']).toContain('record type ns__SalesProduct (Sales)');
    });
  });
});

describe('AutopilotExecutor — lookups at objects the run does not copy', () => {
  const rows = {
    Account: [{ Id: 'accSrc', Name: 'Acme' }],
    Order: [
      {
        Id: 'o1',
        Name: 'First',
        OwnerId: '005SRC000000001AAA',
        AccountId: 'accSrc',
        CreatedById: '005SRC000000001AAA',
        RecordTypeId: '012SRC000000001AAA',
      },
      { Id: 'o2', Name: 'Second', OwnerId: '005SRC000000002AAA', AccountId: null },
    ],
  };
  const accountEdge = makeEdge({
    from: 'Account' as ApiName,
    to: 'Order' as ApiName,
    fieldApiName: 'AccountId',
  });

  /** The target's describe of an order: its owner a user or a queue, its account a copy. */
  const orderDescribe = {
    describeCreateableFields: async () => new Set(['Name', 'OwnerId', 'AccountId', 'RecordTypeId']),
    describeLookups: async (name: string) =>
      name === 'Order'
        ? [
            lookup('OwnerId', ['Group', 'User']),
            lookup('AccountId', ['Account']),
            lookup('CreatedById', ['User'], { createable: false, updateable: false }),
            lookup('RecordTypeId', ['RecordType']),
          ]
        : [],
  };

  it("leaves the owner to the target's default, and says on how many records", async () => {
    // Every order of a real run was refused over an owner the target did not
    // hold. Left out, the platform makes the running user the owner.
    const deps = makeDeps({
      query: sourceOf(rows),
      insert: insertAs({ Account: '001T', Order: '801T' }),
      remapper: new RecordIdRemapper(),
      ...orderDescribe,
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account', 'Order'),
      [accountEdge],
      [],
      countsOf(rows),
    );

    const orders = vi.mocked(deps.insert).mock.calls[1][1];
    expect(orders.map((order) => 'OwnerId' in order)).toEqual([false, false]);
    // A lookup at a copied object is kept, and the record type goes its own way.
    expect(orders[0]).toMatchObject({ AccountId: '001T0', RecordTypeId: '012SRC000000001AAA' });
    expect(result.objectOutcomes?.['Order']?.leftToDefault).toEqual([
      { field: 'OwnerId', count: 2 },
    ]);
  });

  it('says nothing of a lookup that held no value, nor of one the target sets itself', async () => {
    const quiet = { Account: rows.Account, Order: [{ Id: 'o3', Name: 'Third' }] };
    const deps = makeDeps({
      query: sourceOf(quiet),
      insert: insertAs({ Account: '001T', Order: '801T' }),
      remapper: new RecordIdRemapper(),
      ...orderDescribe,
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account', 'Order'),
      [accountEdge],
      [],
      countsOf(quiet),
    );

    expect(result.objectOutcomes?.['Order']).not.toHaveProperty('leftToDefault');
  });
});

describe('AutopilotExecutor — a feed item the platform writes itself', () => {
  const TRACKED = { field: 'Type', value: 'TrackedChange', noun: 'tracked change' };
  const rows = {
    Opportunity: [{ Id: '006SRC', Name: 'Deal' }],
    FeedItem: [
      { Id: '0D5POST', Type: 'TextPost', Body: 'Kick-off', ParentId: '006SRC' },
      { Id: '0D5CHANGE', Type: 'TrackedChange', Body: null, ParentId: '006SRC' },
    ],
    FeedComment: [
      { Id: '0D7POST', CommentBody: 'On the post', FeedItemId: '0D5POST' },
      { Id: '0D7CHANGE', CommentBody: 'On the change', FeedItemId: '0D5CHANGE' },
    ],
  };
  // As the scan draws them: a feed item's parent and a comment's feed item
  // may each be one of several objects, and neither may be left empty.
  const edges = [
    makeEdge({
      from: 'Opportunity' as ApiName,
      to: 'FeedItem' as ApiName,
      fieldApiName: 'ParentId',
      relationshipType: 'polymorphic',
      required: true,
    }),
    makeEdge({
      from: 'FeedItem' as ApiName,
      to: 'FeedComment' as ApiName,
      fieldApiName: 'FeedItemId',
      relationshipType: 'polymorphic',
      required: true,
    }),
  ];

  /** The source ids of the records of an object the target was sent. */
  function sentIds(deps: AutopilotExecutorDeps, objectApiName: string): unknown[] {
    return vi
      .mocked(deps.insert)
      .mock.calls.filter(([name]) => name === objectApiName)
      .flatMap(([, records]) => records.map((record) => record['Id']));
  }

  it('leaves out a tracked change and the comment on it, and says so', async () => {
    // Sent, the platform refuses a tracked change — "Cannot directly insert
    // FeedItem with type TrackedChange" — and the comment on it, which
    // cannot go in without it.
    const deps = makeDeps({
      query: sourceOf(rows),
      insert: insertAs({ Opportunity: '006T', FeedItem: '0D5T', FeedComment: '0D7T' }),
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Opportunity', 'FeedItem', 'FeedComment'),
      edges,
      [],
      countsOf(rows),
    );

    expect(sentIds(deps, 'FeedItem')).toEqual(['0D5POST']);
    expect(sentIds(deps, 'FeedComment')).toEqual(['0D7POST']);
    expect(result.totalFailure).toBe(0);
    expect(result.failedObjects).toEqual([]);
    expect(result.objectOutcomes?.['FeedItem']).toEqual({
      written: 1,
      linked: 0,
      failed: 0,
      refusals: [],
      leftToThePlatform: [{ objectApiName: 'FeedItem', why: { rows: TRACKED }, count: 1 }],
    });
    expect(result.objectOutcomes?.['FeedComment']?.leftToThePlatform).toEqual([
      {
        objectApiName: 'FeedComment',
        why: { rows: TRACKED, through: 'FeedItemId' },
        count: 1,
      },
    ]);
  });

  it('writes nothing of a page whose every feed item is a tracked change, and fails nothing', async () => {
    const changes = { FeedItem: [rows.FeedItem[1]] };
    const deps = makeDeps({
      query: sourceOf(changes),
      insert: insertAs({ FeedItem: '0D5T' }),
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('FeedItem'),
      [],
      [],
      countsOf(changes),
    );

    expect(deps.insert).not.toHaveBeenCalled();
    expect(result.completedObjects).toEqual(['FeedItem']);
    expect(result.objectOutcomes?.['FeedItem']?.leftToThePlatform).toEqual([
      { objectApiName: 'FeedItem', why: { rows: TRACKED }, count: 1 },
    ]);
  });
});

describe("AutopilotExecutor — an email's task, which the platform fills in itself", () => {
  const ACCOUNT = '001SRCACCOUNT00';
  const CASE = '500SRCCASE00000';
  const OFFER = '02sSRCOFFER0000';
  const OFFER_TASK = '00TSRCOFFER0000';
  const ON_THE_CASE = '02sSRCONCASE000';
  const ON_THE_CASE_TASK = '00TSRCONCASE000';
  const RELATED_TO_THE_CASE = '02sSRCRELATED00';
  const RELATED_TO_THE_CASE_TASK = '00TSRCRELATED00';
  const PLATFORM_TASK = '00TPLATFORM0000';
  const rows = {
    Account: [{ Id: ACCOUNT, Name: 'Acme' }],
    Case: [{ Id: CASE, Subject: 'Broken' }],
    EmailMessage: [
      { Id: OFFER, Subject: 'Offer', RelatedToId: ACCOUNT, ActivityId: OFFER_TASK },
      { Id: ON_THE_CASE, Subject: 'It is broken', ParentId: CASE, ActivityId: ON_THE_CASE_TASK },
      {
        Id: RELATED_TO_THE_CASE,
        Subject: 'Still broken',
        RelatedToId: CASE,
        ActivityId: RELATED_TO_THE_CASE_TASK,
      },
    ],
    Task: [
      { Id: OFFER_TASK, Subject: 'Email: Offer', WhatId: ACCOUNT },
      { Id: ON_THE_CASE_TASK, Subject: 'Unread email', WhatId: CASE },
      { Id: RELATED_TO_THE_CASE_TASK, Subject: 'Second email', WhatId: CASE },
    ],
  };
  // As the scan draws them: what an email or a task is related to may be
  // one of several objects, and an email names its case and its task.
  const edges = [
    ...['Account', 'Case'].flatMap((parent) => [
      makeEdge({
        from: parent as ApiName,
        to: 'EmailMessage' as ApiName,
        fieldApiName: 'RelatedToId',
        relationshipType: 'polymorphic',
      }),
      makeEdge({
        from: parent as ApiName,
        to: 'Task' as ApiName,
        fieldApiName: 'WhatId',
        relationshipType: 'polymorphic',
      }),
    ]),
    makeEdge({ from: 'Case' as ApiName, to: 'EmailMessage' as ApiName, fieldApiName: 'ParentId' }),
    makeEdge({
      from: 'Task' as ApiName,
      to: 'EmailMessage' as ApiName,
      fieldApiName: 'ActivityId',
    }),
  ];

  /**
   * A target that answers as the platform does: it takes an email's task
   * only when the email is on a case — its ParentId, or a case in its
   * RelatedToId — and writes the task of every other email related to a
   * record itself. Each record it takes gets the key prefix of its object.
   */
  function platform() {
    const emails: FakeRow[] = [];
    const counts = new Map<string, number>();
    const prefixes: Record<string, string> = {
      Account: '001',
      Case: '500',
      EmailMessage: '02s',
      Task: '00T',
    };
    const insert: InsertFn = vi.fn(
      async (objectApiName: string, records: Record<string, unknown>[]): Promise<SaveOutcome[]> =>
        records.map((record) => {
          const onACase =
            Boolean(record['ParentId']) || String(record['RelatedToId'] ?? '').startsWith('500');
          if (objectApiName === 'EmailMessage' && record['ActivityId'] && !onACase) {
            return refused('INSUFFICIENT_ACCESS_OR_READONLY', 'you cannot modify this field');
          }
          const n = (counts.get(objectApiName) ?? 0) + 1;
          counts.set(objectApiName, n);
          const id = `${prefixes[objectApiName] ?? 'XXX'}TGT${n}`;
          if (objectApiName === 'EmailMessage') {
            emails.push({
              Id: id,
              ActivityId: record['ActivityId']
                ? String(record['ActivityId'])
                : record['RelatedToId']
                  ? PLATFORM_TASK
                  : null,
            });
          }
          return { id, success: true, errors: [] };
        }),
    );
    const queryTarget = vi.fn<SoqlQuery>(async (soql) =>
      soql.startsWith('SELECT Id, ActivityId FROM EmailMessage')
        ? selectRows({ EmailMessage: emails }, soql)
        : [],
    );
    return { insert, queryTarget };
  }

  /** What each insert of an object sent, in order. */
  function sentOf(deps: AutopilotExecutorDeps, objectApiName: string): Record<string, unknown>[] {
    return vi
      .mocked(deps.insert)
      .mock.calls.filter(([name]) => name === objectApiName)
      .flatMap(([, records]) => records.map(({ Id: _id, ...fields }) => fields));
  }

  it('sends an email that is not on a case without the task it names, whatever went first', async () => {
    // Sent with the task the run had written, as a plan that put the tasks
    // first remapped it, the email was refused:
    // INSUFFICIENT_ACCESS_OR_READONLY, "you cannot modify this field".
    const offer = {
      Account: rows.Account,
      Task: [rows.Task[0]],
      EmailMessage: [rows.EmailMessage[0]],
    };
    const deps = makeDeps({
      query: sourceOf(offer),
      ...platform(),
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account', 'Task', 'EmailMessage'),
      edges,
      [],
      countsOf(offer),
    );

    expect(sentOf(deps, 'EmailMessage')).toEqual([{ Subject: 'Offer', RelatedToId: '001TGT1' }]);
    expect(result.totalFailure).toBe(0);
  });

  it('writes an email on a case after the tasks, with its task, and links the task the platform wrote with any other', async () => {
    // A plan that put the tasks first left the offer's task beside the one
    // the platform wrote with its email: two for one email.
    const remapper = new RecordIdRemapper();
    const deps = makeDeps({
      query: sourceOf(rows),
      ...platform(),
      remapper,
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account', 'Case', 'EmailMessage', 'Task'),
      edges,
      [],
      countsOf(rows),
    );

    expect(vi.mocked(deps.insert).mock.calls.map(([name]) => name)).toEqual([
      'Account',
      'Case',
      'EmailMessage',
      'Task',
      'EmailMessage',
    ]);
    expect(sentOf(deps, 'Task')).toEqual([
      { Subject: 'Unread email', WhatId: '500TGT1' },
      { Subject: 'Second email', WhatId: '500TGT1' },
    ]);
    expect(sentOf(deps, 'EmailMessage')).toEqual([
      { Subject: 'Offer', RelatedToId: '001TGT1' },
      { Subject: 'It is broken', ParentId: '500TGT1', ActivityId: '00TTGT1' },
      { Subject: 'Still broken', RelatedToId: '500TGT1', ActivityId: '00TTGT2' },
    ]);
    expect(remapper.getTargetId('Task' as ApiName, OFFER_TASK)).toBe(PLATFORM_TASK);
    expect(result.objectOutcomes?.['EmailMessage']).toMatchObject({
      written: 3,
      linked: 0,
      failed: 0,
    });
    expect(result.objectOutcomes?.['Task']).toMatchObject({ written: 2, linked: 1, failed: 0 });
    expect(result).toMatchObject({ totalSuccess: 7, totalLinked: 1, totalFailure: 0 });
    expect(result.completedObjects).toContain('EmailMessage');
  });

  it('writes nothing of the emails that waited for their task while the run is paused, and writes them on resume', async () => {
    const { insert, queryTarget } = platform();
    const deps = makeDeps({
      query: sourceOf(rows),
      queryTarget,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });
    const executor = new AutopilotExecutor(deps);
    // Paused as the tasks go in: the emails that waited for them come next.
    deps.insert = vi.fn(async (objectApiName: string, records: Record<string, unknown>[]) => {
      if (objectApiName === 'Task') executor.pause();
      return insert(objectApiName, records);
    });
    const written = (): string[] => vi.mocked(deps.insert).mock.calls.map(([name]) => name);

    const run = executor.execute(
      wavesOf('Account', 'Case', 'EmailMessage', 'Task'),
      edges,
      [],
      countsOf(rows),
    );
    await vi.waitFor(() => expect(written()).toContain('Task'));
    // Whatever the run does next without waiting is done by the next tick.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(written()).toEqual(['Account', 'Case', 'EmailMessage', 'Task']);
    executor.resume();
    const result = await run;
    expect(written()).toEqual(['Account', 'Case', 'EmailMessage', 'Task', 'EmailMessage']);
    expect(result.objectOutcomes?.['EmailMessage']).toMatchObject({ written: 3, failed: 0 });
  });

  it('writes the emails that waited for their task a page at a time, as it writes every other object', async () => {
    const deps = makeDeps({
      query: sourceOf(rows),
      ...platform(),
      remapper: new RecordIdRemapper(),
      batchSize: 1,
    });

    await new AutopilotExecutor(deps).execute(
      wavesOf('Account', 'Case', 'EmailMessage', 'Task'),
      edges,
      [],
      countsOf(rows),
    );

    const calls = vi.mocked(deps.insert).mock.calls;
    const afterTheTasks = calls.slice(calls.map(([name]) => name).lastIndexOf('Task') + 1);
    expect(afterTheTasks.map(([name, records]) => [name, records.length])).toEqual([
      ['EmailMessage', 1],
      ['EmailMessage', 1],
    ]);
  });

  describe('a run stopped while emails wait for their task', () => {
    it('sends none of them after a stop that came as the tasks went in, and counts them as not sent', async () => {
      const { insert, queryTarget } = platform();
      const controller = new AbortController();
      const deps = makeDeps({
        query: sourceOf(rows),
        queryTarget,
        remapper: new RecordIdRemapper(),
        batchSize: 200,
        insert: vi.fn<InsertFn>(async (objectApiName, records) => {
          if (objectApiName === 'Task') controller.abort();
          return insert(objectApiName, records);
        }),
      });

      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('Account', 'Case', 'EmailMessage', 'Task'),
        edges,
        [],
        countsOf(rows),
        controller.signal,
      );

      // The offer went with the email node; the two on the case waited, and
      // the stop came before them.
      expect(vi.mocked(deps.insert).mock.calls.map(([name]) => name)).toEqual([
        'Account',
        'Case',
        'EmailMessage',
        'Task',
      ]);
      expect(result.stopped).toBe(true);
      expect(result.objectOutcomes?.['EmailMessage']).toMatchObject({
        written: 1,
        notSent: 2,
        heldForTheirTask: 2,
      });
      expect(result.completedObjects).not.toContain('EmailMessage');
      expect(result.stoppedObjects).toEqual(['EmailMessage']);
    });

    it('counts those still waiting when the stop came before the task node, in plan order with what it kept', async () => {
      const controller = new AbortController();
      const { insert, queryTarget } = platform();
      const deps = makeDeps({
        query: sourceOf(rows),
        queryTarget,
        remapper: new RecordIdRemapper(),
        batchSize: 200,
        insert: vi.fn<InsertFn>(async (objectApiName, records) => {
          if (objectApiName === 'EmailMessage') controller.abort();
          return insert(objectApiName, records);
        }),
      });

      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('Account', 'Case', 'EmailMessage', 'Task'),
        edges,
        [],
        countsOf(rows),
        controller.signal,
      );

      expect(sentOf(deps, 'EmailMessage')).toEqual([{ Subject: 'Offer', RelatedToId: '001TGT1' }]);
      expect(result.objectOutcomes?.['EmailMessage']).toMatchObject({
        written: 1,
        notSent: 2,
        heldForTheirTask: 2,
      });
      expect(result.objectOutcomes?.['Task']).toMatchObject({ written: 0, notSent: 3 });
      expect(result.stoppedObjects).toEqual(['EmailMessage', 'Task']);
      expect(result.completedObjects).toEqual(['Account', 'Case']);
    });

    it('counts nothing apart for a run that sent every email that waited', async () => {
      const deps = makeDeps({
        query: sourceOf(rows),
        ...platform(),
        remapper: new RecordIdRemapper(),
        batchSize: 200,
      });

      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('Account', 'Case', 'EmailMessage', 'Task'),
        edges,
        [],
        countsOf(rows),
        new AbortController().signal,
      );

      expect(result.objectOutcomes?.['EmailMessage']).not.toHaveProperty('heldForTheirTask');
      expect(result.objectOutcomes?.['EmailMessage']).not.toHaveProperty('notSent');
    });
  });
});

describe('AutopilotExecutor — a run stopped part way', () => {
  const twoWaves = (): ExecutionPlan =>
    makePlan(
      [
        { order: 0, objects: ['Account'], dependsOn: [] },
        { order: 1, objects: ['Contact'], dependsOn: [0] },
      ],
      8,
    );
  const counts = (): Map<string, number> =>
    new Map([
      ['Account', 5],
      ['Contact', 3],
    ]);

  it('answers and counts the batch in flight, then writes no further batch', async () => {
    const controller = new AbortController();
    const deps = makeDeps({ update: vi.fn<UpdateFn>().mockResolvedValue([]) });
    let read = 0;
    vi.mocked(deps.query).mockImplementation(async () => [
      { Id: `a${String(read++)}` },
      { Id: `a${String(read++)}` },
    ]);
    // The stop comes while the first batch is with the target.
    vi.mocked(deps.insert).mockImplementation(async (_object, records) => {
      controller.abort();
      return written(...records.map((r) => `t-${String(r.Id)}`));
    });
    const executor = new AutopilotExecutor(deps);

    const result = await executor.execute(twoWaves(), [], [], counts(), controller.signal);

    expect(deps.insert).toHaveBeenCalledTimes(1);
    expect(deps.query).toHaveBeenCalledTimes(1);
    expect(deps.update).not.toHaveBeenCalled();
    expect(result.stopped).toBe(true);
    expect(result.totalSuccess).toBe(2);
    expect(result.completedObjects).toEqual([]);
    expect(result.failedObjects).toEqual([]);
    // The objects it did not write, each with what it never sent.
    expect(result.stoppedObjects).toEqual(['Account', 'Contact']);
    expect(result.objectOutcomes?.Account).toMatchObject({ written: 2, failed: 0, notSent: 3 });
    expect(result.objectOutcomes?.Contact).toMatchObject({ written: 0, notSent: 3 });
    expect(result.totalNotSent).toBe(6);
  });

  it('stops while paused instead of waiting for a resume', async () => {
    const controller = new AbortController();
    const deps = makeDeps();
    vi.mocked(deps.query).mockResolvedValueOnce([{ Id: 'a1' }]);
    vi.mocked(deps.insert).mockResolvedValueOnce(written('t1'));
    const executor = new AutopilotExecutor(deps);
    executor.on('wave-completed', () => {
      executor.pause();
      setTimeout(() => controller.abort(), 5);
    });

    const result = await executor.execute(
      twoWaves(),
      [],
      [],
      new Map([
        ['Account', 1],
        ['Contact', 3],
      ]),
      controller.signal,
    );

    expect(result.stopped).toBe(true);
    expect(result.completedObjects).toEqual(['Account']);
    expect(result.stoppedObjects).toEqual(['Contact']);
    expect(vi.mocked(deps.query).mock.calls.map(([object]) => object)).not.toContain('Contact');
    expect(deps.insert).toHaveBeenCalledTimes(1);
  });

  it('writes nothing when stopped before it starts', async () => {
    const controller = new AbortController();
    controller.abort();
    const deps = makeDeps();
    const executor = new AutopilotExecutor(deps);

    const result = await executor.execute(twoWaves(), [], [], counts(), controller.signal);

    expect(deps.query).not.toHaveBeenCalled();
    expect(deps.insert).not.toHaveBeenCalled();
    expect(result.stopped).toBe(true);
    expect(result.stoppedObjects).toEqual(['Account', 'Contact']);
    expect(result.totalSuccess).toBe(0);
  });

  describe('what the stop leaves undone in the records it wrote', () => {
    const parentEdge = makeEdge({
      from: 'Account' as ApiName,
      to: 'Account' as ApiName,
      fieldApiName: 'ParentId',
      relationshipType: 'hierarchical',
    });

    it('sends no second pass after a stop, and counts the records that keep the lookup empty', async () => {
      // A child read before its parent goes in with ParentId empty, owed to
      // the second pass at the end of the wave — which a stop skips.
      const rows = {
        Account: [
          { Id: 'child', Name: 'Child', ParentId: 'parent' },
          { Id: 'parent', Name: 'Parent', ParentId: null },
        ],
      };
      const controller = new AbortController();
      const update = updateAll();
      const deps = makeDeps({
        query: sourceOf(rows),
        insert: vi.fn<InsertFn>(async (_name, records) => {
          controller.abort();
          return written(...records.map((record) => `001T_${String(record['Id'])}`));
        }),
        update,
        remapper: new RecordIdRemapper(),
        batchSize: 200,
      });

      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('Account'),
        [parentEdge],
        [],
        countsOf(rows),
        controller.signal,
      );

      expect(result.stopped).toBe(true);
      expect(update).not.toHaveBeenCalled();
      expect(result.objectOutcomes?.['Account']).toMatchObject({ written: 2, lookupsLeftEmpty: 1 });
    });

    it('counts the records whose lookups a stop during the second pass kept from being filled', async () => {
      // Three children before their parent, one update each: the stop comes
      // as the first is answered, and the other two keep ParentId empty.
      const rows = {
        Account: [
          { Id: 'c1', Name: 'C1', ParentId: 'p' },
          { Id: 'c2', Name: 'C2', ParentId: 'p' },
          { Id: 'c3', Name: 'C3', ParentId: 'p' },
          { Id: 'p', Name: 'P', ParentId: null },
        ],
      };
      const controller = new AbortController();
      const update = vi.fn<UpdateFn>(async (_name, records) => {
        controller.abort();
        return written(...records.map((record) => String(record['Id'])));
      });
      const deps = makeDeps({
        query: sourceOf(rows),
        insert: vi.fn<InsertFn>(async (_name, records) =>
          written(...records.map((record) => `001T_${String(record['Id'])}`)),
        ),
        update,
        remapper: new RecordIdRemapper(),
        batchSize: 1,
      });

      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('Account'),
        [parentEdge],
        [],
        countsOf(rows),
        controller.signal,
      );

      expect(update).toHaveBeenCalledTimes(1);
      expect(result.objectOutcomes?.['Account']?.lookupsLeftEmpty).toBe(2);
      // By the field each lacks, as the page and the command line name them.
      expect(result.objectOutcomes?.['Account']?.lookupsLeftByField).toEqual([
        { field: 'ParentId', records: 2 },
      ]);
    });

    it('does not count a lookup at a record no wave was to write', async () => {
      const rows = { Account: [{ Id: 'child', Name: 'Child', ParentId: 'elsewhere' }] };
      const controller = new AbortController();
      const deps = makeDeps({
        query: sourceOf(rows),
        insert: vi.fn<InsertFn>(async () => {
          controller.abort();
          return written('001T_child');
        }),
        update: updateAll(),
        remapper: new RecordIdRemapper(),
        batchSize: 200,
      });

      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('Account'),
        [parentEdge],
        [],
        countsOf(rows),
        controller.signal,
      );

      // Its one record in, the stop kept nothing from the run: no stopped run.
      expect(result.stopped).toBeUndefined();
      expect(result.completedObjects).toEqual(['Account']);
      expect(result.objectOutcomes?.['Account']).not.toHaveProperty('lookupsLeftEmpty');
    });

    it('gives back no status after a stop, and counts the records left a draft', async () => {
      const rows = {
        Order: [
          { Id: 'ordActive', Status: 'ST004' },
          { Id: 'ordDraft', Status: 'ST001' },
        ],
        OrderItem: [{ Id: 'itemSrc', OrderId: 'ordActive' }],
      };
      const controller = new AbortController();
      const update = updateAll();
      const deps = makeDeps({
        query: sourceOf(rows),
        remapper: new RecordIdRemapper(),
        queryTarget: vi.fn<SoqlQuery>(async (soql) =>
          soql === 'SELECT ApiName, StatusCode FROM OrderStatus'
            ? [
                { ApiName: 'ST001', StatusCode: 'Draft' },
                { ApiName: 'ST004', StatusCode: 'Activated' },
              ]
            : [],
        ),
        update,
        batchSize: 200,
      });
      // The stop comes as the orders are answered: their products never go.
      vi.mocked(deps.insert).mockImplementationOnce(async () => {
        controller.abort();
        return written('801A', '801B');
      });

      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('Order', 'OrderItem'),
        [
          makeEdge({
            from: 'Order' as ApiName,
            to: 'OrderItem' as ApiName,
            fieldApiName: 'OrderId',
            required: true,
          }),
        ],
        [],
        countsOf(rows),
        controller.signal,
      );

      expect(update).not.toHaveBeenCalled();
      expect(result.stoppedObjects).toEqual(['OrderItem']);
      expect(result.objectOutcomes?.['Order']).toMatchObject({
        written: 2,
        statusesNotGivenBack: 1,
      });
      expect(result.statuses).toBeUndefined();
    });
  });

  it('runs to its end, unmarked, when its signal never aborts', async () => {
    const deps = makeDeps();
    vi.mocked(deps.query).mockResolvedValue([]);
    const executor = new AutopilotExecutor(deps);

    const result = await executor.execute(
      twoWaves(),
      [],
      [],
      counts(),
      new AbortController().signal,
    );

    expect(result.stopped).toBeUndefined();
    expect(result.stoppedObjects).toBeUndefined();
  });
});

describe('AutopilotExecutor — the parents a plan reads by id', () => {
  it('reads a parent by the ids the selection references, never its table', async () => {
    // Run for real, a plan copied the whole table of every object it reached:
    // sixty thousand postcodes for the four the selection named.
    const query = vi.fn<QueryFn>().mockResolvedValue([]);
    const queryByIds = vi.fn(async (_objectApiName: string, ids: readonly string[]) =>
      ids.filter((id) => id !== 'gone').map((Id) => ({ Id, Name: Id })),
    );
    const insert = vi.fn<InsertFn>(async (_name, records) =>
      written(...records.map((_, i) => `new-${i}`)),
    );
    const executor = new AutopilotExecutor(makeDeps({ query, queryByIds, insert, batchSize: 2 }));

    const result = await executor.execute(
      makePlan([{ order: 0, objects: ['PostalCode__c'], dependsOn: [] }]),
      [],
      [],
      new Map([['PostalCode__c', 3]]),
      undefined,
      new Map([['PostalCode__c', ['pc1', 'gone', 'pc3']]]),
    );

    expect(query).not.toHaveBeenCalled();
    expect(queryByIds.mock.calls.map(([, ids]) => ids)).toEqual([['pc1', 'gone'], ['pc3']]);
    expect(result.objectOutcomes?.['PostalCode__c']).toMatchObject({ written: 2, failed: 0 });
  });

  it('refuses a plan of parents read by id from a run that cannot read by id', async () => {
    const query = vi.fn<QueryFn>().mockResolvedValue([]);
    const executor = new AutopilotExecutor(makeDeps({ query }));

    await expect(
      executor.execute(
        makePlan([{ order: 0, objects: ['Account'], dependsOn: [] }]),
        [],
        [],
        new Map([['Account', 1]]),
        undefined,
        new Map([['Account', ['acc1']]]),
      ),
    ).rejects.toThrow('no read by id');
    expect(query).not.toHaveBeenCalled();
  });
});

describe('AutopilotExecutor — accounts of both kinds', () => {
  /** Fake record type ids of the target org. */
  const PERSON_TYPE = '012Fk00000PeRsNIAV';
  const BUSINESS_TYPE = '012Fk00000BuSiNIAV';

  /** The target's Account types for the running user: the business one is the default. */
  const ACCOUNT_TYPES = [
    {
      recordTypeId: PERSON_TYPE,
      developerName: 'PersonAccount',
      name: 'Person Account',
      available: true,
      active: true,
      master: false,
      defaultRecordTypeMapping: false,
    },
    {
      recordTypeId: BUSINESS_TYPE,
      developerName: 'Business',
      name: 'Business',
      available: true,
      active: true,
      master: false,
      defaultRecordTypeMapping: true,
    },
  ];

  /** What an org with person accounts lets an insert of an account carry. */
  const CREATABLE = new Set([
    'Name',
    'FirstName',
    'LastName',
    'Salutation',
    'PersonEmail',
    'Phone',
    'RecordTypeId',
  ]);

  /** A business account as `SELECT FIELDS(ALL)` reads it in an org with person accounts. */
  const business = {
    Id: 'accBusiness',
    Name: 'Acme',
    FirstName: null,
    LastName: null,
    Salutation: null,
    PersonEmail: null,
    Phone: '0100000000',
    IsPersonAccount: false,
    RecordTypeId: BUSINESS_TYPE,
  };
  /** A person account, with the name the platform computed for it. */
  const person = {
    Id: 'accPerson',
    Name: 'Ada Example',
    FirstName: 'Ada',
    LastName: 'Example',
    Salutation: 'Ms.',
    PersonEmail: 'ada@example.invalid',
    Phone: null,
    IsPersonAccount: true,
    RecordTypeId: PERSON_TYPE,
  };

  /** Run one plan of accounts, against a target with person accounts unless told otherwise. */
  async function sent(
    rows: Record<string, unknown>[],
    target: { personAccounts?: boolean } = {},
  ): Promise<Record<string, unknown>[]> {
    const insert = vi.fn<InsertFn>(async (_name, records) =>
      written(...records.map((_, i) => `001T${i}`)),
    );
    const deps = makeDeps({
      query: sourceOf({ Account: rows }),
      insert,
      describeCreateableFields: async () => CREATABLE,
      describeLookups: async () =>
        target.personAccounts === false
          ? [lookup('OwnerId', ['User'])]
          : [
              lookup('OwnerId', ['User']),
              lookup('PersonContactId', ['Contact'], { createable: false, updateable: false }),
            ],
      describeRecordTypes: async () => ACCOUNT_TYPES,
      queryTarget: async (soql) =>
        soql.includes('IsPersonType = true') ? [{ Id: PERSON_TYPE }] : [],
      batchSize: 200,
    });
    await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [],
      [],
      countsOf({ Account: rows }),
    );
    return vi.mocked(insert).mock.calls.flatMap(([, records]) => records);
  }

  it('sends a business account without the fields only a person account holds, and a person account without its name', async () => {
    // Run into an org with person accounts, every business account went with
    // its empty first and last names and salutation, every person account
    // with its name, and the target refused all twenty.
    const [businessSent, personSent] = await sent([business, person]);

    expect(Object.keys(businessSent).sort()).toEqual(['Id', 'Name', 'Phone', 'RecordTypeId']);
    expect(Object.keys(personSent).sort()).toEqual([
      'FirstName',
      'Id',
      'LastName',
      'PersonEmail',
      'Phone',
      'RecordTypeId',
      'Salutation',
    ]);
  });

  it('sends a person account as a business one, with its name, to a target without person accounts', async () => {
    const [personSent] = await sent([person], { personAccounts: false });

    expect(personSent['Name']).toBe('Ada Example');
    expect(personSent).not.toHaveProperty('FirstName');
    expect(personSent).not.toHaveProperty('PersonEmail');
  });

  it('sends a person account as a business one when the record type it goes in with is a business type', async () => {
    const [personSent] = await sent([{ ...person, RecordTypeId: BUSINESS_TYPE }]);

    expect(personSent['Name']).toBe('Ada Example');
    expect(personSent).not.toHaveProperty('LastName');
  });

  it("sends a person account as one when the target cannot say which of its types are a person account's", async () => {
    const insert = vi.fn<InsertFn>(async (_name, records) =>
      written(...records.map((_, i) => `001T${i}`)),
    );
    const deps = makeDeps({
      query: sourceOf({ Account: [person] }),
      insert,
      describeCreateableFields: async () => CREATABLE,
      describeRecordTypes: async () => ACCOUNT_TYPES,
      queryTarget: async () => {
        throw new Error('No such column IsPersonType');
      },
      batchSize: 200,
    });

    await new AutopilotExecutor(deps).execute(
      wavesOf('Account'),
      [],
      [],
      countsOf({ Account: [person] }),
    );

    const personSent = vi.mocked(insert).mock.calls[0][1][0];
    expect(personSent).not.toHaveProperty('Name');
    expect(personSent['LastName']).toBe('Example');
  });
});

describe("AutopilotExecutor — a person account's contact", () => {
  const rows = {
    Account: [
      { Id: 'accBusiness', Name: 'Acme', IsPersonAccount: false },
      { Id: 'accPerson', LastName: 'Example', IsPersonAccount: true, PersonContactId: 'conPerson' },
    ],
    Contact: [
      { Id: 'conBusiness', LastName: 'Smith', AccountId: 'accBusiness', IsPersonAccount: false },
      { Id: 'conPerson', LastName: 'Example', AccountId: 'accPerson', IsPersonAccount: true },
    ],
    Case: [{ Id: 'casPerson', Subject: 'Help', ContactId: 'conPerson' }],
  };
  const edges = [
    makeEdge({ from: 'Account' as ApiName, to: 'Contact' as ApiName, fieldApiName: 'AccountId' }),
    makeEdge({ from: 'Contact' as ApiName, to: 'Case' as ApiName, fieldApiName: 'ContactId' }),
  ];
  /** The account's lookup at the contact the platform writes with a person account. */
  const personContact = lookup('PersonContactId', ['Contact'], {
    createable: false,
    updateable: false,
  });

  /**
   * Run the plan over `source` into a target that wrote, with each account
   * of `platform` (by its id there), the contact named; with `personAccounts`
   * false, a target without them.
   */
  async function run(
    source: Partial<typeof rows>,
    options: {
      platform?: Record<string, string | null>;
      personAccounts?: boolean;
      failLookup?: boolean;
      /** A record type of Contact the running user cannot use in the target. */
      closedContactType?: string;
    } = {},
  ) {
    const insert = vi.fn<InsertFn>(async (name, records) =>
      written(...records.map((_, i) => `${name.slice(0, 3)}T${i}`)),
    );
    const queryTarget = vi.fn<SoqlQuery>(async (soql) => {
      const asked = accountsOfPersonContactsSoql(soql);
      if (!asked) return [];
      if (options.failLookup) throw new Error('REQUEST_LIMIT_EXCEEDED');
      return asked.map((id) => ({ Id: id, PersonContactId: options.platform?.[id] ?? null }));
    });
    const deps = makeDeps({
      query: sourceOf(source),
      insert,
      remapper: new RecordIdRemapper(),
      describeLookups: async (name) =>
        name === 'Account' && options.personAccounts !== false ? [personContact] : [],
      queryTarget,
      ...(options.closedContactType
        ? {
            describeRecordTypes: async (name: string) =>
              name === 'Contact'
                ? [
                    {
                      recordTypeId: options.closedContactType ?? '',
                      developerName: 'Closed_Contact',
                      name: 'Closed contact',
                      available: false,
                      active: true,
                      master: false,
                      defaultRecordTypeMapping: false,
                    },
                  ]
                : [],
            countRecordTypes: recordTypeCountsOf(source),
          }
        : {}),
      batchSize: 200,
    });
    const result = await new AutopilotExecutor(deps).execute(
      wavesOf(...Object.keys(source)),
      edges,
      [],
      countsOf(source),
    );
    const sentOf = (object: string): Record<string, unknown>[] =>
      insert.mock.calls.filter(([name]) => name === object).flatMap(([, records]) => records);
    return { result, sentOf };
  }

  it('sends no contact of a person account, links to the one the platform wrote, and points its case at it', async () => {
    // Every contact was sent: the contact of each person account went in a
    // second time, as a contact of its own beside the platform's.
    const { result, sentOf } = await run(rows, { platform: { AccT1: 'conPlatform' } });

    expect(sentOf('Contact').map((r) => r['Id'])).toEqual(['conBusiness']);
    expect(sentOf('Case')[0]['ContactId']).toBe('conPlatform');
    expect(result.objectOutcomes?.['Contact']).toMatchObject({
      written: 1,
      linked: 1,
      failed: 0,
      withTheirPersonAccount: 1,
    });
    expect(result.totalLinked).toBe(1);
  });

  it('sends the contact as any contact when the target holds its account as a business one', async () => {
    const { result, sentOf } = await run(rows, { platform: {} });

    expect(sentOf('Contact').map((r) => [r['Id'], r['AccountId']])).toEqual([
      ['conBusiness', 'AccT0'],
      ['conPerson', 'AccT1'],
    ]);
    expect(result.objectOutcomes?.['Contact']).not.toHaveProperty('withTheirPersonAccount');
  });

  it('sends every contact as any contact to a target without person accounts, asking it nothing', async () => {
    const { sentOf } = await run(rows, { personAccounts: false });

    expect(sentOf('Contact')).toHaveLength(2);
  });

  it('holds back the contact of a person account the target does not hold, and the case naming it', async () => {
    // Sent with no account, it would stand as a contact of its own.
    const { result, sentOf } = await run({ Contact: rows.Contact, Case: rows.Case });

    expect(sentOf('Contact').map((r) => r['Id'])).toEqual(['conBusiness']);
    expect(sentOf('Case')).toEqual([]);
    expect(result.objectOutcomes?.['Contact']).toMatchObject({
      written: 1,
      failed: 1,
      refusals: [expect.objectContaining({ statusCode: 'PERSON_ACCOUNT_NOT_WRITTEN', count: 1 })],
    });
    expect(result.objectOutcomes?.['Case']).toMatchObject({
      failed: 1,
      refusals: [expect.objectContaining({ statusCode: 'PARENT_REFUSED' })],
    });
  });

  it('links the contact of a person account to the one the platform wrote, whatever record type it was read on', async () => {
    // The platform's contact, never sent: a record type of contacts closed
    // to the running user holds back the others alone.
    const CLOSED = '012TGT00000ClsdAAA';
    const onClosed = {
      ...rows,
      Contact: rows.Contact.map((contact) => ({ ...contact, RecordTypeId: CLOSED })),
    };

    const { result, sentOf } = await run(onClosed, {
      platform: { AccT1: 'conPlatform' },
      closedContactType: CLOSED,
    });

    expect(sentOf('Contact')).toEqual([]);
    expect(sentOf('Case')[0]['ContactId']).toBe('conPlatform');
    expect(result.objectOutcomes?.['Contact']).toMatchObject({
      written: 0,
      linked: 1,
      failed: 1,
      withTheirPersonAccount: 1,
      refusals: [expect.objectContaining({ statusCode: 'RECORD_TYPE_UNAVAILABLE', count: 1 })],
    });
  });

  it('holds back the contacts of person accounts when the target cannot be asked for its own', async () => {
    const { result, sentOf } = await run(rows, { failLookup: true });

    expect(sentOf('Contact').map((r) => r['Id'])).toEqual(['conBusiness']);
    expect(result.objectOutcomes?.['Contact']?.refusals).toEqual([
      expect.objectContaining({
        statusCode: 'PERSON_CONTACT_NOT_LOOKED_UP',
        message: expect.stringContaining('REQUEST_LIMIT_EXCEEDED'),
      }),
    ]);
  });
});

describe('AutopilotExecutor — a record whose parent the run could not write', () => {
  const accountEdge = makeEdge({
    from: 'Account' as ApiName,
    to: 'Opportunity' as ApiName,
    fieldApiName: 'AccountId',
  });
  const lineEdge = makeEdge({
    from: 'Opportunity' as ApiName,
    to: 'OpportunityLineItem' as ApiName,
    fieldApiName: 'OpportunityId',
    required: true,
  });
  const rows = {
    Account: [
      { Id: 'accRefused', Name: 'Refused' },
      { Id: 'accWritten', Name: 'Written' },
    ],
    Opportunity: [
      { Id: 'oppOfRefused', Name: 'Deal A', AccountId: 'accRefused' },
      { Id: 'oppOfWritten', Name: 'Deal B', AccountId: 'accWritten' },
      { Id: 'oppAlone', Name: 'Deal C', AccountId: null },
    ],
    OpportunityLineItem: [
      { Id: 'lineOfHeld', OpportunityId: 'oppOfRefused' },
      { Id: 'lineOfWritten', OpportunityId: 'oppOfWritten' },
    ],
  };
  const accountsAndDeals = { Account: rows.Account, Opportunity: rows.Opportunity };

  /** What was sent of an object, every call together. */
  function sentOf(insert: InsertFn, name: string): Record<string, unknown>[] {
    return vi
      .mocked(insert)
      .mock.calls.filter(([object]) => object === name)
      .flatMap(([, records]) => records);
  }

  it('holds back a child of a refused parent and the records under it, counted and said, and writes the others', async () => {
    // Run into an org with person accounts, the accounts were refused and
    // sixteen opportunities went in all the same, each without its account.
    const insert = vi.fn<InsertFn>(async (name, records) =>
      records.map((record, i) =>
        record['Id'] === 'accRefused'
          ? refused('INVALID_FIELD_FOR_INSERT_UPDATE', 'bad field names', ['LastName'])
          : { id: `${name.slice(0, 3)}T${i}`, success: true, errors: [] },
      ),
    );
    const deps = makeDeps({
      query: sourceOf(rows),
      insert,
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account', 'Opportunity', 'OpportunityLineItem'),
      [accountEdge, lineEdge],
      [],
      countsOf(rows),
    );

    expect(sentOf(insert, 'Opportunity').map((r) => r['Name'])).toEqual(['Deal B', 'Deal C']);
    expect(sentOf(insert, 'Opportunity')[0]['AccountId']).toBe('AccT1');
    expect(sentOf(insert, 'OpportunityLineItem').map((r) => r['Id'])).toEqual(['lineOfWritten']);
    expect(result.objectOutcomes?.['Opportunity']).toMatchObject({
      written: 2,
      failed: 1,
      refusals: [
        {
          statusCode: 'PARENT_REFUSED',
          fields: ['AccountId'],
          count: 1,
          message:
            'the Account record its AccountId names was refused in this run, and written ' +
            'without it this record would stand without its Account.',
        },
      ],
    });
    expect(result.objectOutcomes?.['OpportunityLineItem']).toMatchObject({
      written: 1,
      failed: 1,
      refusals: [expect.objectContaining({ statusCode: 'PARENT_REFUSED', count: 1 })],
    });
    expect(result.totalFailure).toBe(3);
  });

  it('holds back the prices of a refused product, and sends those of the others', async () => {
    // A price goes in under no other product, and one sent without its own is
    // refused for an empty Product2Id: the product is what the user has to see.
    const priced = {
      Product2: [{ Id: 'prodRefused' }, { Id: 'prodWritten' }],
      PricebookEntry: [
        { Id: 'priceOfRefused', Product2Id: 'prodRefused' },
        { Id: 'priceOfWritten', Product2Id: 'prodWritten' },
      ],
    };
    const insert = vi.fn<InsertFn>(async (name, records) =>
      records.map((record, i) =>
        record['Id'] === 'prodRefused'
          ? refused('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'A product needs a family')
          : { id: `${name.slice(0, 3)}T${i}`, success: true, errors: [] },
      ),
    );

    const result = await new AutopilotExecutor(
      makeDeps({
        query: sourceOf(priced),
        insert,
        remapper: new RecordIdRemapper(),
        batchSize: 200,
      }),
    ).execute(
      wavesOf('Product2', 'PricebookEntry'),
      [
        makeEdge({
          from: 'Product2' as ApiName,
          to: 'PricebookEntry' as ApiName,
          fieldApiName: 'Product2Id',
          required: true,
        }),
      ],
      [],
      countsOf(priced),
    );

    expect(sentOf(insert, 'PricebookEntry').map((r) => r['Id'])).toEqual(['priceOfWritten']);
    expect(result.objectOutcomes?.['PricebookEntry']).toMatchObject({
      written: 1,
      failed: 1,
      refusals: [
        {
          statusCode: 'PARENT_REFUSED',
          fields: ['Product2Id'],
          message: expect.stringContaining('the Product2 record its Product2Id names was refused'),
        },
      ],
    });
  });

  it('writes a child whose parent the target already held, linked to it', async () => {
    const ACCOUNT_18 = '001Fk00000AbCdEIAV';
    const insert = vi.fn<InsertFn>(async (name, records) =>
      name === 'Account'
        ? records.map((record, i) =>
            record['Id'] === 'accRefused'
              ? refused(
                  'DUPLICATE_VALUE',
                  `duplicate value found: Key__c duplicates value on record with id: ${ACCOUNT_18}`,
                )
              : { id: `AccT${i}`, success: true, errors: [] },
          )
        : written(...records.map((_, i) => `OppT${i}`)),
    );
    const deps = makeDeps({
      query: sourceOf(accountsAndDeals),
      insert,
      remapper: new RecordIdRemapper(),
      describeKeyPrefix: async () => '001',
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account', 'Opportunity'),
      [accountEdge],
      [],
      countsOf(accountsAndDeals),
    );

    expect(sentOf(insert, 'Opportunity')[0]['AccountId']).toBe(ACCOUNT_18);
    expect(result.objectOutcomes?.['Opportunity']).toMatchObject({ written: 3, failed: 0 });
  });

  it('holds back the children of the records it held back for a record type the running user cannot use', async () => {
    const CLOSED = '012Fk00000RtDeFIAV';
    // Both accounts on it: the object fails, and the deals under them are held.
    const onClosed = {
      Account: rows.Account.map((account) => ({ ...account, RecordTypeId: CLOSED })),
      Opportunity: rows.Opportunity,
    };
    const insert = vi.fn<InsertFn>(async (_name, records) =>
      written(...records.map((_, i) => `OppT${i}`)),
    );
    const deps = makeDeps({
      query: sourceOf(onClosed),
      insert,
      remapper: new RecordIdRemapper(),
      describeCreateableFields: async () => new Set(['Name', 'RecordTypeId', 'AccountId']),
      describeRecordTypes: async (name) =>
        name === 'Account'
          ? [
              {
                recordTypeId: CLOSED,
                developerName: 'Partner',
                name: 'Partner',
                available: false,
                active: true,
                master: false,
                defaultRecordTypeMapping: false,
              },
            ]
          : [],
      countRecordTypes: recordTypeCountsOf(onClosed),
      batchSize: 200,
    });

    const result = await new AutopilotExecutor(deps).execute(
      wavesOf('Account', 'Opportunity'),
      [accountEdge],
      [],
      countsOf(onClosed),
    );

    expect(sentOf(insert, 'Account')).toEqual([]);
    expect(result.failedObjects).toEqual(['Account']);
    expect(sentOf(insert, 'Opportunity').map((r) => r['Name'])).toEqual(['Deal C']);
    expect(result.objectOutcomes?.['Opportunity']).toMatchObject({
      written: 1,
      failed: 2,
      refusals: [
        expect.objectContaining({ statusCode: 'PARENT_REFUSED', fields: ['AccountId'], count: 2 }),
      ],
    });
  });
});

/**
 * The target in miniature, answering an insert record by record as Salesforce
 * answers one. A record goes in and is given an id of its own, unless a
 * lookup it sends names an id the org does not hold — refused
 * `INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY`, as an id read from another
 * org is — or a lookup it may not go without is empty — refused
 * `REQUIRED_FIELD_MISSING`, naming the field. A lookup it may go without, sent
 * empty, goes in empty: nothing in the answer says the record stands without
 * the record it pointed at in the source.
 *
 * Its lookups are the plan's edges: the field, and whether it is required.
 * Its record types, per object, are what its describe gives the running user:
 * a record sent on one the user may not use, or on an id the object has no
 * type of, is refused `INVALID_CROSS_REFERENCE_KEY` on `RecordTypeId`, which
 * names the id and not the reason, as Salesforce refuses it. An object given
 * none takes any record type.
 */
class MemoryTarget {
  /** The records the org holds, by object, each under the id it gave it. */
  readonly records = new Map<string, Record<string, unknown>[]>();
  /** Every id the org gave out. */
  private readonly ids = new Set<string>();
  private next = 0;

  constructor(
    private readonly edges: readonly AutopilotEdge[],
    private readonly recordTypes: Readonly<Record<string, readonly RecordTypeAvailability[]>> = {},
  ) {}

  /** The insert the run is given. */
  readonly insert = vi.fn<InsertFn>(async (objectApiName, records) =>
    records.map((record) => this.insertOne(objectApiName, record)),
  );

  /** The object's record types, as the describe gives them to the running user. */
  readonly describeRecordTypes = async (
    objectApiName: string,
  ): Promise<readonly RecordTypeAvailability[]> => this.recordTypes[objectApiName] ?? [];

  /** Its active record types, as `RECORD_TYPES_SOQL` reads them by name. */
  readonly query = vi.fn<SoqlQuery>(async (soql) =>
    soql.startsWith(RECORD_TYPES_SOQL)
      ? Object.entries(this.recordTypes).flatMap(([SobjectType, types]) =>
          types
            .filter((type) => type.active && !type.master)
            .map((type) => ({
              Id: type.recordTypeId,
              Name: type.name,
              DeveloperName: type.developerName,
              NamespacePrefix: null,
              SobjectType,
            })),
        )
      : [],
  );

  /** The records of an object the org holds. */
  of(objectApiName: string): Record<string, unknown>[] {
    return this.records.get(objectApiName) ?? [];
  }

  /** The id the org gave the record of an object whose `field` holds `value`. */
  idOf(objectApiName: string, field: string, value: unknown): unknown {
    return this.of(objectApiName).find((record) => record[field] === value)?.['Id'];
  }

  private insertOne(objectApiName: string, record: Record<string, unknown>): SaveOutcome {
    const types = this.recordTypes[objectApiName];
    const recordType = record['RecordTypeId'];
    if (types && typeof recordType === 'string') {
      const type = types.find((t) => t.recordTypeId.slice(0, 15) === recordType.slice(0, 15));
      if (!type?.available) {
        return refused(
          'INVALID_CROSS_REFERENCE_KEY',
          `Record Type ID: this ID value isn't valid for the user: ${recordType}`,
          ['RecordTypeId'],
        );
      }
    }
    const lookups = new Map<string, boolean>();
    for (const edge of this.edges.filter((e) => e.to === objectApiName)) {
      lookups.set(edge.fieldApiName, (lookups.get(edge.fieldApiName) ?? false) || edge.required);
    }
    for (const [field, required] of lookups) {
      const value = record[field];
      const empty = value === null || value === undefined || value === '';
      if (empty && required) {
        return refused('REQUIRED_FIELD_MISSING', `Required fields are missing: [${field}]`, [
          field,
        ]);
      }
      if (!empty && !this.ids.has(String(value))) {
        return refused(
          'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY',
          'insufficient access rights on cross-reference id',
        );
      }
    }
    const id = `${objectApiName.slice(0, 3)}M${String(this.next++).padStart(4, '0')}`;
    this.ids.add(id);
    const kept: Record<string, unknown> = { Id: id };
    for (const [field, value] of Object.entries(record)) {
      if (field !== 'Id' && field !== 'attributes') kept[field] = value;
    }
    this.records.set(objectApiName, [...this.of(objectApiName), kept]);
    return { id, success: true, errors: [] };
  }
}

describe('AutopilotExecutor — a record whose parent the run was to write and did not', () => {
  const accountEdge = makeEdge({
    from: 'Account' as ApiName,
    to: 'Opportunity' as ApiName,
    fieldApiName: 'AccountId',
  });
  const lineEdge = makeEdge({
    from: 'Opportunity' as ApiName,
    to: 'OpportunityLineItem' as ApiName,
    fieldApiName: 'OpportunityId',
    relationshipType: 'master_detail',
    required: true,
  });
  const edges = [accountEdge, lineEdge];
  const rows = {
    Account: [
      { Id: 'accA', Name: 'Acme' },
      { Id: 'accB', Name: 'Globex' },
    ],
    Opportunity: [
      { Id: 'oppA', Name: 'Deal A', AccountId: 'accA' },
      { Id: 'oppB', Name: 'Deal B', AccountId: 'accB' },
      { Id: 'oppAlone', Name: 'Deal C', AccountId: null },
    ],
    OpportunityLineItem: [
      { Id: 'lineA', Description: 'Line A', OpportunityId: 'oppA' },
      { Id: 'lineAlone', Description: 'Line C', OpportunityId: 'oppAlone' },
    ],
  };
  const plan = (): ExecutionPlan => wavesOf('Account', 'Opportunity', 'OpportunityLineItem');

  /** What the run says of a record whose parent's object the user skipped. */
  const skipped = (parent: string, field: string): string =>
    `the ${parent} record its ${field} names was not written: ${parent} was skipped in this ` +
    `run, and written without it this record would stand without its ${parent}.`;

  /** What the run says of a record whose parent's object the run failed to write. */
  const failed = (parent: string, field: string): string =>
    `the ${parent} record its ${field} names was not written: the run's write of ${parent} ` +
    `failed, and written without it this record would stand without its ${parent}.`;

  /** Every reason anything of the run was refused or held back for. */
  const codesOf = (result: ExecutionResult): string[] =>
    Object.values(result.objectOutcomes ?? {}).flatMap((outcome) =>
      outcome.refusals.map((refusal) => refusal.statusCode),
    );

  it('holds back the children of an object the user skipped, before their write, and says so', async () => {
    // Sent, each went in with its account emptied by the remapper: the
    // target took them, and nothing said they stood without their account.
    const target = new MemoryTarget(edges);
    const executor = new AutopilotExecutor(
      makeDeps({
        query: sourceOf(rows),
        insert: target.insert,
        remapper: new RecordIdRemapper(),
        batchSize: 200,
      }),
    );
    executor.skip('Account');

    const result = await executor.execute(plan(), edges, [], countsOf(rows));

    expect(target.of('Account')).toEqual([]);
    expect(target.of('Opportunity').map((r) => r['Name'])).toEqual(['Deal C']);
    expect(result.objectOutcomes?.['Opportunity']).toEqual({
      written: 1,
      linked: 0,
      failed: 2,
      refusals: [
        {
          statusCode: 'PARENT_NOT_WRITTEN',
          fields: ['AccountId'],
          count: 2,
          message: skipped('Account', 'AccountId'),
        },
      ],
    });
    // Under a held-back deal, its line is held back in turn; the other goes.
    expect(target.of('OpportunityLineItem').map((r) => r['Description'])).toEqual(['Line C']);
    expect(result.objectOutcomes?.['OpportunityLineItem']).toMatchObject({
      written: 1,
      failed: 1,
      refusals: [expect.objectContaining({ statusCode: 'PARENT_REFUSED', count: 1 })],
    });
    expect(result.totalFailure).toBe(3);
    expect(result.skippedObjects).toEqual(['Account']);
  });

  it('sends nothing of a record that may not go without the parent the user skipped', async () => {
    // Sent with its required lookup emptied, every line was refused by the
    // target: REQUIRED_FIELD_MISSING, a call spent for nothing, and a reason
    // that sent the user looking at the line rather than the skip.
    const target = new MemoryTarget(edges);
    const executor = new AutopilotExecutor(
      makeDeps({
        query: sourceOf(rows),
        insert: target.insert,
        remapper: new RecordIdRemapper(),
        batchSize: 200,
      }),
    );
    executor.skip('Opportunity');
    const failedNodes: AutopilotNodeFailedEvent[] = [];
    executor.on('node-failed', (event) => failedNodes.push(event));

    const result = await executor.execute(plan(), edges, [], countsOf(rows));

    expect(target.insert.mock.calls.map(([object]) => object)).toEqual(['Account']);
    expect(result.objectOutcomes?.['OpportunityLineItem']).toEqual({
      written: 0,
      linked: 0,
      failed: 2,
      refusals: [
        {
          statusCode: 'PARENT_NOT_WRITTEN',
          fields: ['OpportunityId'],
          count: 2,
          message: skipped('Opportunity', 'OpportunityId'),
        },
      ],
    });
    expect(result.failedObjects).toEqual(['OpportunityLineItem']);
    expect(result.nodeErrors?.['OpportunityLineItem']).toBe(
      `PARENT_NOT_WRITTEN: ${skipped('Opportunity', 'OpportunityId')}`,
    );
    expect(failedNodes.map((event) => [event.objectApiName, event.failureCount])).toEqual([
      ['OpportunityLineItem', 2],
    ]);
    expect(codesOf(result)).not.toContain('REQUIRED_FIELD_MISSING');
  });

  it('holds back a record of a cycle written before the parent the user skipped', async () => {
    // An account needs its contact at insert, so the contact goes first in
    // their wave: the skip of the accounts is known by then.
    const contactEdge = makeEdge({
      from: 'Account' as ApiName,
      to: 'Contact' as ApiName,
      fieldApiName: 'AccountId',
    });
    const primaryEdge = makeEdge({
      from: 'Contact' as ApiName,
      to: 'Account' as ApiName,
      fieldApiName: 'Primary_Contact__c',
      required: true,
    });
    const cycle = {
      Account: [{ Id: 'accA', Name: 'Acme', Primary_Contact__c: 'conA' }],
      Contact: [
        { Id: 'conA', LastName: 'Ada', AccountId: 'accA' },
        { Id: 'conAlone', LastName: 'Bea', AccountId: null },
      ],
    };
    const target = new MemoryTarget([contactEdge, primaryEdge]);
    const executor = new AutopilotExecutor(
      makeDeps({
        query: sourceOf(cycle),
        insert: target.insert,
        remapper: new RecordIdRemapper(),
        batchSize: 200,
      }),
    );
    executor.skip('Account');

    const result = await executor.execute(
      makePlan([{ order: 0, objects: ['Account', 'Contact'], dependsOn: [] }]),
      [contactEdge, primaryEdge],
      [],
      countsOf(cycle),
    );

    expect(target.of('Contact').map((r) => r['LastName'])).toEqual(['Bea']);
    expect(result.objectOutcomes?.['Contact']?.refusals).toEqual([
      {
        statusCode: 'PARENT_NOT_WRITTEN',
        fields: ['AccountId'],
        count: 1,
        message: skipped('Account', 'AccountId'),
      },
    ]);
  });

  it('holds back the children of the records a failed write never wrote, and writes those it did', async () => {
    // The first page of deals went in; the read of the second threw. Sent,
    // the line of the deal never written was refused for its empty lookup.
    const read = sourceOf(rows);
    const query = vi.fn<QueryFn>(async (objectApiName, afterId, limit) => {
      if (objectApiName === 'Opportunity' && afterId !== undefined) {
        throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
      }
      return read(objectApiName, afterId, limit);
    });
    const target = new MemoryTarget(edges);
    const executor = new AutopilotExecutor(
      makeDeps({ query, insert: target.insert, remapper: new RecordIdRemapper(), batchSize: 2 }),
    );

    const result = await executor.execute(plan(), edges, [], countsOf(rows));

    expect(result.failedObjects).toContain('Opportunity');
    expect(target.of('Opportunity').map((r) => r['Name'])).toEqual(['Deal A', 'Deal B']);
    expect(target.of('OpportunityLineItem')).toEqual([
      expect.objectContaining({
        Description: 'Line A',
        OpportunityId: target.idOf('Opportunity', 'Name', 'Deal A'),
      }),
    ]);
    expect(result.objectOutcomes?.['OpportunityLineItem']).toEqual({
      written: 1,
      linked: 0,
      failed: 1,
      refusals: [
        {
          statusCode: 'PARENT_NOT_WRITTEN',
          fields: ['OpportunityId'],
          count: 1,
          message: failed('Opportunity', 'OpportunityId'),
        },
      ],
    });
    expect(codesOf(result)).not.toContain('REQUIRED_FIELD_MISSING');
  });

  it('counts what a write that threw part way wrote: the node fails with the error, and the run is partial', async () => {
    // The two deals of the first page went in, and the read of the second
    // threw. Counted nowhere, they left a run that said it wrote no deal: an
    // audit at 0 created, and a run that wrote nothing else read as a failure.
    const read = sourceOf(rows);
    const query = vi.fn<QueryFn>(async (objectApiName, afterId, limit) => {
      if (objectApiName === 'Opportunity' && afterId !== undefined) {
        throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
      }
      return read(objectApiName, afterId, limit);
    });
    const target = new MemoryTarget(edges);
    const executor = new AutopilotExecutor(
      makeDeps({ query, insert: target.insert, remapper: new RecordIdRemapper(), batchSize: 2 }),
    );
    const failedNodes: AutopilotNodeFailedEvent[] = [];
    executor.on('node-failed', (event) => failedNodes.push(event));

    const result = await executor.execute(plan(), edges, [], countsOf(rows));

    expect(target.of('Opportunity')).toHaveLength(2);
    expect(result.objectOutcomes?.['Opportunity']).toEqual({
      written: 2,
      linked: 0,
      failed: 0,
      refusals: [],
      // The deal of the page that was not read.
      notSent: 1,
      threw: 'QUERY_TIMEOUT: Your query request was running for too long.',
    });
    // Two accounts, two deals and the line under the first.
    expect(result.totalSuccess).toBe(5);
    expect(result.failedObjects).toEqual(['Opportunity']);
    expect(result.nodeErrors?.['Opportunity']).toBe(
      'QUERY_TIMEOUT: Your query request was running for too long.',
    );
    expect(
      failedNodes.map((event) => [event.objectApiName, event.partialSuccessCount, event.errors[0]]),
    ).toEqual([['Opportunity', 2, 'QUERY_TIMEOUT: Your query request was running for too long.']]);
    expect(autopilotRunStatus(result)).toBe('partial');
  });

  it('says a run whose one object threw after its first page partial, never a run that wrote nothing', async () => {
    // One object of five records, two a call: the first call went in, the
    // insert of the second threw. The run had written two records.
    const leads = { Lead: [1, 2, 3, 4, 5].map((n) => ({ Id: `led${n}`, LastName: `L${n}` })) };
    const target = new MemoryTarget([]);
    let calls = 0;
    const insert = vi.fn<InsertFn>(async (objectApiName, records) => {
      calls++;
      if (calls === 2) throw new Error('UNABLE_TO_LOCK_ROW: unable to obtain exclusive access');
      return target.insert(objectApiName, records);
    });
    const executor = new AutopilotExecutor(
      makeDeps({ query: sourceOf(leads), insert, remapper: new RecordIdRemapper(), batchSize: 2 }),
    );

    const result = await executor.execute(wavesOf('Lead'), [], [], countsOf(leads));

    expect(target.of('Lead')).toHaveLength(2);
    expect(result).toMatchObject({ totalSuccess: 2, totalFailure: 0, failedObjects: ['Lead'] });
    expect(result.objectOutcomes?.['Lead']).toMatchObject({ written: 2, failed: 0 });
    expect(autopilotRunStatus(result)).toBe('partial');
  });

  it('sends nothing under a parent a stop cut short: its children are among what the stop never sent', async () => {
    // The stop comes as the first page of deals is answered. Nothing is
    // written after it, so no line goes without its deal: each is counted
    // among the records the stop kept from the target, and nothing more.
    const controller = new AbortController();
    const target = new MemoryTarget(edges);
    const insert = vi.fn<InsertFn>(async (objectApiName, records) => {
      if (objectApiName === 'Opportunity') controller.abort();
      return target.insert(objectApiName, records);
    });
    const executor = new AutopilotExecutor(
      makeDeps({ query: sourceOf(rows), insert, remapper: new RecordIdRemapper(), batchSize: 2 }),
    );

    const result = await executor.execute(plan(), edges, [], countsOf(rows), controller.signal);

    expect(target.of('OpportunityLineItem')).toEqual([]);
    expect(result.stoppedObjects).toEqual(['Opportunity', 'OpportunityLineItem']);
    expect(result.objectOutcomes?.['Opportunity']).toMatchObject({ written: 2, notSent: 1 });
    expect(result.objectOutcomes?.['OpportunityLineItem']).toEqual({
      written: 0,
      linked: 0,
      failed: 0,
      refusals: [],
      notSent: 2,
    });
    expect(codesOf(result)).toEqual([]);
  });

  it('writes the children of a parent it wrote, each pointing at its copy, beside an object the user skipped', async () => {
    // The leads the user skipped are no parent of these: nothing else changes.
    const withLeads = { ...rows, Lead: [{ Id: 'leadA', LastName: 'Lee' }] };
    const target = new MemoryTarget(edges);
    const executor = new AutopilotExecutor(
      makeDeps({
        query: sourceOf(withLeads),
        insert: target.insert,
        remapper: new RecordIdRemapper(),
        batchSize: 200,
      }),
    );
    executor.skip('Lead');

    const result = await executor.execute(
      wavesOf('Account', 'Lead', 'Opportunity', 'OpportunityLineItem'),
      edges,
      [],
      countsOf(withLeads),
    );

    expect(target.of('Opportunity').map((r) => [r['Name'], r['AccountId']])).toEqual([
      ['Deal A', target.idOf('Account', 'Name', 'Acme')],
      ['Deal B', target.idOf('Account', 'Name', 'Globex')],
      ['Deal C', null],
    ]);
    expect(target.of('OpportunityLineItem').map((r) => r['OpportunityId'])).toEqual([
      target.idOf('Opportunity', 'Name', 'Deal A'),
      target.idOf('Opportunity', 'Name', 'Deal C'),
    ]);
    expect(result.totalFailure).toBe(0);
    expect(codesOf(result)).toEqual([]);
  });

  it('leaves as it was a lookup at an object the plan does not hold, beside a parent the user skipped', async () => {
    // A task's WhatId may point at an account or an opportunity: the plan
    // holds the accounts alone, so it has one edge for it. A task read with
    // an opportunity there names no account, and goes as it went before, the
    // remapper emptying what no copy stands for; one read with an account is
    // held back with the accounts the user skipped. Its campaign, an object
    // the plan does not hold at all, is left to the target's default.
    const whatEdge = makeEdge({
      from: 'Account' as ApiName,
      to: 'Task' as ApiName,
      fieldApiName: 'WhatId',
    });
    const tasks = {
      Account: rows.Account,
      Task: [
        { Id: 'tskOpp', Subject: 'On a deal', WhatId: '006SRC000000001AAA' },
        { Id: 'tskAcc', Subject: 'On an account', WhatId: '001SRC000000001AAA' },
        { Id: 'tskCmp', Subject: 'On a campaign', WhatId: null, Campaign__c: '701SRC000000001AAA' },
      ],
    };
    const target = new MemoryTarget([]);
    const executor = new AutopilotExecutor(
      makeDeps({
        query: sourceOf(tasks),
        insert: target.insert,
        remapper: new RecordIdRemapper(),
        describeLookups: async (name) =>
          name === 'Task'
            ? [lookup('WhatId', ['Account', 'Opportunity']), lookup('Campaign__c', ['Campaign'])]
            : [],
        describeKeyPrefix: async (name) => (name === 'Account' ? '001' : '00T'),
        batchSize: 200,
      }),
    );
    executor.skip('Account');

    const result = await executor.execute(
      wavesOf('Account', 'Task'),
      [whatEdge],
      [],
      countsOf(tasks),
    );

    expect(target.of('Task').map((r) => [r['Subject'], r['WhatId']])).toEqual([
      ['On a deal', null],
      ['On a campaign', null],
    ]);
    expect(result.objectOutcomes?.['Task']).toEqual({
      written: 2,
      linked: 0,
      failed: 1,
      refusals: [
        {
          statusCode: 'PARENT_NOT_WRITTEN',
          fields: ['WhatId'],
          count: 1,
          message: skipped('Account', 'WhatId'),
        },
      ],
      leftToDefault: [{ field: 'Campaign__c', count: 1 }],
    });
  });
});

describe('AutopilotExecutor — a record on a record type the running user cannot use in the target', () => {
  // Run between two orgs, one opportunity of 27 on a type closed to the
  // running user in the target held back all 27 — every one counted refused,
  // nothing written — and every line under them.
  /** One record type of each org per name, under ids of their own. */
  const SOURCE = {
    open: '012SRC00000OpenAAA',
    hidden: '012SRC00000HidEAAA',
    partner: '012SRC00000PrtnAAA',
  };
  const TARGET = {
    open: '012TGT00000OpenAAA',
    hidden: '012TGT00000HidEAAA',
    partner: '012TGT00000PrtnAAA',
  };

  /** A record type of Opportunity, as a describe gives it to the running user. */
  function type(
    recordTypeId: string,
    developerName: string,
    name: string,
    available: boolean,
  ): RecordTypeAvailability {
    return {
      recordTypeId,
      developerName,
      name,
      available,
      active: true,
      master: false,
      defaultRecordTypeMapping: developerName === 'Open_Deal',
    };
  }

  /** Each org's Opportunity types: in the target, two of the three are closed to the user. */
  const sourceTypes = [
    type(SOURCE.open, 'Open_Deal', 'Open deal', true),
    type(SOURCE.hidden, 'Hidden_Deal', 'Hidden deal', true),
    type(SOURCE.partner, 'Partner_Deal', 'Partner deal', true),
  ];
  const targetTypes = [
    type(TARGET.open, 'Open_Deal', 'Open deal', true),
    type(TARGET.hidden, 'Hidden_Deal', 'Hidden deal', false),
    type(TARGET.partner, 'Partner_Deal', 'Partner deal', false),
  ];

  const accountEdge = makeEdge({
    from: 'Account' as ApiName,
    to: 'Opportunity' as ApiName,
    fieldApiName: 'AccountId',
  });
  const lineEdge = makeEdge({
    from: 'Opportunity' as ApiName,
    to: 'OpportunityLineItem' as ApiName,
    fieldApiName: 'OpportunityId',
    relationshipType: 'master_detail',
    required: true,
  });

  /** What the run says of the records held back for one closed type. */
  const closedTo = (count: number, developerName: string, name: string): string =>
    `${count} Opportunity record${count === 1 ? ' uses' : 's use'} record type ` +
    `${developerName} (${name}), which the running user cannot use in the target org. Give ` +
    `the running user access to record type ${developerName} on Opportunity.`;

  /** Every reason anything of the run was refused or held back for. */
  const codesOf = (result: ExecutionResult): string[] =>
    Object.values(result.objectOutcomes ?? {}).flatMap((outcome) =>
      outcome.refusals.map((refusal) => refusal.statusCode),
    );

  /**
   * Run `rows` from a source holding them into a target in miniature, both
   * answering for their record types as Salesforce does: the target's
   * describe, both orgs' types by name, the source's count per type.
   */
  async function copy(
    rows: Record<string, Record<string, unknown>[]>,
    edges: readonly AutopilotEdge[],
    skip: readonly string[] = [],
  ): Promise<{ result: ExecutionResult; target: MemoryTarget }> {
    const target = new MemoryTarget(edges, { Opportunity: targetTypes });
    const source = new MemoryTarget([], { Opportunity: sourceTypes });
    const executor = new AutopilotExecutor(
      makeDeps({
        query: sourceOf(rows),
        insert: target.insert,
        remapper: new RecordIdRemapper(),
        querySource: source.query,
        queryTarget: target.query,
        describeCreateableFields: async () =>
          new Set(['Name', 'RecordTypeId', 'AccountId', 'OpportunityId', 'Description']),
        describeRecordTypes: target.describeRecordTypes,
        countRecordTypes: recordTypeCountsOf(rows),
        // Pages of two: the records held back are counted across them.
        batchSize: 2,
      }),
    );
    for (const name of skip) executor.skip(name);
    const result = await executor.execute(
      wavesOf(...Object.keys(rows)),
      [...edges],
      [],
      countsOf(rows),
    );
    return { result, target };
  }

  const deals = {
    Opportunity: [
      { Id: 'oppOpen1', Name: 'Open one', RecordTypeId: SOURCE.open },
      { Id: 'oppHidden1', Name: 'Hidden one', RecordTypeId: SOURCE.hidden },
      { Id: 'oppMaster', Name: 'On the master', RecordTypeId: null },
      { Id: 'oppPartner', Name: 'Partner one', RecordTypeId: SOURCE.partner },
      { Id: 'oppHidden2', Name: 'Hidden two', RecordTypeId: SOURCE.hidden },
      { Id: 'oppOpen2', Name: 'Open two', RecordTypeId: SOURCE.open },
    ],
    OpportunityLineItem: [
      { Id: 'lineOfHidden', Description: 'Under hidden', OpportunityId: 'oppHidden1' },
      { Id: 'lineOfOpen', Description: 'Under open', OpportunityId: 'oppOpen1' },
    ],
  };

  it('writes the records on a type the user may use and holds back alone each one on a type they may not, counted per type with what to change', async () => {
    const { result, target } = await copy(deals, [lineEdge]);

    // The others go, each on the target's type of the same name.
    expect(target.of('Opportunity').map((r) => [r['Name'], r['RecordTypeId']])).toEqual([
      ['Open one', TARGET.open],
      ['On the master', undefined],
      ['Open two', TARGET.open],
    ]);
    expect(result.objectOutcomes?.['Opportunity']).toEqual({
      written: 3,
      linked: 0,
      failed: 3,
      refusals: [
        {
          statusCode: 'RECORD_TYPE_UNAVAILABLE',
          fields: ['RecordTypeId'],
          count: 2,
          message: closedTo(2, 'Hidden_Deal', 'Hidden deal'),
        },
        {
          statusCode: 'RECORD_TYPE_UNAVAILABLE',
          fields: ['RecordTypeId'],
          count: 1,
          message: closedTo(1, 'Partner_Deal', 'Partner deal'),
        },
      ],
      // The one on Master went in without a type, which the run says.
      recordTypeGiven: expect.objectContaining({ rows: 1, why: { masterInSource: 1 } }),
    });
    expect(result.completedObjects).toContain('Opportunity');
    expect(result.failedObjects).toEqual([]);
    // Held back before their write: none was sent for the target to refuse.
    expect(codesOf(result)).not.toContain('INVALID_CROSS_REFERENCE_KEY');
  });

  it('holds back the records under one it held back for its record type, and writes those under the others', async () => {
    const { result, target } = await copy(deals, [lineEdge]);

    expect(target.of('OpportunityLineItem')).toEqual([
      {
        Id: expect.any(String),
        Description: 'Under open',
        OpportunityId: target.idOf('Opportunity', 'Name', 'Open one'),
      },
    ]);
    expect(result.objectOutcomes?.['OpportunityLineItem']).toEqual({
      written: 1,
      linked: 0,
      failed: 1,
      refusals: [
        {
          statusCode: 'PARENT_REFUSED',
          fields: ['OpportunityId'],
          count: 1,
          message:
            'the Opportunity record its OpportunityId names was refused in this run, and ' +
            'written without it this record would stand without its Opportunity.',
        },
      ],
    });
    expect(codesOf(result)).not.toContain('REQUIRED_FIELD_MISSING');
  });

  it('fails an object whose every record is on a type the user may not use, nothing of it written, and holds back what is under it', async () => {
    const allHidden = {
      Opportunity: [
        { Id: 'oppHidden1', Name: 'Hidden one', RecordTypeId: SOURCE.hidden },
        { Id: 'oppHidden2', Name: 'Hidden two', RecordTypeId: SOURCE.hidden },
        { Id: 'oppHidden3', Name: 'Hidden three', RecordTypeId: SOURCE.hidden },
      ],
      OpportunityLineItem: deals.OpportunityLineItem.slice(0, 1),
    };

    const { result, target } = await copy(allHidden, [lineEdge]);

    expect(target.insert).not.toHaveBeenCalled();
    expect(result.failedObjects).toEqual(['Opportunity', 'OpportunityLineItem']);
    expect(result.nodeErrors?.['Opportunity']).toBe(
      `RECORD_TYPE_UNAVAILABLE: ${closedTo(3, 'Hidden_Deal', 'Hidden deal')}`,
    );
    expect(result.objectOutcomes?.['Opportunity']).toMatchObject({
      written: 0,
      failed: 3,
      refusals: [expect.objectContaining({ statusCode: 'RECORD_TYPE_UNAVAILABLE', count: 3 })],
    });
    expect(result.objectOutcomes?.['OpportunityLineItem']).toMatchObject({
      written: 0,
      failed: 1,
      refusals: [expect.objectContaining({ statusCode: 'PARENT_REFUSED', count: 1 })],
    });
    expect(result.totalFailure).toBe(4);
  });

  it('holds back a record on such a type for its type, whatever its parent: under an account the user skipped, the others for the account', async () => {
    // The fault is the record's own, and still there once the account is
    // copied; what it needs is a change in the target.
    const withAccounts = {
      Account: [{ Id: 'accA', Name: 'Acme' }],
      Opportunity: [
        { Id: 'oppHidden', Name: 'Hidden', AccountId: 'accA', RecordTypeId: SOURCE.hidden },
        { Id: 'oppOpen1', Name: 'Open one', AccountId: 'accA', RecordTypeId: SOURCE.open },
        { Id: 'oppOpen2', Name: 'Open two', AccountId: 'accA', RecordTypeId: null },
        { Id: 'oppAlone', Name: 'Alone', AccountId: null, RecordTypeId: SOURCE.open },
      ],
    };

    const { result, target } = await copy(withAccounts, [accountEdge], ['Account']);

    expect(target.of('Opportunity').map((r) => r['Name'])).toEqual(['Alone']);
    expect(
      result.objectOutcomes?.['Opportunity']?.refusals.map((r) => [
        r.statusCode,
        r.fields,
        r.count,
      ]),
    ).toEqual([
      ['PARENT_NOT_WRITTEN', ['AccountId'], 2],
      ['RECORD_TYPE_UNAVAILABLE', ['RecordTypeId'], 1],
    ]);
  });
});

describe('AutopilotExecutor — emails and phone numbers', () => {
  /** The target's Contact, as its describe gives the neutralizer its fields. */
  const describeFields = vi.fn(async () => [
    { name: 'LastName', type: 'string', queryable: true, createable: true, isReference: false },
    {
      name: 'Email',
      type: 'email',
      length: 80,
      queryable: true,
      createable: true,
      isReference: false,
    },
    {
      name: 'Phone',
      type: 'phone',
      length: 40,
      queryable: true,
      createable: true,
      isReference: false,
    },
  ]);

  async function runContacts(options?: {
    keepContactPoints?: boolean;
  }): Promise<{ sent: Record<string, unknown>[]; contactPoints: unknown }> {
    const deps = makeDeps({ describeFields });
    vi.mocked(deps.query).mockResolvedValueOnce([
      { Id: 'src1', LastName: 'Doe', Email: 'jane@acme.com', Phone: '+1 415 555 0100' },
    ]);
    vi.mocked(deps.insert).mockResolvedValueOnce(written('tgt1'));
    const plan = makePlan([{ order: 0, objects: ['Contact'], dependsOn: [] }], 1);

    const result = await new AutopilotExecutor(deps).execute(
      plan,
      [],
      [],
      new Map([['Contact', 1]]),
      undefined,
      new Map(),
      options,
    );

    const sent = vi.mocked(deps.insert).mock.calls[0][1] as Record<string, unknown>[];
    return { sent, contactPoints: result.contactPoints };
  }

  it('neutralizes them by default before it writes, and says so on its result', async () => {
    // "None — No anonymization — transfer data as-is" was the default of the
    // compliance step: a run copied real people into the sandbox.
    const { sent, contactPoints } = await runContacts();

    expect(sent[0].Email).toBe('jane@acme.com.invalid');
    // In the layout of the number it replaces.
    expect(String(sent[0].Phone)).toMatch(/^\+3 363 998 \d{4}$/);
    expect(sent[0].LastName).toBe('Doe');
    expect(contactPoints).toMatchObject({ neutralized: true, values: 2 });
  });

  describe('and a number the target holds unique', () => {
    const HELD = '003Fk00000MnOpQIAV';
    const FICTIONAL = '+33 6 39 98 12 34';

    /** One contact read as `source`, refused on its phone for a contact named `heldName`, a task under it. */
    async function refusedOnItsPhone(
      source: Record<string, unknown>,
      heldName: string,
      options: { keepContactPoints?: boolean; rename?: string } = {},
    ) {
      const asked: string[] = [];
      const deps = makeDeps({
        describeFields,
        query: sourceOf({
          Contact: [{ Id: 'src1', ...source }],
          Task: [{ Id: 'task1', WhoId: 'src1' }],
        }),
        remapper: new RecordIdRemapper(),
        batchSize: 200,
        describeKeyPrefix: async (name) => (name === 'Contact' ? '003' : '00T'),
        queryTarget: async (soql) => {
          asked.push(soql);
          return soql.includes('FROM Contact') ? [{ Id: HELD, LastName: heldName }] : [];
        },
      });
      const { rename } = options;
      if (rename !== undefined) {
        vi.mocked(deps.anonymizer.anonymize).mockImplementation((records) => {
          for (const record of records) if ('LastName' in record) record['LastName'] = rename;
          return records;
        });
      }
      vi.mocked(deps.insert).mockImplementation(async (object, records) =>
        object === 'Contact'
          ? [
              refused(
                'DUPLICATE_VALUE',
                `duplicate value found: Phone duplicates value on record with id: ${HELD}`,
              ),
            ]
          : records.map((_, n) => ({ id: `00T${n}`, success: true, errors: [] })),
      );
      const result = await new AutopilotExecutor(deps).execute(
        wavesOf('Contact', 'Task'),
        [makeEdge({ from: 'Contact' as ApiName, to: 'Task' as ApiName, fieldApiName: 'WhoId' })],
        [],
        new Map([
          ['Contact', 1],
          ['Task', 1],
        ]),
        undefined,
        new Map(),
        options,
      );
      const task = vi.mocked(deps.insert).mock.calls.find(([object]) => object === 'Task');
      return {
        asked: asked.filter((soql) => soql.includes('FROM Contact')),
        under: task?.[1][0]['WhoId'],
        outcome: result.objectOutcomes?.['Contact'],
      };
    }

    it('links a contact read with a number kept for fiction only to the record of its own name', async () => {
      const read = { LastName: 'Doe', Phone: FICTIONAL };

      const itsOwn = await refusedOnItsPhone(read, 'Doe');
      const anothers = await refusedOnItsPhone(read, 'Roe');

      expect(itsOwn.under).toBe(HELD);
      expect(itsOwn.outcome).toMatchObject({ linked: 1, failed: 0 });
      expect(itsOwn.asked).toEqual([
        `SELECT Id, FirstName, LastName FROM Contact WHERE Id IN ('${HELD}')`,
      ]);
      expect(anothers.under).toBeUndefined();
      expect(anothers.outcome).toMatchObject({ linked: 0, failed: 1 });
      const said = anothers.outcome?.refusals[0].message ?? '';
      expect(said).toContain(fictionalNumberNote(['Phone'], 'other'));
      expect(said).toContain('give it another number in the source, or make Phone not unique');
      expect(said).not.toContain('Roe');
    });

    it('says that the name it replaces tells nothing, and links by the name read where the target holds it', async () => {
      const read = { LastName: 'Doe', Phone: FICTIONAL };

      const again = await refusedOnItsPhone(read, 'Drawn before', { rename: 'Drawn now' });
      const asRead = await refusedOnItsPhone(read, 'Doe', { rename: 'Drawn now' });

      expect(again.under).toBeUndefined();
      expect(again.outcome?.refusals[0].message).toContain(
        fictionalNumberNote(['Phone'], 'replaced'),
      );
      expect(asRead.under).toBe(HELD);
    });

    it('never links a contact by a number the run drew, and links it by the one it kept', async () => {
      const real = { LastName: 'Doe', Phone: '+1 415 555 0100' };

      const drawn = await refusedOnItsPhone(real, 'Doe');
      const kept = await refusedOnItsPhone(real, 'Roe', { keepContactPoints: true });

      expect(drawn.under).toBeUndefined();
      expect(drawn.outcome?.refusals[0].message).toContain(notLinkedNote('Phone', 'contact-point'));
      expect(drawn.outcome?.refusals[0].message).toContain('--keep-contact-points');
      expect(kept.under).toBe(HELD);
      expect([...drawn.asked, ...kept.asked]).toEqual([]);
    });
  });

  it('writes them as read for a run told to keep them', async () => {
    const { sent, contactPoints } = await runContacts({ keepContactPoints: true });

    expect(sent[0].Email).toBe('jane@acme.com');
    expect(sent[0].Phone).toBe('+1 415 555 0100');
    expect(contactPoints).toBeUndefined();
  });

  /**
   * A target whose format rules judge each record as an org would: an address
   * must end in two to four letters, a phone must hold `+`, `(` and `)` — or,
   * with `everyPhone`, no phone is taken at all. Each call's records are kept.
   */
  function formatRuleInsert(everyPhone = false) {
    const calls: Record<string, unknown>[][] = [];
    const insert: InsertFn = async (_object, records) => {
      calls.push(records.map((r) => ({ ...r })));
      return records.map((record, i): SaveOutcome => {
        const fields: string[] = [];
        const email = record.Email;
        if (typeof email === 'string' && !/\.[A-Za-z]{2,4}$/.test(email)) fields.push('Email');
        const phone = record.Phone;
        if (typeof phone === 'string' && (everyPhone || !/^\+.*\(.*\)/.test(phone))) {
          fields.push('Phone');
        }
        if (fields.length === 0) return { id: `003T${i}`, success: true, errors: [] };
        const details = fields.map((field) => ({
          statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
          message: `${field} format`,
          fields: [field],
        }));
        return {
          id: '',
          success: false,
          errors: details.map((d) => `${d.statusCode}: ${d.message}`),
          errorDetails: details,
        };
      });
    };
    return { insert, calls };
  }

  async function runAgainst(
    insert: InsertFn,
    options?: { keepContactPoints?: boolean },
    fields: AutopilotExecutorDeps['describeFields'] = describeFields,
  ) {
    const deps = makeDeps({ describeFields: fields, insert });
    vi.mocked(deps.query).mockResolvedValueOnce([
      { Id: 'src1', LastName: 'Doe', Email: 'jane@acme.com', Phone: '+1 415 555 0100' },
    ]);
    const plan = makePlan([{ order: 0, objects: ['Contact'], dependsOn: [] }], 1);
    return new AutopilotExecutor(deps).execute(
      plan,
      [],
      [],
      new Map([['Contact', 1]]),
      undefined,
      new Map(),
      options,
    );
  }

  it('writes a contact a format rule refused with an email and a phone in other forms that reach no one', async () => {
    // Run into a client sandbox, its rules refused the address under .invalid
    // and the fictional phone, and the contact was not written.
    const target = formatRuleInsert();

    const result = await runAgainst(target.insert);

    expect(result.objectOutcomes?.['Contact']).toMatchObject({ written: 1, failed: 0 });
    const last = target.calls.at(-1)?.[0] ?? {};
    expect(last.Email).toBe('jane@acme.com.test');
    expect(String(last.Phone)).toMatch(/^\+33 \(0\)6 39 98 \d{2} \d{2}$/);
    expect(result.contactPoints?.refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Email', kind: 'email', otherForm: 1, withoutField: 0 },
      { objectApiName: 'Contact', field: 'Phone', kind: 'phone', otherForm: 1, withoutField: 0 },
    ]);
  });

  it('writes the contact without its phone once every form of it is refused, and says so', async () => {
    const target = formatRuleInsert(true);

    const result = await runAgainst(target.insert);

    expect(result.objectOutcomes?.['Contact']).toMatchObject({ written: 1, failed: 0 });
    expect(target.calls).toHaveLength(5);
    expect(target.calls[4][0]).not.toHaveProperty('Phone');
    expect(result.contactPoints?.refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Email', kind: 'email', otherForm: 1, withoutField: 0 },
      { objectApiName: 'Contact', field: 'Phone', kind: 'phone', otherForm: 0, withoutField: 1 },
    ]);
  });

  it('writes the contact without an address the target takes in no form, and says so', async () => {
    const detail = {
      statusCode: 'INVALID_EMAIL_ADDRESS',
      message: 'invalid email address',
      fields: ['Email'],
    };
    const calls: Record<string, unknown>[] = [];

    const result = await runAgainst(async (_object, records) =>
      records.map((record, i): SaveOutcome => {
        calls.push({ ...record });
        return 'Email' in record
          ? {
              id: '',
              success: false,
              errors: [`${detail.statusCode}: ${detail.message}`],
              errorDetails: [detail],
            }
          : { id: `003T${i}`, success: true, errors: [] };
      }),
    );

    expect(calls).toHaveLength(2);
    expect(calls[1]).not.toHaveProperty('Email');
    expect(calls[1].Phone).toBe(calls[0].Phone);
    expect(result.objectOutcomes?.['Contact']).toMatchObject({ written: 1, failed: 0 });
    expect(result.contactPoints?.refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Email', kind: 'email', otherForm: 0, withoutField: 1 },
    ]);
  });

  describe('a contact written as read whose address the target takes for none', () => {
    const invalid: SaveOutcome = {
      id: '',
      success: false,
      errors: ['INVALID_EMAIL_ADDRESS: Email: invalid email address: jane@acme.com'],
      errorDetails: [
        {
          statusCode: 'INVALID_EMAIL_ADDRESS',
          message: 'Email: invalid email address: jane@acme.com',
          fields: ['Email'],
        },
      ],
    };
    /** An org that refuses the contact while it holds an address, its calls kept. */
    function takesNoAddress() {
      const calls: Record<string, unknown>[] = [];
      const insert: InsertFn = async (_object, records) =>
        records.map((record, i): SaveOutcome => {
          calls.push({ ...record });
          return 'Email' in record ? invalid : { id: `003T${i}`, success: true, errors: [] };
        });
      return { calls, insert };
    }

    it('goes in without it, the field and the refusal said, and not the address', async () => {
      const target = takesNoAddress();

      const result = await runAgainst(target.insert, { keepContactPoints: true });

      expect(target.calls).toHaveLength(2);
      expect(target.calls[1]).toMatchObject({ LastName: 'Doe', Phone: '+1 415 555 0100' });
      expect(target.calls[1]).not.toHaveProperty('Email');
      expect(result.objectOutcomes?.['Contact']).toMatchObject({
        written: 1,
        failed: 0,
        writtenWithoutFields: {
          rows: 1,
          fields: [
            {
              field: 'Email',
              refusedBy: 'invalid-email',
              reason: 'INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>',
              rows: 1,
            },
          ],
        },
      });
    });

    it('stays refused, its field named, when the target requires the address', async () => {
      const target = takesNoAddress();

      const result = await runAgainst(target.insert, { keepContactPoints: true }, async () =>
        (await describeFields()).map((field) =>
          field.name === 'Email' ? { ...field, nillable: false } : field,
        ),
      );

      expect(target.calls).toHaveLength(1);
      expect(result.objectOutcomes?.['Contact']).toMatchObject({
        written: 0,
        failed: 1,
        refusals: [{ statusCode: 'INVALID_EMAIL_ADDRESS', fields: ['Email'] }],
      });
      expect(result.objectOutcomes?.['Contact']).not.toHaveProperty('writtenWithoutFields');
    });
  });

  describe('a contact the target refuses for several values, one a write', () => {
    /** Write one contact holding them, kept as read or not, into a target that refuses so. */
    async function refusedInTurn(
      order: ReadonlyArray<keyof typeof REFUSALS>,
      keepContactPoints: boolean,
      required?: string,
    ) {
      const calls: Record<string, unknown>[] = [];
      const answer = answersInTurn(order.map((each) => REFUSALS[each]));
      const deps = makeDeps({
        describeFields: async () => [
          ...(await describeFields()),
          ...['Tier__c', 'Sender__c'].map((name) => ({
            name,
            type: 'picklist',
            createable: true,
            queryable: true,
            isReference: false,
            restrictedPicklist: true,
            picklistValues: ['Gold', 'desk'],
            nillable: name !== required,
          })),
        ],
        insert: async (_object, records) =>
          records.map((record): SaveOutcome => {
            calls.push({ ...record });
            return answer(record);
          }),
      });
      vi.mocked(deps.query).mockResolvedValueOnce([
        { Id: 'src1', LastName: 'Doe', ...VALUES_REFUSED_FOR_THEMSELVES },
      ]);
      const result = await new AutopilotExecutor(deps).execute(
        makePlan([{ order: 0, objects: ['Contact'], dependsOn: [] }], 1),
        [],
        [],
        new Map([['Contact', 1]]),
        undefined,
        new Map(),
        { keepContactPoints },
      );
      return { calls, outcome: result.objectOutcomes?.['Contact'] };
    }

    it.each(ordersOf(['list', 'address', 'sender']))(
      'goes in without each, named, refused for its %s',
      async (_, order) => {
        const { calls, outcome } = await refusedInTurn(order, true);

        expect(calls).toHaveLength(4);
        expect(calls[3]).toMatchObject({ LastName: 'Doe' });
        for (const field of Object.keys(VALUES_REFUSED_FOR_THEMSELVES))
          expect(calls[3]).not.toHaveProperty(field);
        expect(outcome).toMatchObject({ written: 1, failed: 0 });
        expect(outcome?.writtenWithoutFields?.fields.map(({ field }) => field)).toEqual(['Email']);
        expect(outcome?.picklistValuesChanged?.map(({ field }) => field).sort()).toEqual([
          'Sender__c',
          'Tier__c',
        ]);
      },
    );

    it('goes in so once its address made unreachable is refused in every form', async () => {
      const { calls, outcome } = await refusedInTurn(['address', 'list'], false);

      expect(calls.at(-1)).not.toHaveProperty('Email');
      expect(calls.at(-1)).not.toHaveProperty('Tier__c');
      expect(outcome).toMatchObject({ written: 1, failed: 0 });
    });

    it('stays refused, in the words of its last refusal, for a list the target requires that refuses the value given too', async () => {
      const { calls, outcome } = await refusedInTurn(['address', 'list'], true, 'Tier__c');

      expect(calls.map((sent) => sent['Tier__c'])).toEqual(['Gold', 'Gold', 'desk']);
      expect(outcome).toMatchObject({ written: 0, failed: 1 });
      expect(outcome?.refusals[0]).toMatchObject({ fields: ['Tier__c'] });
    });
  });

  describe('a contact a validation rule refuses without naming a field', () => {
    const NO_INVALID = {
      object: 'Contact',
      name: 'No_Invalid',
      message: 'This address cannot be used',
      formula: 'CONTAINS(Email, ".invalid")',
    };

    /** Run the contact into an org that holds `rule` and refuses what `refuses` says, on `shownOn`. */
    async function ruledRun(
      rule: ConstructorParameters<typeof ValidationRulesOrg>[0][number],
      refuses: (record: Record<string, unknown>) => boolean,
      {
        shownOn = [] as string[],
        emailRequired = false,
        read = true,
        held = [] as Record<string, unknown>[],
      } = {},
    ) {
      const org = new ValidationRulesOrg([rule]);
      const calls: Record<string, unknown>[] = [];
      const refusal = ValidationRulesOrg.refusal(rule.message, shownOn);
      const deps = makeDeps({
        describeFields: vi.fn(async () =>
          (await describeFields()).map((field) =>
            field.name === 'Email' && emailRequired ? { ...field, nillable: false } : field,
          ),
        ),
        insert: async (_object, records) =>
          records.map((record, i): SaveOutcome => {
            calls.push({ ...record });
            return refuses(record)
              ? {
                  id: '',
                  success: false,
                  errors: [`${refusal.statusCode}: ${refusal.message}`],
                  errorDetails: [refusal],
                }
              : { id: `003T${i}`, success: true, errors: [] };
          }),
        ...(read ? { toolingTarget: org.tooling } : {}),
        queryTarget: async (soql) => [
          ...((await org.reads({ rows: { Contact: held } }).records?.(soql)) ?? []),
        ],
      });
      vi.mocked(deps.query).mockResolvedValueOnce([
        { Id: 'src1', LastName: 'Doe', Email: 'jane@acme.com', Phone: '+1 415 555 0100' },
      ]);
      const result = await new AutopilotExecutor(deps).execute(
        makePlan([{ order: 0, objects: ['Contact'], dependsOn: [] }], 1),
        [],
        [],
        new Map([['Contact', 1]]),
        undefined,
        new Map(),
      );
      return { result, outcome: result.objectOutcomes?.['Contact'], calls };
    }

    it('writes it under .test, its phone as it was, when the rule reads the address — shown on another field too', async () => {
      for (const shownOn of [[], ['LastName']]) {
        const { result, outcome, calls } = await ruledRun(
          NO_INVALID,
          (record) => String(record.Email).endsWith('.invalid'),
          { shownOn },
        );

        expect(outcome).toMatchObject({ written: 1, failed: 0 });
        expect(calls).toHaveLength(2);
        expect(calls[1]).toEqual({ ...calls[0], Email: 'jane@acme.com.test' });
        expect(result.contactPoints?.refusedForms).toEqual([
          {
            objectApiName: 'Contact',
            field: 'Email',
            kind: 'email',
            otherForm: 1,
            withoutField: 0,
          },
        ]);
      }
    });

    it('sends it once when the rule reads neither, and its refusal keeps the words of the rule', async () => {
      const { result, outcome, calls } = await ruledRun(
        { ...NO_INVALID, formula: 'ISBLANK(LastName)' },
        () => true,
      );

      expect(calls).toHaveLength(1);
      expect(outcome?.refusals).toMatchObject([{ message: NO_INVALID.message }]);
      expect(JSON.stringify(result)).toContain(
        'reads none of the addresses and phone numbers the run wrote unreachable in it',
      );
    });

    it('never goes without an address the target requires, nor without one on words of no rule read', async () => {
      const required = await ruledRun(NO_INVALID, () => true, { emailRequired: true });
      expect(required.calls).toHaveLength(2);
      expect(required.calls[1].Email).toBe('jane@acme.com.test');
      expect(required.outcome).toMatchObject({ written: 0, failed: 1 });

      const unread = await ruledRun(NO_INVALID, () => true, { read: false });
      expect(unread.calls.length).toBeGreaterThan(2);
      for (const call of unread.calls) {
        expect(call).toHaveProperty('Email');
        expect(call).toHaveProperty('Phone');
      }
      expect(unread.outcome).toMatchObject({ written: 0, failed: 1 });
    });

    it('sends it once when a trigger refuses it for a contact the target holds', async () => {
      const held = { Id: '003000000000009AAA', Email: 'jane@acme.com.invalid' };
      const { result, outcome, calls } = await ruledRun(
        { ...NO_INVALID, object: 'Lead' },
        (record) => record.Email === held.Email,
        { held: [held] },
      );

      expect(calls).toHaveLength(1);
      expect(outcome).toMatchObject({ written: 0, failed: 1 });
      expect(JSON.stringify(result)).toContain(
        `The target already holds a record of Contact with the Email the row was sent, ${held.Id}`,
      );
    });
  });
});

describe('AutopilotExecutor — records the target refused for a record it could not lock', () => {
  /** The account the contacts hang from, which another transaction holds in the target. */
  const HUB = `001${'0'.repeat(11)}9AAA`;

  /** Five contacts of the source, the first three under the held account. */
  const rows = {
    Contact: [1, 2, 3, 4, 5].map((n) => ({
      Id: `003S${n}`,
      LastName: `Contact ${n}`,
      ...(n <= 3 ? { AccountId: HUB } : {}),
    })),
  };

  /** The insert the panel gives the run, over `org`: its rows stripped, its answers read as the panel reads them. */
  function insertInto(org: LockedParentOrg): InsertFn {
    return async (objectApiName, records) => {
      const cleaned = records.map((record) => {
        const copy = { ...record };
        delete copy['Id'];
        delete copy['attributes'];
        return copy;
      });
      return toSaveOutcomes(
        await org.connection
          .sobject(objectApiName)
          .create(cleaned, { headers: recordWriteHeaders() }),
        objectApiName,
      );
    };
  }

  /** A run of the contacts into `org`, its waits kept rather than waited out. */
  async function run(org: LockedParentOrg, onWait?: () => void, signal?: AbortSignal) {
    const waits: number[] = [];
    const executor = new AutopilotExecutor(
      makeDeps({
        query: sourceOf(rows),
        insert: insertInto(org),
        remapper: new RecordIdRemapper(),
        batchSize: 200,
        wait: async (ms) => {
          waits.push(ms);
          onWait?.();
        },
      }),
    );
    const result = await executor.execute(wavesOf('Contact'), [], [], countsOf(rows), signal);
    return { result, waits };
  }

  it('sends again only the records refused for the lock, writes each once, and says how many went again', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: 1 });

    const { result, waits } = await run(org);

    expect(org.rest.map((call) => call.rows.length)).toEqual([5, 3]);
    expect(org.rest[1].rows.every((row) => row['AccountId'] === HUB)).toBe(true);
    expect(org.written).toHaveLength(5);
    expect(new Set(org.written.map((record) => record.row['LastName'])).size).toBe(5);
    expect(waits).toHaveLength(1);
    expect(result).toMatchObject({
      totalSuccess: 5,
      totalFailure: 0,
      completedObjects: ['Contact'],
    });
    expect(result.objectOutcomes?.['Contact']).toMatchObject({
      written: 5,
      failed: 0,
      refusals: [],
      sentAgainForALock: { rows: 3, written: 3, stillLocked: 0 },
    });
  });

  it('refuses, saying how many times they went, the records the lock still held after their third send', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: Infinity });

    const { result } = await run(org);

    expect(org.rest.map((call) => call.rows.length)).toEqual([5, 3, 3, 3]);
    const outcome = result.objectOutcomes?.['Contact'];
    expect(outcome).toMatchObject({
      written: 2,
      failed: 3,
      sentAgainForALock: { rows: 3, written: 0, stillLocked: 3 },
    });
    expect(outcome?.refusals).toHaveLength(1);
    expect(outcome?.refusals[0]).toMatchObject({ statusCode: 'UNABLE_TO_LOCK_ROW', count: 3 });
    expect(outcome?.refusals[0].message).toContain(
      'sent again 3 times, waiting longer each time: the target still could not lock a record ' +
        'the write needed',
    );
  });

  it('sends nothing again once the run is stopped', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: Infinity });
    const controller = new AbortController();

    const { result } = await run(org, () => controller.abort(), controller.signal);

    expect(org.rest).toHaveLength(1);
    expect(result.objectOutcomes?.['Contact']).toMatchObject({ written: 2, failed: 3 });
    expect(result.objectOutcomes?.['Contact']?.sentAgainForALock).toBeUndefined();
    expect(result.objectOutcomes?.['Contact']?.refusals[0].message).not.toContain('sent again');
  });

  it('counts and maps what the first call wrote when the call sending the locked records again throws', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: 1 });
    const into = insertInto(org);
    let calls = 0;
    const insert: InsertFn = async (objectApiName, records) => {
      calls++;
      if (calls === 2) throw new Error('INVALID_SESSION_ID: Session expired or invalid');
      return into(objectApiName, records);
    };
    const executor = new AutopilotExecutor(
      makeDeps({
        query: sourceOf(rows),
        insert,
        remapper: new RecordIdRemapper(),
        batchSize: 200,
        wait: async () => {},
      }),
    );

    const result = await executor.execute(wavesOf('Contact'), [], [], countsOf(rows));

    expect(org.written).toHaveLength(2);
    const outcome = result.objectOutcomes?.['Contact'];
    expect(outcome).toMatchObject({
      written: 2,
      failed: 3,
      sentAgainForALock: { rows: 3, written: 0, stillLocked: 0 },
    });
    expect(outcome?.threw).toBeUndefined();
    expect(outcome?.refusals[0]).toMatchObject({
      count: 3,
      message: 'INVALID_SESSION_ID: Session expired or invalid',
    });
  });

  it('waits out a pause before it sends them again', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: 1 });
    const sentBeforeResume: number[] = [];
    const executor: AutopilotExecutor = new AutopilotExecutor(
      makeDeps({
        query: sourceOf(rows),
        insert: insertInto(org),
        remapper: new RecordIdRemapper(),
        batchSize: 200,
        wait: async () => {
          executor.pause();
          setTimeout(() => {
            sentBeforeResume.push(org.rest.length);
            executor.resume();
          }, 0);
        },
      }),
    );

    const result = await executor.execute(wavesOf('Contact'), [], [], countsOf(rows));

    expect(sentBeforeResume).toEqual([1]);
    expect(org.rest).toHaveLength(2);
    expect(result.totalSuccess).toBe(5);
  });
});
