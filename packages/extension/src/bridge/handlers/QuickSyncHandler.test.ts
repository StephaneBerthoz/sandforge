import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { QuickSyncHandler } from './QuickSyncHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import type { BaseMessage, FieldMapping, QuickSyncPreview } from '@sandforge/shared';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { mapFields } from '../../modules/sync/FieldMapping.js';
import { VERSION_FILTER_REFUSAL } from '../../test/memoryKnowledgeOrg.js';
import { orgError } from '../../test/memoryRemovalOrg.js';
import { inboundRequest } from '../../test/mockFactories.js';

const mockGetConn = vi.mocked(getJsforceConnection);

function createMockDeps(): HandlerDeps {
  let idCounter = 0;
  return {
    log: vi.fn(),
    broker: {
      postToWebview: vi.fn(),
      dispatch: vi.fn(),
    } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: { getOrg: vi.fn() } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: { get: vi.fn() } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    nextId: () => String(++idCounter),
  };
}

describe('QuickSyncHandler', () => {
  let handler: QuickSyncHandler;
  let deps: HandlerDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createMockDeps();
    handler = new QuickSyncHandler(deps);
  });

  it('returns false for unhandled message types', async () => {
    const msg: InboundRequest = inboundRequest({
      id: '1',
      type: 'unknown:type',
      timestamp: Date.now(),
    });
    const result = await handler.handle(msg);
    expect(result).toBe(false);
  });

  it('handles quicksync:suggest-objects and returns suggestions', async () => {
    mockGetConn.mockResolvedValue({
      describeGlobal: vi.fn().mockResolvedValue({
        sobjects: [
          { name: 'Account', createable: true, queryable: true },
          { name: 'Contact', createable: true, queryable: true },
          { name: 'Lead', createable: true, queryable: true },
        ],
      }),
      limitInfo: undefined,
    } as never);

    const msg: InboundRequest & {
      payload: { orgId: string; alreadySelected: string[] };
    } = inboundRequest({
      id: 'req-suggest',
      type: 'quicksync:suggest-objects',
      timestamp: Date.now(),
      payload: { orgId: 'org-1', alreadySelected: ['Account'] },
    });

    const result = await handler.handle(msg);
    expect(result).toBe(true);

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    expect(postToWebview).toHaveBeenCalled();

    const response = postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: {
        suggestions: Array<{
          objectApiName: string;
          isAvailable: boolean;
          isAlreadySelected: boolean;
        }>;
      };
    };
    expect(response.type).toBe('quicksync:suggest-objects:response');
    expect(response.correlationId).toBe('req-suggest');
    expect(response.payload.suggestions).toHaveLength(5);

    const accountSugg = response.payload.suggestions.find((s) => s.objectApiName === 'Account');
    expect(accountSugg?.isAvailable).toBe(true);
    expect(accountSugg?.isAlreadySelected).toBe(true);
  });

  it('answers every object of the org a sync may read and create, which the search finds in', async () => {
    // The list was computed and thrown away: the search looked among the
    // five suggestions alone.
    mockGetConn.mockResolvedValue({
      describeGlobal: vi.fn().mockResolvedValue({
        sobjects: [
          { name: 'Invoice__c', createable: true, queryable: true },
          { name: 'Account', createable: true, queryable: true },
          { name: 'AccountHistory', createable: false, queryable: true },
        ],
      }),
      limitInfo: undefined,
    } as never);

    await handler.handle(
      inboundRequest({
        id: 'req-catalogue',
        type: 'quicksync:suggest-objects',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', alreadySelected: [] },
      }),
    );

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    const response = postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: { availableObjects?: string[] };
    };
    expect(response.payload.availableObjects).toEqual(['Account', 'Invoice__c']);
  });

  it('handles quicksync:preview and returns preview data', async () => {
    mockGetConn.mockResolvedValue({
      query: vi.fn().mockResolvedValue({ totalSize: 250 }),
      limitInfo: undefined,
    } as never);

    const msg: InboundRequest & {
      payload: {
        sourceOrgId: string;
        selectedObjects: string[];
        parentObjects: string[];
      };
    } = inboundRequest({
      id: 'req-preview',
      type: 'quicksync:preview',
      timestamp: Date.now(),
      payload: {
        sourceOrgId: 'org-src',
        selectedObjects: ['Account'],
        parentObjects: [],
      },
    });

    const result = await handler.handle(msg);
    expect(result).toBe(true);

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    const response = postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: {
        preview: {
          totalRecords: number;
          totalApiCalls: number;
          objects: Array<{ objectApiName: string }>;
        };
      };
    };
    expect(response.type).toBe('quicksync:preview:response');
    expect(response.payload.preview.totalRecords).toBe(250);
    expect(response.payload.preview.totalApiCalls).toBe(2); // ceil(250/200)
    expect(response.payload.preview.objects).toHaveLength(1);
    expect(response.payload.preview.objects[0].objectApiName).toBe('Account');
  });

  it('counts each object up to the bound a run reads it to, and says the bound and what the source holds past it', async () => {
    // A run reads each object to sandforge.sync.maxRecordsPerObject, and the
    // preview counted every record of it: 250 accounts read as 250, and their
    // calls, where the run read 100.
    mockGetConn.mockResolvedValue({
      query: vi.fn(async (soql: string) => ({ totalSize: soql.includes('Account') ? 250 : 40 })),
      limitInfo: undefined,
    } as never);
    deps.services = {
      getSandforgeSetting: (key: string, fallback: unknown) =>
        key === 'sync.maxRecordsPerObject' ? 100 : fallback,
    } as unknown as HandlerDeps['services'];

    await handler.handle(
      inboundRequest({
        id: 'req-preview-bound',
        type: 'quicksync:preview',
        timestamp: Date.now(),
        payload: {
          sourceOrgId: 'org-src',
          selectedObjects: ['Account', 'Contact'],
          parentObjects: [],
        },
      }),
    );

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    const response = postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: { preview: QuickSyncPreview };
    };
    expect(response.payload.preview.readCap).toBe(100);
    expect(response.payload.preview.objects).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        recordCount: 100,
        heldInSource: 250,
        estimatedApiCalls: 1,
      }),
      expect.objectContaining({ objectApiName: 'Contact', recordCount: 40 }),
    ]);
    expect(response.payload.preview.objects[1]).not.toHaveProperty('heldInSource');
    expect(response.payload.preview.totalRecords).toBe(140);
  });

  it('says the bound of 50 000 a run reads to when no setting asks for another', async () => {
    mockGetConn.mockResolvedValue({
      query: vi.fn().mockResolvedValue({ totalSize: 60_000 }),
      limitInfo: undefined,
    } as never);

    await handler.handle(
      inboundRequest({
        id: 'req-preview-default',
        type: 'quicksync:preview',
        timestamp: Date.now(),
        payload: { sourceOrgId: 'org-src', selectedObjects: ['Account'], parentObjects: [] },
      }),
    );

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    const response = postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: { preview: QuickSyncPreview };
    };
    expect(response.payload.preview.readCap).toBe(50_000);
    expect(response.payload.preview.objects[0]).toMatchObject({
      recordCount: 50_000,
      heldInSource: 60_000,
    });
  });

  it('names on the estimate the source fields the target takes none of, before anything is copied', async () => {
    const field = (name: string) => ({ name, label: name, type: 'string', createable: true });
    mockGetConn.mockImplementation(
      async (orgId: string) =>
        ({
          query: async () => ({ totalSize: 3 }),
          describe: async (objectApiName: string) => {
            if (orgId === 'org-left-tgt' && objectApiName === 'Gone__c') {
              throw new Error('NOT_FOUND: The requested resource does not exist');
            }
            return {
              fields:
                orgId === 'org-left-src'
                  ? [field('Name'), field('Region__c'), field('Score__c')]
                  : [field('Name'), ...(objectApiName === 'Contact' ? [field('Region__c')] : [])],
            };
          },
        }) as never,
    );

    await handler.handle(
      inboundRequest({
        id: 'req-left',
        type: 'quicksync:preview',
        timestamp: Date.now(),
        payload: {
          sourceOrgId: 'org-left-src',
          targetOrgId: 'org-left-tgt',
          selectedObjects: ['Account', 'Contact', 'Gone__c'],
          parentObjects: [],
        },
      }),
    );

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    const response = postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: { preview: QuickSyncPreview };
    };
    // An object the target would not describe keeps its count, with why.
    expect(response.payload.preview.objects).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        recordCount: 3,
        fieldsNotCopied: ['Region__c', 'Score__c'],
      }),
      expect.objectContaining({ objectApiName: 'Contact', fieldsNotCopied: ['Score__c'] }),
      expect.objectContaining({
        objectApiName: 'Gone__c',
        recordCount: 3,
        fieldsUnread: 'NOT_FOUND: The requested resource does not exist',
      }),
    ]);
  });

  it('leaves the contacts of person accounts out of the records to send, and says how many', async () => {
    const field = (name: string) => ({ name, label: name, type: 'string', createable: true });
    const asked: string[] = [];
    /** Both orgs with person accounts, or the target without them. */
    const orgs = (targetHasThem: boolean) =>
      mockGetConn.mockImplementation(
        async (orgId: string) =>
          ({
            query: async (soql: string) => {
              asked.push(soql);
              if (soql.includes('IsPersonAccount')) return { totalSize: 70 };
              return { totalSize: soql.endsWith('Contact') ? 420 : 120 };
            },
            describe: async (objectApiName: string) => ({
              fields: [
                field('LastName'),
                ...(objectApiName === 'Contact' ? [field('IsPersonAccount')] : []),
                ...(objectApiName === 'Account' && (orgId.endsWith('-src') || targetHasThem)
                  ? [field('PersonContactId')]
                  : []),
              ],
            }),
          }) as never,
      );
    const previewOf = async (pair: string): Promise<QuickSyncPreview> => {
      await handler.handle(
        inboundRequest({
          id: `req-${pair}`,
          type: 'quicksync:preview',
          timestamp: Date.now(),
          payload: {
            sourceOrgId: `${pair}-src`,
            targetOrgId: `${pair}-tgt`,
            selectedObjects: ['Contact'],
            parentObjects: ['Account'],
          },
        }),
      );
      const response = vi.mocked(deps.broker.postToWebview).mock.lastCall?.[0] as BaseMessage & {
        payload: { preview: QuickSyncPreview };
      };
      return response.payload.preview;
    };

    orgs(true);
    const preview = await previewOf('org-persons');

    expect(preview.objects[0]).toMatchObject({
      objectApiName: 'Contact',
      recordCount: 350,
      estimatedApiCalls: 2,
      personContactsLinked: 70,
    });
    // The accounts are sent, person accounts or not.
    expect(preview.objects[1]).toMatchObject({ objectApiName: 'Account', recordCount: 120 });
    expect(preview.objects[1]).not.toHaveProperty('personContactsLinked');
    expect(preview.totalRecords).toBe(470);

    // A target without person accounts takes them as any contact.
    asked.length = 0;
    orgs(false);
    const sent = await previewOf('org-companies');

    expect(sent.objects[0]).toMatchObject({ recordCount: 420, estimatedApiCalls: 3 });
    expect(sent.objects[0]).not.toHaveProperty('personContactsLinked');
    expect(asked.filter((soql) => soql.includes('IsPersonAccount'))).toEqual([]);
  });

  it('says which filter to give the articles of a source that reads them by one status at a time', async () => {
    const { errorCode, message } = VERSION_FILTER_REFUSAL;
    mockGetConn.mockResolvedValue({
      query: async () => Promise.reject(orgError(errorCode, message)),
    } as never);

    await handler.handle(
      inboundRequest({
        id: 'req-articles',
        type: 'quicksync:preview',
        timestamp: Date.now(),
        payload: { sourceOrgId: 'org-src', selectedObjects: ['Knowledge__kav'], parentObjects: [] },
      }),
    );

    expect(JSON.stringify(vi.mocked(deps.broker.postToWebview).mock.calls[0][0])).toContain(
      "give it the WHERE clause PublishStatus = 'Online' on the Sync tab",
    );
  });

  it('reads the fields of an object beside its count, not after it', async () => {
    // The page waits 30 seconds for an estimate that read its counts alone.
    const order: string[] = [];
    mockGetConn.mockImplementation(
      async (orgId: string) =>
        ({
          query: async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            order.push('count read');
            return { totalSize: 3 };
          },
          describe: async () => {
            order.push(`fields asked of ${orgId}`);
            return { fields: [] };
          },
        }) as never,
    );

    await handler.handle(
      inboundRequest({
        id: 'req-beside',
        type: 'quicksync:preview',
        timestamp: Date.now(),
        payload: {
          sourceOrgId: 'org-beside-src',
          targetOrgId: 'org-beside-tgt',
          selectedObjects: ['Account'],
          parentObjects: [],
        },
      }),
    );

    expect(order).toEqual([
      'fields asked of org-beside-src',
      'fields asked of org-beside-tgt',
      'count read',
    ]);
  });

  describe('twenty-five objects of an org that takes a second a request', () => {
    // One after the other, they took twenty-five seconds of the thirty the
    // page waits: a request a little slower, and it waited no longer.
    const objects = Array.from({ length: 25 }, (_, n) => `Slow_${25 - n}__c`);
    const numberOf = (soql: string) => Number(/Slow_(\d+)__c/.exec(soql)?.[1]);

    beforeEach(() => {
      vi.useFakeTimers();
      const takes = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      mockGetConn.mockImplementation(
        async () =>
          ({
            query: async (soql: string) => {
              // Not all as long: the first to answer is not the first asked.
              await takes(1_000 - numberOf(soql));
              return { totalSize: numberOf(soql) };
            },
            describe: async () => {
              await takes(1_000);
              return { fields: [] };
            },
          }) as never,
      );
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** What the page has six seconds after it asked `type`. */
    const answered = async <T>(type: string, payload: unknown): Promise<T | undefined> => {
      void handler.handle(inboundRequest({ id: type, type, timestamp: Date.now(), payload }));
      await vi.advanceTimersByTimeAsync(6_000);
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([message]) => message as BaseMessage & { payload: T })
        .find((message) => message.type === `${type}:response`)?.payload;
    };

    it('are estimated within six seconds, in the order asked', async () => {
      const answer = await answered<{ preview: QuickSyncPreview }>('quicksync:preview', {
        sourceOrgId: 'org-slow-src',
        targetOrgId: 'org-slow-tgt',
        selectedObjects: objects,
        parentObjects: [],
      });

      expect(answer?.preview.objects.map((o) => [o.objectApiName, o.recordCount])).toEqual(
        objects.map((name) => [name, numberOf(name)]),
      );
    });

    it('are given their fields within six seconds as the sync begins, in the order asked', async () => {
      const answer = await answered<{
        syncConfig: { objects: Array<{ objectApiName: string }> };
      }>('quicksync:execute', {
        config: {
          sourceOrgId: 'org-slow-begin-src',
          targetOrgId: 'org-slow-begin-tgt',
          selectedObjects: objects,
          parentObjects: [],
        },
      });

      expect(answer?.syncConfig.objects.map((o) => o.objectApiName)).toEqual(objects);
    });
  });

  it('handles quicksync:execute with valid config and returns sync config', async () => {
    const mockDescribe = vi.fn().mockResolvedValue({
      fields: [
        { name: 'Name', label: 'Name', type: 'string', createable: true },
        {
          name: 'Industry',
          label: 'Industry',
          type: 'picklist',
          createable: true,
        },
      ],
    });

    mockGetConn.mockResolvedValue({
      describe: mockDescribe,
      limitInfo: undefined,
    } as never);

    const msg: InboundRequest & {
      payload: {
        config: {
          sourceOrgId: string;
          targetOrgId: string;
          selectedObjects: string[];
          parentObjects: string[];
        };
      };
    } = inboundRequest({
      id: 'req-execute',
      type: 'quicksync:execute',
      timestamp: Date.now(),
      payload: {
        config: {
          sourceOrgId: 'org-src',
          targetOrgId: 'org-tgt',
          selectedObjects: ['Account'],
          parentObjects: [],
        },
      },
    });

    const result = await handler.handle(msg);
    expect(result).toBe(true);

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    // First call is notification, second is the response
    const calls = postToWebview.mock.calls;
    // Said by its code, for a panel in another language than English.
    expect(calls[0][0]).toMatchObject({
      type: 'notification',
      payload: {
        message: 'Starting sync of 1 object(s)',
        code: 'QUICK_SYNC_STARTING',
        params: { count: 1 },
      },
    });
    const executeResponse = calls.find(
      (c) => (c[0] as BaseMessage).type === 'quicksync:execute:response',
    );
    expect(executeResponse).toBeDefined();

    const responseMsg = executeResponse![0] as BaseMessage & {
      payload: { syncConfig: Record<string, unknown>; objectCount: number };
    };
    expect(responseMsg.payload.objectCount).toBe(1);
    const syncConfig = responseMsg.payload.syncConfig as {
      direction: string;
      mode: string;
      conflictStrategy: string;
    };
    expect(syncConfig.direction).toBe('source_to_target');
    expect(syncConfig.mode).toBe('full');
    expect(syncConfig.conflictStrategy).toBe('source_wins');
  });

  it('writes each field into the target field of its own name, never into one that looks like it', async () => {
    // Quick Sync shows no mapping: `Amount_2023__c` was written into the
    // target's `Amount_2024__c`, in place of the source's own.
    const field = (name: string, label: string, type: string) => ({
      name,
      label,
      type,
      createable: true,
    });
    mockGetConn.mockImplementation(
      async (orgId: string) =>
        ({
          describe: async () => ({
            fields:
              orgId === 'org-names-src'
                ? [
                    field('Amount_2023__c', 'Amount 2023', 'currency'),
                    field('Amount_2024__c', 'Amount 2024', 'currency'),
                    field('Hire_Date__c', 'Hire Date', 'date'),
                  ]
                : [
                    field('Amount_2024__c', 'Amount 2024', 'currency'),
                    field('Fire_Date__c', 'Fire Date', 'date'),
                  ],
          }),
        }) as never,
    );

    await handler.handle(
      inboundRequest({
        id: 'req-names',
        type: 'quicksync:execute',
        timestamp: Date.now(),
        payload: {
          config: {
            sourceOrgId: 'org-names-src',
            targetOrgId: 'org-names-tgt',
            selectedObjects: ['Employee__c'],
            parentObjects: [],
          },
        },
      }),
    );

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    const response = postToWebview.mock.calls
      .map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .find((message) => message.type === 'quicksync:execute:response');
    const { objects } = response?.payload.syncConfig as {
      objects: Array<{ fieldMappings: FieldMapping[] }>;
    };
    const written = mapFields(
      { Amount_2023__c: 100, Amount_2024__c: 999, Hire_Date__c: '2020-01-01' },
      objects[0].fieldMappings,
    );
    expect(written.Amount_2024__c).toBe(999);
    expect(written).not.toHaveProperty('Fire_Date__c');
  });

  it('handles quicksync:execute with invalid config and sends error', async () => {
    const msg: InboundRequest & {
      payload: {
        config: {
          sourceOrgId: string;
          targetOrgId: string;
          selectedObjects: never[];
        };
      };
    } = inboundRequest({
      id: 'req-execute-invalid',
      type: 'quicksync:execute',
      timestamp: Date.now(),
      payload: {
        config: {
          sourceOrgId: 'org-src',
          targetOrgId: 'org-tgt',
          selectedObjects: [],
        },
      },
    });

    const result = await handler.handle(msg);
    expect(result).toBe(true);

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    const errorResponse = postToWebview.mock.calls.find(
      (c) => (c[0] as BaseMessage).type === 'quicksync:error',
    );
    expect(errorResponse).toBeDefined();
  });

  it('handles quicksync:detect-relationships and returns suggestions', async () => {
    mockGetConn.mockResolvedValue({
      describe: vi.fn().mockResolvedValue({
        fields: [
          {
            name: 'AccountId',
            type: 'reference',
            referenceTo: ['Account'],
            relationshipName: 'Account',
          },
          {
            name: 'Name',
            type: 'string',
            referenceTo: [],
            relationshipName: null,
          },
        ],
      }),
      limitInfo: undefined,
    } as never);

    const msg: InboundRequest & {
      payload: {
        orgId: string;
        objectApiName: string;
        alreadySelected: string[];
        availableObjects: string[];
      };
    } = inboundRequest({
      id: 'req-detect',
      type: 'quicksync:detect-relationships',
      timestamp: Date.now(),
      payload: {
        orgId: 'org-1',
        objectApiName: 'Opportunity',
        alreadySelected: [],
        availableObjects: ['Account', 'Contact'],
      },
    });

    const result = await handler.handle(msg);
    expect(result).toBe(true);

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    const response = postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: {
        suggestions: Array<{ parentObject: string; lookupField: string }>;
      };
    };
    expect(response.type).toBe('quicksync:detect-relationships:response');
    expect(response.payload.suggestions).toHaveLength(1);
    expect(response.payload.suggestions[0].parentObject).toBe('Account');
  });

  it('derives availableObjects from describeGlobal when the payload omits them', async () => {
    // Canonical webview shape: no availableObjects (the wizard does not know
    // the org catalogue). The handler must fall back to describeGlobal or the
    // detector would silently drop every parent suggestion.
    const describeGlobal = vi.fn().mockResolvedValue({
      sobjects: [
        { name: 'Account', createable: true, queryable: true },
        { name: 'Case', createable: false, queryable: true }, // filtered out
      ],
    });
    mockGetConn.mockResolvedValue({
      describe: vi.fn().mockResolvedValue({
        fields: [
          {
            name: 'AccountId',
            type: 'reference',
            referenceTo: ['Account'],
            relationshipName: 'Account',
          },
        ],
      }),
      describeGlobal,
      limitInfo: undefined,
    } as never);

    const msg: InboundRequest & {
      payload: {
        orgId: string;
        objectApiName: string;
        alreadySelected: string[];
      };
    } = inboundRequest({
      id: 'req-detect-fallback',
      type: 'quicksync:detect-relationships',
      timestamp: Date.now(),
      payload: {
        orgId: 'org-1',
        objectApiName: 'Contact',
        alreadySelected: ['Contact'],
      },
    });

    const result = await handler.handle(msg);
    expect(result).toBe(true);
    expect(describeGlobal).toHaveBeenCalledTimes(1);

    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    const response = postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: { suggestions: Array<{ parentObject: string }> };
    };
    expect(response.type).toBe('quicksync:detect-relationships:response');
    expect(response.payload.suggestions).toHaveLength(1);
    expect(response.payload.suggestions[0].parentObject).toBe('Account');
  });

  describe('payload validation', () => {
    it('rejects quicksync:preview with non-array selectedObjects (INVALID_PAYLOAD)', async () => {
      const msg = inboundRequest({
        id: 'bad-preview',
        type: 'quicksync:preview',
        timestamp: Date.now(),
        payload: { sourceOrgId: 'org-1', selectedObjects: 'Account' },
      } as unknown as BaseMessage);

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const errMsg = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { code: string };
      };
      expect(errMsg.type).toBe('quicksync:error');
      expect(errMsg.payload.code).toBe('INVALID_PAYLOAD');
      expect(mockGetConn).not.toHaveBeenCalled();
    });

    it('rejects quicksync:execute with an invalid config object name (INVALID_PAYLOAD)', async () => {
      const msg = inboundRequest({
        id: 'bad-execute',
        type: 'quicksync:execute',
        timestamp: Date.now(),
        payload: {
          config: {
            sourceOrgId: 'org-src',
            targetOrgId: 'org-tgt',
            selectedObjects: ['Account; DELETE'],
          },
        },
      } as unknown as BaseMessage);

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const errMsg = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { code: string };
      };
      expect(errMsg.type).toBe('quicksync:error');
      expect(errMsg.payload.code).toBe('INVALID_PAYLOAD');
      expect(mockGetConn).not.toHaveBeenCalled();
    });

    it('still accepts the legacy flat shape for quicksync:suggest-objects', async () => {
      mockGetConn.mockResolvedValue({
        describeGlobal: vi.fn().mockResolvedValue({ sobjects: [] }),
        limitInfo: undefined,
      } as never);

      // Legacy spelling (`sourceOrgId`) stays schema-accepted for backward
      // compatibility, though the handler reads the canonical `orgId`.
      const msg = inboundRequest({
        id: 'req-suggest-flat',
        type: 'quicksync:suggest-objects',
        timestamp: Date.now(),
        payload: { sourceOrgId: 'org-1' },
      } as unknown as BaseMessage);

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const errMsg = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { code?: string };
      };
      expect(errMsg.payload.code).not.toBe('INVALID_PAYLOAD');
    });

    it('still accepts the legacy flat shape for quicksync:execute (schema-level)', async () => {
      // Legacy flat fields pass the payload schema; the handler then fails on
      // the missing `config` with a handler error — never INVALID_PAYLOAD.
      const msg = inboundRequest({
        id: 'req-execute-flat',
        type: 'quicksync:execute',
        timestamp: Date.now(),
        payload: {
          sourceOrgId: 'org-src',
          targetOrgId: 'org-tgt',
          selectedObjects: ['Account'],
          parentObjects: [],
        },
      } as unknown as BaseMessage);

      const result = await handler.handle(msg);
      expect(result).toBe(true);

      const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      const errMsg = postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { code?: string };
      };
      expect(errMsg.type).toBe('quicksync:error');
      expect(errMsg.payload.code).not.toBe('INVALID_PAYLOAD');
    });
  });
});
