import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  AuditLogEntry,
  BaseMessage,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeGraphNode,
  MaskingVerification,
} from '@sandforge/shared';
import { ForgeHandler, NOT_ANONYMIZED } from './ForgeHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import type { ExecutionSummary } from '../../modules/forge/ForgeExecutor.js';
import type { CloneOrg } from '../../modules/forge/forgeMaskingVerify.js';
import { forgeRunResult } from '../../modules/forge/runResult.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const mockGetJsforceConnection = vi.fn();
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: (...args: unknown[]) => mockGetJsforceConnection(...args),
}));
vi.mock('../../modules/forge/RunVerifier.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../modules/forge/RunVerifier.js')>();
  // A connection that carries an org of its own is read as that org.
  return {
    ...actual,
    verifiedOrg: (conn: { name: string; org?: unknown }) => conn.org ?? { org: conn.name },
  };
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
      recordId: '003000000000001SRC',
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

  it('says of a run that took up another that it did, whose texts may hold a name no copy holds', async () => {
    data.set('forge:history', [pastRun({ retryOf: 'forge-first', resumed: true })]);
    await handler.handle(request({ forgeId: 'forge-run' }));
    expect(mockVerifyCloneMasking.mock.calls[0]![1]).toMatchObject({ takenUp: true });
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
      // What its graph did not name, read in the describe of each object it knew.
      notNamed: { Contact: expect.any(Function), Account: expect.any(Function) },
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

  it.each(['same', 'me'] as const)(
    'looks for the users of a run whose owners are the %s as that run did',
    async (choice) => {
      const owners = {
        choice,
        kept: 0,
        byUsername: 0,
        toRunningUser: 1,
        reasons: { notInTarget: 0, inactive: 0, queueMissing: 0 },
      };
      data.set('forge:history', [pastRun({ owners })]);

      await handler.handle(request({ forgeId: 'forge-run' }));

      const clone = mockVerifyCloneMasking.mock.calls[0]![1];
      expect(clone.ownersKept).toBe(choice === 'same' ? true : undefined);
    },
  );

  it('looks for no user of a run told to keep the same owners that sent no record with one', async () => {
    const { config } = pastRun();
    const keptBy = async (change: Partial<ForgeExecutionResult>): Promise<unknown> => {
      data.set('forge:history', [pastRun(change)]);
      mockVerifyCloneMasking.mockClear();
      await handler.handle(request({ forgeId: 'forge-run' }));
      return mockVerifyCloneMasking.mock.calls[0]![1].ownersKept;
    };

    expect(await keptBy({ config: { ...config!, owners: 'same' } })).toBe(true);
    expect(await keptBy({ config: { ...config!, owners: 'me' } })).toBeUndefined();
    // What it says of its texts, whatever it was started with.
    const namesInTexts = { people: 0, companies: 0, ownersKept: true as const };
    expect(await keptBy({ namesInTexts })).toBe(true);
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

  it('says which of the fields it was to anonymize the target did not show, so none is missed in the copies', async () => {
    data.set('forge:history', [
      pastRun({
        anonymizedAsWritten: [
          { objectApiName: 'Contact', fields: ['LastName'], notInTarget: ['Email'] },
        ],
      }),
    ]);

    await handler.handle(request({ forgeId: 'forge-run' }));

    expect(mockVerifyCloneMasking.mock.calls[0]![1]).toMatchObject({
      anonymized: { Contact: ['Email', 'LastName'] },
      notInTarget: { Contact: ['Email'] },
    });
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

  it('verifies a run that read short texts alone, handing them to the verification by object', async () => {
    // Refused NOT_ANONYMIZED, the run's copies were read by nothing, where
    // the command line's --values read them.
    data.set('forge:history', [
      pastRun({
        graph: { ...pastRun().graph, nodes: [node('Contact', [])] },
        anonymizedAsWritten: [],
        shortTexts: [
          { objectApiName: 'Contact', fields: ['Title'] },
          { objectApiName: 'Account', fields: [] },
        ],
      }),
    ]);

    await handler.handle(request({ forgeId: 'forge-run' }));

    expect(mockVerifyCloneMasking.mock.calls[0]![1]).toMatchObject({
      anonymized: {},
      shortTexts: { Contact: ['Title'] },
    });
    expect(posted()).toEqual([expect.objectContaining({ type: 'forge:verify-masking:response' })]);
  });

  it('refuses as before a run recorded before it kept its short texts, when it anonymized no field', async () => {
    data.set('forge:history', [
      pastRun({
        graph: { ...pastRun().graph, nodes: [node('Contact', [])] },
        anonymizedAsWritten: [],
      }),
    ]);

    await handler.handle(request({ forgeId: 'forge-run' }));

    expect(refusedWith(NOT_ANONYMIZED)).toContain('This run did not anonymize');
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
    expect(refusedWith('VERIFY_NOT_IN_HISTORY')).toContain('no longer in the Forge history');
  });
});

/*
 * The same request through the verification itself, `verifyCloneMasking`,
 * over two orgs that answer reads by Id: the run's entry built from its
 * executor's summary as the handler records it (`forgeRunResult`).
 */
describe('forge:verify-masking:request, read through the verification of the values', () => {
  const CONTACT_SOURCE = '003S00000000001AAA';
  const CONTACT_COPY = '003T00000000001AAA';
  const CASE_SOURCE = '500S00000000001AAA';
  const CASE_COPY = '500T00000000001AAA';
  /** Before the run began: a source record last modified then has not changed since. */
  const BEFORE_RUN = '2026-01-05T09:00:00.000Z';

  /** The fields of the run's objects, as both orgs describe them. */
  const FIELDS: Record<string, Array<{ name: string; type: string }>> = {
    Contact: [
      { name: 'Id', type: 'id' },
      { name: 'FirstName', type: 'string' },
      { name: 'LastName', type: 'string' },
      { name: 'LastModifiedDate', type: 'datetime' },
    ],
    Case: [
      { name: 'Id', type: 'id' },
      { name: 'Subject', type: 'string' },
      { name: 'LastModifiedDate', type: 'datetime' },
    ],
  };

  /** An org holding `rows`, read by Id as the verification reads it, each object asked kept. */
  function orgOf(rows: Record<string, Record<string, unknown>>): CloneOrg & { read: string[] } {
    const org = {
      read: [] as string[],
      describe: async (object: string) => ({ name: object, fields: FIELDS[object] ?? [] }),
      query: async (statement: string) => {
        const read = /^SELECT (.+) FROM (\w+) WHERE Id IN \((.+)\)$/.exec(statement);
        if (!read) throw new Error(`Not a read by Id: ${statement}`);
        org.read.push(read[2]!);
        const columns = read[1]!.split(', ');
        const ids = [...read[3]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
        const records = ids.flatMap((id) => {
          const row = rows[id];
          if (!row) return [];
          return [
            {
              attributes: { type: read[2] },
              ...Object.fromEntries(columns.map((c) => [c, row[c] ?? null])),
            },
          ];
        });
        return { totalSize: records.length, records };
      },
      // Asked of a task or an event alone, which these runs copied none of.
      queryAll: (statement: string) => org.query(statement),
    };
    return org;
  }

  /** What the run read: a contact whose name it anonymized, and a case it read the subject of. */
  const source = orgOf({
    [CONTACT_SOURCE]: {
      Id: CONTACT_SOURCE,
      FirstName: 'Paul',
      LastName: 'Okafor',
      LastModifiedDate: BEFORE_RUN,
    },
    [CASE_SOURCE]: {
      Id: CASE_SOURCE,
      Subject: 'Refund for Paul Okafor',
      LastModifiedDate: BEFORE_RUN,
    },
  });

  /** What it wrote: the contact under a made-up name, the case's subject as read. */
  function target(): CloneOrg & { read: string[] } {
    return orgOf({
      [CONTACT_COPY]: { Id: CONTACT_COPY, FirstName: 'Robin', LastName: 'Hale' },
      [CASE_COPY]: { Id: CASE_COPY, Subject: 'Refund for Paul Okafor' },
    });
  }

  /** The executor's summary of the run: the contact and the case created. */
  function summaryOf(change: Partial<ExecutionSummary>): ExecutionSummary {
    return {
      successCount: 2,
      updatedCount: 0,
      linkedCount: 0,
      wouldInsertCount: 0,
      failedCount: 0,
      skippedCount: 0,
      remapCount: 2,
      errors: [],
      truncatedObjects: [],
      remapTable: { [CONTACT_SOURCE]: CONTACT_COPY, [CASE_SOURCE]: CASE_COPY },
      existingRecords: [],
      existingSourceIds: [],
      updatedSourceIds: [],
      remapByObject: [
        { objectApiName: 'Contact', created: 1, linked: 0 },
        { objectApiName: 'Case', created: 1, linked: 0 },
      ],
      createdByObject: [
        { objectApiName: 'Contact', sourceIds: [CONTACT_SOURCE] },
        { objectApiName: 'Case', sourceIds: [CASE_SOURCE] },
      ],
      readByObject: [
        { objectApiName: 'Contact', read: 1 },
        { objectApiName: 'Case', read: 1 },
      ],
      failedReads: [],
      ...change,
    };
  }

  /** The run as the handler records it: its result, its configuration, its orgs. */
  function recorded(summary: ExecutionSummary, nodes: ForgeGraphNode[]): ForgeExecutionResult {
    const result = forgeRunResult(
      summary,
      { nodes, edges: [], totalRecords: 2, estimatedSizeMB: 0, estimatedDurationSeconds: 0 },
      { startedAt: Date.now() - 60_000, status: 'success' },
    );
    return {
      ...result,
      forgeId: 'forge-run',
      config: {
        inputMode: 'record',
        depth: 'direct',
        anonymizePII: true,
        anonymizationMode: 'everything',
        skipEmpty: true,
        batchSize: 'auto',
      },
      targetOrgId: 'tgt-org',
      sourceOrgId: 'src-org',
    };
  }

  let data: Map<string, unknown>;
  let handler: ForgeHandler;
  let deps: HandlerDeps;
  let copies: CloneOrg & { read: string[] };

  beforeEach(async () => {
    vi.clearAllMocks();
    const actual = await vi.importActual<
      typeof import('../../modules/forge/forgeMaskingVerify.js')
    >('../../modules/forge/forgeMaskingVerify.js');
    mockVerifyCloneMasking.mockImplementation(actual.verifyCloneMasking);
    copies = target();
    mockGetJsforceConnection.mockImplementation(async (orgId: string) => ({
      name: orgId,
      org: orgId === 'src-org' ? source : copies,
    }));
    data = new Map<string, unknown>();
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn((orgId: string) => ({
          id: orgId,
          alias: orgId.toUpperCase(),
          orgType: 'Sandbox',
        })),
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
  });

  /** What the request answered: the verification, or the refusal's code and words. */
  async function verified(): Promise<{
    verification?: MaskingVerification;
    code?: string;
    message?: string;
  }> {
    await handler.handle(
      inboundRequest({
        id: 'wv-values',
        type: 'forge:verify-masking:request',
        timestamp: Date.now(),
        payload: { forgeId: 'forge-run' },
      } as BaseMessage),
    );
    const [answer] = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map((call) => call[0] as BaseMessage & { payload: Record<string, unknown> });
    return answer?.type === 'forge:verify-masking:response'
      ? { verification: answer.payload.verification as MaskingVerification }
      : { code: String(answer?.payload.code), message: String(answer?.payload.message) };
  }

  it('finds in the subject of a case it read short texts of the name of a contact of the run', async () => {
    data.set('forge:history', [
      recorded(
        summaryOf({
          anonymizedAsWritten: [{ objectApiName: 'Contact', fields: ['FirstName', 'LastName'] }],
          shortTexts: [{ objectApiName: 'Case', fields: ['Subject'] }],
        }),
        [node('Contact', ['FirstName', 'LastName'])],
      ),
    ]);

    const { verification } = await verified();

    const ofCase = verification?.objects.find((o) => o.objectApiName === 'Case');
    expect(ofCase?.verified).toBe(1);
    expect(ofCase?.elsewhere).toEqual([
      { fieldApiName: 'Subject', as: 'name', records: 1, ids: [CASE_COPY] },
    ]);
    expect(verification?.verdict).toBe('left');
    expect(copies.read).toContain('Case');
  });

  it('reads a run that read short texts alone, never refused for anonymizing nothing', async () => {
    data.set('forge:history', [
      recorded(
        summaryOf({
          anonymizedAsWritten: [],
          shortTexts: [{ objectApiName: 'Case', fields: ['Subject'] }],
        }),
        [node('Contact', []), node('Case', [])],
      ),
    ]);

    const { verification, code } = await verified();

    expect(code).toBeUndefined();
    expect(verification?.objects.find((o) => o.objectApiName === 'Case')).toMatchObject({
      kept: 1,
      verified: 1,
      fields: [expect.objectContaining({ fieldApiName: 'Subject', method: 'redact', left: 0 })],
    });
    expect(copies.read).toContain('Case');
  });

  /** The contact of a run that anonymized, from a graph read with the anonymization off. */
  const unselected = (): ForgeGraphNode => ({
    ...node('Contact', []),
    piiFields: ['FirstName', 'LastName'],
  });

  it.each(['everything', 'standard'] as const)(
    'finds no clean copy of a run in the mode %s whose graph named its fields and selected none',
    async (anonymizationMode) => {
      copies = orgOf({
        [CONTACT_COPY]: { Id: CONTACT_COPY, FirstName: 'Paul', LastName: 'Okafor' },
        [CASE_COPY]: { Id: CASE_COPY, Subject: 'Order received' },
      });
      const run = recorded(
        summaryOf({
          anonymizedAsWritten: [],
          shortTexts: [{ objectApiName: 'Case', fields: ['Subject'] }],
        }),
        [unselected(), node('Case', [])],
      );
      data.set('forge:history', [{ ...run, config: { ...run.config!, anonymizationMode } }]);

      const { verification } = await verified();

      expect(verification?.verdict).toBe('left');
      expect(verification?.objects.find((o) => o.objectApiName === 'Contact')).toMatchObject({
        verified: 1,
        fieldsNotAnonymized: ['FirstName', 'LastName'],
      });
    },
  );

  it('says of one that read no text either that it anonymized nothing though it was asked to', async () => {
    data.set('forge:history', [
      recorded(summaryOf({ anonymizedAsWritten: [], shortTexts: [] }), [unselected()]),
    ]);

    const { code, message } = await verified();

    expect(code).toBe(NOT_ANONYMIZED);
    expect(message).toBe(
      'This run did not anonymize, though Anonymize was on: no field was selected in the graph it ' +
        "started from, and its records hold the source's values as they are. Delete what it " +
        'created and clone again: a new clone selects the personal fields it finds.',
    );
    expect(copies.read).toEqual([]);
  });

  it('names the fields the run was to anonymize and its graph, read in the mode standard, did not name', async () => {
    copies = orgOf({
      [CONTACT_COPY]: { Id: CONTACT_COPY, FirstName: 'Paul', LastName: 'Hale' },
      [CASE_COPY]: { Id: CASE_COPY, Subject: 'Refund' },
    });
    data.set('forge:history', [
      recorded(
        summaryOf({
          anonymizedAsWritten: [{ objectApiName: 'Contact', fields: ['LastName'] }],
          shortTexts: [],
        }),
        [node('Contact', ['LastName']), node('Case', [])],
      ),
    ]);

    const { verification } = await verified();

    expect(verification?.verdict).toBe('left');
    expect(verification?.objects.find((o) => o.objectApiName === 'Contact')).toMatchObject({
      fieldsNotAnonymized: ['FirstName'],
    });
  });

  it('names the fields a template held its run in the mode everything to leave, unless its graph says someone left them', async () => {
    copies = orgOf({
      [CONTACT_COPY]: { Id: CONTACT_COPY, FirstName: 'Paul', LastName: 'Hale' },
      [CASE_COPY]: { Id: CASE_COPY, Subject: 'Refund' },
    });
    const held = { ...node('Contact', ['LastName']), piiFields: ['FirstName', 'LastName'] };
    const run = recorded(
      summaryOf({
        anonymizedAsWritten: [{ objectApiName: 'Contact', fields: ['LastName'] }],
        shortTexts: [],
      }),
      [held, node('Case', [])],
    );
    const contactOf = async (graph: ForgeGraph) => {
      data.set('forge:history', [{ ...run, graph }]);
      vi.mocked(deps.broker.postToWebview).mockClear();
      return (await verified()).verification?.objects.find((o) => o.objectApiName === 'Contact');
    };

    expect((await contactOf(run.graph))?.fieldsNotAnonymized).toEqual(['FirstName']);
    expect(
      (await contactOf({ ...run.graph, leftAsChosen: true }))?.fieldsNotAnonymized,
    ).toBeUndefined();
  });
});
