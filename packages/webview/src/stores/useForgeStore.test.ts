import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import fr from '../i18n/locales/fr.json';
import { runElapsedSeconds, settledPercent, useForgeStore } from './useForgeStore';
import { wholeOrgDryRun } from '../pages/Forge/testing/wholeOrg';
import {
  CERTIFICATE_REFUSED,
  CERTIFICATE_REFUSED_SAID,
  SESSION_ENDED,
  SESSION_ENDED_SAID,
} from '../test/orgNotReached';
import type { ForgeGap } from '@sandforge/shared';
import type {
  ForgeConfig,
  ForgeGraph,
  ForgeGraphNode,
  ForgeExecutionResult,
  ForgePlan,
  ForgeTemplate,
} from './useForgeStore';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockNode(overrides: Partial<ForgeGraphNode> = {}): ForgeGraphNode {
  return {
    objectApiName: 'Account',
    recordCount: 100,
    fieldCount: 20,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 0,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'auto',
    ...overrides,
  };
}

function createMockGraph(nodes?: ForgeGraphNode[]): ForgeGraph {
  return {
    nodes: nodes ?? [
      createMockNode({ objectApiName: 'Account' }),
      createMockNode({ objectApiName: 'Contact', level: 1 }),
    ],
    edges: [],
    totalRecords: 200,
    estimatedSizeMB: 3.5,
    estimatedDurationSeconds: 30,
  };
}

function createMockConfig(overrides: Partial<ForgeConfig> = {}): ForgeConfig {
  return {
    inputMode: 'record',
    depth: 'direct',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto',
    ...overrides,
  };
}

function createMockResult(overrides: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult {
  return {
    forgeId: 'exec-001',
    status: 'success',
    graph: createMockGraph(),
    duration: 5000,
    timestamp: new Date().toISOString(),
    idRemapCount: 10,
    ...overrides,
  };
}

function createMockPlan(): ForgePlan {
  return {
    waves: [
      {
        order: 0,
        objectApiNames: ['Account'],
        totalRecords: 100,
        estimatedDurationSeconds: 1,
        estimatedApiCalls: 1,
      },
    ],
    totalRecords: 100,
    totalApiCalls: 1,
    estimatedDurationSeconds: 1,
    cycleResolutions: [],
  };
}

function getState(): ReturnType<typeof useForgeStore.getState> {
  return useForgeStore.getState();
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('useForgeStore', () => {
  beforeEach(() => {
    getState().reset();
  });

  it('should have correct initial defaults', () => {
    const state = getState();
    expect(state.phase).toBe('input');
    expect(state.config).toBeNull();
    expect(state.graph).toBeNull();
    expect(state.result).toBeNull();
    expect(state.templates).toEqual([]);
    expect(state.history).toEqual([]);
  });

  it('should update config via setConfig', () => {
    const config = createMockConfig();
    getState().setConfig(config);
    expect(getState().config).toEqual(config);
  });

  it('should clear stale artifacts when setConfig is called', () => {
    // Set up stale state from a previous run
    getState().setPlan(createMockPlan());
    getState().setComplianceReport({
      id: 'rpt-stale',
    } as unknown as import('@sandforge/shared').ComplianceReport);
    getState().setMetadataDiffs([
      {
        objectApiName: 'Account',
        fieldApiName: 'Custom__c',
        issue: 'missing',
        severity: 'error',
        details: '',
      },
    ]);
    useForgeStore.setState({ result: createMockResult() });
    getState().setGraph(createMockGraph());

    // Now set a new config
    const newConfig = createMockConfig({ recordId: '001NEW' });
    getState().setConfig(newConfig);

    // Stale artifacts should be cleared
    expect(getState().plan).toBeNull();
    expect(getState().complianceReport).toBeNull();
    expect(getState().metadataDiffs).toEqual([]);
    expect(getState().result).toBeNull();

    // Config should be updated
    expect(getState().config).toEqual(newConfig);

    // Graph, templates, and history should NOT be cleared
    expect(getState().graph).not.toBeNull();
  });

  it('should update graph via setGraph', () => {
    const graph = createMockGraph();
    getState().setGraph(graph);
    expect(getState().graph).toEqual(graph);
    expect(getState().graph?.nodes).toHaveLength(2);
  });

  it('should transition phase via setPhase', () => {
    getState().setPhase('discovery');
    expect(getState().phase).toBe('discovery');

    getState().setPhase('review');
    expect(getState().phase).toBe('review');

    getState().setPhase('execution');
    expect(getState().phase).toBe('execution');

    getState().setPhase('results');
    expect(getState().phase).toBe('results');
  });

  it('should update a specific node status via updateNodeStatus', () => {
    getState().setGraph(createMockGraph());

    getState().updateNodeStatus('Contact', 'running', 50);

    const contactNode = getState().graph?.nodes.find((n) => n.objectApiName === 'Contact');
    const accountNode = getState().graph?.nodes.find((n) => n.objectApiName === 'Account');

    expect(contactNode?.status).toBe('running');
    expect(contactNode?.progress).toBe(50);
    expect(accountNode?.status).toBe('idle');
    expect(accountNode?.progress).toBe(0);
  });

  it('should keep existing progress when updateNodeStatus is called without progress', () => {
    getState().setGraph(createMockGraph());
    getState().updateNodeStatus('Account', 'running', 30);
    getState().updateNodeStatus('Account', 'done');

    const accountNode = getState().graph?.nodes.find((n) => n.objectApiName === 'Account');
    expect(accountNode?.status).toBe('done');
    expect(accountNode?.progress).toBe(30);
  });

  it('should not modify state when updateNodeStatus is called with null graph', () => {
    getState().updateNodeStatus('Account', 'running');
    expect(getState().graph).toBeNull();
  });

  describe('a run starting where the last one left the graph', () => {
    /** Discovery's graph: the org would not count email statuses. */
    function discovered(): ForgeGraph {
      return createMockGraph([
        createMockNode({ objectApiName: 'Account' }),
        createMockNode({
          objectApiName: 'EmailStatus',
          recordCount: 0,
          status: 'error',
          included: false,
          errors: ['Record count unavailable: INVALID_TYPE_FOR_OPERATION'],
        }),
      ]);
    }

    it("puts every node back to idle and keeps discovery's errors", () => {
      getState().setGraph(discovered());
      getState().updateNodeStatus('Account', 'done', 100);

      getState().resetNodeStatuses();

      expect(getState().graph?.nodes).toEqual([
        expect.objectContaining({ objectApiName: 'Account', status: 'idle', progress: 0 }),
        expect.objectContaining({
          objectApiName: 'EmailStatus',
          status: 'idle',
          errors: ['Record count unavailable: INVALID_TYPE_FOR_OPERATION'],
        }),
      ]);
    });

    it('keeps the status of an object the run adds apart from the graph, until the next run', () => {
      getState().setGraph(discovered());

      getState().updateNodeStatus('ProductSellingModelOption', 'running', 0);
      getState().updateNodeStatus('ProductSellingModelOption', 'done', 100);

      expect(getState().statusesBeyondGraph).toEqual({ ProductSellingModelOption: 'done' });
      expect(getState().graph?.nodes.map((n) => n.objectApiName)).toEqual([
        'Account',
        'EmailStatus',
      ]);

      getState().resetNodeStatuses();
      expect(getState().statusesBeyondGraph).toEqual({});

      getState().updateNodeStatus('ProductSellingModelOption', 'error', 100);
      getState().forgeAgain();
      expect(getState().statusesBeyondGraph).toEqual({});
    });
  });

  it('should toggle node included flag via toggleNodeIncluded', () => {
    getState().setGraph(createMockGraph());

    getState().toggleNodeIncluded('Contact');
    const contactOff = getState().graph?.nodes.find((n) => n.objectApiName === 'Contact');
    expect(contactOff?.included).toBe(false);

    getState().toggleNodeIncluded('Contact');
    const contactOn = getState().graph?.nodes.find((n) => n.objectApiName === 'Contact');
    expect(contactOn?.included).toBe(true);
  });

  it('should not modify other nodes when toggling included', () => {
    getState().setGraph(createMockGraph());
    getState().toggleNodeIncluded('Contact');

    const accountNode = getState().graph?.nodes.find((n) => n.objectApiName === 'Account');
    expect(accountNode?.included).toBe(true);
  });

  it('sets the included flag of the named nodes only, leaving hidden ones as they were', () => {
    getState().setGraph(
      createMockGraph([
        createMockNode({ objectApiName: 'Account', included: false }),
        createMockNode({ objectApiName: 'AccountContactRelation', included: false }),
        createMockNode({ objectApiName: 'Contact', included: false }),
        createMockNode({ objectApiName: 'Case', included: true }),
      ]),
    );

    // What a search for "account" shows.
    getState().setNodesIncluded(['Account', 'AccountContactRelation'], true);
    expect(getState().graph?.nodes.map((n) => [n.objectApiName, n.included])).toEqual([
      ['Account', true],
      ['AccountContactRelation', true],
      ['Contact', false],
      ['Case', true],
    ]);

    getState().setNodesIncluded(['Account', 'AccountContactRelation'], false);
    expect(getState().graph?.nodes.map((n) => n.included)).toEqual([false, false, false, true]);
  });

  it('should not modify state when toggleNodeIncluded is called with null graph', () => {
    getState().toggleNodeIncluded('Account');
    expect(getState().graph).toBeNull();
  });

  describe('a node the user leaves out', () => {
    // Unmarked, a node unchecked on the page reached the run as one discovery
    // left out: skipped, and what could not be written without it sent all
    // the same, for the target to refuse.
    it('is marked as the user left it out, and unmarked when put back', () => {
      getState().setGraph(createMockGraph());

      getState().toggleNodeIncluded('Contact');
      expect(getState().graph?.nodes[1]).toMatchObject({ included: false, leftOutByUser: true });

      getState().toggleNodeIncluded('Contact');
      expect(getState().graph?.nodes[1].included).toBe(true);
      expect(getState().graph?.nodes[1]).not.toHaveProperty('leftOutByUser');
    });

    it('marks under Deselect All only the nodes it takes out, never those discovery left out', () => {
      getState().setGraph(
        createMockGraph([
          createMockNode({ objectApiName: 'Account' }),
          // An empty table discovery left out.
          createMockNode({ objectApiName: 'Asset', included: false, recordCount: 0 }),
        ]),
      );

      getState().setNodesIncluded(['Account', 'Asset'], false);
      expect(getState().graph?.nodes.map((n) => [n.objectApiName, n.leftOutByUser])).toEqual([
        ['Account', true],
        ['Asset', undefined],
      ]);

      getState().setNodesIncluded(['Account', 'Asset'], true);
      expect(getState().graph?.nodes.map((n) => n.leftOutByUser)).toEqual([undefined, undefined]);
    });
  });

  it('should add a field to anonymizeFields via toggleAnonymizeField', () => {
    getState().setGraph(createMockGraph());

    getState().toggleAnonymizeField('Account', 'Email');
    const node = getState().graph?.nodes.find((n) => n.objectApiName === 'Account');
    expect(node?.anonymizeFields).toEqual(['Email']);
  });

  it('should remove a field from anonymizeFields via toggleAnonymizeField', () => {
    const graph = createMockGraph([
      createMockNode({ objectApiName: 'Account', anonymizeFields: ['Email', 'Phone'] }),
      createMockNode({ objectApiName: 'Contact' }),
    ]);
    getState().setGraph(graph);

    getState().toggleAnonymizeField('Account', 'Email');
    const node = getState().graph?.nodes.find((n) => n.objectApiName === 'Account');
    expect(node?.anonymizeFields).toEqual(['Phone']);
  });

  describe('setAnonymizePII', () => {
    it('turns anonymization on for the run on Review, selecting the personal fields of a node that selects none', () => {
      // Discovery selects them only when the run anonymizes: turned on from
      // Review, the run would have anonymized nothing.
      getState().setConfig(createMockConfig({ anonymizePII: false }));
      getState().setGraph(
        createMockGraph([
          createMockNode({ objectApiName: 'Account', piiFields: ['Phone'], anonymizeFields: [] }),
          createMockNode({
            objectApiName: 'Contact',
            piiFields: ['Email', 'Phone'],
            anonymizeFields: ['Email'],
          }),
        ]),
      );

      getState().setAnonymizePII(true);

      expect(getState().config?.anonymizePII).toBe(true);
      expect(getState().graph?.nodes.map((n) => n.anonymizeFields)).toEqual([['Phone'], ['Email']]);
    });

    it('turns it off, leaving the selection for when it is turned on again', () => {
      getState().setConfig(createMockConfig({ anonymizePII: true }));
      getState().setGraph(
        createMockGraph([
          createMockNode({ objectApiName: 'Account', piiFields: ['Phone'], anonymizeFields: [] }),
        ]),
      );

      getState().setAnonymizePII(false);

      expect(getState().config?.anonymizePII).toBe(false);
      expect(getState().graph?.nodes[0].anonymizeFields).toEqual([]);
    });
  });

  it('should not modify other nodes when toggling anonymizeField', () => {
    getState().setGraph(createMockGraph());
    getState().toggleAnonymizeField('Account', 'Email');

    const contactNode = getState().graph?.nodes.find((n) => n.objectApiName === 'Contact');
    expect(contactNode?.anonymizeFields).toEqual([]);
  });

  describe('fillPersonalFields', () => {
    /** A starter template's graph: no node knows its fields. */
    const starter = (): ForgeGraph =>
      createMockGraph([
        createMockNode({ objectApiName: 'Account', fieldCount: 0 }),
        createMockNode({ objectApiName: 'Contact', fieldCount: 0, level: 1 }),
      ]);

    it('takes the personal fields read for the nodes that named none, with their selection', () => {
      getState().setGraph(starter());
      getState().setConfig(createMockConfig({ anonymizePII: true }));

      getState().fillPersonalFields(
        createMockGraph([
          createMockNode({ objectApiName: 'Account', fieldCount: 0 }),
          createMockNode({
            objectApiName: 'Contact',
            fieldCount: 0,
            piiFields: ['LastName', 'Email'],
            anonymizeFields: ['LastName', 'Email'],
          }),
        ]),
      );

      const contact = getState().graph?.nodes.find((n) => n.objectApiName === 'Contact');
      expect(contact?.piiFields).toEqual(['LastName', 'Email']);
      expect(contact?.anonymizeFields).toEqual(['LastName', 'Email']);
      expect(getState().graph?.nodes.find((n) => n.objectApiName === 'Account')?.piiFields).toEqual(
        [],
      );
    });

    it('takes the checkboxes that say what a person chose, of an object with no other personal field too', () => {
      getState().setGraph(starter());

      const optOuts = ['Religion_Opt_Out__c'];
      getState().fillPersonalFields(
        createMockGraph([
          createMockNode({ objectApiName: 'Account', fieldCount: 0, optOuts }),
          createMockNode({
            objectApiName: 'Contact',
            fieldCount: 0,
            piiFields: ['Email'],
            optOuts,
          }),
        ]),
      );

      expect(getState().graph?.nodes.map((n) => n.optOuts)).toEqual([optOuts, optOuts]);
    });

    it('keeps what the user changed on a node while the fields were read', () => {
      getState().setGraph(starter());
      getState().toggleNodeIncluded('Contact');

      getState().fillPersonalFields(
        createMockGraph([
          createMockNode({
            objectApiName: 'Contact',
            fieldCount: 0,
            piiFields: ['Email'],
            anonymizeFields: ['Email'],
          }),
        ]),
      );

      const contact = getState().graph?.nodes.find((n) => n.objectApiName === 'Contact');
      expect(contact?.included).toBe(false);
      expect(contact?.piiFields).toEqual(['Email']);
    });

    it('adds them to those the source org classifies, whose read answered first', () => {
      getState().setGraph(starter());
      getState().setConfig(createMockConfig({ anonymizePII: true }));
      getState().applyOrgClassification({
        objects: [
          {
            objectApiName: 'Contact',
            fields: { Reference__c: { complianceGroups: ['GDPR'], classification: 'PII' } },
          },
        ],
        requests: 1,
        refused: [],
      });

      getState().fillPersonalFields(
        createMockGraph([
          createMockNode({
            objectApiName: 'Contact',
            fieldCount: 0,
            piiFields: ['LastName', 'Email'],
            anonymizeFields: ['LastName', 'Email'],
          }),
        ]),
      );

      const contact = getState().graph?.nodes.find((n) => n.objectApiName === 'Contact');
      expect(contact?.piiFields).toEqual(['Reference__c', 'LastName', 'Email']);
      expect(contact?.anonymizeFields).toEqual(['Reference__c', 'LastName', 'Email']);
    });

    it('selects them when Anonymize PII was turned on while they were read', () => {
      getState().setConfig(createMockConfig({ anonymizePII: false }));
      getState().setGraph(starter());
      getState().setAnonymizePII(true);

      // Read for the run as it was asked for: named, and none selected.
      getState().fillPersonalFields(
        createMockGraph([
          createMockNode({
            objectApiName: 'Contact',
            fieldCount: 0,
            piiFields: ['Email'],
            anonymizeFields: [],
          }),
        ]),
      );

      const contact = getState().graph?.nodes.find((n) => n.objectApiName === 'Contact');
      expect(contact?.anonymizeFields).toEqual(['Email']);
    });

    it('leaves a node that already names its personal fields as it is', () => {
      getState().setGraph(
        createMockGraph([
          createMockNode({ objectApiName: 'Contact', piiFields: ['Email'], anonymizeFields: [] }),
        ]),
      );

      getState().fillPersonalFields(
        createMockGraph([
          createMockNode({
            objectApiName: 'Contact',
            piiFields: ['Email', 'Phone'],
            anonymizeFields: ['Email', 'Phone'],
          }),
        ]),
      );

      const contact = getState().graph?.nodes.find((n) => n.objectApiName === 'Contact');
      expect(contact?.piiFields).toEqual(['Email']);
      expect(contact?.anonymizeFields).toEqual([]);
    });
  });

  it('should not modify state when toggleAnonymizeField is called with null graph', () => {
    getState().toggleAnonymizeField('Account', 'Email');
    expect(getState().graph).toBeNull();
  });

  it('keeps the 50 latest runs answered in its history, newest first', () => {
    for (let i = 0; i < 55; i++) {
      const requestId = `wv-run-${String(i)}`;
      getState().setExecutionRequestId(requestId);
      getState().setPhase('execution');
      getState().finishRun(
        requestId,
        createMockResult({ forgeId: `exec-${String(i).padStart(3, '0')}` }),
      );
    }

    expect(getState().history).toHaveLength(50);
    expect(getState().history[0].forgeId).toBe('exec-054');
    expect(getState().history[1].forgeId).toBe('exec-053');
  });

  it('should reset config, graph, result, and phase to initial values', () => {
    getState().setConfig(createMockConfig());
    getState().setGraph(createMockGraph());
    getState().setPhase('execution');
    useForgeStore.setState({ result: createMockResult() });

    getState().reset();

    const state = getState();
    expect(state.phase).toBe('input');
    expect(state.config).toBeNull();
    expect(state.graph).toBeNull();
    expect(state.result).toBeNull();
    expect(state.templates).toEqual([]);
    expect(state.history).toEqual([]);
  });

  // Review phase state tests

  it('should have correct initial review phase defaults', () => {
    const state = getState();
    expect(state.plan).toBeNull();
    expect(state.complianceReport).toBeNull();
    expect(state.metadataDiffs).toEqual([]);
    expect(state.anonymizationRules.email).toBe('fake');
    expect(state.anonymizationRules.phone).toBe('mask');
    expect(state.anonymizationRules.ssn_id).toBe('redact');
  });

  it('should set plan via setPlan', () => {
    const plan = createMockPlan();
    getState().setPlan(plan);
    expect(getState().plan).toEqual(plan);
  });

  it('should set compliance report via setComplianceReport', () => {
    const report = {
      id: 'rpt-1',
      framework: 'gdpr',
    } as unknown as import('@sandforge/shared').ComplianceReport;
    getState().setComplianceReport(report);
    expect(getState().complianceReport).toEqual(report);
  });

  it('should clear compliance report when set to null', () => {
    const report = { id: 'rpt-1' } as unknown as import('@sandforge/shared').ComplianceReport;
    getState().setComplianceReport(report);
    getState().setComplianceReport(null);
    expect(getState().complianceReport).toBeNull();
  });

  it('should set metadata diffs via setMetadataDiffs', () => {
    const diffs = [
      {
        objectApiName: 'Account',
        fieldApiName: 'Custom__c',
        issue: 'missing' as const,
        severity: 'error' as const,
        details: 'missing field',
      },
    ];
    getState().setMetadataDiffs(diffs);
    expect(getState().metadataDiffs).toHaveLength(1);
    expect(getState().metadataDiffs[0].issue).toBe('missing');
  });

  it('keeps the gaps of each read apart, a read replacing only its own', () => {
    const gap = (source: 'metadata' | 'simulation', id: string) => ({
      id,
      kind: 'validation_rule' as const,
      severity: 'warning' as const,
      source,
      objectApiName: 'Contact',
      rows: 0,
      decisions: ['ignore' as const],
    });
    getState().setGaps('metadata', [gap('metadata', 'a')]);
    getState().setGaps('simulation', [gap('simulation', 'b')]);
    getState().setGaps('metadata', [gap('metadata', 'c')]);

    expect(getState().gaps.metadata.map(({ id }) => id)).toEqual(['c']);
    expect(getState().gaps.simulation.map(({ id }) => id)).toEqual(['b']);
    expect(getState().gaps.rehearsal).toEqual([]);
  });

  describe('a simulation', () => {
    const simulationGap = {
      id: 'value_too_long|Contact|LastName||',
      kind: 'value_too_long' as const,
      severity: 'blocking' as const,
      source: 'simulation' as const,
      objectApiName: 'Contact',
      field: 'LastName',
      rows: 2,
      decisions: ['truncate' as const],
    };
    const metadataGap = { ...simulationGap, id: 'm', source: 'metadata' as const };

    /** A simulation started and answered, as the page sees it. */
    function simulated(): void {
      getState().setGraph(createMockGraph());
      getState().setExecutionRequestId('wv-sim');
      getState().markSimulation();
      getState().setPhase('execution');
      getState().setGaps('metadata', [metadataGap]);
      getState().finishRun(
        'wv-sim',
        createMockResult({
          dryRun: true,
          wouldInsertCount: 4,
          createdCount: 0,
          gaps: [simulationGap],
        }),
      );
    }

    it('keeps the gaps a simulation found, beside the others, and no run in the history', () => {
      simulated();

      expect(getState().phase).toBe('results');
      expect(getState().result?.dryRun).toBe(true);
      expect(getState().gaps.simulation).toEqual([simulationGap]);
      expect(getState().gaps.metadata).toEqual([metadataGap]);
      expect(getState().history).toEqual([]);
    });

    it('keeps what its checkpoint would hold and cost, for Review’s option, past its results', () => {
      const estimate = {
        state: 'planned' as const,
        estimate: {
          records: 38,
          apiRequests: 68,
          apiRequestsLeft: 14_000,
          seconds: 44,
          bytes: 2_200_000,
        },
        objects: ['Account'],
        added: [],
        notHeld: [],
        keepDays: 7,
      };
      getState().setGraph(createMockGraph());
      getState().setExecutionRequestId('wv-sim');
      getState().markSimulation();
      getState().setPhase('execution');
      getState().finishRun('wv-sim', createMockResult({ dryRun: true, checkpoint: estimate }));
      expect(getState().checkpointEstimate).toEqual(estimate);

      getState().reviewSimulation();
      expect(getState().checkpointEstimate).toEqual(estimate);

      // One asked with no checkpoint says nothing of the last one's.
      getState().setExecutionRequestId('wv-sim-2');
      getState().setPhase('execution');
      getState().finishRun('wv-sim-2', createMockResult({ dryRun: true }));
      expect(getState().checkpointEstimate).toBeNull();
    });

    it('goes back to Review from its results, the graph idle again and the gaps kept', () => {
      simulated();
      getState().updateNodeStatus('Account', 'done', 100);

      getState().reviewSimulation();

      expect(getState().phase).toBe('review');
      expect(getState().result).toBeNull();
      expect(getState().simulation).toBe(false);
      expect(getState().graph?.nodes.every((n) => n.status === 'idle')).toBe(true);
      expect(getState().gaps.simulation).toEqual([simulationGap]);
    });

    it('never goes back to Review from the results of a real run', () => {
      getState().setExecutionRequestId('wv-run');
      getState().setPhase('execution');
      getState().finishRun('wv-run', createMockResult());

      getState().reviewSimulation();

      expect(getState().phase).toBe('results');
    });

    it('is no longer one once the next run starts', () => {
      getState().markSimulation();

      getState().setExecutionRequestId('wv-next');

      expect(getState().simulation).toBe(false);
    });
  });

  it('drops every gap when a new config is set: they were read for the old one', () => {
    getState().setGaps('rehearsal', [
      {
        id: 'r',
        kind: 'rehearsal_refusal',
        severity: 'blocking',
        source: 'rehearsal',
        objectApiName: 'Case',
        rows: 1,
        decisions: [],
      },
    ]);
    getState().setConfig(createMockConfig());

    expect(getState().gaps).toEqual({ metadata: [], simulation: [], rehearsal: [] });
    expect(getState().gapReads).toEqual({});
  });

  describe('the reads of the gaps and the decisions on them', () => {
    const refused = {
      id: 'picklist_value_refused|Case|Reason__c|Claim|Other',
      kind: 'picklist_value_refused' as const,
      severity: 'blocking' as const,
      source: 'simulation' as const,
      objectApiName: 'Case',
      field: 'Reason__c',
      recordType: 'Claim',
      value: 'Other',
      rows: 4,
      detail: { allowedValues: ['General', 'Billing'] },
      decisions: ['map_value' as const, 'leave_empty' as const, 'exclude_object' as const],
    };

    it('records which reads answered, with what each could not read, until a new config', () => {
      expect(getState().gapReads).toEqual({});
      getState().setGaps('metadata', [], [{ part: 'validationRules', reason: 'NO_ACCESS' }]);
      getState().setGaps('simulation', [refused]);

      expect(getState().gapReads).toEqual({
        metadata: [{ part: 'validationRules', reason: 'NO_ACCESS' }],
        simulation: [],
      });
      getState().forgeAgain();
      expect(getState().gapReads).toEqual({});
    });

    it('writes a decision into the config and keeps the plan, the diffs and the gaps read', () => {
      const plan: ForgePlan = {
        waves: [],
        totalRecords: 4,
        totalApiCalls: 1,
        estimatedDurationSeconds: 1,
        cycleResolutions: [],
      };
      getState().setConfig(createMockConfig());
      getState().setPlan(plan);
      getState().setMetadataDiffs([
        {
          objectApiName: 'Case',
          fieldApiName: 'Reason__c',
          issue: 'missing',
          severity: 'warning',
          details: 'x',
        },
      ]);
      getState().setGaps('simulation', [refused]);

      getState().decideGap(refused, { kind: 'map_value', to: 'General' });

      expect(getState().config?.picklistValueMappings).toEqual([
        { object: 'Case', field: 'Reason__c', recordType: 'Claim', from: 'Other', to: 'General' },
      ]);
      expect(getState().plan).toBe(plan);
      expect(getState().metadataDiffs).toHaveLength(1);
      expect(getState().gaps.simulation).toEqual([refused]);
      expect(getState().gapReads).toEqual({ simulation: [] });

      getState().decideGap(refused, null);
      expect(getState().config).not.toHaveProperty('picklistValueMappings');
    });

    it('takes not away the decision of the org’s own record type’s gap when one is taken on a package’s', () => {
      // The org's own Support and a package's ns__Support, each closed: the
      // ignore of the first was the id the second had before its namespace,
      // and deciding the second took it out.
      const closed = (recordType: string): ForgeGap => ({
        id: `record_type_unavailable|Case|RecordTypeId|${recordType}|`,
        kind: 'record_type_unavailable',
        severity: 'blocking',
        source: 'simulation',
        objectApiName: 'Case',
        field: 'RecordTypeId',
        recordType,
        rows: 1,
        detail: { mapTo: ['General'] },
        decisions: ['map_record_type', 'exclude_object', 'ignore'],
      });
      const own = closed('Support');
      const packaged = closed('ns__Support');
      getState().setConfig(createMockConfig());
      getState().setGaps('simulation', [own, packaged]);

      getState().decideGap(own, { kind: 'ignore' });
      getState().decideGap(packaged, { kind: 'map_record_type', to: 'General' });

      expect(getState().config?.ignoredGaps).toEqual([own.id]);
      expect(getState().config?.recordTypeMappings).toEqual([
        { object: 'Case', from: 'ns__Support', to: 'General' },
      ]);
      getState().decideGap(packaged, null);
      expect(getState().config?.ignoredGaps).toEqual([own.id]);
      expect(getState().config).not.toHaveProperty('recordTypeMappings');
    });

    it('changes the config from Review’s controls and keeps the plan, the diffs and the gaps read', () => {
      const plan: ForgePlan = {
        waves: [],
        totalRecords: 4,
        totalApiCalls: 1,
        estimatedDurationSeconds: 1,
        cycleResolutions: [],
      };
      getState().updateConfig((config) => ({ ...config, maxRecordsPerObject: 5 }));
      expect(getState().config).toBeNull();

      getState().setConfig(createMockConfig());
      getState().setPlan(plan);
      getState().setGaps('simulation', [refused]);
      getState().updateConfig((config) => ({
        ...config,
        fieldExclusions: { Case: ['Description'] },
        maxRecordsPerObject: 5,
      }));

      expect(getState().config).toMatchObject({
        fieldExclusions: { Case: ['Description'] },
        maxRecordsPerObject: 5,
      });
      expect(getState().plan).toBe(plan);
      expect(getState().gaps.simulation).toEqual([refused]);
      expect(getState().gapReads).toEqual({ simulation: [] });
    });

    it('leaves the object out of the graph with the decision, and puts it back with its undo', () => {
      getState().setConfig(createMockConfig());
      getState().setGraph(
        createMockGraph([
          createMockNode({ objectApiName: 'Account' }),
          createMockNode({ objectApiName: 'Case' }),
        ]),
      );

      getState().decideGap(refused, { kind: 'exclude_object' });
      expect(getState().config?.excludedObjects).toEqual(['Case']);
      expect(getState().graph?.nodes[1]).toMatchObject({ included: false, leftOutByUser: true });

      getState().undoDecision({ kind: 'object_excluded', object: 'Case' });
      expect(getState().config).not.toHaveProperty('excludedObjects');
      expect(getState().graph?.nodes[1].included).toBe(true);
    });

    it('keeps the excluded objects of the config following the boxes the user ticks', () => {
      getState().setConfig(createMockConfig({ excludedObjects: ['Task'] }));
      getState().setGraph(createMockGraph());

      getState().toggleNodeIncluded('Contact');
      expect(getState().config?.excludedObjects).toEqual(['Task', 'Contact']);

      getState().setNodesIncluded(['Account', 'Contact'], true);
      expect(getState().config?.excludedObjects).toEqual(['Task']);
    });

    it('leaves out of a graph put in the store the objects its config leaves out', () => {
      getState().setConfig(createMockConfig({ excludedObjects: ['Contact'] }));
      getState().setGraph(createMockGraph());

      expect(getState().graph?.nodes.map((n) => [n.included, n.leftOutByUser])).toEqual([
        [true, undefined],
        [false, true],
      ]);
    });
  });

  it('should update anonymization rule for a category', () => {
    getState().setAnonymizationRule('email', 'hash');
    expect(getState().anonymizationRules.email).toBe('hash');
    // Other categories unchanged
    expect(getState().anonymizationRules.phone).toBe('mask');
  });

  it('should reset review phase state on reset', () => {
    getState().setPlan(createMockPlan());
    getState().setAnonymizationRule('email', 'hash');
    getState().setMetadataDiffs([
      { objectApiName: 'A', fieldApiName: 'B', issue: 'missing', severity: 'error', details: '' },
    ]);
    getState().reset();

    const state = getState();
    expect(state.plan).toBeNull();
    expect(state.complianceReport).toBeNull();
    expect(state.metadataDiffs).toEqual([]);
    expect(state.anonymizationRules.email).toBe('fake');
  });

  describe('saved templates', () => {
    function template(id: string, name: string): ForgeTemplate {
      return {
        id,
        name,
        description: '',
        config: {
          inputMode: 'record',
          recordId: '001000000000001AAA',
          depth: 'direct',
          anonymizePII: false,
          skipEmpty: false,
          batchSize: 'auto',
        },
        objectCount: 3,
        recordCount: 50,
        createdAt: '2026-01-01T00:00:00.000Z',
        lastUsedAt: '2026-01-01T00:00:00.000Z',
      };
    }

    it('takes the list the extension keeps as a whole', () => {
      getState().upsertTemplate(template('local', 'Stale'));
      getState().setTemplates([template('a', 'Accounts'), template('b', 'Cases')]);

      expect(getState().templates.map((t) => t.id)).toEqual(['a', 'b']);
    });

    it('adds a template it does not hold, and replaces the one with the same id', () => {
      getState().setTemplates([template('a', 'Accounts')]);

      getState().upsertTemplate(template('b', 'Cases'));
      getState().upsertTemplate({ ...template('a', 'Accounts renamed'), description: 'weekly' });

      expect(getState().templates.map((t) => [t.id, t.name, t.description])).toEqual([
        ['a', 'Accounts renamed', 'weekly'],
        ['b', 'Cases', ''],
      ]);
    });

    it('removes one template by id, not every template that shares its name', () => {
      getState().setTemplates([template('a', 'Weekly'), template('b', 'Weekly')]);

      getState().removeTemplate('a');

      expect(getState().templates.map((t) => t.id)).toEqual(['b']);
    });
  });

  describe('anonymization a template brings back', () => {
    it('sets the categories a template names and leaves the others alone', () => {
      getState().setAnonymizationRules({ email: 'hash', phone: 'redact' });

      expect(getState().anonymizationRules).toMatchObject({
        email: 'hash',
        phone: 'redact',
        name: 'fake',
        other: 'nullify',
      });
    });

    it('keeps the preset picked in Review across a new run, and clears it on reset', () => {
      getState().setAnonymizationPresetId('preset:gdpr-default');
      getState().forgeAgain();
      expect(getState().anonymizationPresetId).toBe('preset:gdpr-default');

      getState().reset();
      expect(getState().anonymizationPresetId).toBe('');
    });
  });

  describe('addLog', () => {
    it('should add a log entry', () => {
      const { addLog } = useForgeStore.getState();
      addLog({ id: 'log-1', timestamp: Date.now(), level: 'info', message: 'Test log' });
      expect(useForgeStore.getState().logs).toHaveLength(1);
      expect(useForgeStore.getState().logs[0].message).toBe('Test log');
    });
  });

  describe('the checkpoint first', () => {
    it('is off, and a new clone takes it off again, with what a simulation said of it', () => {
      expect(getState().checkpointFirst).toBe(false);
      getState().setCheckpointFirst(true);
      useForgeStore.setState({
        checkpointEstimate: {
          state: 'planned',
          estimate: { records: 1, apiRequests: 1, apiRequestsLeft: 1, seconds: 1, bytes: 1 },
          objects: [],
          added: [],
          notHeld: [],
          keepDays: 7,
        },
      });

      getState().forgeAgain();

      expect(getState().checkpointFirst).toBe(false);
      expect(getState().checkpointEstimate).toBeNull();
    });
  });

  describe('forgeAgain', () => {
    it('should clear result/graph/plan but preserve config', () => {
      const store = useForgeStore.getState();
      // Set up state
      store.setConfig({
        inputMode: 'record',
        recordId: '001xxx',
        depth: 'direct',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        anonymizePII: false,
        skipEmpty: false,
        batchSize: 'auto',
      });
      store.setGraph({
        nodes: [],
        edges: [],
        totalRecords: 0,
        estimatedSizeMB: 0,
        estimatedDurationSeconds: 0,
      });
      useForgeStore.setState({
        result: {
          forgeId: 'f1',
          status: 'success',
          graph: {
            nodes: [],
            edges: [],
            totalRecords: 0,
            estimatedSizeMB: 0,
            estimatedDurationSeconds: 0,
          },
          duration: 1000,
          timestamp: '2026-01-01',
          idRemapCount: 5,
        },
      });
      store.addLog({ id: 'log-1', timestamp: Date.now(), level: 'info', message: 'test' });

      // Call forgeAgain
      useForgeStore.getState().forgeAgain();
      const state = useForgeStore.getState();

      expect(state.phase).toBe('input');
      expect(state.config).not.toBeNull(); // Config preserved
      expect(state.graph).toBeNull();
      expect(state.result).toBeNull();
      expect(state.plan).toBeNull();
      expect(state.logs).toHaveLength(0);
    });

    it('forgets where the last run stopped, which the next run has not', () => {
      useForgeStore.getState().setStoppedAt(40);
      expect(useForgeStore.getState().stoppedAt).toBe(40);

      useForgeStore.getState().forgeAgain();

      expect(useForgeStore.getState().stoppedAt).toBeNull();
    });
  });

  describe('a clone of the whole org asked for again', () => {
    it('goes back to the input as Forge again does, the orgs held for the form', () => {
      useForgeStore.setState({
        phase: 'results',
        result: {
          forgeId: 'forge-all',
          status: 'partial',
          graph: {
            nodes: [],
            edges: [],
            totalRecords: 0,
            estimatedSizeMB: 0,
            estimatedDurationSeconds: 0,
            withoutEdges: true,
          },
          duration: 1000,
          timestamp: '2026-11-13',
          idRemapCount: 5,
        },
      });

      useForgeStore.getState().cloneWholeOrgAgain({ sourceOrgId: 'org-1', targetOrgId: 'org-2' });

      const state = useForgeStore.getState();
      expect(state.phase).toBe('input');
      expect(state.result).toBeNull();
      expect(state.graph).toBeNull();
      expect(state.wholeOrgAgain).toEqual({ sourceOrgId: 'org-1', targetOrgId: 'org-2' });
    });

    it('hands the orgs to the form once', () => {
      useForgeStore.getState().cloneWholeOrgAgain({ sourceOrgId: 'org-1', targetOrgId: undefined });

      expect(useForgeStore.getState().takeWholeOrgAgain()).toEqual({
        sourceOrgId: 'org-1',
        targetOrgId: undefined,
      });
      expect(useForgeStore.getState().takeWholeOrgAgain()).toBeNull();
    });
  });

  describe('the answer to a run', () => {
    /** The extension answering `forge:execute` request `correlationId`. */
    function answer(correlationId: string, result?: ForgeExecutionResult): void {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: `host-${correlationId}`,
            type: 'forge:execute:response',
            timestamp: Date.now(),
            correlationId,
            payload: result ? { result, operationId: 'forge-execute-1' } : {},
          },
        }),
      );
    }

    it('keeps the result and shows the results, whatever screen is mounted', () => {
      // Listened for by the store: the execution screen that listened left
      // before the run's last steps, and the answer went nowhere.
      runOnScreen();
      const result = createMockResult({ forgeId: 'forge-answered', createdCount: 4 });

      answer('wv-run-1', result);

      expect(getState().result).toEqual(result);
      expect(getState().phase).toBe('results');
      expect(getState().history.map((r) => r.forgeId)).toEqual(['forge-answered']);
    });

    it('keeps on its results the personal fields the run went by, not those of the run it took up', () => {
      // Resumed from the history, the page held the graph of a run that had
      // selected none: a template saved from the results named none either.
      getState().setConfig(createMockConfig({ anonymizePII: true }));
      const contact = createMockNode({ objectApiName: 'Contact', piiFields: ['Email'] });
      runOnScreen();
      getState().setGraph(createMockGraph([contact]));

      answer(
        'wv-run-1',
        createMockResult({
          graph: {
            ...createMockGraph([
              { ...contact, piiFields: ['Email', 'Phone'], anonymizeFields: ['Email'] },
            ]),
            leftAsChosen: true,
          },
        }),
      );

      expect(getState().graph?.nodes[0]).toMatchObject({
        piiFields: ['Email', 'Phone'],
        anonymizeFields: ['Email'],
      });
    });

    // Resumed from the history after its window closed, the run's Retry went
    // with no file, no mute, and other methods than its records had.
    it.each(['forge:execute:response', 'forge:execute:error'] as const)(
      'takes what a run resumed from the history was begun with, from its %s, for its retry',
      (type) => {
        runOnScreen();
        getState().setMuteAutomation(false);
        getState().setAnonymizationRules({ email: 'redact' });
        const post = (correlationId: string): void => {
          window.dispatchEvent(
            new MessageEvent('message', {
              data: {
                id: 'host-resumed',
                type,
                timestamp: Date.now(),
                correlationId,
                payload: {
                  result: createMockResult({ resumed: true }),
                  operationId: 'forge-execute-1',
                  message: 'Stopped',
                  choices: {
                    anonymizationRules: { phone: 'nullify' },
                    files: { maxFileSizeMB: 25, acceptedAsIs: true },
                    muteAutomation: true,
                  },
                },
              },
            }),
          );
        };

        // Of another panel's run, nothing is taken.
        post('wv-other');
        expect(getState().muteAutomation).toBe(false);

        post('wv-run-1');
        expect(getState().anonymizationRules).toMatchObject({ phone: 'nullify', email: 'fake' });
        expect(getState().fileCopy).toEqual({
          enabled: true,
          maxFileSizeMB: 25,
          acceptedAsIs: true,
        });
        expect(getState().muteAutomation).toBe(true);
      },
    );

    // The dry run of a clone of the whole org stops at its gate: what it says
    // there comes beside its result, and the results show it.
    it('keeps what the dry run of a clone of the whole org said at its gate, until the next run', () => {
      runOnScreen();
      const dry = wholeOrgDryRun();
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'host-dry',
            type: 'forge:execute:response',
            timestamp: Date.now(),
            correlationId: 'wv-run-1',
            payload: {
              result: createMockResult({ dryRun: true }),
              operationId: 'forge-execute-1',
              wholeOrgDryRun: dry,
            },
          },
        }),
      );

      expect(getState().phase).toBe('results');
      expect(getState().wholeOrgDryRun).toEqual(dry);

      getState().setExecutionRequestId('wv-run-2');
      expect(getState().wholeOrgDryRun).toBeNull();
    });

    it('takes no dry run of the whole org that does not read as one', () => {
      runOnScreen();
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'host-dry',
            type: 'forge:execute:response',
            timestamp: Date.now(),
            correlationId: 'wv-run-1',
            payload: {
              result: createMockResult({ dryRun: true }),
              operationId: 'forge-execute-1',
              wholeOrgDryRun: { wouldInsert: 'all of it' },
            },
          },
        }),
      );

      expect(getState().phase).toBe('results');
      expect(getState().wholeOrgDryRun).toBeNull();
    });

    it('shows the results of a run whose answer carried no result', () => {
      runOnScreen();
      answer('wv-run-1');
      expect(getState().phase).toBe('results');
      expect(getState().result).toBeNull();
    });

    it("never leaves the retried run's result on screen for a retry's answer", () => {
      useForgeStore.setState({ result: createMockResult({ forgeId: 'forge-retried' }) });
      runOnScreen();
      answer('wv-run-1');
      expect(getState().result).toBeNull();
    });

    it("leaves the run alone on another panel's answer", () => {
      // Every panel receives every forge message.
      runOnScreen();
      answer('wv-run-other', createMockResult());
      expect(getState().phase).toBe('execution');
      expect(getState().result).toBeNull();
      expect(getState().history).toEqual([]);
    });

    it('takes no answer once the run was left for the input screen', () => {
      runOnScreen();
      getState().setPhase('input');
      answer('wv-run-1', createMockResult());
      expect(getState().phase).toBe('input');
      expect(getState().result).toBeNull();
    });

    it('takes no answer while no run has been started', () => {
      getState().setPhase('execution');
      answer('wv-run-1', createMockResult());
      expect(getState().result).toBeNull();
    });

    it('ignores an answer from another origin than the webview host', () => {
      runOnScreen();
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://example.invalid',
          data: {
            type: 'forge:execute:response',
            correlationId: 'wv-run-1',
            payload: { result: createMockResult() },
          },
        }),
      );
      expect(getState().phase).toBe('execution');
    });
  });

  /** The extension posting `type` for request `correlationId`, from `origin`. */
  function post(
    type: string,
    correlationId: string,
    payload: Record<string, unknown>,
    origin = '',
  ): void {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin,
        data: { id: `host-${type}`, type, timestamp: Date.now(), correlationId, payload },
      }),
    );
  }

  /** A run on screen over Account and Contact, started by request `wv-run-1`. */
  function runOnScreen(): void {
    getState().setGraph(createMockGraph());
    getState().setExecutionRequestId('wv-run-1');
    getState().setPhase('execution');
  }

  /** The statuses of the graph's nodes, in order. */
  function statuses(): string[] {
    return getState().graph?.nodes.map((n) => n.status) ?? [];
  }

  /** The error `sendHandlerError` posts for the run on screen. */
  function stopped(message: string, result?: ForgeExecutionResult): void {
    post('forge:execute:error', 'wv-run-1', {
      message,
      code: 'EXECUTE_ERROR',
      retryable: true,
      ...(result ? { result } : {}),
    });
  }

  describe('the progress of a run', () => {
    // Taken by the store: the execution screen that listened left with the
    // page, and the objects stood where they had stood when it was left.
    it('sets the status and counts of the object it reports, and logs the line it wrote', () => {
      runOnScreen();

      post('forge:progress', 'wv-run-1', {
        objectName: 'Contact',
        status: 'running',
        progress: 40,
        recordCount: 12,
        message: 'Writing Contact',
      });

      expect(getState().graph?.nodes[1]).toMatchObject({
        objectApiName: 'Contact',
        status: 'running',
        progress: 40,
        recordCount: 12,
      });
      expect(getState().logs).toEqual([
        expect.objectContaining({ level: 'info', message: 'Writing Contact' }),
      ]);
    });

    it('takes the records the extension counted of an object as they come, every write of it so far', () => {
      // The emails that waited for their task are written after the others,
      // the standard prices before the custom ones. The extension adds up the
      // writes of an object and sends the total with each of its events, as
      // the throttle lets any one of them through: added up again here, each
      // event counted the object's records once more.
      runOnScreen();

      post('forge:progress', 'wv-run-1', {
        objectName: 'Contact',
        status: 'running',
        progress: 0,
        recordCount: 12,
      });
      post('forge:progress', 'wv-run-1', {
        objectName: 'Contact',
        status: 'done',
        progress: 100,
        recordCount: 12,
      });
      post('forge:progress', 'wv-run-1', {
        objectName: 'Contact',
        status: 'running',
        progress: 0,
        recordCount: 15,
      });

      expect(getState().graph?.nodes[1]).toMatchObject({
        objectApiName: 'Contact',
        recordCount: 15,
      });
    });

    it('counts a run from its own writes, none of the run before it', () => {
      runOnScreen();
      post('forge:progress', 'wv-run-1', {
        objectName: 'Contact',
        status: 'running',
        recordCount: 12,
      });

      getState().setExecutionRequestId('wv-run-2');
      post('forge:progress', 'wv-run-2', {
        objectName: 'Contact',
        status: 'running',
        recordCount: 5,
      });

      expect(getState().graph?.nodes[1]).toMatchObject({ recordCount: 5 });
    });

    it('keeps the calls the run has made so far, as the last event says them', () => {
      // The extension counts each call as the run sends it: the execution
      // screen said discovery's estimate for the whole run.
      runOnScreen();
      expect(getState().apiCallsSoFar).toBeNull();

      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'running', apiCalls: 6 });
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'done', apiCalls: 9 });
      // An event that counts none leaves the count where it stood.
      post('forge:progress', 'wv-run-1', { objectName: 'Contact', status: 'running' });

      expect(getState().apiCallsSoFar).toBe(9);
    });

    it('keeps the file under way while the files are copied, and none once they are, or of another run', () => {
      runOnScreen();
      const file = { at: 2, of: 5 };
      post('forge:progress', 'wv-run-1', {
        objectName: 'ContentDocument',
        status: 'running',
        file,
      });
      expect(getState().fileUnderWay).toEqual(file);

      post('forge:progress', 'wv-run-1', { objectName: 'ContentDocument', status: 'done' });
      expect(getState().fileUnderWay).toBeNull();

      // A page of files read on says no total; a count that is none is not taken.
      post('forge:progress', 'wv-run-1', {
        objectName: 'ContentDocument',
        status: 'running',
        file: { at: 201, of: 'many' },
      });
      expect(getState().fileUnderWay).toEqual({ at: 201 });

      getState().setExecutionRequestId('wv-run-2');
      expect(getState().fileUnderWay).toBeNull();
    });

    it('counts a run’s calls from its own events, none of the run before it', () => {
      runOnScreen();
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'done', apiCalls: 9 });

      getState().setExecutionRequestId('wv-run-2');

      expect(getState().apiCallsSoFar).toBeNull();
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'done', apiCalls: 12 });
      expect(getState().apiCallsSoFar).toBeNull();
    });

    it('marks an object a cancel stopped while it was written as stopped, and logs its line as a warning', () => {
      runOnScreen();
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'done', progress: 100 });
      post('forge:progress', 'wv-run-1', {
        objectName: 'Contact',
        status: 'stopped',
        progress: 100,
        message: 'Stopped Contact: 200 succeeded, 0 failed, 250 not sent',
      });

      expect(statuses()).toEqual(['done', 'stopped']);
      expect(getState().logs.at(-1)).toMatchObject({
        level: 'warn',
        message: 'Stopped Contact: 200 succeeded, 0 failed, 250 not sent',
      });

      // The run's error comes next: it stopped where the objects it went
      // through left it, the one it stopped not among them.
      stopped('Forge execution was aborted by user request.');
      expect(getState().stoppedAt).toBe(50);
    });

    it('leaves no object under way once the run ended on an error, on the graph or beyond it', () => {
      runOnScreen();
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'done', progress: 100 });
      post('forge:progress', 'wv-run-1', { objectName: 'Contact', status: 'running', progress: 5 });
      post('forge:progress', 'wv-run-1', { objectName: 'Asset', status: 'running', progress: 5 });
      post('forge:progress', 'wv-run-1', { objectName: 'Case', status: 'error', progress: 5 });

      stopped('INVALID_SESSION_ID: Session expired or invalid');

      expect(statuses()).toEqual(['done', 'stopped']);
      expect(getState().statusesBeyondGraph).toEqual({ Asset: 'stopped', Case: 'error' });
    });

    it('logs an object that failed as an error, in words of its own when the event has none', () => {
      runOnScreen();
      post('forge:progress', 'wv-run-1', { objectName: 'Contact', status: 'error', progress: 0 });
      expect(getState().logs).toEqual([
        expect.objectContaining({ level: 'error', message: 'Contact: Failed (0%)' }),
      ]);
    });

    it('words the line of an event without a sentence in the language of the page', async () => {
      // It read "Contact: done (100%)" on a French page.
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        runOnScreen();
        post('forge:progress', 'wv-run-1', {
          objectName: 'Contact',
          status: 'done',
          progress: 100,
        });
        expect(getState().logs.map((line) => line.message.replace(/\s/g, ' '))).toEqual([
          'Contact : Terminé (100 %)',
        ]);
      } finally {
        await i18n.changeLanguage('en');
      }
    });

    it('gives each line of the log an id of its own', () => {
      runOnScreen();
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'running' });
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'done' });
      const ids = getState().logs.map((line) => line.id);
      expect(ids).toHaveLength(2);
      expect(new Set(ids).size).toBe(2);
    });

    it("takes nothing of another panel's run", () => {
      // Every panel receives every forge message.
      runOnScreen();
      post('forge:progress', 'wv-run-other', { objectName: 'Account', status: 'done' });
      expect(statuses()).toEqual(['idle', 'idle']);
      expect(getState().logs).toEqual([]);
    });

    it('takes nothing once the run was left for the input screen', () => {
      runOnScreen();
      getState().setPhase('input');
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'done' });
      expect(statuses()).toEqual(['idle', 'idle']);
    });

    it('takes nothing once the run stopped: its last event comes after its error', () => {
      runOnScreen();
      stopped('INVALID_SESSION_ID');
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'running' });
      expect(statuses()).toEqual(['idle', 'idle']);
      expect(getState().logs.map((line) => line.message)).toEqual(['INVALID_SESSION_ID']);
    });

    it('takes no event that names no object, or no status a node can have', () => {
      runOnScreen();
      post('forge:progress', 'wv-run-1', { status: 'done' });
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'finished' });
      expect(statuses()).toEqual(['idle', 'idle']);
      expect(getState().logs).toEqual([]);
    });

    it('ignores an event from another origin than the webview host', () => {
      runOnScreen();
      post(
        'forge:progress',
        'wv-run-1',
        { objectName: 'Account', status: 'done' },
        'https://example.invalid',
      );
      expect(statuses()).toEqual(['idle', 'idle']);
    });
  });

  describe('the error of a run', () => {
    it('keeps why the run stopped and where, and logs it, on the execution screen', () => {
      // The screen that showed the error went with the page, and came back
      // as a run under way.
      runOnScreen();
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'done' });

      stopped('INVALID_SESSION_ID: Session expired or invalid');

      expect(getState().runError).toEqual({
        message: 'INVALID_SESSION_ID: Session expired or invalid',
        code: 'EXECUTE_ERROR',
        stoppedRun: null,
      });
      // One object of two had settled: the page says so.
      expect(getState().stoppedAt).toBe(50);
      expect(getState().logs.at(-1)).toMatchObject({
        level: 'error',
        message: 'INVALID_SESSION_ID: Session expired or invalid',
      });
      expect(getState().phase).toBe('execution');
    });

    it('keeps what became of the checkpoint the run took first, when its error says', () => {
      runOnScreen();
      post('forge:execute:error', 'wv-run-1', {
        message: 'The mute was refused.',
        code: 'MUTE_REFUSED',
        checkpoint: { state: 'deleted', deleted: 'nothingWritten' },
      });

      expect(getState().runError?.checkpoint).toEqual({
        state: 'deleted',
        deleted: 'nothingWritten',
      });
    });

    it('keeps what the run had written, when its error carries it', () => {
      runOnScreen();
      const kept = createMockResult({
        forgeId: 'forge-stopped',
        status: 'failure',
        createdCount: 3,
      });
      stopped('INVALID_SESSION_ID', kept);
      expect(getState().runError?.stoppedRun).toEqual(kept);
    });

    it('marks cancelled a run the user’s cancel stopped after it wrote, with what it wrote', () => {
      // Sent as EXECUTE_ERROR, it read as a run that failed on the abort's words.
      runOnScreen();
      const kept = createMockResult({
        forgeId: 'forge-cancelled',
        status: 'partial',
        cancelled: true,
        createdCount: 3,
      });
      post('forge:execute:error', 'wv-run-1', {
        message: 'Forge execution was aborted by user request.',
        code: 'RUN_CANCELLED',
        retryable: true,
        result: kept,
      });
      expect(getState().runError).toEqual({
        message: en.forge.runCancelled,
        code: 'RUN_CANCELLED',
        cancelled: true,
        stoppedRun: kept,
      });
      // Its results, where its removal is offered, are a click away.
      getState().showStoppedRun();
      expect(getState().phase).toBe('results');
      expect(getState().result?.forgeId).toBe('forge-cancelled');
    });

    it('marks no run cancelled that failed', () => {
      runOnScreen();
      stopped('INVALID_SESSION_ID: Session expired or invalid');
      expect(getState().runError).not.toHaveProperty('cancelled');
    });

    it('keeps the code a refusal before the run gave its error, whatever its words', () => {
      // The message alone was kept: nothing past the store could tell a run
      // refused before it started from one that failed as it went.
      runOnScreen();
      post('forge:execute:error', 'wv-run-1', {
        message: 'Operation cancelled by user (confirmation declined).',
        code: 'GUARD_DECLINED',
        retryable: true,
      });
      expect(getState().runError).toEqual({
        message: 'Operation cancelled by user (confirmation declined).',
        code: 'GUARD_DECLINED',
        stoppedRun: null,
      });
    });

    it('says a mute refused before the first write in the interface language, the org’s reason kept', () => {
      // The host words it in English: "The target is a production org: …".
      runOnScreen();
      post('forge:execute:error', 'wv-run-1', {
        message: 'The target is a production org: its automation is never muted there.',
        code: 'MUTE_PRODUCTION',
        retryable: true,
      });
      expect(getState().runError).toEqual({
        message:
          "The target's automation is never muted on a production org, nor on one that can't be told from one: nothing was assigned and nothing written. Run it without muting.",
        code: 'MUTE_PRODUCTION',
        stoppedRun: null,
      });
    });

    it('says a run refused for its emails after its lease in the catalogue’s words, with no flag of a command line', () => {
      runOnScreen();
      post('forge:execute:error', 'wv-run-1', {
        message:
          "The mute's lease does not hold every permission set it was to assign. Nothing was written. Add --accept-emails to clone all the same.",
        code: 'EMAILS_NOT_ACCEPTED',
        retryable: true,
      });
      expect(getState().runError).toEqual({
        message: `${en.errors.emailsNotAccepted.explanation} ${en.errors.emailsNotAccepted.action}`,
        code: 'EMAILS_NOT_ACCEPTED',
        stoppedRun: null,
      });
      expect(getState().runError?.message).not.toContain('--accept-emails');
    });

    it('says a run whose org was not reached in the catalogue’s words, that org named', () => {
      runOnScreen();
      post('forge:execute:error', 'wv-run-1', {
        message: 'CERTIFICATE_EXPIRED: "UAT" was not reached. The certificate presented…',
        code: 'CERTIFICATE_EXPIRED',
        connection: { org: 'UAT', why: 'CERT_HAS_EXPIRED' },
      });
      expect(getState().runError?.message).toBe(
        `${en.errors.certificateExpired.named.replace('{{org}}', 'UAT')} ${en.errors.certificateExpired.action}`,
      );
    });

    it('says a run its target left part way by what took it, then that it is resumed, not to wait for an org that will not answer', () => {
      runOnScreen();
      const stopped = { forgeId: 'f-1', resumable: true };
      post('forge:execute:error', 'wv-run-1', {
        message:
          'The target could no longer be written to (ORG_AUTH_EXPIRED: The session with "UAT" has ' +
          'expired and could not be renewed.), and the run stopped there.',
        code: 'EXECUTE_ERROR',
        orgId: 'org-2',
        connection: { org: 'UAT' },
        sessionEnded: true,
        targetLost: { loss: 'session', code: 'ORG_AUTH_EXPIRED' },
        result: stopped,
      });
      const { orgAuthExpired, targetLost } = en.errors;
      expect(getState().runError).toMatchObject({
        message: `The session with UAT has expired. ${orgAuthExpired.action} ${targetLost.thenResume}`,
        stoppedRun: stopped,
      });
    });

    it('keeps what the org answered of a permission set it would not assign', () => {
      runOnScreen();
      post('forge:execute:error', 'wv-run-1', {
        message: 'The permission sets to assign could not be read (INVALID_SESSION_ID).',
        code: 'MUTE_FAILED',
        retryable: true,
      });
      expect(getState().runError?.message).toBe(
        "The target's automation couldn't be muted, so nothing was written: The permission sets to assign could not be read (INVALID_SESSION_ID).",
      );
    });

    it('names the run still at work a resume or a retry waits for, in the interface language', () => {
      runOnScreen();
      post('forge:execute:error', 'wv-run-1', {
        message: 'The run run-1 still writes this journal: started from the command line to TGT.',
        code: 'RUN_WRITING',
        writing: { by: 'thisWindow' },
      });
      expect(getState().runError).toEqual({
        message:
          'A run of this window still writes, taking this one up where it stopped: try again once it has ended, or stop it on the Forge page.',
        code: 'RUN_WRITING',
        stoppedRun: null,
      });
    });

    it('names the rows a retry waits for, sent in a call the target may still be running', () => {
      runOnScreen();
      post('forge:execute:error', 'wv-run-1', {
        message: '2 Contact row(s) went in a call … Retry the run from …',
        code: 'RETRY_TOO_SOON',
        callsRunning: [
          {
            objectApiName: 'Contact',
            rows: 2,
            sentAt: '2026-01-05T14:00:00.000Z',
            until: '2026-01-05T14:10:00Z',
          },
        ],
      });
      const said = getState().runError?.message;
      expect(said).toMatch(/^2 Contact rows went in calls, the last one sent on Jan 5, 2026/);
      // The page is not told of a record that holds the values of one of them.
      expect(said).toContain('nothing says yet what the target took of these rows');
      expect(said).not.toContain('shows none');
      expect(said).not.toContain('row(s)');
    });

    it('keeps no code when the error carries none', () => {
      runOnScreen();
      post('forge:execute:error', 'wv-run-1', { message: 'Insert failed', code: '' });
      expect(getState().runError).toEqual({ message: 'Insert failed', stoppedRun: null });
      expect(getState().runError).not.toHaveProperty('code');
    });

    it('says the run failed when its error has no words', () => {
      runOnScreen();
      post('forge:execute:error', 'wv-run-1', { code: 'EXECUTE_ERROR' });
      expect(getState().runError?.message).toBe('Forge execution failed');
    });

    it("leaves the run alone on another panel's error", () => {
      // One used to mark this run aborted.
      runOnScreen();
      post('forge:execute:error', 'wv-run-other', { message: 'Other run failed' });
      expect(getState().runError).toBeNull();
      expect(getState().stoppedAt).toBeNull();
    });

    it('takes no error once the run was left for the input screen', () => {
      runOnScreen();
      getState().setPhase('input');
      stopped('Forge execution was aborted by user request.');
      expect(getState().runError).toBeNull();
    });

    it('ignores an error from another origin than the webview host', () => {
      runOnScreen();
      post(
        'forge:execute:error',
        'wv-run-1',
        { message: 'INVALID_SESSION_ID' },
        'https://example.invalid',
      );
      expect(getState().runError).toBeNull();
    });
  });

  describe('the way on from a run that stopped', () => {
    it('shows the results of what it had written', () => {
      runOnScreen();
      const kept = createMockResult({
        forgeId: 'forge-stopped',
        status: 'failure',
        createdCount: 3,
      });
      stopped('INVALID_SESSION_ID', kept);

      getState().showStoppedRun();

      expect(getState().phase).toBe('results');
      expect(getState().result).toEqual(kept);
      expect(getState().history.map((r) => r.forgeId)).toEqual(['forge-stopped']);
      // The results say why it stopped.
      expect(getState().runError?.message).toBe('INVALID_SESSION_ID');
    });

    it('shows no results of a run whose error said nothing of what it wrote', () => {
      runOnScreen();
      stopped('INVALID_SESSION_ID');
      getState().showStoppedRun();
      expect(getState().phase).toBe('execution');
      expect(getState().result).toBeNull();
    });

    it("goes back to Review with the graph as discovery left it, keeping discovery's errors", () => {
      runOnScreen();
      getState().setGraph(
        createMockGraph([
          createMockNode({ objectApiName: 'Account' }),
          createMockNode({
            objectApiName: 'EmailStatus',
            status: 'error',
            included: false,
            errors: ['Record count unavailable: INVALID_TYPE_FOR_OPERATION'],
          }),
        ]),
      );
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'running' });
      stopped('INVALID_SESSION_ID');

      getState().reviewAgain();

      expect(getState().phase).toBe('review');
      expect(getState().runError).toBeNull();
      expect(statuses()).toEqual(['idle', 'idle']);
      expect(getState().graph?.nodes[1].errors).toEqual([
        'Record count unavailable: INVALID_TYPE_FOR_OPERATION',
      ]);
    });

    it('does not leave a retry for Review, where the clone would write again what it goes on from wrote', () => {
      runOnScreen();
      const { graph, statusesBeyondGraph, runError, stoppedAt, logs, runClock } = getState();
      const config = createMockConfig();
      getState().markRetry({
        how: 'retry',
        config,
        graph,
        statusesBeyondGraph,
        runError,
        stoppedAt,
        logs,
        runClock,
      });
      stopped('INVALID_SESSION_ID');

      getState().reviewAgain();

      expect(getState().phase).toBe('execution');
      expect(getState().retrying).not.toBeNull();
    });

    it('leaves a run under way on its screen', () => {
      runOnScreen();
      getState().reviewAgain();
      expect(getState().phase).toBe('execution');
    });

    it("starts the next run with none of the last one's log, error or stop", () => {
      runOnScreen();
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'done' });
      stopped('INVALID_SESSION_ID');

      getState().setExecutionRequestId('wv-run-2');

      expect(getState().logs).toEqual([]);
      expect(getState().runError).toBeNull();
      expect(getState().stoppedAt).toBeNull();
    });

    it('forgets the error on Forge Again', () => {
      runOnScreen();
      stopped('INVALID_SESSION_ID');
      getState().forgeAgain();
      expect(getState().runError).toBeNull();
    });
  });

  describe('an abort asked of the run on screen', () => {
    /** The run as the history keeps it once a cancel stopped it. */
    const cancelled = (): ForgeExecutionResult =>
      createMockResult({
        forgeId: 'forge-cancelled',
        status: 'partial',
        cancelled: true,
        createdCount: 1,
      });

    it('keeps the run on its screen until it answers, then keeps what it wrote', () => {
      // The screen left for the input screen as the abort was sent, and the
      // answer that said what the run had written came to none.
      runOnScreen();
      getState().requestStop();
      expect(getState().stopRequestedAt).not.toBeNull();
      expect(getState().phase).toBe('execution');

      const kept = cancelled();
      stopped('Forge execution was aborted by user request.', kept);

      expect(getState().stopRequestedAt).toBeNull();
      expect(getState().runError?.stoppedRun).toEqual(kept);
      expect(getState().phase).toBe('execution');
    });

    it('shows the results of a run that finished before the abort reached it', () => {
      runOnScreen();
      getState().requestStop();
      post('forge:execute:response', 'wv-run-1', { result: createMockResult() });
      expect(getState().phase).toBe('results');
      expect(getState().stopRequestedAt).toBeNull();
    });

    it('is asked of nothing once the run has ended, or when no run is on screen', () => {
      runOnScreen();
      stopped('INVALID_SESSION_ID');
      getState().requestStop();
      expect(getState().stopRequestedAt).toBeNull();

      getState().reset();
      getState().setPhase('execution');
      getState().requestStop();
      expect(getState().stopRequestedAt).toBeNull();
    });

    it('is forgotten by the next run', () => {
      runOnScreen();
      getState().requestStop();
      getState().setExecutionRequestId('wv-run-2');
      expect(getState().stopRequestedAt).toBeNull();
    });

    it('keeps when it was first asked: its answer is waited for from then', () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2026-09-24T10:00:00.000Z'));
        runOnScreen();
        getState().requestStop();
        vi.setSystemTime(new Date('2026-09-24T10:00:30.000Z'));
        getState().requestStop();
        expect(getState().stopRequestedAt).toBe(Date.parse('2026-09-24T10:00:00.000Z'));
      } finally {
        vi.useRealTimers();
      }
    });

    describe('left while it has not answered', () => {
      it('goes to the input screen with nothing of the run left on it', () => {
        // STOPPING... had no way out: a run whose answer never came held the
        // page on it until the panel was closed.
        getState().setConfig(createMockConfig());
        runOnScreen();
        post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'done' });
        getState().requestStop();

        getState().leaveStoppingRun();

        const state = getState();
        expect(state.phase).toBe('input');
        expect(state.stopRequestedAt).toBeNull();
        expect(state.runClock).toBeNull();
        expect(state.logs).toEqual([]);
        expect(state.graph).toBeNull();
        expect(state.config).toEqual(createMockConfig());
      });

      it('takes its answer, should it come, as the end of a run only: the recent runs are read again', () => {
        runOnScreen();
        getState().requestStop();
        getState().leaveStoppingRun();

        stopped('Forge execution was aborted by user request.', cancelled());

        expect(getState().phase).toBe('input');
        expect(getState().runError).toBeNull();
        expect(getState().stoppedAt).toBeNull();
        expect(getState().runsEnded).toBe(1);
      });

      it('leaves no run that was not asked to stop, nor one that answered', () => {
        // One under way has no other screen to be stopped from; one that
        // answered has its own way on, with what it wrote.
        runOnScreen();
        getState().leaveStoppingRun();
        expect(getState().phase).toBe('execution');

        getState().requestStop();
        stopped('Forge execution was aborted by user request.', cancelled());
        getState().leaveStoppingRun();
        expect(getState().phase).toBe('execution');
        expect(getState().runError).not.toBeNull();
      });
    });
  });

  describe('the clock of the run on screen', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** A run on screen started at 10:00:00 by this machine's clock. */
    function startedAtTen(): void {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-24T10:00:00.000Z'));
      runOnScreen();
    }

    /** Move this machine's clock `seconds` on. */
    function later(seconds: number): void {
      vi.setSystemTime(Date.now() + seconds * 1000);
    }

    /** How long the run has gone now, by its clock. */
    function elapsed(): number {
      const clock = getState().runClock;
      if (!clock) throw new Error('no clock');
      return runElapsedSeconds(clock, Date.now());
    }

    it('counts from when the run started', () => {
      startedAtTen();
      later(65);
      expect(elapsed()).toBe(65);
    });

    it('stands still while the run is paused, and goes on from there once it is resumed', () => {
      startedAtTen();
      later(10);
      getState().pauseRun();
      later(300);
      expect(elapsed()).toBe(10);
      expect(getState().runClock?.pausedSince).not.toBeNull();

      getState().resumeRun();
      later(5);
      expect(elapsed()).toBe(15);
      expect(getState().runClock?.pausedSince).toBeNull();
    });

    it('stops when the run ends, answered or stopped by its error', () => {
      startedAtTen();
      later(20);
      stopped('INVALID_SESSION_ID');
      later(60);
      expect(elapsed()).toBe(20);

      startedAtTen();
      later(7);
      post('forge:execute:response', 'wv-run-1', { result: createMockResult() });
      later(60);
      expect(elapsed()).toBe(7);
    });

    it('counts no pause that went on past the end of the run', () => {
      startedAtTen();
      later(30);
      getState().pauseRun();
      later(40);
      stopped('INVALID_SESSION_ID');
      later(60);
      expect(elapsed()).toBe(30);
      // Nothing is left to resume.
      getState().resumeRun();
      expect(elapsed()).toBe(30);
    });

    it('is held, and let go on, as the extension says it, whoever asked', () => {
      startedAtTen();
      const said = (type: string, payload: Record<string, unknown>): void =>
        post(type, 'monitor-1', { success: true, operationId: 'forge-execute-1', ...payload });
      const held = (): boolean => getState().runClock?.pausedSince != null;

      // Paused, then let go on, from Live Operations.
      said('forge:pause:response', { requestId: 'wv-run-1', paused: true });
      expect(held()).toBe(true);
      later(30);
      said('forge:resume:response', { requestId: 'wv-run-1', paused: false });
      expect(held()).toBe(false);
      expect(elapsed()).toBe(0);

      // The run of another panel.
      said('forge:pause:response', { requestId: 'wv-other', paused: true });
      expect(held()).toBe(false);

      // Paused here while Production Guard asked its question: nothing was held.
      getState().pauseRun();
      said('forge:pause:response', { success: false, requestId: 'wv-run-1', paused: false });
      expect(held()).toBe(false);
    });

    it('is not paused once the run has stopped, nor while an abort is asked of it', () => {
      startedAtTen();
      stopped('INVALID_SESSION_ID');
      getState().pauseRun();
      expect(getState().runClock?.pausedSince).toBeNull();

      startedAtTen();
      getState().requestStop();
      getState().pauseRun();
      expect(getState().runClock?.pausedSince).toBeNull();
    });

    it('starts again with the next run, and goes with Forge Again', () => {
      startedAtTen();
      later(90);
      getState().setExecutionRequestId('wv-run-2');
      expect(elapsed()).toBe(0);
      getState().forgeAgain();
      expect(getState().runClock).toBeNull();
    });
  });

  describe('the runs that end', () => {
    it("counts the end of every run, this panel's or another's, answered or stopped", () => {
      // The recent runs are read again at each: the extension keeps a run in
      // its history before it says it ended.
      runOnScreen();
      post('forge:execute:error', 'wv-run-other', { message: 'Other run failed' });
      post('forge:execute:response', 'wv-run-another', { result: createMockResult() });
      stopped('Forge execution was aborted by user request.');
      expect(getState().runsEnded).toBe(3);
    });

    it('counts nothing a run reports while it goes on, nor a message from another origin', () => {
      runOnScreen();
      post('forge:progress', 'wv-run-1', { objectName: 'Account', status: 'done' });
      post('forge:execute:error', 'wv-run-1', { message: 'x' }, 'https://example.invalid');
      expect(getState().runsEnded).toBe(0);
    });
  });

  describe('the files of the cloned records', () => {
    const accepted = { enabled: true, maxFileSizeMB: 4, acceptedAsIs: true };

    it('copies no file until the user asks, ten megabytes at most', () => {
      expect(getState().fileCopy).toEqual({
        enabled: false,
        maxFileSizeMB: 10,
        acceptedAsIs: false,
      });
    });

    it('takes the acceptance back when the copy is turned off', () => {
      getState().setFileCopy(accepted);
      expect(getState().fileCopy).toEqual(accepted);

      getState().setFileCopy({ enabled: false });
      getState().setFileCopy({ enabled: true });

      expect(getState().fileCopy).toEqual({ ...accepted, acceptedAsIs: false });
    });

    it('starts every new run with no file copied', () => {
      getState().setFileCopy(accepted);
      getState().setConfig(createMockConfig());
      expect(getState().fileCopy.enabled).toBe(false);

      getState().setFileCopy(accepted);
      getState().forgeAgain();
      expect(getState().fileCopy.enabled).toBe(false);
      expect(getState().fileCopy.acceptedAsIs).toBe(false);
    });
  });

  describe('the discovery the screen waits on', () => {
    it('takes the answer to its own request, once, while the flow is on the discovery', () => {
      getState().setPhase('discovery');
      getState().awaitDiscovery('wv-discover-1');

      expect(getState().takeDiscovery('wv-discover-other')).toBe(false);
      expect(getState().takeDiscovery(undefined)).toBe(false);
      expect(getState().discoveryId).toBe('wv-discover-1');

      expect(getState().takeDiscovery('wv-discover-1')).toBe(true);
      expect(getState().takeDiscovery('wv-discover-1')).toBe(false);
      expect(getState().discoveryId).toBeNull();
    });

    it('takes only the answer of the latest of two discoveries', () => {
      getState().setPhase('discovery');
      getState().awaitDiscovery('wv-discover-1');
      getState().awaitDiscovery('wv-discover-2');

      expect(getState().takeDiscovery('wv-discover-1')).toBe(false);
      getState().failDiscovery('wv-discover-1', 'Replaced');
      expect(getState().discoveryError).toBeNull();

      expect(getState().takeDiscovery('wv-discover-2')).toBe(true);
    });

    it('takes no answer once the flow has left the discovery', () => {
      getState().awaitDiscovery('wv-discover-1');
      getState().setPhase('review');

      expect(getState().takeDiscovery('wv-discover-1')).toBe(false);
      expect(getState().discoveryId).toBeNull();
    });

    it('keeps the error of its discovery for the screen, and no other', () => {
      getState().awaitDiscovery('wv-discover-1');

      getState().failDiscovery('wv-discover-other', 'Not this one');
      expect(getState().discoveryError).toBeNull();
      expect(getState().discoveryId).toBe('wv-discover-1');

      getState().failDiscovery('wv-discover-1', 'INVALID_SESSION_ID');
      expect(getState().discoveryError).toBe('INVALID_SESSION_ID');
      expect(getState().discoveryId).toBeNull();
    });

    it('is dropped, with the error it ended on, by the way back, and the error by the next discovery', () => {
      getState().awaitDiscovery('wv-discover-1');
      getState().settleDiscovery();
      expect(getState().discoveryId).toBeNull();

      getState().awaitDiscovery('wv-discover-2');
      getState().failDiscovery('wv-discover-2', 'INVALID_SESSION_ID');
      getState().awaitDiscovery('wv-discover-3');
      expect(getState().discoveryError).toBeNull();

      getState().failDiscovery('wv-discover-3', 'INVALID_SESSION_ID');
      getState().settleDiscovery();
      expect(getState().discoveryError).toBeNull();
    });

    it('keeps the graph an earlier discovery left, for the error to be shown beside it', () => {
      const earlier = createMockGraph();
      getState().setGraph(earlier);

      getState().awaitDiscovery('wv-discover-2');

      expect(getState().graph).toBe(earlier);
    });

    it('is not waited on once a new run is configured, nor once Forge starts again', () => {
      getState().awaitDiscovery('wv-discover-1');
      getState().setConfig(createMockConfig());
      expect(getState().discoveryId).toBeNull();

      getState().awaitDiscovery('wv-discover-2');
      getState().failDiscovery('wv-discover-2', 'INVALID_SESSION_ID');
      getState().forgeAgain();
      expect(getState().discoveryId).toBeNull();
      expect(getState().discoveryError).toBeNull();
    });

    it('replaces a Clone directly waited on, and is replaced by one: only the last asked is waited on', () => {
      getState().awaitDirectRun('wv-discover-1');
      getState().awaitDiscovery('wv-discover-2');
      expect(getState().directDiscoveryId).toBeNull();
      expect(getState().discoveryId).toBe('wv-discover-2');

      getState().failDiscovery('wv-discover-2', 'INVALID_SESSION_ID');
      getState().awaitDirectRun('wv-discover-3');
      expect(getState().discoveryId).toBeNull();
      expect(getState().discoveryError).toBeNull();
      expect(getState().directDiscoveryId).toBe('wv-discover-3');

      getState().failDirectDiscovery('wv-discover-3', 'INVALID_SESSION_ID');
      getState().awaitDiscovery('wv-discover-4');
      expect(getState().directDiscoveryError).toBeNull();
    });
  });

  describe('a Clone directly', () => {
    it('waits on the discovery about to start, with the graph an earlier one left gone', () => {
      getState().setGraph(createMockGraph());
      getState().updateNodeStatus('Opportunity', 'done');

      getState().awaitDirectRun('wv-discover-1');

      expect(getState().directDiscoveryId).toBe('wv-discover-1');
      expect(getState().graph).toBeNull();
      expect(getState().statusesBeyondGraph).toEqual({});
    });

    it('takes the answer to its own discovery, once, while the flow is on the discovery', () => {
      getState().setPhase('discovery');
      getState().awaitDirectRun('wv-discover-1');

      expect(getState().takeDirectDiscovery('wv-discover-other')).toBe(false);
      expect(getState().takeDirectDiscovery(undefined)).toBe(false);
      expect(getState().directDiscoveryId).toBe('wv-discover-1');

      expect(getState().takeDirectDiscovery('wv-discover-1')).toBe(true);
      expect(getState().takeDirectDiscovery('wv-discover-1')).toBe(false);
      expect(getState().directDiscoveryId).toBeNull();
    });

    it('waits on the read of the classification after its discovery, the graph kept', () => {
      getState().setPhase('discovery');
      getState().awaitDirectRun('wv-discover-1');
      expect(getState().takeDirectDiscovery('wv-discover-1')).toBe(true);
      const graph = createMockGraph();
      getState().setGraph(graph);

      getState().awaitDirectClassification('wv-classification-1');

      expect(getState().directDiscoveryId).toBe('wv-classification-1');
      expect(getState().graph).toBe(graph);
      expect(getState().takeDirectDiscovery('wv-discover-1')).toBe(false);
      expect(getState().takeDirectDiscovery('wv-classification-1')).toBe(true);
    });

    it('starts nothing on an answer that comes once the flow has left the discovery', () => {
      getState().awaitDirectRun('wv-discover-1');
      getState().setPhase('execution');

      expect(getState().takeDirectDiscovery('wv-discover-1')).toBe(false);
      expect(getState().directDiscoveryId).toBeNull();
    });

    it('keeps the error of its discovery for the screen, and no other', () => {
      getState().awaitDirectRun('wv-discover-1');

      getState().failDirectDiscovery('wv-discover-other', 'Not this one');
      expect(getState().directDiscoveryError).toBeNull();
      expect(getState().directDiscoveryId).toBe('wv-discover-1');

      getState().failDirectDiscovery('wv-discover-1', 'INVALID_SESSION_ID');
      expect(getState().directDiscoveryError).toBe('INVALID_SESSION_ID');
      expect(getState().directDiscoveryId).toBeNull();
    });

    it('is dropped, with the error its discovery ended on, by the way back or a retry', () => {
      getState().awaitDirectRun('wv-discover-1');
      expect(getState().settleDirectRun()).toBe(true);
      expect(getState().settleDirectRun()).toBe(false);

      getState().awaitDirectRun('wv-discover-2');
      getState().failDirectDiscovery('wv-discover-2', 'INVALID_SESSION_ID');
      expect(getState().settleDirectRun()).toBe(false);
      expect(getState().directDiscoveryError).toBeNull();
    });

    it('is not waited on once a plain discovery is configured, nor once Forge starts again', () => {
      getState().awaitDirectRun('wv-discover-1');
      getState().setConfig(createMockConfig());
      expect(getState().directDiscoveryId).toBeNull();

      getState().awaitDirectRun('wv-discover-2');
      getState().failDirectDiscovery('wv-discover-2', 'INVALID_SESSION_ID');
      getState().forgeAgain();
      expect(getState().directDiscoveryId).toBeNull();
      expect(getState().directDiscoveryError).toBeNull();
    });

    it('says its review was skipped for the run it started, and not for the next one', () => {
      getState().setExecutionRequestId('wv-run-direct');
      getState().markReviewSkipped();
      expect(getState().reviewSkipped).toBe(true);

      getState().setExecutionRequestId('wv-run-reviewed');
      expect(getState().reviewSkipped).toBe(false);

      getState().markReviewSkipped();
      getState().forgeAgain();
      expect(getState().reviewSkipped).toBe(false);
    });
  });
});

describe('how far a run has gone', () => {
  it('counts the objects skipped or failed as settled, as the bar does', () => {
    const nodes = [
      createMockNode({ objectApiName: 'Account', status: 'done' }),
      createMockNode({ objectApiName: 'Contact', status: 'skipped' }),
      createMockNode({ objectApiName: 'Case', status: 'error' }),
      createMockNode({ objectApiName: 'Opportunity', status: 'running' }),
    ];
    expect(settledPercent(nodes)).toBe(75);
  });

  it('has gone nowhere on a graph with no object', () => {
    expect(settledPercent([])).toBe(0);
  });

  it('leaves out an object a cancel stopped while it was written: the run never went through it', () => {
    const nodes = [
      createMockNode({ objectApiName: 'Account', status: 'done' }),
      createMockNode({ objectApiName: 'Contact', status: 'stopped' }),
    ];
    expect(settledPercent(nodes)).toBe(50);
  });
});

describe('counts the run discovers', () => {
  it('fills in what a template graph could not know', () => {
    // A graph built from a template starts every count at zero, and nothing
    // ever filled them in: the cards said "0 records, 0 fields" about objects
    // being cloned at that moment.
    const store = useForgeStore.getState();
    store.setGraph({
      nodes: [{ objectApiName: 'Account', recordCount: 0, fieldCount: 0, createableFieldCount: 0 }],
      edges: [],
    } as never);

    useForgeStore.getState().updateNodeCounts('Account', {
      recordCount: 120,
      fieldCount: 35,
      createableFieldCount: 20,
    });

    const node = useForgeStore.getState().graph?.nodes[0];
    expect(node).toMatchObject({ recordCount: 120, fieldCount: 35, createableFieldCount: 20 });
  });

  it('leaves a node alone when the event carries no count', () => {
    const store = useForgeStore.getState();
    store.setGraph({
      nodes: [{ objectApiName: 'Account', recordCount: 7, fieldCount: 3, createableFieldCount: 2 }],
      edges: [],
    } as never);

    useForgeStore.getState().updateNodeCounts('Account', {});

    expect(useForgeStore.getState().graph?.nodes[0]).toMatchObject({
      recordCount: 7,
      fieldCount: 3,
    });
  });
});

describe('the plan of the run under review, taken by the store', () => {
  /*
   * The input step asks for the plan as it moves the page to Review, and the
   * Review screen comes in a chunk of its own: the plan used to be taken by
   * that screen, and one answered before its chunk had loaded was lost.
   */
  beforeEach(() => {
    getState().reset();
  });

  function post(type: string, payload: Record<string, unknown>, origin = ''): void {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin,
        data: {
          id: `host-${type}`,
          type,
          timestamp: Date.now(),
          correlationId: 'wv-plan-1',
          payload,
        },
      }),
    );
  }

  it('takes the answer of the last plan asked for alone, and none when none was', () => {
    // Every panel hears every answer: one of an earlier graph, of another org
    // or mode, brought its personal fields to the graph under review.
    const answer = {
      plan: createMockPlan(),
      graph: createMockGraph([
        createMockNode({ objectApiName: 'Contact', piiFields: ['LastName'] }),
      ]),
    };
    getState().setGraph(
      createMockGraph([createMockNode({ objectApiName: 'Contact', fieldCount: 0 })]),
    );
    getState().setPhase('review');

    post('forge:plan:response', answer);
    getState().awaitPersonalFields();
    getState().awaitPlan('wv-plan-2', false);
    post('forge:plan:response', answer);
    post('forge:plan:error', { message: 'Describe failed on Contact' });

    expect(getState()).toMatchObject({
      plan: null,
      planError: null,
      personalFieldsRead: { reading: true },
      graph: { nodes: [{ piiFields: [] }] },
    });

    getState().awaitPlan('wv-plan-1', false);
    post('forge:plan:response', answer);
    expect(getState().graph?.nodes[0].piiFields).toEqual(['LastName']);
  });

  it('takes the plan while the run is under review, whatever screen is drawn', () => {
    getState().setPhase('review');
    getState().awaitPlan('wv-plan-1', false);
    post('forge:plan:error', { message: 'Describe failed on Account' });
    expect(getState().planError).toBe('Describe failed on Account');

    const plan = createMockPlan();
    post('forge:plan:response', { plan });

    expect(getState().plan).toEqual(plan);
    expect(getState().planError).toBeNull();
  });

  it('says in the words of the page that an org kept the plan from being made', () => {
    getState().setPhase('review');
    getState().awaitPlan('wv-plan-1', false);
    post('forge:plan:error', CERTIFICATE_REFUSED);
    expect(getState().planError).toBe(CERTIFICATE_REFUSED_SAID);

    getState().awaitPlan('wv-plan-1', false);
    post('forge:plan:error', SESSION_ENDED);
    expect(getState().planError).toBe(SESSION_ENDED_SAID);
  });

  it('takes the personal fields a starter template’s graph comes back with', () => {
    getState().setGraph(
      createMockGraph([createMockNode({ objectApiName: 'Contact', fieldCount: 0 })]),
    );
    getState().setPhase('review');
    getState().awaitPlan('wv-plan-1', false);

    post('forge:plan:response', {
      plan: createMockPlan(),
      graph: createMockGraph([
        createMockNode({ objectApiName: 'Contact', piiFields: ['LastName'] }),
      ]),
    });

    expect(getState().graph?.nodes[0].piiFields).toEqual(['LastName']);
  });

  it('takes the personal fields it waited for after Back, from the discovery screen', () => {
    // Left before the plan answered, Review came back to a graph that named none, for good.
    getState().setGraph(
      createMockGraph([createMockNode({ objectApiName: 'Contact', fieldCount: 0 })]),
    );
    getState().awaitPersonalFields();
    getState().awaitPlan('wv-plan-1', false);
    getState().setPhase('discovery');

    post('forge:plan:response', {
      plan: createMockPlan(),
      graph: createMockGraph([
        createMockNode({ objectApiName: 'Contact', piiFields: ['LastName'] }),
      ]),
    });

    expect(getState().graph?.nodes[0].piiFields).toEqual(['LastName']);
    expect(getState().personalFieldsRead).toEqual({ reading: false, notRead: [] });
  });

  it('waits for no personal field of a graph a discovery named them on', () => {
    getState().setGraph(createMockGraph([createMockNode({ objectApiName: 'Contact' })]));
    getState().awaitPersonalFields();
    getState().setGraph(createMockGraph([createMockNode({ objectApiName: 'Account' })]));
    getState().setPhase('review');
    getState().awaitPlan('wv-plan-1', false);

    expect(getState().personalFieldsRead).toBeNull();
    post('forge:plan:response', { plan: createMockPlan(), personalFieldsNotRead: ['Account'] });
    expect(getState().personalFieldsRead).toBeNull();
  });

  it('takes no plan while no run is under review, nor one from outside the webview host', () => {
    post('forge:plan:response', { plan: createMockPlan() });
    post('forge:plan:error', { message: 'Describe failed on Account' });
    expect(getState().plan).toBeNull();
    expect(getState().planError).toBeNull();

    getState().setPhase('review');
    getState().awaitPlan('wv-plan-1', false);
    post('forge:plan:response', { plan: createMockPlan() }, 'https://example.com');
    expect(getState().plan).toBeNull();
  });

  it('forgets why the last plan failed when a new run starts', () => {
    getState().setPhase('review');
    getState().awaitPlan('wv-plan-1', false);
    post('forge:plan:error', { message: 'Describe failed on Account' });
    expect(getState().planError).toBe('Describe failed on Account');
    getState().setConfig(createMockConfig());
    expect(getState().planError).toBeNull();
  });
});
