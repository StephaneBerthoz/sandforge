import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type {
  AutopilotFitReport,
  AutopilotGraph,
  AutopilotObjectListing,
  AutopilotPlanWriteGate,
  ComplianceReport,
  ExecutionPlan,
} from '@sandforge/shared';
import i18n from '../../i18n';
import en from '../../i18n/locales/en.json';
import fr from '../../i18n/locales/fr.json';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { AutopilotPage } from './AutopilotPage';
import { useAutopilotStore } from '../../stores/useAutopilotStore';

/**
 * End-to-end bridge flow test: real store, real message bus and real
 * useBridgeMutation/useBridgeQuery hooks — only the VSCode API transport is
 * mocked. Drives list-objects → count-objects → scan-schema → generate-plan
 * → execute → node-progress → completed → compliance-report plus error paths.
 */

/** Captured envelopes posted to the extension host. */
const mockPostMessage = vi.fn();

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
}));

/** Avoid reactflow in jsdom — graph rendering is covered by its own tests. */
vi.mock('./AutopilotGraph', () => ({
  AutopilotGraph: () => <div data-testid="autopilot-graph-mock" />,
}));

vi.mock('../../stores/useOrgStore', () => ({
  useOrgStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      orgs: [
        {
          id: 'org-1',
          alias: 'DevSandbox',
          username: 'dev@test.com',
          instanceUrl: 'https://dev.salesforce.com',
          status: 'connected',
          orgType: 'sandbox',
          safetyTier: 'safe',
          tags: [],
        },
        {
          id: 'org-2',
          alias: 'QASandbox',
          username: 'qa@test.com',
          instanceUrl: 'https://qa.salesforce.com',
          status: 'connected',
          orgType: 'sandbox',
          safetyTier: 'caution',
          tags: [],
        },
      ],
      selectedOrgId: 'org-1',
    }),
}));

vi.mock('../../stores/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ navigate: vi.fn(), currentRoute: 'autopilot' }),
}));

/** Envelope shape posted by useSendMessage. */
interface PostedEnvelope {
  protocolVersion: string;
  correlationId?: string;
  payload: { id: string; type: string; payload?: Record<string, unknown> };
}

/** Return the inner message of the last posted request of the given type. */
/** A node of the graph, as the store holds it. */
function nodeOf(name: string): { progress: number } | undefined {
  return useAutopilotStore
    .getState()
    .graph?.nodes.find((node) => String(node.objectApiName) === name);
}

function lastRequestOfType(type: string): PostedEnvelope['payload'] {
  const envelopes = mockPostMessage.mock.calls.map((c) => c[0] as PostedEnvelope);
  const match = envelopes.filter((e) => e.payload.type === type).pop();
  if (!match) throw new Error(`No posted request of type ${type}`);
  return match.payload;
}

/**
 * Simulate an extension-host message arriving in the webview, stamped as the
 * host stamps it (`buildResponse`): now, unless the test gives the time.
 */
function dispatchBridgeMessage(
  type: string,
  payload: unknown,
  correlationId?: string,
  timestamp: number = Date.now(),
): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `ext-${Date.now()}-${Math.random()}`,
          type,
          timestamp,
          ...(correlationId ? { correlationId } : {}),
          payload,
        },
      }),
    );
  });
}

/** Reply to the last request of `requestType` with a correlated response. */
function respondTo(requestType: string, responseType: string, payload: unknown): void {
  dispatchBridgeMessage(responseType, payload, lastRequestOfType(requestType).id);
}

/** Fixture graph used by scan/plan responses. */
const GRAPH: AutopilotGraph = {
  nodes: [
    {
      objectApiName: 'Account',
      recordCount: 100,
      estimatedApiCalls: 1,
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
    },
    {
      objectApiName: 'Contact',
      recordCount: 80,
      estimatedApiCalls: 1,
      piiFields: [],
      anonymizationRules: [],
      status: 'pending',
      progress: 0,
      insertOrder: 1,
      level: 1,
      successCount: 0,
      failureCount: 0,
      errors: [],
      elapsedMs: 0,
      apiCallsUsed: 0,
    },
  ],
  edges: [],
  cycles: [],
  stats: {
    totalObjects: 2,
    totalRelationships: 0,
    cycleCount: 0,
    maxDepth: 1,
    totalRecords: 180,
    totalEstimatedApiCalls: 2,
  },
};

/** Fixture listing used by objects-listed responses. */
const LISTING: AutopilotObjectListing[] = [
  { apiName: 'Account', label: 'Account', custom: false },
  { apiName: 'Contact', label: 'Contact', custom: false },
];

/** Fixture plan used by plan-ready responses. */
const PLAN: ExecutionPlan = {
  waves: [
    { order: 0, objects: ['Account'], dependsOn: [] },
    { order: 1, objects: ['Contact'], dependsOn: [0] },
  ],
  totalRecords: 180,
  estimatedDurationSec: 120,
  estimatedApiCalls: 4,
  complianceFramework: 'gdpr',
  anonymizationSummary: {
    totalPiiFields: 2,
    totalFieldsToAnonymize: 2,
    methodBreakdown: { hash: 2 } as ExecutionPlan['anonymizationSummary']['methodBreakdown'],
    objectsWithPii: ['Contact'],
  },
  cycleResolutions: [],
};

/** Fixture compliance report. */
const REPORT: ComplianceReport = {
  id: 'report-1',
  framework: 'gdpr',
  generatedAt: '2026-08-06T00:00:00.000Z',
  sourceOrgId: 'org-1',
  targetOrgId: 'org-2',
  totalFieldsScanned: 120,
  piiFieldsDetected: 2,
  piiFieldsAnonymized: 2,
  entries: [
    {
      objectApiName: 'Contact',
      fieldApiName: 'Email',
      piiCategory: 'PII',
      anonymizationMethod: 'hash',
      recordsAnonymized: 80,
      ruleApplied: 'gdpr-email',
      userOverridden: false,
    },
  ],
  objectSummaries: [],
  overallStatus: 'pass',
  checksumSha256: 'abc123',
};

describe('Autopilot bridge flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAutopilotStore.getState().reset();
  });

  /** Drive the wizard from connect to the review step via real bridge round-trips. */
  const driveToReview = (): void => {
    fireEvent.click(screen.getByTestId('source-org-org-1'));
    fireEvent.click(screen.getByTestId('target-org-org-2'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    respondTo('autopilot:list-objects', 'autopilot:objects-listed', { objects: LISTING });
    fireEvent.click(screen.getByTestId('object-Account'));
    fireEvent.click(screen.getByTestId('object-Contact'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    respondTo('autopilot:scan-schema', 'autopilot:schema-result', { graph: GRAPH });
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    respondTo('autopilot:generate-plan', 'autopilot:plan-ready', { plan: PLAN, graph: GRAPH });
  };

  it('says the records the run reads and does not write, beside those left to write, until a plan has none', async () => {
    render(<AutopilotPage />);
    driveToReview();
    const planned = (rest: Record<string, unknown>) => {
      fireEvent.click(screen.getByTestId('framework-gdpr'));
      respondTo('autopilot:generate-plan', 'autopilot:plan-ready', { graph: GRAPH, ...rest });
    };

    planned({
      plan: { ...PLAN, totalRecords: 175 },
      emailRelationsWithoutAddress: 4,
      emailRelationsUntied: 1,
      leftToThePlatform: [{ objectApiName: 'FeedItem', rows: 7 }],
    });

    expect((await screen.findByTestId('step4-email-relations-left-out')).textContent).toContain(
      ': 4.',
    );
    expect(screen.getByTestId('step4-email-relations-untied').textContent).toContain(': 1.');
    expect(screen.getByTestId('step4-left-to-the-platform').textContent).toContain('FeedItem (7)');
    expect(screen.getByTestId('stat-records').textContent).toContain('175');

    act(() => {
      useAutopilotStore.getState().setComplianceFramework('none');
    });
    planned({ plan: PLAN });
    expect(screen.queryByTestId('step4-email-relations-left-out')).toBeNull();
    expect(screen.queryByTestId('step4-email-relations-untied')).toBeNull();
    expect(screen.queryByTestId('step4-left-to-the-platform')).toBeNull();
    expect(screen.getByTestId('stat-records').textContent).toContain('180');
  });

  it('should run the full list → count → scan → plan → execute → progress → completed → report flow', () => {
    render(<AutopilotPage />);

    // ── Step 1: connect + list-objects ─────────────────────────────────
    fireEvent.click(screen.getByTestId('source-org-org-1'));
    fireEvent.click(screen.getByTestId('target-org-org-2'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));

    const listRequest = lastRequestOfType('autopilot:list-objects');
    expect(listRequest.payload).toEqual({
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      includeStandardObjects: true,
    });
    expect(() => lastRequestOfType('autopilot:scan-schema')).toThrow();

    dispatchBridgeMessage('autopilot:objects-listed', { objects: LISTING }, listRequest.id);
    expect(useAutopilotStore.getState().step).toBe('objects');
    expect(screen.getByTestId('object-Account')).toBeDefined();
    expect(screen.getByTestId('object-Contact')).toBeDefined();

    // ── Step 2: pick two, counted as picked, then the scan of the pick ─
    fireEvent.click(screen.getByTestId('object-Account'));
    const countRequest = lastRequestOfType('autopilot:count-objects');
    expect(countRequest.payload).toEqual({ sourceOrgId: 'org-1', objectApiNames: ['Account'] });
    dispatchBridgeMessage(
      'autopilot:objects-counted',
      { counts: { Account: 100 } },
      countRequest.id,
    );
    expect(screen.getByTestId('object-Account').textContent).toContain('100');
    fireEvent.click(screen.getByTestId('object-Contact'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));

    const scanRequest = lastRequestOfType('autopilot:scan-schema');
    expect(scanRequest.payload).toEqual({
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      selectedObjects: ['Account', 'Contact'],
      includeStandardObjects: true,
    });
    dispatchBridgeMessage('autopilot:schema-result', { graph: GRAPH }, scanRequest.id);

    // ── The plan of the scan, then the review ──────────────────────────
    const firstPlan = lastRequestOfType('autopilot:generate-plan');
    expect(firstPlan.payload).toEqual({
      complianceFramework: 'none',
      objectFilters: {},
      overrides: [],
    });
    dispatchBridgeMessage('autopilot:plan-ready', { plan: PLAN, graph: GRAPH }, firstPlan.id);
    expect(useAutopilotStore.getState().step).toBe('review');

    // ── Step 3: review — a framework, behind Advanced, plans again ──────
    fireEvent.click(screen.getByTestId('framework-gdpr'));

    const planRequest = lastRequestOfType('autopilot:generate-plan');
    expect(planRequest.payload).toEqual({
      complianceFramework: 'gdpr',
      objectFilters: {},
      overrides: [],
    });

    dispatchBridgeMessage('autopilot:plan-ready', { plan: PLAN, graph: GRAPH }, planRequest.id);
    expect(useAutopilotStore.getState().step).toBe('review');
    expect(screen.getByTestId('stat-waves').textContent).toContain('2');
    expect(screen.getByTestId('stat-pii-fields').textContent).toContain('2');

    // ── Execute ────────────────────────────────────────────────────────
    fireEvent.click(screen.getByTestId('execute-button'));

    // Emails and phone numbers neutralized: nothing asks to keep them.
    const executeRequest = lastRequestOfType('autopilot:execute');
    expect(executeRequest.payload).toEqual({
      grappeThreshold: 0,
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
    });
    expect(useAutopilotStore.getState().step).toBe('executing');
    expect(useAutopilotStore.getState().executionStatus).toBe('executing');
    expect(useAutopilotStore.getState().liveStats.recordsTotal).toBe(180);
    expect(useAutopilotStore.getState().liveStats.totalWaves).toBe(2);
    expect(screen.getByTestId('control-panel')).toBeDefined();

    // ── Real-time progress ─────────────────────────────────────────────
    dispatchBridgeMessage(
      'autopilot:node-progress',
      { nodeId: 'Account', objectName: 'Account', status: 'processing', wave: 0 },
      executeRequest.id,
    );
    expect(
      useAutopilotStore.getState().graph?.nodes.find((n) => n.objectApiName === 'Account')?.status,
    ).toBe('extracting');

    dispatchBridgeMessage(
      'autopilot:node-progress',
      { nodeId: 'Account', objectName: 'Account', status: 'completed', wave: 0, recordCount: 100 },
      executeRequest.id,
    );
    const accountNode = useAutopilotStore
      .getState()
      .graph?.nodes.find((n) => n.objectApiName === 'Account');
    expect(accountNode?.status).toBe('completed');
    expect(accountNode?.successCount).toBe(100);

    // What it sent again for a lock, settled with it, reaches the node's detail.
    dispatchBridgeMessage(
      'autopilot:node-progress',
      {
        nodeId: 'Account',
        objectName: 'Account',
        status: 'completed',
        wave: 0,
        recordCount: 100,
        sentAgainForALock: { rows: 4, written: 4, stillLocked: 0 },
      },
      executeRequest.id,
    );
    expect(
      useAutopilotStore.getState().graph?.nodes.find((n) => n.objectApiName === 'Account')
        ?.sentAgainForALock,
    ).toEqual({ rows: 4, written: 4, stillLocked: 0 });

    /*
     * And the panel headed "live stats" is live. These two numbers used to be
     * written exactly twice — zeroed at the start, filled in by
     * `autopilot:completed` — so a run showed "0 / 180 records, 0 API calls"
     * for its whole length while the executor was emitting the real figures
     * into nothing.
     */
    expect(useAutopilotStore.getState().liveStats.recordsProcessed).toBe(100);

    dispatchBridgeMessage(
      'autopilot:node-progress',
      {
        nodeId: 'Contact',
        objectName: 'Contact',
        status: 'completed',
        wave: 1,
        recordCount: 50,
        apiCallsUsed: 3,
      },
      executeRequest.id,
    );
    expect(useAutopilotStore.getState().liveStats.recordsProcessed).toBe(150);
    expect(useAutopilotStore.getState().liveStats.apiCallsUsed).toBe(3);

    // A node a skip left never went through: its bar stays empty, and one a
    // stop cut short says what it wrote of what it had to.
    dispatchBridgeMessage(
      'autopilot:node-progress',
      { nodeId: 'Contact', objectName: 'Contact', status: 'skipped', wave: 1, recordCount: 0 },
      executeRequest.id,
    );
    expect(nodeOf('Contact')?.progress).toBe(0);
    dispatchBridgeMessage(
      'autopilot:node-progress',
      {
        nodeId: 'Contact',
        objectName: 'Contact',
        status: 'stopped',
        wave: 1,
        recordCount: 30,
        notSent: 10,
      },
      executeRequest.id,
    );
    expect(nodeOf('Contact')?.progress).toBe(75);
    dispatchBridgeMessage(
      'autopilot:node-progress',
      { nodeId: 'Contact', objectName: 'Contact', status: 'completed', wave: 1, recordCount: 50 },
      executeRequest.id,
    );
    expect(nodeOf('Contact')?.progress).toBe(100);

    // Reconciled at the end of a run, every node is sent its terminal status a
    // second time — summing the nodes rather than accumulating is what keeps
    // that from counting twice.
    dispatchBridgeMessage(
      'autopilot:node-progress',
      { nodeId: 'Contact', objectName: 'Contact', status: 'completed', wave: 1, recordCount: 50 },
      executeRequest.id,
    );
    expect(useAutopilotStore.getState().liveStats.recordsProcessed).toBe(150);

    // ── Pause / resume / skip ──────────────────────────────────────────
    fireEvent.click(screen.getByTestId('control-pause-resume'));
    expect(lastRequestOfType('autopilot:pause')).toBeDefined();
    expect(useAutopilotStore.getState().executionStatus).toBe('paused');

    fireEvent.click(screen.getByTestId('control-pause-resume'));
    expect(lastRequestOfType('autopilot:resume')).toBeDefined();
    expect(useAutopilotStore.getState().executionStatus).toBe('executing');

    act(() => {
      useAutopilotStore.getState().selectNode('Contact');
    });
    fireEvent.click(screen.getByTestId('control-skip'));
    expect(lastRequestOfType('autopilot:skip-node').payload).toEqual({
      objectApiName: 'Contact',
    });
    expect(
      useAutopilotStore.getState().graph?.nodes.find((n) => n.objectApiName === 'Contact')?.status,
    ).toBe('skipped');

    // ── Completion ─────────────────────────────────────────────────────
    dispatchBridgeMessage(
      'autopilot:completed',
      {
        totalRecords: 180,
        totalSuccessCount: 178,
        totalFailureCount: 2,
        totalElapsedMs: 5000,
        totalApiCalls: 4,
      },
      executeRequest.id,
    );
    expect(useAutopilotStore.getState().step).toBe('completed');
    expect(useAutopilotStore.getState().executionStatus).toBe('completed');
    expect(useAutopilotStore.getState().liveStats.recordsProcessed).toBe(178);
    expect(screen.queryByTestId('control-run-status')).toBeNull();

    // ── Compliance report ──────────────────────────────────────────────
    fireEvent.click(screen.getByTestId('view-compliance-report'));
    expect(lastRequestOfType('autopilot:compliance-report')).toBeDefined();

    // `{ report }`, because that is what AutopilotHandler posts and what
    // `AutopilotComplianceReportReady` declares. Answering with a bare REPORT
    // is how the panel shipped broken: this flow test was green against a
    // message shape the extension has never once emitted.
    respondTo('autopilot:compliance-report', 'autopilot:compliance-report', {
      report: REPORT,
    });
    expect(screen.getByTestId('compliance-report')).toBeDefined();
    expect(screen.getByTestId('report-framework').textContent).toContain('GDPR');
    expect(screen.getByText('gdpr-email')).toBeDefined();
  });

  it('dates each object of the report’s timeline by the host’s message that finished it, never by the reconciliation or the redraw', () => {
    // Every object read the time the report was drawn, the same for all.
    render(<AutopilotPage />);
    driveToReview();
    fireEvent.click(screen.getByTestId('execute-button'));
    const executeRequest = lastRequestOfType('autopilot:execute');
    const started = Date.UTC(2026, 9, 31, 8, 0, 0);
    const accountDone = Date.UTC(2026, 9, 31, 8, 4, 12);
    const contactFailed = Date.UTC(2026, 9, 31, 8, 9, 30);
    const reconciled = Date.UTC(2026, 9, 31, 8, 30, 0);

    for (const objectName of ['Account', 'Contact']) {
      dispatchBridgeMessage(
        'autopilot:node-progress',
        { nodeId: objectName, objectName, status: 'processing', wave: 0 },
        executeRequest.id,
        started,
      );
    }
    dispatchBridgeMessage(
      'autopilot:node-progress',
      { nodeId: 'Account', objectName: 'Account', status: 'completed', wave: 0, recordCount: 100 },
      executeRequest.id,
      accountDone,
    );
    dispatchBridgeMessage(
      'autopilot:node-progress',
      { nodeId: 'Contact', objectName: 'Contact', status: 'failed', wave: 1, error: 'boom' },
      executeRequest.id,
      contactFailed,
    );
    // The run's end settles every node once more, later.
    dispatchBridgeMessage(
      'autopilot:node-progress',
      { nodeId: 'Account', objectName: 'Account', status: 'completed', wave: 0, recordCount: 100 },
      executeRequest.id,
      reconciled,
    );
    dispatchBridgeMessage(
      'autopilot:completed',
      {
        totalRecords: 180,
        totalSuccessCount: 100,
        totalFailureCount: 50,
        totalElapsedMs: 5000,
        totalApiCalls: 4,
      },
      executeRequest.id,
    );
    fireEvent.click(screen.getByTestId('view-compliance-report'));
    respondTo('autopilot:compliance-report', 'autopilot:compliance-report', { report: REPORT });

    const isoOf = (row: string): string | null | undefined =>
      screen.getByTestId(row).querySelector('time')?.getAttribute('dateTime');
    expect(isoOf('compliance-timeline-Account')).toBe(new Date(accountDone).toISOString());
    expect(isoOf('compliance-timeline-Contact')).toBe(new Date(contactFailed).toISOString());
    expect(screen.getByTestId('compliance-timeline-Contact').textContent).toContain('Failed');
    expect(screen.getAllByRole('listitem').map((row) => row.getAttribute('data-testid'))).toEqual([
      'compliance-timeline-Account',
      'compliance-timeline-Contact',
    ]);
  });

  it('shows on the node why the target refused its records, as the handler sends it', async () => {
    render(<AutopilotPage />);
    driveToReview();
    fireEvent.click(screen.getByTestId('execute-button'));
    const executeRequest = lastRequestOfType('autopilot:execute');

    dispatchBridgeMessage(
      'autopilot:node-progress',
      {
        nodeId: 'Contact',
        objectName: 'Contact',
        status: 'failed',
        wave: 1,
        recordCount: 0,
        failureCount: 80,
        linkedCount: 0,
        refusals: [
          {
            statusCode: 'FIELD_INTEGRITY_EXCEPTION',
            fields: ['AccountId'],
            count: 80,
            message: 'Vous ne pouvez pas associer un contact privé à un compte.',
          },
        ],
        error:
          'FIELD_INTEGRITY_EXCEPTION: Vous ne pouvez pas associer un contact privé à un compte.',
      },
      executeRequest.id,
    );
    act(() => {
      useAutopilotStore.getState().selectNode('Contact');
    });
    fireEvent.click(screen.getByTestId('control-tab-node'));

    const refusals = await screen.findByTestId('node-refusals');
    expect(refusals.textContent).toContain('FIELD_INTEGRITY_EXCEPTION');
    expect(refusals.textContent).toContain('AccountId');
    expect(refusals.textContent).toContain('80 records');
  });

  it("names on Review the target's rules the plan-ready carries, and on the node the one that refused its records", async () => {
    // Run for real, a plan of six records said nothing of the rule that
    // refused its three accounts, and its run wrote none.
    render(<AutopilotPage />);
    fireEvent.click(screen.getByTestId('source-org-org-1'));
    fireEvent.click(screen.getByTestId('target-org-org-2'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    respondTo('autopilot:list-objects', 'autopilot:objects-listed', { objects: LISTING });
    fireEvent.click(screen.getByTestId('object-Account'));
    fireEvent.click(screen.getByTestId('object-Contact'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    respondTo('autopilot:scan-schema', 'autopilot:schema-result', { graph: GRAPH });
    respondTo('autopilot:generate-plan', 'autopilot:plan-ready', {
      plan: PLAN,
      graph: GRAPH,
      validationRules: {
        rules: [
          {
            objectApiName: 'Account',
            name: 'Partner_Only',
            message: 'Only partners may be edited.',
            liftedBy: ['Account_Bypass'],
          },
        ],
      },
      duplicateRules: { objects: [{ objectApiName: 'Contact', rules: ['Same contact'] }] },
      requiredInTarget: {
        fields: [
          {
            objectApiName: 'Account',
            field: 'Target_Only__c',
            type: 'string',
            reason: 'notInSource',
            records: 3,
          },
        ],
        heldBack: [{ objectApiName: 'Account', records: 3 }],
      },
    });

    expect(screen.getByTestId('step4-required-field').textContent).toContain(
      'Account.Target_Only__c',
    );
    expect(screen.getByTestId('step4-validation-rules').textContent).toContain('Partner_Only');
    expect(screen.getByTestId('step4-duplicate-rules').textContent).toContain(
      'Contact: Same contact',
    );

    fireEvent.click(screen.getByTestId('execute-button'));
    dispatchBridgeMessage(
      'autopilot:node-progress',
      {
        nodeId: 'Account',
        objectName: 'Account',
        status: 'failed',
        wave: 0,
        recordCount: 0,
        failureCount: 3,
        linkedCount: 0,
        refusals: [
          {
            statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            fields: [],
            count: 3,
            message: 'Only partners may be edited.',
          },
        ],
        error: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Only partners may be edited.',
      },
      lastRequestOfType('autopilot:execute').id,
    );
    act(() => {
      useAutopilotStore.getState().selectNode('Account');
    });
    fireEvent.click(screen.getByTestId('control-tab-node'));

    expect((await screen.findByTestId('node-refused-by-rule')).textContent).toContain(
      'Refused by Partner_Only, which the plan listed.',
    );
  });

  it('says a run left partial by its second pass, on the result and on the node, as the host sends it', async () => {
    render(<AutopilotPage />);
    driveToReview();
    fireEvent.click(screen.getByTestId('execute-button'));
    const executeRequest = lastRequestOfType('autopilot:execute');
    const refusal = {
      statusCode: 'PARENT_REFUSED',
      fields: ['AccountId'],
      count: 12,
      message:
        'the Account record its AccountId names was refused in this run, and this record, ' +
        'written before it, keeps its AccountId empty.',
    };

    dispatchBridgeMessage(
      'autopilot:node-progress',
      {
        nodeId: 'Contact',
        objectName: 'Contact',
        status: 'completed',
        wave: 1,
        recordCount: 80,
        failureCount: 0,
        lookupsFilled: 68,
        lookupRefusals: [refusal],
      },
      executeRequest.id,
    );
    dispatchBridgeMessage(
      'autopilot:completed',
      {
        status: 'partial',
        totalRecords: 80,
        totalSuccessCount: 80,
        totalFailureCount: 0,
        totalElapsedMs: 900,
        totalApiCalls: 0,
        lookupsNotFilled: [{ objectApiName: 'Contact', records: 12, refusals: [refusal] }],
      },
      executeRequest.id,
    );

    expect(screen.getByTestId('control-run-status').textContent).toBe(
      en.autopilot.control.runPartial,
    );
    expect(screen.getByTestId('control-lookups-not-filled').textContent).toBe(
      'Contact: 12 records keep AccountId empty (PARENT_REFUSED).',
    );

    act(() => {
      useAutopilotStore.getState().selectNode('Contact');
    });
    fireEvent.click(screen.getByTestId('control-tab-node'));
    expect((await screen.findByTestId('node-lookup-refusals')).textContent).toContain('12 records');
    expect(screen.getByTestId('node-lookups-filled').textContent).toContain('68');
  });

  it('says on Review the one-line texts the plan-ready carries, and at the end the names that left the run partial', () => {
    render(<AutopilotPage />);
    driveToReview();
    expect(screen.queryByTestId('step4-one-line-texts')).toBeNull();
    const shortTexts = [{ objectApiName: 'Account', fields: ['Site'] }];
    const unread = [{ objectApiName: 'Contact', code: 'INVALID_FIELD' }];
    dispatchBridgeMessage('autopilot:plan-ready', {
      plan: { ...PLAN, complianceFramework: 'every_personal_field' },
      graph: GRAPH,
      oneLineTexts: {
        shortTexts,
        namesFrom: [{ objectApiName: 'Account', records: 20 }],
        requests: 1,
        unread,
      },
    });
    expect(screen.getByTestId('step4-one-line-texts-names').textContent).toContain('Account (20)');
    expect(screen.getByTestId('step4-one-line-texts-unread')).toBeDefined();

    fireEvent.click(screen.getByTestId('execute-button'));
    const end = {
      status: 'partial',
      totalRecords: 80,
      totalSuccessCount: 80,
      totalFailureCount: 0,
      totalElapsedMs: 900,
      totalApiCalls: 0,
      shortTexts,
      namesInTexts: { people: 0, companies: 20, requests: 1, unread },
    };
    dispatchBridgeMessage('autopilot:completed', end, lastRequestOfType('autopilot:execute').id);

    // No record was refused: the sentence of a partial run said some were.
    expect(screen.getByTestId('control-run-status').textContent).toBe(
      en.autopilot.control.runPartialNames,
    );
    expect(screen.getByTestId('names-in-texts-unread').textContent).toContain(
      'Contact (INVALID_FIELD)',
    );
  });

  it('counts out of its plan a run an object of which the org cut short, and says which, why and how many stayed out', async () => {
    render(<AutopilotPage />);
    driveToReview();
    fireEvent.click(screen.getByTestId('execute-button'));
    const { id } = lastRequestOfType('autopilot:execute');
    const reason = 'LIMIT_EXCEEDED: too many requests';
    for (const [wave, objectName, over] of [
      [0, 'Account', { status: 'completed', recordCount: 100 }],
      [1, 'Contact', { status: 'failed', recordCount: 60, notSent: 20, error: reason }],
    ] as const) {
      dispatchBridgeMessage(
        'autopilot:node-progress',
        { nodeId: objectName, objectName, wave, ...over },
        id,
      );
    }
    dispatchBridgeMessage(
      'autopilot:completed',
      {
        status: 'partial',
        totalRecords: 180,
        totalSuccessCount: 160,
        totalFailureCount: 0,
        totalElapsedMs: 900,
        totalApiCalls: 4,
        cutShort: [{ objectApiName: 'Contact', reason, notSent: 20 }],
      },
      id,
    );

    expect(screen.getByTestId('live-stats').textContent).toContain('160 / 180');
    expect(screen.getByTestId('control-run-status').textContent).toBe(
      en.autopilot.control.runPartialCutShort,
    );
    const lines = (await screen.findByTestId('control-objects-cut-short')).textContent;
    expect(lines).toContain(`The copy of Contact was cut short: ${reason}`);
    expect(lines).toContain('Account (100) and Contact (60)');
    expect(lines).toContain('Not written: Contact (20).');
  });

  it('stops the run by the id of its execute request, and says what the stop left unwritten', () => {
    render(<AutopilotPage />);
    driveToReview();
    fireEvent.click(screen.getByTestId('execute-button'));
    const executeRequest = lastRequestOfType('autopilot:execute');

    fireEvent.click(screen.getByTestId('control-stop'));

    expect(lastRequestOfType('execution:abort').payload).toEqual({
      operationId: executeRequest.id,
    });

    dispatchBridgeMessage(
      'autopilot:node-progress',
      { nodeId: 'Contact', objectName: 'Contact', status: 'stopped', wave: 1, recordCount: 0 },
      executeRequest.id,
    );
    dispatchBridgeMessage(
      'autopilot:completed',
      {
        totalRecords: 100,
        totalSuccessCount: 100,
        totalFailureCount: 0,
        totalElapsedMs: 900,
        totalApiCalls: 0,
        stopped: true,
        notWritten: ['Contact'],
        leftByStop: [{ objectApiName: 'Account', lookupsLeftEmpty: 4 }],
        emailsHeldForTheirTask: 2,
      },
      executeRequest.id,
    );

    expect(screen.getByTestId('control-stopped-left').textContent).toBe(
      'Account: 4 records keep a lookup empty that the second pass would have filled.',
    );
    expect(screen.getByTestId('control-stopped-emails-held').textContent).toContain(
      '2 emails on a case were never sent',
    );
    const contact = useAutopilotStore
      .getState()
      .graph?.nodes.find((node) => node.objectApiName === 'Contact');
    expect(contact?.status).toBe('skipped');
    expect(screen.getByTestId('control-stopped').textContent).toContain('Contact');
    expect(screen.queryByTestId('control-stop')).toBeNull();
  });

  it.each([
    ['written whole', { status: 'success' }, 'control-tabpanel-stats'],
    ['that the target refused part of', { status: 'partial' }, 'control-run-status'],
    ['stopped', { stopped: true, notWritten: ['Contact'] }, 'control-run-stopped'],
  ])(
    'keeps the keyboard on the running view, on its Stop once pressed, then on what says how it ended, of a run %s',
    (_case, over, said) => {
      // Stop turned disabled as it was pressed and went as the run ended: the
      // focus fell to the page twice, and nothing said how the run ended.
      render(<AutopilotPage />);
      driveToReview();
      pressFromTheKeyboard(screen.getByTestId('execute-button'));
      const { id } = lastRequestOfType('autopilot:execute');
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { name: en.autopilot.title }),
      );
      if ('stopped' in over) {
        pressFromTheKeyboard(screen.getByTestId('control-stop'));
        expect(keyboardOn()).toBe('control-stop');
      }

      dispatchBridgeMessage('autopilot:completed', ended(over), id);

      expect(keyboardOn()).toBe(said);
    },
  );

  it('takes the keyboard of nobody who moved it while the run went on', () => {
    render(<AutopilotPage />);
    driveToReview();
    pressFromTheKeyboard(screen.getByTestId('execute-button'));
    const { id } = lastRequestOfType('autopilot:execute');
    const tab = screen.getByTestId('control-tab-stats');
    act(() => tab.focus());
    dispatchBridgeMessage('autopilot:completed', ended({ status: 'partial' }), id);
    expect(document.activeElement).toBe(tab);
  });

  it('ends a run the org cut after its first write on what is in the target and the line that deletes it, never back on the review', () => {
    render(<AutopilotPage />);
    driveToReview();
    fireEvent.click(screen.getByTestId('execute-button'));
    const executeRequest = lastRequestOfType('autopilot:execute');
    for (const [wave, objectName, status, recordCount] of [
      [0, 'Account', 'completed', 100],
      [1, 'Contact', 'stopped', 0],
    ] as const) {
      dispatchBridgeMessage(
        'autopilot:node-progress',
        { nodeId: objectName, objectName, status, wave, recordCount },
        executeRequest.id,
      );
    }
    const line = 'npx sandforge sync --remove /runs/run-1.ndjson --target DEV --preview';
    dispatchBridgeMessage(
      'autopilot:completed',
      {
        status: 'failure',
        diedWith: 'LIMIT_EXCEEDED: too many requests',
        takeBack: line,
        notWritten: ['Contact'],
        totalRecords: 180,
        totalSuccessCount: 100,
        totalFailureCount: 0,
        totalElapsedMs: 5000,
        totalApiCalls: 4,
      },
      executeRequest.id,
    );

    expect(screen.queryByTestId('execute-button')).toBeNull();
    const said = screen.getByTestId('control-cut-short').textContent;
    expect(said).toContain('The run was cut short: LIMIT_EXCEEDED: too many requests');
    expect(said).toContain('Account (100)');
    expect(said).toContain('Not written, or not whole: Contact.');
    expect(screen.getByTestId('control-take-back').textContent).toBe(line);
  });

  it('keeps the orgs picked while the selection is scanned: the earlier steps wait with Back', () => {
    // Connect could be clicked while the scan ran, and the target changed: the
    // review then named the new org over a run into the scanned one.
    render(<AutopilotPage />);
    fireEvent.click(screen.getByTestId('source-org-org-1'));
    fireEvent.click(screen.getByTestId('target-org-org-2'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    respondTo('autopilot:list-objects', 'autopilot:objects-listed', { objects: LISTING });
    fireEvent.click(screen.getByTestId('object-Account'));
    const connect = (): HTMLButtonElement =>
      screen.getByTestId<HTMLButtonElement>('seed-step-connect');
    expect(connect().disabled).toBe(false);

    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    expect(connect().disabled).toBe(true);
    fireEvent.click(connect());
    expect(useAutopilotStore.getState().step).toBe('objects');
    respondTo('autopilot:scan-schema', 'autopilot:schema-result', { graph: GRAPH });
    expect(connect().disabled).toBe(true);

    respondTo('autopilot:generate-plan', 'autopilot:plan-ready', { plan: PLAN, graph: GRAPH });
    expect(connect().disabled).toBe(false);
  });

  it('says a run refused because its plan was made for other orgs, and how to make it again', () => {
    render(<AutopilotPage />);
    driveToReview();
    fireEvent.click(screen.getByTestId('execute-button'));

    dispatchBridgeMessage(
      'autopilot:error',
      { message: 'The English the host logs', code: 'AUTOPILOT_ORGS_CHANGED' },
      lastRequestOfType('autopilot:execute').id,
    );

    expect(screen.getByTestId('autopilot-execute-error').textContent).toContain(
      en.autopilot.refusal.orgsChanged,
    );
    // The way out it names: back to the objects, and Next makes the plan again.
    fireEvent.click(screen.getByTestId('step4-back'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    expect(lastRequestOfType('autopilot:scan-schema').payload).toMatchObject({
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
    });
  });

  /** The end of a run, as the extension answers it. */
  const ended = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    status: 'success',
    totalRecords: 180,
    totalSuccessCount: 180,
    totalFailureCount: 0,
    totalElapsedMs: 900,
    totalApiCalls: 4,
    ...over,
  });

  it('says on the results what the run did with the emails and phone numbers, as the host sends it', () => {
    render(<AutopilotPage />);
    driveToReview();
    fireEvent.click(screen.getByTestId('execute-button'));
    expect(screen.queryByTestId('forge-results-contact-points')).toBeNull();

    dispatchBridgeMessage(
      'autopilot:completed',
      ended({
        contactPoints: {
          neutralized: true,
          fields: [{ objectApiName: 'Contact', field: 'Email', kind: 'email', values: 80 }],
          values: 80,
          refusedForms: [
            {
              objectApiName: 'Contact',
              field: 'Email',
              kind: 'email',
              otherForm: 3,
              withoutField: 1,
            },
          ],
        },
      }),
      lastRequestOfType('autopilot:execute').id,
    );

    expect(screen.getByTestId('forge-results-contact-points-row').textContent).toBe(
      'Contact.Email — 80 values',
    );
    expect(screen.getByTestId('forge-results-contact-points-refused-row').textContent).toBe(
      'Contact.Email — 3 records under another form, 1 record without the field',
    );
  });

  it('goes back to the wizard for another run once one has ended, between the same two orgs', () => {
    // The run's end was the page's last view: every button of it led to the
    // report, and another run took closing the panel.
    render(<AutopilotPage />);
    driveToReview();
    fireEvent.click(screen.getByTestId('execute-button'));
    const first = lastRequestOfType('autopilot:execute');
    dispatchBridgeMessage('autopilot:completed', ended({ status: 'failure' }), first.id);

    const newRun = screen.getByRole('button', { name: en.autopilot.newRun });
    newRun.focus();
    fireEvent.click(newRun);

    expect(document.activeElement).toBe(
      screen.getByRole('group', { name: en.autopilot.step1.title }),
    );
    expect(useAutopilotStore.getState()).toMatchObject({
      step: 'connect',
      executionStatus: 'idle',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      selectedObjects: [],
      plan: null,
      runEnd: null,
      runOutcome: null,
      errors: [],
    });

    // The two orgs are picked already: Next lists their objects.
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    respondTo('autopilot:list-objects', 'autopilot:objects-listed', { objects: LISTING });
    fireEvent.click(screen.getByTestId('object-Account'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    respondTo('autopilot:scan-schema', 'autopilot:schema-result', { graph: GRAPH });
    respondTo('autopilot:generate-plan', 'autopilot:plan-ready', { plan: PLAN, graph: GRAPH });
    fireEvent.click(screen.getByTestId('execute-button'));

    expect(lastRequestOfType('autopilot:execute').id).not.toBe(first.id);
    expect(useAutopilotStore.getState().step).toBe('executing');
    expect(screen.queryByTestId('control-run-status')).toBeNull();
  });

  it('shows the result of a run that ended while the panel was on another module', () => {
    // Its end reached no one: the page came back on "executing" for good,
    // with no Stop and no result.
    const { unmount } = render(<AutopilotPage />);
    driveToReview();
    fireEvent.click(screen.getByTestId('execute-button'));
    const { id } = lastRequestOfType('autopilot:execute');
    unmount();
    dispatchBridgeMessage(
      'autopilot:node-progress',
      { nodeId: 'Account', objectName: 'Account', status: 'completed', wave: 0, recordCount: 97 },
      id,
    );
    dispatchBridgeMessage(
      'autopilot:completed',
      ended({ status: 'partial', totalSuccessCount: 97, totalFailureCount: 3 }),
      id,
    );

    render(<AutopilotPage />);

    expect(screen.getByTestId('control-run-status').textContent).toBe(
      en.autopilot.control.runPartial,
    );
    expect(nodeOf('Account')?.progress).toBe(100);
    expect(screen.queryByTestId('control-stop')).toBeNull();
    expect(screen.getByTestId('autopilot-new-run')).toBeDefined();
  });

  it('gives the review back, with why, when the run it was left on is refused', () => {
    const { unmount } = render(<AutopilotPage />);
    driveToReview();
    fireEvent.click(screen.getByTestId('execute-button'));
    const { id } = lastRequestOfType('autopilot:execute');
    unmount();
    dispatchBridgeMessage(
      'autopilot:error',
      { message: 'The English the host logs', code: 'CHECKPOINT_REFUSED' },
      id,
    );

    render(<AutopilotPage />);

    expect(screen.getByTestId('autopilot-execute-error').textContent).toContain(
      en.autopilot.refusal.checkpointRefused,
    );
  });

  it('still stops a run, and hears its error, once the page was left and opened again', () => {
    const { unmount } = render(<AutopilotPage />);
    driveToReview();
    fireEvent.click(screen.getByTestId('execute-button'));
    const { id } = lastRequestOfType('autopilot:execute');
    unmount();
    render(<AutopilotPage />);

    fireEvent.click(screen.getByTestId('control-stop'));
    expect(lastRequestOfType('execution:abort').payload).toEqual({ operationId: id });

    // Another request's error says nothing of the run.
    dispatchBridgeMessage('autopilot:error', { message: 'Not this one' }, 'other-request');
    expect(useAutopilotStore.getState().step).toBe('executing');

    dispatchBridgeMessage('autopilot:error', { message: 'Socket hang up' }, id);
    expect(screen.getByTestId('autopilot-execute-error').textContent).toContain('Socket hang up');
  });

  it('leaves the wizard alone when another panel’s run ends', () => {
    render(<AutopilotPage />);
    driveToReview();

    dispatchBridgeMessage('autopilot:completed', ended(), 'the-other-panel-s-request');

    expect(useAutopilotStore.getState().step).toBe('review');
  });

  it('says Skipped of an object the user skipped once the run’s end settles it, and never Completed in the report', async () => {
    render(<AutopilotPage />);
    driveToReview();
    fireEvent.click(screen.getByTestId('execute-button'));
    const executeRequest = lastRequestOfType('autopilot:execute');
    for (const [name, wave] of [
      ['Account', 0],
      ['Contact', 1],
    ] as const) {
      dispatchBridgeMessage(
        'autopilot:node-progress',
        { nodeId: name, objectName: name, status: 'processing', wave },
        executeRequest.id,
      );
    }
    dispatchBridgeMessage(
      'autopilot:node-progress',
      { nodeId: 'Account', objectName: 'Account', status: 'completed', wave: 0, recordCount: 100 },
      executeRequest.id,
    );
    act(() => {
      useAutopilotStore.getState().selectNode('Contact');
    });
    fireEvent.click(screen.getByTestId('control-skip'));

    // The run's end settles every node once more, each on the status the
    // executor gave it, as AutopilotHandler sends them.
    dispatchBridgeMessage(
      'autopilot:node-progress',
      {
        nodeId: 'Account',
        objectName: 'Account',
        status: 'completed',
        wave: 0,
        recordCount: 100,
        failureCount: 0,
      },
      executeRequest.id,
    );
    dispatchBridgeMessage(
      'autopilot:node-progress',
      {
        nodeId: 'Contact',
        objectName: 'Contact',
        status: 'skipped',
        wave: 1,
        recordCount: 0,
        failureCount: 0,
        notSent: 80,
      },
      executeRequest.id,
    );
    dispatchBridgeMessage(
      'autopilot:completed',
      {
        totalRecords: 100,
        totalSuccessCount: 100,
        totalFailureCount: 0,
        totalElapsedMs: 900,
        totalApiCalls: 0,
      },
      executeRequest.id,
    );

    const nodes = useAutopilotStore.getState().graph?.nodes ?? [];
    expect(nodes.find((node) => node.objectApiName === 'Contact')?.status).toBe('skipped');
    expect(nodes.find((node) => node.objectApiName === 'Account')?.status).toBe('completed');
    fireEvent.click(screen.getByTestId('control-tab-node'));
    expect((await screen.findByTestId('node-status-badge')).textContent).toBe('Skipped');

    fireEvent.click(screen.getByTestId('view-compliance-report'));
    respondTo('autopilot:compliance-report', 'autopilot:compliance-report', { report: REPORT });
    const timeline = [...screen.getByTestId('compliance-timeline').children].map(
      (entry) => entry.textContent ?? '',
    );
    expect(timeline.find((entry) => entry.includes('Account'))).toContain('Completed');
    expect(timeline.find((entry) => entry.includes('Contact')) ?? '').not.toContain('Completed');
  });

  it('should surface a listing error and stay on the connect step', () => {
    render(<AutopilotPage />);
    fireEvent.click(screen.getByTestId('source-org-org-1'));
    fireEvent.click(screen.getByTestId('target-org-org-2'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));

    const listRequest = lastRequestOfType('autopilot:list-objects');
    dispatchBridgeMessage('autopilot:error', { message: 'describe failed' }, listRequest.id);

    expect(screen.getByTestId('autopilot-scan-error')).toBeDefined();
    expect(screen.getByTestId('autopilot-scan-error').textContent).toContain('describe failed');
    expect(useAutopilotStore.getState().step).toBe('connect');
  });

  it('says a listing asked before the module loaded in the page’s words, and stops waiting', () => {
    render(<AutopilotPage />);
    fireEvent.click(screen.getByTestId('source-org-org-1'));
    fireEvent.click(screen.getByTestId('target-org-org-2'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));

    const scanRequest = lastRequestOfType('autopilot:list-objects');
    dispatchBridgeMessage(
      'autopilot:error',
      { message: 'Autopilot module is not initialized.', code: 'AUTOPILOT_NOT_READY' },
      scanRequest.id,
    );

    expect(screen.getByTestId('autopilot-scan-error').textContent).toContain(
      'Autopilot is not loaded in this window yet',
    );
    expect(screen.getByTestId('autopilot-scan-error').textContent).not.toContain('not initialized');
  });

  it('should return to review when execution is declined by the production guard', () => {
    render(<AutopilotPage />);
    driveToReview();

    fireEvent.click(screen.getByTestId('execute-button'));
    expect(useAutopilotStore.getState().step).toBe('executing');

    const executeRequest = lastRequestOfType('autopilot:execute');
    dispatchBridgeMessage(
      'autopilot:error',
      { message: 'Operation cancelled by user (confirmation declined).' },
      executeRequest.id,
    );

    const state = useAutopilotStore.getState();
    expect(state.step).toBe('review');
    expect(state.executionStatus).toBe('failed');
    expect(screen.getByTestId('autopilot-execute-error')).toBeDefined();
    expect(screen.getByTestId('autopilot-execute-error').textContent).toContain(
      'confirmation declined',
    );
  });

  it('says a run Production Guard refused in the panel’s language, by the code the host sends, with the guard’s reason', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    try {
      render(<AutopilotPage />);
      driveToReview();
      fireEvent.click(screen.getByTestId('execute-button'));

      dispatchBridgeMessage(
        'autopilot:error',
        {
          message: 'Operation blocked by Production Guard: insert is not allowed on production',
          code: 'GUARD_BLOCKED',
          retryable: false,
        },
        lastRequestOfType('autopilot:execute').id,
      );

      const shown = screen.getByTestId('autopilot-execute-error').textContent ?? '';
      expect(shown).toContain(
        "Production Guard a refusé cette opération, et rien n'a été modifié dans l'org.",
      );
      expect(shown).toContain('insert is not allowed on production');
      expect(shown).not.toContain('Operation blocked by Production Guard');
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('says a run its lease left a sender running in the panel’s language, on the review, with no flag', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    try {
      render(<AutopilotPage />);
      driveToReview();
      fireEvent.click(screen.getByTestId('execute-button'));

      dispatchBridgeMessage(
        'autopilot:error',
        {
          message:
            "The mute's lease does not hold every permission set it was to assign. Nothing was written. Untick Mute automation to be asked about them and run it all the same.",
          code: 'EMAILS_NOT_ACCEPTED',
        },
        lastRequestOfType('autopilot:execute').id,
      );

      expect(useAutopilotStore.getState().step).toBe('review');
      expect(screen.getByTestId('autopilot-execute-error').textContent).toContain(
        fr.errors.emailsNotAccepted.explanation,
      );
      expect(screen.getByTestId('autopilot-execute-error').textContent).toContain(
        fr.errors.emailsNotAccepted.action,
      );
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('says a run refused for a missing Production Guard in the panel’s language, by its code', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    try {
      render(<AutopilotPage />);
      driveToReview();
      fireEvent.click(screen.getByTestId('execute-button'));

      dispatchBridgeMessage(
        'autopilot:error',
        {
          message: 'Production Guard is not initialized — infrastructure services missing',
          code: 'NOT_INITIALIZED',
        },
        lastRequestOfType('autopilot:execute').id,
      );

      const shown = (await screen.findByTestId('autopilot-execute-error')).textContent ?? '';
      expect(useAutopilotStore.getState().step).toBe('review');
      expect(shown).toContain(fr.common.refusal.guardMissing);
      expect(shown).not.toContain('infrastructure services missing');
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it.each([
    [
      'the production guard refuses the run',
      'Operation blocked by Production Guard: production org',
    ],
    [
      'the production confirmation is declined',
      'Operation cancelled by user (confirmation declined).',
    ],
  ])('takes the keyboard back to the review when %s', (_case, message) => {
    // The running view's heading held the keyboard and went with the view: the
    // review came back with the focus on the page, where the keyboard started
    // again from the top of the panel.
    render(<AutopilotPage />);
    driveToReview();
    const execute = screen.getByTestId('execute-button');
    execute.focus();
    fireEvent.click(execute);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: en.autopilot.title }));

    dispatchBridgeMessage(
      'autopilot:error',
      { message },
      lastRequestOfType('autopilot:execute').id,
    );

    expect(screen.getByTestId('autopilot-execute-error').textContent).toContain(message);
    expect(document.activeElement).toBe(
      screen.getByRole('group', { name: en.autopilot.step4.title }),
    );
  });

  it('leaves the focus alone when the page opens on the review of a run that did not start', () => {
    // Told to take the keyboard only when the running view gives the review
    // back: drawn afresh, the wizard leaves the focus where it is.
    act(() => {
      useAutopilotStore.setState({ step: 'review', executionStatus: 'failed' });
    });

    render(<AutopilotPage />);

    expect(screen.getByTestId('step4-review')).toBeDefined();
    expect(document.activeElement).toBe(document.body);
  });
});

/** What the plan of the accounts and contacts comes to against a target with 22 MB left. */
const REFUSED_GATE: AutopilotPlanWriteGate = {
  records: 180,
  estimateMB: 64.5,
  remainingMB: 22,
  maxMB: 200,
  verdict: 'exceeds',
  apiRequests: { estimate: 4, remaining: 14_000, max: 15_000, verdict: 'fits' },
};

/** What the extension's fit of that plan kept: half the accounts, the contacts that follow them. */
const FIT_REPORT: AutopilotFitReport = {
  mode: { share: true },
  heldBy: 'storage',
  budget: {
    budgetMB: 16.4,
    remainingMB: 22,
    maxMB: 200,
    share: 0.8,
    roundingMB: 0.5,
    limitedBy: 'storage',
    automationMB: 0,
  },
  share: 0.5,
  objects: [
    { objectApiName: 'Account', inSource: 100, kept: 50, cutSpread: 50, cutWithParent: [] },
    {
      objectApiName: 'Contact',
      inSource: 80,
      kept: 40,
      cutSpread: 0,
      cutWithParent: [{ field: 'AccountId', parent: 'Account', count: 40 }],
    },
  ],
  emptied: [],
  parents: [],
  records: 90,
  estimateMB: 16.2,
  requestsRead: 2,
};

/** The plan the fit answers: the same waves, the records kept, read by id. */
const FITTED_PLAN: ExecutionPlan = {
  ...PLAN,
  totalRecords: 90,
  scope: {
    maxDepth: 5,
    maxObjects: 50,
    selected: ['Account', 'Contact'],
    parents: [],
    leftEmpty: [],
    standardNeeded: [],
    fitted: FIT_REPORT,
  },
};

describe('Autopilot bridge flow, the fit to storage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAutopilotStore.getState().reset();
  });

  /** From connect to the review, the plan answered with what it comes to against the target. */
  const reviewOfARefusedPlan = (): void => {
    fireEvent.click(screen.getByTestId('source-org-org-1'));
    fireEvent.click(screen.getByTestId('target-org-org-2'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    respondTo('autopilot:list-objects', 'autopilot:objects-listed', { objects: LISTING });
    fireEvent.click(screen.getByTestId('object-Account'));
    fireEvent.click(screen.getByTestId('object-Contact'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    respondTo('autopilot:scan-schema', 'autopilot:schema-result', { graph: GRAPH });
    respondTo('autopilot:generate-plan', 'autopilot:plan-ready', {
      plan: PLAN,
      graph: GRAPH,
      writeGate: REFUSED_GATE,
    });
  };

  it('says before Run that the plan would be refused, fits it with what the run is set to do, and undoes the fit', () => {
    render(<AutopilotPage />);
    reviewOfARefusedPlan();

    expect(screen.getByTestId('step4-fit-plan-storage').textContent).toBe(
      '64.5 MB to write, and QASandbox has 22 MB left of 200 MB: a run would be refused.',
    );
    fireEvent.click(screen.getByTestId('step4-mute-toggle'));
    fireEvent.click(screen.getByRole('button', { name: 'Fit to storage…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fit the plan' }));

    const fit = lastRequestOfType('autopilot:fit-plan');
    expect(fit.payload).toEqual({ mode: { share: true }, muteAutomation: true });
    // Run waits for the plan the fit answers.
    expect(screen.getByTestId('execute-button').hasAttribute('disabled')).toBe(true);

    respondTo('autopilot:fit-plan', 'autopilot:plan-ready', {
      plan: FITTED_PLAN,
      graph: GRAPH,
      writeGate: { ...REFUSED_GATE, records: 90, estimateMB: 16.2, verdict: 'near' },
    });

    expect(screen.getByRole('region', { name: 'Fitted to QASandbox' })).toBeDefined();
    expect(screen.getByTestId('stat-records').textContent).toContain('90');
    expect(screen.getByTestId('step4-fit-plan-storage').textContent).toContain(
      'a run asks before it writes',
    );
    expect(screen.getByTestId('execute-button').hasAttribute('disabled')).toBe(false);
    // The fitted objects are read by the ids kept: none is said to be copied whole.
    expect(screen.getByTestId('step4-scope').textContent).not.toContain('Copied whole');

    fireEvent.click(screen.getByRole('button', { name: 'Undo fit' }));
    expect(lastRequestOfType('autopilot:fit-undo')).toBeDefined();
    respondTo('autopilot:fit-undo', 'autopilot:plan-ready', {
      plan: PLAN,
      graph: GRAPH,
      writeGate: REFUSED_GATE,
    });

    expect(screen.queryByRole('region', { name: 'Fitted to QASandbox' })).toBeNull();
    expect(screen.getByTestId('stat-records').textContent).toContain('180');
  });

  it('says a fit the source refused a read of, and keeps the plan under review', () => {
    render(<AutopilotPage />);
    reviewOfARefusedPlan();
    fireEvent.click(screen.getByRole('button', { name: 'Fit to storage…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fit the plan' }));

    dispatchBridgeMessage(
      'autopilot:error',
      {
        message: 'The plan could not be fitted: the source refused a read of it (x).',
        code: 'AUTOPILOT_FIT_READ_REFUSED',
        retryable: false,
        reason: 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
      },
      lastRequestOfType('autopilot:fit-plan').id,
    );

    expect(screen.getByTestId('step4-fit-error').textContent).toBe(
      'The plan was not fitted: the source org refused a read of its records (REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded). Nothing was chosen from what was not read, and the plan under review is unchanged. Fit it again; if the source refuses again, narrow the selection, or run the plan unfitted where it fits the target.',
    );
    expect(useAutopilotStore.getState().plan).toBe(PLAN);
  });

  it('says a run refused for its storage in figures, and offers the fit from there', () => {
    render(<AutopilotPage />);
    reviewOfARefusedPlan();
    fireEvent.click(screen.getByTestId('execute-button'));

    dispatchBridgeMessage(
      'autopilot:error',
      {
        message: 'The records to write take about 64.5 MB of data storage…',
        code: 'AUTOPILOT_STORAGE_EXCEEDED',
        retryable: false,
        org: 'QASandbox',
        estimateMB: 64.5,
        remainingMB: 21,
        maxMB: 200,
        writeGate: { ...REFUSED_GATE, remainingMB: 21 },
      },
      lastRequestOfType('autopilot:execute').id,
    );

    expect(useAutopilotStore.getState().step).toBe('review');
    expect(screen.getByTestId('autopilot-execute-error').textContent).toContain(
      'its records take about 64.5 MB of data storage, and QASandbox has 21 MB left of 200 MB. Fit the plan to storage',
    );
    // What the target says now, read as the run was refused.
    expect(screen.getByTestId('step4-fit-plan-storage').textContent).toContain('21 MB left');
    expect(screen.getByRole('button', { name: 'Fit to storage…' })).toBeDefined();
  });

  it('says on the result and on each node what the fit kept, and what was held back since', async () => {
    render(<AutopilotPage />);
    reviewOfARefusedPlan();
    fireEvent.click(screen.getByRole('button', { name: 'Fit to storage…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fit the plan' }));
    respondTo('autopilot:fit-plan', 'autopilot:plan-ready', { plan: FITTED_PLAN, graph: GRAPH });
    fireEvent.click(screen.getByTestId('execute-button'));
    const run = lastRequestOfType('autopilot:execute').id;

    dispatchBridgeMessage(
      'autopilot:node-progress',
      {
        nodeId: 'Contact',
        objectName: 'Contact',
        status: 'completed',
        wave: 1,
        recordCount: 38,
        cutSinceFit: 2,
      },
      run,
    );
    dispatchBridgeMessage(
      'autopilot:completed',
      {
        totalRecords: 88,
        totalSuccessCount: 88,
        totalFailureCount: 0,
        totalElapsedMs: 1000,
        totalApiCalls: 3,
        cutSinceFit: 2,
      },
      run,
    );

    expect(screen.getByTestId('control-fit').textContent).toContain(
      'Plan fitted to the data storage of QASandbox: 90 of the 180 records of the selected objects kept, 50% of each.',
    );
    expect(screen.getByTestId('control-fit-cut-since').textContent).toContain(': 2');

    act(() => {
      useAutopilotStore.getState().selectNode('Contact');
    });
    // The detail of a node is a part of its own, fetched by the first one picked.
    expect((await screen.findByTestId('node-fit-kept')).textContent).toBe(
      'records in the source kept: 40 of 80',
    );
    expect(screen.getByTestId('node-fit-cut-since').textContent).toContain(': 2');
  });
});
