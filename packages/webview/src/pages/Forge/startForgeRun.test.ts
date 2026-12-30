import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ForgeConfig, ForgeGraph } from '@sandforge/shared';
import { useForgeStore } from '../../stores/useForgeStore';
import { startForgeRun } from './startForgeRun';
import { keyboardOn, nextScreenTakesTheKeyboard } from '../../test/keyboardFocus';

const mockSendBridgeMessage = vi.fn((type: string, payload?: unknown) => {
  void payload;
  return type === 'forge:execute' ? 'wv-run-1' : 'wv-other';
});
vi.mock('../../bridge/sendBridgeMessage', () => ({
  sendBridgeMessage: (type: string, payload?: unknown) => mockSendBridgeMessage(type, payload),
}));

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'org-src',
  targetOrgId: 'org-tgt',
  anonymizePII: true,
  skipEmpty: false,
  batchSize: 'auto',
};

/** An account and its contacts, the contacts' email to anonymize, the cases left out. */
const GRAPH: ForgeGraph = {
  nodes: [
    {
      objectApiName: 'Account',
      recordCount: 1,
      fieldCount: 50,
      status: 'idle',
      progress: 0,
      included: true,
      piiFields: [],
      anonymizeFields: [],
      level: 0,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: 40,
      estimatedSizeMB: 0.01,
      estimatedApiCalls: 1,
      batchStrategy: 'auto',
    },
    {
      objectApiName: 'Contact',
      recordCount: 2,
      fieldCount: 60,
      status: 'idle',
      progress: 0,
      included: true,
      piiFields: ['Email'],
      anonymizeFields: ['Email'],
      level: 1,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: 45,
      estimatedSizeMB: 0.01,
      estimatedApiCalls: 1,
      batchStrategy: 'auto',
    },
    {
      objectApiName: 'Case',
      recordCount: 3,
      fieldCount: 70,
      status: 'idle',
      progress: 0,
      included: false,
      leftOutByUser: true,
      piiFields: [],
      anonymizeFields: [],
      level: 1,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: 50,
      estimatedSizeMB: 0.01,
      estimatedApiCalls: 1,
      batchStrategy: 'auto',
    },
  ],
  edges: [],
  totalRecords: 6,
  estimatedSizeMB: 0.03,
  estimatedDurationSeconds: 3,
};

/** What the last `forge:execute` carried. */
function executePayload(): Record<string, unknown> | undefined {
  const call = mockSendBridgeMessage.mock.calls.filter(([type]) => type === 'forge:execute').pop();
  return call?.[1] as Record<string, unknown> | undefined;
}

describe('startForgeRun', () => {
  beforeEach(() => {
    mockSendBridgeMessage.mockClear();
    useForgeStore.getState().reset();
    useForgeStore.getState().setConfig(CONFIG);
    useForgeStore.getState().setGraph(GRAPH);
    useForgeStore.getState().setAnonymizationRule('email', 'hash');
    useForgeStore.getState().setPhase('review');
  });

  it('sends the graph as it stands, the config and the anonymization methods, and shows the run', () => {
    expect(startForgeRun()).toBe(true);

    expect(executePayload()).toEqual({
      graph: GRAPH,
      config: CONFIG,
      anonymizationRules: useForgeStore.getState().anonymizationRules,
    });
    expect(useForgeStore.getState().anonymizationRules.email).toBe('hash');
    const state = useForgeStore.getState();
    expect(state.phase).toBe('execution');
    expect(state.executionRequestId).toBe('wv-run-1');
    expect(state.reviewSkipped).toBe(false);
  });

  it('takes the keyboard from nobody: a run its discovery starts may find a person who types', () => {
    const field = document.createElement('input');
    field.dataset.testid = 'typing';
    document.body.append(field);
    field.focus();
    startForgeRun({ reviewSkipped: true });

    expect(nextScreenTakesTheKeyboard()).toBe(false);
    expect(keyboardOn()).toBe('typing');
    field.remove();
  });

  it('sends the files once their copy is on and accepted as they are', () => {
    useForgeStore.getState().setFileCopy({ enabled: true, maxFileSizeMB: 4, acceptedAsIs: true });

    startForgeRun();

    expect(executePayload()?.files).toEqual({ maxFileSizeMB: 4, acceptedAsIs: true });
  });

  // The extension refuses a sample with files: which files it would copy is
  // not drawn. A copy of the files left on, from a template, goes without.
  it('sends no file with a sample of the whole org, however the copy was left', () => {
    useForgeStore.getState().setConfig({
      inputMode: 'org',
      depth: 'all',
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
      sample: { draw: 'recent' },
    });
    useForgeStore.setState({
      fileCopy: { enabled: true, maxFileSizeMB: 4, acceptedAsIs: true },
    });

    expect(startForgeRun()).toBe(true);

    expect(executePayload()).not.toHaveProperty('files');
    expect(executePayload()?.config).toMatchObject({ sample: { draw: 'recent' } });
  });

  it('mutes the target’s automation only once Review’s box is ticked, and never for a simulation', () => {
    startForgeRun();
    expect(executePayload()).not.toHaveProperty('muteAutomation');

    useForgeStore.getState().setMuteAutomation(true);
    startForgeRun();
    expect(executePayload()).toMatchObject({ muteAutomation: true });

    // A simulation assigns nothing: it is not asked to.
    startForgeRun({ dryRun: true });
    expect(executePayload()).not.toHaveProperty('muteAutomation');
  });

  it('starts every new clone with the box unticked', () => {
    useForgeStore.getState().setMuteAutomation(true);
    useForgeStore.getState().setConfig(CONFIG);
    expect(useForgeStore.getState().muteAutomation).toBe(false);

    useForgeStore.getState().setMuteAutomation(true);
    useForgeStore.getState().forgeAgain();
    expect(useForgeStore.getState().muteAutomation).toBe(false);
  });

  it('sends nothing while the files of an anonymized run wait to be accepted as they are', () => {
    useForgeStore.getState().setFileCopy({ enabled: true, acceptedAsIs: false });

    expect(startForgeRun()).toBe(false);

    expect(executePayload()).toBeUndefined();
    expect(useForgeStore.getState().phase).toBe('review');
  });

  it('sends nothing without a graph', () => {
    useForgeStore.getState().awaitDirectRun('wv-discover-1');

    expect(startForgeRun({ reviewSkipped: true })).toBe(false);

    expect(mockSendBridgeMessage).not.toHaveBeenCalled();
    expect(useForgeStore.getState().reviewSkipped).toBe(false);
  });

  it('says of a run it started with no stop on Review that the review was skipped', () => {
    startForgeRun({ reviewSkipped: true });

    expect(useForgeStore.getState().reviewSkipped).toBe(true);
    expect(useForgeStore.getState().phase).toBe('execution');
  });

  it('tells the extension the review was skipped, for the run’s entry in the audit trail', () => {
    startForgeRun({ reviewSkipped: true });

    expect(executePayload()).toMatchObject({ reviewSkipped: true });
  });

  it('asks for a simulation through the same request, and says on screen the run is one', () => {
    startForgeRun({ dryRun: true });

    expect(executePayload()?.config).toEqual({ ...CONFIG, dryRun: true });
    expect(useForgeStore.getState().simulation).toBe(true);
    expect(useForgeStore.getState().phase).toBe('execution');
  });

  it('never makes Execute a simulation, whatever flag the config came back with', () => {
    useForgeStore.getState().setConfig({ ...CONFIG, dryRun: true });

    startForgeRun();

    expect(executePayload()?.config).toEqual(CONFIG);
    expect(useForgeStore.getState().simulation).toBe(false);
  });

  it('starts the run on nodes put back to idle, keeping what discovery found wrong', () => {
    useForgeStore.getState().updateNodeStatus('Account', 'done', 100);

    startForgeRun();

    const account = useForgeStore.getState().graph?.nodes[0];
    expect(account?.status).toBe('idle');
    expect(account?.progress).toBe(0);
  });

  describe('the checkpoint first', () => {
    const sentPayload = (): Record<string, unknown> =>
      (mockSendBridgeMessage.mock.calls.find(([type]) => type === 'forge:execute')?.[1] ??
        {}) as Record<string, unknown>;

    it('goes with Execute once Review’s option is ticked, kept as the setting says', () => {
      useForgeStore.getState().setCheckpointFirst(true);
      expect(startForgeRun()).toBe(true);
      expect(sentPayload().checkpointFirst).toEqual({});
    });

    it('goes with Simulate too, which says what it would hold and cost', () => {
      useForgeStore.getState().setCheckpointFirst(true);
      startForgeRun({ dryRun: true });
      expect(sentPayload().checkpointFirst).toEqual({});
      // A simulation assigns nothing, and asks no mute.
      expect(sentPayload()).not.toHaveProperty('muteAutomation');
    });

    it('is not asked unless the option is ticked', () => {
      startForgeRun();
      expect(sentPayload()).not.toHaveProperty('checkpointFirst');
    });
  });
});
