import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { BaseMessage, SeedRunVerification } from '@sandforge/shared';

import { SeedVerifyHandler } from './SeedVerifyHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import {
  nodeSeedRunCreations,
  type SeedRunCreations,
} from '../../modules/seed/SeedRunCreations.js';
import type { SeedRunToVerify } from '../../modules/seed/SeedRunVerifier.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(async (orgId: string) => ({ orgId })),
}));

/** What the verifier was asked. */
const verifierCalls: SeedRunToVerify[] = [];
let verifierAnswer: SeedRunVerification | Error;
vi.mock('../../modules/seed/SeedRunVerifier.js', async (original) => {
  const actual = await original<typeof import('../../modules/seed/SeedRunVerifier.js')>();
  return {
    ...actual,
    SeedRunVerifier: class {
      async verify(input: SeedRunToVerify): Promise<SeedRunVerification> {
        verifierCalls.push(input);
        if (verifierAnswer instanceof Error) throw verifierAnswer;
        return verifierAnswer;
      }
    },
  };
});

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const TARGET = 'org-target';

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

function verification(overrides: Partial<SeedRunVerification> = {}): SeedRunVerification {
  return {
    verdict: 'verified',
    recordsVerdict: 'verified',
    verifiedAt: '2026-10-01T11:00:00.000Z',
    attempts: 2,
    objects: [],
    linksBy: 'declared',
    contactPoints: { records: 2, reachable: 0, fields: [] },
    ...overrides,
  };
}

describe('SeedVerifyHandler — seed:verify', () => {
  let dir: string;
  let store: ConfigStore;
  let creations: SeedRunCreations;
  let deps: HandlerDeps;
  let handler: SeedVerifyHandler;
  let running: Set<string>;
  let connected: Set<string>;

  const posted = <T extends BaseMessage>(type: string): T[] =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as T)
      .filter((m) => m.type === type);
  const errors = () =>
    posted<BaseMessage & { payload: { code: string; message: string } }>('seed:verify:error');

  async function ran(runId = 'run-1'): Promise<void> {
    const recorder = creations.recorder({
      runId,
      targetOrgId: TARGET,
      links: [
        { objectApiName: 'Contact', field: 'AccountId', parentObject: 'Account', parents: 'run' },
      ],
    });
    recorder.note('Account', [fakeId('001', 1)]);
    recorder.note('Contact', [fakeId('003', 1)]);
    await recorder.end({ status: 'success', objectResults: [] });
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    verifierCalls.length = 0;
    verifierAnswer = verification();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-seed-verify-'));
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    creations = nodeSeedRunCreations(dir);
    running = new Set();
    connected = new Set([TARGET]);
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
    handler = new SeedVerifyHandler(deps, (runId) => running.has(runId));
    handler.setRunCreations(creations);
    await ran();
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('verifies the run its file names, with the lookups it declared, and records the verdict in the audit trail, counts only', async () => {
    await handler.handle(buildMsg('seed:verify', { runId: 'run-1' }));

    const [input] = verifierCalls;
    expect(input.run.created).toEqual([
      { objectApiName: 'Account', ids: [fakeId('001', 1)] },
      { objectApiName: 'Contact', ids: [fakeId('003', 1)] },
    ]);
    expect(input.run.links).toEqual([
      { objectApiName: 'Contact', field: 'AccountId', parentObject: 'Account', parents: 'run' },
    ]);
    expect(
      posted<BaseMessage & { payload: { verification: SeedRunVerification } }>(
        'seed:verify:response',
      )[0]?.payload.verification.verdict,
    ).toBe('verified');
    const [entry] = new AuditTrailStore(store).list().entries;
    expect(entry).toMatchObject({
      action: 'seed_verify',
      module: 'seed',
      verdict: 'verified',
      details: { runId: 'run-1', reachableContactPoints: 0 },
    });
    expect(JSON.stringify(entry)).not.toContain(fakeId('003', 1));
  });

  it.each([
    ['a run nothing of which is kept', 'never-ran', 'NOT_KEPT', () => undefined],
    ['a run still writing', 'run-1', 'RUNNING', () => running.add('run-1')],
    ['a target no longer connected', 'run-1', 'ORG_GONE', () => connected.delete(TARGET)],
  ])('refuses %s before anything is read, under its code', async (_label, runId, code, set) => {
    set();

    await handler.handle(buildMsg('seed:verify', { runId }));

    expect(errors()[0]?.payload.code).toBe(code);
    expect(verifierCalls).toHaveLength(0);
  });

  it('refuses a run whose removal took every record it created', async () => {
    await creations.updateRemoval('run-1', (state) => ({ ...state, removalLeft: [] }));

    await handler.handle(buildMsg('seed:verify', { runId: 'run-1' }));

    expect(errors()[0]?.payload.code).toBe('NOTHING_TO_VERIFY');
    expect(verifierCalls).toHaveLength(0);
  });

  it('refuses a run whose removals are kept and do not read, saying which file and what to do of it', async () => {
    await creations.updateRemoval('run-1', (state) => ({ ...state, removalLeft: [] }));
    const kept = creations.pathOf('run-1').replace(/ndjson$/, 'removal.json');
    expect(fs.existsSync(kept)).toBe(true);
    fs.writeFileSync(kept, '{"removalLeft":');

    await handler.handle(buildMsg('seed:verify', { runId: 'run-1' }));

    expect(errors()[0]?.payload.code).toBe('RUN_UNREAD');
    expect(errors()[0]?.payload.message).toContain(
      'which does not read (it is not JSON). Put that',
    );
    expect(verifierCalls).toHaveLength(0);
  });

  it('says a verification that failed, retryable, and records it as failed', async () => {
    verifierAnswer = new Error('the org did not answer');

    await handler.handle(buildMsg('seed:verify', { runId: 'run-1' }));

    expect(errors()[0]?.payload).toMatchObject({ code: 'VERIFY_ERROR', retryable: true });
    expect(new AuditTrailStore(store).list().entries[0]).toMatchObject({
      action: 'seed_verify',
      outcome: 'failure',
    });
  });

  it('leaves every other message to the other handlers', async () => {
    expect(await handler.handle(buildMsg('seed:remove', { runId: 'run-1' }))).toBe(false);
  });
});
