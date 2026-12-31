/**
 * "Copy records from another org" of emails, their relations and the contacts
 * they are tied to, into a target that takes them as a real one does.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, CloneExecutionResult, ClonePreviewResult } from '@sandforge/shared';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { EmailTarget, OWN_SENDER } from '../../test/emailTarget.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

/** The records written to the target org. */
const writer = vi.hoisted(() => ({
  insert: vi.fn(),
  limitSmallerCallsBy: vi.fn(),
  limitCost: vi.fn(),
}));
const fetcher = vi.hoisted(() => ({
  fetchRecords: vi.fn(),
  countRecords: vi.fn(async () => 1),
  fetchSample: vi.fn(async () => []),
  fetchColumns: vi.fn(async () => []),
  describe: vi.fn((conn: { describe: (name: string) => Promise<unknown> }, name: string) =>
    conn.describe(name),
  ),
}));
vi.mock('../../modules/sync/BulkDataWriter.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../modules/sync/BulkDataWriter.js')>()),
  BulkDataWriter: vi.fn().mockImplementation(function () {
    return writer;
  }),
}));
vi.mock('../../modules/seed/CloneRecordFetcher.js', () => ({
  CloneRecordFetcher: vi.fn().mockImplementation(function () {
    return fetcher;
  }),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';

const KIM = '003SRC000000001AAA';
const LEE = '003SRC000000002AAA';
const EMAIL = '02sSRC000000001AAA';

const relation = (n: number, type: string, to: string | null, address: string) => ({
  Id: `0CZSRC00000000${n}AAA`,
  EmailMessageId: EMAIL,
  RelationId: to,
  RelationType: type,
  RelationAddress: address,
});

/** The contacts, their email and its relations: Lee is read by no clone below. */
const ROWS: Record<string, Array<Record<string, unknown>>> = {
  Contact: [{ Id: KIM, LastName: 'Kim', Email: 'kim@example.com' }],
  EmailMessage: [
    {
      Id: EMAIL,
      Subject: 'Re',
      FromAddress: OWN_SENDER,
      ValidatedFromAddress: OWN_SENDER,
      ToAddress: 'kim@example.com',
      CcAddress: 'lee@example.com',
    },
  ],
  EmailMessageRelation: [
    relation(1, 'FromAddress', null, 'help@example.com'),
    relation(2, 'ToAddress', KIM, 'kim@example.com'),
    relation(3, 'CcAddress', LEE, 'lee@example.com'),
  ],
};

const field = (name: string, type = 'string') => ({
  name,
  type,
  createable: true,
  updateable: true,
  nillable: true,
});
const lookup = (name: string, referenceTo: string[], nillable = true) => ({
  ...field(name, 'reference'),
  referenceTo,
  nillable,
});
const FIELDS: Record<string, unknown[]> = {
  Contact: [field('LastName'), field('Email', 'email')],
  EmailMessage: [
    field('Subject'),
    field('FromAddress', 'email'),
    {
      ...field('ValidatedFromAddress', 'picklist'),
      restrictedPicklist: true,
      picklistValues: [{ value: OWN_SENDER, label: OWN_SENDER, active: true }],
    },
    field('ToAddress', 'textarea'),
    field('CcAddress', 'textarea'),
  ],
  EmailMessageRelation: [
    { ...lookup('EmailMessageId', ['EmailMessage'], false), updateable: false },
    lookup('RelationId', ['Contact', 'Lead', 'User']),
    field('RelationType', 'picklist'),
    field('RelationAddress'),
  ],
};

describe('SeedCloneHandler — the relations of an email', () => {
  let target: EmailTarget;
  let deps: HandlerDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    fetcher.countRecords.mockImplementation(async () => 1);
    target = new EmailTarget();
    vi.mocked(getJsforceConnection).mockResolvedValue({
      describe: vi.fn(async (name: string) => ({
        keyPrefix: { Contact: '003', EmailMessage: '02s', EmailMessageRelation: '0CZ' }[name],
        createable: true,
        fields: FIELDS[name] ?? [],
        recordTypeInfos: [],
      })),
      query: vi.fn(async (soql: string) => {
        const records = target.query(soql);
        return { records, totalSize: records.length, done: true };
      }),
      limitInfo: undefined,
    } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
    fetcher.fetchRecords.mockImplementation(async (_conn: unknown, name: string) =>
      (ROWS[name] ?? []).map((row) => ({ ...row })),
    );
    writer.insert.mockImplementation(async (name: string, records: Record<string, unknown>[]) =>
      target.insert(name, records),
    );
    let id = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn() },
      orgRegistry: {},
      configStore: { get: vi.fn(), set: vi.fn() },
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      infraServices: {
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
      },
      nextId: () => String(++id),
    } as unknown as HandlerDeps;
  });

  /** The clone of `objects`, after its preview, and its result: its addresses unreachable unless kept. */
  async function clone(
    objects: string[],
    { keepContactPoints = false } = {},
  ): Promise<CloneExecutionResult> {
    const handler = new SeedCloneHandler(deps);
    const payload = {
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      objects: objects.map((objectApiName) => ({ objectApiName })),
      ...(keepContactPoints ? { keepContactPoints } : {}),
    };
    const ask = (type: string, over: object = {}) =>
      handler.handle(
        inboundRequest({
          id: `msg-${type}`,
          type,
          timestamp: 1,
          payload: { ...payload, ...over },
        } as BaseMessage),
      );
    await ask('seed:clone:preview');
    await ask('seed:clone:execute', { previewId: 'msg-seed:clone:preview' });
    const response = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: CloneExecutionResult })
      .find(({ type }) => type === 'seed:clone:execute:response');
    if (!response) throw new Error('no result posted');
    return response.payload;
  }
  const relationsOf = (result: CloneExecutionResult) =>
    result.objectResults.find((o) => o.objectApiName === 'EmailMessageRelation');

  it('leaves out of its preview the relations of a list the target closes to it, as the copy does', async () => {
    const connection = await getJsforceConnection({} as never, {} as never, {} as never);
    const describe = vi.mocked(connection.describe).getMockImplementation();
    vi.mocked(connection.describe).mockImplementation((async (name: string) => {
      const described = (await describe?.(name)) as { fields: Array<{ name: string }> };
      return {
        ...described,
        fields: described.fields.map((each) =>
          each.name === 'ToAddress' ? { ...each, createable: false } : each,
        ),
      };
    }) as never);
    // Of the three relations, one names nobody, and one of the others is of that
    // list. The org shows no BccAddress either.
    fetcher.countRecords.mockImplementation((async (
      _conn: unknown,
      name: string,
      _where?: string,
      sends: string[] = [],
    ) => {
      if (name !== 'EmailMessageRelation') return 1;
      const conditions = sends.join(' AND ');
      if (conditions === '') return 3;
      return conditions.includes("('ToAddress', 'BccAddress')") ? 1 : 2;
    }) as never);

    const result = await clone(['EmailMessageRelation', 'EmailMessage', 'Contact']);

    const preview = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: ClonePreviewResult })
      .find(({ type }) => type === 'seed:clone:preview:response')?.payload;
    expect(preview?.objects.find((o) => o.objectApiName === 'EmailMessageRelation')).toMatchObject({
      recordCount: 1,
      leftToThePlatform: 1,
      emailRelationsWithoutAddress: 1,
    });
    expect(relationsOf(result)).toMatchObject({ emailRelationsWithoutAddress: 1 });
  });

  it('leaves out of its preview, and of the question before its run, the relation of a contact neither the copy nor the target holds', async () => {
    // Of the three, the first names nobody, and the third a contact no clone
    // reads. None is of a BccAddress, which the org does not show.
    fetcher.countRecords.mockImplementation((async (
      _conn: unknown,
      name: string,
      _where?: string,
      sends: string[] = [],
    ) => {
      if (name !== 'EmailMessageRelation') return 1;
      if (sends.some((condition) => condition === "RelationType IN ('BccAddress')")) return 0;
      return sends.length > 0 ? 2 : 3;
    }) as never);
    fetcher.fetchColumns.mockImplementation((async (
      _conn: unknown,
      name: string,
      _columns: string[],
      _where?: string,
      sends: string[] = [],
    ) => ROWS[name].filter((row) => sends.length === 0 || row['RelationId'] !== null)) as never);
    const totals: unknown[] = [];
    const services = deps.infraServices as unknown as { productionGuard: ProductionGuard };
    services.productionGuard = new ProductionGuard({
      requestRunConfirmation: async (question) => {
        totals.push('total' in question ? question.total : question);
        return true;
      },
    });

    const result = await clone(['EmailMessageRelation', 'EmailMessage', 'Contact']).finally(() => {
      fetcher.fetchColumns.mockImplementation(async () => []);
    });

    const preview = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: ClonePreviewResult })
      .find(({ type }) => type === 'seed:clone:preview:response')?.payload;
    expect(preview?.objects.find((o) => o.objectApiName === 'EmailMessageRelation')).toMatchObject({
      recordCount: 1,
      leftToThePlatform: 2,
      emailRelationsUntied: 1,
    });
    // The run leaves the same two out, and writes the one.
    expect(relationsOf(result)).toMatchObject({
      insertedCount: 1,
      leftToThePlatform: 2,
      emailRelationsUntied: 1,
    });
    // The contact, the email and that relation.
    expect(totals).toEqual([3]);
  });

  it.each([
    ['made unreachable', {}, 'kim@example.com.invalid'],
    ['kept as read', { keepContactPoints: true }, 'kim@example.com'],
  ])(
    'ties the email to the contact it copied, its addresses %s, and counts the one it cannot tie',
    async (_, options, address) => {
      const result = await clone(['EmailMessageRelation', 'EmailMessage', 'Contact'], options);

      const kim = target.tables['Contact'][0]['Id'];
      expect(target.sent['EmailMessageRelation']).toEqual([
        {
          EmailMessageId: target.tables['EmailMessage'][0]['Id'],
          RelationId: kim,
          RelationType: 'ToAddress',
          RelationAddress: address,
        },
      ]);
      // The one the platform wrote for the address takes the contact: none is added.
      expect(target.tied()).toEqual([`ToAddress ${String(kim)}`]);
      expect(target.tables['EmailMessageRelation']).toHaveLength(3);
      expect(relationsOf(result)).toMatchObject({
        sourceCount: 3,
        insertedCount: 1,
        failedCount: 0,
        leftToThePlatform: 2,
        emailRelationsUntied: 1,
      });
      expect(result.status).toBe('success');
    },
  );

  it.each([
    ['made unreachable', {}, `${OWN_SENDER}.invalid`],
    ['kept as read', { keepContactPoints: true }, OWN_SENDER],
  ])(
    'writes the email without the copy of its sender, which the platform writes, its address %s',
    async (_, options, FromAddress) => {
      const result = await clone(['EmailMessage', 'Contact'], options);

      const [sent] = target.sent['EmailMessage'];
      expect(sent).toMatchObject({ FromAddress });
      expect(sent).not.toHaveProperty('ValidatedFromAddress');
      expect(target.tables['EmailMessage'][0]).toMatchObject({ ValidatedFromAddress: FromAddress });
      expect(result.status).toBe('success');
      expect(JSON.stringify(result)).not.toContain('ValidatedFromAddress');
    },
  );

  it('counts the address of a relation it made unreachable once', async () => {
    const result = await clone(['EmailMessage', 'EmailMessageRelation', 'Contact']);

    expect(
      result.contactPoints?.fields.find(({ field }) => field === 'RelationAddress'),
    ).toMatchObject({ objectApiName: 'EmailMessageRelation', values: 1 });
  });

  it('ties two contacts of one address, each by a relation of its own', async () => {
    const { Contact: contacts, EmailMessageRelation: relations } = ROWS;
    ROWS['Contact'] = [...contacts, { Id: LEE, LastName: 'Lee' }];
    ROWS['EmailMessageRelation'] = [
      ...relations.slice(0, 2),
      { ...relations[1], Id: relations[2]['Id'], RelationId: LEE },
    ];

    const result = await clone(['EmailMessage', 'EmailMessageRelation', 'Contact']).finally(() => {
      Object.assign(ROWS, { Contact: contacts, EmailMessageRelation: relations });
    });

    const [kim, lee] = target.tables['Contact'].map((row) => String(row['Id']));
    expect(target.tied()).toEqual([`ToAddress ${kim}`, `ToAddress ${lee}`]);
    expect(relationsOf(result)).toMatchObject({ insertedCount: 2, failedCount: 0 });
  });

  it("never ties the email to the target's own contact in place of one the target refused", async () => {
    // A sandbox made from the source holds the contact under the same id.
    target.tables['Contact'].push({ Id: KIM, LastName: 'Kim' });
    writer.insert.mockImplementation(async (name: string, records: Record<string, unknown>[]) =>
      name === 'Contact'
        ? records.map(() => ({ success: false, errors: ['DUPLICATES_DETECTED: Use one of these'] }))
        : target.insert(name, records),
    );

    const result = await clone(['EmailMessage', 'EmailMessageRelation', 'Contact']);

    expect(target.tied()).toEqual([]);
    expect(relationsOf(result)).toMatchObject({
      insertedCount: 0,
      failedCount: 0,
      emailRelationsUntied: 2,
    });
  });

  it('ties the email to a contact outside the clone the target holds under the same id', async () => {
    target.tables['Contact'].push({ Id: LEE, LastName: 'Lee' });

    const result = await clone(['EmailMessage', 'EmailMessageRelation']);

    expect(target.tied()).toEqual([`CcAddress ${LEE}`]);
    expect(relationsOf(result)).toMatchObject({ insertedCount: 1, emailRelationsUntied: 1 });
  });

  it.each([
    ['has one', 'lee@example.com'],
    ['has none', null],
  ])(
    'does not send the one of an address the email in the target does not hold, whether its contact %s, and counts it apart from the platform’s',
    async (_, Email) => {
      target.tables['Contact'].push({ Id: LEE, LastName: 'Lee', Email });
      // The user of the clone is not shown whom the email was copied to.
      const fields = FIELDS['EmailMessage'];
      FIELDS['EmailMessage'] = fields.filter((of) => (of as { name: string }).name !== 'CcAddress');

      const result = await clone(['EmailMessage', 'EmailMessageRelation', 'Contact']).finally(
        () => {
          FIELDS['EmailMessage'] = fields;
        },
      );

      expect(target.tied()).toEqual([`ToAddress ${String(target.tables['Contact'][1]['Id'])}`]);
      expect(relationsOf(result)).toMatchObject({
        sourceCount: 3,
        insertedCount: 1,
        failedCount: 0,
        leftToThePlatform: 1,
        emailRelationsWithoutAddress: 1,
      });
      expect(relationsOf(result)).not.toHaveProperty('emailRelationsUntied');
      expect(result.totalLeftToThePlatform).toBe(1);
      expect(result.status).toBe('success');
    },
  );
});
