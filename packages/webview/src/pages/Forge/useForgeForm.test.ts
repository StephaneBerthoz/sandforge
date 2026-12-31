import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type {
  BaseMessage,
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeTemplate,
  SalesforceOrg,
} from '@sandforge/shared';

/**
 * Re-running a past Forge run from its stored configuration.
 *
 * The extension keeps the last 20 runs *with* the config that produced each
 * one, and the webview never asked for them: `forge:history:list` had no
 * sender, and the in-session store only holds what `forge:execute:response`
 * returned — a result without its config. So the settings were on disk and
 * the user retyped the whole form every sprint.
 *
 * The fixtures below are whole `ForgeExecutionResult` values, not the three
 * fields an assertion happens to read: a history entry the extension writes
 * carries a full graph, an id-remap table and per-object errors, and a test
 * built from a stub would not notice a shape mismatch.
 */

const mockPostMessage = vi.fn();

/** Stable identity so useSendMessage's useCallback does not re-fire. */
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { depthKeyOf, useForgeForm, recordLimitOptionFor } from './useForgeForm';
import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';
import { startForgeRun } from './startForgeRun';
import { ROOTS_PREVIEW_DELAY_MS } from './useRootsPreview';
import { useForgeStore } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';

/** A discovered graph as the executor leaves it once a run has finished. */
const GRAPH: ForgeGraph = {
  nodes: [
    {
      objectApiName: 'Account',
      recordCount: 120,
      fieldCount: 68,
      status: 'done',
      progress: 100,
      included: true,
      piiFields: ['Phone', 'Website'],
      anonymizeFields: ['Phone'],
      level: 0,
      successCount: 120,
      failureCount: 0,
      errors: [],
      createableFieldCount: 54,
      estimatedSizeMB: 0.4,
      estimatedApiCalls: 2,
      batchStrategy: 'auto',
    },
    {
      objectApiName: 'Contact',
      recordCount: 310,
      fieldCount: 74,
      status: 'done',
      progress: 100,
      included: true,
      piiFields: ['Email', 'MobilePhone'],
      anonymizeFields: ['Email', 'MobilePhone'],
      level: 1,
      successCount: 305,
      failureCount: 5,
      errors: ['REQUIRED_FIELD_MISSING: LastName'],
      createableFieldCount: 61,
      estimatedSizeMB: 1.1,
      estimatedApiCalls: 4,
      batchStrategy: 'bulk',
    },
    {
      objectApiName: 'Opportunity',
      recordCount: 44,
      fieldCount: 51,
      status: 'done',
      progress: 100,
      included: false,
      piiFields: [],
      anonymizeFields: [],
      level: 1,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: 40,
      estimatedSizeMB: 0.2,
      estimatedApiCalls: 1,
      batchStrategy: 'auto',
    },
  ],
  edges: [
    {
      sourceObject: 'Account',
      targetObject: 'Contact',
      relationshipName: 'Contacts',
      type: 'lookup',
    },
    {
      sourceObject: 'Account',
      targetObject: 'Opportunity',
      relationshipName: 'Opportunities',
      type: 'lookup',
    },
  ],
  totalRecords: 474,
  estimatedSizeMB: 1.7,
  estimatedDurationSeconds: 96,
  truncated: false,
};

/** A record-scoped run, as ForgeHandler persists it (org ids stripped). */
const RECORD_RUN: ForgeExecutionResult = {
  forgeId: 'forge-2026-03-01-a',
  status: 'partial',
  graph: GRAPH,
  duration: 96_413,
  timestamp: '2026-03-01T09:24:00.000Z',
  idRemapCount: 425,
  idRemapTable: {
    '0011t00000AbCdEAAV': '0015g00000ZzXyWAAV',
    '0031t00000QwErTAAX': '0035g00000MnBvCAAX',
  },
  errors: [
    {
      objectApiName: 'Contact',
      stage: 'insert',
      failedCount: 5,
      attemptedCount: 310,
      samples: [
        {
          recordSummary: 'FirstName=Ada LastName= Email=ada@example.com',
          messages: ['REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]'],
        },
      ],
    },
  ],
  config: {
    inputMode: 'record',
    recordId: '0011t00000AbCdEAAV',
    depth: 'custom',
    customDepth: 4,
    anonymizePII: true,
    skipEmpty: true,
    expandOrphanParents: true,
    maxRecordsPerObject: 100,
    batchSize: 'auto',
  },
};

/** A SOQL run — a second entry, so the list is not a single-element special case. */
const SOQL_RUN: ForgeExecutionResult = {
  forgeId: 'forge-2026-02-14-b',
  status: 'success',
  graph: GRAPH,
  duration: 41_002,
  timestamp: '2026-02-14T17:02:00.000Z',
  idRemapCount: 120,
  idRemapTable: {},
  errors: [],
  config: {
    inputMode: 'soql',
    soqlQuery: 'SELECT Id, Name FROM Account',
    depth: 'direct',
    anonymizePII: false,
    skipEmpty: false,
    expandOrphanParents: false,
    maxRecordsPerObject: 200,
    batchSize: 'auto',
  },
};

/** An entry written before configs were persisted — inspectable, not repeatable. */
const LEGACY_RUN: ForgeExecutionResult = {
  forgeId: 'forge-2025-11-30-c',
  status: 'success',
  graph: GRAPH,
  duration: 12_000,
  timestamp: '2025-11-30T08:00:00.000Z',
  idRemapCount: 12,
};

/** Dispatch a simulated extension -> webview message. */
function simulateResponse(type: string, payload: unknown, correlationId?: string): void {
  const message: BaseMessage & { payload: unknown } = {
    id: `resp-${type}`,
    type,
    timestamp: Date.now(),
    payload,
  };
  if (correlationId) {
    message.correlationId = correlationId;
  }
  window.dispatchEvent(new MessageEvent('message', { data: message }));
}

/** Answer a request the hook sent, correlated to its id the way a handler does. */
function replyTo(requestType: string, responseType: string, payload: unknown): void {
  const envelope = mockPostMessage.mock.calls
    .map((call) => call[0] as { payload: BaseMessage })
    .filter((sent) => sent.payload.type === requestType)
    .pop();
  if (!envelope) throw new Error(`no '${requestType}' message was sent`);
  simulateResponse(responseType, payload, envelope.payload.id);
}

/** Every message type the hook posted through the bridge envelope. */
function sentTypes(): string[] {
  return mockPostMessage.mock.calls.map(
    (call) => (call[0] as { payload: BaseMessage }).payload.type,
  );
}

/** The payload of the last message of `type` the hook posted. */
function lastPayload<T>(type: string): T {
  return lastSent<T>(type).payload;
}

/** The last message of `type` the hook posted, whose id its answer names. */
function lastSent<T>(type: string): BaseMessage & { payload: T } {
  const envelopes = mockPostMessage.mock.calls
    .map((call) => call[0] as { payload: BaseMessage & { payload: T } })
    .filter((envelope) => envelope.payload.type === type);
  const last = envelopes[envelopes.length - 1];
  if (!last) throw new Error(`no '${type}' message was sent`);
  return last.payload;
}

describe('depthKeyOf', () => {
  it('names the depth each chip walks, the whole org by its own chip, ALL', () => {
    expect(depthKeyOf('direct')).toBe('forge.depthDirect');
    expect(depthKeyOf('full')).toBe('forge.depthFull');
    expect(depthKeyOf('custom')).toBe('forge.depthCustom');
    expect(depthKeyOf('all')).toBe('forge.depthAll');
  });
});

describe('useForgeForm run history', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useForgeStore.setState({ config: null, history: [] });
    useOrgStore.setState({ selectedOrgId: null });
  });

  it('asks the extension for the runs it persisted', () => {
    renderHook(() => useForgeForm());

    expect(sentTypes()).toContain('forge:history:list');
  });

  it('asks for the runs again when told the history changed', () => {
    const { result } = renderHook(() => useForgeForm());
    mockPostMessage.mockClear();

    act(() => {
      result.current.refreshHistory();
    });

    // A removal marks its run's entry: the list is read again to show it.
    expect(sentTypes()).toEqual(['forge:history:list']);
  });

  it("asks for the runs again whenever a run ends, this panel's or another's", () => {
    // Asked once as the form came, the list missed the run a cancel had just
    // stopped: the extension kept it a moment after.
    renderHook(() => useForgeForm());
    mockPostMessage.mockClear();

    act(() => {
      simulateResponse(
        'forge:execute:error',
        { message: 'Forge execution was aborted by user request.' },
        'wv-run-cancelled',
      );
    });
    act(() => {
      simulateResponse('forge:execute:response', { result: SOQL_RUN }, 'wv-run-other-panel');
    });

    expect(sentTypes()).toEqual(['forge:history:list', 'forge:history:list']);
  });

  it('asks nothing more while a run only reports its progress', () => {
    renderHook(() => useForgeForm());
    mockPostMessage.mockClear();

    act(() => {
      simulateResponse('forge:progress', { objectName: 'Account', status: 'done' }, 'wv-run');
    });

    expect(sentTypes()).toEqual([]);
  });

  it('exposes the entries the reply carried, newest first', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      replyTo('forge:history:list', 'forge:history:list:response', {
        history: [RECORD_RUN, SOQL_RUN, LEGACY_RUN],
      });
    });

    expect(result.current.runHistory.map((entry) => entry.forgeId)).toEqual([
      'forge-2026-03-01-a',
      'forge-2026-02-14-b',
      'forge-2025-11-30-c',
    ]);
    // The whole entry survives the trip — the graph is what a re-run displays.
    expect(result.current.runHistory[0].graph.nodes).toHaveLength(3);
    expect(result.current.runHistory[0].errors?.[0].samples[0].messages[0]).toContain(
      'REQUIRED_FIELD_MISSING',
    );
  });

  it('exposes the older runs the reply carried, and none when it carried none', () => {
    const { result } = renderHook(() => useForgeForm());
    expect(result.current.olderRuns).toEqual([]);
    const older = {
      forgeId: 'forge-older',
      targetOrgId: 'org-dev',
      timestamp: '2026-08-01T09:00:00.000Z',
      duration: 1_000,
      status: 'success' as const,
      objects: [{ objectApiName: 'Account', ids: ['001000000000001AAA'] }],
      linked: 0,
    };

    act(() => {
      replyTo('forge:history:list', 'forge:history:list:response', {
        history: [RECORD_RUN],
        olderRuns: [older],
      });
    });

    expect(result.current.olderRuns).toEqual([older]);
  });

  it('refills every form field from a stored record-mode config', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.applyHistoryConfig(RECORD_RUN.config!);
    });

    expect(result.current.inputMode).toBe('record');
    expect(result.current.recordId).toBe('0011t00000AbCdEAAV');
    expect(result.current.depth).toBe('custom');
    expect(result.current.customDepth).toBe(4);
    expect(result.current.anonymize).toBe(true);
    expect(result.current.skipEmpty).toBe(true);
    expect(result.current.expandOrphanParents).toBe(true);
    expect(result.current.recordLimit).toBe('100');
  });

  it('puts back a stored run’s choice to keep the contact points, and neutralizes them for one that made none', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.applyHistoryConfig({ ...RECORD_RUN.config!, keepContactPoints: true });
    });
    expect(result.current.keepContactPoints).toBe(true);

    // Recorded before the choice existed: replayed as every new run goes.
    act(() => {
      result.current.applyHistoryConfig(SOQL_RUN.config!);
    });
    expect(result.current.keepContactPoints).toBe(false);
  });

  it('clears the fields of the modes the stored run did not use', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.handleRecordIdChange('0019999999999999AAA');
    });
    act(() => {
      result.current.applyHistoryConfig(SOQL_RUN.config!);
    });

    expect(result.current.inputMode).toBe('soql');
    expect(result.current.soqlQuery).toBe('SELECT Id, Name FROM Account');
    expect(result.current.recordId).toBe('');
  });

  it('opens a stored AI run on the record tab, which cannot discover without an id', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
    });
    act(() => {
      result.current.applyHistoryConfig({
        ...SOQL_RUN.config!,
        inputMode: 'ai',
        soqlQuery: undefined,
        aiPrompt: 'clone the pipeline',
      });
    });

    // A stored AI run carries a prompt, not the query it ran: reopening it on
    // the AI tab would mean sending the prompt to the model again.
    expect(result.current.inputMode).toBe('record');
    expect(result.current.soqlQuery).toBe('');
    expect(result.current.canDiscover).toBe(false);
  });

  it('puts a clone of the whole org a stored run brings back under the ALL chip, which discovers the org alone', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
    });
    act(() => {
      result.current.applyHistoryConfig({
        ...SOQL_RUN.config!,
        inputMode: 'org',
        depth: 'all',
        soqlQuery: undefined,
      });
    });

    expect(result.current.depth).toBe('all');
    expect(result.current.wholeOrg).toBe(true);
    // No tab starts it: the Record tab is shown, empty, under the chip.
    expect(result.current.inputMode).toBe('record');
    expect(result.current.recordId).toBe('');
    expect(result.current.canDiscover).toBe(true);
    // Run from Review alone.
    expect(result.current.canCloneDirectly).toBe(false);
  });

  it("does not let the AI mode discover from the SOQL tab's query", () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
      result.current.setSoqlQuery('SELECT Id FROM Account');
    });
    act(() => {
      result.current.setInputMode('ai');
    });

    expect(result.current.canDiscover).toBe(false);
  });

  it('leaves the org pair alone — a replay re-picks its orgs', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
    });
    act(() => {
      result.current.applyHistoryConfig(RECORD_RUN.config!);
    });

    expect(result.current.sourceOrgId).toBe('org-src');
    expect(result.current.targetOrgId).toBe('org-tgt');
  });

  it('rebuilds the discover config the stored run was produced from', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.applyHistoryConfig(RECORD_RUN.config!);
    });
    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
    });
    act(() => {
      result.current.handleDiscover();
    });

    const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
    expect(config).toMatchObject({
      ...RECORD_RUN.config,
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
    });
  });

  it('sends a one-record clone on Smart with no cap on each object', () => {
    // Smart sized a cap from the root object's whole table: a clone of an
    // account with 250 cases went out at 100 per object, read in no order.
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
      result.current.handleRecordIdChange('001000000000123AAA');
    });
    expect(result.current.recordLimit).toBe('smart');
    expect(result.current.recordLimitValue).toBeUndefined();
    act(() => {
      result.current.handleDiscover();
    });

    const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
    expect(config.recordId).toBe('001000000000123AAA');
    expect(config.maxRecordsPerObject).toBeUndefined();
  });

  it('anonymizes by default in the mode everything, and says the mode in the config it discovers with', () => {
    useAnonymizationModeStore.setState({ setting: 'everything' });
    try {
      const { result } = renderHook(() => useForgeForm());
      expect(result.current.anonymize).toBe(true);
      act(() => {
        result.current.setSourceOrgId('org-src');
        result.current.setTargetOrgId('org-tgt');
        result.current.handleRecordIdChange('001000000000123AAA');
      });
      act(() => {
        result.current.handleDiscover();
      });

      const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
      expect(config).toMatchObject({ anonymizePII: true, anonymizationMode: 'everything' });
    } finally {
      useAnonymizationModeStore.setState({ setting: undefined });
    }
  });

  it('changes nothing in the mode standard: off by default, and no mode in the config', () => {
    useAnonymizationModeStore.setState({ setting: 'standard' });
    try {
      const { result } = renderHook(() => useForgeForm());
      expect(result.current.anonymize).toBe(false);
      act(() => {
        result.current.setSourceOrgId('org-src');
        result.current.setTargetOrgId('org-tgt');
        result.current.handleRecordIdChange('001000000000123AAA');
      });
      act(() => {
        result.current.handleDiscover();
      });

      const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
      expect(config.anonymizePII).toBe(false);
      expect(config).not.toHaveProperty('anonymizationMode');
    } finally {
      useAnonymizationModeStore.setState({ setting: undefined });
    }
  });

  it('puts no cap on Smart for a run from a SOQL query, which clones each record it chooses as one record', () => {
    // It held each object to 100 on Smart, every related object being read
    // from its whole table.
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.setInputMode('soql');
      result.current.setSoqlQuery("SELECT Id FROM Account WHERE Industry = 'X'");
    });

    expect(result.current.recordLimitValue).toBeUndefined();
  });

  it('maps a stored record cap back onto a dropdown option', () => {
    // Every cap the form can produce is a preset, Smart's cap of a SOQL run
    // or a builtin template cap; the SOQL cap of 200 is the one outlier and
    // rounds up, so the replay never clones less than the run it repeats.
    expect(recordLimitOptionFor(undefined)).toBe('all');
    expect(recordLimitOptionFor(10)).toBe('10');
    expect(recordLimitOptionFor(50)).toBe('50');
    expect(recordLimitOptionFor(100)).toBe('100');
    expect(recordLimitOptionFor(500)).toBe('500');
    expect(recordLimitOptionFor(1000)).toBe('1000');
    expect(recordLimitOptionFor(200)).toBe('500');
    expect(recordLimitOptionFor(5000)).toBe('all');
  });

  it('restores the object cap a stored run reached, and the default for one that set none', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.applyHistoryConfig({ ...RECORD_RUN.config!, maxNodes: 350 });
    });
    expect(result.current.maxNodes).toBe(350);

    act(() => {
      result.current.applyHistoryConfig(SOQL_RUN.config!);
    });
    expect(result.current.maxNodes).toBeUndefined();
  });

  it('replays a SOQL run of before 1.81.0 as the records its query chooses, and says so while its query is the one put back', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.applyHistoryConfig(SOQL_RUN.config!);
    });

    // Its cap of 200 comes back as the next option up, no longer held to 200.
    expect(result.current.recordLimit).toBe('500');
    expect(result.current.recordLimitValue).toBe(500);
    expect(result.current.queryBefore181).toBe(true);
    act(() => result.current.setSoqlQuery('SELECT Id FROM Contact'));
    expect(result.current.queryBefore181).toBe(false);
  });
});

describe('useForgeForm WHERE clause the extension refuses', () => {
  const refusedQuery = "SELECT Id FROM Account WHERE Name LIKE '%--%'";

  beforeEach(() => {
    mockPostMessage.mockClear();
    useForgeStore.setState({
      config: null,
      history: [],
      templates: [
        {
          id: 'tpl-soql',
          name: 'Accounts with dashes',
          description: '',
          config: { ...SOQL_RUN.config!, soqlQuery: refusedQuery },
          objectCount: 1,
          recordCount: 0,
          createdAt: '2026-02-14T17:02:00.000Z',
          lastUsedAt: '2026-02-14T17:02:00.000Z',
        },
      ],
    });
    useOrgStore.setState({ selectedOrgId: null });
  });

  it('keeps Discover off for a saved template whose query it would refuse', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
      result.current.setInputMode('template');
      result.current.setSelectedTemplate('tpl-soql');
    });

    expect(result.current.rootQueryIssue).toEqual({ kind: 'where' });
    expect(result.current.canDiscover).toBe(false);
    act(() => result.current.handleDiscover());
    expect(useForgeStore.getState().config).toBeNull();
  });

  it('lets the same template discover once its query is one the extension accepts', () => {
    useForgeStore.setState({
      templates: useForgeStore.getState().templates.map((tpl) => ({
        ...tpl,
        config: { ...tpl.config, soqlQuery: "SELECT Id FROM Account WHERE Name LIKE 'A%'" },
      })),
    });
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
      result.current.setInputMode('template');
      result.current.setSelectedTemplate('tpl-soql');
    });

    expect(result.current.rootQueryIssue).toBeUndefined();
    expect(result.current.canDiscover).toBe(true);
  });
});

// Run for real, a query of every account past --max-roots was refused once
// discovery, the target's automation, its gaps and the preflight had been
// read: 403 requests to the source and 74 to the target, for a refusal the
// read before Discover had already seen coming.
describe('useForgeForm holding Discover for a query that chooses more than a run takes', () => {
  const energy = "SELECT Id FROM Account WHERE Industry = 'Energy'";
  const newest = `${energy} ORDER BY CreatedDate DESC, Id DESC LIMIT 200`;

  beforeEach(() => {
    mockPostMessage.mockClear();
    vi.useFakeTimers();
    useForgeStore.setState({ config: null, history: [] });
    useOrgStore.setState({ selectedOrgId: null });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** What the query chooses, as the extension says it once it has read it. */
  const answerRoots = (soqlQuery: string, chosen: number, more: boolean): void => {
    act(() => {
      vi.advanceTimersByTime(ROOTS_PREVIEW_DELAY_MS);
    });
    act(() =>
      replyTo('forge:previewRoots', 'forge:previewRoots:response', {
        sourceOrgId: 'org-src',
        soqlQuery,
        objectApiName: 'Account',
        cap: 200,
        chosen,
        more,
        requests: 1,
      }),
    );
  };

  it('holds Discover while the query chooses more than a run takes, and lets it go once it takes the newest', () => {
    const { result } = renderHook(() => useForgeForm());
    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
      result.current.setInputMode('soql');
      result.current.setSoqlQuery(energy);
    });
    answerRoots(energy, 200, true);

    expect(result.current.rootsPastTheRun).toBe(true);
    expect(result.current.canDiscover).toBe(false);
    act(() => result.current.handleDiscover());
    expect(sentTypes()).not.toContain('forge:discover');

    act(() => result.current.takeNewest?.(200));
    expect(result.current.soqlQuery).toBe(newest);
    answerRoots(newest, 37, false);

    expect(result.current.rootsPastTheRun).toBe(false);
    expect(result.current.canDiscover).toBe(true);
  });

  it('holds Discover while the query chooses no record, whose run would be refused', () => {
    // Said under the query, it went on all the same, to a Review with
    // nothing left to decide.
    const { result } = renderHook(() => useForgeForm());
    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
      result.current.setInputMode('soql');
      result.current.setSoqlQuery(energy);
    });
    answerRoots(energy, 0, false);

    expect(result.current.rootsNone).toBe(true);
    expect(result.current.canDiscover).toBe(false);

    act(() => result.current.setSoqlQuery(newest));
    answerRoots(newest, 37, false);
    expect(result.current.canDiscover).toBe(true);
  });
});

// Discover was held back alone: Reuse last graph and a starter template's
// quick start still went to a Review of the old graph, its run refused.
describe('the ways to start that skip the discovery, held back as Discover is', () => {
  const RECORD = '0011t00000GoNeAAAV';
  const ENERGY = "SELECT Id FROM Account WHERE Industry = 'Energy'";

  beforeEach(() => {
    mockPostMessage.mockClear();
    vi.useFakeTimers();
    useForgeStore.setState({ config: null, graph: null, history: [RECORD_RUN], templates: [] });
    useOrgStore.setState({ selectedOrgId: null });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The form between two orgs, filled by `fill`, its reads of the source sent. */
  function filled(fill: (form: ReturnType<typeof useForgeForm>) => void) {
    const hook = renderHook(() => useForgeForm());
    act(() => {
      hook.result.current.setSourceOrgId('org-src');
      hook.result.current.setTargetOrgId('org-tgt');
      fill(hook.result.current);
    });
    act(() => void vi.runAllTimers());
    return hook.result;
  }

  /** The source answering that no clone starts from the record. */
  function refuseRecord(code: string): void {
    const answer = {
      code,
      orgName: 'DEV',
      message: '',
      retryable: false,
      objectApiName: 'Profile',
    };
    act(() => replyTo('forge:preview', 'forge:preview:error', answer));
  }

  it.each(['RECORD_NOT_FOUND', 'UNKNOWN_KEY_PREFIX', 'ROOT_NEVER_CLONED'])(
    'reuses no last graph for a record refused as %s, and does for another',
    (code) => {
      const form = filled((f) => f.handleRecordIdChange(RECORD));
      expect(form.current.canReuseLastGraph).toBe(true);

      refuseRecord(code);
      expect(form.current.canDiscover).toBe(false);
      expect(form.current.canReuseLastGraph).toBe(false);
      act(() => form.current.handleReuseLastGraph());
      expect(sentTypes()).not.toContain('forge:plan:request');

      act(() => form.current.handleRecordIdChange('0011t00000ThErEAAV'));
      expect(form.current.canReuseLastGraph).toBe(true);
    },
  );

  it.each([
    ['none', 0, false],
    ['more than a run takes', 200, true],
  ])('reuses no last graph for a query that chooses %s', (_label, chosen, more) => {
    const form = filled((f) => {
      f.setInputMode('soql');
      f.setSoqlQuery(ENERGY);
    });
    act(() =>
      replyTo('forge:previewRoots', 'forge:previewRoots:response', {
        sourceOrgId: 'org-src',
        soqlQuery: ENERGY,
        objectApiName: 'Account',
        cap: 200,
        chosen,
        more,
        requests: 1,
      }),
    );

    expect(form.current.canDiscover).toBe(false);
    expect(form.current.canReuseLastGraph).toBe(false);
  });

  it.each(['RECORD_NOT_FOUND', 'ROOT_NEVER_CLONED'])(
    'quick starts no template from a record refused as %s',
    (code) => {
      const form = filled((f) => {
        f.setInputMode('template');
        f.setSelectedTemplate('builtin:account-360');
        f.handleRecordIdChange(RECORD);
      });
      expect(form.current.canQuickStartTemplate).toBe(true);

      refuseRecord(code);
      expect(form.current.canQuickStartTemplate).toBe(false);
      act(() => form.current.handleQuickStartTemplate());
      expect(useForgeStore.getState().graph).toBeNull();
      expect(sentTypes()).not.toContain('forge:plan:request');
    },
  );
});

describe('useForgeForm reusing the last graph', () => {
  const filteredQuery = "SELECT Id FROM Account WHERE Industry = 'X'";

  /** A saved template holding `soqlQuery`, as the template manager stores it. */
  const soqlTemplate = (soqlQuery: string) => ({
    id: 'tpl-soql',
    name: 'Energy accounts',
    description: '',
    config: { ...SOQL_RUN.config!, soqlQuery },
    objectCount: 1,
    recordCount: 0,
    createdAt: '2026-02-14T17:02:00.000Z',
    lastUsedAt: '2026-02-14T17:02:00.000Z',
  });

  beforeEach(() => {
    mockPostMessage.mockClear();
    useForgeStore.setState({ config: null, graph: null, history: [RECORD_RUN], templates: [] });
    useOrgStore.setState({ selectedOrgId: null });
  });

  it('sends a SOQL query as the records it chooses, with no filter taken from its WHERE', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
      result.current.setInputMode('soql');
      result.current.setSoqlQuery(filteredQuery);
    });
    expect(result.current.canReuseLastGraph).toBe(true);
    act(() => result.current.handleReuseLastGraph());

    expect(useForgeStore.getState().config?.objectSoqlFilters).toBeUndefined();
    const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:plan:request');
    expect(config).toMatchObject({
      inputMode: 'soql',
      soqlQuery: filteredQuery,
      queryScope: 'records',
    });
    expect(config.objectSoqlFilters).toBeUndefined();
  });

  it('reads its personal fields again, and anonymizes those the last run copied as they are', () => {
    // The last run anonymized nothing: its graph selects no field, and the next
    // one, its switch on, replaced none.
    const nodes = GRAPH.nodes.map((node) => ({ ...node, anonymizeFields: [] }));
    useForgeStore.setState({
      history: [
        {
          ...RECORD_RUN,
          graph: { ...GRAPH, nodes },
          config: { ...RECORD_RUN.config!, anonymizePII: false },
        },
      ],
    });
    const { result } = renderHook(() => useForgeForm());
    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
      result.current.setAnonymize(true);
    });
    act(() => result.current.handleReuseLastGraph());

    // No object says it knows its fields: the extension reads them as it plans.
    const { graph: sent } = lastPayload<{ graph: ForgeGraph }>('forge:plan:request');
    expect(sent.nodes.map((n) => [n.fieldCount, n.piiFields])).toEqual(
      GRAPH.nodes.map(() => [0, []]),
    );
    act(() => replyTo('forge:plan:request', 'forge:plan:response', { plan: {}, graph: GRAPH }));

    const read = useForgeStore.getState().graph?.nodes.map((n) => n.anonymizeFields);
    expect(read).toEqual(GRAPH.nodes.map((n) => n.piiFields));
  });

  describe('the personal fields of its run', () => {
    /** What the extension reads of each object as it plans, the mode everything naming one more. */
    const FOUND: Record<string, string[]> = {
      Account: ['Phone', 'Website'],
      Contact: ['Email', 'MobilePhone'],
      Opportunity: [],
    };

    afterEach(() => {
      useAnonymizationModeStore.setState({ setting: undefined });
    });

    /** The plan's answer, as the extension makes it: it reads the objects that say nothing of their fields. */
    const answerPlan = (): void => {
      const { graph, config } = lastPayload<{ graph: ForgeGraph; config: ForgeConfig }>(
        'forge:plan:request',
      );
      const nodes = graph.nodes.map((node) => {
        if (node.fieldCount > 0 || node.piiFields.length > 0) return node;
        const everything = config.anonymizationMode === 'everything';
        const piiFields = [...FOUND[node.objectApiName]!, ...(everything ? ['Name'] : [])];
        return {
          ...node,
          fieldCount: 50,
          piiFields,
          anonymizeFields: config.anonymizePII ? piiFields : [],
        };
      });
      act(() =>
        replyTo('forge:plan:request', 'forge:plan:response', {
          plan: {},
          graph: { ...graph, nodes },
        }),
      );
    };

    /** Reuse the graph of `run` with Anonymize PII on, execute, and read what the run is told to anonymize. */
    const anonymizedAfter = (run: Partial<ForgeExecutionResult>): Array<string[] | undefined> => {
      useForgeStore.setState({
        history: [{ ...RECORD_RUN, sourceOrgId: 'org-src', ...run }],
      });
      const { result } = renderHook(() => useForgeForm());
      act(() => {
        result.current.setSourceOrgId('org-src');
        result.current.setTargetOrgId('org-tgt');
        result.current.setAnonymize(true);
      });
      act(() => result.current.handleReuseLastGraph());
      answerPlan();
      act(() => void startForgeRun());
      const { graph, config } = lastPayload<{ graph: ForgeGraph; config: ForgeConfig }>(
        'forge:execute',
      );
      expect(config.anonymizePII).toBe(true);
      return graph.nodes.map((node) => node.anonymizeFields);
    };

    /** The graph of a run that selected no field. */
    const NOTHING_SELECTED: ForgeGraph = {
      ...GRAPH,
      nodes: GRAPH.nodes.map((node) => ({ ...node, anonymizeFields: [] })),
    };
    const all = [FOUND.Account, FOUND.Contact, FOUND.Opportunity];

    it('are all anonymized after a run that anonymized nothing', () => {
      expect(
        anonymizedAfter({
          graph: NOTHING_SELECTED,
          config: { ...RECORD_RUN.config!, anonymizePII: false },
        }),
      ).toEqual(all);
    });

    it('are all anonymized after a run that said it anonymized and selected none but those the org classifies', () => {
      const [account, ...others] = NOTHING_SELECTED.nodes;
      const nodes = [
        {
          ...account!,
          piiFields: [...account!.piiFields, 'Tier__c'],
          anonymizeFields: ['Tier__c'],
          orgClassified: {
            Tier__c: { complianceGroups: ['GDPR'], classification: 'PII' as const },
          },
        },
        ...others,
      ];

      expect(
        anonymizedAfter({
          graph: { ...GRAPH, nodes, classification: { requests: 1, refused: [] } },
        }),
      ).toEqual(all);
    });

    it('are read again for a run that anonymizes everything after a standard one', () => {
      useAnonymizationModeStore.setState({ setting: 'everything' });

      expect(anonymizedAfter({})).toEqual(all.map((fields) => [...fields!, 'Name']));
    });

    it('are all anonymized after a run in the mode everything that does not say who left some, which Review names', () => {
      useAnonymizationModeStore.setState({ setting: 'everything' });
      const config = { ...RECORD_RUN.config!, anonymizationMode: 'everything' as const };

      expect(anonymizedAfter({ config })).toEqual(all.map((fields) => [...fields!, 'Name']));
      expect(useForgeStore.getState().leftUnsaid).toEqual({ Account: ['Website'] });
    });

    it('keep out those unticked for a run in the mode everything that says they were', () => {
      useAnonymizationModeStore.setState({ setting: 'everything' });
      const config = { ...RECORD_RUN.config!, anonymizationMode: 'everything' as const };

      expect(anonymizedAfter({ config, graph: { ...GRAPH, leftAsChosen: true } })[0]).toEqual([
        'Phone',
        'Name',
      ]);
      expect(useForgeStore.getState().leftUnsaid).toEqual({});
    });

    it('are those of the org the graph was taken again for, whichever plan is answered last', () => {
      useForgeStore.setState({ history: [{ ...RECORD_RUN, sourceOrgId: 'org-other' }] });
      const { result } = renderHook(() => useForgeForm());
      act(() => {
        result.current.setTargetOrgId('org-tgt');
        result.current.setAnonymize(true);
      });
      const planOf = (org: string): { id: string; graph: ForgeGraph } => {
        act(() => result.current.setSourceOrgId(org));
        act(() => result.current.handleReuseLastGraph());
        const { id, payload } = lastSent<{ graph: ForgeGraph }>('forge:plan:request');
        return { id, graph: payload.graph };
      };
      const answer = (asked: { id: string; graph: ForgeGraph }, field: string): void => {
        const nodes = asked.graph.nodes.map((node) => ({
          ...node,
          piiFields: [field],
          anonymizeFields: [field],
        }));
        act(() =>
          simulateResponse(
            'forge:plan:response',
            { plan: {}, graph: { ...asked.graph, nodes } },
            asked.id,
          ),
        );
      };

      const first = planOf('org-a');
      act(() => useForgeStore.getState().setPhase('input'));
      const second = planOf('org-b');
      answer(first, 'Badge__c');
      expect(useForgeStore.getState().plan).toBeNull();
      answer(second, 'Private_Phone__c');
      answer(first, 'Badge__c');

      expect(useForgeStore.getState().graph?.nodes.map((node) => node.anonymizeFields)).toEqual(
        GRAPH.nodes.map(() => ['Private_Phone__c']),
      );
    });

    it('are read again from another source org than the run’s', () => {
      expect(anonymizedAfter({ sourceOrgId: 'org-other' })).toEqual(all);
    });

    it('keep out those unticked for a run of the same org in the same mode', () => {
      expect(anonymizedAfter({})).toEqual([['Phone'], FOUND.Contact, FOUND.Opportunity]);
    });
  });

  it('lets go of what a template chose of the personal fields, which this run does not take', () => {
    // Kept, Review credited the template with the fields the last run had unticked.
    const contact = {
      ...GRAPH.nodes[0]!,
      objectApiName: 'Contact',
      piiFields: ['LastName', 'Phone'],
      anonymizeFields: ['LastName'],
    };
    useForgeStore.setState({
      history: [
        {
          ...RECORD_RUN,
          sourceOrgId: 'org-src',
          graph: { ...GRAPH, nodes: [contact] },
          config: { ...RECORD_RUN.config!, anonymizePII: true },
        },
      ],
    });
    const { result } = renderHook(() => useForgeForm());
    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
      result.current.setAnonymize(true);
      const store = useForgeStore.getState();
      store.setAnonymizeFieldChoices(
        [{ objectApiName: 'Contact', fieldNames: ['Email'] }],
        'standard',
        'Weekly accounts',
      );
      store.setAnonymizationPresetId('preset:gdpr-default');
    });
    act(() => result.current.handleReuseLastGraph());

    const state = useForgeStore.getState();
    expect(state.leftAsReadAgain).toEqual({ Contact: ['Phone'] });
    expect([
      state.anonymizeChoicesFrom,
      state.anonymizeChoicesOf,
      state.anonymizeFieldChoices,
      state.anonymizationPresetId,
    ]).toEqual([null, null, null, '']);
  });

  it('waits for the personal fields the plan brings, as a starter template does', () => {
    const { result } = renderHook(() => useForgeForm());
    const waits = (): boolean | undefined => useForgeStore.getState().personalFieldsRead?.reading;
    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
    });
    act(() => result.current.handleReuseLastGraph());
    expect(waits()).toBe(true);
    act(() => replyTo('forge:plan:request', 'forge:plan:response', { plan: {}, graph: GRAPH }));
    expect(waits()).toBe(false);

    act(() => {
      result.current.setInputMode('template');
      result.current.setSelectedTemplate('builtin:account-360');
      result.current.handleRecordIdChange('001AB00000ABCDEFGH');
    });
    act(() => result.current.handleQuickStartTemplate());
    expect(waits()).toBe(true);
    act(() =>
      replyTo('forge:plan:request', 'forge:plan:response', {
        plan: {},
        personalFieldsNotRead: ['Contact'],
      }),
    );
    expect(useForgeStore.getState().personalFieldsRead).toEqual({
      reading: false,
      notRead: ['Contact'],
    });
  });

  it('reuses it for an AI draft only once the draft passed its check', () => {
    const { result } = renderHook(() => useForgeForm());
    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
      result.current.setInputMode('ai');
      result.current.ai.setDraft(filteredQuery);
    });
    // Skipping discovery does not skip the check: the draft's WHERE clause is
    // the run's filter.
    expect(result.current.canReuseLastGraph).toBe(false);

    act(() => result.current.ai.recheck());
    act(() => {
      replyTo('ai:forge-plan', 'ai:forge-plan:response', {
        success: true,
        soql: filteredQuery,
        rootObject: 'Account',
        rootLabel: 'Account',
        fieldsChecked: 2,
        problems: [],
      });
    });

    expect(result.current.canReuseLastGraph).toBe(true);
    act(() => result.current.handleReuseLastGraph());
    const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:plan:request');
    expect(config).toMatchObject({
      inputMode: 'soql',
      soqlQuery: filteredQuery,
      queryScope: 'records',
    });
  });

  it("sends a saved template's query as the records it chooses, a template of before 1.81.0 included, and says so", () => {
    useForgeStore.setState({ templates: [soqlTemplate(filteredQuery)] });
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
      result.current.setInputMode('template');
      result.current.setSelectedTemplate('tpl-soql');
      result.current.setRecordLimit('all');
    });
    // Each record it chooses is cloned as one record is: no cap on All.
    expect(result.current.recordLimitValue).toBeUndefined();
    expect(result.current.queryBefore181).toBe(true);
    act(() => result.current.handleReuseLastGraph());

    const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:plan:request');
    expect(config).toMatchObject({
      inputMode: 'soql',
      soqlQuery: filteredQuery,
      queryScope: 'records',
    });
    expect(config.objectSoqlFilters).toBeUndefined();
    expect(config.maxRecordsPerObject).toBeUndefined();
    expect(config.templateId).toBeUndefined();
  });

  it('offers no reuse for a saved template whose query the extension would refuse', () => {
    useForgeStore.setState({
      templates: [soqlTemplate("SELECT Id FROM Account WHERE Name LIKE '%--%'")],
    });
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
      result.current.setInputMode('template');
      result.current.setSelectedTemplate('tpl-soql');
    });

    expect(result.current.canReuseLastGraph).toBe(false);
    act(() => result.current.handleReuseLastGraph());
    expect(sentTypes()).not.toContain('forge:plan:request');
  });
});

describe('a built-in template clones from a record', () => {
  // The form opens on the last run's configuration, its record included.
  beforeEach(() => {
    mockPostMessage.mockClear();
    useForgeStore.setState({ config: null, history: [], templates: [] });
    useOrgStore.setState({ selectedOrgId: null });
  });

  it('will not start without one', () => {
    // The templates promise "Clone an Account with its Contacts…". Without a
    // root record the executor's scoped path never activates, so the run
    // cloned whole tables into the target org instead of one record's graph.
    const { result } = renderHook(() => useForgeForm());
    act(() => {
      result.current.setInputMode('template');
      result.current.setSelectedTemplate('builtin:account-360');
      result.current.setSourceOrgId('src');
      result.current.setTargetOrgId('tgt');
    });
    expect(result.current.canQuickStartTemplate).toBe(false);
    expect(result.current.canDiscover).toBe(false);
  });

  it('runs as the record mode it declares, carrying the record', () => {
    const { result } = renderHook(() => useForgeForm());
    act(() => {
      result.current.setInputMode('template');
      result.current.setSelectedTemplate('builtin:account-360');
      result.current.setSourceOrgId('src');
      result.current.setTargetOrgId('tgt');
      result.current.handleRecordIdChange('001AB00000ABCDEFGH');
    });
    expect(result.current.canQuickStartTemplate).toBe(true);
    expect(result.current.canDiscover).toBe(true);

    mockPostMessage.mockClear();
    act(() => {
      result.current.handleDiscover();
    });
    const discover = mockPostMessage.mock.calls
      .map(([envelope]) => (envelope as { payload?: Record<string, unknown> })?.payload)
      .find((m) => (m as { type?: string })?.type === 'forge:discover') as
      | { payload: { config: { inputMode: string; recordId?: string } } }
      | undefined;
    expect(discover, 'no forge:discover was sent').toBeDefined();
    expect(discover?.payload.config.inputMode).toBe('record');
    expect(discover?.payload.config.recordId).toBe('001AB00000ABCDEFGH');
  });
});

describe('applying a saved template', () => {
  const TEMPLATE: ForgeTemplate = {
    id: 'tpl-weekly',
    name: 'Weekly accounts',
    description: '',
    config: {
      inputMode: 'record',
      recordId: '0011t00000AbCdEAAV',
      depth: 'custom',
      customDepth: 4,
      maxNodes: 350,
      anonymizePII: true,
      skipEmpty: true,
      expandOrphanParents: true,
      maxRecordsPerObject: 500,
      batchSize: 'auto',
    },
    targetOrgId: 'org-tgt',
    anonymization: { presetId: 'preset:gdpr-default', rules: { email: 'hash', phone: 'redact' } },
    objectCount: 3,
    recordCount: 474,
    createdAt: '2026-03-01T09:24:00.000Z',
    lastUsedAt: '2026-03-01T09:24:00.000Z',
  };

  const TARGET = { id: 'org-tgt', alias: 'dev', username: 'dev@example.com' } as SalesforceOrg;

  beforeEach(() => {
    mockPostMessage.mockClear();
    useForgeStore.getState().reset();
    useForgeStore.getState().setTemplates([TEMPLATE]);
    useOrgStore.setState({ selectedOrgId: null, orgs: [TARGET] });
  });

  it('selects it and puts its depth, caps and toggles in the form', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.applyTemplate({ ...TEMPLATE, targetOrgId: undefined });
    });

    expect(result.current.inputMode).toBe('template');
    expect(result.current.selectedTemplate).toBe('tpl-weekly');
    expect(result.current.depth).toBe('custom');
    expect(result.current.customDepth).toBe(4);
    expect(result.current.maxNodes).toBe(350);
    expect(result.current.anonymize).toBe(true);
    expect(result.current.skipEmpty).toBe(true);
    expect(result.current.expandOrphanParents).toBe(true);
    expect(result.current.recordLimit).toBe('500');
  });

  it('sets the target org it wrote to when that org is connected here', () => {
    const { result } = renderHook(() => useForgeForm());
    let outcome = '';

    act(() => {
      outcome = result.current.applyTemplate(TEMPLATE);
    });

    expect(outcome).toBe('set');
    expect(result.current.targetOrgId).toBe('org-tgt');
  });

  it('leaves the target as it is when that org is not connected here', () => {
    useOrgStore.setState({ orgs: [] });
    const { result } = renderHook(() => useForgeForm());
    act(() => {
      result.current.setTargetOrgId('org-picked');
    });
    let outcome = '';

    act(() => {
      outcome = result.current.applyTemplate(TEMPLATE);
    });

    expect(outcome).toBe('missing');
    expect(result.current.targetOrgId).toBe('org-picked');
  });

  it('brings back the anonymization it was saved with', () => {
    const { result } = renderHook(() => useForgeForm());

    act(() => {
      result.current.applyTemplate(TEMPLATE);
    });

    const state = useForgeStore.getState();
    expect(state.anonymizationPresetId).toBe('preset:gdpr-default');
    expect(state.anonymizationRules).toMatchObject({
      email: 'hash',
      phone: 'redact',
      name: 'fake',
    });
  });

  it('lets what it chose of the personal fields go once a starter template or a past run replaces it', () => {
    const { result } = renderHook(() => useForgeForm());
    const anonymizing: ForgeTemplate = {
      ...TEMPLATE,
      anonymization: {
        ...TEMPLATE.anonymization!,
        fields: [{ objectApiName: 'Contact', fieldNames: ['LastName'] }],
      },
    };
    const chosen = (): unknown[] => {
      const state = useForgeStore.getState();
      return [state.anonymizeChoicesFrom, state.anonymizeFieldChoices, state.anonymizationPresetId];
    };
    act(() => void result.current.applyTemplate(anonymizing));
    expect(chosen()).toEqual([
      'Weekly accounts',
      [{ objectApiName: 'Contact', fieldNames: ['LastName'] }],
      'preset:gdpr-default',
    ]);

    act(() => result.current.selectStarterTemplate('builtin:account-360'));
    expect(result.current.selectedTemplate).toBe('builtin:account-360');
    expect(chosen()).toEqual([null, null, '']);

    act(() => void result.current.applyTemplate(anonymizing));
    act(() => result.current.applyHistoryConfig({ ...TEMPLATE.config }));
    expect(chosen()).toEqual([null, null, '']);
  });

  it('discovers its input with its options, from the source picked now', () => {
    const { result } = renderHook(() => useForgeForm());
    act(() => {
      result.current.setSourceOrgId('org-src');
    });
    act(() => {
      result.current.applyTemplate(TEMPLATE);
    });
    act(() => {
      result.current.handleDiscover();
    });

    const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
    expect(config).toMatchObject({
      inputMode: 'record',
      recordId: '0011t00000AbCdEAAV',
      depth: 'custom',
      customDepth: 4,
      maxNodes: 350,
      anonymizePII: true,
      skipEmpty: true,
      expandOrphanParents: true,
      keepContactPoints: false,
      maxRecordsPerObject: 500,
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
    });
  });

  it('carries its choice to keep the contact points into the form, and into the run it discovers', () => {
    const { result } = renderHook(() => useForgeForm());
    act(() => {
      result.current.setSourceOrgId('org-src');
    });
    act(() => {
      result.current.applyTemplate({
        ...TEMPLATE,
        config: { ...TEMPLATE.config, keepContactPoints: true },
      });
    });

    expect(result.current.keepContactPoints).toBe(true);
    act(() => {
      result.current.handleDiscover();
    });
    const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
    expect(config.keepContactPoints).toBe(true);
  });

  describe('what the form does not show', () => {
    const DECIDED: ForgeTemplate = {
      ...TEMPLATE,
      config: {
        ...TEMPLATE.config,
        excludedObjects: ['Task'],
        picklistValueMappings: [
          { object: 'Case', field: 'Reason__c', recordType: 'Claim', from: 'Other', to: 'General' },
        ],
        recordTypeMappings: [{ object: 'Case', from: 'Old_RT', to: null }],
        defaultValues: [{ object: 'Account', field: 'Region__c', value: 'EMEA' }],
        truncateFields: [{ object: 'Contact', field: 'Description' }],
        ignoredGaps: ['validation_rule|Contact|||Phone_Format'],
        fieldExclusions: { Contact: ['Fax'] },
        fieldMappings: { Account: { Region__c: 'Region__pc' } },
      },
      anonymization: {
        rules: { email: 'hash' },
        fields: [{ objectApiName: 'Contact', fieldNames: ['Email'] }],
      },
      files: { maxFileSizeMB: 20 },
    };

    /** Apply `template`, from the source picked now, and run `start`. */
    function applyThen(
      template: ForgeTemplate,
      start: (form: ReturnType<typeof useForgeForm>) => void,
    ): void {
      const { result } = renderHook(() => useForgeForm());
      act(() => result.current.setSourceOrgId('org-src'));
      act(() => {
        result.current.applyTemplate(template);
      });
      act(() => start(result.current));
    }

    it('sends a template’s decisions, objects left out, exclusions and mappings with its Discover', () => {
      applyThen(DECIDED, (form) => form.handleDiscover());

      const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
      expect(config).toMatchObject({
        excludedObjects: ['Task'],
        picklistValueMappings: DECIDED.config.picklistValueMappings,
        recordTypeMappings: DECIDED.config.recordTypeMappings,
        defaultValues: DECIDED.config.defaultValues,
        truncateFields: DECIDED.config.truncateFields,
        ignoredGaps: DECIDED.config.ignoredGaps,
        fieldExclusions: { Contact: ['Fax'] },
        fieldMappings: { Account: { Region__c: 'Region__pc' } },
      });
      // The run the store holds is the one Execute, Retry and Clone directly send.
      expect(useForgeStore.getState().config).toMatchObject({ excludedObjects: ['Task'] });
    });

    it('sends them with a Clone directly too, which copies no file, as it never did', () => {
      applyThen(DECIDED, (form) => form.handleCloneDirectly());

      const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
      expect(config.defaultValues).toEqual(DECIDED.config.defaultValues);
      expect(useForgeStore.getState().directDiscoveryId).not.toBeNull();
      expect(useForgeStore.getState().fileCopy.enabled).toBe(false);
    });

    it('puts its file copy on the run it discovers, to be accepted again', () => {
      applyThen(DECIDED, (form) => form.handleDiscover());

      expect(useForgeStore.getState().fileCopy).toEqual({
        enabled: true,
        maxFileSizeMB: 20,
        acceptedAsIs: false,
      });
    });

    it('says to the plan of a run that skips discovery that it copies the files', () => {
      useForgeStore.setState({ history: [SOQL_RUN] });
      applyThen(DECIDED, (form) => form.handleReuseLastGraph());

      expect(lastPayload<{ files?: boolean }>('forge:plan:request').files).toBe(true);
    });

    // A whole org's files go only once Review's option is ticked for it.
    it('puts no file copy on a clone of the whole org picked after it', () => {
      const { result } = renderHook(() => useForgeForm());
      act(() => result.current.setSourceOrgId('org-src'));
      act(() => result.current.setTargetOrgId('org-tgt'));
      act(() => {
        result.current.applyTemplate(DECIDED);
      });
      act(() => result.current.setDepth('all'));
      act(() => result.current.handleDiscover());

      const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
      expect(config).toMatchObject({ inputMode: 'org', depth: 'all' });
      expect(useForgeStore.getState().fileCopy.enabled).toBe(false);
    });

    it('keeps its anonymized fields for the graph its discovery answers with', () => {
      applyThen(DECIDED, () => undefined);

      expect(useForgeStore.getState().anonymizeFieldChoices).toEqual([
        { objectApiName: 'Contact', fieldNames: ['Email'] },
      ]);
      expect(useForgeStore.getState().anonymizeChoicesOf).toBe('standard');
    });

    it('keeps with them the mode the template was saved in', () => {
      const saved = {
        ...DECIDED,
        config: {
          ...DECIDED.config,
          anonymizePII: true,
          anonymizationMode: 'everything' as const,
        },
        anonymization: {
          rules: {},
          fields: [{ objectApiName: 'Contact', fieldNames: ['Email'], asRead: [] }],
        },
      };
      applyThen(saved, () => undefined);

      expect(useForgeStore.getState().anonymizeChoicesOf).toBe('everything');
    });

    it('keeps its name for Review once the question it meets is answered “everything”, which sets its fields aside', async () => {
      // Applied while the setting is still "ask", it said nothing, and its
      // list of fields then went without a word.
      useAnonymizationModeStore.setState({ setting: 'ask' });
      onTestFinished(() => useAnonymizationModeStore.setState({ setting: undefined }));
      const answer = async (
        type: string,
        asked: string,
        payload: Record<string, unknown>,
      ): Promise<void> => {
        const messages = mockPostMessage.mock.calls.map(
          ([sent]) => (sent as { payload: BaseMessage }).payload,
        );
        const { id } = messages.filter((message) => message.type === asked).at(-1)!;
        const data = { id: `ext-${type}`, type, timestamp: 0, correlationId: id, payload };
        await act(async () => {
          window.dispatchEvent(new MessageEvent('message', { data }));
        });
      };
      const setAside = (): string | null => useForgeStore.getState().templateSetAside;

      applyThen({ ...DECIDED, name: 'Open cases' }, (form) => form.handleDiscover());
      await answer('anonymization:mode:ask:response', 'anonymization:mode:ask', {
        mode: 'everything',
        setting: 'everything',
      });
      expect(setAside()).toBeNull();
      await answer('forge:discover:response', 'forge:discover', { graph: GRAPH });

      expect(setAside()).toBe('Open cases');
    });

    it.each([
      ['a standard run are set aside', undefined, true, ['Email', 'MobilePhone', 'LastName']],
      ['a run of that mode are kept', 'everything' as const, true, ['Email']],
      [
        'one of that mode that does not say what it left are set aside',
        'everything' as const,
        false,
        ['Email', 'MobilePhone', 'LastName'],
      ],
    ])(
      'in a run that anonymizes everything, its preset and fields chosen in %s',
      (_label, anonymizationMode, says, expected) => {
        useAnonymizationModeStore.setState({ setting: 'everything' });
        onTestFinished(() => useAnonymizationModeStore.setState({ setting: undefined }));
        const found = ['Email', 'MobilePhone', 'LastName'];
        const saved: ForgeTemplate = {
          ...DECIDED,
          config: {
            ...DECIDED.config,
            anonymizePII: true,
            ...(anonymizationMode ? { anonymizationMode } : {}),
          },
          anonymization: {
            rules: { email: 'hash' },
            fields: [
              {
                objectApiName: 'Contact',
                fieldNames: ['Email'],
                ...(says ? { asRead: ['MobilePhone', 'LastName'] } : {}),
              },
            ],
            presetId: 'preset:gdpr-default',
          },
        };
        const discovered: ForgeGraph = {
          ...GRAPH,
          nodes: [{ ...GRAPH.nodes[1]!, piiFields: found, anonymizeFields: found }],
        };

        // Never left for Review, whose list of fields is where they could be seen.
        applyThen(saved, (form) => form.handleCloneDirectly());
        act(() => replyTo('forge:discover', 'forge:discover:response', { graph: discovered }));
        act(() =>
          replyTo('forge:classification:request', 'forge:classification:response', {
            objects: [],
            requests: 1,
            refused: [],
          }),
        );

        const { graph, config } = lastPayload<{ graph: ForgeGraph; config: ForgeConfig }>(
          'forge:execute',
        );
        expect(config.anonymizationMode).toBe('everything');
        expect(graph.nodes[0]?.anonymizeFields).toEqual(expected);
      },
    );

    it('sends a past run’s decisions with its replay, and drops a template’s fields and files', () => {
      const { result } = renderHook(() => useForgeForm());
      act(() => result.current.setSourceOrgId('org-src'));
      act(() => result.current.setTargetOrgId('org-tgt'));
      act(() => {
        result.current.applyTemplate(DECIDED);
      });
      act(() =>
        result.current.applyHistoryConfig({
          ...RECORD_RUN.config!,
          excludedObjects: ['Event'],
        }),
      );
      act(() => result.current.handleDiscover());

      const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
      expect(config.excludedObjects).toEqual(['Event']);
      expect(config).not.toHaveProperty('picklistValueMappings');
      expect(useForgeStore.getState().anonymizeFieldChoices).toBeNull();
      expect(useForgeStore.getState().fileCopy.enabled).toBe(false);
    });

    it('keeps the decisions of the run the store holds when the form comes back to it', () => {
      useForgeStore.getState().setConfig({
        ...TEMPLATE.config,
        sourceOrgId: 'org-src',
        targetOrgId: 'org-tgt',
        ignoredGaps: ['api_budget|Account|||'],
      });
      const { result } = renderHook(() => useForgeForm());
      act(() => result.current.setSourceOrgId('org-src'));
      act(() => result.current.setTargetOrgId('org-tgt'));
      act(() => result.current.handleDiscover());

      const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
      expect(config.ignoredGaps).toEqual(['api_budget|Account|||']);
    });
  });
});

describe('cloning directly', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useForgeStore.getState().reset();
    useOrgStore.setState({ selectedOrgId: null });
  });

  /** A record run from the source org to `target`, as the Record tab sets it. */
  function recordRun(
    result: { current: ReturnType<typeof useForgeForm> },
    target = 'org-tgt',
  ): void {
    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId(target);
      result.current.handleRecordIdChange('001AB00000ABCDEFGH');
    });
  }

  it('discovers with the config Discover sends, and waits on it to start the run', () => {
    const { result } = renderHook(() => useForgeForm());
    recordRun(result);

    act(() => result.current.handleDiscover());
    const discovered = lastPayload<{ config: Record<string, unknown> }>('forge:discover').config;
    act(() => result.current.handleCloneDirectly());
    const direct = lastPayload<{ config: Record<string, unknown> }>('forge:discover').config;

    expect(direct).toEqual(discovered);
    // Waited on by its request: only the answer to this discovery starts the run.
    const requests = mockPostMessage.mock.calls
      .map((call) => (call[0] as { payload: BaseMessage }).payload)
      .filter((message) => message.type === 'forge:discover');
    expect(useForgeStore.getState().directDiscoveryId).toBe(requests[requests.length - 1].id);
    expect(useForgeStore.getState().phase).toBe('discovery');
  });

  it('leaves no Clone directly waiting behind a plain Discover', () => {
    const { result } = renderHook(() => useForgeForm());
    recordRun(result);

    act(() => result.current.handleCloneDirectly());
    act(() => result.current.handleDiscover());

    expect(useForgeStore.getState().directDiscoveryId).toBeNull();
  });

  it('starts nothing between two orgs that are one, as Discover does not', () => {
    const { result } = renderHook(() => useForgeForm());
    recordRun(result, 'org-src');

    act(() => result.current.handleCloneDirectly());

    expect(sentTypes()).not.toContain('forge:discover');
    expect(useForgeStore.getState().directDiscoveryId).toBeNull();
  });
});

describe('a sample of the whole org, chosen on the form', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useForgeStore.getState().reset();
    useOrgStore.setState({ selectedOrgId: null });
  });

  /** The form between two orgs, on ALL. */
  function wholeOrg(): { current: ReturnType<typeof useForgeForm> } {
    const { result } = renderHook(() => useForgeForm());
    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
    });
    act(() => result.current.setDepth('all'));
    return result;
  }

  it('copies every record unless a sample is asked for: never imposed', () => {
    const result = wholeOrg();
    expect(result.current.sampled).toBe(false);

    act(() => result.current.handleDiscover());

    const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
    expect(config).toMatchObject({ inputMode: 'org', depth: 'all' });
    expect(config).not.toHaveProperty('sample');
  });

  it('sends a sample at its defaults once A sample that fits is chosen', () => {
    const result = wholeOrg();

    act(() => result.current.setSampled(true));
    act(() => result.current.handleDiscover());

    expect(result.current.sampled).toBe(true);
    const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
    expect(config.sample).toEqual({});
  });

  it('sends no sample with a depth that walks from a root, whatever was chosen under ALL', () => {
    const result = wholeOrg();
    act(() => result.current.setSampled(true));
    act(() => result.current.setDepth('direct'));
    act(() => result.current.handleRecordIdChange('001AB00000ABCDEFGH'));

    act(() => result.current.handleDiscover());

    expect(result.current.sampled).toBe(false);
    const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
    expect(config).not.toHaveProperty('sample');
  });

  it('brings a past run’s sample back with its options, never a plan or a bound on its records', () => {
    const { result } = renderHook(() => useForgeForm());
    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
    });
    act(() =>
      result.current.applyHistoryConfig({
        inputMode: 'org',
        depth: 'all',
        anonymizePII: true,
        skipEmpty: false,
        batchSize: 'auto',
        sample: {
          seed: 7,
          draw: 'recent',
          withinMB: 2,
          maxTotal: 500,
          plan: '/plans/abc',
        },
      }),
    );
    act(() => result.current.handleDiscover());

    expect(result.current.sampled).toBe(true);
    const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
    // Drawn again with the same options: the panel names no plan, and bounds
    // a sample by the storage it takes, not by its records.
    expect(config.sample).toEqual({ seed: 7, draw: 'recent', withinMB: 2 });
  });

  it('keeps the sample of the run the store holds as the form comes back to it', () => {
    useForgeStore.getState().setConfig({
      inputMode: 'org',
      depth: 'all',
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
      sample: { seed: 3, parents: 'required' },
    });
    const { result } = renderHook(() => useForgeForm());

    expect(result.current.wholeOrg).toBe(true);
    expect(result.current.sampled).toBe(true);
    // This machine lists no org here: they are picked again.
    act(() => {
      result.current.setSourceOrgId('org-src');
      result.current.setTargetOrgId('org-tgt');
    });
    act(() => result.current.handleDiscover());
    const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
    expect(config.sample).toEqual({ seed: 3, parents: 'required' });
  });

  it('copies every record again once Every record is chosen', () => {
    const result = wholeOrg();
    act(() => result.current.setSampled(true));
    act(() => result.current.setSampled(false));

    act(() => result.current.handleDiscover());

    const { config } = lastPayload<{ config: Record<string, unknown> }>('forge:discover');
    expect(config).not.toHaveProperty('sample');
  });
});
