import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  BaseMessage,
  SyncConfig,
  SyncHistoryEntry,
  SyncRunVerification,
} from '@sandforge/shared';

import { SyncVerifyHandler } from './SyncVerifyHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { SyncConfigStore } from '../../modules/sync/SyncConfigStore.js';
import {
  nodeSyncRunCreations,
  type SyncRunCreations,
} from '../../modules/sync/SyncRunCreations.js';
import type { FieldsNotAsRead } from '../../modules/sync/notAsRead.js';
import type { SyncRunToVerify } from '../../modules/sync/SyncRunVerifier.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(async (orgId: string) => ({ orgId })),
}));

/** What the verifier was built with and asked. */
const verifierCalls: Array<{ deps: { source: unknown }; input: SyncRunToVerify }> = [];
let verifierAnswer: SyncRunVerification;
vi.mock('../../modules/sync/SyncRunVerifier.js', async (original) => {
  const actual = await original<typeof import('../../modules/sync/SyncRunVerifier.js')>();
  return {
    ...actual,
    SyncRunVerifier: class {
      constructor(private readonly deps: { source: unknown }) {}
      async verify(input: SyncRunToVerify): Promise<SyncRunVerification> {
        verifierCalls.push({ deps: this.deps, input });
        return verifierAnswer;
      }
    },
  };
});

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number, tail = 'AAA'): string =>
  `${prefix}${String(n).padStart(12, '0')}${tail}`;

const TARGET = 'org-target';
const SOURCE = 'org-source';

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

function config(overrides: Partial<SyncConfig> = {}): SyncConfig {
  return {
    id: 'cfg-1',
    name: 'Contacts',
    description: '',
    sourceOrgId: SOURCE,
    targetOrgId: TARGET,
    direction: 'source_to_target',
    mode: 'full',
    objects: [
      {
        objectApiName: 'Contact',
        operation: 'insert',
        fieldMappings: [{ sourceField: 'Title', targetField: 'Department', type: 'rename' }],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        batchSize: 200,
        insertOrder: 0,
      },
    ],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

function verification(overrides: Partial<SyncRunVerification> = {}): SyncRunVerification {
  return {
    verdict: 'verified',
    recordsVerdict: 'verified',
    verifiedAt: '2026-10-01T11:00:00.000Z',
    attempts: 2,
    objects: [],
    writes: [{ objectApiName: 'Contact', created: 1, updated: 0 }],
    rewritten: [],
    contactPoints: { records: 1, reachable: 0, fields: [] },
    ...overrides,
  };
}

describe('SyncVerifyHandler — sync:verify', () => {
  let dir: string;
  let store: ConfigStore;
  let creations: SyncRunCreations;
  let deps: HandlerDeps;
  let handler: SyncVerifyHandler;
  let history: SyncHistoryEntry[];
  let running: Set<string>;
  let connected: Set<string>;

  const posted = <T extends BaseMessage>(type: string): T[] =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as T)
      .filter((m) => m.type === type);
  const errors = () =>
    posted<BaseMessage & { payload: { code: string; message: string } }>('sync:verify:error');

  async function ran(runId = 'run-1', notAsRead?: FieldsNotAsRead): Promise<void> {
    const recorder = creations.recorder({
      runId,
      configId: 'cfg-1',
      configName: 'Contacts',
      sourceOrgId: SOURCE,
      targetOrgId: TARGET,
    });
    if (notAsRead) recorder.notAsRead?.('Contact', notAsRead);
    recorder.note('Contact', [fakeId('003', 1)]);
    recorder.copies?.('Contact', [[fakeId('003', 1, 'SRC'), fakeId('003', 1)]]);
    await recorder.end({ status: 'success' });
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    verifierCalls.length = 0;
    verifierAnswer = verification();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-sync-verify-'));
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    creations = nodeSyncRunCreations(dir);
    history = [];
    running = new Set();
    connected = new Set([TARGET, SOURCE]);
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn((orgId: string) =>
          connected.has(orgId) ? { orgType: 'Sandbox', alias: orgId, metadata: {} } : undefined,
        ),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: store,
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      nextId: () => String(++n),
    };
    handler = new SyncVerifyHandler(deps, { list: () => history }, (runId) => running.has(runId));
    handler.setRunCreations(creations);
    await ran();
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('verifies the run its file names, with the configuration its history entry ran, and records the verdict in the audit trail, counts only', async () => {
    history = [
      {
        id: 'h-1',
        configSnapshot: config({ keepContactPoints: true }),
        startTime: '2026-10-01T09:59:00.000Z',
        endTime: '2026-10-01T10:00:00.000Z',
        triggeredBy: 'manual',
        result: {
          created: { runId: 'run-1', objects: [], files: 0 },
          objectResults: [
            {
              objectApiName: 'Contact',
              writtenWithoutFields: {
                rows: 1,
                fields: [{ field: 'Title', refusedBy: 'validation' }],
              },
              lookupsLeftOut: [
                { records: 5, fields: ['AccountId'], reason: 'notInTarget' },
                { records: 1, fields: ['AccountId'], reason: 'notReached' },
              ],
            },
          ],
        },
      } as unknown as SyncHistoryEntry,
    ];

    await handler.handle(buildMsg('sync:verify', { runId: 'run-1' }));

    const [{ input }] = verifierCalls;
    expect(input.run.copies).toEqual({ [fakeId('003', 1, 'SRC')]: fakeId('003', 1) });
    expect(input.objects?.[0]?.fieldMappings).toEqual([
      { sourceField: 'Title', targetField: 'Department', type: 'rename' },
    ]);
    expect(input.writtenWithout).toEqual({ Contact: { Title: 'some' } });
    expect(input.lookupsLeftOut).toEqual({ Contact: { AccountId: 1 } });
    expect(input.keepContactPoints).toBe(true);
    expect(
      posted<BaseMessage & { payload: { verification: SyncRunVerification } }>(
        'sync:verify:response',
      )[0]?.payload.verification.verdict,
    ).toBe('verified');
    const [entry] = new AuditTrailStore(store).list().entries;
    expect(entry).toMatchObject({ action: 'sync_verify', module: 'sync', verdict: 'verified' });
    expect(JSON.stringify(entry)).not.toContain(fakeId('003', 1));
  });

  it('leaves out of the comparison the fields the run anonymized, as its history entry names them', async () => {
    history = [
      {
        id: 'h-1',
        configSnapshot: config(),
        startTime: '2026-10-01T09:59:00.000Z',
        endTime: '2026-10-01T10:00:00.000Z',
        triggeredBy: 'manual',
        result: {
          created: { runId: 'run-1', objects: [], files: 0 },
          objectResults: [],
          anonymization: {
            fields: { Contact: ['Email', 'LastName'] },
            saltFingerprint: 'a1b2c3d4e5f6',
            saltSource: 'secretStorage',
          },
        },
      } as unknown as SyncHistoryEntry,
    ];

    await handler.handle(buildMsg('sync:verify', { runId: 'run-1' }));

    expect(verifierCalls[0]?.input.anonymized).toEqual({ Contact: ['Email', 'LastName'] });
  });

  it('leaves out of the comparison the short texts the run redacted, beside the fields it anonymized', async () => {
    history = [
      {
        id: 'h-1',
        configSnapshot: config(),
        startTime: '2026-10-01T09:59:00.000Z',
        endTime: '2026-10-01T10:00:00.000Z',
        triggeredBy: 'manual',
        result: {
          created: { runId: 'run-1', objects: [], files: 0 },
          objectResults: [],
          anonymization: {
            fields: { Contact: ['Email', 'LastName'] },
            shortTexts: { Contact: ['Title'], Lead: ['Title'] },
            saltFingerprint: 'a1b2c3d4e5f6',
            saltSource: 'secretStorage',
          },
        },
      } as unknown as SyncHistoryEntry,
    ];

    await handler.handle(buildMsg('sync:verify', { runId: 'run-1' }));

    expect(verifierCalls[0]?.input.anonymized).toEqual({
      Contact: ['Email', 'LastName', 'Title'],
      Lead: ['Title'],
    });
  });

  it('gives the page the short texts it left out apart from the fields the run anonymized', async () => {
    history = [
      {
        id: 'h-1',
        configSnapshot: config(),
        startTime: '2026-10-01T09:59:00.000Z',
        endTime: '2026-10-01T10:00:00.000Z',
        triggeredBy: 'manual',
        result: {
          created: { runId: 'run-1', objects: [], files: 0 },
          objectResults: [],
          anonymization: {
            fields: { Contact: ['Email', 'LastName'] },
            shortTexts: { Contact: ['Title'] },
            matchedAsRead: { Opportunity: 'Name' },
            keysAsRead: { Contact: ['Badge__c'] },
            saltFingerprint: 'a1b2c3d4e5f6',
            saltSource: 'secretStorage',
          },
        },
      } as unknown as SyncHistoryEntry,
    ];
    // What the verifier answers of the fields it was told to leave out: all of them.
    verifierAnswer = verification({
      rewritten: [
        {
          objectApiName: 'Contact',
          compared: 1,
          sourceChanged: 0,
          targetChanged: 0,
          notInSource: 0,
          fields: [],
          anonymized: ['Email', 'LastName', 'Title'],
        },
      ],
    });

    await handler.handle(buildMsg('sync:verify', { runId: 'run-1' }));

    const [response] = posted<BaseMessage & { payload: { verification: SyncRunVerification } }>(
      'sync:verify:response',
    );
    expect(response?.payload.verification.rewritten[0]).toMatchObject({
      anonymized: ['Email', 'LastName'],
      shortTexts: ['Title'],
    });
    // And what it left as read that holds personal data, its verdict saying nothing of it.
    expect(response?.payload.verification.leftAsRead).toEqual({
      Opportunity: ['Name'],
      Contact: ['Badge__c'],
    });
  });

  it('reads the configuration as it is saved for a run no history entry holds, and its pairs', async () => {
    new SyncConfigStore(store).save(config());

    await handler.handle(buildMsg('sync:verify', { runId: 'run-1' }));

    const [{ input }] = verifierCalls;
    expect(input.objects?.[0]?.objectApiName).toBe('Contact');
    expect(input.keepContactPoints).toBe(false);
    expect(input.earlierCopies).toEqual({});
  });

  it('leaves out, for a run no history entry holds any more, the fields its file names', async () => {
    new SyncConfigStore(store).save(config());
    await ran('run-2', {
      anonymized: ['Email'],
      shortTexts: ['Title'],
      without: ['Fax'],
      asRead: ['LastName'],
    });
    verifierAnswer = verification({
      rewritten: [
        {
          objectApiName: 'Contact',
          compared: 1,
          sourceChanged: 0,
          targetChanged: 0,
          notInSource: 0,
          fields: [],
          anonymized: ['Email', 'Title'],
        },
      ],
    });

    await handler.handle(buildMsg('sync:verify', { runId: 'run-2' }));

    const [{ input }] = verifierCalls;
    expect(input.anonymized).toEqual({ Contact: ['Email', 'Title'] });
    expect(input.writtenWithout).toEqual({ Contact: { Fax: 'some' } });
    expect(input).not.toHaveProperty('anonymizationUnknown');
    const [response] = posted<BaseMessage & { payload: { verification: SyncRunVerification } }>(
      'sync:verify:response',
    );
    expect(response?.payload.verification.rewritten[0]).toMatchObject({
      anonymized: ['Email'],
      shortTexts: ['Title'],
    });
    expect(response?.payload.verification.leftAsRead).toEqual({ Contact: ['LastName'] });
  });

  it('says that what such a run anonymized is not known when its file is older than their names, but of a configuration that anonymizes nothing', async () => {
    const [runFile] = fs
      .readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ndjson'));
    const file = path.join(dir, String(runFile));
    fs.writeFileSync(
      file,
      fs.readFileSync(file, 'utf8').replace('"namesNotAsRead":true,', ''),
      'utf8',
    );
    new SyncConfigStore(store).save(config());

    await handler.handle(buildMsg('sync:verify', { runId: 'run-1' }));
    new SyncConfigStore(store).save(config({ anonymize: false }));
    await handler.handle(buildMsg('sync:verify', { runId: 'run-1' }));

    expect(verifierCalls[0]?.input.anonymizationUnknown).toBe(true);
    expect(verifierCalls[1]?.input).not.toHaveProperty('anonymizationUnknown');
  });

  it('compares no field of a run whose configuration is neither in its history entry nor saved', async () => {
    await handler.handle(buildMsg('sync:verify', { runId: 'run-1' }));

    expect(verifierCalls[0]?.input.configurationUnknown).toBe(
      'the configuration this run ran is neither in its history entry nor saved',
    );
  });

  it('checks nothing against a source that is no longer connected, and says why', async () => {
    connected.delete(SOURCE);

    await handler.handle(buildMsg('sync:verify', { runId: 'run-1' }));

    expect(verifierCalls[0]?.deps.source).toEqual({
      unavailable: 'The org this run read from is no longer connected.',
    });
  });

  it.each([
    ['a run nothing of which is kept', 'never-ran', 'NOT_KEPT', () => undefined],
    ['a run still writing', 'run-1', 'RUNNING', () => running.add('run-1')],
    ['a target no longer connected', 'run-1', 'ORG_GONE', () => connected.delete(TARGET)],
  ])('refuses %s before anything is read, under its code', async (_label, runId, code, set) => {
    set();

    await handler.handle(buildMsg('sync:verify', { runId }));

    expect(errors()[0]?.payload.code).toBe(code);
    expect(verifierCalls).toHaveLength(0);
  });

  it('refuses a run whose removal took back everything it wrote', async () => {
    await creations.updateRemoval('run-1', (state) => ({ ...state, removalLeft: [] }));

    await handler.handle(buildMsg('sync:verify', { runId: 'run-1' }));

    expect(errors()[0]?.payload.code).toBe('NOTHING_TO_VERIFY');
  });

  it('refuses a run whose removals are kept and do not read, saying which file and what to do of it', async () => {
    await creations.updateRemoval('run-1', (state) => ({ ...state, removalLeft: [] }));
    const kept = creations.pathOf('run-1').replace(/ndjson$/, 'removal.json');
    expect(fs.existsSync(kept)).toBe(true);
    fs.writeFileSync(kept, '{"removalLeft":');

    await handler.handle(buildMsg('sync:verify', { runId: 'run-1' }));

    expect(errors()[0]?.payload.code).toBe('RUN_UNREAD');
    expect(errors()[0]?.payload.message).toContain(
      'which does not read (it is not JSON). Put that',
    );
    expect(verifierCalls).toHaveLength(0);
  });

  it('says of a run that only deleted what the source had deleted that it wrote no record, never that a removal took it back', async () => {
    // A delta run with nothing else to carry: told that a removal had taken
    // back everything it wrote, though none had ever run.
    const recorder = creations.recorder({
      runId: 'run-deletes',
      configId: 'cfg-1',
      configName: 'Contacts',
      sourceOrgId: SOURCE,
      targetOrgId: TARGET,
    });
    recorder.deleted?.('Contact', [fakeId('003', 7), fakeId('003', 8), fakeId('003', 9)]);
    await recorder.end({ status: 'success' });

    await handler.handle(buildMsg('sync:verify', { runId: 'run-deletes' }));

    expect(errors()[0]?.payload).toMatchObject({
      code: 'NOTHING_TO_VERIFY',
      message:
        'The run created and wrote over no record: it deleted 3 record(s) as the source had ' +
        'deleted them, which its removal brings back from the recycle bin. There is nothing of ' +
        'it to verify.',
    });
    expect(errors()[0]?.payload.message).not.toContain('removal took');
    expect(verifierCalls).toHaveLength(0);
  });

  it('counts apart, of what such a run deleted, what no removal brings back', async () => {
    const recorder = creations.recorder({
      runId: 'run-deletes',
      configId: 'cfg-1',
      configName: 'Contacts',
      sourceOrgId: SOURCE,
      targetOrgId: TARGET,
    });
    recorder.deleted?.('Contact', [fakeId('003', 7), fakeId('003', 8), fakeId('003', 9)]);
    recorder.notComingBack?.('Contact', [fakeId('003', 7)]);
    await recorder.end({ status: 'success' });

    await handler.handle(buildMsg('sync:verify', { runId: 'run-deletes' }));

    expect(errors()[0]?.payload.message).toContain(
      'it deleted 3 record(s) as the source had deleted them, which its removal brings back from ' +
        'the recycle bin, but for 1 deleted before a record they hang from or name. There is',
    );
  });

  it('counts among them the relations its removal makes again under new Ids', async () => {
    const recorder = creations.recorder({
      runId: 'run-relations',
      configId: 'cfg-1',
      configName: 'Accounts',
      sourceOrgId: SOURCE,
      targetOrgId: TARGET,
    });
    const relation = fakeId('07k', 7);
    recorder.relationsKept?.('sync-before-1', [relation]);
    recorder.deleted?.('Account', [fakeId('001', 8)]);
    recorder.deleted?.('AccountContactRelation', [relation]);
    recorder.notComingBack?.('AccountContactRelation', [relation]);
    await recorder.end({ status: 'success' });
    store.set('backup:sync-before-1', { timestamp: '2026-10-13T09:00:00.000Z' });

    await handler.handle(buildMsg('sync:verify', { runId: 'run-relations' }));

    expect(errors()[0]?.payload.message).toContain(
      'which its removal brings back from the recycle bin, 1 of them made again under new Ids. ',
    );

    // The backup that kept what they held was deleted: no removal makes them again.
    store.delete('backup:sync-before-1');
    await handler.handle(buildMsg('sync:verify', { runId: 'run-relations' }));

    expect(errors()[1]?.payload.message).toContain(
      'it deleted 2 record(s) as the source had deleted them, which its removal brings back from ' +
        'the recycle bin, but for 1 deleted before a record they hang from or name. ',
    );
  });

  it('says a verification that failed, retryable, and records it as failed', async () => {
    verifierAnswer = undefined as unknown as SyncRunVerification;
    vi.spyOn(SyncConfigStore.prototype, 'load').mockImplementation(() => {
      throw new Error('store unreadable');
    });

    await handler.handle(buildMsg('sync:verify', { runId: 'run-1' }));

    expect(errors()[0]?.payload).toMatchObject({ code: 'VERIFY_ERROR', retryable: true });
    expect(new AuditTrailStore(store).list().entries[0]).toMatchObject({
      action: 'sync_verify',
      outcome: 'failure',
    });
  });
});
