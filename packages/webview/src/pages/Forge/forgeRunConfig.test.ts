import { describe, it, expect } from 'vitest';
import { forgeTemplateSchema } from '@sandforge/shared';
import type { ForgeConfig, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import {
  carriedChoices,
  carriedNarrowing,
  clonesFromRecords,
  clonesWholeOrg,
  configSubject,
  inputModeKeyOf,
  templateFromRun,
  withCarried,
  withoutNarrowing,
  withoutOrgs,
} from './forgeRunConfig';
import type { RunToSave } from './forgeRunConfig';

describe('clonesFromRecords', () => {
  it('holds of a run from a record id, and of no run with no record', () => {
    expect(clonesFromRecords({ inputMode: 'record', recordId: '001000000000001AAA' })).toBe(true);
    expect(clonesFromRecords({ inputMode: 'record' })).toBe(false);
    expect(clonesFromRecords({ inputMode: 'soql', recordId: '001000000000001AAA' })).toBe(false);
    expect(clonesFromRecords(null)).toBe(false);
  });

  it('holds of a query that clones the records it chooses, and not of one read as tables', () => {
    const soqlQuery = "SELECT Id FROM Account WHERE Industry = 'Energy'";
    expect(clonesFromRecords({ inputMode: 'soql', soqlQuery, queryScope: 'records' })).toBe(true);
    expect(clonesFromRecords({ inputMode: 'soql', soqlQuery, queryScope: 'tables' })).toBe(false);
    expect(clonesFromRecords({ inputMode: 'soql', soqlQuery })).toBe(false);
  });
});

const RECORD_RUN: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'custom',
  customDepth: 4,
  maxNodes: 200,
  sourceOrgId: 'org-source',
  targetOrgId: 'org-target',
  anonymizePII: true,
  skipEmpty: true,
  batchSize: 'auto',
  expandOrphanParents: true,
  maxRecordsPerObject: 500,
  fieldMappings: { Account: { Region__c: 'Region__pc' } },
};

function run(overrides: Partial<RunToSave> = {}): RunToSave {
  return {
    id: 'tpl-1',
    name: '  Weekly accounts  ',
    description: ' Account 360 for the dev sandbox ',
    config: RECORD_RUN,
    anonymizationRules: {
      email: 'hash',
      phone: 'mask',
      name: 'fake',
      address: 'fake',
      ssn_id: 'redact',
      financial: 'hash',
      other: 'nullify',
    },
    anonymizationPresetId: 'preset:gdpr-default',
    objectCount: 6,
    recordCount: 312,
    savedAt: '2026-09-01T08:00:00.000Z',
    ...overrides,
  };
}

describe('configSubject', () => {
  it('names what each input mode cloned', () => {
    expect(configSubject({ ...RECORD_RUN })).toBe('001000000000001AAA');
    expect(
      configSubject({ ...RECORD_RUN, inputMode: 'soql', soqlQuery: 'SELECT Id FROM Case' }),
    ).toBe('SELECT Id FROM Case');
    expect(configSubject({ ...RECORD_RUN, inputMode: 'template', templateId: 'account-360' })).toBe(
      'account-360',
    );
    expect(configSubject({ ...RECORD_RUN, inputMode: 'ai', aiPrompt: 'open cases' })).toBe(
      'open cases',
    );
  });

  it('names nothing of a clone of the whole org, which starts from nothing', () => {
    expect(
      configSubject({ ...RECORD_RUN, inputMode: 'org', depth: 'all', recordId: undefined }),
    ).toBeUndefined();
  });
});

describe('inputModeKeyOf', () => {
  it('names the tab each mode a page starts was run from, and a clone of the whole org by what it cloned', () => {
    expect(inputModeKeyOf('record')).toBe('forge.recordTab');
    expect(inputModeKeyOf('soql')).toBe('forge.soqlTab');
    expect(inputModeKeyOf('template')).toBe('forge.templateTab');
    expect(inputModeKeyOf('ai')).toBe('forge.aiTab');
    expect(inputModeKeyOf('org')).toBe('forge.wholeOrg');
  });
});

describe('clonesWholeOrg', () => {
  it('holds of a run of the whole org, by its input mode or by its depth, and of no other', () => {
    expect(clonesWholeOrg({ inputMode: 'org', depth: 'all' })).toBe(true);
    // A pairing the extension refuses still reads as the whole org's.
    expect(clonesWholeOrg({ inputMode: 'record', depth: 'all' })).toBe(true);
    expect(clonesWholeOrg({ inputMode: 'soql', depth: 'full' })).toBe(false);
    expect(clonesWholeOrg(null)).toBe(false);
    expect(clonesWholeOrg(undefined)).toBe(false);
  });
});

describe('carriedNarrowing', () => {
  it('names, by object, the carried choices that leave part of the source behind', () => {
    expect(
      carriedNarrowing({
        objectSoqlFilters: { Case: "Status = 'Closed'" },
        excludedObjects: ['Task', 'Event', 'Task'],
        skippedRows: [
          { object: 'Contact', gapId: 'g1' },
          { object: 'Contact', gapId: 'g2' },
        ],
        fieldExclusions: { Account: ['Fax'], Lead: [] },
        ownerMappings: { '005A': '005B' },
      }),
    ).toEqual({
      filtered: ['Case'],
      excluded: ['Task', 'Event'],
      heldBack: ['Contact'],
      fields: ['Account'],
    });
  });

  it('is null when what is carried only changes how rows are written', () => {
    expect(carriedNarrowing({})).toBeNull();
    expect(
      carriedNarrowing({
        ownerMappings: { '005A': '005B' },
        ignoredGaps: ['g'],
        fieldExclusions: {},
      }),
    ).toBeNull();
  });

  it('drops those choices, and keeps the others', () => {
    expect(
      withoutNarrowing({
        objectSoqlFilters: { Case: "Status = 'Closed'" },
        excludedObjects: ['Task'],
        skippedRows: [{ object: 'Contact', gapId: 'g1' }],
        fieldExclusions: { Account: ['Fax'] },
        ownerMappings: { '005A': '005B' },
        ignoredGaps: ['g'],
      }),
    ).toEqual({ ownerMappings: { '005A': '005B' }, ignoredGaps: ['g'] });
  });
});

describe('withoutOrgs', () => {
  it('drops the org pair and keeps every other field, those added later included', () => {
    const stored = withoutOrgs(RECORD_RUN);

    expect(stored).not.toHaveProperty('sourceOrgId');
    expect(stored).not.toHaveProperty('targetOrgId');
    expect(stored.fieldMappings).toEqual({ Account: { Region__c: 'Region__pc' } });
    expect(stored.maxNodes).toBe(200);
  });
});

describe('templateFromRun', () => {
  it("keeps the run's input, scope, anonymization and target org, and not its source", () => {
    const template = templateFromRun(run());

    expect(template).toEqual({
      id: 'tpl-1',
      name: 'Weekly accounts',
      description: 'Account 360 for the dev sandbox',
      config: withoutOrgs(RECORD_RUN),
      targetOrgId: 'org-target',
      anonymization: {
        presetId: 'preset:gdpr-default',
        rules: run().anonymizationRules,
      },
      objectCount: 6,
      recordCount: 312,
      createdAt: '2026-09-01T08:00:00.000Z',
      lastUsedAt: '2026-09-01T08:00:00.000Z',
    });
    expect(JSON.stringify(template)).not.toContain('org-source');
  });

  it('records no preset when none was picked in Review', () => {
    const template = templateFromRun(run({ anonymizationPresetId: '' }));

    expect(template.anonymization).not.toHaveProperty('presetId');
    expect(template.anonymization?.rules.email).toBe('hash');
  });

  describe('a template that keeps everything the run was given', () => {
    const node = (objectApiName: string, overrides: Partial<ForgeGraphNode> = {}) => ({
      objectApiName,
      recordCount: 10,
      fieldCount: 5,
      status: 'idle' as const,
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
      estimatedApiCalls: 0,
      batchStrategy: 'auto' as const,
      ...overrides,
    });
    const graph: ForgeGraph = {
      nodes: [
        node('Account', { piiFields: ['Phone'], anonymizeFields: [] }),
        node('Contact', { piiFields: ['Email', 'Phone'], anonymizeFields: ['Email'] }),
        node('Task', { included: false, leftOutByUser: true }),
        // Left out by discovery, not by the user: no choice of theirs.
        node('Asset', { included: false }),
        node('Case', { included: true }),
      ],
      edges: [],
      totalRecords: 50,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    };
    const decided: ForgeConfig = {
      ...RECORD_RUN,
      dryRun: true,
      // Case was put back in on the graph since; Lead is not on it.
      excludedObjects: ['Case', 'Lead'],
      picklistValueMappings: [{ object: 'Case', field: 'Reason__c', from: 'Other', to: 'General' }],
      ignoredGaps: ['validation_rule|Contact|||Phone_Format'],
    };

    it('keeps the objects left out as the graph shows them, and every decision', () => {
      const template = templateFromRun(run({ config: decided, graph }));

      expect(template.config.excludedObjects).toEqual(['Lead', 'Task']);
      expect(template.config.picklistValueMappings).toEqual(decided.picklistValueMappings);
      expect(template.config.ignoredGaps).toEqual(decided.ignoredGaps);
      expect(template.config.fieldMappings).toEqual(RECORD_RUN.fieldMappings);
      expect(template.config).not.toHaveProperty('dryRun');
    });

    it('keeps the fields anonymized on every object that holds personal ones, none included', () => {
      const template = templateFromRun(run({ config: decided, graph }));

      expect(template.anonymization?.fields).toEqual([
        { objectApiName: 'Account', fieldNames: [], asRead: ['Phone'] },
        { objectApiName: 'Contact', fieldNames: ['Email'], asRead: ['Phone'] },
      ]);
      expect(forgeTemplateSchema.parse(template)).toEqual(template);
      const whole = { ...graph.nodes[1]!, anonymizeFields: ['Email', 'Phone'] };
      expect(
        templateFromRun(run({ config: decided, graph: { ...graph, nodes: [whole] } })).anonymization
          ?.fields,
      ).toEqual([{ objectApiName: 'Contact', fieldNames: ['Email', 'Phone'] }]);
      // In the mode everything, that none was left is said: a field found since is anonymized.
      const everything: ForgeConfig = { ...decided, anonymizationMode: 'everything' };
      expect(
        templateFromRun(run({ config: everything, graph: { ...graph, nodes: [whole] } }))
          .anonymization?.fields,
      ).toEqual([{ objectApiName: 'Contact', fieldNames: ['Email', 'Phone'], asRead: [] }]);
      expect(
        templateFromRun(run({ config: { ...decided, anonymizePII: false }, graph })).anonymization,
      ).not.toHaveProperty('fields');
    });

    it('keeps the file copy and its size, never the acceptance, and none for a run that copied none', () => {
      const copying = templateFromRun(
        run({ graph, fileCopy: { enabled: true, maxFileSizeMB: 25 } }),
      );
      expect(copying.files).toEqual({ maxFileSizeMB: 25 });
      expect(JSON.stringify(copying)).not.toContain('acceptedAsIs');

      expect(
        templateFromRun(run({ graph, fileCopy: { enabled: false, maxFileSizeMB: 25 } })),
      ).not.toHaveProperty('files');
    });
  });
});

describe('carriedChoices', () => {
  it('takes the decisions, the objects left out, the exclusions, filters and mappings, only those set', () => {
    const skippedRows = [{ object: 'Case', gapId: 'currency_inactive|Case|CurrencyIsoCode||CHF' }];
    const carried = carriedChoices({
      ...RECORD_RUN,
      dryRun: true,
      excludedObjects: ['Task'],
      defaultValues: [{ object: 'Account', field: 'Region__c', value: 'EMEA' }],
      fieldExclusions: { Contact: ['Fax'] },
      objectSoqlFilters: { Account: "Type = 'Customer'" },
      skippedRows,
    });

    expect(carried).toEqual({
      fieldMappings: { Account: { Region__c: 'Region__pc' } },
      objectSoqlFilters: { Account: "Type = 'Customer'" },
      excludedObjects: ['Task'],
      defaultValues: [{ object: 'Account', field: 'Region__c', value: 'EMEA' }],
      fieldExclusions: { Contact: ['Fax'] },
      skippedRows,
    });
    expect(carriedChoices(null)).toEqual({});
  });

  it('keeps the choice to apply the assignment rules, which only Review can set, through the next Discover', () => {
    const fromTemplate = carriedChoices({ ...RECORD_RUN, applyAssignmentRules: true });

    expect(fromTemplate.applyAssignmentRules).toBe(true);
    // Rebuilt by the form, which has no control for it, the run still applies them.
    const rebuilt = { ...RECORD_RUN };
    delete (rebuilt as Partial<ForgeConfig>).fieldMappings;
    expect(withCarried(rebuilt, fromTemplate).applyAssignmentRules).toBe(true);
    expect(carriedChoices(RECORD_RUN)).not.toHaveProperty('applyAssignmentRules');
  });

  it('keeps whose the records go in as, set on Review, through the next Discover', () => {
    const chosen = carriedChoices({ ...RECORD_RUN, owners: 'same' });

    expect(chosen.owners).toBe('same');
    expect(withCarried({ ...RECORD_RUN }, chosen).owners).toBe('same');
    expect(carriedChoices(RECORD_RUN)).not.toHaveProperty('owners');
  });

  it('leaves the filter of a query’s root to the query, and carries those of other objects', () => {
    const soqlRun = {
      ...RECORD_RUN,
      inputMode: 'soql' as const,
      recordId: undefined,
      soqlQuery: "SELECT Id FROM Account WHERE Industry = 'Energy'",
    };
    expect(
      carriedChoices({ ...soqlRun, objectSoqlFilters: { Account: "Industry = 'Energy'" } }),
    ).not.toHaveProperty('objectSoqlFilters');
    expect(
      carriedChoices({
        ...soqlRun,
        objectSoqlFilters: { Account: "Industry = 'Energy'", Contact: 'Email != null' },
      }).objectSoqlFilters,
    ).toEqual({ Contact: 'Email != null' });
  });

  it('carries the filter Review → Controls set on the object of a query that chooses records, which its query no longer gives', () => {
    // Dropped, a replay of the clone would read every root the query chooses
    // again, past the filter the user set on them.
    const recordsRun = {
      ...RECORD_RUN,
      inputMode: 'soql' as const,
      recordId: undefined,
      soqlQuery: "SELECT Id FROM Account WHERE Industry = 'Energy'",
      queryScope: 'records' as const,
    };
    expect(
      carriedChoices({ ...recordsRun, objectSoqlFilters: { Account: "Type = 'Customer'" } })
        .objectSoqlFilters,
    ).toEqual({ Account: "Type = 'Customer'" });
  });
});

describe('withCarried', () => {
  const built = {
    inputMode: 'soql' as const,
    soqlQuery: "SELECT Id FROM Account WHERE Industry = 'Mining'",
    objectSoqlFilters: { Account: "Industry = 'Mining'" },
    depth: 'full' as const,
    sourceOrgId: 'org-source',
    targetOrgId: 'org-target',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto' as const,
  };

  it('merges the filters carried with those the form built, the query’s root winning', () => {
    const config = withCarried(built, {
      objectSoqlFilters: { Account: "Industry = 'Energy'", Contact: 'Email != null' },
      excludedObjects: ['Task'],
    });

    expect(config.objectSoqlFilters).toEqual({
      Account: "Industry = 'Mining'",
      Contact: 'Email != null',
    });
    expect(config.excludedObjects).toEqual(['Task']);
  });

  it('adds no filter when neither the form nor the run holds one', () => {
    const bare = { ...built };
    delete (bare as Partial<typeof built>).objectSoqlFilters;

    expect(withCarried(bare, { excludedObjects: ['Task'] })).not.toHaveProperty(
      'objectSoqlFilters',
    );
  });
});
