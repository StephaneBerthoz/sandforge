import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AnonymizationTemplateRule,
  BaseMessage,
  DataOpsMaskingsWaitingResponse,
} from '@sandforge/shared';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import {
  MaskingCheckpointStore,
  maskingFingerprint,
} from '../../modules/dataops/MaskingCheckpointStore.js';
import { askedOfMasking } from '../../modules/dataops/maskingLine.js';
import { MaskingsWaiting, type KeptMasking } from '../../modules/dataops/maskingsWaiting.js';
import { MaskingJournals } from '../../modules/dataops/maskingWriteAhead.js';
import { BackupSetStore } from '../../modules/dataops/slices/backupSet.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { DataOpsWaitingHandler } from './DataOpsWaitingHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));

/** An id shaped as the org gives one, numbered. */
const idOf = (n: number): string => `003${String(n).padStart(12, '0')}`;

const FILTER = "LastName = 'A' OR LastName = 'B'";

/** Rules that name Contact alone, as a template written for people does. */
const PERSON_RULES: AnonymizationTemplateRule[] = [
  { fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' },
];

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
let deps: HandlerDeps;

beforeEach(() => {
  vi.clearAllMocks();
  query.mockResolvedValue({ totalSize: 4, records: [] });
  vi.mocked(getJsforceConnection).mockResolvedValue({ query } as never);
  kept = {};
  let id = 0;
  deps = {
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
    rowsOf: ({ asked, line }) =>
      line === 'unknown' ? undefined : asked?.where !== undefined ? { where: asked.where } : {},
  });
});

/**
 * Read them from a store that keeps one of Contact and of Account planned for
 * its person accounts: its template has no rule on Account, and was asked for
 * as it is.
 */
function keepsPersonAccounts(rulesNow = PERSON_RULES): void {
  const config = new ConfigStore(new InMemoryConfigStoreBackend());
  config.initialize();
  const checkpoints = new MaskingCheckpointStore(config);
  const objects = ['Contact', 'Account'];
  checkpoints.save({
    id: 'run-1',
    orgId: 'org-1',
    templateId: 'tpl-1',
    fingerprint: maskingFingerprint(PERSON_RULES, objects),
    asked: askedOfMasking({}, objects),
    savedAt: '2026-12-01T10:00:00.000Z',
    snapshot: false,
    objects: [
      { objectApiName: 'Contact', done: true, refused: [] },
      { objectApiName: 'Account', done: false, afterId: '001000000000009', refused: [] },
    ],
  });
  handler = new DataOpsWaitingHandler(
    deps,
    new MaskingsWaiting({
      checkpoints: () => checkpoints,
      journals: new MaskingJournals({
        backups: () => undefined,
        checkpoints: () => checkpoints,
        log: () => undefined,
        snapshots: () => ({ taken: [], has: () => false }),
        setOpen: () => false,
        writtenByOthers: () => [],
      }),
      sets: () => new BackupSetStore(config),
      writtenByOthers: () => [],
      isKept: () => false,
      templateOf: (id) => ({
        id,
        name: 'CCPA',
        description: '',
        complianceFramework: 'CCPA',
        rules: rulesNow,
      }),
    }),
  );
}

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

  it('counts the person accounts alone of a masking that planned Account for them', async () => {
    keepsPersonAccounts();
    expect(await ask({ orgId: 'org-1', count: true })).toMatchObject([{ id: 'run-1', left: 4 }]);
    expect(query.mock.calls).toEqual([
      ["SELECT COUNT() FROM Account WHERE (IsPersonAccount = true) AND Id > '001000000000009'"],
    ]);
  });

  it('leaves it uncounted once the rules changed, which no longer say of which accounts it was', async () => {
    keepsPersonAccounts([{ ...PERSON_RULES[0], ruleType: 'hash' }]);
    const [one] = await ask({ orgId: 'org-1', count: true });
    expect(one).toMatchObject({ id: 'run-1', notResumed: 'rulesChanged' });
    expect(one).not.toHaveProperty('left');
    expect(query).not.toHaveBeenCalled();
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
