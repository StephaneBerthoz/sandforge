import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type {
  BaseMessage,
  ForgeClassificationResult,
  ForgeConfig,
  ForgeGraph,
  ForgeGraphNode,
} from '@sandforge/shared';

const mockPostMessage = vi.fn();
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import {
  classifiedObjectsOf,
  objectsToClassify,
  useForgeClassification,
} from './useForgeClassification';
import { useForgeStore } from '../../stores/useForgeStore';
import { CERTIFICATE_REFUSED, CERTIFICATE_REFUSED_SAID } from '../../test/orgNotReached';

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  anonymizePII: true,
  skipEmpty: false,
  batchSize: 'auto',
};

function node(objectApiName: string, included = true): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: 5,
    status: 'idle',
    progress: 0,
    included,
    piiFields: ['Email'],
    anonymizeFields: ['Email'],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 5,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node('Contact'), node('Lead', false)],
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

const READ: ForgeClassificationResult = {
  objects: [
    {
      objectApiName: 'Contact',
      fields: { Reference__c: { complianceGroups: ['GDPR'], classification: 'PII' } },
    },
  ],
  requests: 1,
  refused: [],
};

const PII = { complianceGroups: ['PII'], classification: 'PII' };

/** The classification requests the hook posted. */
function requests(): Array<BaseMessage & { payload: { sourceOrgId: string; objects: string[] } }> {
  return mockPostMessage.mock.calls
    .map(
      (call) =>
        (
          call[0] as {
            payload: BaseMessage & { payload: { sourceOrgId: string; objects: string[] } };
          }
        ).payload,
    )
    .filter((message) => message.type === 'forge:classification:request');
}

/** Deliver an extension -> webview message, answering `correlationId`. */
function fromExtension(type: string, correlationId: string, payload: unknown): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: `resp-${type}`, type, timestamp: Date.now(), correlationId, payload },
        origin: '',
      }),
    );
  });
}

describe('objectsToClassify', () => {
  it('reads for a run that anonymizes a graph never read, and for no other', () => {
    expect(objectsToClassify(CONFIG, GRAPH)).toEqual(['Contact']);
    expect(objectsToClassify({ ...CONFIG, anonymizePII: false }, GRAPH)).toEqual([]);
    expect(
      objectsToClassify(CONFIG, { ...GRAPH, classification: { requests: 1, refused: [] } }),
    ).toEqual([]);
    expect(objectsToClassify(CONFIG, null)).toEqual([]);
  });

  it('reads the objects the run writes only', () => {
    expect(classifiedObjectsOf(GRAPH)).toEqual(['Contact']);
  });
});

describe('useForgeClassification', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useForgeStore.setState({ config: CONFIG, graph: GRAPH });
  });

  it("asks once for the classification of the run's objects, and puts the answer on the graph", () => {
    const { result } = renderHook(() => useForgeClassification());

    expect(requests().map((message) => message.payload)).toEqual([
      { sourceOrgId: 'src-org', objects: ['Contact'] },
    ]);
    expect(result.current.pending).toBe(true);

    fromExtension('forge:classification:response', requests()[0].id, READ);

    expect(result.current).toEqual({ pending: false, error: null });
    const contact = useForgeStore.getState().graph?.nodes[0];
    expect(contact?.piiFields).toEqual(['Email', 'Reference__c']);
    expect(contact?.anonymizeFields).toEqual(['Email', 'Reference__c']);
    expect(useForgeStore.getState().graph?.classification).toEqual({
      readFor: ['Contact'],
      requests: 1,
      refused: [],
    });
    // Read once: the graph now says it was.
    expect(requests()).toHaveLength(1);
  });

  it('asks nothing while the run does not anonymize, and asks once it is turned on', () => {
    useForgeStore.setState({ config: { ...CONFIG, anonymizePII: false } });
    renderHook(() => useForgeClassification());
    expect(requests()).toHaveLength(0);

    act(() => useForgeStore.getState().setAnonymizePII(true));
    expect(requests()).toHaveLength(1);
  });

  it('says why the read could not be made, and asks no more', () => {
    const { result } = renderHook(() => useForgeClassification());
    fromExtension('forge:classification:error', requests()[0].id, { message: 'TIMEOUT' });
    expect(result.current).toEqual({ pending: false, error: 'TIMEOUT' });
    expect(requests()).toHaveLength(1);
  });

  it('says in the words of the page that a certificate kept the read from the org', () => {
    const { result } = renderHook(() => useForgeClassification());

    fromExtension('forge:classification:error', requests()[0].id, CERTIFICATE_REFUSED);

    expect(result.current.error).toBe(CERTIFICATE_REFUSED_SAID);
    expect(useForgeStore.getState().graph?.classification?.refused).toEqual([
      { objectApiName: 'Contact', message: CERTIFICATE_REFUSED_SAID },
    ]);
  });

  it('takes no answer to another request', () => {
    const { result } = renderHook(() => useForgeClassification());
    fromExtension('forge:classification:response', 'someone-else', READ);
    expect(result.current.pending).toBe(true);
    expect(useForgeStore.getState().graph?.classification).toBeUndefined();
  });

  it('reads an object put back in the run since, and keeps what was read of the others', () => {
    renderHook(() => useForgeClassification());
    fromExtension('forge:classification:response', requests()[0].id, {
      ...READ,
      refused: [{ objectApiName: 'Contact', message: 'INSUFFICIENT_ACCESS' }],
    });

    act(() => useForgeStore.getState().toggleNodeIncluded('Lead'));

    expect(requests().map((message) => message.payload.objects)).toEqual([['Contact'], ['Lead']]);
    fromExtension('forge:classification:response', requests()[1].id, {
      objects: [
        {
          objectApiName: 'Lead',
          fields: { Origin__c: PII },
        },
      ],
      requests: 1,
      refused: [],
    });

    const graph = useForgeStore.getState().graph;
    expect(graph?.nodes[1]?.anonymizeFields).toEqual(['Email', 'Origin__c']);
    expect(graph?.classification).toMatchObject({
      readFor: ['Contact', 'Lead'],
      requests: 2,
      refused: [{ objectApiName: 'Contact', message: 'INSUFFICIENT_ACCESS' }],
    });
    expect(requests()).toHaveLength(2);
  });

  it('reads an object put back after a read that failed, and says still which objects were not read', () => {
    // The run started with what the org classifies on it copied as it is.
    const { result } = renderHook(() => useForgeClassification());
    fromExtension('forge:classification:error', requests()[0].id, { message: 'TIMEOUT' });

    act(() => useForgeStore.getState().toggleNodeIncluded('Lead'));

    expect(requests().map((message) => message.payload.objects)).toEqual([['Contact'], ['Lead']]);
    expect(result.current.pending).toBe(true);
    fromExtension('forge:classification:response', requests()[1].id, {
      objects: [{ objectApiName: 'Lead', fields: { Origin__c: PII } }],
      requests: 1,
      refused: [],
    });

    expect(result.current).toEqual({ pending: false, error: null });
    const graph = useForgeStore.getState().graph;
    expect(graph?.nodes[1]?.anonymizeFields).toEqual(['Email', 'Origin__c']);
    expect(graph?.classification).toMatchObject({
      readFor: ['Lead'],
      refused: [{ objectApiName: 'Contact', message: 'TIMEOUT' }],
    });
    expect(requests()).toHaveLength(2);
  });

  it('reads again, once Review is opened again, the objects a failed read left', () => {
    const first = renderHook(() => useForgeClassification());
    fromExtension('forge:classification:error', requests()[0].id, { message: 'TIMEOUT' });
    first.unmount();

    renderHook(() => useForgeClassification());
    expect(requests().map((message) => message.payload.objects)).toEqual([
      ['Contact'],
      ['Contact'],
    ]);
    fromExtension('forge:classification:response', requests()[1].id, READ);

    expect(useForgeStore.getState().graph?.classification).toMatchObject({
      readFor: ['Contact'],
      refused: [],
    });
  });

  it('holds the run for an object put back while the others are read', () => {
    const { result } = renderHook(() => useForgeClassification());
    act(() => useForgeStore.getState().toggleNodeIncluded('Lead'));
    expect(requests()).toHaveLength(1);

    fromExtension('forge:classification:response', requests()[0].id, READ);

    expect(result.current.pending).toBe(true);
    expect(requests().map((message) => message.payload.objects)).toEqual([['Contact'], ['Lead']]);
  });
});
