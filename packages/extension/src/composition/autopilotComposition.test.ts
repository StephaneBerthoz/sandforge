import { describe, it, expect, vi } from 'vitest';
import type { BaseMessage } from '@sandforge/shared';
import { STANDARD_PRICEBOOK_SOQL } from '@sandforge/shared';
import type { ApiName } from '@sandforge/shared';
import { initAutopilotComposition } from './autopilotComposition.js';
import { PIIDetector } from '../core/precheck/PIIDetector.js';
import { AutopilotOrchestrator } from '../modules/autopilot/AutopilotOrchestrator.js';
import { detectPersonalFields } from '../modules/autopilot/personalFields.js';
import type {
  AutopilotConnection,
  ObjectDescribeResult,
  GlobalSObjectDescribe,
} from '../modules/autopilot/SchemaScanner.js';
import { AutopilotHandler } from '../bridge/handlers/AutopilotHandler.js';
import type { HandlerDeps, InboundRequest } from '../bridge/handlers/HandlerTypes.js';
import type { ExtensionHandlers } from '../bridge/ExtensionHandlers.js';
import { callsOutIn } from '../modules/sync/callsOut.js';
import { inboundRequest } from '../test/mockFactories.js';

/** Captures the orchestrator injected through setAutopilotOrchestrator. */
function createFakeHandlers() {
  let orchestrator: AutopilotOrchestrator | undefined;
  const setAutopilotOrchestrator = vi.fn((o: AutopilotOrchestrator) => {
    orchestrator = o;
  });
  const handlers = { setAutopilotOrchestrator } as unknown as ExtensionHandlers;
  return {
    handlers,
    setAutopilotOrchestrator,
    getOrchestrator: (): AutopilotOrchestrator => {
      if (!orchestrator) throw new Error('orchestrator was not injected');
      return orchestrator;
    },
  };
}

/** Minimal mock deps for the route-response test (mirrors AutopilotHandler.test.ts). */
function createMockHandlerDeps(): HandlerDeps {
  let idCounter = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: { getOrg: vi.fn() } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: {
      get: vi.fn(),
      set: vi.fn(),
    } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    nextId: () => String(++idCounter),
  };
}

function mockObjectDescribe(name: string): ObjectDescribeResult {
  return {
    name,
    label: name,
    custom: false,
    keyPrefix: '001',
    fields: [
      {
        name: 'Name',
        label: 'Name',
        type: 'string',
        nillable: false,
        createable: true,
        updateable: true,
        unique: false,
        externalId: false,
        referenceTo: [],
        relationshipName: null,
        defaultValue: null,
      },
    ],
    recordTypeInfos: [],
  };
}

function globalSObject(name: string): GlobalSObjectDescribe {
  return {
    name,
    label: name,
    custom: false,
    queryable: true,
    createable: true,
    deletable: true,
    updateable: true,
  };
}

/**
 * Fake org connection covering both the scan surface (AutopilotConnection) and
 * the executor surfaces the composition uses at runtime (query + sobject().create
 * — recovered via the documented cast in autopilotComposition).
 */
function fakeOrg(
  recordCount: number,
  queriedRecords: Record<string, unknown>[],
  insertedId: string,
): {
  conn: AutopilotConnection;
  query: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
} {
  const create = vi.fn().mockResolvedValue({ id: insertedId, success: true });
  const query = vi.fn().mockImplementation((soql: string) =>
    soql.includes('COUNT()')
      ? Promise.resolve({ totalSize: recordCount, done: true, records: [] })
      : Promise.resolve({
          totalSize: queriedRecords.length,
          done: true,
          records: queriedRecords,
        }),
  );
  const conn = {
    describe: vi
      .fn()
      .mockImplementation((name: string) => Promise.resolve(mockObjectDescribe(name))),
    describeGlobal: vi.fn().mockResolvedValue({ sobjects: [globalSObject('Account')] }),
    query,
    sobject: vi.fn(() => ({ create })),
  } as unknown as AutopilotConnection;
  return { conn, query, create };
}

/** Drive the real scan → graph → plan → execute flow for one Account record. */
async function runOneAccountFlow(
  orchestrator: AutopilotOrchestrator,
  source: AutopilotConnection,
  target: AutopilotConnection,
): Promise<{ totalSuccess: number; completedObjects: string[] }> {
  const scanResult = await orchestrator.scanSchemas(source, target, {
    selectedObjects: ['Account' as ApiName],
    includeStandardObjects: false,
  });
  const graph = orchestrator.buildGraph(scanResult);
  const plan = orchestrator.generatePlan(graph, 'gdpr', []);
  // Empty rules: anonymization is a no-op so insert assertions stay deterministic.
  return orchestrator.executePlan(
    plan,
    graph,
    [],
    scanResult.recordCounts,
    undefined,
    undefined,
    undefined,
    { connections: { source, target } },
  );
}

describe('autopilotComposition', () => {
  it('injects a real AutopilotOrchestrator through setAutopilotOrchestrator', async () => {
    const { handlers, setAutopilotOrchestrator, getOrchestrator } = createFakeHandlers();
    const log = vi.fn();

    await initAutopilotComposition({ handlers, log });

    expect(setAutopilotOrchestrator).toHaveBeenCalledTimes(1);
    expect(getOrchestrator()).toBeInstanceOf(AutopilotOrchestrator);
    expect(log).toHaveBeenCalledWith('Autopilot module initialized.');
  });

  it('lifts the NOT_INITIALIZED guard on autopilot routes once injected', async () => {
    const deps = createMockHandlerDeps();
    const handler = new AutopilotHandler(deps);
    const pauseMsg: InboundRequest = inboundRequest({
      id: 'p1',
      type: 'autopilot:pause',
      timestamp: Date.now(),
    });

    // Before injection: the honest guard answers.
    await handler.handle(pauseMsg);

    const { handlers, getOrchestrator } = createFakeHandlers();
    await initAutopilotComposition({ handlers, log: vi.fn() });
    handler.setOrchestrator(getOrchestrator());

    // After injection: the route answers with business behavior.
    await handler.handle(pauseMsg);

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    const notifications = postToWebview.mock.calls
      .map((c) => c[0] as BaseMessage & { payload: { message: string; code?: string } })
      .filter((m) => m.type === 'notification');
    expect(notifications[0].payload).toMatchObject({
      message: 'Autopilot module is not initialized.',
      code: 'AUTOPILOT_NOT_READY',
    });
    expect(notifications[1].payload.message).toBe('No autopilot execution in progress.');
  });

  it('createExecutor rejects a run whose connections were not said', async () => {
    const { handlers, getOrchestrator } = createFakeHandlers();
    await initAutopilotComposition({ handlers, log: vi.fn() });

    const orchestrator = getOrchestrator();
    await expect(
      orchestrator.executePlan(
        { waves: [] } as unknown as Parameters<AutopilotOrchestrator['executePlan']>[0],
        { nodes: [], edges: [] } as unknown as Parameters<AutopilotOrchestrator['executePlan']>[1],
        [],
        new Map(),
      ),
    ).rejects.toThrow('no scanned connections');
  });

  it('notes each call of a run while it is out, and keeps the one no answer came of, for a rewind of the org', async () => {
    const ORG = '00D000000000001AAA';
    const { handlers, getOrchestrator } = createFakeHandlers();
    await initAutopilotComposition({ handlers, log: vi.fn() });
    const source = fakeOrg(1, [{ Id: 'src1', Name: 'Acme' }], 'tgt1');
    const target = fakeOrg(0, [], 'tgt1');
    const getUserInfo = vi.fn(async () => ({ organizationId: ORG }));
    Object.assign(target.conn, { soap: { getUserInfo } });
    const seen: unknown[] = [];
    target.create.mockImplementationOnce(async () => {
      seen.push(...callsOutIn(ORG));
      return { id: 'tgt1', success: true };
    });
    const call = { by: 'autopilot', doing: 'insert', objectApiName: 'Account', rows: 1 };

    await runOneAccountFlow(getOrchestrator(), source.conn, target.conn);

    expect(seen).toEqual([expect.objectContaining(call)]);
    expect(callsOutIn(ORG)).toEqual([]);

    target.create.mockRejectedValue(new Error('socket hang up'));
    await runOneAccountFlow(getOrchestrator(), source.conn, target.conn);

    expect(callsOutIn(ORG)).toEqual([expect.objectContaining(call)]);
  });

  it('runs scan → graph → plan → execute end to end with the connections it is given', async () => {
    const { handlers, getOrchestrator } = createFakeHandlers();
    await initAutopilotComposition({ handlers, log: vi.fn() });
    const orchestrator = getOrchestrator();

    const source = fakeOrg(
      1,
      [
        {
          Id: 'src1',
          Name: 'Acme',
          attributes: {
            type: 'Account',
            url: '/services/data/v00/sobjects/Account/src1',
          },
        },
      ],
      'tgt1',
    );
    const target = fakeOrg(0, [], 'tgt1');

    const result = await runOneAccountFlow(orchestrator, source.conn, target.conn);

    expect(result.totalSuccess).toBe(1);
    expect(result.completedObjects).toContain('Account');
    // The executor reads the source a page at a time in id order: an OFFSET
    // past 2 000 is refused. A page asks no more than what is left of the
    // object, the one record its count gave: a page of 200 wrote the whole of it.
    expect(source.query).toHaveBeenCalledWith(
      'SELECT FIELDS(ALL) FROM Account ORDER BY Id LIMIT 1',
    );
    // The insert path strips the source Id and jsforce attributes before create.
    expect(target.create).toHaveBeenCalledTimes(1);
    expect(target.create).toHaveBeenCalledWith([{ Name: 'Acme' }], expect.anything());
  });

  it('writes into the target of the plan it is given, another target scanned since', async () => {
    const { handlers, getOrchestrator } = createFakeHandlers();
    await initAutopilotComposition({ handlers, log: vi.fn() });
    const orchestrator = getOrchestrator();
    const source = fakeOrg(1, [{ Id: 'src1', Name: 'Acme' }], 'tgt1');
    const reviewed = fakeOrg(0, [], 'tgt1');
    const other = fakeOrg(0, [], 'tgt2');
    const ask = { selectedObjects: ['Account' as ApiName], includeStandardObjects: false };
    const scanResult = await orchestrator.scanSchemas(source.conn, reviewed.conn, ask);
    const graph = orchestrator.buildGraph(scanResult);
    const plan = orchestrator.generatePlan(graph, 'gdpr', []);
    await orchestrator.scanSchemas(source.conn, other.conn, ask);

    await orchestrator.executePlan(
      plan,
      graph,
      [],
      scanResult.recordCounts,
      undefined,
      undefined,
      undefined,
      { connections: { source: source.conn, target: reviewed.conn } },
    );

    expect(reviewed.create).toHaveBeenCalledTimes(1);
    expect(other.create).not.toHaveBeenCalled();
  });

  it("creates with duplicate rules waived and the target's assignment rules off", async () => {
    // REST has the target's active assignment rules reassign an account, a
    // case or a lead it creates unless the write says not to.
    const { handlers, getOrchestrator } = createFakeHandlers();
    await initAutopilotComposition({ handlers, log: vi.fn() });
    const source = fakeOrg(1, [{ Id: 'src1', Name: 'Acme' }], 'tgt1');
    const target = fakeOrg(0, [], 'tgt1');

    await runOneAccountFlow(getOrchestrator(), source.conn, target.conn);

    expect(target.create.mock.calls[0]?.[1]).toEqual({
      headers: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true', 'Sforce-Auto-Assign': 'FALSE' },
    });
  });

  it("neutralizes an account's phone number from the target's describe before it creates the copy", async () => {
    const { handlers, getOrchestrator } = createFakeHandlers();
    await initAutopilotComposition({ handlers, log: vi.fn() });
    const source = fakeOrg(1, [{ Id: 'src1', Name: 'Acme', Phone: '+1 415 555 0100' }], 'tgt1');
    const target = fakeOrg(0, [], 'tgt1');
    (target.conn as unknown as { describe: unknown }).describe = vi.fn(async () => ({
      ...mockObjectDescribe('Account'),
      fields: [
        { name: 'Name', createable: true, type: 'string' },
        { name: 'Phone', createable: true, type: 'phone', length: 40 },
      ],
    }));

    await runOneAccountFlow(getOrchestrator(), source.conn, target.conn);

    const [sent] = target.create.mock.calls[0]?.[0] as Array<Record<string, unknown>>;
    expect(sent.Name).toBe('Acme');
    // In the layout of the number it replaces: a format rule it met is met.
    expect(String(sent.Phone)).toMatch(/^\+3 363 998 \d{4}$/);
  });

  describe('a record type closed to the running user in the target', () => {
    const PARTNER = '012Fk00000RtDeFIAV';

    /** One Partner Account to copy, into a target that says whether Partner is open. */
    async function partnerAccountRun(isOpen: () => boolean) {
      const { handlers, getOrchestrator } = createFakeHandlers();
      await initAutopilotComposition({ handlers, log: vi.fn() });
      const orchestrator = getOrchestrator();

      const source = fakeOrg(1, [{ Id: 'src1', Name: 'Acme', RecordTypeId: PARTNER }], 'tgt1');
      source.query.mockImplementation((soql: string) =>
        Promise.resolve(
          soql.includes('GROUP BY RecordTypeId')
            ? { totalSize: 1, done: true, records: [{ RecordTypeId: PARTNER, n: 1 }] }
            : soql.includes('COUNT()')
              ? { totalSize: 1, done: true, records: [] }
              : {
                  totalSize: 1,
                  done: true,
                  records: [{ Id: 'src1', Name: 'Acme', RecordTypeId: PARTNER }],
                },
        ),
      );
      const target = fakeOrg(0, [], 'tgt1');
      const targetDescribe = vi.fn().mockImplementation(async () => ({
        ...mockObjectDescribe('Account'),
        fields: [
          { name: 'Name', createable: true },
          { name: 'RecordTypeId', createable: true },
        ],
        recordTypeInfos: [
          {
            active: true,
            available: isOpen(),
            defaultRecordTypeMapping: false,
            developerName: 'Partner',
            master: false,
            name: 'Partner',
            recordTypeId: PARTNER,
            urls: {},
          },
        ],
      }));
      (target.conn as unknown as { describe: typeof targetDescribe }).describe = targetDescribe;
      const run = () => runOneAccountFlow(orchestrator, source.conn, target.conn);
      return { run, source, target, targetDescribe };
    }

    it('holds back the object, reading it from the describe the run makes anyway', async () => {
      const { run, source, target, targetDescribe } = await partnerAccountRun(() => false);

      const result = await run();

      expect(target.create).not.toHaveBeenCalled();
      expect(result.completedObjects).not.toContain('Account');
      expect(source.query).toHaveBeenCalledWith(
        'SELECT RecordTypeId, COUNT(Id) n FROM Account GROUP BY RecordTypeId',
      );
      // The fields and the record types came from one describe of the target.
      expect(targetDescribe).toHaveBeenCalledTimes(1);
    });

    it('reads the target again on the run after, so access granted in between is seen', async () => {
      let open = false;
      const { run, target, targetDescribe } = await partnerAccountRun(() => open);
      await run();
      expect(target.create).not.toHaveBeenCalled();

      // The user does what the run said: the target now lets them use Partner.
      open = true;
      const retry = await run();

      expect(retry.completedObjects).toContain('Account');
      expect(target.create).toHaveBeenCalledTimes(1);
      expect(targetDescribe).toHaveBeenCalledTimes(2);
    });
  });

  describe('a run whose lease assigned a permission set', () => {
    const RETAIL = '012Fk00000RtDeFIAV';
    const HIDDEN = '012Fk00000RtDeGIAV';

    /** A type as the target describes it for the running user. */
    const type = (developerName: string, recordTypeId: string, available: boolean) => ({
      active: true,
      available,
      defaultRecordTypeMapping: false,
      developerName,
      master: false,
      name: developerName,
      recordTypeId,
      urls: {},
    });

    it('reads the record types again from the target, past the describe it holds', async () => {
      const { handlers, getOrchestrator } = createFakeHandlers();
      await initAutopilotComposition({ handlers, log: vi.fn() });
      const orchestrator = getOrchestrator();
      const source = fakeOrg(1, [{ Id: 'src1', Name: 'Acme', RecordTypeId: null }], 'tgt1');
      const target = fakeOrg(0, [], '006000000000001AAA');
      /** Whether the lease is held: it opened the second type to the user. */
      let assigned = false;
      const targetDescribe = vi.fn(async () => ({
        ...mockObjectDescribe('Account'),
        fields: [
          { name: 'Name', createable: true },
          { name: 'RecordTypeId', createable: true },
        ],
        recordTypeInfos: [
          type('Retail', RETAIL, true),
          type('Hidden', HIDDEN, assigned),
          {
            ...type('Master', '012000000000000AAA', true),
            defaultRecordTypeMapping: true,
            master: true,
          },
        ],
      }));
      (target.conn as unknown as { describe: typeof targetDescribe }).describe = targetDescribe;
      const scanResult = await orchestrator.scanSchemas(source.conn, target.conn, {
        selectedObjects: ['Account' as ApiName],
        includeStandardObjects: false,
      });
      const graph = orchestrator.buildGraph(scanResult);
      const plan = orchestrator.generatePlan(graph, 'gdpr', []);
      const describedBefore = targetDescribe.mock.calls.length;
      assigned = true;

      const result = await orchestrator.executePlan(
        plan,
        graph,
        [],
        scanResult.recordCounts,
        undefined,
        undefined,
        undefined,
        {
          connections: { source: source.conn, target: target.conn },
          lease: { assigned: 1, giveBack: async () => undefined },
        },
      );

      // Read before the first write, and read fresh: two types open under a
      // Master default, the target keeps a record sent without one on Master.
      expect(targetDescribe.mock.calls.length).toBeGreaterThan(describedBefore + 1);
      expect(result.objectOutcomes?.['Account']?.recordTypeGiven).toMatchObject({ rows: 1 });
      expect(result.objectOutcomes?.['Account']?.recordTypeGiven).not.toHaveProperty('predicted');
    });
  });

  it('uses the connections of the latest scan per execution ("latest wins")', async () => {
    const { handlers, getOrchestrator } = createFakeHandlers();
    await initAutopilotComposition({ handlers, log: vi.fn() });
    const orchestrator = getOrchestrator();

    const firstSource = fakeOrg(1, [{ Id: 'src1', Name: 'First' }], 'tgt1');
    const firstTarget = fakeOrg(0, [], 'tgt1');
    await runOneAccountFlow(orchestrator, firstSource.conn, firstTarget.conn);
    expect(firstTarget.create).toHaveBeenCalledTimes(1);

    const secondSource = fakeOrg(1, [{ Id: 'src2', Name: 'Second' }], 'tgt2');
    const secondTarget = fakeOrg(0, [], 'tgt2');
    await runOneAccountFlow(orchestrator, secondSource.conn, secondTarget.conn);

    // The second execution ran against the second org pair, the first is untouched.
    expect(secondTarget.create).toHaveBeenCalledTimes(1);
    expect(secondTarget.create).toHaveBeenCalledWith([{ Name: 'Second' }], expect.anything());
    expect(firstTarget.create).toHaveBeenCalledTimes(1);
  });
});

/** One object of {@link fakeDataOrg}: the lookups it has and the rows it holds. */
interface FakeObject {
  /** Lookup field → the object it points at. */
  lookups?: Record<string, string>;
  /** Other fields the target takes. */
  fields?: string[];
  /** Of those, the ones no update can set. */
  fixedAtInsert?: string[];
  /** Of those, the ones the org holds unique. */
  unique?: string[];
  rows?: Record<string, unknown>[];
  keyPrefix?: string;
}

/**
 * An org that describes, counts and reads the objects given, answers any
 * other SOQL through `soql`, and writes through `create` and `update`.
 */
function fakeDataOrg(
  objects: Record<string, FakeObject>,
  options: {
    soql?: (query: string) => Record<string, unknown>[] | undefined;
    /** Any other SOQL answered a page at a time, the pages in order. */
    pages?: (query: string) => Record<string, unknown>[][] | undefined;
    create?: (objectName: string, records: Record<string, unknown>[]) => unknown[];
    update?: (objectName: string, records: Record<string, unknown>[]) => unknown[];
  } = {},
) {
  const created: Array<{ objectName: string; records: Record<string, unknown>[] }> = [];
  const updated: Array<{ objectName: string; records: Record<string, unknown>[] }> = [];
  const describe = vi.fn(async (name: string) => {
    const object = objects[name] ?? {};
    const lookups = Object.entries(object.lookups ?? {}).map(([field, to]) => ({
      name: field,
      label: field,
      type: 'reference',
      nillable: true,
      createable: true,
      updateable: true,
      unique: false,
      externalId: false,
      referenceTo: [to],
      relationshipName: field.replace(/Id$/, ''),
      defaultValue: null,
    }));
    const plain = [...(object.fields ?? []), 'Name'].map((field) => ({
      name: field,
      label: field,
      type: 'string',
      nillable: true,
      createable: true,
      updateable: !(object.fixedAtInsert ?? []).includes(field),
      unique: (object.unique ?? []).includes(field),
      externalId: false,
      referenceTo: [],
      relationshipName: null,
      defaultValue: null,
    }));
    return {
      ...mockObjectDescribe(name),
      keyPrefix: object.keyPrefix ?? null,
      fields: [...lookups, ...plain],
    };
  });
  const query = vi.fn(async (soql: string) => {
    const count = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql);
    if (count) {
      return { totalSize: objects[count[1]]?.rows?.length ?? 0, done: true, records: [] };
    }
    // A page of a table after the id given, the rows listed in id order.
    const page =
      /^SELECT FIELDS\(ALL\) FROM (\w+)(?: WHERE Id > '(\w+)')? ORDER BY Id LIMIT (\d+)$/.exec(
        soql,
      );
    if (page) {
      const [, name, after, limit] = page;
      const rows = objects[name]?.rows ?? [];
      const start = after === undefined ? 0 : rows.findIndex((row) => row['Id'] === after) + 1;
      const records = rows.slice(start, start + Number(limit)).map((row) => ({ ...row }));
      return { totalSize: records.length, done: true, records };
    }
    const paged = options.pages?.(soql);
    if (paged) {
      pending = paged;
      return pageOf(0);
    }
    const answered = options.soql?.(soql);
    if (answered) return { totalSize: answered.length, done: true, records: answered };
    // What the scan reads of a selected object's lookups, and of a parent by
    // id — and what the run reads of a parent, by id.
    const byId = /^SELECT .+? FROM (\w+) WHERE Id IN \(([^)]*)\)(?: LIMIT \d+)?$/.exec(soql);
    if (byId) {
      const ids = byId[2].split(',').map((id) => id.trim().replace(/^'|'$/g, ''));
      const records = (objects[byId[1]]?.rows ?? [])
        .filter((row) => ids.includes(String(row['Id'])))
        .map((row) => ({ ...row }));
      return { totalSize: records.length, done: true, records };
    }
    // A selected object's lookups, read in the order of the ids as the run
    // copies it: the rows are listed in that order.
    const table = /^SELECT [\w, ]+ FROM (\w+)(?: ORDER BY Id)?$/.exec(soql);
    if (table && objects[table[1]]) {
      const records = (objects[table[1]]?.rows ?? []).map((row) => ({ ...row }));
      return { totalSize: records.length, done: true, records };
    }
    return { totalSize: 0, done: true, records: [] };
  });
  /** The pages of the answer being read, and one of them as the API gives it. */
  let pending: Record<string, unknown>[][] = [];
  const pageOf = (index: number) => ({
    totalSize: pending.flat().length,
    done: index >= pending.length - 1,
    records: pending[index] ?? [],
    ...(index < pending.length - 1 ? { nextRecordsUrl: `/query/next-${index + 1}` } : {}),
  });
  const queryMore = vi.fn(async (url: string) => pageOf(Number(url.split('-').pop())));
  const sobject = vi.fn((objectName: string) => ({
    create: vi.fn(async (records: Record<string, unknown>[]) => {
      created.push({ objectName, records });
      return (
        options.create?.(objectName, records) ??
        records.map((_, i) => ({ id: `${objectName}-new-${i}`, success: true, errors: [] }))
      );
    }),
    update: vi.fn(async (records: Record<string, unknown>[]) => {
      updated.push({ objectName, records });
      return (
        options.update?.(objectName, records) ??
        records.map((r) => ({ id: String(r['Id']), success: true, errors: [] }))
      );
    }),
  }));
  const conn = {
    describe,
    describeGlobal: vi.fn(async () => ({
      sobjects: Object.keys(objects).map((name) => globalSObject(name)),
    })),
    query,
    queryMore,
    sobject,
  } as unknown as AutopilotConnection;
  return { conn, created, updated, sobject, queryMore };
}

/** Scan, plan and run what `selected` reaches, through the composition's own wiring. */
async function compose(
  selected: string[],
  source: AutopilotConnection,
  target: AutopilotConnection,
  framework: 'none' | 'every_personal_field' = 'none',
) {
  const { handlers, getOrchestrator } = createFakeHandlers();
  await initAutopilotComposition({ handlers, log: vi.fn() });
  const orchestrator = getOrchestrator();
  // Standard objects followed, as the panel asks; their records read by id.
  const scanResult = await orchestrator.scanSchemas(source, target, {
    selectedObjects: selected as ApiName[],
    includeStandardObjects: true,
  });
  const graph = orchestrator.buildGraph(scanResult);
  const rules =
    framework === 'none'
      ? []
      : orchestrator.buildCompliance(
          framework,
          [],
          detectPersonalFields(new PIIDetector(), scanResult.objectDescribes, undefined, true),
        ).rules;
  const plan = orchestrator.generatePlan(graph, framework, rules);
  const result = await orchestrator.executePlan(
    plan,
    graph,
    rules,
    scanResult.recordCounts,
    undefined,
    undefined,
    scanResult.parentIds,
    { connections: { source, target }, sourceDescribes: scanResult.objectDescribes },
  );
  return { plan, result };
}

describe('autopilotComposition — the rules a copy needs', () => {
  /** A fake Account id, in both forms (the checksum is the real algorithm's). */
  const ACCOUNT_15 = '001Fk00000AbCdE';
  const ACCOUNT_18 = '001Fk00000AbCdEIAV';

  it('keeps the code and the fields of each refusal, from the target answer to the result', async () => {
    const objects = { Account: { keyPrefix: '001', rows: [{ Id: 'accSrc', Name: 'Acme' }] } };
    const source = fakeDataOrg(objects);
    const target = fakeDataOrg(objects, {
      create: () => [
        {
          success: false,
          errors: [
            {
              statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
              message: 'Le numéro fiscal est invalide',
              fields: ['TaxNumber__c'],
            },
          ],
        },
      ],
    });

    const { result } = await compose(['Account'], source.conn, target.conn);

    expect(result.objectOutcomes?.['Account']?.refusals).toEqual([
      {
        statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
        fields: ['TaxNumber__c'],
        count: 1,
        message: 'Le numéro fiscal est invalide',
      },
    ]);
    // The object's error names the field too, as the refusal did.
    expect(result.nodeErrors?.['Account']).toBe(
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Le numéro fiscal est invalide [TaxNumber__c]',
    );
  });

  it('links a record the target refuses as a duplicate, and writes its children against it', async () => {
    const objects = {
      Account: { keyPrefix: '001', rows: [{ Id: 'accSrc', Name: 'Acme' }] },
      Contact: {
        keyPrefix: '003',
        lookups: { AccountId: 'Account' },
        rows: [{ Id: 'conSrc', Name: 'Doe', AccountId: 'accSrc' }],
      },
    };
    const source = fakeDataOrg(objects);
    const target = fakeDataOrg(objects, {
      create: (objectName, records) =>
        objectName === 'Account'
          ? [
              {
                success: false,
                errors: [
                  {
                    statusCode: 'DUPLICATE_VALUE',
                    message: `valeur en double trouvée : ExternalKey__c duplique une valeur dans l'enregistrement ID : ${ACCOUNT_15}`,
                    fields: [],
                  },
                ],
              },
            ]
          : records.map((_, i) => ({ id: `003NEW${i}`, success: true, errors: [] })),
    });

    const { result } = await compose(['Contact'], source.conn, target.conn);

    const contact = target.created.find((call) => call.objectName === 'Contact');
    expect(contact?.records[0]['AccountId']).toBe(ACCOUNT_18);
    expect(result.objectOutcomes?.['Account']).toMatchObject({ written: 0, linked: 1, failed: 0 });
  });

  it('reads every page of the relations the target holds for the events the run wrote', async () => {
    // Asked of two hundred events at a time, the target answers with every
    // relation they hold, two thousand to a page: an event's invitees fill
    // pages, and a relation past the first was sent again beside the one the
    // target held.
    const objects = {
      Contact: {
        keyPrefix: '003',
        rows: [
          { Id: 'conWho', Name: 'Who' },
          { Id: 'conOther', Name: 'Other' },
        ],
      },
      Event: {
        keyPrefix: '00U',
        lookups: { WhoId: 'Contact' },
        rows: [{ Id: 'evtSrc', Name: 'Visit', WhoId: 'conWho' }],
      },
      EventRelation: {
        keyPrefix: '0RE',
        lookups: { EventId: 'Event', RelationId: 'Contact' },
        rows: [
          { Id: 'relWho', EventId: 'evtSrc', RelationId: 'conWho' },
          { Id: 'relOther', EventId: 'evtSrc', RelationId: 'conOther' },
        ],
      },
    };
    const source = fakeDataOrg(objects);
    const target = fakeDataOrg(objects, {
      pages: (query) =>
        query.startsWith('SELECT Id, EventId, RelationId FROM EventRelation')
          ? [
              [{ Id: '0REOTHER', EventId: 'Event-new-0', RelationId: 'Contact-new-1' }],
              [{ Id: '0REWHO', EventId: 'Event-new-0', RelationId: 'Contact-new-0' }],
            ]
          : undefined,
    });

    const { result } = await compose(['EventRelation'], source.conn, target.conn);

    expect(target.queryMore).toHaveBeenCalledWith('/query/next-1');
    expect(target.created.filter((call) => call.objectName === 'EventRelation')).toEqual([]);
    expect(result.objectOutcomes?.['EventRelation']).toMatchObject({ linked: 2, failed: 0 });
  });

  it.each([
    ["gives the relation it links for an event's who the invitee flag its row carried", [], 1],
    ['writes nothing to it when the target does not let the flag be updated', ['IsInvitee'], 0],
  ])('%s', async (_, fixedAtInsert: string[], updates) => {
    // The platform writes the relation to the who as it takes the event, not
    // an invitee: linked to in place of a row that was, the who was no longer
    // invited.
    const objects = {
      Contact: { keyPrefix: '003', rows: [{ Id: 'conWho', Name: 'Who' }] },
      Event: {
        keyPrefix: '00U',
        lookups: { WhoId: 'Contact' },
        rows: [{ Id: 'evtSrc', Name: 'Visit', WhoId: 'conWho' }],
      },
      EventRelation: {
        keyPrefix: '0RE',
        lookups: { EventId: 'Event', RelationId: 'Contact' },
        fields: ['IsParent', 'IsInvitee', 'IsWhat'],
        fixedAtInsert: ['IsWhat', ...fixedAtInsert],
        rows: [
          {
            Id: 'relWho',
            EventId: 'evtSrc',
            RelationId: 'conWho',
            IsParent: true,
            IsInvitee: true,
            IsWhat: false,
          },
        ],
      },
    };
    const source = fakeDataOrg(objects);
    const target = fakeDataOrg(objects, {
      soql: (query) =>
        query.startsWith('SELECT Id, EventId, RelationId FROM EventRelation')
          ? [{ Id: '0REWHO', EventId: 'Event-new-0', RelationId: 'Contact-new-0' }]
          : undefined,
    });

    await compose(['EventRelation'], source.conn, target.conn);

    expect(target.updated.filter((call) => call.objectName === 'EventRelation')).toEqual(
      updates === 0
        ? []
        : [{ objectName: 'EventRelation', records: [{ Id: '0REWHO', IsInvitee: true }] }],
    );
  });

  it("matches each org's standard price book instead of inserting the source one", async () => {
    const objects = {
      Pricebook2: {
        keyPrefix: '01s',
        rows: [
          { Id: '01sSRCSTANDARD0', Name: 'Standard Price Book', IsStandard: true },
          { Id: '01sSRCCUSTOM000', Name: 'Resellers' },
        ],
      },
    };
    const standardBook =
      (id: string) =>
      (query: string): Record<string, unknown>[] | undefined =>
        query === STANDARD_PRICEBOOK_SOQL ? [{ Id: id }] : undefined;
    const source = fakeDataOrg(objects, { soql: standardBook('01sSRCSTANDARD0') });
    const target = fakeDataOrg(objects, { soql: standardBook('01sTGTSTANDARD0') });

    const { result } = await compose(['Pricebook2'], source.conn, target.conn);

    expect(target.created.flatMap((call) => call.records.map((r) => r['Name']))).toEqual([
      'Resellers',
    ]);
    expect(result.objectOutcomes?.['Pricebook2']).toMatchObject({ written: 1, linked: 1 });
  });

  it('inserts an activated order as a draft and gives it its status back through the target', async () => {
    const objects = {
      Order: { keyPrefix: '801', fields: ['Status'], rows: [{ Id: 'ordSrc', Status: 'ST004' }] },
    };
    const source = fakeDataOrg(objects);
    const target = fakeDataOrg(objects, {
      soql: (query) =>
        query === 'SELECT ApiName, StatusCode FROM OrderStatus'
          ? [
              { ApiName: 'ST001', StatusCode: 'Draft' },
              { ApiName: 'ST004', StatusCode: 'Activated' },
            ]
          : undefined,
    });

    const { result } = await compose(['Order'], source.conn, target.conn);

    expect(target.created[0].records[0]['Status']).toBe('ST001');
    expect(target.updated).toEqual([
      { objectName: 'Order', records: [{ Id: 'Order-new-0', Status: 'ST004' }] },
    ]);
    expect(result.statuses).toEqual({ Order: { applied: 1, refusals: [] } });
  });

  it('never plans nor writes an object every copy leaves out, whatever points at it', async () => {
    // The platform tags what an app manages with it; written by a copy onto a
    // quote, it was refused.
    const objects = {
      Quote: {
        keyPrefix: '0Q0',
        lookups: { UsageAssignmentId__c: 'AppUsageAssignment' },
        rows: [{ Id: 'quoteSrc', Name: 'Q-1' }],
      },
      AppUsageAssignment: { keyPrefix: '0Ua', rows: [{ Id: 'usageSrc', Name: 'Tag' }] },
    };
    const source = fakeDataOrg(objects);
    const target = fakeDataOrg(objects);

    const { plan } = await compose(['Quote'], source.conn, target.conn);

    expect(plan.waves.flatMap((wave) => wave.objects)).toEqual(['Quote']);
    expect(target.sobject).not.toHaveBeenCalledWith('AppUsageAssignment');
  });
});

describe('autopilotComposition — a plan that keeps its links', () => {
  it('writes the accounts of a wave before their contacts, and gives each its key contact after', async () => {
    // An account points at its key contact, the contact at its account: they
    // share a wave. Written side by side, a real run left every contact of it
    // without its account.
    const objects = {
      Account: {
        keyPrefix: '001',
        lookups: { KeyContact__c: 'Contact' },
        rows: [{ Id: 'accSrc', Name: 'Acme', KeyContact__c: 'conSrc' }],
      },
      Contact: {
        keyPrefix: '003',
        lookups: { AccountId: 'Account' },
        rows: [{ Id: 'conSrc', Name: 'Doe', AccountId: 'accSrc' }],
      },
    };
    const source = fakeDataOrg(objects);
    // The source takes its time over the accounts: a contact written
    // alongside would be in before them.
    const read = source.conn.query.bind(source.conn);
    source.conn.query = vi.fn(async (soql: string) => {
      if (soql.startsWith('SELECT FIELDS(ALL) FROM Account ')) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return read(soql);
    });
    const target = fakeDataOrg(objects);

    const { plan, result } = await compose(['Contact'], source.conn, target.conn);

    expect(plan.waves.map((wave) => [...wave.objects].sort())).toEqual([['Account', 'Contact']]);
    expect(target.created.map((call) => call.objectName)).toEqual(['Account', 'Contact']);
    expect(target.created[1].records[0]['AccountId']).toBe('Account-new-0');
    expect(target.updated).toEqual([
      { objectName: 'Account', records: [{ Id: 'Account-new-0', KeyContact__c: 'Contact-new-0' }] },
    ]);
    expect(result.lookups).toEqual({ Account: { filled: 1, refusals: [] } });
  });

  it('gives a text of one line the name written on the contact it says, but where the target holds it unique', async () => {
    const said = 'Call Jane Doe';
    const objects: Record<string, FakeObject> = {
      Ticket__c: {
        keyPrefix: 'a01',
        fields: ['Subject__c', 'Reference__c'],
        rows: [{ Id: 'ticketSrc', Name: 'T-1', Subject__c: said, Reference__c: said }],
      },
      Contact: {
        keyPrefix: '003',
        fields: ['FirstName', 'LastName'],
        rows: [{ Id: 'conSrc', FirstName: 'Jane', LastName: 'Doe' }],
      },
    };
    const names = [{ Id: 'conSrc', FirstName: 'Jane', LastName: 'Doe' }];
    const source = fakeDataOrg(objects, {
      soql: (query) =>
        query.startsWith('SELECT Id, FirstName, LastName FROM Contact') ? names : undefined,
    });
    const target = fakeDataOrg({
      ...objects,
      Ticket__c: { ...objects['Ticket__c'], unique: ['Reference__c'] },
    });

    const { result } = await compose(
      ['Ticket__c', 'Contact'],
      source.conn,
      target.conn,
      'every_personal_field',
    );

    const written = (name: string) =>
      target.created.find((call) => call.objectName === name)?.records[0];
    const contact = written('Contact');
    expect(contact?.['LastName']).not.toBe('Doe');
    expect(written('Ticket__c')).toMatchObject({
      Subject__c: `Call ${String(contact?.['FirstName'])} ${String(contact?.['LastName'])}`,
      Reference__c: said,
    });
    expect(result.shortTexts).toContainEqual({
      objectApiName: 'Ticket__c',
      fields: ['Name', 'Subject__c'],
    });
    expect(result.namesInTexts).toMatchObject({ people: 1, requests: 1 });
  });

  it('sends the record type the target holds under the same name', async () => {
    const objects = {
      Product2: {
        keyPrefix: '01t',
        fields: ['RecordTypeId'],
        rows: [{ Id: 'prodSrc', Name: 'Widget', RecordTypeId: '012SRC00000SaLeSAAA' }],
      },
    };
    const recordTypes =
      (id: string) =>
      (query: string): Record<string, unknown>[] | undefined =>
        query.startsWith(
          'SELECT Id, Name, DeveloperName, NamespacePrefix, SobjectType FROM RecordType',
        )
          ? [
              {
                Id: id,
                Name: 'Sales',
                DeveloperName: 'SalesProduct',
                NamespacePrefix: null,
                SobjectType: 'Product2',
              },
            ]
          : undefined;
    const source = fakeDataOrg(objects, { soql: recordTypes('012SRC00000SaLeSAAA') });
    const target = fakeDataOrg(objects, { soql: recordTypes('012TGT00000SaLeSAAA') });

    await compose(['Product2'], source.conn, target.conn);

    expect(target.created[0].records[0]['RecordTypeId']).toBe('012TGT00000SaLeSAAA');
  });

  it("leaves an owner the target does not hold to the target's default, and says so", async () => {
    // Every order of a real run was refused over its owner, a user the target
    // did not hold.
    const objects = {
      Order: {
        keyPrefix: '801',
        lookups: { OwnerId: 'User' },
        rows: [{ Id: 'ordSrc', Name: 'O-1', OwnerId: '005SRC000000001AAA' }],
      },
    };
    const source = fakeDataOrg(objects);
    const target = fakeDataOrg(objects);

    const { result } = await compose(['Order'], source.conn, target.conn);

    expect(target.created[0].records[0]).not.toHaveProperty('OwnerId');
    expect(result.objectOutcomes?.['Order']?.leftToDefault).toEqual([
      { field: 'OwnerId', count: 1 },
    ]);
  });

  it('never plans the metadata a product reaches, as the target describes it', async () => {
    const objects = {
      Product2: {
        keyPrefix: '01t',
        lookups: { ExternalDataSourceId: 'ExternalDataSource' },
        rows: [{ Id: 'prodSrc', Name: 'Widget' }],
      },
      ExternalDataSource: {
        keyPrefix: '0XC',
        lookups: { LargeIconId: 'StaticResource' },
        rows: [{ Id: 'xdsSrc', Name: 'Catalog' }],
      },
      StaticResource: { keyPrefix: '081', rows: [{ Id: 'srSrc', Name: 'Icon' }] },
    };
    const source = fakeDataOrg(objects);
    const target = fakeDataOrg(objects);
    // The data API will not create an external data source, and the Tooling
    // API serves static resources: both are metadata to the target.
    target.conn.describeGlobal = vi.fn(async () => ({
      sobjects: Object.keys(objects).map((name) => ({
        ...globalSObject(name),
        createable: name !== 'ExternalDataSource',
      })),
    }));
    const withTooling = {
      ...target.conn,
      tooling: { describeGlobal: async () => ({ sobjects: [{ name: 'StaticResource' }] }) },
    };

    const { plan } = await compose(['Product2'], source.conn, withTooling);

    expect(plan.waves.flatMap((wave) => wave.objects)).toEqual(['Product2']);
    expect(target.sobject).not.toHaveBeenCalledWith('StaticResource');
  });
});
