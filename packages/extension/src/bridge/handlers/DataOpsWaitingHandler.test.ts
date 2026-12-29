import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, DataOpsMaskingsWaitingResponse } from '@sandforge/shared';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import type { KeptMasking } from '../../modules/dataops/maskingsWaiting.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { DataOpsWaitingHandler } from './DataOpsWaitingHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));

/** An id shaped as the org gives one, numbered. */
const idOf = (n: number): string => `003${String(n).padStart(12, '0')}`;

const FILTER = "LastName = 'A' OR LastName = 'B'";

/** One that stopped over contacts, a record refused, the rest past where it stopped. */
function stopped(id: string, more: Partial<KeptMasking> & { left?: number } = {}): KeptMasking {
  const { left, ...rest } = more;
  return {
    id,
    named: true,
    orgId: 'org-1',
    templateId: 'tpl-1',
    objects: ['Contact'],
    asked: { objects: ['Contact'], where: FILTER },
    checkpoint: {
      id,
      orgId: 'org-1',
      templateId: 'tpl-1',
      fingerprint: 'f',
      savedAt: '2026-12-01T10:00:00.000Z',
      snapshot: true,
      objects: [{ objectApiName: 'Contact', done: false, afterId: idOf(9), refused: [idOf(1)] }],
      ...(left !== undefined ? { left } : {}),
    },
    ...rest,
  };
}

const post = vi.fn();
const query = vi.fn();
let kept: Record<string, KeptMasking[]>;
let handler: DataOpsWaitingHandler;

beforeEach(() => {
  vi.clearAllMocks();
  query.mockResolvedValue({ totalSize: 4, records: [] });
  vi.mocked(getJsforceConnection).mockResolvedValue({ query } as never);
  kept = {};
  let id = 0;
  const deps = {
    log: vi.fn(),
    broker: { postToWebview: post },
    orgManager: { getAllOrgs: () => [{ id: 'org-1' }, { id: 'org-2' }] },
    orgRegistry: {},
    nextId: () => String(++id),
  } as unknown as HandlerDeps;
  handler = new DataOpsWaitingHandler(deps, {
    keptOn: (orgId) => kept[orgId] ?? [],
    said: ({ id: run, templateId, objects, asked, checkpoint, goesOn, line }) => ({
      id: run,
      templateId,
      objects,
      ...(asked?.where !== undefined ? { where: asked.where } : {}),
      ...(checkpoint?.left !== undefined ? { left: checkpoint.left } : {}),
      ...(goesOn !== undefined ? { goesOn: true as const } : {}),
      ...(line === 'unknown' ? { filterUnknown: true as const } : {}),
    }),
  });
});

/** A request of a page. */
const request = (type: string, payload: Record<string, unknown>): InboundRequest =>
  inboundRequest({
    id: 'req-1',
    type,
    timestamp: 0,
    source: 'webview',
    payload,
  } as BaseMessage);

/** Ask, and give back what is answered. */
async function ask(
  payload: Record<string, unknown>,
): Promise<DataOpsMaskingsWaitingResponse['payload']['maskings']> {
  const msg = request('dataops:maskings-waiting', payload);
  expect(await handler.handle(msg)).toBe(true);
  const [answer] = post.mock.calls[0] as [DataOpsMaskingsWaitingResponse];
  expect(answer).toMatchObject({
    type: 'dataops:maskings-waiting:response',
    correlationId: 'req-1',
  });
  return answer.payload.maskings;
}

describe('the maskings that wait, as the pages ask for them', () => {
  it('answers those of one org, without a call to it', async () => {
    kept = { 'org-1': [stopped('run-1', { left: 3 })], 'org-2': [stopped('run-2')] };
    expect(await ask({ orgId: 'org-1' })).toEqual([
      {
        id: 'run-1',
        orgId: 'org-1',
        templateId: 'tpl-1',
        objects: ['Contact'],
        where: FILTER,
        left: 3,
      },
    ]);
    expect(getJsforceConnection).not.toHaveBeenCalled();
  });

  it('answers those of every org registered, each with its org, when none is named', async () => {
    kept = { 'org-1': [stopped('run-1')], 'org-2': [stopped('run-2')] };
    expect((await ask({})).map(({ id, orgId }) => [id, orgId])).toEqual([
      ['run-1', 'org-1'],
      ['run-2', 'org-2'],
    ]);
  });

  it('counts, when asked, what one kept without its number left, past where it stopped and under its filter', async () => {
    kept = { 'org-1': [stopped('run-1'), stopped('run-2', { left: 7 })] };
    const said = await ask({ orgId: 'org-1', count: true });
    // The one the org refused, and the four past where it stopped.
    expect(said.map(({ id, left }) => [id, left])).toEqual([
      ['run-1', 5],
      ['run-2', 7],
    ]);
    expect(query.mock.calls).toEqual([
      [`SELECT COUNT() FROM Contact WHERE (${FILTER}) AND Id > '${idOf(9)}'`],
    ]);
  });

  it('counts neither one that goes on, nor one whose filter nothing says', async () => {
    kept = {
      'org-1': [stopped('run-1', { goesOn: 'run-1' }), stopped('run-2', { line: 'unknown' })],
    };
    const said = await ask({ orgId: 'org-1', count: true });
    expect(said.map(({ left }) => left)).toEqual([undefined, undefined]);
    expect(getJsforceConnection).not.toHaveBeenCalled();
  });

  it('still lists one the org would not count', async () => {
    vi.mocked(getJsforceConnection).mockRejectedValue(new Error('Session expired or invalid'));
    kept = { 'org-1': [stopped('run-1')] };
    const [one] = await ask({ orgId: 'org-1', count: true });
    expect(one).toMatchObject({ id: 'run-1' });
    expect(one).not.toHaveProperty('left');
  });

  it('refuses a request that names an org by anything but its id, on the channel of DataOps', async () => {
    const msg = request('dataops:maskings-waiting', { orgId: 7 });
    expect(await handler.handle(msg)).toBe(true);
    expect(post).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: 'dataops:error', correlationId: 'req-1' }),
    );
  });

  it('leaves any other message to the other handlers', async () => {
    expect(await handler.handle(request('dataops:anonymize', {}))).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });
});
