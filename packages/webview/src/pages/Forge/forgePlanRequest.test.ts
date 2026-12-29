import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ForgeConfig, ForgeGraph, ForgeGraphNode, ForgePlan } from '@sandforge/shared';

const sent = vi.fn<(type: string, payload: unknown) => string>();
vi.mock('../../bridge/sendBridgeMessage', () => ({
  sendBridgeMessage: (type: string, payload: unknown) => sent(type, payload),
  postEnvelopedMessage: vi.fn(),
}));

import { useForgeStore } from '../../stores/useForgeStore';
import { requestForgePlan, useForgePlan } from './forgePlanRequest';

function node(objectApiName: string): ForgeGraphNode {
  return { objectApiName, included: true, piiFields: [], anonymizeFields: [] } as never;
}

/** Contacts and the accounts they are tied to, as a discovery answers them. */
const GRAPH: ForgeGraph = {
  nodes: [node('Contact'), node('Account')],
  edges: [],
  totalRecords: 4,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** A clone of whole tables: its query chooses no roots. */
const WHOLE_TABLES: ForgeConfig = {
  inputMode: 'soql',
  soqlQuery: 'SELECT Id FROM Contact',
  depth: 'direct',
  sourceOrgId: 'org-src',
  targetOrgId: 'org-tgt',
  anonymizePII: false,
  skipEmpty: true,
  batchSize: 'auto',
};

/** The plan requests sent, with the files each said. */
function filesAsked(): Array<boolean | undefined> {
  return sent.mock.calls
    .filter(([type]) => type === 'forge:plan:request')
    .map(([, payload]) => (payload as { files?: boolean }).files);
}

/** The extension's answer to the request `correlationId`, as every panel receives it. */
function answer(correlationId: string, plan: Partial<ForgePlan>): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: 'host-1', type: 'forge:plan:response', correlationId, payload: { plan } },
      }),
    );
  });
}

/** Review as a discovery leads to it: the graph in the store, and no plan. */
function discovered(config: ForgeConfig): void {
  const store = useForgeStore.getState();
  store.setConfig(config);
  store.setGraph(GRAPH);
  store.setPhase('review');
}

beforeEach(() => {
  useForgeStore.getState().reset();
  sent.mockReset();
  let id = 0;
  sent.mockImplementation(() => `plan-${++id}`);
});

describe('the plan of the run under review', () => {
  it('is asked for as Review opens on a graph just discovered, once', () => {
    discovered(WHOLE_TABLES);
    const { rerender, unmount } = renderHook(() => useForgePlan());
    rerender();

    expect(sent).toHaveBeenCalledWith('forge:plan:request', {
      graph: expect.objectContaining({ totalRecords: 4 }),
      config: WHOLE_TABLES,
    });
    answer('plan-1', { totalRecords: 4 });
    expect(useForgeStore.getState().plan).toEqual({ totalRecords: 4 });

    // Left for a run and gone back to, Review keeps the plan it has.
    unmount();
    renderHook(() => useForgePlan());
    expect(filesAsked()).toEqual([undefined]);
  });

  it('is not asked for again when the input step asked for it before Review was drawn', () => {
    discovered(WHOLE_TABLES);
    requestForgePlan();
    renderHook(() => useForgePlan());
    expect(filesAsked()).toEqual([undefined]);
  });

  it('is asked for again, with the files, when a clone of whole tables is to copy them, and without once it is not', () => {
    // Such a run reads every row first and writes in the order of its graph:
    // the plan went on saying the accounts went in before their contacts.
    discovered(WHOLE_TABLES);
    renderHook(() => useForgePlan());
    answer('plan-1', { totalRecords: 1 });

    act(() => useForgeStore.getState().setFileCopy({ enabled: true }));
    expect(filesAsked()).toEqual([undefined, true]);
    // The order shown is no longer the run's until the answer comes.
    expect(useForgeStore.getState().plan).toBeNull();
    answer('plan-1', { totalRecords: 1 });
    expect(useForgeStore.getState().plan).toBeNull();
    answer('plan-2', { totalRecords: 2 });
    expect(useForgeStore.getState().plan).toEqual({ totalRecords: 2 });

    // The size of a file moves no order.
    act(() => useForgeStore.getState().setFileCopy({ maxFileSizeMB: 25 }));
    expect(filesAsked()).toHaveLength(2);
    act(() => useForgeStore.getState().setFileCopy({ enabled: false }));
    expect(filesAsked()).toEqual([undefined, true, undefined]);
  });

  it('is asked for again when the emails, which make a clone of whole tables read first, are left out', () => {
    discovered(WHOLE_TABLES);
    useForgeStore.getState().setGraph({ ...GRAPH, nodes: [...GRAPH.nodes, node('EmailMessage')] });
    renderHook(() => useForgePlan());
    act(() => useForgeStore.getState().toggleNodeIncluded('EmailMessage'));
    expect(filesAsked()).toHaveLength(2);
  });

  it('is not asked for again for the files of a clone from a record, or of the whole org, whose order they do not move', () => {
    const runs: ForgeConfig[] = [
      {
        ...WHOLE_TABLES,
        inputMode: 'record',
        recordId: '003000000000001AAA',
        soqlQuery: undefined,
      },
      { ...WHOLE_TABLES, inputMode: 'org', depth: 'all', soqlQuery: undefined },
    ];
    for (const config of runs) {
      sent.mockClear();
      discovered(config);
      const { unmount } = renderHook(() => useForgePlan());
      act(() => useForgeStore.getState().setFileCopy({ enabled: true }));
      expect(filesAsked()).toEqual([undefined]);
      unmount();
    }
  });

  it('is taken once the run has started, for Review to show when it is gone back to', () => {
    discovered(WHOLE_TABLES);
    renderHook(() => useForgePlan());
    act(() => useForgeStore.getState().setPhase('execution'));
    answer('plan-of-another-panel', { totalRecords: 9 });
    expect(useForgeStore.getState().plan).toBeNull();
    answer('plan-1', { totalRecords: 4 });
    expect(useForgeStore.getState().plan).toEqual({ totalRecords: 4 });
  });

  it('has the personal fields read again of an object they were not read of, though a simulation counted them', () => {
    const contact = { ...node('Contact'), fieldCount: 12, createableFieldCount: 9 };
    discovered({ ...WHOLE_TABLES, anonymizePII: true });
    useForgeStore.setState({
      graph: { ...GRAPH, nodes: [contact] },
      personalFieldsRead: { reading: false, notRead: ['Contact'] },
    });
    requestForgePlan();

    const [, asked] = sent.mock.calls[0] as [string, { graph: ForgeGraph }];
    expect(asked.graph.nodes[0]?.fieldCount).toBe(0);
    // The count stays on the page.
    expect(useForgeStore.getState().graph?.nodes[0]?.fieldCount).toBe(12);
  });

  it('is asked for once more of the next run set up', () => {
    discovered(WHOLE_TABLES);
    const { unmount } = renderHook(() => useForgePlan());
    unmount();
    discovered(WHOLE_TABLES);
    renderHook(() => useForgePlan());
    expect(filesAsked()).toHaveLength(2);
  });
});
