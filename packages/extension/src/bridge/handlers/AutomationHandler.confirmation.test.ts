import type { BaseMessage } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';
import type { HandlerDeps } from './HandlerTypes.js';
import type { PipelineStepRunners } from './pipelineSteps.js';
import { AutomationHandler } from './AutomationHandler.js';
import { inboundRequest } from '../../test/mockFactories.js';

/** A Sync configuration that deletes in its target what its source deleted. */
const SAVED = { id: 'cfg-1', name: 'Accounts', targetOrgId: 'org-b', mode: 'delta' };

/** The handler, over an orchestrator that records whether a run reached it. */
function handlerOver(saved: Record<string, unknown>): {
  handler: AutomationHandler;
  executed: ReturnType<typeof vi.fn>;
  posted: () => Array<BaseMessage & { payload: Record<string, unknown> }>;
} {
  const executed = vi.fn().mockResolvedValue({
    id: 'run-1',
    pipelineId: 'pipe-1',
    pipelineName: 'Nightly',
    status: 'completed',
    triggeredBy: 'manual',
    startTime: '2026-11-01T00:00:00.000Z',
    endTime: '2026-11-01T00:00:01.000Z',
    duration: 1_000,
    stepResults: [],
    variables: {},
  });
  const messages: Array<BaseMessage & { payload: Record<string, unknown> }> = [];
  let id = 0;
  const deps = {
    log: vi.fn(),
    broker: { postToWebview: (message: never) => messages.push(message) },
    stateSync: {},
    orgManager: { getOrg: vi.fn() },
    orgRegistry: {},
    configStore: {
      get: vi.fn(),
      set: vi.fn(),
      has: vi.fn(() => false),
      delete: vi.fn(() => false),
      getByCategory: vi.fn(() => ({})),
      getKeysByPrefix: vi.fn(() => []),
    },
    secretVault: {},
    authProvider: {},
    sfdxBridge: {},
    nextId: () => String(++id),
    services: {
      getSandforgeSetting: vi.fn(() => 300_000),
      automationOrchestrator: vi.fn(() => ({
        on: vi.fn(),
        off: vi.fn(),
        getActiveRuns: vi.fn(() => []),
        execute: executed,
      })),
    },
  } as unknown as HandlerDeps;
  const handler = new AutomationHandler(deps);
  handler.setStepRunners({
    savedSyncConfig: (configId: string) => (configId === saved['id'] ? saved : undefined),
  } as unknown as PipelineStepRunners);
  return { handler, executed, posted: () => messages };
}

const STEPS = [
  { id: 's1', name: 'Mask the contacts', type: 'anonymize', config: { orgId: 'org-b' } },
  { id: 's2', name: 'Copy accounts', type: 'sync', config: { configId: 'cfg-1' } },
];

const request = (payload: Record<string, unknown>): ReturnType<typeof inboundRequest> =>
  inboundRequest({
    id: 'req-1',
    type: 'pipeline:execute',
    timestamp: 0,
    payload: {
      pipeline: { id: 'pipe-1', name: 'Nightly', steps: STEPS },
      variables: {},
      ...payload,
    },
  } as unknown as BaseMessage);

describe('a run of a pipeline that writes over or deletes', () => {
  it('does not start on a click alone: refused before its first step, each step named', async () => {
    const { handler, executed, posted } = handlerOver({ ...SAVED, propagateDeletes: true });

    await handler.handle(request({}));

    expect(executed).not.toHaveBeenCalled();
    const [refused] = posted().filter((message) => message.type === 'pipeline:error');
    expect(refused?.payload).toMatchObject({ code: 'RUN_NOT_CONFIRMED' });
    expect(refused?.payload['message']).toContain('"Mask the contacts", "Copy accounts"');
  });

  it('starts once a person agreed to each of those steps', async () => {
    const { handler, executed } = handlerOver({ ...SAVED, propagateDeletes: true });

    await handler.handle(request({ confirmed: ['s1', 's2'] }));

    expect(executed).toHaveBeenCalledTimes(1);
  });

  it('is refused for a step the question did not name, its Sync made to delete since', async () => {
    const { handler, executed, posted } = handlerOver({ ...SAVED, propagateDeletes: true });

    await handler.handle(request({ confirmed: ['s1'] }));

    expect(executed).not.toHaveBeenCalled();
    const [refused] = posted().filter((message) => message.type === 'pipeline:error');
    expect(refused?.payload['message']).toContain('its step "Copy accounts"');
  });

  it('is refused for a Sync that carries no deletion over and deletes an object by its ids', async () => {
    const { handler, executed, posted } = handlerOver({
      ...SAVED,
      mode: 'full',
      objects: [{ objectApiName: 'Account', operation: 'delete' }],
    });

    await handler.handle(request({ confirmed: ['s1'] }));

    expect(executed).not.toHaveBeenCalled();
    const [refused] = posted().filter((message) => message.type === 'pipeline:error');
    expect(refused?.payload['message']).toContain('its step "Copy accounts"');
  });
});
