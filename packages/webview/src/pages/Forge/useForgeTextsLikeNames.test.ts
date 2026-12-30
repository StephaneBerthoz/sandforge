import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BaseMessage,
  ForgeConfig,
  ForgeGraph,
  ForgeGraphNode,
  ForgeTextsLikeNames,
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
  objectsByRecords,
  textsLikeNamesOf,
  useForgeTextsLikeNames,
} from './useForgeTextsLikeNames';
import { useForgeStore } from '../../stores/useForgeStore';
import { CERTIFICATE_REFUSED, CERTIFICATE_REFUSED_SAID } from '../../test/orgNotReached';

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'org-names',
  targetOrgId: 'tgt-org',
  anonymizePII: true,
  skipEmpty: false,
  batchSize: 'auto',
};

const node = (objectApiName: string, more: Partial<ForgeGraphNode> = {}): ForgeGraphNode => ({
  objectApiName,
  recordCount: 1,
  fieldCount: 5,
  status: 'idle',
  progress: 0,
  included: true,
  piiFields: [],
  anonymizeFields: [],
  level: 0,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: 5,
  estimatedSizeMB: 0,
  estimatedApiCalls: 1,
  batchStrategy: 'auto',
  ...more,
});

const graphOf = (...nodes: ForgeGraphNode[]): ForgeGraph => ({
  nodes,
  edges: [],
  totalRecords: nodes.length,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
});

const ANSWER: ForgeTextsLikeNames = {
  rowsMost: 200,
  objects: [
    {
      objectApiName: 'Case',
      rows: 40,
      fields: [
        { fieldApiName: 'Subject', count: 2 },
        { fieldApiName: 'Referred_By__c', count: 12 },
        { fieldApiName: 'Seen_By__c', count: 5 },
      ],
    },
  ],
  requests: 1,
  refused: [{ objectApiName: 'Task', message: 'INSUFFICIENT_ACCESS' }],
  notRead: ['Asset'],
};

type Asked = BaseMessage & { payload: { sourceOrgId: string; objects: string[] } };

function requests(): Asked[] {
  return mockPostMessage.mock.calls
    .map((call) => (call[0] as { payload: Asked }).payload)
    .filter((message) => message.type === 'forge:texts-like-names:request');
}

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

describe('the texts of a run that read as names', () => {
  it('asks for the objects the run writes records of, the largest first', () => {
    const graph = graphOf(
      node('Contact', { recordCount: 3 }),
      node('Case', { recordCount: 90 }),
      node('Lead', { included: false, recordCount: 500 }),
      node('Asset', { recordCount: 0 }),
    );
    expect(objectsByRecords(graph)).toEqual(['Case', 'Contact']);
  });

  it('says a field no longer once a rule replaces it, or the run leaves it out', () => {
    const read = new Map([['Case', ANSWER.objects[0]]]);
    const names = (graph: ForgeGraph, exclusions?: Record<string, string[]>): string[] =>
      textsLikeNamesOf(graph, exclusions, read).fields.map((field) => field.fieldApiName);

    expect(names(graphOf(node('Case')))).toEqual(['Referred_By__c', 'Seen_By__c', 'Subject']);
    expect(names(graphOf(node('Case', { piiFields: ['Referred_By__c'] })))).toEqual([
      'Seen_By__c',
      'Subject',
    ]);
    expect(names(graphOf(node('Case')), { Case: ['Subject'] })).toEqual([
      'Referred_By__c',
      'Seen_By__c',
    ]);
    expect(names(graphOf(node('Case', { included: false })))).toEqual([]);
  });
});

describe('useForgeTextsLikeNames', () => {
  beforeEach(() => mockPostMessage.mockClear());

  const run = (sourceOrgId: string, graph: ForgeGraph, more: Partial<ForgeConfig> = {}): void =>
    useForgeStore.setState({ config: { ...CONFIG, sourceOrgId, ...more }, graph });

  it('asks once for each object, and an object that joins the run alone', () => {
    run('org-once', graphOf(node('Case'), node('Task'), node('Asset')));
    const { result, unmount } = renderHook(() => useForgeTextsLikeNames(false));
    expect(requests().map(({ payload }) => payload)).toEqual([
      { sourceOrgId: 'org-once', objects: ['Case', 'Task', 'Asset'] },
    ]);
    expect(result.current.pending).toBe(true);

    fromExtension('forge:texts-like-names:response', requests()[0].id, ANSWER);
    expect(result.current).toMatchObject({
      pending: false,
      error: null,
      rows: 40,
      refused: [{ objectApiName: 'Task', message: 'INSUFFICIENT_ACCESS' }],
      notRead: ['Asset'],
    });
    expect(result.current.fields[0]).toEqual({
      objectApiName: 'Case',
      fieldApiName: 'Referred_By__c',
      count: 12,
      rows: 40,
    });

    // Review left and come back to asks nothing of what was read; an object more, for itself.
    act(() => run('org-once', graphOf(node('Case'), node('Asset'))));
    unmount();
    renderHook(() => useForgeTextsLikeNames(false));
    expect(requests()).toHaveLength(1);
    act(() => run('org-once', graphOf(node('Case'), node('Contact'))));
    expect(requests()[1].payload.objects).toEqual(['Contact']);
  });

  it('asks again, as Review opens again, for an object the org refused: access given since is seen', () => {
    run('org-refused', graphOf(node('Case'), node('Task')));
    const { result, rerender, unmount } = renderHook(() => useForgeTextsLikeNames(false));
    fromExtension('forge:texts-like-names:response', requests()[0].id, ANSWER);
    rerender();
    // Not while it is open: the refusal is said.
    expect(requests()).toHaveLength(1);
    expect(result.current.refused).toHaveLength(1);

    unmount();
    const again = renderHook(() => useForgeTextsLikeNames(false));
    expect(requests()[1].payload.objects).toEqual(['Task']);
    fromExtension('forge:texts-like-names:response', requests()[1].id, {
      ...ANSWER,
      objects: [{ objectApiName: 'Task', rows: 3, fields: [] }],
      refused: [],
      notRead: [],
    });
    expect(again.result.current).toMatchObject({ refused: [], rows: 43 });
  });

  it('asks nothing while the run does not anonymize, or another read of the org goes', () => {
    run('org-wait', graphOf(node('Case')), { anonymizePII: false });
    const { rerender } = renderHook(({ wait }) => useForgeTextsLikeNames(wait), {
      initialProps: { wait: false },
    });
    expect(requests()).toHaveLength(0);
    rerender({ wait: true });
    act(() => useForgeStore.getState().setAnonymizePII(true));
    expect(requests()).toHaveLength(0);
    rerender({ wait: false });
    expect(requests()).toHaveLength(1);
  });

  it('leaves out the objects whose personal fields were not read, until they are', () => {
    run('org-unread', graphOf(node('Case'), node('Contact')));
    const { result, rerender } = renderHook(({ unread }) => useForgeTextsLikeNames(false, unread), {
      initialProps: { unread: ['Case'] },
    });
    expect(requests().map(({ payload }) => payload.objects)).toEqual([['Contact']]);
    fromExtension('forge:texts-like-names:response', requests()[0].id, {
      ...ANSWER,
      objects: [{ objectApiName: 'Contact', rows: 3, fields: [] }],
      refused: [],
      notRead: [],
    });
    expect(result.current).toMatchObject({ pending: false, rows: 3 });

    rerender({ unread: [] });
    expect(requests()[1].payload.objects).toEqual(['Case']);
  });

  it('says why nothing was read, once, and takes no answer to another request', () => {
    run('org-error', graphOf(node('Case')));
    const { result } = renderHook(() => useForgeTextsLikeNames(false));
    fromExtension('forge:texts-like-names:response', 'someone-else', ANSWER);
    expect(result.current.pending).toBe(true);
    fromExtension('forge:texts-like-names:error', requests()[0].id, { message: 'TIMEOUT' });
    expect(result.current).toMatchObject({ pending: false, error: 'TIMEOUT', fields: [] });
    expect(requests()).toHaveLength(1);
  });

  it('says in the words of the page that a certificate kept the read from the org', () => {
    run('org-certificate', graphOf(node('Case')));
    const { result } = renderHook(() => useForgeTextsLikeNames(false));

    fromExtension('forge:texts-like-names:error', requests()[0].id, CERTIFICATE_REFUSED);

    expect(result.current.error).toBe(CERTIFICATE_REFUSED_SAID);
  });
});
