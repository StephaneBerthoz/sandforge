import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  AuditLogEntry,
  BaseMessage,
  ForgeExecutionResult,
  ForgeGraphNode,
  MaskingVerification,
} from '@sandforge/shared';
import { ForgeHandler, NOT_ANONYMIZED } from './ForgeHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const mockGetJsforceConnection = vi.fn();
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: (...args: unknown[]) => mockGetJsforceConnection(...args),
}));
vi.mock('../../modules/forge/RunVerifier.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../modules/forge/RunVerifier.js')>();
  return { ...actual, verifiedOrg: (conn: { name: string }) => ({ org: conn.name }) };
});
// The verification of the values is tested on its own: here, what the
// handler hands it and what it makes of the answer.
const mockVerifyCloneMasking = vi.fn();
vi.mock('../../modules/forge/forgeMaskingVerify.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../modules/forge/forgeMaskingVerify.js')>();
  return {
    ...actual,
    verifyCloneMasking: (...args: unknown[]) => mockVerifyCloneMasking(...args),
  };
});

/*
 * A run that anonymized has its values verified from its results: the page
 * names the run; the extension reads from its history what the run created,
 * what it anonymized and the orgs it read from and wrote to, sets each copy
 * against its source record, and keeps what it found on the run's entry, in
 * the window for its attestation, and in the audit trail.
 */

/** A node of the run's graph, its personal fields selected. */
function node(objectApiName: string, anonymizeFields: string[]): ForgeGraphNode {
  return {
    objectApiName,
    included: true,
    fieldCount: 12,
    piiFields: [],
    anonymizeFields,
  } as unknown as ForgeGraphNode;
}

/** A run of the history that anonymized: a contact created, its account linked to. */
function pastRun(overrides: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult {
  return {
    forgeId: 'forge-run',
    status: 'success',
    graph: {
      nodes: [node('Contact', ['Email', 'LastName']), node('Account', [])],
      edges: [],
      totalRecords: 0,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    },
    duration: 60_000,
    timestamp: '2026-10-01T08:00:00.000Z',
    idRemapCount: 2,
    idRemapTable: {
      '003000000000001SRC': '003000000000101AAA',
      '001000000000002SRC': '001000000000102AAA',
    },
    idRemapExisting: ['001000000000002SRC'],
    idRemapCreated: [{ objectApiName: 'Contact', sourceIds: ['003000000000001SRC'] }],
    createdCount: 1,
    targetOrgId: 'tgt-org',
    sourceOrgId: 'src-org',
    config: {
      inputMode: 'record',
      depth: 'direct',
      anonymizePII: true,
      anonymizationMode: 'everything',
      skipEmpty: true,
      batchSize: 'auto',
      fieldMappings: { Contact: { Title: 'Job_Title__c' } },
    },
    ...overrides,
  };
}

/** What the verification found: an address left in a copy. */
const FOUND: MaskingVerification = {
  verificationId: 'forge-verify-values-ext-1',
  backupId: 'forge-run',
  from: 'clone',
  org: { name: 'TGT-ORG', type: 'Sandbox' },
  source: { name: 'SRC-ORG' },
  anonymizationMode: 'everything',
  rules: [{ objectApiName: 'Contact', fieldApiName: 'Email' }],
  runId: 'forge-run',
  objects: [
    {
      objectApiName: 'Contact',
      kept: 1,
      verified: 1,
      gone: 0,
      notRead: 0,
      fields: [
        {
          fieldApiName: 'Email',
          compared: 1,
          left: 1,
          asItsRuleWrites: 0,
          leftIds: ['003000000000101AAA'],
        },
      ],
      elsewhere: [],
      textFields: 4,
    },
  ],
  totals: {
    kept: 1,
    verified: 1,
    valuesLeft: 1,
    foundElsewhere: 0,
    gone: 0,
    notRead: 0,
    notKept: 0,
    historyLeft: 0,
    reachable: 0,
    sourceGone: 0,
    changedInSource: 0,
  },
  reads: { requests: 4, maxRequests: 1000, stoppedAtBound: false, durationMs: 50 },
  verdict: 'left',
  verifiedAt: '2026-10-01T09:00:00.000Z',
  history: null,
};

describe('forge:verify-masking:request', () => {
  let deps: HandlerDeps;
  let data: Map<string, unknown>;
  let handler: ForgeHandler;
  let registered: Set<string>;
  let held: Array<{ verification: MaskingVerification; orgId: string }>;

  function request(payload: Record<string, unknown>): InboundRequest {
    return inboundRequest({
      id: 'wv-values',
      type: 'forge:verify-masking:request',
      timestamp: Date.now(),
      payload,
    } as BaseMessage);
  }

  function posted(): Array<BaseMessage & { payload: Record<string, unknown> }> {
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map((call) => call[0] as BaseMessage & { payload: Record<string, unknown> });
  }

  /** The one refusal posted, and that nothing was read from an org. */
  function refusedWith(code: string): string {
    expect(mockGetJsforceConnection).not.toHaveBeenCalled();
    expect(mockVerifyCloneMasking).not.toHaveBeenCalled();
    expect(posted()).toHaveLength(1);
    expect(posted()[0]).toMatchObject({
      type: 'forge:verify-masking:error',
      correlationId: 'wv-values',
      payload: { code },
    });
    return String(posted()[0]!.payload.message);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockVerifyCloneMasking.mockResolvedValue(FOUND);
    data = new Map<string, unknown>([['forge:history', [pastRun()]]]);
    registered = new Set(['tgt-org', 'src-org']);
    held = [];
    mockGetJsforceConnection.mockImplementation(async (orgId: string) => ({ name: orgId }));
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn((orgId: string) =>
          registered.has(orgId)
            ? { id: orgId, alias: orgId.toUpperCase(), orgType: 'Sandbox' }
            : undefined,
        ),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
      configStore: {
        get: vi.fn((key: string) => data.get(key)),
        set: vi.fn((key: string, value: unknown) => {
          data.set(key, value);
        }),
      } as unknown as HandlerDeps['configStore'],
      secretVault: {} as unknown as HandlerDeps['secretVault'],
      authProvider: {} as unknown as HandlerDeps['authProvider'],
      sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
      nextId: () => `ext-${++ids}`,
    };
    handler = new ForgeHandler(deps);
    handler.setMaskingsHeld({ keep: (verification, orgId) => held.push({ verification, orgId }) });
  });

  it('sets the copies of what the run anonymized against their source records, in both orgs', async () => {
    expect(await handler.handle(request({ forgeId: 'forge-run' }))).toBe(true);

    expect(mockGetJsforceConnection.mock.calls.map((call) => call[0])).toEqual([
      'tgt-org',
      'src-org',
    ]);
    const [orgs, clone, options] = mockVerifyCloneMasking.mock.calls[0]!;
    expect(orgs).toEqual({ source: { org: 'src-org' }, target: { org: 'tgt-org' } });
    expect(clone).toEqual({
      runId: 'forge-run',
      records: [{ objectApiName: 'Contact', ids: ['003000000000101AAA'] }],
      remapTable: pastRun().idRemapTable,
      anonymized: { Contact: ['Email', 'LastName'] },
      mode: 'everything',
      contactPointsNeutralized: true,
      fieldMappings: { Contact: { Title: 'Job_Title__c' } },
      startedAt: new Date('2026-10-01T07:59:00.000Z'),
    });
    expect(options).toMatchObject({
      target: { name: 'TGT-ORG', type: 'Sandbox' },
      source: { name: 'SRC-ORG', type: 'Sandbox' },
    });
    expect(posted()).toEqual([
      expect.objectContaining({
        type: 'forge:verify-masking:response',
        correlationId: 'wv-values',
        payload: { verification: FOUND },
      }),
    ]);
  });

  it('sets against their source what the run anonymized as it wrote, a parent from outside the graph included', async () => {
    // The graph names no field of an object no node knows the fields of,
    // which the run anonymized by its detector: its copies were read by
    // nothing, and the verdict said every copy was read.
    data.set('forge:history', [
      pastRun({
        idRemapTable: {
          ...pastRun().idRemapTable,
          a01000000000003SRC: 'a01000000000103AAA',
        },
        idRemapCreated: [
          { objectApiName: 'Contact', sourceIds: ['003000000000001SRC'] },
          { objectApiName: 'Invoice__c', sourceIds: ['a01000000000003SRC'] },
        ],
        anonymizedAsWritten: [
          { objectApiName: 'Contact', fields: ['Email', 'LastName'] },
          { objectApiName: 'Invoice__c', fields: ['Billing_Email__c'] },
        ],
      }),
    ]);

    await handler.handle(request({ forgeId: 'forge-run' }));

    const [, clone] = mockVerifyCloneMasking.mock.calls[0]!;
    expect(clone).toMatchObject({
      anonymized: { Contact: ['Email', 'LastName'], Invoice__c: ['Billing_Email__c'] },
    });
    expect(clone).not.toHaveProperty('fieldsNotRecorded');
  });

  it('counts apart, never compared, the copies of an object no node knows the fields of, for a run recorded before it named them', async () => {
    data.set('forge:history', [
      pastRun({
        idRemapTable: {
          ...pastRun().idRemapTable,
          a01000000000003SRC: 'a01000000000103AAA',
        },
        idRemapCreated: [
          { objectApiName: 'Contact', sourceIds: ['003000000000001SRC'] },
          { objectApiName: 'Invoice__c', sourceIds: ['a01000000000003SRC'] },
        ],
      }),
    ]);

    await handler.handle(request({ forgeId: 'forge-run' }));

    const [, clone] = mockVerifyCloneMasking.mock.calls[0]!;
    expect(clone).toMatchObject({
      anonymized: { Contact: ['Email', 'LastName'] },
      fieldsNotRecorded: ['Invoice__c'],
    });
  });

  it('verifies a run whose graph selected no field when it anonymized some as it wrote', async () => {
    data.set('forge:history', [
      pastRun({
        graph: { ...pastRun().graph, nodes: [node('Contact', [])] },
        anonymizedAsWritten: [{ objectApiName: 'Contact', fields: ['Email'] }],
      }),
    ]);

    await handler.handle(request({ forgeId: 'forge-run' }));

    expect(mockVerifyCloneMasking.mock.calls[0]![1]).toMatchObject({
      anonymized: { Contact: ['Email'] },
    });
  });

  it("keeps what it found on the run's entry, and holds it for its attestation in the target", async () => {
    await handler.handle(request({ forgeId: 'forge-run' }));

    const history = data.get('forge:history') as ForgeExecutionResult[];
    expect(history[0]!.maskingVerification).toEqual(FOUND);
    expect(held).toEqual([{ verification: FOUND, orgId: 'tgt-org' }]);
  });

  it('records the verification in the audit trail as a masking verification of Forge, counts only', async () => {
    await handler.handle(request({ forgeId: 'forge-run' }));

    const [entry] = (data.get('audit:trail') as AuditLogEntry[] | undefined) ?? [];
    expect(entry).toMatchObject({ action: 'masking_verify', module: 'forge', outcome: 'failure' });
    expect(JSON.stringify(entry)).not.toContain('003000000000101AAA');
  });

  it('refuses a run that did not anonymize, and reads nothing', async () => {
    data.set('forge:history', [pastRun({ config: { ...pastRun().config!, anonymizePII: false } })]);

    await handler.handle(request({ forgeId: 'forge-run' }));

    expect(refusedWith(NOT_ANONYMIZED)).toContain('This run did not anonymize');
  });

  it('refuses a run whose source org is no longer registered, and reads nothing', async () => {
    registered.delete('src-org');

    await handler.handle(request({ forgeId: 'forge-run' }));

    expect(refusedWith('SOURCE_UNAVAILABLE')).toContain('Connect it again');
  });

  it('refuses as Verify does a simulation and a run gone from the history', async () => {
    data.set('forge:history', [pastRun({ dryRun: true })]);
    await handler.handle(request({ forgeId: 'forge-run' }));
    expect(refusedWith('SIMULATION')).toContain('A simulation wrote nothing');

    vi.mocked(deps.broker.postToWebview).mockClear();
    await handler.handle(request({ forgeId: 'forge-gone' }));
    expect(refusedWith('RUN_NOT_IN_HISTORY')).toContain('no longer in the Forge history');
  });
});
