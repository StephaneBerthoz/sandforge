/**
 * A CSV import from the Seed page on the email addresses and phone numbers of
 * its rows: under `.invalid` and fictional before the first row goes, as a
 * clone from an org writes them, unless Keep emails and phone numbers as they
 * are is ticked; sent again in another form when a validation rule of the
 * target refuses the first; and said in the result and the audit trail.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, ForgeTargetAutomation } from '@sandforge/shared';
import { SeedCsvHandler } from './SeedCsvHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { CSV_CONTACT_POINTS_UNREAD } from '../../modules/seed/csvContactPoints.js';
import { WriteCancelledError } from '../../modules/sync/WriteCancelledError.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

const writer = vi.hoisted(() => ({
  insert: vi.fn(),
  upsert: vi.fn(),
  limitCost: vi.fn(),
}));
vi.mock('../../modules/sync/BulkDataWriter.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../modules/sync/BulkDataWriter.js')>()),
  BulkDataWriter: vi.fn().mockImplementation(function () {
    return writer;
  }),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

const OPERATION_ID = 'msg-seed:csv:execute';

/** The target's Contact, as its describe gives it. */
const CONTACT_DESCRIBE = {
  name: 'Contact',
  fields: [
    { name: 'LastName', createable: true, type: 'string', length: 80 },
    { name: 'Email', createable: true, type: 'email', length: 80 },
    { name: 'Phone', createable: true, type: 'phone', length: 40 },
    { name: 'MobilePhone', createable: true, type: 'phone', length: 40 },
  ],
};

/** What the target runs on Contact: a flow that emails each contact created. */
function emailingFlow(objects: readonly string[]): ForgeTargetAutomation {
  return {
    objectsRead: [...objects],
    objects: [
      {
        objectApiName: 'Contact',
        flows: [
          {
            apiName: 'Welcome_Contact',
            label: 'Welcome contact',
            timing: 'afterSave',
            startsOn: 'create',
            condition: 'read',
            messages: [{ kind: 'email', name: 'Welcome', limit: 'SingleEmail' }],
            permissions: [],
          },
        ],
        triggers: [],
      },
    ],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 1,
  };
}

/** An import of two contacts, each with an email address and one with a phone. */
function importOf(extra: Record<string, unknown> = {}): InboundRequest {
  return inboundRequest({
    id: OPERATION_ID,
    type: 'seed:csv:execute',
    timestamp: Date.now(),
    payload: {
      orgId: 'tgt-org',
      objectApiName: 'Contact',
      records: [
        { last: 'Doe', mail: 'jane@acme.com', tel: '+33 1 23 45 67 89' },
        { last: 'Roe', mail: 'john@acme.com', tel: '' },
      ],
      columnMappings: [
        { csvHeader: 'last', sfFieldApiName: 'LastName', sfFieldType: 'string', sfFieldLength: 80 },
        { csvHeader: 'mail', sfFieldApiName: 'Email', sfFieldType: 'email', sfFieldLength: 80 },
        { csvHeader: 'tel', sfFieldApiName: 'Phone', sfFieldType: 'phone', sfFieldLength: 40 },
      ],
      ...extra,
    },
  } as BaseMessage);
}

/** A row the target took. */
function taken(n: number) {
  return { success: true, id: `003${String(n).padStart(12, '0')}AAA`, errors: [] };
}

describe('SeedCsvHandler — the email addresses and phone numbers of an import', () => {
  let deps: HandlerDeps;
  let handler: SeedCsvHandler;
  let guard: ProductionGuard;
  const describeTarget = vi.fn();
  const read =
    vi.fn<(orgId: string, objects: readonly string[]) => Promise<ForgeTargetAutomation>>();

  const posted = (type: string) =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type);
  const answer = () => posted('seed:csv:execute:response')[0]?.payload;
  const auditEntry = () =>
    new AuditTrailStore(deps.configStore)
      .list()
      .entries.find((e) => e.operationId === OPERATION_ID);
  /** The rows of each write, in the order sent. */
  const written = () =>
    writer.insert.mock.calls.map(([, rows]) => rows as Record<string, unknown>[]);

  beforeEach(() => {
    vi.clearAllMocks();
    describeTarget.mockReset();
    describeTarget.mockResolvedValue(CONTACT_DESCRIBE);
    read.mockReset();
    read.mockImplementation(async (_orgId, objects) => ({
      ...emailingFlow(objects),
      objects: [],
    }));
    writer.insert.mockImplementation(async (_object: string, rows: unknown[]) =>
      rows.map((_, n) => taken(n)),
    );
    vi.mocked(getJsforceConnection).mockResolvedValue({
      identity: async () => ({ user_id: '005000000000001AAA' }),
      describe: describeTarget,
      request: vi.fn(async (request: string | { url: string }) => {
        const url = typeof request === 'string' ? request : request.url;
        if (url.includes('executeAnonymous')) return { compiled: true, success: true };
        if (url.includes('UserPermissionAccess')) {
          return { records: [{ PermissionsEmailSingle: true }] };
        }
        return {
          DataStorageMB: { Max: 5, Remaining: 5 },
          DailyApiRequests: { Max: 15_000, Remaining: 15_000 },
        };
      }),
      limitInfo: undefined,
    } as never);
    guard = new ProductionGuard();
    vi.spyOn(guard, 'confirmRun').mockResolvedValue('confirmed');
    const store = new Map<string, unknown>();
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn(() => ({ orgType: 'Developer', alias: 'my-dev-org' })),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: {
        get: vi.fn((key: string) => store.get(key)),
        set: vi.fn((key: string, value: unknown) => {
          store.set(key, JSON.parse(JSON.stringify(value)));
        }),
      } as unknown as HandlerDeps['configStore'],
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      infraServices: { productionGuard: guard } as HandlerDeps['infraServices'],
      nextId: () => String(++n),
    };
    handler = new SeedCsvHandler(deps);
    handler.setTargetAutomation({ read });
  });

  it('writes the file’s addresses under .invalid and its numbers as fictional ones, and says how many', async () => {
    await handler.handle(importOf());

    expect(describeTarget).toHaveBeenCalledWith('Contact');
    const [rows] = written();
    expect(rows.map((row) => row.Email)).toEqual([
      'jane@acme.com.invalid',
      'john@acme.com.invalid',
    ]);
    expect(String(rows[0].Phone)).toMatch(/^\+33 6 39 98 \d\d \d\d$/);
    expect(rows[0].LastName).toBe('Doe');
    expect(answer()).toMatchObject({
      insertedCount: 2,
      failedCount: 0,
      contactPoints: {
        neutralized: true,
        values: 3,
        fields: [
          { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 2 },
          { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 1 },
        ],
      },
    });
    expect(auditEntry()).toMatchObject({
      outcome: 'success',
      details: { contactPoints: 'neutralized', contactPointFields: 2, contactPointValues: 3 },
    });
  });

  it('writes them as the file holds them when Keep emails and phone numbers as they are is ticked', async () => {
    await handler.handle(importOf({ keepContactPoints: true }));

    expect(describeTarget).not.toHaveBeenCalled();
    expect(written()[0].map((row) => row.Email)).toEqual(['jane@acme.com', 'john@acme.com']);
    expect(written()[0][0].Phone).toBe('+33 1 23 45 67 89');
    expect(answer()).toMatchObject({
      contactPoints: { neutralized: false, fields: [], values: 0 },
    });
    expect(auditEntry()).toMatchObject({ details: { contactPoints: 'kept' } });
  });

  it.each([false, true])(
    'writes a value of a restricted picklist as the target spells it, contact points kept: %s',
    async (keepContactPoints) => {
      describeTarget.mockResolvedValue({
        ...CONTACT_DESCRIBE,
        fields: [
          ...CONTACT_DESCRIBE.fields,
          {
            name: 'Region__c',
            createable: true,
            type: 'picklist',
            restrictedPicklist: true,
            picklistValues: [{ value: 'East', active: true }],
          },
        ],
      });

      await handler.handle(
        importOf({
          keepContactPoints,
          records: [{ last: 'Doe', region: 'east' }],
          columnMappings: [
            {
              csvHeader: 'last',
              sfFieldApiName: 'LastName',
              sfFieldType: 'string',
              sfFieldLength: 80,
            },
            {
              csvHeader: 'region',
              sfFieldApiName: 'Region__c',
              sfFieldType: 'picklist',
              sfFieldLength: 255,
            },
          ],
        }),
      );

      expect(written()).toEqual([[{ LastName: 'Doe', Region__c: 'East' }]]);
      expect(describeTarget).toHaveBeenCalledOnce();
    },
  );

  it('makes a number the file writes with no space or separator a fictional one too, and counts it', async () => {
    await handler.handle(
      importOf({
        records: [{ last: 'Doe', mail: '', tel: '+33612345678', mobile: '0612345678' }],
        columnMappings: [
          {
            csvHeader: 'last',
            sfFieldApiName: 'LastName',
            sfFieldType: 'string',
            sfFieldLength: 80,
          },
          { csvHeader: 'tel', sfFieldApiName: 'Phone', sfFieldType: 'phone', sfFieldLength: 40 },
          {
            csvHeader: 'mobile',
            sfFieldApiName: 'MobilePhone',
            sfFieldType: 'phone',
            sfFieldLength: 40,
          },
        ],
      }),
    );

    const [[row]] = written();
    expect(typeof row.Phone).toBe('string');
    expect(typeof row.MobilePhone).toBe('string');
    expect(String(row.Phone)).not.toContain('612345678');
    expect(String(row.MobilePhone)).not.toContain('612345678');
    expect(answer()).toMatchObject({
      insertedCount: 1,
      contactPoints: {
        neutralized: true,
        values: 2,
        fields: [
          { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 1 },
          { objectApiName: 'Contact', field: 'MobilePhone', kind: 'phone', values: 1 },
        ],
      },
    });
  });

  it('writes such a number as the file holds it, its + and its leading 0, once kept', async () => {
    await handler.handle(
      importOf({
        keepContactPoints: true,
        records: [{ last: 'Doe', mail: '', tel: '+33612345678', mobile: '0612345678' }],
        columnMappings: [
          {
            csvHeader: 'last',
            sfFieldApiName: 'LastName',
            sfFieldType: 'string',
            sfFieldLength: 80,
          },
          { csvHeader: 'tel', sfFieldApiName: 'Phone', sfFieldType: 'phone', sfFieldLength: 40 },
          {
            csvHeader: 'mobile',
            sfFieldApiName: 'MobilePhone',
            sfFieldType: 'phone',
            sfFieldLength: 40,
          },
        ],
      }),
    );

    expect(written()[0][0]).toEqual({
      LastName: 'Doe',
      Phone: '+33612345678',
      MobilePhone: '0612345678',
    });
  });

  it('asks about the emails of what runs with the addresses under .invalid, or as they are once kept', async () => {
    read.mockImplementation(async (_orgId, objects) => emailingFlow(objects));

    await handler.handle(importOf());
    await handler.handle(importOf({ keepContactPoints: true }));

    const [neutralized, kept] = vi
      .mocked(guard.confirmRun)
      .mock.calls.map(([asked]) => asked as { deliverability?: Record<string, unknown> });
    expect(neutralized.deliverability).toBeDefined();
    expect(neutralized.deliverability).not.toHaveProperty('keepsAddresses');
    expect(kept.deliverability).toMatchObject({ keepsAddresses: true });
  });

  it('sends a row a validation rule refused under .invalid again under .test, and counts it', async () => {
    writer.insert
      .mockImplementationOnce(async (_object: string, rows: Record<string, unknown>[]) =>
        rows.map((row, n) =>
          row.LastName === 'Roe'
            ? {
                success: false,
                errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Use a real top-level domain'],
                errorDetails: [
                  {
                    statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
                    message: 'Use a real top-level domain',
                    fields: ['Email'],
                  },
                ],
              }
            : taken(n),
        ),
      )
      .mockImplementationOnce(async (_object: string, rows: unknown[]) =>
        rows.map((_, n) => taken(10 + n)),
      );

    await handler.handle(importOf());

    expect(written()[1]).toEqual([{ LastName: 'Roe', Email: 'john@acme.com.test' }]);
    expect(answer()).toMatchObject({
      insertedCount: 2,
      failedCount: 0,
      errors: [],
      contactPoints: {
        refusedForms: [
          {
            objectApiName: 'Contact',
            field: 'Email',
            kind: 'email',
            otherForm: 1,
            withoutField: 0,
          },
        ],
      },
    });
    expect(auditEntry()).toMatchObject({
      outcome: 'success',
      details: { contactPointOtherForm: 1, contactPointWithoutField: 0 },
    });
  });

  it('keeps a row whose address, as the file holds it, the target takes for none: in without it, and said', async () => {
    writer.insert.mockImplementation(async (_object: string, rows: Record<string, unknown>[]) =>
      rows.map((row, n) =>
        row.Email === 'john@acme.com'
          ? {
              success: false,
              errors: ['INVALID_EMAIL_ADDRESS: Email: invalid email address: john@acme.com'],
              errorDetails: [
                {
                  statusCode: 'INVALID_EMAIL_ADDRESS',
                  message: 'Email: invalid email address: john@acme.com',
                  fields: ['Email'],
                },
              ],
            }
          : taken(n),
      ),
    );

    await handler.handle(importOf({ keepContactPoints: true }));

    expect(written()[1]).toEqual([{ LastName: 'Roe' }]);
    expect(answer()).toMatchObject({
      insertedCount: 2,
      failedCount: 0,
      errors: [],
      writtenWithoutFields: {
        rows: 1,
        fields: [{ field: 'Email', refusedBy: 'invalid-email', rows: 1 }],
      },
    });
    expect(JSON.stringify(answer())).not.toContain('john@acme.com');
    expect(auditEntry()).toMatchObject({
      outcome: 'success',
      objects: [{ objectApiName: 'Contact', created: 2, failed: 0, writtenWithoutFields: 1 }],
    });
  });

  it('counts those of the rows the target took before the import was stopped, and of none after', async () => {
    // The first row written, the write stopped before the second.
    writer.insert.mockRejectedValueOnce(new WriteCancelledError('Contact', [taken(0)]));

    await handler.handle(importOf());

    expect(answer()).toMatchObject({
      insertedCount: 1,
      contactPoints: {
        neutralized: true,
        values: 2,
        fields: [
          { objectApiName: 'Contact', field: 'Email', values: 1 },
          { objectApiName: 'Contact', field: 'Phone', values: 1 },
        ],
      },
    });
  });

  it('is refused before it writes when the target’s fields cannot be read, with the ways on', async () => {
    describeTarget.mockRejectedValue(new Error('INVALID_SESSION_ID: Session expired or invalid'));

    await handler.handle(importOf());

    expect(writer.insert).not.toHaveBeenCalled();
    expect(posted('seed:csv:error')[0]?.payload).toMatchObject({
      code: CSV_CONTACT_POINTS_UNREAD,
      retryable: false,
    });
    expect(String(posted('seed:csv:error')[0]?.payload.message)).toContain(
      'tick Keep emails and phone numbers as they are',
    );
    expect(auditEntry()).toMatchObject({
      outcome: 'stopped',
      details: { code: CSV_CONTACT_POINTS_UNREAD },
    });
  });
});
