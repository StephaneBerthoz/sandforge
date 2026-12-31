/**
 * What a seed from the panel is held to before it writes: the data storage
 * the target has left, as Forge and Autopilot hold their runs; and the locale
 * its people and places are drawn in, the org's unless the request names one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, SeedTemplate } from '@sandforge/shared';
import { CRM_STARTER, SALES_CLOUD_STARTER, recordWriteHeaders } from '@sandforge/shared';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';

import { SeedOpsHandler } from './SeedOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';
import type { SeedOrchestratorDependencies } from '../../modules/seed/SeedOrchestrator.js';
import { LOCALE_DATA } from '../../modules/seed/LocaleData.js';
import { ErrorResolver } from '../../modules/ai/ErrorResolver.js';
import { seedRequestsEstimate } from '../../modules/seed/seedStorage.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { storageWrittenDirOf, uncountedWritesOf } from '../../modules/forge/storageWritten.js';
import type { AIProvider } from '../../modules/ai/types.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/** A Developer Edition: 5 MB of data storage, all of it left, in the given locale. */
function developerEdition(locale = 'fr_FR') {
  const request = vi.fn(async () => ({ DataStorageMB: { Max: 5, Remaining: 5 } }));
  const query = vi.fn(async (soql: string): Promise<{ records: Array<Record<string, unknown>> }> =>
    soql.includes('FROM Organization')
      ? { records: [{ DefaultLocaleSidKey: locale }] }
      : { records: [] },
  );
  vi.mocked(getJsforceConnection).mockResolvedValue({ request, query } as never);
  return { request, query };
}

describe('SeedOpsHandler — storage and locale', () => {
  let deps: HandlerDeps;
  let handler: SeedOpsHandler;
  /** What each run handed the orchestrator it was built with. */
  let built: SeedOrchestratorDependencies[];
  let executed: SeedTemplate[];
  let guardChecks: ReturnType<typeof vi.spyOn>;

  const posted = (type: string) =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type);

  beforeEach(() => {
    vi.clearAllMocks();
    built = [];
    executed = [];
    let n = 0;
    // What a bare connection leaves unread of the org's automation is asked.
    const guard = new ProductionGuard({ requestRunConfirmation: async () => true });
    guardChecks = vi.spyOn(guard, 'check');
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn(() => ({ orgType: 'Developer', alias: 'my-dev-org' })),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: {
        get: vi.fn(),
        set: vi.fn(),
        getKeysByPrefix: vi.fn(() => []),
      } as unknown as HandlerDeps['configStore'],
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      infraServices: { productionGuard: guard } as HandlerDeps['infraServices'],
      services: {
        isAIEnabled: () => false,
        getSandforgeSetting: vi.fn((_key: string, fallback: unknown) => fallback),
        seedOrchestrator: vi.fn((seedDeps: SeedOrchestratorDependencies) => {
          built.push(seedDeps);
          return {
            execute: vi.fn(async (template: SeedTemplate) => {
              executed.push(template);
              return {
                templateId: template.id,
                operationId: 'op-1',
                status: 'success',
                objectResults: [],
                totalRecordsCreated: 0,
                totalRecordsFailed: 0,
                duration: 1,
                timestamp: '2026-10-20T00:00:00.000Z',
              };
            }),
          };
        }),
      } as unknown as HandlerDeps['services'],
      nextId: () => String(++n),
    };
    handler = new SeedOpsHandler(deps);
  });

  const execute = (template: SeedTemplate, locale?: string) =>
    handler.handle(
      inboundRequest({
        id: 'seed-run',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', template, ...(locale ? { locale } : {}) },
      }),
    );

  it('refuses a template past the storage the org has left, before the guard or any write', async () => {
    // The gallery's first card wrote 7,601 records, about 15 MB, into the
    // 5 MB of a Developer Edition, which filled part way through the run.
    developerEdition();
    await execute(SALES_CLOUD_STARTER);

    expect(posted('seed:error')).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          code: 'SEED_STORAGE_EXCEEDED',
          retryable: false,
          message: expect.stringMatching(
            /^The records to write take about 14\.9 MB of data storage, and my-dev-org has 5 MB left of 5 MB: .* Nothing was written\.$/,
          ),
          estimateMB: 14.9,
          remainingMB: 5,
          maxMB: 5,
          org: 'my-dev-org',
        }),
      }),
    ]);
    expect(guardChecks).not.toHaveBeenCalled();
    expect(built).toEqual([]);
    expect(executed).toEqual([]);
  });

  it('asks the model nothing about its refusal, which names the org', async () => {
    // Worded by SandForge, with the org's alias in it: the model could only
    // repeat it, and the alias went to it with the Seed panel open.
    const provider = vi.fn<AIProvider>(() =>
      Promise.resolve(JSON.stringify({ explanation: 'why', suggestions: [], confidence: 0.4 })),
    );
    deps.errorResolver = new ErrorResolver(provider);
    const showFixSuggestion = vi.fn();
    deps.broker = {
      postToWebview: vi.fn(),
      panelCount: 1,
      showFixSuggestion,
    } as unknown as HandlerDeps['broker'];
    developerEdition();
    await execute(SALES_CLOUD_STARTER);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(posted('operation:failed')).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          error: expect.stringContaining('my-dev-org'),
        }),
      }),
    ]);
    expect(provider).not.toHaveBeenCalled();
    expect(showFixSuggestion).not.toHaveBeenCalled();
  });

  it('lets a template the org has room for run', async () => {
    developerEdition();
    await execute(CRM_STARTER);

    await vi.waitFor(() => expect(executed).toHaveLength(1));
    expect(posted('seed:error')).toEqual([]);
  });

  it('notes, as it begins, what its gate let it through to write, for a gate of the same org to take off until it ends', async () => {
    // Two seeds into one org at once did not see each other: the second's
    // gate read room the first was about to take.
    const org = '00D000000000005AAA';
    developerEdition();
    const sized = (_object: string, rows: number): number => rows * 2 * 1024;
    let whileWriting: ReturnType<typeof uncountedWritesOf>;
    (deps.services as unknown as { seedOrchestrator: unknown }).seedOrchestrator = () => ({
      execute: async (template: SeedTemplate) => {
        executed.push(template);
        whileWriting = uncountedWritesOf(org, 5, sized);
        return {
          templateId: template.id,
          operationId: 'op-1',
          status: 'success',
          objectResults: [],
          totalRecordsCreated: 0,
          totalRecordsFailed: 0,
          duration: 1,
          timestamp: '2026-10-20T00:00:00.000Z',
        };
      },
    });

    await handler.handle(
      inboundRequest({
        id: 'seed-begun',
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: { orgId: org, template: CRM_STARTER },
      }),
    );
    await vi.waitFor(() => expect(executed).toHaveLength(1));

    expect(whileWriting).toMatchObject({ runs: 1, writing: 1 });
    expect(whileWriting?.mb).toBeGreaterThan(0);
    // With what its gate weighed a record of each object at, which its end
    // is weighed by: a person account's run was taken off once ended as any
    // account's.
    const begun = readFileSync(join(storageWrittenDirOf(), `${org.slice(0, 15)}.ndjson`), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((note) => 'begunMB' in note);
    expect(begun?.['rowBytes']).toEqual(expect.objectContaining({ Account: 2048 }));
    // Its entry, written as it ended, ends it: it created nothing.
    await vi.waitFor(() => expect(uncountedWritesOf(org, 5, sized)).toBeUndefined());
  });

  it('runs a seed whose org will not say its storage, and says so in the log', async () => {
    const { request } = developerEdition();
    request.mockRejectedValue(new Error('REQUEST_LIMIT_EXCEEDED'));
    await execute(CRM_STARTER);

    await vi.waitFor(() => expect(executed).toHaveLength(1));
    expect(vi.mocked(deps.log).mock.calls.map(([line]) => line)).toContainEqual(
      expect.stringContaining('could not be read (REQUEST_LIMIT_EXCEEDED)'),
    );
  });

  it('asks before it writes when the org will not say its storage, and writes nothing when declined', async () => {
    // Said only in the Output log: nothing reached the panel.
    const { request } = developerEdition();
    request.mockRejectedValue(new Error('INSUFFICIENT_ACCESS: View Setup'));
    const guard = deps.infraServices?.productionGuard as ProductionGuard;
    const confirmRun = vi.spyOn(guard, 'confirmRun').mockResolvedValue('declined');

    await execute(CRM_STARTER);

    expect(confirmRun.mock.calls[0][0]).toMatchObject({
      stage: 'write',
      module: 'seed',
      org: 'my-dev-org',
      storage: { unread: 'INSUFFICIENT_ACCESS: View Setup' },
      counted: true,
    });
    expect(executed).toEqual([]);
    expect(posted('seed:error')[0].payload).toMatchObject({ code: 'SEED_WRITE_DECLINED' });
  });

  it('refuses a seed past the API requests the org has left today, before the guard or any write', async () => {
    const { request } = developerEdition();
    request.mockResolvedValue({
      DataStorageMB: { Max: 5, Remaining: 5 },
      DailyApiRequests: { Max: 15_000, Remaining: 2 },
    } as never);

    await execute(CRM_STARTER);

    expect(executed).toEqual([]);
    expect(guardChecks).not.toHaveBeenCalled();
    const [error] = posted('seed:error');
    expect(error.payload).toMatchObject({ code: 'API_BUDGET_EXCEEDED' });
    expect(String(error.payload.message)).toContain(
      'my-dev-org has 2 of its 15000 daily requests left',
    );
  });

  describe('the API requests it is held to, priced as its insert sends them', () => {
    /** A template of `count` contacts alone. */
    const contactsOf = (count: number): SeedTemplate => {
      const contact = CRM_STARTER.objects.find((o) => o.objectApiName === 'Contact');
      if (!contact) throw new Error('no contacts');
      return {
        ...CRM_STARTER,
        objects: [{ ...contact, recordCount: count, insertOrder: 0 }],
        relations: [],
      };
    };
    /** An org with room for the records, three requests left, and the rules `ruled` names active. */
    const orgWithRules = (ruled: string[]) => {
      const { request, query } = developerEdition();
      request.mockResolvedValue({
        DataStorageMB: { Max: 1_000, Remaining: 1_000 },
        DailyApiRequests: { Max: 15_000, Remaining: 3 },
      } as never);
      query.mockImplementation(async (soql: string) =>
        soql.includes('FROM DuplicateRule')
          ? {
              records: ruled.map((object) => ({
                SobjectType: object,
                DeveloperName: `Standard_${object}_Rule`,
                MasterLabel: `Standard ${object} Rule`,
              })),
            }
          : soql.includes('FROM Organization')
            ? { records: [{ DefaultLocaleSidKey: 'en_US' }] }
            : { records: [] },
      );
      return { request, query };
    };
    const refusal = (): string => {
      const [error] = posted('seed:error');
      expect(error.payload).toMatchObject({ code: 'API_BUDGET_EXCEEDED' });
      return String(error.payload.message);
    };

    it('prices contacts no duplicate rule watches at the dearer of the jobs and the REST calls the insert may send them in', async () => {
      // The org's rules read with its automation: none on Contact. The
      // insert sends them as jobs of 10,000, 10,000 and 5,000, or through
      // REST when its own read of the rules fails, the standard contact rule
      // watching them: the dearer of each and the query of the rules, 130,
      // where the jobs alone were 122; the object list, the describe of
      // Contact, who the run writes as and the limits from its gate on, read
      // as it writes; the seven queries of the read of its automation — what
      // Change Data Capture publishes, refused on a bare connection, and so
      // the flows its events start, among them, three of the Tooling API,
      // which the org counts twice — and the describe of Contact its gate
      // read just before, for its slices. The read of whether the org
      // delivers the contacts' emails besides, two more.
      orgWithRules(['Account']);
      const template = contactsOf(25_000);

      await execute(template);

      expect(executed).toEqual([]);
      expect(
        seedRequestsEstimate(template, { duplicateRules: new Map([['Contact', false]]) }),
      ).toBe(50 + 50 + 29 + 1 + (1 + 1 + 1 + 3));
      expect(refusal()).toContain(
        'The run takes about 149 API requests (2 of them to read whether the target delivers its emails)',
      );
    });

    it('prices contacts a duplicate rule watches as the REST calls the insert sends them in', async () => {
      // 600 contacts in three calls and the query of the rules, where a job
      // would take fourteen; the six reads of the run as it writes, the
      // seven of the read of its automation, the describe of Contact its gate
      // read for its slices, and the read of the deliverability besides.
      orgWithRules(['Contact']);

      await execute(contactsOf(600));

      expect(refusal()).toContain('The run takes about 23 API requests (2 of them');
    });

    it('prices an object the org requires more fields of in the slices its run cuts it in', async () => {
      // 48 rules on Asset. Where the org requires four more fields the
      // template names no rule for, the run generates 52 and cuts slices of
      // 9,615 records: two jobs, of 44 and 14 calls, where the template's
      // rules alone gave one of 46. Priced from the template, the gate
      // counted twelve requests fewer than the run sends.
      const rules = Array.from({ length: 48 }, (_, i) => ({
        fieldApiName: `Attribute_${i}__c`,
        ruleType: 'static' as const,
        config: { staticValue: 'x' },
      }));
      const template: SeedTemplate = {
        ...CRM_STARTER,
        objects: [
          {
            objectApiName: 'Asset',
            recordCount: 10_000,
            fieldRules: rules,
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
        relations: [],
      };
      const priceWith = async (required: string[]): Promise<number> => {
        vi.mocked(deps.broker.postToWebview).mockClear();
        const { request, query } = orgWithRules([]);
        const describe = vi.fn(async () => ({
          fields: [
            ...rules.map((rule) => ({
              name: rule.fieldApiName,
              type: 'string',
              createable: true,
              nillable: true,
            })),
            ...required.map((name) => ({
              name,
              type: 'picklist',
              createable: true,
              nillable: false,
              picklistValues: [{ value: 'Gold', active: true }],
            })),
          ],
        }));
        vi.mocked(getJsforceConnection).mockResolvedValue({ request, query, describe } as never);
        await execute(template);
        expect(describe).toHaveBeenCalledWith('Asset');
        return Number(/The run takes about (\d+) API requests/.exec(refusal())?.[1]);
      };

      const asTemplated = await priceWith([]);
      const withRequired = await priceWith(['Tier_0__c', 'Tier_1__c', 'Tier_2__c', 'Tier_3__c']);

      expect(executed).toEqual([]);
      expect(withRequired - asTemplated).toBe(44 + 14 - 46);
    });

    it('prices each partition of a seed the setting partitions as its own job', async () => {
      // Partitions turned on, past 10,000 records, of 5,000 each: five jobs
      // of twenty-nine calls, where slices of 10,000 make three of 121; the
      // run's reads, the read of its automation's seven among them.
      const settings = deps.services as unknown as {
        getSandforgeSetting: ReturnType<typeof vi.fn>;
      };
      settings.getSandforgeSetting.mockImplementation((key: string, fallback: unknown) =>
        key === 'grappe.enabled' ? true : fallback,
      );
      orgWithRules([]);

      await execute(contactsOf(25_000));

      expect(refusal()).toContain('The run takes about 164 API requests (2 of them');
    });
  });

  it("draws the people of a seed in the org's own locale, and in the one the request names", async () => {
    // The panel drew every seed in en_US: American people in a French org.
    const contacts = CRM_STARTER.objects.find((o) => o.objectApiName === 'Contact');
    if (!contacts) throw new Error('no contacts');
    const firstNames = async (): Promise<unknown[]> => {
      const mapper = built.at(-1)?.fieldMapper;
      const records = (await mapper?.mapFields({ ...contacts, recordCount: 30 }, new Map())) ?? [];
      return records.map((r) => r['FirstName']);
    };

    developerEdition('fr_FR');
    await execute(CRM_STARTER);
    await vi.waitFor(() => expect(built).toHaveLength(1));
    for (const name of await firstNames()) expect(LOCALE_DATA.fr_FR.firstNames).toContain(name);

    await execute(CRM_STARTER, 'ja_JP');
    await vi.waitFor(() => expect(built).toHaveLength(2));
    for (const name of await firstNames()) expect(LOCALE_DATA.ja_JP.firstNames).toContain(name);
  });

  it('refuses a locale that is no locale before anything is read', async () => {
    developerEdition();
    await execute(CRM_STARTER, "fr_FR'; DROP");
    expect(posted('seed:error')).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ code: 'INVALID_PAYLOAD' }) }),
    ]);
    expect(executed).toEqual([]);
  });

  it('writes an object a duplicate rule watches through REST, with the rule waived, and any other as a job', async () => {
    // Sales Cloud Starter's 500 accounts went as a Bulk API job, which carries
    // no duplicate rule header: the org's standard account rule refused 296.
    const { request, query } = developerEdition();
    query.mockImplementation(async (soql: string) =>
      soql.includes('FROM DuplicateRule')
        ? { records: [{ SobjectType: 'Account' }] }
        : soql.includes('FROM Organization')
          ? { records: [{ DefaultLocaleSidKey: 'en_US' }] }
          : { records: [] },
    );
    const create = vi.fn(async (rows: unknown[], _options?: unknown) =>
      rows.map((_, i) => ({ success: true, id: `001${String(i).padStart(15, '0')}` })),
    );
    vi.mocked(getJsforceConnection).mockResolvedValue({
      request,
      query,
      sobject: vi.fn(() => ({ create })),
    } as never);
    const job = vi
      .spyOn(BulkApiExecutor.prototype, 'executeBulk')
      .mockResolvedValue({ successIds: [], failures: [], outcomes: [] } as never);
    await execute(CRM_STARTER);
    await vi.waitFor(() => expect(built).toHaveLength(1));
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ Name: `Row ${i}` }));

    const accounts = await built[0].insert('org-1', 'Account', rows(500), 200);
    expect(accounts.successIds).toHaveLength(500);
    expect(create).toHaveBeenCalledTimes(3);
    expect(create.mock.calls[0][1]).toEqual({ headers: recordWriteHeaders() });
    expect(job).not.toHaveBeenCalled();

    await built[0].insert('org-1', 'OpportunityLineItem', rows(500), 200);
    expect(job).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledTimes(3);
    job.mockRestore();
  });

  it('gives the run what the org says of its objects and picklists', async () => {
    developerEdition();
    await execute(CRM_STARTER);
    await vi.waitFor(() => expect(built).toHaveLength(1));
    expect(built[0].objectAccess).toEqual(expect.any(Function));
    expect(built[0].describePicklistValues).toEqual(expect.any(Function));
    expect(built[0].readExistingParentIds).toEqual(expect.any(Function));
  });
});
