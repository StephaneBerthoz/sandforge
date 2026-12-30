import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ForgeExecutionResult, ForgeGraph } from '@sandforge/shared';
import { useForgeStore } from '../../stores/useForgeStore';
import { resumeFromHistory, resumeRun, retryFromHistory, retryRun } from './goingOn';
import { useForgeRunGateStore } from './runGate';

const sent = vi.hoisted(() => [] as Array<{ type: string; payload: Record<string, unknown> }>);
vi.mock('../../bridge/sendBridgeMessage', () => ({
  sendBridgeMessage: (type: string, payload: Record<string, unknown>) => {
    sent.push({ type, payload });
    return `wv-run-${sent.length}`;
  },
}));

const GRAPH: ForgeGraph = {
  nodes: ['Account', 'Contact'].map((objectApiName) => ({
    objectApiName,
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
  })),
  edges: [],
  totalRecords: 2,
  estimatedSizeMB: 0.01,
  estimatedDurationSeconds: 1,
};

/** A partial run as the history keeps it: its account in, its contact refused. */
const PARTIAL: ForgeExecutionResult = {
  forgeId: 'forge-1',
  status: 'partial',
  graph: GRAPH,
  duration: 1000,
  timestamp: '2026-10-01T08:00:00.000Z',
  idRemapCount: 1,
  idRemapTable: { '001000000000001AAA': '001000000000101AAA' },
  idRemapByObject: [{ objectApiName: 'Account', created: 1, linked: 0 }],
  errors: [
    { objectApiName: 'Contact', stage: 'insert', failedCount: 1, attemptedCount: 1, samples: [] },
  ],
  sourceOrgId: 'org-src',
  targetOrgId: 'org-tgt',
  // As the history keeps it: without its two orgs, which the entry names.
  config: {
    inputMode: 'record',
    recordId: '001000000000001AAA',
    depth: 'direct',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto',
  },
  choices: { files: { maxFileSizeMB: 4, acceptedAsIs: true }, muteAutomation: true },
};

const forge = (): ReturnType<typeof useForgeStore.getState> => useForgeStore.getState();
const statuses = (): string[] => (forge().graph?.nodes ?? []).map((n) => n.status);

/** The error the extension answers the run on screen with. */
function refused(payload: Record<string, unknown>): void {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: {
        type: 'forge:execute:error',
        id: 'ext-1',
        correlationId: forge().executionRequestId,
        payload: { retryable: false, ...payload },
      },
      origin: '',
    }),
  );
}

const TOO_SOON = {
  message:
    '6 Contact row(s) went in a call the target may still be running: retry the run from 10:28:23.',
  code: 'RETRY_TOO_SOON',
};

beforeEach(() => {
  sent.length = 0;
  forge().reset();
  useForgeRunGateStore.getState().clear();
});

describe('a retry started from the history', () => {
  it('goes between the two orgs of the run, with what it was asked beside its config', () => {
    retryFromHistory(PARTIAL);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'forge:execute',
      payload: {
        retryOf: 'forge-1',
        config: { sourceOrgId: 'org-src', targetOrgId: 'org-tgt', recordId: '001000000000001AAA' },
        files: { maxFileSizeMB: 4, acceptedAsIs: true },
        muteAutomation: true,
      },
    });
    const graph = sent[0].payload.graph as ForgeGraph;
    expect(graph.nodes.map((n) => n.status)).toEqual(['idle', 'idle']);
    expect(forge()).toMatchObject({ phase: 'execution', executionRequestId: 'wv-run-1' });
  });

  it('copies no file and mutes nothing for a run recorded before runs kept those choices', () => {
    forge().setMuteAutomation(true);
    retryFromHistory({ ...PARTIAL, choices: undefined });

    expect(sent[0].payload).not.toHaveProperty('files');
    expect(sent[0].payload).not.toHaveProperty('muteAutomation');
  });

  it('asked too soon, comes back to the results of the run, its retry offered again', () => {
    // It stayed on the execution screen, whose one way on was Review: run from
    // there, the clone wrote a second account beside the first.
    retryFromHistory(PARTIAL);
    refused(TOO_SOON);

    expect(forge()).toMatchObject({ phase: 'results', runError: null, retrying: null });
    expect(forge().result?.forgeId).toBe('forge-1');
    expect(statuses()).toEqual(['done', 'error']);
    expect(useForgeRunGateStore.getState().refused).toEqual({
      how: 'retry',
      forgeId: 'forge-1',
      ...TOO_SOON,
    });

    // Asked again from the results, the same retry goes, and the refusal with it.
    retryRun();
    expect(sent[1].payload).toMatchObject({ retryOf: 'forge-1', muteAutomation: true });
    expect(useForgeRunGateStore.getState().refused).toBeUndefined();
  });

  it('sends nothing for a run recorded without its config or an org', () => {
    retryFromHistory({ ...PARTIAL, config: undefined });
    retryFromHistory({ ...PARTIAL, targetOrgId: undefined });
    resumeFromHistory({ ...PARTIAL, sourceOrgId: undefined });

    expect(sent).toEqual([]);
    expect(forge().phase).toBe('input');
  });
});

describe('a retry with a fix', () => {
  it('refused, gives the run back its own config: the fix is offered again', () => {
    forge().openRun(PARTIAL, GRAPH);
    forge().setPhase('results');
    retryRun({ expandOrphanParents: true });

    expect(sent[0].payload.config).toMatchObject({ expandOrphanParents: true });
    expect(forge().config).toMatchObject({ expandOrphanParents: true });

    refused(TOO_SOON);
    expect(forge().config).not.toHaveProperty('expandOrphanParents');
  });
});

describe('a resume', () => {
  const STOPPED: ForgeExecutionResult = { ...PARTIAL, cancelled: true, resumable: true };

  it('from the history names the run alone, the extension holding how it was set up', () => {
    resumeFromHistory(STOPPED);

    expect(sent).toEqual([{ type: 'forge:resume-run', payload: { forgeId: 'forge-1' } }]);
    expect(forge().phase).toBe('execution');
  });

  it('from the results sends the clone they show, to be compared with the journal', () => {
    forge().openRun(STOPPED, GRAPH);
    resumeRun();

    expect(sent[0]).toMatchObject({
      type: 'forge:resume-run',
      payload: { forgeId: 'forge-1', graph: { nodes: [{}, {}] }, config: { inputMode: 'record' } },
    });
  });

  it('refused, comes back to the results of the run', () => {
    resumeFromHistory(STOPPED);
    refused({ message: 'This run was gone on with already.', code: 'RESUME_ENDED' });

    expect(forge()).toMatchObject({ phase: 'results', retrying: null });
    expect(useForgeRunGateStore.getState().refused).toMatchObject({
      how: 'resume',
      code: 'RESUME_ENDED',
    });
  });

  it('that wrote records before it failed keeps the screen of what stopped it', () => {
    resumeFromHistory(STOPPED);
    refused({
      message: 'INVALID_SESSION_ID: Session expired or invalid',
      code: 'FORGE_EXECUTE_ERROR',
      result: { ...STOPPED, forgeId: 'forge-2' },
    });

    expect(forge().phase).toBe('execution');
    expect(forge().runError?.stoppedRun?.forgeId).toBe('forge-2');
    expect(useForgeRunGateStore.getState().refused).toBeUndefined();
  });
});
