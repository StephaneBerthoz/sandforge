import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForgeOrchestrator } from './ForgeOrchestrator.js';
import type { ForgeOrchestratorDeps } from './ForgeOrchestrator.js';
import type {
  ForgeConfig,
  ForgeGraph,
  ForgeExecutionResult,
  ForgePlan,
  ForgeSampleOptions,
} from '@sandforge/shared';
import type { ForgeProgressEvent, ExecutionSummary, ForgeSampleStream } from './ForgeExecutor.js';
import type { ForgePlanGenerator } from './ForgePlanGenerator.js';

function createMockGraph(): ForgeGraph {
  return {
    nodes: [
      {
        objectApiName: 'Account',
        recordCount: 10,
        fieldCount: 5,
        status: 'idle',
        progress: 0,
        included: true,
        piiFields: [],
        anonymizeFields: [],
        errors: [],
        level: 0,
        successCount: 0,
        failureCount: 0,
        createableFieldCount: 0,
        estimatedSizeMB: 0,
        estimatedApiCalls: 0,
        batchStrategy: 'auto',
      },
    ],
    edges: [],
    totalRecords: 10,
    estimatedSizeMB: 0.01,
    estimatedDurationSeconds: 0.1,
  };
}

function createMockConfig(overrides?: Partial<ForgeConfig>): ForgeConfig {
  return {
    inputMode: 'record',
    recordId: '001XXXXXXXXXXXX',
    depth: 'direct',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto',
    ...overrides,
  };
}

function createMockSummary(overrides?: Partial<ExecutionSummary>): ExecutionSummary {
  return {
    successCount: 10,
    updatedCount: 0,
    linkedCount: 0,
    wouldInsertCount: 0,
    failedCount: 0,
    skippedCount: 0,
    remapCount: 5,
    errors: [],
    truncatedObjects: [],
    remapTable: {},
    existingRecords: [],
    existingSourceIds: [],
    updatedSourceIds: [],
    remapByObject: [],
    createdByObject: [],
    readByObject: [],
    failedReads: [],
    ...overrides,
  };
}

function createMockDeps(): ForgeOrchestratorDeps {
  return {
    discoveryService: {
      discover: vi.fn().mockResolvedValue(createMockGraph()),
      personalFields: vi.fn().mockReturnValue([]),
    } as unknown as ForgeOrchestratorDeps['discoveryService'],
    executor: {
      execute: vi.fn().mockResolvedValue(createMockSummary()),
      abort: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    } as unknown as ForgeOrchestratorDeps['executor'],
  };
}

describe('ForgeOrchestrator', () => {
  let deps: ForgeOrchestratorDeps;
  let orchestrator: ForgeOrchestrator;

  beforeEach(() => {
    deps = createMockDeps();
    orchestrator = new ForgeOrchestrator(deps);
  });

  describe('discover', () => {
    it('should delegate to discoveryService.discover', async () => {
      const config = createMockConfig();
      const graph = await orchestrator.discover(config);

      // The page is given no graph without its record: the walk stops there.
      expect(deps.discoveryService.discover).toHaveBeenCalledWith(config, {
        stopWithoutRecord: true,
      });
      expect(graph.nodes).toHaveLength(1);
      expect(graph.nodes[0].objectApiName).toBe('Account');
    });

    it('should pass options through to discoveryService.discover', async () => {
      const controller = new AbortController();
      const onProgress = vi.fn();
      const config = createMockConfig();

      await orchestrator.discover(config, { signal: controller.signal, onProgress, maxNodes: 25 });

      expect(deps.discoveryService.discover).toHaveBeenCalledWith(config, {
        signal: controller.signal,
        onProgress,
        maxNodes: 25,
        stopWithoutRecord: true,
      });
    });

    it('should not serve a cancelled discovery partial graph to the next identical request', async () => {
      // An aborted BFS returns what it had reached. Caching it meant Back,
      // then Discover on the same record, showed the truncated graph as if
      // it were complete.
      const partial = { ...createMockGraph(), nodes: [] };
      const full = createMockGraph();
      vi.mocked(deps.discoveryService.discover)
        .mockResolvedValueOnce(partial)
        .mockResolvedValueOnce(full);
      const controller = new AbortController();
      controller.abort();

      await orchestrator.discover(createMockConfig(), { signal: controller.signal });
      const second = await orchestrator.discover(createMockConfig());

      expect(deps.discoveryService.discover).toHaveBeenCalledTimes(2);
      expect(second).toBe(full);
    });

    it('looks for a record the source did not hold again, which may be back since', async () => {
      const found = createMockGraph();
      const gone = {
        ...found,
        nodes: found.nodes.map((node) => ({ ...node, recordCount: 0 })),
      };
      vi.mocked(deps.discoveryService.discover)
        .mockResolvedValueOnce(gone)
        .mockResolvedValueOnce(found);
      const config = createMockConfig();

      expect(await orchestrator.discover(config)).toBe(gone);
      expect(await orchestrator.discover(config)).toBe(found);
      expect(await orchestrator.discover(config)).toBe(found);
      expect(deps.discoveryService.discover).toHaveBeenCalledTimes(2);
    });

    it('serves a clone of the whole org discovered again from the cache, and discovers it anew once its filters change', async () => {
      const org = createMockConfig({ inputMode: 'org', depth: 'all', recordId: undefined });

      await orchestrator.discover(org);
      await orchestrator.discover({ ...org });
      expect(deps.discoveryService.discover).toHaveBeenCalledTimes(1);

      // A filter changes the counts, and an object it keeps no row of is
      // left out as empty: the graph discovered without it is not this one.
      const filtered = { ...org, objectSoqlFilters: { Account: "Type = 'Customer'" } };
      await orchestrator.discover(filtered);
      await orchestrator.discover({
        ...filtered,
        objectSoqlFilters: { Account: "Type = 'Customer'" },
      });
      expect(deps.discoveryService.discover).toHaveBeenCalledTimes(2);

      // The same filters given in another order are the same filters.
      const two = {
        ...org,
        objectSoqlFilters: { Account: "Type = 'Customer'", Case: "Status = 'New'" },
      };
      await orchestrator.discover(two);
      await orchestrator.discover({
        ...org,
        objectSoqlFilters: { Case: "Status = 'New'", Account: "Type = 'Customer'" },
      });
      expect(deps.discoveryService.discover).toHaveBeenCalledTimes(3);

      // Nor is a clone of the whole org the graph of one of its records.
      await orchestrator.discover(createMockConfig());
      expect(deps.discoveryService.discover).toHaveBeenCalledTimes(4);
    });

    it('discovers again a record discovered in the standard mode once the run anonymizes everything', async () => {
      // Kept ten minutes, the graph of the first answered the second: it names
      // the personal fields of the standard mode alone, and the run copied the
      // names of accounts and the texts while Review said all was anonymized.
      const everything = createMockGraph();
      everything.nodes[0].piiFields = ['Name', 'Description'];
      vi.mocked(deps.discoveryService.discover)
        .mockResolvedValueOnce(createMockGraph())
        .mockResolvedValueOnce(everything);
      const standard = createMockConfig({ anonymizePII: true });

      await orchestrator.discover(standard);
      const second = await orchestrator.discover({ ...standard, anonymizationMode: 'everything' });
      expect(second).toBe(everything);

      // A mode left out is the standard one, and each is served its own again.
      await orchestrator.discover({ ...standard, anonymizationMode: 'standard' });
      await orchestrator.discover({ ...standard, anonymizationMode: 'everything' });
      expect(deps.discoveryService.discover).toHaveBeenCalledTimes(2);
    });

    it('discovers again for more objects, for the filter of an object, and for an object put back in a clone of the whole org', async () => {
      const discover = vi.mocked(deps.discoveryService.discover);
      const record = createMockConfig();
      await orchestrator.discover(record, { maxNodes: 50 });
      await orchestrator.discover(record, { maxNodes: 200 });
      expect(discover).toHaveBeenCalledTimes(2);
      await orchestrator.discover({ ...record, objectSoqlFilters: { Case: 'IsClosed = false' } });
      expect(discover).toHaveBeenCalledTimes(3);

      // Discovered without its leads, the org has no node of them.
      const org = createMockConfig({ inputMode: 'org', depth: 'all', recordId: undefined });
      await orchestrator.discover({ ...org, excludedObjects: ['Lead'] });
      const whole = await orchestrator.discover(org);
      expect(discover).toHaveBeenCalledTimes(5);
      // Leaving an object out on Review does not have the org counted again.
      const again = await orchestrator.discover({ ...org, excludedObjects: ['Case'] });
      expect(again).toBe(whole);
      expect(discover).toHaveBeenCalledTimes(5);
    });

    it('should propagate errors from discoveryService', async () => {
      vi.mocked(deps.discoveryService.discover).mockRejectedValue(
        new Error('Cannot resolve root object'),
      );

      const config = createMockConfig();
      await expect(orchestrator.discover(config)).rejects.toThrow('Cannot resolve root object');
    });
  });

  describe('execute', () => {
    it('asks the executor for a simulation, with the decisions of the config, in both input modes', async () => {
      const decided = {
        dryRun: true,
        picklistValueMappings: [{ object: 'Account', field: 'Type', from: 'Old', to: 'New' }],
        recordTypeMappings: [{ object: 'Account', from: 'Retail', to: null }],
        defaultValues: [{ object: 'Account', field: 'Region__c', value: 'North' }],
        truncateFields: [{ object: 'Account', field: 'Name' }],
        ignoredGaps: ['value_too_long|Account|Name||'],
        skippedRows: [
          { object: 'Account', gapId: 'currency_inactive|Account|CurrencyIsoCode||CHF' },
        ],
      };
      const bare = {
        inputMode: 'soql' as const,
        recordId: undefined,
        soqlQuery: 'SELECT Id FROM Account',
        maxRecordsPerObject: undefined,
      };

      await orchestrator.execute(createMockGraph(), createMockConfig(decided));
      await orchestrator.execute(createMockGraph(), createMockConfig({ ...bare, ...decided }));
      await orchestrator.execute(createMockGraph(), createMockConfig());

      const optionsPassed = vi.mocked(deps.executor.execute).mock.calls.map((c) => c[4]);
      const decisions = {
        picklistValueMappings: decided.picklistValueMappings,
        recordTypeMappings: decided.recordTypeMappings,
        defaultValues: decided.defaultValues,
        truncateFields: decided.truncateFields,
        ignoredGaps: decided.ignoredGaps,
        skippedRows: decided.skippedRows,
      };
      expect(optionsPassed[0]).toMatchObject({ dryRun: true, decisions });
      expect(optionsPassed[1]).toMatchObject({ dryRun: true, decisions });
      // A real run with no decision says neither.
      expect(optionsPassed[2]?.dryRun).toBeUndefined();
      expect(optionsPassed[2]?.decisions).toBeUndefined();
    });

    it('leaves out, as objects excluded by name, those the user chose not to write', async () => {
      const graph = createMockGraph();

      await orchestrator.execute(graph, createMockConfig({ excludedObjects: ['Contact'] }));

      const optionsPassed = vi.mocked(deps.executor.execute).mock.calls.map((c) => c[4]);
      expect(optionsPassed[0]?.excludedObjects).toEqual(['Contact']);
    });

    it("says a simulation's result is one, with what it would have created and its gaps", async () => {
      const gap = {
        id: 'value_too_long|Account|Name||',
        kind: 'value_too_long' as const,
        severity: 'blocking' as const,
        source: 'simulation' as const,
        objectApiName: 'Account',
        field: 'Name',
        rows: 1,
        decisions: ['truncate' as const],
      };
      vi.mocked(deps.executor.execute).mockResolvedValueOnce(
        createMockSummary({ successCount: 0, wouldInsertCount: 3, dryRun: true, gaps: [gap] }),
      );

      const result = await orchestrator.execute(
        createMockGraph(),
        createMockConfig({ dryRun: true }),
      );

      expect(result).toMatchObject({ dryRun: true, wouldInsertCount: 3, gaps: [gap] });
      expect(result.createdCount).toBe(0);
    });

    it('keeps on its result the user the run wrote as, when told one by id', async () => {
      const told = await orchestrator.execute(createMockGraph(), createMockConfig(), {
        runUserId: '005000000000001AAA',
      });
      expect(told.runUserId).toBe('005000000000001AAA');

      const notAnId = await orchestrator.execute(createMockGraph(), createMockConfig(), {
        runUserId: 'not an id',
      });
      expect(notAnId).not.toHaveProperty('runUserId');

      const untold = await orchestrator.execute(createMockGraph(), createMockConfig());
      expect(untold).not.toHaveProperty('runUserId');
    });

    it('should hand the RecordType translation table to the executor in both input modes', async () => {
      const recordTypeMappings = [
        { sourceId: '012SRC000000001', targetId: '012TGT000000001', developerName: 'Business' },
      ];

      await orchestrator.execute(createMockGraph(), createMockConfig(), { recordTypeMappings });
      await orchestrator.execute(
        createMockGraph(),
        createMockConfig({
          inputMode: 'soql',
          recordId: undefined,
          soqlQuery: 'SELECT Id FROM Account',
        }),
        { recordTypeMappings },
      );

      const optionsPassed = vi.mocked(deps.executor.execute).mock.calls.map((c) => c[4]);
      expect(optionsPassed[0]?.recordTypeMappings).toBe(recordTypeMappings);
      expect(optionsPassed[1]?.recordTypeMappings).toBe(recordTypeMappings);
    });

    it('asks the executor to anonymize the selected fields with the methods sent, in both input modes', async () => {
      const graph = createMockGraph();
      graph.nodes[0] = { ...graph.nodes[0], piiFields: ['Phone'], anonymizeFields: ['Phone'] };
      const anonymized = { anonymizePII: true };

      await orchestrator.execute(graph, createMockConfig(anonymized), {
        anonymizationRules: { phone: 'redact' },
      });
      await orchestrator.execute(
        graph,
        createMockConfig({
          ...anonymized,
          inputMode: 'soql',
          recordId: undefined,
          soqlQuery: 'SELECT Id FROM Account',
        }),
        { anonymizationRules: { phone: 'redact' } },
      );
      await orchestrator.execute(graph, createMockConfig(), {
        anonymizationRules: { phone: 'redact' },
      });

      const optionsPassed = vi.mocked(deps.executor.execute).mock.calls.map((c) => c[4]);
      const expected = {
        fields: { Account: ['Phone'] },
        methods: { phone: 'redact' },
        personalFieldsOf: expect.any(Function),
      };
      expect(optionsPassed[0]?.anonymization).toEqual(expected);
      expect(optionsPassed[1]?.anonymization).toEqual(expected);
      // The toggle off: nothing, whatever the node selects.
      expect(optionsPassed[2]?.anonymization).toBeUndefined();
    });

    it('asks the executor to keep the contact points as read only when the config says so, in both input modes', async () => {
      const soql = {
        inputMode: 'soql' as const,
        recordId: undefined,
        soqlQuery: 'SELECT Id FROM Account',
      };

      await orchestrator.execute(createMockGraph(), createMockConfig({ keepContactPoints: true }));
      await orchestrator.execute(
        createMockGraph(),
        createMockConfig({ ...soql, keepContactPoints: true }),
      );
      await orchestrator.execute(createMockGraph(), createMockConfig());

      const optionsPassed = vi.mocked(deps.executor.execute).mock.calls.map((c) => c[4]);
      expect(optionsPassed[0]?.keepContactPoints).toBe(true);
      expect(optionsPassed[1]?.keepContactPoints).toBe(true);
      // Left out, the executor neutralizes them.
      expect(optionsPassed[2]?.keepContactPoints).toBeUndefined();
    });

    it('asks the executor whose the records go in as only when the config chooses, in both input modes', async () => {
      const soql = {
        inputMode: 'soql' as const,
        recordId: undefined,
        soqlQuery: 'SELECT Id FROM Account',
      };

      await orchestrator.execute(createMockGraph(), createMockConfig({ owners: 'same' }));
      await orchestrator.execute(createMockGraph(), createMockConfig({ ...soql, owners: 'me' }));
      await orchestrator.execute(createMockGraph(), createMockConfig());

      const optionsPassed = vi.mocked(deps.executor.execute).mock.calls.map((c) => c[4]);
      expect(optionsPassed[0]?.owners).toBe('same');
      expect(optionsPassed[1]?.owners).toBe('me');
      // Left out, each kind of run keeps its own default.
      expect(optionsPassed[2]).not.toHaveProperty('owners');
    });

    it('asks the executor to copy files, in bytes, only when Review asked, in both input modes', async () => {
      const files = { maxFileSizeMB: 3, acceptedAsIs: true };

      await orchestrator.execute(createMockGraph(), createMockConfig(), { files });
      await orchestrator.execute(
        createMockGraph(),
        createMockConfig({
          inputMode: 'soql',
          recordId: undefined,
          soqlQuery: 'SELECT Id FROM Account',
        }),
        { files },
      );
      await orchestrator.execute(createMockGraph(), createMockConfig());

      const optionsPassed = vi.mocked(deps.executor.execute).mock.calls.map((c) => c[4]);
      const expected = { maxFileBytes: 3 * 1_048_576, acceptedAsIs: true };
      expect(optionsPassed[0]?.files).toEqual(expected);
      expect(optionsPassed[1]?.files).toEqual(expected);
      expect(optionsPassed[2]?.files).toBeUndefined();
    });

    it('hands a retry what the run it retries wrote, in both input modes', async () => {
      const writtenBefore = { '001000000000001SRC': '001000000000001TGT' };
      // A full-table run with nothing else to say gave its executor no options.
      const bare = createMockConfig({
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: 'SELECT Id FROM Account',
        maxRecordsPerObject: undefined,
      });

      await orchestrator.execute(createMockGraph(), createMockConfig(), { writtenBefore });
      await orchestrator.execute(createMockGraph(), bare, { writtenBefore });

      const optionsPassed = vi.mocked(deps.executor.execute).mock.calls.map((c) => c[4]);
      expect(optionsPassed[0]?.writtenBefore).toEqual(writtenBefore);
      expect(optionsPassed[1]?.writtenBefore).toEqual(writtenBefore);
    });

    it("says, before the executor writes, whether the run applies the target's assignment rules", async () => {
      const told: Array<{ applyAssignmentRules: boolean; executed: number }> = [];
      const ordered = new ForgeOrchestrator({
        ...deps,
        setWriteOptions: (options) =>
          told.push({
            ...options,
            executed: vi.mocked(deps.executor.execute).mock.calls.length,
          }),
      });

      await ordered.execute(createMockGraph(), createMockConfig());
      await ordered.execute(createMockGraph(), createMockConfig({ applyAssignmentRules: true }));
      await ordered.execute(createMockGraph(), createMockConfig({ applyAssignmentRules: false }));

      // Each run told before its executor ran: none had, then one, then two.
      expect(told).toEqual([
        { applyAssignmentRules: false, executed: 0 },
        { applyAssignmentRules: true, executed: 1 },
        { applyAssignmentRules: false, executed: 2 },
      ]);
    });

    it('sets the most rows of one object the run reads before the executor reads, and the default once it ends', async () => {
      const told: Array<{ maxRecordsPerObject: number; executed: number }> = [];
      const ordered = new ForgeOrchestrator({
        ...deps,
        setReadOptions: (options) =>
          told.push({
            ...options,
            executed: vi.mocked(deps.executor.execute).mock.calls.length,
          }),
      });

      await ordered.execute(createMockGraph(), createMockConfig(), {
        stream: { ceiling: 200_000 },
      });

      expect(told).toEqual([
        { maxRecordsPerObject: 200_000, executed: 0 },
        { maxRecordsPerObject: 50_000, executed: 1 },
      ]);
      // And the run is told how to read page by page.
      expect(vi.mocked(deps.executor.execute).mock.calls[0][4]).toMatchObject({
        stream: { ceiling: 200_000 },
      });
    });

    // A clone of the whole org reads every row of every object it streams,
    // in windows of a Bulk API job's worth written as jobs, and holds to the
    // setting only what it reads whole: the ceiling a run of whole tables
    // reads each table to would cut every large table of the org short.
    it('asks a clone of the whole org for everything, in windows of a job, through the Bulk API, its ceiling bounding only what it reads whole', async () => {
      const told: number[] = [];
      const ordered = new ForgeOrchestrator({
        ...deps,
        setReadOptions: ({ maxRecordsPerObject }) => told.push(maxRecordsPerObject),
      });
      const wholeOrg = createMockConfig({
        inputMode: 'org',
        depth: 'all',
        recordId: undefined,
        // Carried over from a template: no cap bounds a whole org.
        maxRecordsPerObject: 500,
      });

      await ordered.execute(createMockGraph(), wholeOrg, { stream: { ceiling: 200_000 } });

      const options = vi.mocked(deps.executor.execute).mock.calls[0][4];
      expect(options).toMatchObject({
        writeApi: 'auto',
        stream: {
          everything: true,
          writeWindow: 10_000,
          secondPassPageSize: 10_000,
          wholeReadBound: 200_000,
        },
      });
      expect(options?.stream?.ceiling).toBeUndefined();
      expect(options?.maxRecordsPerObject).toBeUndefined();
      expect(told).toEqual([200_000, 50_000]);
    });

    describe('a sample of the whole org', () => {
      const wholeOrg = (sample?: ForgeConfig['sample']): ForgeConfig =>
        createMockConfig({
          inputMode: 'org',
          depth: 'all',
          recordId: undefined,
          ...(sample ? { sample } : {}),
        });
      /** What the caller hands over to draw or take up a plan, the options aside. */
      const handed = (options: ForgeSampleOptions = {}): ForgeSampleStream => ({
        options,
        budget: async () => ({
          budget: { bytes: 1024, limitedBy: 'storage' },
          bytesLimit: 'storage',
          roomBytes: 1024,
        }),
        keepAt: '/plans/setup',
        fingerprint: 'setup',
      });

      it('hands the executor the sample with the options the config asks, whatever the caller said of them', async () => {
        // The config is what the run's fingerprint, its question, its history
        // and its audit read the sample from: drawn with other options, the
        // run would copy a sample none of them names.
        await orchestrator.execute(createMockGraph(), wholeOrg({ seed: 2, draw: 'recent' }), {
          stream: { ceiling: 200_000, sample: handed({ seed: 9 }) },
        });

        const options = vi.mocked(deps.executor.execute).mock.calls[0][4];
        expect(options?.stream?.everything).toBe(true);
        expect(options?.stream?.sample?.options).toEqual({ seed: 2, draw: 'recent' });
        expect(options?.stream?.sample?.keepAt).toBe('/plans/setup');
        expect(options?.stream?.sample?.fingerprint).toBe('setup');
      });

      it('refuses a sample the config asks with nothing to draw or take up its plan, before the executor has the run', async () => {
        // Handed on as it was, the run copied every record of the org into a
        // target the user had asked a sample of.
        await expect(
          orchestrator.execute(createMockGraph(), wholeOrg({ seed: 2 }), {
            stream: { ceiling: 200_000 },
          }),
        ).rejects.toThrow(/sample/);
        await expect(orchestrator.execute(createMockGraph(), wholeOrg({}))).rejects.toThrow(
          /Nothing was read or written/,
        );

        expect(deps.executor.execute).not.toHaveBeenCalled();
      });

      it('refuses a plan to draw handed to a run whose config copies every record, or walks from a record', async () => {
        await expect(
          orchestrator.execute(createMockGraph(), wholeOrg(), {
            stream: { ceiling: 200_000, sample: handed() },
          }),
        ).rejects.toThrow(/every record/);
        await expect(
          orchestrator.execute(createMockGraph(), createMockConfig(), {
            stream: { ceiling: 200_000, sample: handed() },
          }),
        ).rejects.toThrow(/every record/);

        expect(deps.executor.execute).not.toHaveBeenCalled();
      });

      it('draws from the graph of every record: setting a sample, or changing it, discovers nothing again', async () => {
        // Review sets the sample once the org is discovered: discovered again
        // for it, a whole org's describes and counts were read a second time.
        await orchestrator.discover(wholeOrg());
        await orchestrator.discover(wholeOrg({ seed: 2 }));
        await orchestrator.discover(wholeOrg({ seed: 3, draw: 'recent', withinMB: 4 }));

        expect(deps.discoveryService.discover).toHaveBeenCalledTimes(1);
      });
    });

    it('never asks any other run to write through the Bulk API, nor to read everything', async () => {
      await orchestrator.execute(createMockGraph(), createMockConfig(), {
        stream: { ceiling: 200_000 },
      });
      await orchestrator.execute(
        createMockGraph(),
        createMockConfig({
          inputMode: 'soql',
          recordId: undefined,
          soqlQuery: 'SELECT Id FROM Account',
        }),
        { stream: { ceiling: 200_000 } },
      );

      for (const [, , , , options] of vi.mocked(deps.executor.execute).mock.calls) {
        expect(options?.writeApi).toBeUndefined();
        expect(options?.stream).toEqual({ ceiling: 200_000 });
      }
    });

    it('leaves out by name the objects unchecked on the page, not those discovery left out, in both input modes', async () => {
      // Unchecked on the page, the prices were skipped as a node discovery
      // left out is: the line items were sent all the same, and the target
      // refused each for want of its price.
      const [account] = createMockGraph().nodes;
      const graph: ForgeGraph = {
        ...createMockGraph(),
        nodes: [
          account,
          { ...account, objectApiName: 'PricebookEntry', included: false, leftOutByUser: true },
          // An empty table, and a table discovery could not count.
          { ...account, objectApiName: 'Asset', included: false, recordCount: 0 },
          {
            ...account,
            objectApiName: 'EmailStatus',
            included: false,
            leftOutByUser: true,
            status: 'error',
            errors: ['Record count unavailable: INVALID_TYPE_FOR_OPERATION'],
          },
        ],
      };
      const bare = createMockConfig({
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: 'SELECT Id FROM Account',
      });

      await orchestrator.execute(graph, createMockConfig());
      await orchestrator.execute(graph, bare);
      await orchestrator.execute(createMockGraph(), createMockConfig());

      const optionsPassed = vi.mocked(deps.executor.execute).mock.calls.map((c) => c[4]);
      expect(optionsPassed[0]?.excludedObjects).toEqual(['PricebookEntry']);
      expect(optionsPassed[1]?.excludedObjects).toEqual(['PricebookEntry']);
      expect(optionsPassed[2]?.excludedObjects).toBeUndefined();
    });

    it('carries what the run did with the files into its result', async () => {
      const files = {
        maxFileBytes: 1_048_576,
        objects: [
          {
            objectApiName: 'ContentDocument' as const,
            planned: 1,
            plannedBytes: 4,
            copied: 1,
            failed: 0,
          },
        ],
        links: 0,
        leftOut: [],
      };
      vi.mocked(deps.executor.execute).mockResolvedValue(createMockSummary({ files }));

      const result = await orchestrator.execute(createMockGraph(), createMockConfig());

      expect(result.files).toEqual(files);
    });

    it('names the personal fields of an object with no node as discovery would', async () => {
      vi.mocked(deps.discoveryService.personalFields).mockReturnValue(['Phone']);

      await orchestrator.execute(createMockGraph(), createMockConfig({ anonymizePII: true }));

      const anonymization = vi.mocked(deps.executor.execute).mock.calls[0][4]?.anonymization;
      const fields = [{ name: 'Phone', type: 'phone' }];
      expect(anonymization?.personalFieldsOf?.(fields)).toEqual(['Phone']);
      expect(deps.discoveryService.personalFields).toHaveBeenCalledWith(fields);
    });

    it('should carry the source -> target Id map into the result', async () => {
      // The executor has always returned remapTable; the orchestrator kept
      // only its length, so a finished clone could report a record count while
      // being unable to say where any single record landed.
      const remapTable = { '001SRC000000001': '001TGT000000001' };
      vi.mocked(deps.executor.execute).mockResolvedValue(createMockSummary({ remapTable }));

      const orchestrator = new ForgeOrchestrator(deps);
      const result = await orchestrator.execute(createMockGraph(), createMockConfig());

      expect(result.idRemapTable).toEqual(remapTable);
      expect(result.idRemapCount).toBe(5);
    });

    it('should call executor with graph, source/target orgs, and progress callback', async () => {
      const graph = createMockGraph();
      const config = createMockConfig();
      await orchestrator.execute(graph, config);

      expect(deps.executor.execute).toHaveBeenCalledWith(
        graph,
        'src-org',
        'tgt-org',
        expect.any(Function),
        // 5th arg: scoped ExecuteOptions when inputMode='record', else undefined
        expect.anything(),
      );
    });

    it('should return success status when no failures', async () => {
      vi.mocked(deps.executor.execute).mockResolvedValue(
        createMockSummary({ successCount: 10, failedCount: 0 }),
      );

      const result = await orchestrator.execute(createMockGraph(), createMockConfig());
      expect(result.status).toBe('success');
    });

    it('should return partial status when some succeed and some fail', async () => {
      vi.mocked(deps.executor.execute).mockResolvedValue(
        createMockSummary({ successCount: 5, failedCount: 5 }),
      );

      const result = await orchestrator.execute(createMockGraph(), createMockConfig());
      expect(result.status).toBe('partial');
    });

    it('should return failure status when all fail', async () => {
      vi.mocked(deps.executor.execute).mockResolvedValue(
        createMockSummary({ successCount: 0, failedCount: 10 }),
      );

      const result = await orchestrator.execute(createMockGraph(), createMockConfig());
      expect(result.status).toBe('failure');
    });

    it('calls a run partial, not failed, when it linked what it could not create', async () => {
      vi.mocked(deps.executor.execute).mockResolvedValue(
        createMockSummary({ successCount: 0, linkedCount: 4, failedCount: 2 }),
      );

      const result = await orchestrator.execute(createMockGraph(), createMockConfig());
      expect(result.status).toBe('partial');
    });

    it('carries the records the target already held into the result, apart from the created ones', async () => {
      vi.mocked(deps.executor.execute).mockResolvedValue(
        createMockSummary({
          successCount: 6,
          linkedCount: 2,
          remapTable: {
            '001SRC000000001': '001TGT000000001',
            '001SRC000000002': '001TGT000000002',
          },
          existingRecords: [{ objectApiName: 'Account', linked: 2, unidentified: 1 }],
          existingSourceIds: ['001SRC000000002'],
        }),
      );

      const result = await orchestrator.execute(createMockGraph(), createMockConfig());

      expect(result.createdCount).toBe(6);
      expect(result.linkedExistingCount).toBe(2);
      expect(result.existingRecords).toEqual([
        { objectApiName: 'Account', linked: 2, unidentified: 1 },
      ]);
      expect(result.idRemapExisting).toEqual(['001SRC000000002']);
    });

    it('says which rows of the table the run created, per object', async () => {
      // The table also maps the standard price book and reference data matched
      // by name, which the run found and never wrote.
      vi.mocked(deps.executor.execute).mockResolvedValue(
        createMockSummary({
          remapTable: {
            '001SRC000000001': '001TGT000000001',
            '01sSRC000000001': '01sTGT000000001',
          },
          createdByObject: [{ objectApiName: 'Account', sourceIds: ['001SRC000000001'] }],
        }),
      );

      const result = await orchestrator.execute(createMockGraph(), createMockConfig());

      expect(result.idRemapCreated).toEqual([
        { objectApiName: 'Account', sourceIds: ['001SRC000000001'] },
      ]);
    });

    it('should include idRemapCount from executor summary', async () => {
      vi.mocked(deps.executor.execute).mockResolvedValue(createMockSummary({ remapCount: 42 }));

      const result = await orchestrator.execute(createMockGraph(), createMockConfig());
      expect(result.idRemapCount).toBe(42);
    });

    it('should include duration and timestamp in result', async () => {
      const result = await orchestrator.execute(createMockGraph(), createMockConfig());
      expect(result.duration).toBeGreaterThanOrEqual(0);
      expect(result.timestamp).toBeTruthy();
    });

    it('should include forgeId in result', async () => {
      const result = await orchestrator.execute(createMockGraph(), createMockConfig());
      expect(result.forgeId).toMatch(/^forge-\d+$/);
    });

    it('should include graph in result', async () => {
      const graph = createMockGraph();
      const result = await orchestrator.execute(graph, createMockConfig());
      expect(result.graph).toBe(graph);
    });
  });

  describe('events', () => {
    it('should emit forge:progress when executor reports progress', async () => {
      const progressEvents: ForgeProgressEvent[] = [];
      orchestrator.on('forge:progress', (event) => progressEvents.push(event));

      // Make the executor call the onProgress callback
      vi.mocked(deps.executor.execute).mockImplementation(
        async (_graph, _src, _tgt, onProgress) => {
          onProgress({
            objectName: 'Account',
            status: 'running',
            progress: 50,
            message: 'Inserting records...',
          });
          return createMockSummary();
        },
      );

      await orchestrator.execute(createMockGraph(), createMockConfig());

      expect(progressEvents).toHaveLength(1);
      expect(progressEvents[0].objectName).toBe('Account');
      expect(progressEvents[0].status).toBe('running');
    });

    it('should emit forge:complete when execution finishes', async () => {
      const completeEvents: ForgeExecutionResult[] = [];
      orchestrator.on('forge:complete', (event) => completeEvents.push(event));

      await orchestrator.execute(createMockGraph(), createMockConfig());

      expect(completeEvents).toHaveLength(1);
      expect(completeEvents[0].status).toBe('success');
    });

    it('should emit forge:error when executor throws', async () => {
      const errorEvents: Array<{ message: string }> = [];
      orchestrator.on('forge:error', (event) => errorEvents.push(event));

      vi.mocked(deps.executor.execute).mockRejectedValue(new Error('Executor crash'));

      await expect(orchestrator.execute(createMockGraph(), createMockConfig())).rejects.toThrow(
        'Executor crash',
      );

      expect(errorEvents).toHaveLength(1);
      expect(errorEvents[0].message).toBe('Executor crash');
    });

    it('should support unsubscribing from events', async () => {
      const results: ForgeExecutionResult[] = [];
      const unsub = orchestrator.on('forge:complete', (event) => results.push(event));

      await orchestrator.execute(createMockGraph(), createMockConfig());
      expect(results).toHaveLength(1);

      unsub();
      await orchestrator.execute(createMockGraph(), createMockConfig());
      expect(results).toHaveLength(1); // No new events
    });
  });

  describe('abort', () => {
    it('should delegate to executor.abort', () => {
      orchestrator.abort();
      expect(deps.executor.abort).toHaveBeenCalledOnce();
    });
  });

  describe('pause', () => {
    it('should delegate to executor.pause', () => {
      orchestrator.pause();
      expect(deps.executor.pause).toHaveBeenCalledOnce();
    });
  });

  describe('resume', () => {
    it('should delegate to executor.resume', () => {
      orchestrator.resume();
      expect(deps.executor.resume).toHaveBeenCalledOnce();
    });
  });

  describe('generatePlan', () => {
    it('should generate a plan from graph when planGenerator is configured', async () => {
      const mockPlan: ForgePlan = {
        waves: [
          {
            order: 0,
            objectApiNames: ['Account'],
            totalRecords: 10,
            estimatedDurationSeconds: 0.5,
            estimatedApiCalls: 1,
          },
        ],
        totalRecords: 10,
        totalApiCalls: 1,
        estimatedDurationSeconds: 0.5,
        cycleResolutions: [],
      };

      const mockPlanGenerator = {
        generate: vi.fn().mockReturnValue(mockPlan),
      } as unknown as ForgePlanGenerator;

      const depsWithPlan: ForgeOrchestratorDeps = {
        ...createMockDeps(),
        planGenerator: mockPlanGenerator,
      };
      const orchestratorWithPlan = new ForgeOrchestrator(depsWithPlan);

      const graph = createMockGraph();
      const plan = await orchestratorWithPlan.generatePlan(graph);

      expect(mockPlanGenerator.generate).toHaveBeenCalledWith(graph);
      expect(plan.waves).toHaveLength(1);
      expect(plan.waves[0].objectApiNames).toContain('Account');
      expect(plan.totalRecords).toBe(10);
    });

    it('should throw when planGenerator is not configured', async () => {
      const graph = createMockGraph();
      await expect(orchestrator.generatePlan(graph)).rejects.toThrow(
        'Plan generator not configured',
      );
    });
  });

  describe('a query that clones the records it chooses', () => {
    const query =
      "SELECT Id FROM Account WHERE Industry = 'Energy' ORDER BY CreatedDate DESC LIMIT 50";

    it('reads a query of a config from before 1.81.0 as tables, as it always did', async () => {
      await orchestrator.execute(
        createMockGraph(),
        createMockConfig({
          inputMode: 'soql',
          recordId: undefined,
          soqlQuery: query,
          objectSoqlFilters: { Account: "Industry = 'Energy'" },
        }),
      );
      const [options] = vi.mocked(deps.executor.execute).mock.calls.map((c) => c[4]);
      expect(options?.roots).toBeUndefined();
      expect(options?.rootRecordId).toBeUndefined();
      expect(options?.rootObjectApiName).toBeUndefined();
      expect(options?.objectSoqlFilters).toEqual({ Account: "Industry = 'Energy'" });
    });

    it('hands the executor the roots of a query read as records, with what the caller gives', async () => {
      await orchestrator.execute(
        createMockGraph(),
        createMockConfig({
          inputMode: 'soql',
          recordId: undefined,
          soqlQuery: query,
          queryScope: 'records',
          maxRoots: 60,
        }),
        { roots: { sourceRequestsLeft: 9_000, readTotal: 300 } },
      );
      const [options] = vi.mocked(deps.executor.execute).mock.calls.map((c) => c[4]);
      expect(options?.roots).toEqual({
        objectApiName: 'Account',
        query: { where: "Industry = 'Energy'", orderBy: 'CreatedDate DESC', limit: 50 },
        cap: 60,
        sourceRequestsLeft: 9_000,
        readTotal: 300,
      });
      expect(options?.rootObjectApiName).toBe('Account');
      expect(options?.rootRecordId).toBeUndefined();
      expect(options?.objectSoqlFilters).toBeUndefined();
    });

    it('refuses a query that cannot choose records before the executor is asked anything', async () => {
      await expect(
        orchestrator.execute(
          createMockGraph(),
          createMockConfig({
            inputMode: 'soql',
            recordId: undefined,
            soqlQuery: 'SELECT Industry, COUNT(Id) FROM Account GROUP BY Industry',
            queryScope: 'records',
          }),
        ),
      ).rejects.toMatchObject({ name: 'ForgeRunGateError', code: 'ROOTS_QUERY_REFUSED' });
      expect(deps.executor.execute).not.toHaveBeenCalled();
    });

    it('discovers a query read as records apart from the same query read as tables', async () => {
      const tables = createMockConfig({ inputMode: 'soql', recordId: undefined, soqlQuery: query });
      await orchestrator.discover(tables);
      await orchestrator.discover({ ...tables, queryScope: 'records' });
      await orchestrator.discover({ ...tables, queryScope: 'records', maxRoots: 20 });
      await orchestrator.discover({ ...tables, queryScope: 'records', maxRoots: 20 });
      expect(deps.discoveryService.discover).toHaveBeenCalledTimes(3);
    });
  });
});
