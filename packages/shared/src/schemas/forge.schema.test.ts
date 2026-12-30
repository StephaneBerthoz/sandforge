import { describe, it, expect, expectTypeOf } from 'vitest';
import type * as z from 'zod';

import type {
  ForgeLeftOutReason,
  ForgeQueryScope,
  ForgeSampleDraw,
  ForgeSampleOptions,
  ForgeSampleParents,
  ForgeSampleWindow,
} from '../types/forge.types.js';
import { FORGE_SAMPLE_DEFAULTS } from '../constants/forge-sample.js';
import {
  FORGE_LEFT_OUT_MAX,
  forgeQueryScopeSchema,
  forgeSampleWindowBound,
  forgeSampleWindowSchema,
  queryScopeConfigIssue,
  forgeSampleDrawSchema,
  forgeSampleOptionsSchema,
  forgeSampleParentsSchema,
  wholeOrgSampleFilesIssue,
  forgeConfigSchemaStrict,
  forgeLeftOutReasonSchema,
  forgeRunDepthSchema,
  forgeWalkConfigSchema,
  wholeOrgConfigIssue,
  forgeInputModeSchema,
  forgeDepthSchema,
  forgeNodeStatusSchema,
  forgeGraphViewSchema,
  forgeEdgeTypeSchema,
  forgeBatchStrategySchema,
  forgeAnonymizationCategorySchema,
  forgeAnonymizationRulesSchema,
  forgeCycleStrategySchema,
  forgeConfigSchema,
  forgeGraphNodeSchema,
  forgeGraphEdgeSchema,
  forgeGraphSchema,
  forgeTemplateSchema,
  forgeWaveSchema,
  forgeCycleResolutionSchema,
  forgePlanSchema,
  forgeCheckpointSchema,
  forgeFileCopyOptionSchema,
} from './forge.schema.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function createValidForgeConfig(): Record<string, unknown> {
  return {
    inputMode: 'record',
    recordId: '001xx000003DGbY',
    depth: 'full',
    sourceOrgId: 'org-source-123',
    targetOrgId: 'org-target-456',
    anonymizePII: true,
    skipEmpty: false,
    batchSize: 'auto',
  };
}

function createValidForgeGraphNode(): Record<string, unknown> {
  return {
    objectApiName: 'Account',
    recordCount: 100,
    fieldCount: 30,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: ['Email'],
    anonymizeFields: ['Email'],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 20,
    estimatedSizeMB: 0.1,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

function createValidForgeGraphEdge(): Record<string, unknown> {
  return {
    sourceObject: 'Account',
    targetObject: 'Contact',
    relationshipName: 'Contacts',
    type: 'master-detail',
  };
}

function createValidForgeGraph(): Record<string, unknown> {
  return {
    nodes: [createValidForgeGraphNode()],
    edges: [createValidForgeGraphEdge()],
    totalRecords: 100,
    estimatedSizeMB: 1.5,
    estimatedDurationSeconds: 60,
  };
}

function createValidForgeTemplate(): Record<string, unknown> {
  return {
    id: 'tpl-001',
    name: 'Full Account Hierarchy',
    description: 'Copies Account with all child objects',
    config: {
      inputMode: 'record',
      depth: 'full',
      anonymizePII: true,
      skipEmpty: true,
      batchSize: 'auto',
    },
    objectCount: 5,
    recordCount: 1200,
    createdAt: '2026-01-15T08:00:00.000Z',
    lastUsedAt: '2026-03-07T09:00:00.000Z',
  };
}

// ─── Enum Schema Tests ───────────────────────────────────────────────────────

describe('forgeInputModeSchema', () => {
  it('should accept all valid input modes', () => {
    const modes = ['record', 'soql', 'template', 'ai', 'org'];
    for (const mode of modes) {
      expect(forgeInputModeSchema.parse(mode)).toBe(mode);
    }
  });

  it('should reject invalid input mode', () => {
    expect(() => forgeInputModeSchema.parse('csv')).toThrow();
  });
});

describe('forgeDepthSchema', () => {
  it('should accept all valid depths', () => {
    const depths = ['direct', 'full', 'custom'];
    for (const depth of depths) {
      expect(forgeDepthSchema.parse(depth)).toBe(depth);
    }
  });

  it('should reject invalid depth', () => {
    expect(() => forgeDepthSchema.parse('deep')).toThrow();
  });

  it('never takes all, the clone of a whole org, which a walk from a root is not', () => {
    expect(forgeDepthSchema.safeParse('all').success).toBe(false);
  });
});

describe('forgeRunDepthSchema', () => {
  it("takes a walk's depths and all, the whole org", () => {
    for (const depth of ['direct', 'full', 'custom', 'all']) {
      expect(forgeRunDepthSchema.parse(depth)).toBe(depth);
    }
    expect(forgeRunDepthSchema.safeParse('deep').success).toBe(false);
  });
});

describe('a clone of the whole org', () => {
  const WHOLE_ORG = {
    ...createValidForgeConfig(),
    inputMode: 'org',
    depth: 'all',
    recordId: undefined,
  };

  /** The messages the strict schema refuses `config` with. */
  function refusals(config: Record<string, unknown>): string[] {
    const parsed = forgeConfigSchemaStrict.safeParse(config);
    return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
  }

  it('is a config the strict schema takes: the org mode with the depth all, and nothing to start from', () => {
    expect(refusals(WHOLE_ORG)).toEqual([]);
    expect(wholeOrgConfigIssue({ inputMode: 'org', depth: 'all' })).toBeUndefined();
  });

  it('takes the depth all and no other', () => {
    expect(refusals({ ...WHOLE_ORG, depth: 'full' })).toEqual([
      "A clone of the whole org (inputMode 'org') takes the depth 'all' and no other",
    ]);
  });

  it('is the only one the depth all goes with', () => {
    expect(refusals({ ...createValidForgeConfig(), depth: 'all' })).toEqual([
      "The depth 'all' clones the whole org and goes with inputMode 'org' only, not 'record'",
    ]);
  });

  it('starts from no record, query, template or draft and walks no depth, and names each given', () => {
    expect(
      refusals({ ...WHOLE_ORG, recordId: '001xx000003DGbY', soqlQuery: 'SELECT Id FROM Account' }),
    ).toEqual([
      'A clone of the whole org starts from no record, query, template or AI draft and walks no depth: recordId, soqlQuery must be left out',
    ]);
    expect(wholeOrgConfigIssue({ inputMode: 'org', depth: 'all', customDepth: 3 })).toContain(
      'customDepth must be left out',
    );
  });

  it('leaves every other config to its own rule: a mode still needs what it starts from', () => {
    expect(wholeOrgConfigIssue({ inputMode: 'soql', depth: 'full' })).toBeUndefined();
    expect(refusals({ ...createValidForgeConfig(), recordId: undefined })).toEqual([
      'inputMode requires the matching field (record→recordId, soql→soqlQuery, template→templateId, ai→aiPrompt, org→none, with the depth all)',
    ]);
    expect(refusals(createValidForgeConfig())).toEqual([]);
  });
});

describe('forgeWalkConfigSchema', () => {
  /** The messages `config` is refused with, path and all. */
  function refusals(config: Record<string, unknown>): string[] {
    const parsed = forgeWalkConfigSchema.safeParse(config);
    return parsed.success
      ? []
      : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
  }

  it('takes a walk from a root', () => {
    expect(refusals(createValidForgeConfig())).toEqual([]);
  });

  it('refuses the org mode and the depth all as any mode or depth it never held', () => {
    expect(
      refusals({
        ...createValidForgeConfig(),
        inputMode: 'org',
        depth: 'all',
        recordId: undefined,
      }),
    ).toEqual([
      'inputMode: Invalid option: expected one of "record"|"soql"|"template"|"ai"',
      'depth: Invalid option: expected one of "direct"|"full"|"custom"',
    ]);
    expect(refusals({ ...createValidForgeConfig(), depth: 'deep' })).toEqual([
      'depth: Invalid option: expected one of "direct"|"full"|"custom"',
    ]);
  });
});

describe('a sample of the whole org', () => {
  const WHOLE_ORG = {
    ...createValidForgeConfig(),
    inputMode: 'org',
    depth: 'all',
    recordId: undefined,
  };

  /** Every option a sample takes, each set away from its default. */
  const EVERY_OPTION: ForgeSampleOptions = {
    withinMB: 3.5,
    maxTotal: 20_000,
    seed: 7,
    draw: 'recent',
    parents: 'required',
    children: 'all',
    whole: ['Region__c'],
    floor: 0,
    plan: '/home/someone/plans/forge-samples/abc/manifest.json',
    window: { field: 'CreatedDate', from: '2025-01-01T00:00:00Z', to: '2025-07-01T00:00:00Z' },
    rootWhere: { Account: "BillingCountry = 'France'" },
    strata: ['RecordTypeId', 'Lead.Status'],
  };

  /** The messages the strict schema refuses `config` with, path and all. */
  function refusals(config: Record<string, unknown>): string[] {
    const parsed = forgeConfigSchemaStrict.safeParse(config);
    return parsed.success
      ? []
      : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
  }

  it('is taken with the org mode and the depth all, every option kept through the parse', () => {
    expect(refusals({ ...WHOLE_ORG, sample: EVERY_OPTION })).toEqual([]);
    // The plain schema is the one a run's journal and the panel's messages are
    // read with: an option it did not name would be dropped there, and a
    // resumed run would draw another sample than the one it was writing.
    expect(forgeConfigSchema.parse({ ...WHOLE_ORG, sample: EVERY_OPTION }).sample).toEqual(
      EVERY_OPTION,
    );
  });

  it('is taken with no option at all, each then at the default the design sets', () => {
    expect(refusals({ ...WHOLE_ORG, sample: {} })).toEqual([]);
    expect(FORGE_SAMPLE_DEFAULTS).toEqual({
      seed: 1,
      draw: 'uniform',
      parents: 'all',
      children: 100,
      floor: 1,
    });
  });

  it('is refused on a run walked from a root, in its words, wherever the rule is asked', () => {
    const message =
      "A sample is drawn from a clone of the whole org alone (inputMode 'org', depth 'all'): sample must be left out";
    expect(refusals({ ...createValidForgeConfig(), sample: {} })).toEqual([
      `inputMode: ${message}`,
    ]);
    expect(wholeOrgConfigIssue({ inputMode: 'soql', depth: 'full', sample: {} })).toBe(message);
    // The depth all from a root is refused for that first: one refusal, not two.
    expect(refusals({ ...createValidForgeConfig(), depth: 'all', sample: {} })).toEqual([
      "inputMode: The depth 'all' clones the whole org and goes with inputMode 'org' only, not 'record'",
    ]);
  });

  it('is refused by a template, which never clones the whole org', () => {
    const message =
      "A sample is drawn from a clone of the whole org alone (inputMode 'org', depth 'all'): sample must be left out";
    const walk = forgeWalkConfigSchema.safeParse({ ...createValidForgeConfig(), sample: {} });
    expect(walk.error?.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)).toEqual([
      `sample: ${message}`,
    ]);
    const template = createValidForgeTemplate();
    const parsed = forgeTemplateSchema.safeParse({
      ...template,
      config: { ...(template.config as Record<string, unknown>), sample: { seed: 2 } },
    });
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['config.sample']);
  });

  it('refuses an object the run leaves out and the sample copies whole, naming each', () => {
    expect(
      refusals({
        ...WHOLE_ORG,
        excludedObjects: ['Region__c', 'Case', 'Lead'],
        sample: { whole: ['Lead', 'Region__c', 'Product2'] },
      }),
    ).toEqual([
      'inputMode: The sample copies whole an object the run leaves out: Lead, Region__c. Take each out of one list or the other',
    ]);
    expect(
      refusals({ ...WHOLE_ORG, excludedObjects: ['Case'], sample: { whole: ['Product2'] } }),
    ).toEqual([]);
  });

  it('refuses an option it does not name rather than drop it', () => {
    // Dropped, a mistyped bound would leave the sample held to none.
    expect(refusals({ ...WHOLE_ORG, sample: { withinMb: 5 } })).toEqual([
      'sample: Unrecognized key: "withinMb"',
    ]);
  });

  it('refuses a draw, a parents rule or a bound the design does not offer, each in its own words', () => {
    expect(
      refusals({
        ...WHOLE_ORG,
        sample: {
          draw: 'newest',
          parents: 'none',
          children: 0,
          floor: -1,
          seed: 1.5,
          withinMB: 0,
          maxTotal: 0,
          whole: ['Account; DELETE'],
          plan: '',
        },
      }),
    ).toEqual([
      'sample.withinMB: Too small: expected number to be >0',
      'sample.maxTotal: Too small: expected number to be >=1',
      'sample.seed: Invalid input: expected int, received number',
      'sample.draw: Invalid option: expected one of "uniform"|"recent"|"oldest"',
      'sample.parents: Invalid option: expected one of "all"|"required"',
      'sample.children: Too small: expected number to be >=1',
      'sample.whole.0: Invalid SObject API name',
      'sample.floor: Too small: expected number to be >=0',
      'sample.plan: Too small: expected string to have >=1 characters',
    ]);
    expect(refusals({ ...WHOLE_ORG, sample: { children: 'some' } })).toEqual([
      'sample.children: Invalid input',
    ]);
  });

  it('is typed as the contract says', () => {
    expectTypeOf<z.infer<typeof forgeSampleOptionsSchema>>().toEqualTypeOf<ForgeSampleOptions>();
    expectTypeOf<z.infer<typeof forgeSampleDrawSchema>>().toEqualTypeOf<ForgeSampleDraw>();
    expectTypeOf<z.infer<typeof forgeSampleParentsSchema>>().toEqualTypeOf<ForgeSampleParents>();
    expectTypeOf<z.infer<typeof forgeSampleWindowSchema>>().toEqualTypeOf<ForgeSampleWindow>();
  });

  it('copies no file: the files asked with a sample are refused, in their words', () => {
    const message =
      'A sample of the whole org copies no files yet: copy every record to take them, or leave the files out';
    expect(
      wholeOrgSampleFilesIssue({ sample: {} }, { maxFileSizeMB: 10, acceptedAsIs: false }),
    ).toBe(message);
    expect(wholeOrgSampleFilesIssue({ sample: {} }, undefined)).toBeUndefined();
    expect(
      wholeOrgSampleFilesIssue({}, { maxFileSizeMB: 10, acceptedAsIs: false }),
    ).toBeUndefined();
  });
});

describe('forgeLeftOutReasonSchema', () => {
  it('names every reason the contract gives, and no other', () => {
    expectTypeOf<z.infer<typeof forgeLeftOutReasonSchema>>().toEqualTypeOf<ForgeLeftOutReason>();
    expect(forgeLeftOutReasonSchema.safeParse('platformCreated').success).toBe(true);
    expect(forgeLeftOutReasonSchema.safeParse('pastTheLimit').success).toBe(false);
  });
});

describe('forgeNodeStatusSchema', () => {
  it('should accept all valid statuses', () => {
    const statuses = ['idle', 'scanning', 'running', 'done', 'error', 'skipped', 'stopped'];
    for (const status of statuses) {
      expect(forgeNodeStatusSchema.parse(status)).toBe(status);
    }
  });

  it('should reject invalid status', () => {
    expect(() => forgeNodeStatusSchema.parse('pending')).toThrow();
  });
});

describe('forgeGraphViewSchema', () => {
  it('accepts the three values the setting offers', () => {
    for (const view of ['auto', 'graph', 'table']) {
      expect(forgeGraphViewSchema.parse(view)).toBe(view);
    }
  });

  it('refuses a value typed into settings.json by hand that the setting does not offer', () => {
    expect(forgeGraphViewSchema.safeParse('list').success).toBe(false);
    expect(forgeGraphViewSchema.safeParse(undefined).success).toBe(false);
  });
});

describe('forgeEdgeTypeSchema', () => {
  it('should accept all valid edge types', () => {
    const types = ['master-detail', 'lookup'];
    for (const t of types) {
      expect(forgeEdgeTypeSchema.parse(t)).toBe(t);
    }
  });

  it('should reject invalid edge type', () => {
    expect(() => forgeEdgeTypeSchema.parse('hierarchical')).toThrow();
  });
});

// ─── Config Schema Tests ─────────────────────────────────────────────────────

/**
 * The roots a sample draws among, chosen: by the dates they were made or
 * changed in, a filter of each object's roots, the values of a field.
 */
describe('how a sample chooses its roots', () => {
  const WHOLE_ORG = {
    ...createValidForgeConfig(),
    inputMode: 'org',
    depth: 'all',
    recordId: undefined,
  };

  /** The messages the strict schema refuses a sample with, path and all. */
  function refusals(
    sample: Record<string, unknown>,
    config: Record<string, unknown> = {},
  ): string[] {
    const parsed = forgeConfigSchemaStrict.safeParse({ ...WHOLE_ORG, ...config, sample });
    return parsed.success
      ? []
      : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
  }

  it('takes a window of either date, bounded on one side, both, or the last days', () => {
    for (const window of [
      { field: 'CreatedDate', from: '2025-01-01T00:00:00Z' },
      { field: 'LastModifiedDate', to: '2025-07-01T00:00:00Z' },
      { field: 'CreatedDate', from: '2025-01-01T00:00:00Z', to: '2025-01-01T00:00:01Z' },
      { field: 'CreatedDate', lastDays: 90 },
    ]) {
      expect(refusals({ window }), JSON.stringify(window)).toEqual([]);
    }
  });

  it('refuses a window with no bound, a bound and the last days, an end before its start, each in its words', () => {
    expect(refusals({ window: { field: 'CreatedDate' } })).toEqual([
      'sample.window: A window gives from, to or both, or lastDays',
    ]);
    expect(
      refusals({ window: { field: 'CreatedDate', from: '2025-01-01T00:00:00Z', lastDays: 30 } }),
    ).toEqual([
      'sample.window.lastDays: lastDays counts back from when the sample is drawn, and takes no from or to: give one or the other',
    ]);
    expect(
      refusals({
        window: { field: 'CreatedDate', from: '2025-07-01T00:00:00Z', to: '2025-07-01T00:00:00Z' },
      }),
    ).toEqual(['sample.window.to: A window’s from is before its to']);
  });

  it('refuses a bound that is no instant in UTC to the second, a day the calendar lacks, a field or a key it does not name', () => {
    const message = 'A bound is an instant in UTC, as 2025-07-01T00:00:00Z';
    for (const from of ['2025-01-01', '2025-01-01T00:00:00+01:00', '2025-02-30T00:00:00Z', '']) {
      expect(refusals({ window: { field: 'CreatedDate', from } }), from).toEqual([
        `sample.window.from: ${message}`,
      ]);
    }
    expect(refusals({ window: { field: 'SystemModstamp', lastDays: 1 } })).toEqual([
      'sample.window.field: Invalid option: expected one of "CreatedDate"|"LastModifiedDate"',
    ]);
    expect(refusals({ window: { field: 'CreatedDate', lastDays: 1, days: 2 } })).toEqual([
      'sample.window: Unrecognized key: "days"',
    ]);
    expect(refusals({ window: { field: 'CreatedDate', lastDays: 36_501 } })).toEqual([
      'sample.window.lastDays: Too big: expected number to be <=36500',
    ]);
  });

  it('turns a date into the instant a window holds: its midnight, or as an end the next one', () => {
    expect(forgeSampleWindowBound('2025-06-30', false)).toBe('2025-06-30T00:00:00Z');
    expect(forgeSampleWindowBound('2025-06-30', true)).toBe('2025-07-01T00:00:00Z');
    expect(forgeSampleWindowBound('2024-12-31', true)).toBe('2025-01-01T00:00:00Z');
    expect(forgeSampleWindowBound('2025-06-30T12:00:00Z', true)).toBe('2025-06-30T12:00:00Z');
    for (const text of ['2025-02-30', '30/06/2025', '2025-06-30T12:00Z', 'yesterday']) {
      expect(forgeSampleWindowBound(text, false), text).toBeUndefined();
    }
  });

  it('takes one stratum field of each object at most, the object form beside the field alone', () => {
    expect(refusals({ strata: ['RecordTypeId', 'Case.Status', 'Lead.Status'] })).toEqual([]);
    expect(refusals({ strata: ['RecordTypeId', 'OwnerId'] })).toEqual([
      'sample.strata.1: OwnerId: the roots are stratified by one field of every object at most',
    ]);
    expect(refusals({ strata: ['Case.Status', 'case.Origin'] })).toEqual([
      'sample.strata.1: case.Origin: the roots of case are stratified by one field at most',
    ]);
    expect(refusals({ strata: ['Account.Owner.Name'] })).toEqual([
      'sample.strata.0: A stratum is a field, as RecordTypeId, or an object and its field, as Account.RecordTypeId',
    ]);
    expect(refusals({ strata: Array.from({ length: 21 }, (_, i) => `O${i}.F`) })).toEqual([
      'sample.strata: Too big: expected array to have <=20 items',
    ]);
  });

  it('takes a filter of the roots as an object filter is taken, fifty objects at most', () => {
    expect(
      refusals({
        rootWhere: {
          Account: 'Id IN (SELECT AccountId FROM Case WHERE CreatedDate = LAST_N_DAYS:90)',
        },
      }),
    ).toEqual([]);
    expect(refusals({ rootWhere: { Account: "Name = 'x';" } })).toEqual([
      'sample.rootWhere.Account: SOQL filter must not contain comment markers (--, /*, */) or trailing semicolon',
    ]);
    expect(refusals({ rootWhere: { 'Account Name': 'x = 1' } })).toEqual([
      'sample.rootWhere.Account Name: Invalid key in record',
    ]);
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`O${i}`, 'x = 1']));
    expect(refusals({ rootWhere: many })).toEqual([
      'sample.rootWhere: The roots of 50 objects at most are filtered',
    ]);
  });

  it('refuses a filter of the roots of an object copied whole or left out, which would choose nothing', () => {
    expect(refusals({ whole: ['Account'], rootWhere: { Account: 'x = 1' } })).toEqual([
      'inputMode: The sample filters the roots of an object it copies whole, every record of which comes: Account. Take each out of whole, or filter the object itself (objectSoqlFilters), which leaves records out of the copy',
    ]);
    expect(
      refusals({ rootWhere: { Lead: 'x = 1', Case: 'y = 2' } }, { excludedObjects: ['Case'] }),
    ).toEqual([
      'inputMode: The sample filters the roots of an object the run leaves out: Case. Take each out of one list or the other',
    ]);
  });
});

/**
 * A query clones the records it chooses, each with what the clone of that
 * record would copy (`records`), or reads whole tables as before 1.81.0
 * (`tables`, and absent).
 */
describe('a clone from the records a query chooses', () => {
  const QUERY = {
    ...createValidForgeConfig(),
    inputMode: 'soql',
    recordId: undefined,
    soqlQuery:
      "SELECT Id FROM Account WHERE Industry = 'Energy' ORDER BY CreatedDate DESC LIMIT 50",
  };

  function refusals(config: Record<string, unknown>): string[] {
    const parsed = forgeConfigSchemaStrict.safeParse(config);
    return parsed.success
      ? []
      : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
  }

  it('keeps its scope and the most roots through the parse a journal and the panel are read with', () => {
    // Dropped, a run sent to clone the records a query chooses would reach
    // the executor as one that reads whole tables.
    const parsed = forgeConfigSchema.parse({ ...QUERY, queryScope: 'records', maxRoots: 500 });
    expect(parsed.queryScope).toBe('records');
    expect(parsed.maxRoots).toBe(500);
    expect(forgeConfigSchema.parse(QUERY)).not.toHaveProperty('queryScope');
    expect(refusals({ ...QUERY, queryScope: 'records', maxRoots: 2_000 })).toEqual([]);
    expect(refusals({ ...QUERY, queryScope: 'tables' })).toEqual([]);
    expectTypeOf<z.infer<typeof forgeQueryScopeSchema>>().toEqualTypeOf<ForgeQueryScope>();
  });

  it('is kept by a template saved from the SOQL tab', () => {
    const template = createValidForgeTemplate();
    const parsed = forgeTemplateSchema.parse({
      ...template,
      config: {
        ...(template.config as Record<string, unknown>),
        inputMode: 'soql',
        soqlQuery: QUERY.soqlQuery,
        queryScope: 'records',
        maxRoots: 300,
      },
    });
    expect(parsed.config).toMatchObject({ queryScope: 'records', maxRoots: 300 });
  });

  it('refuses a scope off a query, and a most roots off a scope of records', () => {
    expect(refusals({ ...createValidForgeConfig(), queryScope: 'records' })).toEqual([
      "queryScope: queryScope says what a query clones, and goes with inputMode 'soql' alone, not 'record'",
    ]);
    expect(refusals({ ...QUERY, maxRoots: 300 })).toEqual([
      "maxRoots: maxRoots bounds the records a query chooses to clone, and goes with queryScope 'records' alone",
    ]);
    expect(refusals({ ...QUERY, queryScope: 'tables', maxRoots: 300 })).toHaveLength(1);
  });

  it('refuses a most roots past what any run takes', () => {
    expect(refusals({ ...QUERY, queryScope: 'records', maxRoots: 2_001 })).toEqual([
      'maxRoots: Too big: expected number to be <=2000',
    ]);
    expect(refusals({ ...QUERY, queryScope: 'records', maxRoots: 0 })).toEqual([
      'maxRoots: Too small: expected number to be >=1',
    ]);
  });

  it('refuses a query of records that would read others than it returns, in the words of the way out', () => {
    expect(
      refusals({
        ...QUERY,
        queryScope: 'records',
        soqlQuery: 'SELECT Id FROM Account LIMIT 10 OFFSET 10',
      }),
    ).toEqual([
      'soqlQuery: The query’s OFFSET changes the records it returns, and the clone would read others than it shows: take it out, and choose the records by WHERE, ORDER BY and LIMIT',
    ]);
    // Read as tables, as before 1.81.0, the same query is the run's to read.
    expect(refusals({ ...QUERY, soqlQuery: 'SELECT Id FROM Account LIMIT 10 OFFSET 10' })).toEqual(
      [],
    );
    expect(
      queryScopeConfigIssue({
        inputMode: 'soql',
        queryScope: 'records',
        soqlQuery: 'SELECT Id FROM Account LIMIT 2001',
      })?.field,
    ).toBe('soqlQuery');
    expect(
      queryScopeConfigIssue({
        inputMode: 'soql',
        queryScope: 'records',
        soqlQuery: QUERY.soqlQuery,
      }),
    ).toBeUndefined();
  });

  it('refuses a scope on a clone of the whole org beside the refusal of the clone itself', () => {
    expect(
      refusals({
        ...createValidForgeConfig(),
        inputMode: 'org',
        depth: 'all',
        recordId: undefined,
        queryScope: 'records',
      }),
    ).toEqual([
      "queryScope: queryScope says what a query clones, and goes with inputMode 'soql' alone, not 'org'",
    ]);
  });
});

describe('forgeConfigSchema', () => {
  it('should parse valid config with auto batchSize', () => {
    const result = forgeConfigSchema.parse(createValidForgeConfig());
    expect(result.inputMode).toBe('record');
    expect(result.batchSize).toBe('auto');
    expect(result.anonymizePII).toBe(true);
  });

  it('should parse valid config with numeric batchSize', () => {
    const result = forgeConfigSchema.parse({ ...createValidForgeConfig(), batchSize: 200 });
    expect(result.batchSize).toBe(200);
  });

  it('should parse config with optional fields omitted', () => {
    const config = {
      inputMode: 'soql',
      soqlQuery: 'SELECT Id FROM Account',
      depth: 'direct',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      anonymizePII: false,
      skipEmpty: true,
      batchSize: 'auto',
    };
    const result = forgeConfigSchema.parse(config);
    expect(result.recordId).toBeUndefined();
    expect(result.customDepth).toBeUndefined();
  });

  it('should reject empty sourceOrgId', () => {
    expect(() =>
      forgeConfigSchema.parse({ ...createValidForgeConfig(), sourceOrgId: '' }),
    ).toThrow();
  });

  it('should reject empty targetOrgId', () => {
    expect(() =>
      forgeConfigSchema.parse({ ...createValidForgeConfig(), targetOrgId: '' }),
    ).toThrow();
  });

  it('should reject invalid inputMode', () => {
    expect(() =>
      forgeConfigSchema.parse({ ...createValidForgeConfig(), inputMode: 'csv' }),
    ).toThrow();
  });

  it('should reject invalid depth', () => {
    expect(() => forgeConfigSchema.parse({ ...createValidForgeConfig(), depth: 'deep' })).toThrow();
  });

  it('should reject zero batchSize number', () => {
    expect(() => forgeConfigSchema.parse({ ...createValidForgeConfig(), batchSize: 0 })).toThrow();
  });

  it('should reject negative batchSize number', () => {
    expect(() =>
      forgeConfigSchema.parse({ ...createValidForgeConfig(), batchSize: -10 }),
    ).toThrow();
  });

  it('should reject non-integer customDepth', () => {
    expect(() =>
      forgeConfigSchema.parse({ ...createValidForgeConfig(), customDepth: 2.5 }),
    ).toThrow();
  });

  it('keeps the choice to write emails and phone numbers as they are, which the run reads', () => {
    const result = forgeConfigSchema.parse({
      ...createValidForgeConfig(),
      keepContactPoints: true,
    });

    expect(result.keepContactPoints).toBe(true);
    // Left out, the run neutralizes them: nothing is filled in for it.
    expect(forgeConfigSchema.parse(createValidForgeConfig())).not.toHaveProperty(
      'keepContactPoints',
    );
  });

  it('keeps whose the records go in as, same or me, which the run reads, and refuses any other word', () => {
    expect(forgeConfigSchema.parse({ ...createValidForgeConfig(), owners: 'same' }).owners).toBe(
      'same',
    );
    // Left out, each kind of run keeps its own default: nothing is filled in for it.
    expect(forgeConfigSchema.parse(createValidForgeConfig())).not.toHaveProperty('owners');
    expect(() =>
      forgeConfigSchema.parse({ ...createValidForgeConfig(), owners: 'match' }),
    ).toThrow();
  });

  it('refuses a choice about contact points that is not a yes or a no', () => {
    expect(() =>
      forgeConfigSchema.parse({ ...createValidForgeConfig(), keepContactPoints: 'yes' }),
    ).toThrow();
  });

  it("keeps that the run applies the target's assignment rules, and refuses anything but a yes or a no", () => {
    expect(
      forgeConfigSchema.parse({ ...createValidForgeConfig(), applyAssignmentRules: true })
        .applyAssignmentRules,
    ).toBe(true);
    expect(forgeConfigSchema.parse(createValidForgeConfig()).applyAssignmentRules).toBeUndefined();
    expect(() =>
      forgeConfigSchema.parse({ ...createValidForgeConfig(), applyAssignmentRules: 'yes' }),
    ).toThrow();
  });
});

// ─── Node Schema Tests ───────────────────────────────────────────────────────

describe('forgeGraphNodeSchema', () => {
  it('should parse valid node', () => {
    const result = forgeGraphNodeSchema.parse(createValidForgeGraphNode());
    expect(result.objectApiName).toBe('Account');
    expect(result.status).toBe('idle');
  });

  it('keeps the label discovery gave the object, which the parse used to drop', () => {
    const result = forgeGraphNodeSchema.parse({
      ...createValidForgeGraphNode(),
      objectApiName: 'Invoice__c',
      label: 'Invoice',
    });
    expect(result.label).toBe('Invoice');
    expect(forgeGraphNodeSchema.parse(createValidForgeGraphNode())).not.toHaveProperty('label');
  });

  it('should reject progress > 100', () => {
    expect(() =>
      forgeGraphNodeSchema.parse({ ...createValidForgeGraphNode(), progress: 150 }),
    ).toThrow();
  });

  it('should reject progress < 0', () => {
    expect(() =>
      forgeGraphNodeSchema.parse({ ...createValidForgeGraphNode(), progress: -1 }),
    ).toThrow();
  });

  it('should reject negative recordCount', () => {
    expect(() =>
      forgeGraphNodeSchema.parse({ ...createValidForgeGraphNode(), recordCount: -5 }),
    ).toThrow();
  });

  it('should reject negative fieldCount', () => {
    expect(() =>
      forgeGraphNodeSchema.parse({ ...createValidForgeGraphNode(), fieldCount: -1 }),
    ).toThrow();
  });

  it('should reject empty objectApiName', () => {
    expect(() =>
      forgeGraphNodeSchema.parse({ ...createValidForgeGraphNode(), objectApiName: '' }),
    ).toThrow();
  });

  it('should reject invalid status', () => {
    expect(() =>
      forgeGraphNodeSchema.parse({ ...createValidForgeGraphNode(), status: 'pending' }),
    ).toThrow();
  });

  it('should reject missing required fields', () => {
    expect(() => forgeGraphNodeSchema.parse({ objectApiName: 'Account' })).toThrow();
  });

  it('keeps that the user left a node out, which the run holds back rows for', () => {
    // Dropped by the parse, a node unchecked on the page reached the run as
    // one discovery left out, and its dependents were sent to be refused.
    const leftOut = { ...createValidForgeGraphNode(), included: false, leftOutByUser: true };
    expect(forgeGraphNodeSchema.parse(leftOut).leftOutByUser).toBe(true);
    expect(forgeGraphNodeSchema.parse(createValidForgeGraphNode()).leftOutByUser).toBeUndefined();
    expect(() => forgeGraphNodeSchema.parse({ ...leftOut, leftOutByUser: 'yes' })).toThrow();
    // What the compliance report says a field is written with, kept as well.
    const facts = { Birthdate: { type: 'date', required: true }, Notes__c: { type: 'textarea' } };
    const node = { ...createValidForgeGraphNode(), piiFieldFacts: facts };
    expect(forgeGraphNodeSchema.parse(node).piiFieldFacts).toEqual(facts);
    // And the checkboxes the run copies because they say what a person chose.
    const optOuts = ['Religion_Opt_Out__c'];
    expect(forgeGraphNodeSchema.parse({ ...node, optOuts }).optOuts).toEqual(optOuts);
  });

  it('keeps that nobody counted a node, so the graph a run keeps in its history says so too', () => {
    // Dropped by the parse, a starter template's zeros would come back from
    // the history as counted tables, every one of them empty.
    const uncounted = { ...createValidForgeGraphNode(), recordCount: 0, recordCountUnknown: true };
    expect(forgeGraphNodeSchema.parse(uncounted).recordCountUnknown).toBe(true);
    expect(
      forgeGraphNodeSchema.parse(createValidForgeGraphNode()).recordCountUnknown,
    ).toBeUndefined();
    expect(() => forgeGraphNodeSchema.parse({ ...uncounted, recordCountUnknown: 1 })).toThrow();
  });
});

// ─── Edge Schema Tests ───────────────────────────────────────────────────────

describe('forgeGraphEdgeSchema', () => {
  it('should parse valid edge', () => {
    const result = forgeGraphEdgeSchema.parse(createValidForgeGraphEdge());
    expect(result.sourceObject).toBe('Account');
    expect(result.type).toBe('master-detail');
  });

  it('should accept lookup type', () => {
    const result = forgeGraphEdgeSchema.parse({ ...createValidForgeGraphEdge(), type: 'lookup' });
    expect(result.type).toBe('lookup');
  });

  it('should reject empty sourceObject', () => {
    expect(() =>
      forgeGraphEdgeSchema.parse({ ...createValidForgeGraphEdge(), sourceObject: '' }),
    ).toThrow();
  });

  it('should reject empty targetObject', () => {
    expect(() =>
      forgeGraphEdgeSchema.parse({ ...createValidForgeGraphEdge(), targetObject: '' }),
    ).toThrow();
  });

  it('should reject empty relationshipName', () => {
    expect(() =>
      forgeGraphEdgeSchema.parse({ ...createValidForgeGraphEdge(), relationshipName: '' }),
    ).toThrow();
  });

  it('should reject invalid type', () => {
    expect(() =>
      forgeGraphEdgeSchema.parse({ ...createValidForgeGraphEdge(), type: 'hierarchical' }),
    ).toThrow();
  });

  it('keeps the flag of a lookup no write can set, which the graph carries back from the page to a run', () => {
    // Stripped on the way, a person account's lookup at its contact ordered
    // the run's writes again: the contact before the account.
    const result = forgeGraphEdgeSchema.parse({ ...createValidForgeGraphEdge(), settable: false });
    expect(result.settable).toBe(false);
    expect(() =>
      forgeGraphEdgeSchema.parse({ ...createValidForgeGraphEdge(), settable: 'no' }),
    ).toThrow();
  });

  it('keeps the flag of a lookup only an insert sets, which the graph carries back from the page to a run', () => {
    // Stripped on the way, the run wrote such a lookup's child before its
    // parent where nothing forced it to, and the lookup stayed empty.
    const result = forgeGraphEdgeSchema.parse({ ...createValidForgeGraphEdge(), insertOnly: true });
    expect(result.insertOnly).toBe(true);
    expect(() =>
      forgeGraphEdgeSchema.parse({ ...createValidForgeGraphEdge(), insertOnly: 'yes' }),
    ).toThrow();
  });

  it('keeps the flag of a relation no read follows, which the graph carries back from the page to a run', () => {
    // Stripped on the way, a clone one level deep read the cases its contacts
    // have at other accounts.
    const result = forgeGraphEdgeSchema.parse({ ...createValidForgeGraphEdge(), followed: false });
    expect(result.followed).toBe(false);
    expect(() =>
      forgeGraphEdgeSchema.parse({ ...createValidForgeGraphEdge(), followed: 'no' }),
    ).toThrow();
  });
});

// ─── Graph Schema Tests ──────────────────────────────────────────────────────

describe('forgeGraphSchema', () => {
  it('should parse valid graph', () => {
    const result = forgeGraphSchema.parse(createValidForgeGraph());
    expect(result.nodes).toHaveLength(1);
    expect(result.edges).toHaveLength(1);
    expect(result.totalRecords).toBe(100);
  });

  it('should parse graph with empty nodes and edges', () => {
    const graph = {
      nodes: [],
      edges: [],
      totalRecords: 0,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    };
    const result = forgeGraphSchema.parse(graph);
    expect(result.nodes).toHaveLength(0);
  });

  it('keeps how the source org classifies its fields, and an answer of any length', () => {
    const classification = {
      readFor: ['Account', 'Contact'],
      requests: 1,
      refused: [{ objectApiName: 'Contact', message: 'INSUFFICIENT_ACCESS' }],
      hidden: [
        {
          objectApiName: 'Account',
          fieldApiName: 'Badge__c',
          classification: { complianceGroups: ['GDPR'], classification: 'PII' },
        },
      ],
      copied: [
        {
          objectApiName: 'Account',
          fieldApiName: 'Consent__c',
          classification: { complianceGroups: ['GDPR'], classification: 'PII' },
          kind: 'optOut',
        },
      ],
    };
    const kept = (over: object) =>
      forgeGraphSchema.parse({
        ...createValidForgeGraph(),
        classification: { ...classification, ...over },
      }).classification;

    expect(kept({})).toEqual(classification);
    const refused = [{ objectApiName: 'Contact', message: 'x'.repeat(5_000) }];
    expect(kept({ refused })?.refused[0]?.message).toHaveLength(2_000);
    expect(() => kept({ requests: -1 })).toThrow();
  });

  it('should reject negative totalRecords', () => {
    expect(() =>
      forgeGraphSchema.parse({ ...createValidForgeGraph(), totalRecords: -1 }),
    ).toThrow();
  });

  it('should reject negative estimatedSizeMB', () => {
    expect(() =>
      forgeGraphSchema.parse({ ...createValidForgeGraph(), estimatedSizeMB: -0.5 }),
    ).toThrow();
  });

  it('should reject negative estimatedDurationSeconds', () => {
    expect(() =>
      forgeGraphSchema.parse({ ...createValidForgeGraph(), estimatedDurationSeconds: -10 }),
    ).toThrow();
  });

  it('should reject invalid nested node', () => {
    const graph = {
      nodes: [{ objectApiName: '' }],
      edges: [],
      totalRecords: 0,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    };
    expect(() => forgeGraphSchema.parse(graph)).toThrow();
  });
});

// ─── Template Schema Tests ───────────────────────────────────────────────────

describe('the objects a clone of the whole org leaves out, on its graph', () => {
  it('keeps them through a parse, with their reasons and the words of the org', () => {
    const graph = {
      ...createValidForgeGraph(),
      leftOut: [
        { objectApiName: 'AccountHistory', reason: 'history' },
        {
          objectApiName: 'Ledger__c',
          reason: 'unreadable',
          detail: 'MALFORMED_QUERY: a filter is required',
        },
      ],
    };

    expect(forgeGraphSchema.parse(graph)).toEqual(graph);
  });

  it('holds up to FORGE_LEFT_OUT_MAX of them, and refuses one more', () => {
    const many = (count: number) => ({
      ...createValidForgeGraph(),
      leftOut: Array.from({ length: count }, (_, i) => ({
        objectApiName: `Gone${i}__c`,
        reason: 'missingInTarget',
      })),
    });

    expect(forgeGraphSchema.safeParse(many(FORGE_LEFT_OUT_MAX)).success).toBe(true);
    expect(forgeGraphSchema.safeParse(many(FORGE_LEFT_OUT_MAX + 1)).success).toBe(false);
  });

  it('refuses a reason the contract does not give, and an object name no org gives', () => {
    const graph = createValidForgeGraph();
    expect(
      forgeGraphSchema.safeParse({ ...graph, leftOut: [{ objectApiName: 'A__c', reason: 'gone' }] })
        .success,
    ).toBe(false);
    expect(
      forgeGraphSchema.safeParse({
        ...graph,
        leftOut: [{ objectApiName: 'Not an object', reason: 'empty' }],
      }).success,
    ).toBe(false);
  });

  it('keeps a graph kept without its relations so, and a count the org approximated so', () => {
    const graph = {
      ...createValidForgeGraph(),
      nodes: [{ ...createValidForgeGraphNode(), recordCountApproximate: true }],
      edges: [],
      withoutEdges: true,
    };

    const parsed = forgeGraphSchema.parse(graph);

    expect(parsed.withoutEdges).toBe(true);
    expect(parsed.nodes[0].recordCountApproximate).toBe(true);
    expect(forgeGraphSchema.safeParse({ ...graph, withoutEdges: false }).success).toBe(false);
  });
});

describe('forgeTemplateSchema', () => {
  it('should parse valid template', () => {
    const result = forgeTemplateSchema.parse(createValidForgeTemplate());
    expect(result.id).toBe('tpl-001');
    expect(result.name).toBe('Full Account Hierarchy');
    expect(result.config.inputMode).toBe('record');
  });

  it('refuses a template of the clone of a whole org, as a mode and a depth it never held', () => {
    const template = createValidForgeTemplate();
    const config = template.config as Record<string, unknown>;

    const parsed = forgeTemplateSchema.safeParse({
      ...template,
      config: { ...config, inputMode: 'org', depth: 'all', recordId: undefined },
    });

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual([
      'config.inputMode',
      'config.depth',
    ]);
  });

  it('should not require sourceOrgId/targetOrgId in template config', () => {
    const template = createValidForgeTemplate();
    const result = forgeTemplateSchema.parse(template);
    expect(result.config).not.toHaveProperty('sourceOrgId');
    expect(result.config).not.toHaveProperty('targetOrgId');
  });

  it('carries a run’s choice to keep emails and phone numbers as they are, read back as saved', () => {
    const template = createValidForgeTemplate();
    const saved = {
      ...template,
      config: { ...(template.config as Record<string, unknown>), keepContactPoints: true },
    };

    // Written to the workspace's file and read back, as the extension keeps it.
    const result = forgeTemplateSchema.parse(JSON.parse(JSON.stringify(saved)));

    expect(result.config.keepContactPoints).toBe(true);
  });

  it('should reject empty id', () => {
    expect(() => forgeTemplateSchema.parse({ ...createValidForgeTemplate(), id: '' })).toThrow();
  });

  it('should reject empty name', () => {
    expect(() => forgeTemplateSchema.parse({ ...createValidForgeTemplate(), name: '' })).toThrow();
  });

  it('should reject negative objectCount', () => {
    expect(() =>
      forgeTemplateSchema.parse({ ...createValidForgeTemplate(), objectCount: -1 }),
    ).toThrow();
  });

  it('should reject negative recordCount', () => {
    expect(() =>
      forgeTemplateSchema.parse({ ...createValidForgeTemplate(), recordCount: -1 }),
    ).toThrow();
  });

  it('should reject empty createdAt', () => {
    expect(() =>
      forgeTemplateSchema.parse({ ...createValidForgeTemplate(), createdAt: '' }),
    ).toThrow();
  });

  it('should reject empty lastUsedAt', () => {
    expect(() =>
      forgeTemplateSchema.parse({ ...createValidForgeTemplate(), lastUsedAt: '' }),
    ).toThrow();
  });

  it('should allow empty description', () => {
    const result = forgeTemplateSchema.parse({
      ...createValidForgeTemplate(),
      description: '',
    });
    expect(result.description).toBe('');
  });

  it('keeps everything a run was given, read back from its file as saved', () => {
    const saved = {
      ...createValidForgeTemplate(),
      config: {
        ...(createValidForgeTemplate().config as Record<string, unknown>),
        excludedObjects: ['Task'],
        picklistValueMappings: [
          { object: 'Case', field: 'Reason__c', recordType: 'Claim', from: 'Other', to: 'General' },
        ],
        recordTypeMappings: [{ object: 'Case', from: 'Old_RT', to: null }],
        defaultValues: [{ object: 'Account', field: 'Region__c', value: 'EMEA' }],
        truncateFields: [{ object: 'Contact', field: 'Description' }],
        fieldExclusions: { Contact: ['Fax'] },
        ignoredGaps: ['validation_rule|Contact|||Phone_Format'],
      },
      anonymization: {
        rules: { email: 'hash' },
        fields: [
          { objectApiName: 'Contact', fieldNames: ['Email'] },
          { objectApiName: 'Account', fieldNames: [] },
        ],
      },
      files: { maxFileSizeMB: 20 },
    };

    const result = forgeTemplateSchema.parse(JSON.parse(JSON.stringify(saved)));

    expect(result.config).toEqual(saved.config);
    expect(result.anonymization?.fields).toEqual(saved.anonymization.fields);
    expect(result.files).toEqual({ maxFileSizeMB: 20 });
  });

  it('refuses a file size no call carries, and a field name no query could hold', () => {
    expect(
      forgeTemplateSchema.safeParse({ ...createValidForgeTemplate(), files: { maxFileSizeMB: 0 } })
        .success,
    ).toBe(false);
    expect(
      forgeTemplateSchema.safeParse({
        ...createValidForgeTemplate(),
        files: { maxFileSizeMB: 500 },
      }).success,
    ).toBe(false);
    expect(
      forgeTemplateSchema.safeParse({
        ...createValidForgeTemplate(),
        anonymization: {
          rules: {},
          fields: [{ objectApiName: 'Contact', fieldNames: ['Email; DELETE'] }],
        },
      }).success,
    ).toBe(false);
  });

  it('keeps the target org and the anonymization a run was saved with', () => {
    const result = forgeTemplateSchema.parse({
      ...createValidForgeTemplate(),
      targetOrgId: 'org-target',
      anonymization: {
        presetId: 'preset:gdpr-default',
        rules: { email: 'hash', phone: 'mask' },
      },
    });
    expect(result.targetOrgId).toBe('org-target');
    expect(result.anonymization).toEqual({
      presetId: 'preset:gdpr-default',
      rules: { email: 'hash', phone: 'mask' },
    });
  });

  it('refuses a method no anonymizer knows, or a category the panel has no row for', () => {
    const withRules = (rules: Record<string, string>) => ({
      ...createValidForgeTemplate(),
      anonymization: { rules },
    });
    expect(forgeTemplateSchema.safeParse(withRules({ email: 'scramble' })).success).toBe(false);
    expect(forgeTemplateSchema.safeParse(withRules({ biometric: 'hash' })).success).toBe(false);
  });

  it('still reads a template saved before the target org and anonymization were kept', () => {
    const result = forgeTemplateSchema.parse(createValidForgeTemplate());
    expect(result.targetOrgId).toBeUndefined();
    expect(result.anonymization).toBeUndefined();
  });
});

// ─── Forge v2 Enum Schema Tests ─────────────────────────────────────────────

describe('forgeBatchStrategySchema', () => {
  it('should accept all valid batch strategies', () => {
    const strategies = ['rest', 'bulk', 'auto'];
    for (const s of strategies) {
      expect(forgeBatchStrategySchema.parse(s)).toBe(s);
    }
  });

  it('should reject invalid batch strategy', () => {
    expect(() => forgeBatchStrategySchema.parse('stream')).toThrow();
  });
});

describe('forgeAnonymizationCategorySchema', () => {
  it('should accept all valid categories', () => {
    const categories = ['email', 'phone', 'name', 'address', 'ssn_id', 'financial', 'other'];
    for (const c of categories) {
      expect(forgeAnonymizationCategorySchema.parse(c)).toBe(c);
    }
  });

  it('should reject invalid category', () => {
    expect(() => forgeAnonymizationCategorySchema.parse('biometric')).toThrow();
  });
});

describe('forgeAnonymizationRulesSchema', () => {
  it('accepts a method for some of the categories', () => {
    expect(forgeAnonymizationRulesSchema.parse({ email: 'hash', phone: 'redact' })).toEqual({
      email: 'hash',
      phone: 'redact',
    });
  });

  it('refuses a method it does not know, and a category it does not know', () => {
    expect(forgeAnonymizationRulesSchema.safeParse({ email: 'encrypt' }).success).toBe(false);
    expect(forgeAnonymizationRulesSchema.safeParse({ biometric: 'hash' }).success).toBe(false);
  });
});

describe('forgeCycleStrategySchema', () => {
  it('should accept all valid cycle strategies', () => {
    const strategies = ['two_pass', 'upsert_external_id', 'nullable_lookup', 'unbreakable'];
    for (const s of strategies) {
      expect(forgeCycleStrategySchema.parse(s)).toBe(s);
    }
  });

  it('should reject invalid cycle strategy', () => {
    expect(() => forgeCycleStrategySchema.parse('delete_and_retry')).toThrow();
  });
});

// ─── Forge v2 Object Schema Tests ───────────────────────────────────────────

describe('forgeWaveSchema', () => {
  it('should parse valid wave', () => {
    const result = forgeWaveSchema.parse({
      order: 0,
      objectApiNames: ['Account', 'Contact'],
      totalRecords: 500,
      estimatedDurationSeconds: 30,
      estimatedApiCalls: 3,
    });
    expect(result.order).toBe(0);
    expect(result.objectApiNames).toHaveLength(2);
  });

  it('should reject negative order', () => {
    expect(() =>
      forgeWaveSchema.parse({
        order: -1,
        objectApiNames: [],
        totalRecords: 0,
        estimatedDurationSeconds: 0,
        estimatedApiCalls: 0,
      }),
    ).toThrow();
  });
});

describe('forgeCycleResolutionSchema', () => {
  it('should parse valid cycle resolution', () => {
    const result = forgeCycleResolutionSchema.parse({
      objects: ['Account', 'Contact'],
      strategy: 'two_pass',
      description: 'Break cycle via two-pass',
    });
    expect(result.strategy).toBe('two_pass');
  });

  it('should reject invalid strategy', () => {
    expect(() =>
      forgeCycleResolutionSchema.parse({ objects: [], strategy: 'invalid', description: '' }),
    ).toThrow();
  });
});

describe('forgePlanSchema', () => {
  it('should parse valid plan', () => {
    const result = forgePlanSchema.parse({
      waves: [
        {
          order: 0,
          objectApiNames: ['Account'],
          totalRecords: 10,
          estimatedDurationSeconds: 5,
          estimatedApiCalls: 1,
        },
      ],
      totalRecords: 10,
      totalApiCalls: 1,
      estimatedDurationSeconds: 5,
      cycleResolutions: [],
    });
    expect(result.waves).toHaveLength(1);
    expect(result.totalRecords).toBe(10);
  });

  it('should reject negative totalApiCalls', () => {
    expect(() =>
      forgePlanSchema.parse({
        waves: [],
        totalRecords: 0,
        totalApiCalls: -1,
        estimatedDurationSeconds: 0,
        cycleResolutions: [],
      }),
    ).toThrow();
  });
});

describe('forgeCheckpointSchema', () => {
  it('should parse valid checkpoint', () => {
    const result = forgeCheckpointSchema.parse({
      forgeId: 'forge-001',
      config: {
        inputMode: 'record',
        // 15-char strict Salesforce ID — forgeConfigSchema enforces the regex
        recordId: '001000000000123',
        depth: 'full',
        sourceOrgId: 'src',
        targetOrgId: 'tgt',
        anonymizePII: false,
        skipEmpty: false,
        batchSize: 'auto',
      },
      graph: {
        nodes: [],
        edges: [],
        totalRecords: 0,
        estimatedSizeMB: 0,
        estimatedDurationSeconds: 0,
      },
      plan: {
        waves: [],
        totalRecords: 0,
        totalApiCalls: 0,
        estimatedDurationSeconds: 0,
        cycleResolutions: [],
      },
      currentWaveIndex: 0,
      currentObjectIndex: 0,
      currentBatchIndex: 0,
      remapperState: { '001OLD': '001NEW' },
      completedObjects: ['Account'],
      timestamp: '2026-03-11T00:00:00.000Z',
    });
    expect(result.forgeId).toBe('forge-001');
    expect(result.remapperState['001OLD']).toBe('001NEW');
  });

  it('should reject negative currentWaveIndex', () => {
    expect(() =>
      forgeCheckpointSchema.parse({
        forgeId: 'x',
        config: {
          inputMode: 'record',
          recordId: 'x',
          depth: 'direct',
          sourceOrgId: 'a',
          targetOrgId: 'b',
          anonymizePII: false,
          skipEmpty: false,
          batchSize: 'auto',
        },
        graph: {
          nodes: [],
          edges: [],
          totalRecords: 0,
          estimatedSizeMB: 0,
          estimatedDurationSeconds: 0,
        },
        plan: {
          waves: [],
          totalRecords: 0,
          totalApiCalls: 0,
          estimatedDurationSeconds: 0,
          cycleResolutions: [],
        },
        currentWaveIndex: -1,
        currentObjectIndex: 0,
        currentBatchIndex: 0,
        remapperState: {},
        completedObjects: [],
        timestamp: 'x',
      }),
    ).toThrow();
  });
});

describe('forgeFileCopyOptionSchema', () => {
  it('takes a whole number of megabytes from one to what one call carries', () => {
    expect(
      forgeFileCopyOptionSchema.safeParse({ maxFileSizeMB: 10, acceptedAsIs: false }).success,
    ).toBe(true);
    expect(
      forgeFileCopyOptionSchema.safeParse({ maxFileSizeMB: 35, acceptedAsIs: true }).success,
    ).toBe(true);
  });

  it('refuses a size the API would not take in one call, and one that is not a size', () => {
    for (const maxFileSizeMB of [0, 36, 2.5, -1]) {
      expect(
        forgeFileCopyOptionSchema.safeParse({ maxFileSizeMB, acceptedAsIs: false }).success,
      ).toBe(false);
    }
  });

  it('needs the acceptance said either way', () => {
    expect(forgeFileCopyOptionSchema.safeParse({ maxFileSizeMB: 10 }).success).toBe(false);
  });
});

describe('the decisions taken on the Gaps tab', () => {
  it('keeps every decision a run reads, and a simulation', () => {
    const parsed = forgeConfigSchema.parse({
      ...createValidForgeConfig(),
      dryRun: true,
      picklistValueMappings: [
        { object: 'Case', field: 'Reason__c', recordType: 'Claim', from: 'Other', to: 'General' },
        { object: 'Case', field: 'Reason__c', from: 'Legacy', to: null },
      ],
      recordTypeMappings: [{ object: 'Case', from: 'Old_RT', to: null }],
      defaultValues: [{ object: 'Account', field: 'Region__c', value: 'EMEA' }],
      truncateFields: [{ object: 'Contact', field: 'Description' }],
      excludedObjects: ['Task'],
      ignoredGaps: ['validation_rule|Contact|||Phone_Format'],
    });

    expect(parsed.dryRun).toBe(true);
    expect(parsed.picklistValueMappings?.[1]).toEqual({
      object: 'Case',
      field: 'Reason__c',
      from: 'Legacy',
      to: null,
    });
    expect(parsed.excludedObjects).toEqual(['Task']);
  });

  it('takes a package’s record type by its namespaced name, as long as a DeveloperName and a namespace make it', () => {
    // 15 characters of namespace, `__`, and 80 of DeveloperName.
    const longest = `${'n'.repeat(15)}__${'R'.repeat(80)}`;
    const parsed = forgeConfigSchema.parse({
      ...createValidForgeConfig(),
      picklistValueMappings: [
        { object: 'Account', field: 'Tier__c', recordType: longest, from: 'A', to: 'B' },
      ],
      recordTypeMappings: [{ object: 'Account', from: 'ns__Retail', to: longest }],
    });

    expect(parsed.recordTypeMappings).toEqual([
      { object: 'Account', from: 'ns__Retail', to: longest },
    ]);
    expect(
      forgeConfigSchema.safeParse({
        ...createValidForgeConfig(),
        recordTypeMappings: [{ object: 'Account', from: `${longest}X`, to: null }],
      }).success,
    ).toBe(false);
    expect(
      forgeConfigSchema.safeParse({
        ...createValidForgeConfig(),
        recordTypeMappings: [{ object: 'Account', from: "ns__Retail' OR", to: null }],
      }).success,
    ).toBe(false);
  });

  it('refuses a name a query or a row could not hold, and lists past their bound', () => {
    expect(() =>
      forgeConfigSchema.parse({ ...createValidForgeConfig(), excludedObjects: ['Task; DELETE'] }),
    ).toThrow();
    expect(() =>
      forgeConfigSchema.parse({
        ...createValidForgeConfig(),
        truncateFields: [{ object: 'Contact', field: 'Desc ription' }],
      }),
    ).toThrow();
    expect(() =>
      forgeConfigSchema.parse({
        ...createValidForgeConfig(),
        excludedObjects: Array.from({ length: 501 }, (_, i) => `Object_${i}__c`),
      }),
    ).toThrow();
  });

  it('keeps the gaps whose rows the run holds back, each under the object its id names', () => {
    const skippedRows = [
      { object: 'Case', gapId: 'picklist_value_refused|Case|Reason__c|Claim|Other' },
      { object: 'Opportunity', gapId: 'currency_inactive|Opportunity|CurrencyIsoCode||CHF' },
    ];
    expect(
      forgeConfigSchema.parse({ ...createValidForgeConfig(), skippedRows }).skippedRows,
    ).toEqual(skippedRows);
    expect(
      forgeTemplateSchema.parse({
        ...createValidForgeTemplate(),
        config: { ...(createValidForgeTemplate().config as Record<string, unknown>), skippedRows },
      }).config.skippedRows,
    ).toEqual(skippedRows);
  });

  it('refuses rows held back under an object their gap is not of, or past their bound', () => {
    expect(
      forgeConfigSchema.safeParse({
        ...createValidForgeConfig(),
        skippedRows: [{ object: 'Account', gapId: 'picklist_value_refused|Case|Reason__c||Other' }],
      }).success,
    ).toBe(false);
    expect(
      forgeConfigSchema.safeParse({
        ...createValidForgeConfig(),
        skippedRows: [{ object: 'Case', gapId: 'Case' }],
      }).success,
    ).toBe(false);
    expect(
      forgeConfigSchema.safeParse({
        ...createValidForgeConfig(),
        skippedRows: Array.from({ length: 501 }, (_, i) => ({
          object: 'Case',
          gapId: `picklist_value_refused|Case|Reason__c||V${i}`,
        })),
      }).success,
    ).toBe(false);
  });
});
