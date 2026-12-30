import { describe, it, expect, beforeEach } from 'vitest';
import { useAutopilotStore, type AutopilotRunEnd } from './useAutopilotStore';
import type { AutopilotGraph, AutopilotNode } from '@sandforge/shared';

function createMockNode(overrides: Partial<AutopilotNode> = {}): AutopilotNode {
  return {
    objectApiName: 'Account',
    recordCount: 100,
    estimatedApiCalls: 10,
    piiFields: [],
    anonymizationRules: [],
    status: 'pending',
    progress: 0,
    insertOrder: 0,
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    elapsedMs: 0,
    apiCallsUsed: 0,
    ...overrides,
  };
}

function createMockGraph(nodes: AutopilotNode[] = []): AutopilotGraph {
  return {
    nodes:
      nodes.length > 0
        ? nodes
        : [
            createMockNode({ objectApiName: 'Account' }),
            createMockNode({ objectApiName: 'Contact', insertOrder: 1, level: 1 }),
            createMockNode({ objectApiName: 'Opportunity', insertOrder: 2, level: 1 }),
          ],
    edges: [],
    cycles: [],
    stats: {
      totalObjects: nodes.length > 0 ? nodes.length : 3,
      totalRelationships: 0,
      cycleCount: 0,
      maxDepth: 1,
      totalRecords: 300,
      totalEstimatedApiCalls: 30,
    },
  };
}

function getState(): ReturnType<typeof useAutopilotStore.getState> {
  return useAutopilotStore.getState();
}

describe('useAutopilotStore', () => {
  beforeEach(() => {
    getState().reset();
  });

  it('should have correct initial defaults', () => {
    const state = getState();
    expect(state.step).toBe('connect');
    expect(state.sourceOrgId).toBeNull();
    expect(state.targetOrgId).toBeNull();
    expect(state.selectedObjects).toEqual([]);
    expect(state.complianceFramework).toBe('none');
    // Emails and phone numbers are neutralized unless the review unticks it.
    expect(state.neutralizeContactPoints).toBe(true);
    expect(state.graph).toBeNull();
    expect(state.plan).toBeNull();
    expect(state.executionStatus).toBe('idle');
    expect(state.selectedNodeName).toBeNull();
    expect(state.liveStats).toEqual({
      recordsProcessed: 0,
      recordsTotal: 0,
      apiCallsUsed: 0,
      apiCallsEstimated: 0,
      elapsedMs: 0,
      currentWave: 0,
      totalWaves: 0,
    });
    expect(state.errors).toEqual([]);
  });

  it('should change step via setStep', () => {
    getState().setStep('objects');
    expect(getState().step).toBe('objects');

    getState().setStep('executing');
    expect(getState().step).toBe('executing');
  });

  it('should update source and target org IDs', () => {
    getState().setSourceOrg('org-source-001');
    expect(getState().sourceOrgId).toBe('org-source-001');

    getState().setTargetOrg('org-target-002');
    expect(getState().targetOrgId).toBe('org-target-002');

    getState().setSourceOrg(null);
    expect(getState().sourceOrgId).toBeNull();

    getState().setTargetOrg(null);
    expect(getState().targetOrgId).toBeNull();
  });

  it('should toggle objects in selection', () => {
    getState().toggleObject('Account');
    expect(getState().selectedObjects).toEqual(['Account']);

    getState().toggleObject('Contact');
    expect(getState().selectedObjects).toEqual(['Account', 'Contact']);

    getState().toggleObject('Account');
    expect(getState().selectedObjects).toEqual(['Contact']);

    getState().toggleObject('Contact');
    expect(getState().selectedObjects).toEqual([]);
  });

  it('should store graph via setGraph', () => {
    const graph = createMockGraph();
    getState().setGraph(graph);
    expect(getState().graph).toEqual(graph);
    expect(getState().graph?.nodes).toHaveLength(3);

    getState().setGraph(null);
    expect(getState().graph).toBeNull();
  });

  it('should update correct node status in graph', () => {
    const graph = createMockGraph();
    getState().setGraph(graph);

    getState().updateNodeStatus('Contact', 'extracting', 25);

    const updatedGraph = getState().graph;
    const contactNode = updatedGraph?.nodes.find((n) => n.objectApiName === 'Contact');
    const accountNode = updatedGraph?.nodes.find((n) => n.objectApiName === 'Account');

    expect(contactNode?.status).toBe('extracting');
    expect(contactNode?.progress).toBe(25);
    expect(accountNode?.status).toBe('pending');
    expect(accountNode?.progress).toBe(0);
  });

  it('should update node status without progress when not provided', () => {
    const graph = createMockGraph();
    getState().setGraph(graph);

    getState().updateNodeStatus('Account', 'completed');

    const accountNode = getState().graph?.nodes.find((n) => n.objectApiName === 'Account');
    expect(accountNode?.status).toBe('completed');
    expect(accountNode?.progress).toBe(0);
  });

  it('should update node progress and recordsProcessed', () => {
    const graph = createMockGraph();
    getState().setGraph(graph);

    getState().updateNodeProgress('Opportunity', 60, 42);

    const oppNode = getState().graph?.nodes.find((n) => n.objectApiName === 'Opportunity');
    expect(oppNode?.progress).toBe(60);
    expect(oppNode?.successCount).toBe(42);
  });

  it('should merge partial live stats updates', () => {
    getState().updateLiveStats({ recordsProcessed: 50, recordsTotal: 200 });
    expect(getState().liveStats.recordsProcessed).toBe(50);
    expect(getState().liveStats.recordsTotal).toBe(200);
    expect(getState().liveStats.apiCallsUsed).toBe(0);

    getState().updateLiveStats({ apiCallsUsed: 10, currentWave: 2 });
    expect(getState().liveStats.recordsProcessed).toBe(50);
    expect(getState().liveStats.apiCallsUsed).toBe(10);
    expect(getState().liveStats.currentWave).toBe(2);
  });

  it('should reset all state to initial values', () => {
    getState().setStep('executing');
    getState().setSourceOrg('org-001');
    getState().setTargetOrg('org-002');
    getState().setSelectedObjects(['Account', 'Contact']);
    getState().setComplianceFramework('gdpr');
    getState().setGraph(createMockGraph());
    getState().setExecutionStatus('executing');
    getState().addError('something went wrong');
    getState().updateLiveStats({ recordsProcessed: 100 });
    getState().setNeutralizeContactPoints(false);

    getState().reset();

    const state = getState();
    expect(state.step).toBe('connect');
    expect(state.sourceOrgId).toBeNull();
    expect(state.targetOrgId).toBeNull();
    expect(state.selectedObjects).toEqual([]);
    expect(state.complianceFramework).toBe('none');
    // Emails and phone numbers are neutralized unless the review unticks it.
    expect(state.neutralizeContactPoints).toBe(true);
    expect(state.graph).toBeNull();
    expect(state.plan).toBeNull();
    expect(state.executionStatus).toBe('idle');
    expect(state.selectedNodeName).toBeNull();
    expect(state.liveStats.recordsProcessed).toBe(0);
    expect(state.errors).toEqual([]);
  });

  it('should return the selected node via selectedNode()', () => {
    const graph = createMockGraph();
    getState().setGraph(graph);
    getState().selectNode('Contact');

    const node = getState().selectedNode();
    expect(node).toBeDefined();
    expect(node?.objectApiName).toBe('Contact');
  });

  it('should return undefined from selectedNode() when no node selected', () => {
    getState().setGraph(createMockGraph());
    expect(getState().selectedNode()).toBeUndefined();
  });

  it('should return undefined from selectedNode() when graph is null', () => {
    getState().selectNode('Account');
    expect(getState().selectedNode()).toBeUndefined();
  });

  it('should count completed nodes', () => {
    const graph = createMockGraph([
      createMockNode({ objectApiName: 'Account', status: 'completed' }),
      createMockNode({ objectApiName: 'Contact', status: 'completed' }),
      createMockNode({ objectApiName: 'Opportunity', status: 'extracting' }),
      createMockNode({ objectApiName: 'Case', status: 'failed' }),
    ]);
    getState().setGraph(graph);

    expect(getState().completedCount()).toBe(2);
  });

  it('should count failed nodes', () => {
    const graph = createMockGraph([
      createMockNode({ objectApiName: 'Account', status: 'completed' }),
      createMockNode({ objectApiName: 'Contact', status: 'failed' }),
      createMockNode({ objectApiName: 'Opportunity', status: 'failed' }),
    ]);
    getState().setGraph(graph);

    expect(getState().failedCount()).toBe(2);
  });

  it('should return 0 for completedCount/failedCount when graph is null', () => {
    expect(getState().completedCount()).toBe(0);
    expect(getState().failedCount()).toBe(0);
  });

  it('should compute correct overall progress percentage', () => {
    const graph = createMockGraph([
      createMockNode({ objectApiName: 'Account', progress: 100 }),
      createMockNode({ objectApiName: 'Contact', progress: 50 }),
      createMockNode({ objectApiName: 'Opportunity', progress: 0 }),
    ]);
    getState().setGraph(graph);

    expect(getState().overallProgress()).toBe(50);
  });

  it('should return 0 for overallProgress when graph is null', () => {
    expect(getState().overallProgress()).toBe(0);
  });

  it('should return 0 for overallProgress when graph has no nodes', () => {
    getState().setGraph(createMockGraph([]));
    expect(getState().overallProgress()).toBe(0);
  });

  it('should accumulate errors via addError', () => {
    getState().addError('Error 1');
    getState().addError('Error 2');
    expect(getState().errors).toEqual(['Error 1', 'Error 2']);
  });

  it('should not modify graph when updateNodeStatus is called with null graph', () => {
    getState().updateNodeStatus('Account', 'completed');
    expect(getState().graph).toBeNull();
  });

  it('should not modify graph when updateNodeProgress is called with null graph', () => {
    getState().updateNodeProgress('Account', 50, 25);
    expect(getState().graph).toBeNull();
  });

  it('keeps what a node came to: its refusals by code, its linked records, its statuses, what it left to the platform', () => {
    getState().setGraph(createMockGraph());
    const refusal = {
      statusCode: 'REQUIRED_FIELD_MISSING',
      fields: ['Entity__c'],
      count: 2,
      message: "Des champs obligatoires n'ont pas été remplis : [Entity__c]",
    };

    const currency = {
      objectApiName: 'Contact',
      from: 'GBP',
      to: 'USD',
      chosenBy: 'corporate' as const,
      rows: 1,
      fields: [],
    };
    const prices = {
      from: 'GBP',
      to: 'USD',
      how: 'replaced' as const,
      forLines: false,
      prices: 2,
    };
    const picklist = {
      objectApiName: 'Contact',
      field: 'LeadSource',
      reason: 'not-in-target' as const,
      values: ['Fair'],
      rows: 1,
    };
    getState().updateNodeOutcome('Contact', {
      failureCount: 2,
      linkedCount: 1,
      refusals: [refusal],
      statusesApplied: 3,
      statusRefusals: [],
      leftToThePlatform: 4,
      emailRelationsUntied: 2,
      emailRelationsWithoutAddress: 1,
      namingUsers: 3,
      currenciesReplaced: [currency],
      pricesSettled: [prices],
      listPricesLeftOut: 1,
      pricesAtStandard: 2,
      picklistValuesChanged: [picklist],
    });

    expect(getState().graph?.nodes.find((n) => n.objectApiName === 'Contact')).toMatchObject({
      failureCount: 2,
      linkedCount: 1,
      refusals: [refusal],
      statusesApplied: 3,
      statusRefusals: [],
      leftToThePlatform: 4,
      emailRelationsUntied: 2,
      emailRelationsWithoutAddress: 1,
      namingUsers: 3,
      currenciesReplaced: [currency],
      pricesSettled: [prices],
      listPricesLeftOut: 1,
      pricesAtStandard: 2,
      picklistValuesChanged: [picklist],
    });
    expect(getState().graph?.nodes.find((n) => n.objectApiName === 'Account')?.refusals).toBe(
      undefined,
    );
  });

  it('leaves alone what a node outcome message did not carry', () => {
    getState().setGraph(createMockGraph());
    getState().updateNodeOutcome('Account', { failureCount: 4, linkedCount: 2 });

    // A later message carrying only the failures keeps the linked count. The
    // page hands every field on, so the ones a message lacks come undefined.
    getState().updateNodeOutcome('Account', { failureCount: 5, linkedCount: undefined });

    expect(getState().graph?.nodes.find((n) => n.objectApiName === 'Account')).toMatchObject({
      failureCount: 5,
      linkedCount: 2,
    });
  });

  it('keeps when a node settled from the first message that settled it, not the run’s reconciliation', () => {
    // The host settles each node as it ends, then every node once more when
    // the run is over: the second message is not when the node finished.
    getState().recordNodeFinish('Account', 'completed', 1_000);
    getState().recordNodeFinish('Account', 'completed', 9_000);
    getState().recordNodeFinish('Contact', 'failed', 2_000);

    expect(getState().nodeFinishes).toEqual({
      Account: { status: 'completed', at: 1_000 },
      Contact: { status: 'failed', at: 2_000 },
    });
  });

  it('takes the time of a message that settles a node otherwise', () => {
    getState().recordNodeFinish('Account', 'completed', 1_000);
    getState().recordNodeFinish('Account', 'skipped', 5_000);

    expect(getState().nodeFinishes.Account).toEqual({ status: 'skipped', at: 5_000 });
  });

  it('keeps no time a message did not carry', () => {
    getState().recordNodeFinish('Account', 'completed', Number.NaN);
    getState().recordNodeFinish('Account', 'completed', undefined as unknown as number);

    expect(getState().nodeFinishes).toEqual({});
  });

  it('forgets the last run’s settle times as a new run starts, and on reset', () => {
    getState().recordNodeFinish('Account', 'completed', 1_000);
    getState().beginRun();
    expect(getState().nodeFinishes).toEqual({});

    getState().recordNodeFinish('Account', 'completed', 1_000);
    getState().reset();
    expect(getState().nodeFinishes).toEqual({});
  });

  it('starts a run on the plan alone: neither the words, the result nor the counts of the one before', () => {
    const planned = createMockGraph();
    getState().setGraph(planned);
    getState().addError('The target refused the run.');
    getState().updateNodeStatus('Account', 'failed');
    getState().updateNodeOutcome('Account', { failureCount: 4, linkedCount: 2 });
    getState().setRunEnd({ status: 'failed' } as unknown as AutopilotRunEnd);
    getState().setRunOutcome({ status: 'failed' } as unknown as Parameters<
      ReturnType<typeof getState>['setRunOutcome']
    >[0]);

    getState().beginRun();

    const state = getState();
    expect(state.errors).toEqual([]);
    expect(state.runEnd).toBeNull();
    expect(state.runOutcome).toBeNull();
    expect(state.graph).toEqual(planned);
  });

  it('says nothing of a run refused once another plan is there', () => {
    getState().addError('The target refused the run.');
    getState().setPlan(null);
    expect(getState().errors).toEqual([]);
  });

  it('keeps the review’s checkpoint first off until ticked, and the run that ended until reset', () => {
    expect(getState().checkpointFirst).toBe(false);
    expect(getState().runEnd).toBeNull();

    getState().setCheckpointFirst(true);
    const ended = {
      orgId: 'org-1',
      startedAt: '2026-11-01T10:00:00.000Z',
      endedAt: '2026-11-01T10:05:00.000Z',
      objects: ['Account'],
    };
    getState().setRunEnd(ended);

    expect(getState().checkpointFirst).toBe(true);
    expect(getState().runEnd).toEqual(ended);
    getState().reset();
    expect(getState().checkpointFirst).toBe(false);
    expect(getState().runEnd).toBeNull();
  });

  it('keeps what the plan comes to against the target until another plan or a reset says otherwise', () => {
    const gate = {
      records: 180,
      estimateMB: 64.5,
      remainingMB: 22,
      maxMB: 200,
      verdict: 'exceeds' as const,
    };
    getState().setWriteGate(gate);
    expect(getState().writeGate).toBe(gate);

    getState().reset();
    expect(getState().writeGate).toBeNull();
  });

  it('carries on the node the records held back since the fit', () => {
    getState().setGraph({
      nodes: [
        {
          objectApiName: 'Contact',
          recordCount: 40,
          estimatedApiCalls: 1,
          piiFields: [],
          anonymizationRules: [],
          status: 'completed',
          progress: 100,
          insertOrder: 0,
          level: 0,
          successCount: 38,
          failureCount: 0,
          errors: [],
          elapsedMs: 0,
          apiCallsUsed: 0,
        },
      ],
      edges: [],
      cycles: [],
      stats: {
        totalObjects: 1,
        totalRelationships: 0,
        cycleCount: 0,
        maxDepth: 0,
        totalRecords: 40,
        totalEstimatedApiCalls: 1,
      },
    });

    getState().updateNodeOutcome('Contact', { cutSinceFit: 2 });
    getState().updateNodeOutcome('Contact', { cutSinceFit: undefined, failureCount: 0 });

    expect(getState().graph?.nodes[0]?.cutSinceFit).toBe(2);
  });
});
