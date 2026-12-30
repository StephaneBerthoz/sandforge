import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForgeConfig, ForgeGraph } from '@sandforge/shared';
import { startForgeRun } from '../pages/Forge/startForgeRun';
import { useForgeRunGateStore } from './useForgeRunGateStore';
import { useForgeStore } from './useForgeStore';

vi.mock('../bridge/sendBridgeMessage', () => ({ sendBridgeMessage: () => 'wv-run-2' }));

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'org-src',
  targetOrgId: 'org-tgt',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
};

const GRAPH: ForgeGraph = {
  nodes: [],
  edges: [],
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 1,
};

const forge = (): ReturnType<typeof useForgeStore.getState> => useForgeStore.getState();
const gate = (): ReturnType<typeof useForgeRunGateStore.getState> =>
  useForgeRunGateStore.getState();

describe('why a clone stopped at its gate', () => {
  beforeEach(() => {
    forge().reset();
    forge().setConfig(CONFIG);
    forge().setGraph(GRAPH);
    forge().setPhase('review');
    gate().setStop(
      { code: 'WRITE_DECLINED' },
      { checkpointAsked: true, checkpoint: { state: 'deleted', deleted: 'nothingWritten' } },
    );
    gate().markRevealed();
  });

  // Each way a run starts, and each way another is set up. The one that took a
  // run up from the history kept the stop: "1 record copied", and above it
  // "you cancelled the clone before it wrote anything".
  it.each<[string, () => void]>([
    ['Execute', () => startForgeRun()],
    ['a simulation', () => startForgeRun({ dryRun: true })],
    ['Clone directly', () => startForgeRun({ reviewSkipped: true })],
    ['a retry, or a run taken up', () => forge().setExecutionRequestId('wv-run-2')],
    [
      'a clone set up from the form, the last graph or the history',
      () => forge().setConfig(CONFIG),
    ],
    ['a clone after this one', () => forge().forgeAgain()],
    [
      'the whole org cloned again',
      () => forge().cloneWholeOrgAgain({ sourceOrgId: 'org-src', targetOrgId: 'org-tgt' }),
    ],
    [
      'a table handed over by another page',
      () =>
        forge().handOverTable({
          objectApiName: 'Contact',
          sourceOrgId: 'org-src',
          targetOrgId: 'org-tgt',
        }),
    ],
    ['the page begun again', () => forge().reset()],
  ])('goes, with all that was kept beside it, once there is %s', (_way, act) => {
    act();

    expect(gate()).toMatchObject({
      stop: null,
      checkpointAsked: false,
      checkpoint: undefined,
      sampleOffer: undefined,
      said: undefined,
      revealed: false,
    });
  });

  it('stays while the clone it stopped is looked at and changed on its Review', () => {
    forge().updateConfig((config) => ({ ...config, skipEmpty: true }));
    forge().setSample(undefined);
    forge().setCheckpointFirst(true);
    forge().setPhase('review');

    expect(gate().stop).toEqual({ code: 'WRITE_DECLINED' });
  });
});
