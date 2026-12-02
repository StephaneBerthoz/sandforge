import { describe, it, expect } from 'vitest';
import type {
  ForgeConfig,
  ForgeGraph,
  ForgeTargetAutomation,
  WholeOrgSample,
} from '@sandforge/shared';

import {
  ForgeRunAudit,
  RecentTrials,
  TRIED_WITHIN_MS,
  decisionCounts,
  firedOnInsertCounts,
  firedOnUpdateCounts,
  forgeCaseKey,
  forgeSampleAuditFitOf,
} from './forgeRunAudit.js';

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000123',
  depth: 'direct',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
};

const graphOf = (...objects: Array<[string, boolean]>): Pick<ForgeGraph, 'nodes'> => ({
  nodes: objects.map(
    ([objectApiName, included]) => ({ objectApiName, included }) as ForgeGraph['nodes'][number],
  ),
});

const GRAPH = graphOf(['Account', true], ['Contact', true], ['Case', false]);

/** A flow and a trigger on insert of a contact, a process on an account, and a quiet flow. */
const FIRES: ForgeTargetAutomation = {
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
        },
      ],
      triggers: [{ name: 'ContactTrigger', events: ['beforeInsert'] }],
    },
  ],
  unread: [{ part: 'processes', reason: 'not allowed' }],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 3,
};

describe('forgeCaseKey', () => {
  it('is the same case whatever was decided or left out since the discovery', () => {
    const decided: ForgeConfig = {
      ...CONFIG,
      dryRun: true,
      excludedObjects: ['Contact'],
      picklistValueMappings: [{ object: 'Account', field: 'Type', from: 'A', to: 'B' }],
      ignoredGaps: ['gap-1'],
    };

    expect(
      forgeCaseKey(graphOf(['Contact', false], ['Account', true], ['Case', true]), decided),
    ).toBe(forgeCaseKey(GRAPH, CONFIG));
  });

  it('is another case for another target, another record or another graph', () => {
    const key = forgeCaseKey(GRAPH, CONFIG);

    expect(forgeCaseKey(GRAPH, { ...CONFIG, targetOrgId: 'other-org' })).not.toBe(key);
    expect(forgeCaseKey(GRAPH, { ...CONFIG, recordId: '001000000000456' })).not.toBe(key);
    expect(forgeCaseKey(graphOf(['Account', true]), CONFIG)).not.toBe(key);
  });

  it('is another case for a query read as records than for the same query read as tables', () => {
    const tables: ForgeConfig = {
      ...CONFIG,
      inputMode: 'soql',
      recordId: undefined,
      soqlQuery: 'SELECT Id FROM Account',
    };
    const key = forgeCaseKey(GRAPH, tables);
    expect(forgeCaseKey(GRAPH, { ...tables, queryScope: 'tables' })).toBe(key);
    expect(forgeCaseKey(GRAPH, { ...tables, queryScope: 'records' })).not.toBe(key);
  });
});

describe('RecentTrials', () => {
  const KEY = forgeCaseKey(GRAPH, CONFIG);
  const AT = Date.parse('2026-10-06T10:00:00.000Z');

  it('says how many minutes before the run its simulation and its rehearsal ended', () => {
    const trials = new RecentTrials();
    trials.note('simulation', KEY, AT);
    trials.note('rehearsal', KEY, AT + 4 * 60_000);

    expect(trials.before(KEY, AT + 12 * 60_000)).toEqual({
      simulatedMinutesBefore: 12,
      rehearsedMinutesBefore: 8,
    });
  });

  it('counts a try seconds before the run as a minute before, never as none', () => {
    const trials = new RecentTrials();
    trials.note('simulation', KEY, AT);

    expect(trials.before(KEY, AT + 5_000)).toEqual({ simulatedMinutesBefore: 1 });
  });

  it('says nothing of a try past the half hour, nor of another case', () => {
    const trials = new RecentTrials();
    trials.note('simulation', KEY, AT);

    expect(trials.before(KEY, AT + TRIED_WITHIN_MS + 1)).toEqual({});
    expect(trials.before(forgeCaseKey(GRAPH, { ...CONFIG, targetOrgId: 'x' }), AT + 1)).toEqual({});
  });

  it('keeps the latest try of each kind', () => {
    const trials = new RecentTrials();
    trials.note('simulation', KEY, AT);
    trials.note('simulation', KEY, AT + 10 * 60_000);

    expect(trials.before(KEY, AT + 11 * 60_000)).toEqual({ simulatedMinutesBefore: 1 });
  });

  it('forgets the oldest case once sixteen others were tried after it', () => {
    const trials = new RecentTrials();
    trials.note('simulation', KEY, AT);
    for (let i = 0; i < 16; i++) {
      trials.note('simulation', forgeCaseKey(GRAPH, { ...CONFIG, recordId: `case-${i}` }), AT);
    }

    expect(trials.before(KEY, AT + 60_000)).toEqual({});
  });
});

describe('firedOnInsertCounts', () => {
  it('counts what fires on insert by kind, and names the parts that could not be read', () => {
    expect(firedOnInsertCounts({ automation: FIRES })).toEqual({
      flow: 1,
      trigger: 1,
      process: 0,
      workflowRule: 0,
      unread: ['processes'],
    });
  });

  it('says none of it could be read when the read failed', () => {
    expect(firedOnInsertCounts({ unread: 'timed out' })).toEqual({
      flow: 0,
      trigger: 0,
      process: 0,
      workflowRule: 0,
      unread: ['automation'],
    });
  });
});

describe('firedOnUpdateCounts', () => {
  const UPDATES: ForgeTargetAutomation = {
    ...FIRES,
    objects: [
      {
        objectApiName: 'Order',
        flows: [
          {
            apiName: 'Order_Sync',
            label: 'Order sync',
            timing: 'afterSave',
            startsOn: 'createAndUpdate',
            condition: 'read',
            permissions: [],
          },
        ],
        triggers: [{ name: 'OrderTrigger', events: ['afterUpdate'] }],
      },
      {
        objectApiName: 'Account',
        flows: [],
        triggers: [{ name: 'AccountTrigger', events: ['beforeUpdate'] }],
      },
    ],
  };

  it('counts by kind what fires on update of the objects the run updates, and of no other', () => {
    expect(
      firedOnUpdateCounts({ automation: UPDATES }, [
        { objectApiName: 'Order', steps: ['statuses'] },
      ]),
    ).toEqual({ flow: 1, trigger: 1, process: 0, workflowRule: 0 });
    expect(firedOnUpdateCounts({ automation: UPDATES }, [])).toEqual({
      flow: 0,
      trigger: 0,
      process: 0,
      workflowRule: 0,
    });
  });

  it('counts none when the read failed, which what fires on insert says', () => {
    expect(
      firedOnUpdateCounts({ unread: 'timed out' }, [
        { objectApiName: 'Order', steps: ['statuses'] },
      ]),
    ).toEqual({ flow: 0, trigger: 0, process: 0, workflowRule: 0 });
  });

  it('is kept in the entry beside what fires on insert', () => {
    const audit = new ForgeRunAudit(CONFIG, { reviewSkipped: false });
    audit.automationRead({ automation: UPDATES }, [
      { objectApiName: 'Order', steps: ['statuses'] },
    ]);

    expect(audit.context()).toMatchObject({
      firedOnInsert: { flow: 1, trigger: 0, unread: ['processes'] },
      firedOnUpdate: { flow: 1, trigger: 1, process: 0, workflowRule: 0 },
    });
  });
});

describe('the mode of a run that anonymized', () => {
  it('keeps everything in the entry of a run that anonymized every personal field, and nothing else', () => {
    const everything = new ForgeRunAudit(
      { ...CONFIG, anonymizePII: true, anonymizationMode: 'everything' },
      { reviewSkipped: false },
    );
    const standard = new ForgeRunAudit({ ...CONFIG, anonymizePII: true }, { reviewSkipped: false });
    const off = new ForgeRunAudit(
      { ...CONFIG, anonymizePII: false, anonymizationMode: 'everything' },
      { reviewSkipped: false },
    );

    expect(everything.context()).toMatchObject({
      anonymized: true,
      anonymizationMode: 'everything',
    });
    expect(standard.context()).not.toHaveProperty('anonymizationMode');
    expect(off.context()).not.toHaveProperty('anonymizationMode');
  });
});

describe('decisionCounts', () => {
  it('counts the decisions of each kind the config holds, and none it does not', () => {
    const config: ForgeConfig = {
      ...CONFIG,
      picklistValueMappings: [
        { object: 'Account', field: 'Type', from: 'A', to: 'B' },
        { object: 'Account', field: 'Type', from: 'C', to: 'B' },
        { object: 'Account', field: 'Rating', from: 'Hot', to: null },
      ],
      fieldExclusions: { Contact: ['Description', 'Fax'] },
      defaultValues: [{ object: 'Case', field: 'Origin', value: 'Web' }],
      truncateFields: [{ object: 'Account', field: 'Name' }],
      recordTypeMappings: [{ object: 'Account', from: 'Partner', to: null }],
      excludedObjects: ['Task'],
      skippedRows: [{ object: 'Account', gapId: 'currency_inactive|Account|CurrencyIsoCode||CHF' }],
      ignoredGaps: ['g1', 'g2'],
    };

    expect(decisionCounts(config)).toEqual([
      { kind: 'map_value', count: 2 },
      { kind: 'leave_empty', count: 3 },
      { kind: 'set_default', count: 1 },
      { kind: 'truncate', count: 1 },
      { kind: 'map_record_type', count: 1 },
      { kind: 'exclude_object', count: 1 },
      { kind: 'skip_rows', count: 1 },
      { kind: 'ignore', count: 2 },
    ]);
    expect(decisionCounts(CONFIG)).toEqual([]);
  });

  it('adds the rows the run said each kind changed, and never a value', () => {
    const config: ForgeConfig = {
      ...CONFIG,
      picklistValueMappings: [{ object: 'Account', field: 'Type', from: 'Secret', to: 'Other' }],
    };

    const counts = decisionCounts(config, [
      {
        kind: 'map_value',
        objectApiName: 'Account',
        field: 'Type',
        from: 'Secret',
        to: 'Other',
        rows: 4,
      },
      {
        kind: 'map_value',
        objectApiName: 'Account',
        field: 'Type',
        from: 'Secret',
        to: 'Other',
        rows: 3,
      },
    ]);

    expect(counts).toEqual([{ kind: 'map_value', count: 1, rows: 7 }]);
    expect(JSON.stringify(counts)).not.toMatch(/Secret|Other|Type/);
  });
});

describe('ForgeRunAudit', () => {
  it('says what the config chose before the run met its gate', () => {
    const audit = new ForgeRunAudit(
      { ...CONFIG, anonymizePII: true, keepContactPoints: true },
      { reviewSkipped: true, simulatedMinutesBefore: 3 },
    );

    expect(audit.context()).toEqual({
      anonymized: true,
      contactPoints: 'kept',
      reviewSkipped: true,
      simulatedMinutesBefore: 3,
    });
  });

  it('keeps whether the target delivered the emails, as read, and says nothing when nothing sent', () => {
    const audit = new ForgeRunAudit(CONFIG, { reviewSkipped: false });
    expect(audit.context()).not.toHaveProperty('deliverability');

    audit.emailsRead(undefined);
    expect(audit.context()).not.toHaveProperty('deliverability');

    audit.emailsRead('withheld');
    audit.confirm('emails');
    expect(audit.context()).toMatchObject({ deliverability: 'withheld', confirmed: ['emails'] });
  });

  it('says contact points neutralized by default, and Review not skipped when it was not', () => {
    expect(new ForgeRunAudit(CONFIG, { reviewSkipped: false }).context()).toEqual({
      anonymized: false,
      contactPoints: 'neutralized',
      reviewSkipped: false,
    });
  });

  it('adds what fired and what was confirmed, each question once, in the order answered', () => {
    const audit = new ForgeRunAudit(CONFIG, { reviewSkipped: false });
    audit.automationRead({ automation: FIRES });
    audit.confirm('automation');
    audit.confirm('volume');
    audit.confirm('volume');

    expect(audit.context()).toMatchObject({
      firedOnInsert: { flow: 1, trigger: 1, unread: ['processes'] },
      confirmed: ['automation', 'volume'],
    });
  });

  it('hands each entry a context of its own, which a later one does not change', () => {
    const audit = new ForgeRunAudit(CONFIG, { reviewSkipped: false });
    audit.automationRead({ automation: FIRES });
    audit.confirm('automation');
    const first = audit.context();
    audit.confirm('volume');

    expect(first.confirmed).toEqual(['automation']);
  });
});

describe('the fit of a sample of the whole org, as the audit trail keeps it', () => {
  const sample: WholeOrgSample = {
    seed: 7,
    draw: 'recent',
    floor: 1,
    parents: 'all',
    children: 100,
    share: 0.0041,
    budget: {
      bytes: 3 * 1024 * 1024,
      withinMB: 3,
      remainingMB: 5,
      share: 0.8,
      limitedBy: 'within',
    },
    rows: 1_812,
    storageBytes: 2.9 * 1024 * 1024,
    objects: [
      {
        objectApiName: 'Account',
        sourceRows: 18_400,
        kept: 712,
        roots: 500,
        below: 0,
        asParents: 212,
      },
      {
        objectApiName: 'Contact',
        sourceRows: 40_000,
        kept: 1_100,
        roots: 0,
        below: 1_100,
        asParents: 0,
      },
    ],
    whole: [],
    heavyRoots: [
      {
        objectApiName: 'Account',
        id: '001000000000003AAA',
        rows: 900,
        relation: { objectApiName: 'Contact', field: 'AccountId' },
      },
    ],
    dropped: [],
    leftEmpty: [],
    noRecordDrawn: [{ objectApiName: 'Lead', sourceRows: 9_000 }],
    planRequests: { source: 61 },
    plan: {
      path: '/storage/forge-samples/abc',
      sha256: 'd'.repeat(64),
      drawnAt: '2026-11-14T14:02:00.000Z',
      drawnBy: 'dryRun',
    },
  };

  it('keeps the module, the share, the seed, the draw, the bound that held it, and the records kept of those the source holds', () => {
    expect(forgeSampleAuditFitOf(sample)).toEqual({
      module: 'forge',
      share: 0.0041,
      withinMB: 3,
      seed: 7,
      draw: 'recent',
      limitedBy: 'within',
      kept: 1_812,
      inSource: 18_400 + 40_000 + 9_000,
    });
    // Counts, never ids, nor where the plan is.
    expect(JSON.stringify(forgeSampleAuditFitOf(sample))).not.toMatch(
      /001000000000003AAA|forge-samples/,
    );
  });

  it('keeps how the roots were chosen by their names alone: the window, the objects filtered and the fields stratified', () => {
    const fit = forgeSampleAuditFitOf({
      ...sample,
      draw: 'oldest',
      budget: { ...sample.budget, limitedBy: 'draw' },
      roots: {
        window: { field: 'LastModifiedDate', from: '2025-01-01T00:00:00Z' },
        notWindowed: ['Lead'],
        where: [{ objectApiName: 'Account', where: "BillingCountry = 'France'" }],
        strata: [
          {
            objectApiName: 'Account',
            field: 'RecordTypeId',
            values: [{ value: '012000000000BUSAAA', label: 'Business', roots: 80, kept: 8 }],
          },
        ],
      },
    });

    expect(fit).toMatchObject({
      draw: 'oldest',
      limitedBy: 'draw',
      roots: {
        window: { field: 'LastModifiedDate', from: '2025-01-01T00:00:00Z' },
        whereObjects: ['Account'],
        strataFields: ['Account.RecordTypeId'],
      },
    });
    expect(JSON.stringify(fit)).not.toMatch(/France|012000000000BUSAAA|Business/);
    expect(forgeSampleAuditFitOf(sample)).not.toHaveProperty('roots');
  });

  it('is what the run of a sample records with its entry, and nothing for a run of every record', () => {
    const audit = new ForgeRunAudit(CONFIG, { reviewSkipped: false });
    expect(audit.fit()).toBeUndefined();

    audit.sampled(sample);

    expect(audit.fit()).toEqual(forgeSampleAuditFitOf(sample));
    expect(audit.context()).not.toHaveProperty('fit');
  });
});
